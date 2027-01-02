import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { MapEntry } from "../lib/api";
import { useConnection } from "../lib/connection";
import { errorMessage } from "../lib/errors";
import { useScrollIntoView } from "../lib/focus";
import { mapId } from "../lib/game-ids";
import { useActions, type TreeEvent } from "../lib/workspace";
import { XMark } from "./icons";
import { MapCanvas } from "./map-canvas";
import { usePagedList } from "./map-panels";
import { PANE_MIDDLE, PaneResizer, paneStyle, usePaneWidth } from "./pane-resizer";

/** Whether an edit could have added or removed maps, rather than changed something inside one. */
function changesMaps({ reset, reload, reloadUnder }: TreeEvent) {
    return reset || reloadUnder !== undefined || reload?.some((folder) => !folder.includes(".img"));
}

/** The map's id, or for one without (UI's MapLogin.img), its .img's name. */
function mapCode(map: MapEntry) {
    if (map.id !== null) return mapId(map.id);
    return map.path.slice(map.path.lastIndexOf("/") + 1).replace(/\.img$/, "");
}

function hasId(id: number | null): id is number {
    return id !== null;
}

/** A Map file's maps, searched by id or name, and the one picked in an editor. */
export function MapEditor({ fileId, revision, onOpenRaw }: {
    fileId: string;
    revision: number;
    onOpenRaw?: (path: string) => void;
}) {
    const { api, readOnly } = useConnection();
    const actions = useActions();
    const [maps, setMaps] = useState<MapEntry[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [current, setCurrent] = useState<MapEntry | null>(null);
    /** Counts the edits that could have added or removed maps, to list them again. */
    const [listing, setListing] = useState(0);
    const { limit, showMore, reset, showRow } = usePagedList();
    const listId = useId();
    const scrollTo = useScrollIntoView("center");
    const search = useRef<HTMLInputElement>(null);
    /** The map a search found, kept while its text is deleted, which matches more and more other maps. */
    const found = useRef<MapEntry | null>(null);
    const pane = usePaneWidth("map-list", 208, 140, 400);

    useEffect(function watchMaps() {
        return actions.subscribe(fileId, (event) => {
            if (changesMaps(event)) setListing((count) => count + 1);
        });
    }, [actions, fileId]);

    useEffect(function loadMaps() {
        let cancelled = false;
        function showMaps(list: MapEntry[]) {
            if (cancelled) return;
            setMaps(list);
            setCurrent((open) => list.find((map) => map.path === open?.path) ?? null);
            setError(null);
        }
        function showError(reason: unknown) {
            if (!cancelled) setError(errorMessage(reason));
        }
        api.editorMaps(fileId).then(showMaps, showError);
        return () => { cancelled = true; };
    }, [api, fileId, listing]);

    const needle = filter.trim().toLowerCase();
    const matching = useMemo(function filterMaps() {
        const matches = (map: MapEntry) => `${mapCode(map)} ${map.name ?? ""}`.toLowerCase().includes(needle);
        return (maps ?? []).filter(matches);
    }, [maps, needle]);
    const mapIds = useMemo(() => new Set((maps ?? []).map((map) => map.id).filter(hasId)), [maps]);

    const rowId = (map: MapEntry) => `${listId}-${map.path}`;

    /** The open map when the search lists it, or else the first one listed. */
    function searchedMap() {
        return matching.find((map) => map.path === current?.path) ?? matching[0] ?? null;
    }

    function changeFilter(text: string) {
        if (!filter.startsWith(text)) found.current = null;
        else if (needle) found.current ??= searchedMap();
        setFilter(text);
        if (text.trim()) reset();
        else showAll();
    }

    /** Lists every map again, scrolled to the one that was searched for. */
    function showAll() {
        const target = found.current ?? current;
        found.current = null;
        const index = (maps ?? []).findIndex((map) => map.path === target?.path);
        if (index < 0) {
            reset();
            return;
        }
        showRow(index);
        scrollTo(rowId(maps![index]));
    }

    function clearFilter() {
        if (filter) changeFilter("");
        search.current?.focus();
    }

    function handleSearchKey(event: KeyboardEvent) {
        if (event.key === "Escape") clearFilter();
    }

    function pickMap(map: MapEntry) {
        found.current = null;
        setCurrent(map);
    }

    function openMap(id: number) {
        const map = maps?.find((candidate) => candidate.id === id);
        if (map) setCurrent(map);
        else actions.toast("error", `Map ${mapId(id)} isn't in this file.`);
    }

    async function createMap(id: number, from: string | null) {
        try {
            const created = await api.createMap(fileId, id, from);
            actions.edited(created.file, [created.map.path.slice(0, Math.max(0, created.map.path.lastIndexOf("/")))]);
            setCurrent(created.map);
        } catch (reason) {
            actions.toast("error", errorMessage(reason));
        }
    }

    async function deleteMap(map: MapEntry) {
        const label = map.name ? `${map.name} (${mapCode(map)})` : mapCode(map);
        const deleted = await actions.deleteNode(fileId, map.path, label, {
            strings: true,
            body: "The map is removed from this file, and its name from String, in memory only. "
                + "Nothing on disk changes until you save each file, and undo brings them back.",
        });
        if (deleted) setCurrent((open) => (open?.path === map.path ? null : open));
    }

    function mapButton(map: MapEntry) {
        const active = current?.path === map.path;
        return (
            <li key={map.path} id={rowId(map)}>
                <button
                    type="button"
                    aria-current={active}
                    onClick={() => pickMap(map)}
                    className={`w-full px-3 py-1.5 text-left text-[13px] ${active
                        ? "bg-accent-50 text-accent-700 dark:bg-accent-600/15 dark:text-accent-200"
                        : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
                >
                    <span className="block truncate">{map.name ?? "Unnamed"}</span>
                    <span className="block font-mono text-[11px] text-zinc-500">{mapCode(map)}</span>
                </button>
            </li>
        );
    }

    return (
        <div className="flex min-h-0 flex-1">
            <nav aria-label="Maps" style={paneStyle(pane)} className="flex shrink flex-col border-r border-zinc-100 dark:border-zinc-800">
                <div className="p-2">
                    <div className="relative">
                        <input
                            ref={search}
                            value={filter}
                            onChange={(event) => changeFilter(event.target.value)}
                            onKeyDown={handleSearchKey}
                            placeholder="Map id or name"
                            aria-label="Search maps"
                            className={`input py-1.5 text-[13px] ${filter ? "pr-9" : ""}`}
                        />
                        {filter && (
                            <button
                                type="button"
                                onClick={clearFilter}
                                aria-label="Clear search"
                                title="Clear search (Esc)"
                                className="search-clear right-1"
                            >
                                <XMark className="size-4" />
                            </button>
                        )}
                    </div>
                </div>
                {error && <p role="alert" className="error-text">{error}</p>}
                <ul className="min-h-0 flex-1 overflow-auto" onScroll={showMore}>
                    {matching.slice(0, limit).map(mapButton)}
                </ul>
                {!readOnly && <NewMapForm current={current} onCreate={createMap} />}
            </nav>
            <PaneResizer pane={pane} side="left" label="Resize the map list" />
            {current
                ? (
                    <MapCanvas
                        key={current.path}
                        fileId={fileId}
                        path={current.path}
                        mapIds={mapIds}
                        revision={revision}
                        onOpenRaw={onOpenRaw}
                        onOpenMap={openMap}
                        onDelete={() => void deleteMap(current)}
                    />
                )
                : <p className={`grid flex-1 place-items-center p-8 text-sm text-zinc-500 ${PANE_MIDDLE}`}>Pick a map to edit.</p>}
        </div>
    );
}

function NewMapForm({ current, onCreate }: {
    current: MapEntry | null;
    onCreate: (id: number, from: string | null) => Promise<void>;
}) {
    const [id, setId] = useState("");
    const button = "btn-outline px-2 py-1 text-xs disabled:opacity-50";

    async function create(from: string | null) {
        await onCreate(Number(id), from);
        setId("");
    }

    function submit(event: FormEvent) {
        event.preventDefault();
        if (id) void create(null);
    }

    return (
        <form onSubmit={submit} className="space-y-1.5 border-t border-zinc-100 p-2 dark:border-zinc-800">
            <input
                value={id}
                onChange={(event) => setId(event.target.value.replace(/\D/g, "").slice(0, 9))}
                inputMode="numeric"
                placeholder="New map's id"
                aria-label="New map's id"
                className="input py-1.5 text-[13px]"
            />
            <div className="flex gap-1.5">
                <button type="submit" disabled={!id} className={button}>New map</button>
                <button
                    type="button"
                    disabled={!id || !current}
                    onClick={() => void create(current!.path)}
                    title="Makes the new map a copy of the open one"
                    className={button}
                >
                    Clone open map
                </button>
            </div>
        </form>
    );
}
