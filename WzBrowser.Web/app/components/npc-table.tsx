import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useState,
    type KeyboardEvent,
    type MouseEvent,
    type SyntheticEvent,
} from "react";
import type { MapNpcs, Npc, NpcList, NpcProperty, NpcQuest } from "../lib/api";
import { useConnection } from "../lib/connection";
import { errorMessage } from "../lib/errors";
import { npcId } from "../lib/game-ids";
import { useLibraryApi } from "../lib/library-api";
import { searchNpcs, type NpcMatch } from "../lib/npc-search";
import { isRowClick } from "../lib/row-click";
import { useActions } from "../lib/workspace";
import { Archive, ChevronDown, ChevronRight, Search, XMark } from "./icons";
import { HEADING } from "./info-nodes";
import { MapCard } from "./mob-locations";

/** Rows rendered at a time; "Show more" adds another page. */
const PAGE = 150;
/** Quests shown on a collapsed row before "+N more". */
const PREVIEW_QUESTS = 6;
/** Found properties shown on a collapsed row before "+N more". */
const PREVIEW_PROPERTIES = 4;

const QUEST_BUTTON = [
    "flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-[13px] transition",
    "hover:border-accent-400 hover:bg-accent-50/50 dark:hover:border-accent-500/60 dark:hover:bg-accent-600/10",
].join(" ");
const QUEST_CHIP = [
    "max-w-full truncate rounded-md px-2 py-0.5 text-xs transition hover:bg-accent-100 hover:text-accent-700",
    "dark:hover:bg-accent-600/25 dark:hover:text-accent-200",
].join(" ");
const CHIP_IDLE = "bg-zinc-50 text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-400";
const FOUND = "bg-accent-50 text-accent-700 dark:bg-accent-600/15 dark:text-accent-200";
const NAME_BUTTON = [
    "rounded text-left text-[13px] font-semibold outline-none hover:text-accent-700 focus-visible:ring-2",
    "focus-visible:ring-accent-500/60 dark:hover:text-accent-300",
].join(" ");
const ROW = [
    "flex cursor-pointer items-center gap-4 px-4 py-3 transition hover:bg-zinc-50 sm:px-6",
    "dark:hover:bg-zinc-800/50",
].join(" ");
const QUESTS_ONLY = [
    "flex shrink-0 cursor-pointer select-none items-center gap-2 text-[13px]",
    "text-zinc-600 dark:text-zinc-400",
].join(" ");
const MORE = "px-1 py-0.5 text-xs text-zinc-500";

/** The maps each NPC stands in, and the maps' names. */
interface NpcMaps { maps: Map<number, number[]>; names: Map<number, string> }

type OpenQuest = (quest: NpcQuest) => void;

function mapsByNpc(list: MapNpcs[]): NpcMaps {
    const maps = new Map<number, number[]>();
    const names = new Map<number, string>();
    for (const map of list) {
        if (map.name) names.set(map.id, map.name);
        for (const npc of map.npcs) {
            const known = maps.get(npc);
            if (known) known.push(map.id);
            else maps.set(npc, [map.id]);
        }
    }
    return { maps, names };
}

/** The install's NPCs, read once. */
function useNpcs() {
    const { status } = useConnection();
    const library = useLibraryApi();
    const [data, setData] = useState<NpcList | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(function loadNpcs() {
        if (status !== "online" || data) return;
        let cancelled = false;

        function showNpcs(list: NpcList) {
            if (cancelled) return;
            setData(list);
            setError(null);
        }

        function showError(reason: unknown) {
            if (!cancelled) setError(errorMessage(reason));
        }

        library.npcs().then(showNpcs, showError);
        return () => { cancelled = true; };
    }, [library, status, data]);

    return { data, error };
}

/** The maps NPCs stand in, from the Map files; null until loaded, or when the library has none. */
function useNpcMaps() {
    const { status, library: pinned, maps: pinnedHasMaps } = useConnection();
    const library = useLibraryApi();
    // Without a pinned library there's no telling up front whether the install has maps, so they're asked for.
    const hasMaps = pinnedHasMaps || !pinned;
    const [npcMaps, setNpcMaps] = useState<NpcMaps | null>(null);

    useEffect(function loadMaps() {
        if (status !== "online" || !hasMaps || npcMaps) return;
        let cancelled = false;

        function showMaps(list: MapNpcs[]) {
            if (!cancelled) setNpcMaps(mapsByNpc(list));
        }

        function goWithout() {
            // The NPCs just don't list their maps.
        }

        library.maps().then(showMaps, goWithout);
        return () => { cancelled = true; };
    }, [library, status, hasMaps, npcMaps]);

    return npcMaps;
}

/**
 * Every NPC in the install: its sprite, name and func, what String and its .img hold (which can be searched), the quests
 * it starts or ends, each a link to that quest's page, and the maps it stands in.
 */
export const NpcTable = memo(function NpcTable({ fileId, onOpenRaw }: {
    fileId: string;
    /** Shows a path of this file in its raw tree. Left out when there's no raw tree. */
    onOpenRaw?: (path: string) => void;
}) {
    const { api } = useConnection();
    const actions = useActions();
    const { data, error } = useNpcs();
    const npcMaps = useNpcMaps();
    const [named, setNamed] = useState("");
    const [property, setProperty] = useState("");
    const [questsOnly, setQuestsOnly] = useState(false);
    const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
    const [limit, setLimit] = useState(PAGE);

    const archives = data?.archives;
    // Quests from more than one archive name theirs, so two quests with the same id can be told apart.
    const manyArchives = Object.keys(archives ?? {}).length > 1;

    const matches = useMemo(function findNpcs() {
        const found = searchNpcs(data?.npcs ?? [], named, property);
        return questsOnly ? found.filter((match) => match.npc.quests.length > 0) : found;
    }, [data, named, property, questsOnly]);

    // A new search starts back at the first page.
    function searchNamed(value: string) {
        setNamed(value);
        setLimit(PAGE);
    }

    function searchProperty(value: string) {
        setProperty(value);
        setLimit(PAGE);
    }

    function showQuestsOnly(on: boolean) {
        setQuestsOnly(on);
        setLimit(PAGE);
    }

    const toggle = useCallback(function toggle(id: number) {
        setOpen(function toggled(previous) {
            const next = new Set(previous);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }, []);

    const openQuest = useCallback(function openQuest(quest: NpcQuest) {
        const path = archives?.[quest.archive];
        if (path) void actions.openQuest(path, quest.id);
    }, [actions, archives]);

    /** Shows an NPC's .img in the raw tree: this file's, or that of the Npc file holding it, opened if need be. */
    const showInRawTree = useCallback(async function showInRawTree(id: number) {
        try {
            const { file, path } = await api.openNpc(fileId, id);
            if (file.id === fileId) onOpenRaw?.(path);
            else actions.openAt(file, path);
        } catch (reason) {
            actions.toast("error", errorMessage(reason));
        }
    }, [api, actions, fileId, onOpenRaw]);

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 space-y-3 border-b border-zinc-100 px-4 py-3 sm:px-6 dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-3">
                    <SearchBox
                        value={named}
                        onChange={searchNamed}
                        label="Search NPCs and quests"
                        placeholder="NPC name, func, quest or id…"
                    />
                    <SearchBox
                        value={property}
                        onChange={searchProperty}
                        label="Search properties"
                        placeholder="Property or text: trunkGet | n0=storage"
                        title={"Finds text in the names and values of what each NPC holds.\n"
                            + "n0=storage looks for a value in one property; | separates alternatives."}
                    />
                    <label className={QUESTS_ONLY}>
                        <input
                            type="checkbox"
                            checked={questsOnly}
                            onChange={(event) => showQuestsOnly(event.target.checked)}
                            className="size-4 accent-accent-600"
                        />
                        With quests only
                    </label>
                </div>
                <p className="px-1 text-xs text-zinc-500">{npcCountText(matches.length, data, error)}</p>
            </div>

            <div className="min-h-0 flex-1 overflow-auto">
                {error && <p role="alert" className="error-text">{error}</p>}
                {!data && !error && (
                    <div className="space-y-2 p-6">
                        {Array.from({ length: 8 }, (_, index) => (
                            <div key={index} className="skeleton h-16 rounded-lg bg-zinc-100 dark:bg-zinc-800" />
                        ))}
                    </div>
                )}
                {data && matches.length === 0 && (
                    <p className="px-6 py-12 text-center text-sm text-zinc-500">No NPCs match.</p>
                )}
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {matches.slice(0, limit).map((match) => (
                        <NpcRow
                            key={match.npc.id}
                            match={match}
                            npcMaps={npcMaps}
                            expanded={open.has(match.npc.id)}
                            manyArchives={manyArchives}
                            onToggle={toggle}
                            onOpenQuest={openQuest}
                            onShowRaw={onOpenRaw && showInRawTree}
                        />
                    ))}
                </ul>
                {matches.length > limit && (
                    <div className="p-4 text-center">
                        <button type="button" onClick={() => setLimit(limit + PAGE)} className="btn-outline">
                            Show more ({(matches.length - limit).toLocaleString()} left)
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
});

/** "12 NPCs", "3 of 12 NPCs" while filtered, or "Loading…". */
function npcCountText(shown: number, data: NpcList | null, error: string | null) {
    if (!data) return error ? "" : "Loading…";
    const total = data.npcs.length;
    if (shown === total) return `${total.toLocaleString()} NPCs`;
    return `${shown.toLocaleString()} of ${total.toLocaleString()} NPCs`;
}

function SearchBox({ value, onChange, label, placeholder, title }: {
    value: string;
    onChange: (value: string) => void;
    label: string;
    placeholder: string;
    title?: string;
}) {
    function clearOnEscape(event: KeyboardEvent) {
        if (event.key === "Escape") onChange("");
    }

    function clear(event: MouseEvent<HTMLButtonElement>) {
        onChange("");
        (event.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
    }

    return (
        <label className="relative block min-w-0 flex-1 basis-64" title={title}>
            <Search className="search-icon" />
            <input
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={clearOnEscape}
                placeholder={placeholder}
                aria-label={label}
                className={`search-input ${value ? "pr-10" : ""}`}
            />
            {value && (
                <button
                    type="button"
                    onClick={clear}
                    aria-label={`Clear: ${label}`}
                    title="Clear search (Esc)"
                    className="search-clear"
                >
                    <XMark className="size-4" />
                </button>
            )}
        </label>
    );
}

function hideBrokenSprite(event: SyntheticEvent<HTMLImageElement>) {
    event.currentTarget.style.visibility = "hidden";
}

/** The list with the ones a search found first. */
function foundFirst<T>(list: T[], found: ReadonlySet<T>) {
    if (found.size === 0) return list;
    return [...list.filter((entry) => found.has(entry)), ...list.filter((entry) => !found.has(entry))];
}

const NpcRow = memo(function NpcRow({ match, npcMaps, expanded, manyArchives, onToggle, onOpenQuest, onShowRaw }: {
    match: NpcMatch;
    npcMaps: NpcMaps | null;
    expanded: boolean;
    manyArchives: boolean;
    onToggle: (id: number) => void;
    onOpenQuest: OpenQuest;
    onShowRaw?: (id: number) => void;
}) {
    const library = useLibraryApi();
    const { npc } = match;
    const maps = npcMaps?.maps.get(npc.id) ?? [];
    const rawLabel = `Show ${npc.name || npcId(npc.id)} in raw tree`;
    const Chevron = expanded ? ChevronDown : ChevronRight;

    function toggleOnClick(event: MouseEvent<HTMLElement>) {
        if (isRowClick(event)) onToggle(npc.id);
    }

    return (
        <li>
            <div onClick={toggleOnClick} className={ROW}>
                <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-zinc-100 dark:bg-zinc-800">
                    {npc.known && (
                        <img
                            src={library.npcSpriteUrl(npc.id)}
                            alt=""
                            loading="lazy"
                            onError={hideBrokenSprite}
                            className="max-h-16 max-w-16 object-contain [image-rendering:pixelated]"
                        />
                    )}
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <button
                            type="button"
                            onClick={() => onToggle(npc.id)}
                            aria-expanded={expanded}
                            className={NAME_BUTTON}
                        >
                            {npc.name || <span className="font-normal italic text-zinc-400">(unnamed)</span>}
                        </button>
                        {npc.func && <span className="text-[13px] text-zinc-600 dark:text-zinc-300">{npc.func}</span>}
                        <span className="font-mono text-xs tabular-nums text-zinc-500">{npcId(npc.id)}</span>
                        <Count count={npc.quests.length} one="quest" />
                        <Count count={maps.length} one="map" />
                        {!npc.known && <span className="badge">Not in this install</span>}
                    </div>
                    {!expanded && <FoundProperties properties={[...match.properties]} />}
                    {!expanded && <QuestChips match={match} onOpenQuest={onOpenQuest} />}
                </div>
                {onShowRaw && npc.known && (
                    <button
                        type="button"
                        onClick={() => onShowRaw(npc.id)}
                        aria-label={rawLabel}
                        title={rawLabel}
                        className="btn-icon shrink-0"
                    >
                        <Archive className="size-4" />
                    </button>
                )}
                <Chevron className="size-4 shrink-0 text-zinc-400" />
            </div>
            {expanded && (
                <div className="space-y-4 px-4 pb-4 sm:pl-[6.5rem] sm:pr-6">
                    <Quests match={match} manyArchives={manyArchives} onOpenQuest={onOpenQuest} />
                    <Properties title="Text in String" properties={npc.texts} found={match.properties} />
                    <Properties title="Properties" properties={npc.properties} found={match.properties} />
                    {npcMaps && <Maps maps={maps} names={npcMaps.names} />}
                </div>
            )}
        </li>
    );
});

/** "3 quests", or nothing when there are none. */
function Count({ count, one }: { count: number; one: string }) {
    if (count === 0) return null;
    return <span className="badge">{count} {count === 1 ? one : `${one}s`}</span>;
}

/** What a property search found on a collapsed row. */
function FoundProperties({ properties }: { properties: NpcProperty[] }) {
    if (properties.length === 0) return null;
    const left = properties.length - PREVIEW_PROPERTIES;
    return (
        <div className="flex flex-wrap gap-1.5">
            {properties.slice(0, PREVIEW_PROPERTIES).map((property) => (
                <span
                    key={property.path}
                    title={`${property.path} = ${property.value}`}
                    className={`max-w-full truncate rounded-md px-2 py-0.5 text-xs ${FOUND}`}
                >
                    <span className="font-mono">{property.path}</span> = {property.value}
                </span>
            ))}
            {left > 0 && <span className={MORE}>+{left} more</span>}
        </div>
    );
}

/** A collapsed row's first quests, each a link to its page. */
function QuestChips({ match, onOpenQuest }: { match: NpcMatch; onOpenQuest: OpenQuest }) {
    const quests = foundFirst(match.npc.quests, match.quests);
    if (quests.length === 0) return null;
    const left = quests.length - PREVIEW_QUESTS;
    return (
        <div className="flex flex-wrap gap-1.5">
            {quests.slice(0, PREVIEW_QUESTS).map((quest) => (
                <button
                    key={`${quest.archive}/${quest.id}`}
                    type="button"
                    onClick={() => onOpenQuest(quest)}
                    title={`Show quest ${quest.id}`}
                    className={`${QUEST_CHIP} ${match.quests.has(quest) ? FOUND : CHIP_IDLE}`}
                >
                    {quest.name || <span className="font-mono">{quest.id}</span>}
                </button>
            ))}
            {left > 0 && <span className={MORE}>+{left} more</span>}
        </div>
    );
}

function Quests({ match, manyArchives, onOpenQuest }: {
    match: NpcMatch;
    manyArchives: boolean;
    onOpenQuest: OpenQuest;
}) {
    const quests = foundFirst(match.npc.quests, match.quests);
    if (quests.length === 0) return null;

    function borderOf(quest: NpcQuest) {
        if (match.quests.has(quest)) return "border-accent-400 dark:border-accent-500/60";
        return "border-zinc-200 dark:border-zinc-800";
    }

    return (
        <section className="space-y-2">
            <h3 className={HEADING}>Quests</h3>
            <ul className="space-y-1">
                {quests.map((quest) => (
                    <li key={`${quest.archive}/${quest.id}`}>
                        <button
                            type="button"
                            onClick={() => onOpenQuest(quest)}
                            title="Show this quest"
                            className={`${QUEST_BUTTON} ${borderOf(quest)}`}
                        >
                            <span className="w-14 shrink-0 font-mono text-xs tabular-nums text-zinc-500">{quest.id}</span>
                            <span className="min-w-0 flex-1 truncate font-medium">
                                {quest.name || <span className="font-normal italic text-zinc-400">(unnamed)</span>}
                            </span>
                            {manyArchives && (
                                <span className="hidden shrink-0 truncate font-mono text-[11px] text-zinc-400 sm:inline">
                                    {quest.archive}
                                </span>
                            )}
                            {quest.starts && <span className="badge shrink-0">Starts</span>}
                            {quest.ends && <span className="badge shrink-0">Ends</span>}
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** Values by path, with the ones a search found marked. */
function Properties({ title, properties, found }: {
    title: string;
    properties: Npc["properties"];
    found: ReadonlySet<NpcProperty>;
}) {
    if (properties.length === 0) return null;
    return (
        <section className="space-y-2">
            <h3 className={HEADING}>{title}</h3>
            <dl className="space-y-0.5 text-[13px]">
                {properties.map((property) => (
                    <div
                        key={property.path}
                        className={`flex gap-3 rounded px-2 py-0.5 ${found.has(property) ? FOUND : ""}`}
                    >
                        <dt className="w-40 shrink-0 break-all font-mono text-xs leading-5 text-zinc-500">{property.path}</dt>
                        <dd className="min-w-0 flex-1 break-words">{property.value}</dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}

function Maps({ maps, names }: { maps: number[]; names: Map<number, string> }) {
    return (
        <section className="space-y-2">
            <h3 className={HEADING}>Maps</h3>
            {maps.length === 0 && <p className="text-[13px] text-zinc-500">No map places this NPC.</p>}
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
                {maps.map((map) => <MapCard key={map} id={map} name={names.get(map)} highlight={false} />)}
            </ul>
        </section>
    );
}
