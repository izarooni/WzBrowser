import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type MouseEvent,
    type ReactNode,
    type SyntheticEvent,
} from "react";
import type { Mob, OpenedFile } from "../lib/api";
import { useConnection } from "../lib/connection";
import { tableTopOf, useLibraryApi } from "../lib/library-api";
import { useScrollIntoView, type Focus } from "../lib/focus";
import { mobId } from "../lib/game-ids";
import { useActions, useWorkspaceData } from "../lib/workspace";
import { Archive, Search, XMark } from "./icons";
import { errorMessage } from "../lib/errors";
import { MobDetails } from "./mob-details";
import { PANE_MIDDLE, PaneResizer, usePaneWidth } from "./pane-resizer";

/** Rows rendered at a time; "Show more" adds another page. */
const PAGE = 150;
/** How long edits have to pause before the stats are read again, in milliseconds. */
const REFETCH_DELAY = 300;

const HEAD_CELL = [
    "sticky top-0 border-b border-zinc-200 bg-zinc-50/95 p-0 text-xs font-semibold text-zinc-600 backdrop-blur",
    "dark:border-zinc-800 dark:bg-zinc-950/95 dark:text-zinc-300",
].join(" ");
const SORT_BUTTON = [
    "flex w-full items-center gap-1 whitespace-nowrap px-3 py-2.5 transition",
    "hover:text-zinc-900 dark:hover:text-zinc-100",
].join(" ");
const BOSSES_ONLY = [
    "flex shrink-0 cursor-pointer select-none items-center gap-2 text-[13px]",
    "text-zinc-600 dark:text-zinc-400",
].join(" ");
const ROW_BORDER = "border-b border-zinc-100 dark:border-zinc-800/70";
// Opaque, so the raw tree column can take its row's colour and still cover what scrolls under it.
const ROW_IDLE = [
    "bg-white hover:bg-zinc-50 dark:bg-zinc-900",
    "dark:hover:bg-[color-mix(in_oklab,var(--color-zinc-800)_40%,var(--color-zinc-900))]",
].join(" ");
const ROW_FOCUSED = [
    "bg-[color-mix(in_oklab,var(--color-accent-50)_40%,var(--color-white))]",
    "dark:bg-[color-mix(in_oklab,var(--color-accent-600)_5%,var(--color-zinc-900))]",
].join(" ");
const ROW_SELECTED = "bg-accent-50 dark:bg-[color-mix(in_oklab,var(--color-accent-600)_15%,var(--color-zinc-900))]";
const BADGE = "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide";
const NAME_BUTTON = [
    "rounded text-left font-semibold outline-none hover:text-accent-700 focus-visible:ring-2",
    "focus-visible:ring-accent-500/60 dark:hover:text-accent-300",
].join(" ");

const ELEMENT: Record<string, string> = { F: "Fire", I: "Ice", L: "Lightning", S: "Poison", H: "Holy", D: "Dark", P: "Physical" };
const AFFINITY: Record<string, { label: string; className: string }> = {
    "1": { label: "Immune", className: "bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200" },
    "2": { label: "Resists", className: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
    "3": { label: "Weak", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300" },
};

/** "F2I3" -> each element and how the mob takes it; letters it doesn't know are shown as written. */
function parseElements(attr: string | null): { element: string; affinity: string }[] {
    return [...(attr ?? "").matchAll(/([A-Za-z])(\d)/g)].map(([, e, a]) => ({ element: ELEMENT[e.toUpperCase()] ?? e, affinity: a }));
}

type Column = {
    key: string;
    label: string;
    title?: string;
    value: (m: Mob) => number | string | null;
    render?: (m: Mob) => ReactNode;
    numeric?: boolean;
};

const num = (n: number) => n.toLocaleString();

const COLUMNS: readonly Column[] = [
    { key: "name", label: "Mob", value: (m) => m.name?.toLowerCase() ?? null },
    { key: "level", label: "Level", value: (m) => m.level, numeric: true },
    { key: "hp", label: "HP", value: (m) => m.maxHp, numeric: true },
    { key: "mp", label: "MP", value: (m) => m.maxMp, numeric: true },
    { key: "exp", label: "EXP", value: (m) => m.exp, numeric: true },
    { key: "pad", label: "Attack", title: "Physical attack (PADamage)", value: (m) => m.physicalAttack, numeric: true },
    { key: "mad", label: "M. Attack", title: "Magic attack (MADamage)", value: (m) => m.magicAttack, numeric: true },
    { key: "pdd", label: "Defense", title: "Physical defense (PDDamage)", value: (m) => m.physicalDefense, numeric: true },
    { key: "mdd", label: "M. Defense", title: "Magic defense (MDDamage)", value: (m) => m.magicDefense, numeric: true },
    { key: "acc", label: "Accuracy", value: (m) => m.accuracy, numeric: true },
    { key: "eva", label: "Avoid", value: (m) => m.avoid, numeric: true },
    { key: "speed", label: "Speed", value: (m) => m.speed, numeric: true },
    {
        key: "elements", label: "Elements", title: "How the mob takes each element (info/elemAttr)",
        value: (m) => m.elements,
        render: (m) => (
            <span className="flex flex-wrap gap-1">
                {parseElements(m.elements).map(({ element, affinity }) => (
                    <span key={element} className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ${AFFINITY[affinity]?.className ?? "bg-zinc-100 dark:bg-zinc-800"}`}>
                        {AFFINITY[affinity]?.label ?? affinity} {element}
                    </span>
                ))}
            </span>
        ),
    },
];

type Sort = { key: string; desc: boolean } | null;

/** Whether going from one set of open Mob files to the next changed any stats: opening an unedited one doesn't. */
function statsChanged(before: OpenedFile[], after: OpenedFile[]) {
    const revisions = new Map(after.map((file) => [file.id, file.revision]));
    if (before.some((file) => revisions.get(file.id) !== file.revision)) return true;
    const known = new Set(before.map((file) => file.id));
    return after.some((file) => file.dirty && !known.has(file.id));
}

/** Goes up each time an open Mob file is edited, reverted or closed. */
function useMobEdits() {
    const { files } = useWorkspaceData();
    const mobFiles = useMemo(() => Object.values(files).filter((file) => tableTopOf(file) === "mob"), [files]);
    const seen = useRef(mobFiles);
    const [edits, setEdits] = useState(0);

    useEffect(function countEdits() {
        const changed = statsChanged(seen.current, mobFiles);
        seen.current = mobFiles;
        if (changed) setEdits((count) => count + 1);
    }, [mobFiles]);

    return edits;
}

/**
 * Every mob in the library with its stats, one row each, sortable by any column. Clicking one shows everything in its
 * info beside the table, to edit.
 */
export const MobTable = memo(function MobTable({ focus, fileId, onOpenRaw }: {
    /** The mob another tab asked to show: it's scrolled to and highlighted. */
    focus: Focus | null;
    fileId: string;
    /** Shows a path of this file in its raw tree. Left out when there's no raw tree. */
    onOpenRaw?: (path: string) => void;
}) {
    const { api, status } = useConnection();
    const library = useLibraryApi();
    const actions = useActions();
    const edits = useMobEdits();
    const [mobs, setMobs] = useState<Mob[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [bossesOnly, setBossesOnly] = useState(false);
    const [sort, setSort] = useState<Sort>(null);
    const [limit, setLimit] = useState(PAGE);
    const [focused, setFocused] = useState<number | null>(null);
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const detailsPane = usePaneWidth("mob-details", 336, 260, 900);
    const applied = useRef<Focus | null>(null);
    const loadedEdits = useRef<number | null>(null);
    const scrollTo = useScrollIntoView();

    useEffect(function loadMobs() {
        if (status !== "online" || loadedEdits.current === edits) return;
        let cancelled = false;

        function showMobs(list: Mob[]) {
            if (cancelled) return;
            loadedEdits.current = edits;
            setMobs(list);
            setError(null);
        }

        function showError(reason: unknown) {
            if (!cancelled) setError(errorMessage(reason));
        }

        function fetchMobs() {
            library.mobs().then(showMobs, showError);
        }

        const delay = loadedEdits.current === null ? 0 : REFETCH_DELAY;
        const timer = setTimeout(fetchMobs, delay);
        return function cancelLoad() {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [library, status, edits]);

    /** Shows a mob's .img in the raw tree: this file's, or that of the Mob file holding it, opened if need be. */
    const showInRawTree = useCallback(async function showInRawTree(id: number) {
        try {
            const { file, path } = await api.mobInfo(fileId, id);
            if (file.id === fileId) {
                onOpenRaw?.(path);
                return;
            }
            actions.openFile(file);
            actions.reveal(file.id, path);
            // The window may have just been created; wait a frame so it exists before measuring it.
            requestAnimationFrame(function showMobWindow() {
                actions.showWindow(file.id);
            });
        } catch (reason) {
            actions.toast("error", errorMessage(reason));
        }
    }, [api, actions, fileId, onOpenRaw]);
    const onShowRaw = onOpenRaw && showInRawTree;

    function closeDetails() {
        setSelectedId(null);
    }

    const selected = mobs?.find((mob) => mob.id === selectedId) ?? null;

    const sorted = useMemo(() => {
        const list = mobs ?? [];
        const column = sort && COLUMNS.find((c) => c.key === sort.key);
        if (!column) return list;
        return [...list].sort((a, b) => {
            const x = column.value(a), y = column.value(b);
            if (x == null || y == null) return x == null ? (y == null ? a.id - b.id : 1) : -1; // missing values last either way
            const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
            return (sort.desc ? -c : c) || a.id - b.id;
        });
    }, [mobs, sort]);

    const needle = filter.trim().toLowerCase();
    const rows = useMemo(
        () => sorted.filter((m) => (!bossesOnly || m.boss) && (!needle || mobId(m.id).includes(needle) || (m.name?.toLowerCase().includes(needle) ?? false))),
        [sorted, needle, bossesOnly],
    );

    // A new search or order starts back at the first page.
    const search = (value: string) => { setFilter(value); setLimit(PAGE); };
    function clearSearch(event: MouseEvent<HTMLButtonElement>) {
        search("");
        (event.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
    }
    const showBosses = (on: boolean) => { setBossesOnly(on); setLimit(PAGE); };

    // Numbers start from the biggest, names from A; a third click goes back to id order.
    const toggleSort = (c: Column) => {
        setSort((s) => {
            const first = !!c.numeric;
            if (s?.key !== c.key) return { key: c.key, desc: first };
            return s.desc === first ? { key: c.key, desc: !first } : null;
        });
        setLimit(PAGE);
    };

    // Another tab's link: clear the search (and "Bosses only" unless it's a boss), keep the order, and scroll to the mob.
    useEffect(() => {
        if (!focus || !mobs || applied.current === focus) return;
        applied.current = focus;
        const mob = mobs.find((m) => m.id === focus.id);
        if (!mob) return;
        const bosses = bossesOnly && mob.boss;
        setBossesOnly(bosses);
        setFilter("");
        setLimit(Math.max(PAGE, sorted.filter((m) => !bosses || m.boss).indexOf(mob) + 1));
        setFocused(mob.id);
        scrollTo(`mob-${mob.id}`);
    }, [focus, mobs, sorted, bossesOnly, scrollTo]);

    return (
        <div className="flex min-h-0 flex-1">
            <div className={`flex flex-1 flex-col ${PANE_MIDDLE}`}>
                <div className="shrink-0 space-y-3 border-b border-zinc-100 px-4 py-3 sm:px-6 dark:border-zinc-800">
                    <div className="flex flex-wrap items-center gap-3">
                        <label className="relative block min-w-0 flex-1 basis-64">
                            <Search className="search-icon" />
                            <input
                                value={filter}
                                onChange={(e) => search(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Escape") search(""); }}
                                placeholder="Search by mob name or id…"
                                aria-label="Search mobs"
                                className={`search-input ${filter ? "pr-10" : ""}`}
                            />
                            {filter && (
                                <button
                                    type="button"
                                    onClick={clearSearch}
                                    aria-label="Clear search"
                                    title="Clear search (Esc)"
                                    className="search-clear"
                                >
                                    <XMark className="size-4" />
                                </button>
                            )}
                        </label>
                        <label className={BOSSES_ONLY}>
                            <input
                                type="checkbox"
                                checked={bossesOnly}
                                onChange={(event) => showBosses(event.target.checked)}
                                className="size-4 accent-accent-600"
                            />
                            Bosses only
                        </label>
                    </div>
                    <p className="px-1 text-xs text-zinc-500">{mobCountText(rows, mobs, error)}</p>
                </div>

                <div className="isolate min-h-0 flex-1 overflow-auto">
                    {error && <p role="alert" className="error-text">{error}</p>}
                    {!mobs && !error && (
                        <div className="space-y-2 p-6">
                            {Array.from({ length: 8 }, (_, index) => (
                                <div key={index} className="skeleton h-12 rounded-lg bg-zinc-100 dark:bg-zinc-800" />
                            ))}
                        </div>
                    )}
                    {mobs && (
                        <table className="w-max min-w-full border-separate border-spacing-0 text-[13px]">
                            <thead>
                                <tr>
                                    <th className={`z-10 ${HEAD_CELL}`}><span className="sr-only">Sprite</span></th>
                                    {COLUMNS.map((column) => (
                                        <SortHeader
                                            key={column.key}
                                            column={column}
                                            sort={sort}
                                            onSort={toggleSort}
                                        />
                                    ))}
                                    {onShowRaw && (
                                        <th className={`right-0 z-20 ${HEAD_CELL}`}>
                                            <span className="sr-only">Raw tree</span>
                                        </th>
                                    )}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.slice(0, limit).map((mob) => (
                                    <MobRow
                                        key={mob.id}
                                        mob={mob}
                                        spriteUrl={library.mobSpriteUrl(mob.id)}
                                        focused={focused === mob.id}
                                        selected={selectedId === mob.id}
                                        onSelect={setSelectedId}
                                        onShowRaw={onShowRaw}
                                    />
                                ))}
                            </tbody>
                        </table>
                    )}
                    {mobs && rows.length === 0 && (
                        <p className="px-6 py-12 text-center text-sm text-zinc-500">No mobs match.</p>
                    )}
                    {rows.length > limit && (
                        <div className="p-4 text-center">
                            <button
                                type="button"
                                onClick={() => setLimit((l) => l + PAGE)}
                                className="btn-outline"
                            >
                                Show more ({(rows.length - limit).toLocaleString()} left)
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {selected && (
                <>
                    <PaneResizer pane={detailsPane} side="right" label="Resize the mob's details" />
                    <MobDetails
                        key={selected.id}
                        pane={detailsPane}
                        fileId={fileId}
                        mob={selected}
                        onShowRaw={onShowRaw}
                        onClose={closeDetails}
                    />
                </>
            )}
        </div>
    );
});

function SortHeader({ column, sort, onSort }: { column: Column; sort: Sort; onSort: (column: Column) => void }) {
    let direction: "none" | "ascending" | "descending" = "none";
    let arrow = "↕";
    if (sort?.key === column.key) {
        direction = sort.desc ? "descending" : "ascending";
        arrow = sort.desc ? "↓" : "↑";
    }
    const sorted = direction !== "none";
    const align = column.numeric ? "justify-end" : "";
    return (
        <th scope="col" aria-sort={direction} className={`z-10 ${HEAD_CELL}`}>
            <button
                type="button"
                onClick={() => onSort(column)}
                title={`${column.title ?? column.label} — click to sort`}
                className={`${SORT_BUTTON} ${align} ${sorted ? "text-accent-700 dark:text-accent-300" : ""}`}
            >
                {column.label}
                <span aria-hidden className={`w-3 text-center ${sorted ? "" : "text-zinc-300 dark:text-zinc-600"}`}>
                    {arrow}
                </span>
            </button>
        </th>
    );
}

/** "12 mobs", "3 of 12 mobs" while filtered, or "Loading…". */
function mobCountText(shown: Mob[], mobs: Mob[] | null, error: string | null) {
    if (!mobs) return error ? "" : "Loading…";
    if (shown.length === mobs.length) return `${num(mobs.length)} mobs`;
    return `${num(shown.length)} of ${num(mobs.length)} mobs`;
}

/** Whether a click ended a drag that selected some of the element's text, to copy it. */
function selectedTextIn(element: Element) {
    const selection = window.getSelection();
    return !!selection && !selection.isCollapsed && selection.containsNode(element, true);
}

function rowColour(selected: boolean, focused: boolean) {
    if (selected) return ROW_SELECTED;
    if (focused) return ROW_FOCUSED;
    return ROW_IDLE;
}

function hideBrokenSprite(event: SyntheticEvent<HTMLImageElement>) {
    event.currentTarget.style.visibility = "hidden";
}

const MobRow = memo(function MobRow({ mob, spriteUrl, focused, selected, onSelect, onShowRaw }: {
    mob: Mob;
    spriteUrl: string;
    focused: boolean;
    selected: boolean;
    onSelect: (id: number) => void;
    onShowRaw?: (id: number) => void;
}) {
    function selectOnClick(event: MouseEvent<HTMLTableRowElement>) {
        const onButton = (event.target as Element).closest("button");
        if (!onButton && !selectedTextIn(event.currentTarget)) onSelect(mob.id);
    }

    function cellContent(column: Column) {
        if (column.key === "name") return <MobName mob={mob} selected={selected} onSelect={onSelect} />;
        if (column.render) return column.render(mob);
        const value = column.value(mob);
        return typeof value === "number" ? num(value) : value;
    }

    const rawLabel = `Show ${mob.name || mobId(mob.id)} in raw tree`;

    return (
        <tr
            id={`mob-${mob.id}`}
            onClick={selectOnClick}
            className={`scroll-mt-11 cursor-pointer transition-colors ${rowColour(selected, focused)}`}
        >
            <td className={`py-1 pl-4 pr-1 sm:pl-6 ${ROW_BORDER}`}>
                <span className="grid size-12 place-items-center overflow-hidden rounded-lg bg-zinc-100 dark:bg-zinc-800">
                    <img
                        src={spriteUrl}
                        alt=""
                        loading="lazy"
                        onError={hideBrokenSprite}
                        className="max-h-12 max-w-12 object-contain [image-rendering:pixelated]"
                    />
                </span>
            </td>
            {COLUMNS.map((column) => (
                <td
                    key={column.key}
                    className={`px-3 py-1 ${ROW_BORDER} ${column.numeric ? "text-right tabular-nums" : ""}`}
                >
                    {cellContent(column)}
                </td>
            ))}
            {onShowRaw && (
                <td className={`sticky right-0 bg-inherit px-2 py-1 ${ROW_BORDER}`}>
                    <button
                        type="button"
                        onClick={() => onShowRaw(mob.id)}
                        aria-label={rawLabel}
                        title={rawLabel}
                        className="btn-icon block"
                    >
                        <Archive className="size-4" />
                    </button>
                </td>
            )}
        </tr>
    );
});

/** A mob's name, which opens its details, with its badges, id and the mob it borrows its animations from. */
function MobName({ mob, selected, onSelect }: { mob: Mob; selected: boolean; onSelect: (id: number) => void }) {
    return (
        <span className="flex min-w-48 flex-col">
            <span className="flex items-baseline gap-2">
                <button
                    type="button"
                    onClick={() => onSelect(mob.id)}
                    aria-expanded={selected}
                    title="Show its details"
                    className={NAME_BUTTON}
                >
                    {mob.name || <span className="font-normal italic text-zinc-400">(unnamed)</span>}
                </button>
                {mob.boss && (
                    <span className={`${BADGE} bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300`}>Boss</span>
                )}
                {mob.undead && (
                    <span className={`${BADGE} bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300`}>
                        Undead
                    </span>
                )}
            </span>
            <span className="font-mono text-xs tabular-nums text-zinc-500">
                {mobId(mob.id)}
                {mob.link != null && <span title="Borrows its animations from this mob"> → {mobId(mob.link)}</span>}
            </span>
        </span>
    );
}
