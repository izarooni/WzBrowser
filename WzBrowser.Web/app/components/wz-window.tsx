import { memo, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { useConnection } from "../lib/connection";
import type { OpenedFile } from "../lib/api";
import { LibraryScopeProvider, tableTopOf, type TableTop } from "../lib/library-api";
import { folderPath } from "../lib/paths";
import { MIN_H, MIN_W, useActions, useWorkspaceData, type View, type Win, type WindowRequest } from "../lib/workspace";
import { Archive, Download, Maximize, Minus, Plus, Restore, Undo, XMark } from "./icons";
import { CanvasGallery } from "./canvas-gallery";
import { CharacterBrowser } from "./character-browser";
import { CommodityEditor } from "./commodity-editor";
import { MapEditor } from "./map-editor";
import { MobLocationTable } from "./mob-locations";
import { MobTable } from "./mob-table";
import { NodeTree } from "./node-tree";
import { NpcTable } from "./npc-table";
import { QuestBrowser } from "./quest-browser";

type Gesture =
    | { kind: "move"; sx: number; sy: number; x: number; y: number }
    | { kind: "resize"; sx: number; sy: number; w: number; h: number; dx: boolean; dy: boolean };

interface DataView {
    label: string;
    /** The health check's flag saying a pinned library has this data. */
    has: "mobs" | "mobLocations" | "npcs";
    /** `onOpenRaw` shows a path in the window's raw tree; undefined on a browse-only server. */
    view: (fileId: string, onOpenRaw?: (path: string) => void) => ReactNode;
}

/**
 * The library table a file gets as a tab (see {@link tableTopOf}). The tables read the pinned library, or without one
 * the install the file sits in, from disk: only the Mobs table shows unsaved edits.
 */
const DATA_VIEWS: Record<TableTop, DataView> = {
    mob: {
        label: "Mobs",
        has: "mobs",
        view: (fileId, onOpenRaw) => <MobTable focus={null} fileId={fileId} onOpenRaw={onOpenRaw} />,
    },
    etc: { label: "Mob Locations", has: "mobLocations", view: () => <MobLocationTable focus={null} /> },
    npc: {
        label: "NPCs",
        has: "npcs",
        view: (fileId, onOpenRaw) => <NpcTable fileId={fileId} onOpenRaw={onOpenRaw} />,
    },
};

/** The library table a file's window offers as a tab, if any. */
function dataViewOf(file: OpenedFile, connection: ReturnType<typeof useConnection>) {
    const tableTop = tableTopOf(file);
    if (!tableTop) return undefined;
    const definition = DATA_VIEWS[tableTop];
    // An older server doesn't say whether the file has MobLocation.img, so its Etc files follow the rule below.
    if (tableTop === "etc" && file.hasMobLocations !== undefined)
        return file.hasMobLocations ? definition : undefined;
    // A pinned library says up front which data it has. Without one the table reads this file's install, which can't
    // be told without reading it, so the tab is offered and the table says when there's nothing.
    if (!connection.library || connection[definition.has]) return definition;
    return undefined;
}

/** The name of a file's own view's tab, or null when it only has the raw tree. */
function mainLabelOf(kind: OpenedFile["kind"] | undefined) {
    switch (kind) {
        case "quest": return "Quests";
        case "etc": return "Commodity";
        case "canvas":
        case "character":
        case "item": return "Thumbnails";
        case "skill": return "Skills";
        case "map": return "Map editor";
        default: return null;
    }
}

/** The picked tab, or before one is picked (or once it's gone), the raw tree if offered, else the first view. */
function currentViewOf(tab: View | null, views: View[]) {
    if (tab && views.includes(tab)) return tab;
    if (views.includes("raw")) return "raw";
    return views[0];
}

function addView(views: ReadonlySet<View>, view: View) {
    if (views.has(view)) return views;
    return new Set(views).add(view);
}

/**
 * A file's own view: the quest browser, the _Canvas gallery, the Character/Item/Skill thumbnails, the map editor, or
 * Commodity.
 */
function MainView({ file, request, onOpenRaw }: {
    file: OpenedFile;
    /** What a link last asked the window to show. */
    request?: WindowRequest;
    onOpenRaw?: (path: string) => void;
}) {
    switch (file.kind) {
        case "quest":
            return (
                <QuestBrowser
                    fileId={file.id}
                    revision={file.revision}
                    onOpenRaw={onOpenRaw}
                    focus={request?.view === "main" ? request : null}
                />
            );
        case "canvas":
            return <CanvasGallery fileId={file.id} revision={file.revision} onOpenRaw={onOpenRaw} />;
        case "character":
        case "item":
        case "skill":
            return <CharacterBrowser fileId={file.id} kind={file.kind} revision={file.revision} onOpenRaw={onOpenRaw} />;
        case "map":
            return <MapEditor fileId={file.id} revision={file.revision} onOpenRaw={onOpenRaw} />;
        default:
            return <CommodityEditor fileId={file.id} revision={file.revision} onOpenRaw={onOpenRaw} />;
    }
}


/**
 * A floating, draggable, resizable window showing one open WZ file. `pan` is where the canvas is, for a maximized window
 * to stay over the visible part of it; null for any other.
 */
export const WzWindow = memo(function WzWindow({ win, focused, pan }: {
    win: Win;
    focused: boolean;
    pan: { x: number; y: number } | null;
}) {
    const actions = useActions();
    const { files } = useWorkspaceData();
    const connection = useConnection();
    const { browseOnly } = connection;
    const file = files[win.fileId];
    const gesture = useRef<Gesture | null>(null);
    const toggleMaximized = () =>
        actions.patchWindow(win.fileId, { maximized: win.collapsed || !win.maximized, collapsed: false });
    let place: CSSProperties;
    // Sized by CSS, so it follows the page as that's resized.
    if (pan) place = { left: -pan.x, top: -pan.y, width: "100%", height: "100%" };
    else place = { left: win.x, top: win.y, width: win.w, height: win.collapsed ? undefined : win.h };
    // Quest archives get the quest browser, Etc.wz the Commodity table, and _Canvas and Character files their
    // thumbnails, each a tab next to the raw tree.
    const mainLabel = mainLabelOf(file?.kind);
    // Mob, Etc and Npc files (or their modular parts) also get the library's table for that data,
    // browse-only or not.
    const dataView = file && dataViewOf(file, connection);
    const views: View[] = [];
    if (mainLabel) views.push("main");
    if (dataView) views.push("data");
    if (!browseOnly) views.push("raw");
    // Null until a tab is picked: the raw tree is shown (the first view for browse-only viewers), even once the file
    // (and with it the views) has loaded.
    const [tab, setTab] = useState<View | null>(null);
    const current = currentViewOf(tab, views);
    const { request } = win;
    useEffect(function showRequested() {
        if (request) setTab(request.view);
    }, [request]);
    // The main and data views read other files (the NPC table reads Quest.wz, the map editor Npc.wz, ...), so each is
    // only mounted once shown, then kept to hold its state.
    const [shown, setShown] = useState<ReadonlySet<View>>(() => new Set());
    useEffect(function keepShownMounted() {
        if (current) setShown((previous) => addView(previous, current));
    }, [current]);
    const isMounted = (view: View) => current === view || shown.has(view);

    function showInRawTree(path: string) {
        setTab("raw");
        actions.reveal(win.fileId, path);
    }

    function tabLabel(view: View) {
        if (view === "main") return mainLabel;
        if (view === "data") return dataView!.label;
        return "Raw tree";
    }

    // Browse-only viewers get the main view alone: no tabs, no raw tree, no "show in raw tree" buttons.
    const openRaw = browseOnly ? undefined : showInRawTree;

    const begin = (e: PointerEvent<HTMLElement>, g: Gesture) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        gesture.current = g;
    };

    const track = (e: PointerEvent<HTMLElement>) => {
        const g = gesture.current;
        if (!g) return;
        const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
        if (g.kind === "move") actions.patchWindow(win.fileId, { x: g.x + dx, y: g.y + dy });
        else actions.patchWindow(win.fileId, {
            ...(g.dx ? { w: Math.max(MIN_W, g.w + dx) } : {}),
            ...(g.dy ? { h: Math.max(MIN_H, g.h + dy) } : {}),
        });
    };

    const end = (e: PointerEvent<HTMLElement>) => {
        gesture.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    };

    const handle = (dx: boolean, dy: boolean, cls: string) => (
        <div
            onPointerDown={(e) => begin(e, { kind: "resize", sx: e.clientX, sy: e.clientY, w: win.w, h: win.h, dx, dy })}
            onPointerMove={track}
            onPointerUp={end}
            onPointerCancel={end}
            className={`absolute z-10 touch-none ${cls}`}
        />
    );

    const folder = file && folderPath(file.path);

    return (
        <section
            aria-label={file?.name ?? "WZ file"}
            onPointerDownCapture={() => actions.focusWindow(win.fileId)}
            style={{ ...place, zIndex: win.z }}
            className={`pointer-events-auto absolute flex flex-col border ${pan ? "" : "rounded-2xl"} bg-white transition-shadow dark:bg-zinc-900 ${
                focused
                    ? "border-accent-400/70 shadow-2xl shadow-zinc-900/20 ring-1 ring-accent-400/40 dark:shadow-black/60"
                    : "border-zinc-200 shadow-lg shadow-zinc-900/10 dark:border-zinc-800 dark:shadow-black/40"
            }`}
        >
            {/* Clipping lives here, not on the frame, so the resize handles can overhang the rounded border. */}
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${pan ? "" : "rounded-[15px]"}`}>
            <header
                onPointerDown={(e) => {
                    if (pan || (e.target as HTMLElement).closest("button")) return;
                    begin(e, { kind: "move", sx: e.clientX, sy: e.clientY, x: win.x, y: win.y });
                }}
                onPointerMove={track}
                onPointerUp={end}
                onPointerCancel={end}
                onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest("button")) toggleMaximized(); }}
                className={`flex h-14 shrink-0 touch-none select-none items-center gap-3 border-b border-zinc-100 bg-zinc-50/80 px-4 dark:border-zinc-800 dark:bg-zinc-950/50 ${
                    pan ? "" : "cursor-grab active:cursor-grabbing"
                }`}
            >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600 dark:bg-accent-600/15 dark:text-accent-400">
                    <Archive className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 items-baseline gap-3">
                    <h2 className="truncate text-sm font-semibold" title={file?.path}>{file?.name ?? "…"}</h2>
                    {file && <span className="hidden shrink-0 text-xs text-zinc-500 sm:inline">{file.encryption} · v{file.version}</span>}
                    {/* Right to left, so a path that doesn't fit loses its start and keeps the folder that tells installs apart. */}
                    {folder && (
                        <span title={file?.path} dir="rtl" className="min-w-0 shrink-[99999] truncate text-left font-mono text-[11px] text-zinc-500">
                            <bdi dir="ltr">{folder}</bdi>
                        </span>
                    )}
                    {file?.dirty && (
                        <span
                            title="Edits are in memory only. Save writes a new file; the original is never changed."
                            className="shrink-0 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                        >
                            Unsaved
                        </span>
                    )}
                </div>

                {file?.dirty && (
                    <>
                        <button type="button" onClick={() => void actions.save(win.fileId)} title="Save as a new file (Ctrl+S)"
                            className="flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-accent-700">
                            <Download className="size-3.5" />Save
                        </button>
                        <button type="button" onClick={() => void actions.revert(win.fileId)} aria-label="Discard changes" title="Discard all unsaved changes" className="btn-icon">
                            <Undo className="size-4" />
                        </button>
                    </>
                )}
                <button type="button" onClick={() => actions.patchWindow(win.fileId, { collapsed: !win.collapsed })}
                    aria-label={win.collapsed ? "Expand window" : "Collapse window"} className="btn-icon">
                    {win.collapsed ? <Plus className="size-4" /> : <Minus className="size-4" />}
                </button>
                <button type="button" onClick={toggleMaximized}
                    aria-label={pan ? "Restore window" : "Maximize window"} title={pan ? "Restore" : "Maximize"} className="btn-icon">
                    {pan ? <Restore className="size-4" /> : <Maximize className="size-4" />}
                </button>
                <button type="button" onClick={() => void actions.closeWindow(win.fileId)} aria-label="Close file" className="btn-icon hover:bg-rose-100 hover:text-rose-700 dark:hover:bg-rose-500/20">
                    <XMark className="size-4" />
                </button>
            </header>

            {!win.collapsed && views.length > 1 && (
                <div role="tablist" aria-label="View" className="flex shrink-0 gap-1 border-b border-zinc-100 px-4 pt-2 dark:border-zinc-800">
                    {views.map((view) => (
                        <button
                            key={view}
                            type="button"
                            role="tab"
                            aria-selected={current === view}
                            onClick={() => setTab(view)}
                            className={`-mb-px rounded-t-lg border-b-2 px-4 py-2 text-[13px] font-medium transition ${
                                current === view
                                    ? "border-accent-500 text-accent-700 dark:text-accent-300"
                                    : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                            }`}
                        >
                            {tabLabel(view)}
                        </button>
                    ))}
                </div>
            )}
            {/* Once shown, the views stay mounted (the inactive ones are hidden) so they keep their state and the raw
                tree can be revealed from the main view. */}
            {!win.collapsed && file && mainLabel && isMounted("main") && (
                <div className={current === "main" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                    <MainView file={file} request={request} onOpenRaw={openRaw} />
                </div>
            )}
            {!win.collapsed && dataView && isMounted("data") && (
                <div className={current === "data" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                    <LibraryScopeProvider fileId={win.fileId}>{dataView.view(win.fileId, openRaw)}</LibraryScopeProvider>
                </div>
            )}
            {!win.collapsed && !browseOnly && (
                <div className={current === "raw" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                    <NodeTree fileId={win.fileId} />
                </div>
            )}
            {!win.collapsed && views.length === 0 && (
                <p className="grid flex-1 place-items-center p-8 text-center text-sm text-zinc-500">This file has no view of its own.</p>
            )}
            </div>

            {!win.collapsed && !pan && (
                <>
                    {handle(true, false, "-right-1.5 top-14 bottom-4 w-3 cursor-ew-resize")}
                    {handle(false, true, "-bottom-1.5 left-4 right-4 h-3 cursor-ns-resize")}
                    {handle(true, true, "-bottom-2 -right-2 size-6 cursor-nwse-resize")}
                </>
            )}
        </section>
    );
});
