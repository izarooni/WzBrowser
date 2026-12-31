import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { FilePicker } from "../components/file-picker";
import { onFilesRead, type LookupKind, type NodeCreate, type NodeEdit, type OpenedFile, type WzNode } from "./api";
import { useConnection } from "./connection";
import { tableTopOf } from "./library-api";
import { baseName, parentPath } from "./paths";
import { errorMessage } from "./errors";

// ------------------------------------------------------------------ windows

/** The file's own view ("main"), the library's table for its kind of data ("data"), and the raw tree. */
export type View = "main" | "data" | "raw";

/** What a link asks a window to show: its raw tree, or a quest archive's quest. */
export type WindowRequest = { view: "raw" } | { view: "main"; quest: number };

export interface Win {
    fileId: string;
    x: number;
    y: number;
    w: number;
    h: number;
    z: number;
    collapsed: boolean;
    /** Fills the canvas, keeping its place and size for when it's restored. */
    maximized: boolean;
    /** The last thing a link asked it to show; a new object each time. */
    request?: WindowRequest;
}
type Layout = Pick<Win, "x" | "y" | "w" | "h" | "collapsed" | "maximized">;

type WindowPatch = Partial<Layout & Pick<Win, "request">>;

interface State { wins: Win[]; zTop: number; pan: { x: number; y: number } }

type Action =
    | { type: "add"; fileId: string; layout: Layout }
    | { type: "remove"; id: string }
    | { type: "keep"; ids: string[] }
    | { type: "focus"; id: string }
    | { type: "patch"; id: string; patch: WindowPatch }
    | { type: "pan"; x: number; y: number }
    | { type: "tidy" };

export const MIN_W = 380;
export const MIN_H = 280;
const LAYOUT_KEY = "wzbrowser.layout.v1";

function reducer(s: State, a: Action): State {
    switch (a.type) {
        case "add":
            return { ...s, zTop: s.zTop + 1, wins: [...s.wins, { fileId: a.fileId, ...a.layout, z: s.zTop + 1 }] };
        case "remove":
            return { ...s, wins: s.wins.filter((w) => w.fileId !== a.id) };
        case "keep":
            return { ...s, wins: s.wins.filter((w) => a.ids.includes(w.fileId)) };
        case "focus": {
            const top = s.wins.reduce((m, w) => Math.max(m, w.z), 0);
            const cur = s.wins.find((w) => w.fileId === a.id);
            if (!cur || cur.z === top) return s; // already on top: keep object identity so nothing re-renders
            return { ...s, zTop: top + 1, wins: s.wins.map((w) => (w.fileId === a.id ? { ...w, z: top + 1 } : w)) };
        }
        case "patch":
            return { ...s, wins: s.wins.map((w) => (w.fileId === a.id ? { ...w, ...a.patch } : w)) };
        case "pan":
            return { ...s, pan: { x: a.x, y: a.y } };
        case "tidy":
            return {
                ...s,
                pan: { x: 0, y: 0 },
                wins: s.wins.map((w, i) => ({ ...w, x: 32 + (i % 10) * 36, y: 32 + (i % 10) * 36, collapsed: false, maximized: false })),
            };
    }
}

/** Where a window of `size` starts along one side of the canvas: centred, nudged by `cascade`, kept 16px inside. */
function centred(size: number, canvasSize: number, cascade: number) {
    return Math.max(16, Math.min((canvasSize - size) / 2 + cascade, canvasSize - size - 16));
}

function readLayouts(): { pan: { x: number; y: number }; wins: Record<string, Layout> } {
    try {
        const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null");
        if (raw && typeof raw === "object") return { pan: raw.pan ?? { x: 0, y: 0 }, wins: raw.wins ?? {} };
    } catch { /* ignore */ }
    return { pan: { x: 0, y: 0 }, wins: {} };
}

// ------------------------------------------------------------------ clipboard, events, toasts

export interface ClipItem { fileId: string; path: string; name: string; type: WzNode["type"]; cut: boolean }

export interface TreeEvent {
    /** Folders whose children should be re-fetched. */
    reload?: string[];
    /** Node to expand to, select and scroll into view. */
    reveal?: string;
    /** Drop everything and reload from the root (after a revert). */
    reset?: boolean;
    /** Re-fetch this folder and every folder under it that has been fetched (after an import). */
    reloadUnder?: string;
}

/** The nodes being dragged right now. Drag data can't be read during dragover, so it's kept here. */
export const dnd: { current: ClipItem[] | null } = { current: null };

interface Toast { id: number; kind: "info" | "success" | "error"; text: string }
const DELETE_BODY = "It is removed from the open file in memory only. Nothing on disk changes until you save, and you can discard all edits with Revert.";

interface ConfirmOptions {
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    /** A third button between Cancel and the confirm button. */
    alternativeLabel?: string;
}
type ConfirmAnswer = "cancel" | "alternative" | "confirm";
/** What to do with added nodes whose names are already taken. */
type ClashChoice = "cancel" | "keepBoth" | "replace";

/** Window geometry. Changes on every pointer move while dragging, so it lives in its own context. */
interface LayoutState { wins: Win[]; pan: { x: number; y: number } }
/** Open files and the clipboard. Rarely changes. */
interface DataState { files: Record<string, OpenedFile>; clipboard: ClipItem | null }
/** Stable for the lifetime of the connection, so consumers never re-render because of it. */
interface Actions {
    setClipboard: (item: ClipItem | null) => void;
    openFile: (file: OpenedFile) => void;
    closeWindow: (id: string) => Promise<void>;
    focusWindow: (id: string) => void;
    patchWindow: (id: string, patch: WindowPatch) => void;
    setPan: (x: number, y: number) => void;
    tidy: () => void;
    openPicker: () => void;
    /** Copies or moves one node, or several in order, into `targetPath`. */
    paste: (targetFileId: string, targetPath: string, src: ClipItem | ClipItem[], move: boolean) => Promise<void>;
    /**
     * Asks, then deletes a node. `strings`: also delete String's names for it, opening each String file changed (this
     * file's window stays in front); `body` replaces the dialog's text; `unasked` deletes without asking. Resolves true
     * once deleted.
     */
    deleteNode: (
        fileId: string,
        path: string,
        name: string,
        opts?: { strings?: boolean; body?: string; unasked?: boolean },
    ) => Promise<boolean>;
    /** Asks once, then deletes each node in turn. Resolves the paths deleted. */
    deleteNodes: (fileId: string, paths: string[]) => Promise<string[]>;
    /** Renames a property and/or sets its value, then selects it at its (possibly new) path. False if it failed. */
    editNode: (fileId: string, path: string, edit: NodeEdit) => Promise<boolean>;
    /** Adds a property under `parent` and reveals it. Resolves false when the server refused it. */
    createNode: (fileId: string, parent: string, create: NodeCreate) => Promise<boolean>;
    /** Replaces a canvas' picture with an image file. */
    setCanvasImage: (fileId: string, path: string, image: Blob, quality?: string) => Promise<boolean>;
    /** Imports a zip of folders and PNGs into a node, then reports what changed and what was skipped. */
    importZip: (fileId: string, path: string, zip: File) => Promise<void>;
    /** Imports server XML files, asking first whether to replace nodes of the same names, keep both, or cancel. */
    /** `select`: paths from `path` of the nodes to import; omitted imports everything. */
    importXml: (fileId: string, path: string, files: File[], select?: string[]) => Promise<void>;
    save: (fileId: string) => Promise<void>;
    revert: (fileId: string) => Promise<void>;
    subscribe: (fileId: string, cb: (e: TreeEvent) => void) => () => void;
    /**
     * Expand the raw tree of a file to a node and select it. If the file's window hasn't mounted its tree yet
     * (it was just opened), the request is kept and handed over by `takePendingReveal`.
     */
    reveal: (fileId: string, path: string) => void;
    takePendingReveal: (fileId: string) => string | undefined;
    /** Pans the canvas if the file's window is off screen, and focuses it. */
    showWindow: (fileId: string) => void;
    /** Records an edit made by a view other than the raw tree: updates the file and refreshes those tree folders. */
    edited: (file: OpenedFile, reload: string[]) => void;
    /** Records that files changed in ways that aren't known here (undoing), and refreshes their trees. */
    refreshed: (files: OpenedFile[]) => void;
    /** Follows a link from a quest archive: opens the file holding the item/NPC/mob/map/skill and reveals it there. */
    followRef: (questFileId: string, kind: LookupKind, id: number) => Promise<void>;
    /** Shows a node of a file in its window's raw tree, opening the window if it has none. */
    openAt: (file: OpenedFile, path: string) => void;
    /** Shows a quest in its archive's window, opening the archive (by its path on disk) if needed. */
    openQuest: (archivePath: string, quest: number) => Promise<void>;
    toast: (kind: Toast["kind"], text: string) => void;
    /** Asks in the shared dialog; resolves true when confirmed. */
    confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

const LayoutCtx = createContext<LayoutState | null>(null);
const DataCtx = createContext<DataState | null>(null);
const ActionsCtx = createContext<Actions | null>(null);

function need<T>(v: T | null): T {
    if (!v) throw new Error("Workspace hooks must be used inside <WorkspaceProvider>");
    return v;
}
export const useLayout = () => need(useContext(LayoutCtx));
export const useWorkspaceData = () => need(useContext(DataCtx));
export const useActions = () => need(useContext(ActionsCtx));


export function WorkspaceProvider({ children }: { children: ReactNode }) {
    const { api, status } = useConnection();
    const [state, dispatch] = useReducer(reducer, { wins: [], zTop: 0, pan: { x: 0, y: 0 } });
    const [files, setFiles] = useState<Record<string, OpenedFile>>({});
    const [clipboard, setClipboard] = useState<ClipItem | null>(null);
    const [toasts, setToasts] = useState<Toast[]>([]);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [confirmState, setConfirmState] = useState<{ opts: ConfirmOptions; resolve: (v: ConfirmAnswer) => void } | null>(null);

    const layouts = useRef<Record<string, Layout>>({});
    const listeners = useRef(new Map<string, Set<(e: TreeEvent) => void>>());
    const stateRef = useRef(state);
    stateRef.current = state;
    const filesRef = useRef(files);
    filesRef.current = files;
    const loaded = useRef(false);

    // Restore remembered window positions and pan once on the client.
    useEffect(() => {
        const saved = readLayouts();
        layouts.current = saved.wins;
        dispatch({ type: "pan", x: saved.pan.x, y: saved.pan.y });
        loaded.current = true;
    }, []);

    // Remember layout (debounced).
    useEffect(() => {
        if (!loaded.current) return;
        const t = setTimeout(() => {
            const wins: Record<string, Layout> = { ...layouts.current };
            for (const w of state.wins) {
                const { x, y, w: width, h: height, collapsed, maximized } = w;
                wins[w.fileId] = { x, y, w: width, h: height, collapsed, maximized };
            }
            layouts.current = wins;
            try { localStorage.setItem(LAYOUT_KEY, JSON.stringify({ pan: state.pan, wins })); } catch { /* not persisted */ }
        }, 300);
        return () => clearTimeout(t);
    }, [state.wins, state.pan]);

    const toast = useCallback((kind: Toast["kind"], text: string) => {
        const id = Date.now() + Math.random();
        setToasts((t) => [...t.slice(-3), { id, kind, text }]);
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4000);
    }, []);

    const upsert = useCallback((...list: (OpenedFile | null | undefined)[]) => {
        setFiles((cur) => {
            const next = { ...cur };
            for (const f of list) if (f) next[f.id] = f;
            return next;
        });
    }, []);

    const emit = useCallback((fileId: string, e: TreeEvent) => {
        listeners.current.get(fileId)?.forEach((cb) => cb(e));
    }, []);

    const pendingReveals = useRef(new Map<string, string>());

    const reveal = useCallback((fileId: string, path: string) => {
        if (listeners.current.get(fileId)?.size) emit(fileId, { reveal: path });
        else pendingReveals.current.set(fileId, path);
    }, [emit]);

    const takePendingReveal = useCallback((fileId: string) => {
        const path = pendingReveals.current.get(fileId);
        pendingReveals.current.delete(fileId);
        return path;
    }, []);

    const showWindow = useCallback((fileId: string) => {
        const s = stateRef.current;
        const w = s.wins.find((x) => x.fileId === fileId);
        if (!w) return;
        dispatch({ type: "focus", id: fileId });
        if (w.maximized && !w.collapsed) return;
        // Keep the title bar in view: if the window sits (mostly) off screen, pan so it's near the top left.
        const sx = w.x + s.pan.x, sy = w.y + s.pan.y;
        if (sx < 0 || sy < 0 || sx > window.innerWidth - 240 || sy > window.innerHeight - 160)
            dispatch({ type: "pan", x: 48 - w.x, y: 32 - w.y });
    }, []);

    const subscribe = useCallback((fileId: string, cb: (e: TreeEvent) => void) => {
        let set = listeners.current.get(fileId);
        if (!set) listeners.current.set(fileId, (set = new Set()));
        set.add(cb);
        return () => { set!.delete(cb); };
    }, []);

    const addWindow = useCallback((file: OpenedFile) => {
        const state = stateRef.current;
        const saved = layouts.current[file.id];
        // Quest archives show a list beside a detail pane, and Etc.wz and the files with a library table a wide table,
        // so they open bigger than a plain tree.
        const plain = file.kind === "generic" && !tableTopOf(file);
        // Open in the middle of the visible canvas, whatever the pan, so a new window never lands off screen.
        // A remembered size is kept but not a remembered position. Each open window nudges the next one down
        // and right so several opened in a row don't stack exactly.
        const canvas = document.querySelector("[data-canvas]")?.getBoundingClientRect();
        const canvasWidth = canvas?.width ?? window.innerWidth;
        const canvasHeight = canvas?.height ?? window.innerHeight;
        const width = Math.max(320, Math.min(saved?.w ?? (plain ? 680 : 980), canvasWidth - 32));
        const height = Math.max(200, Math.min(saved?.h ?? (plain ? 560 : 620), canvasHeight - 32));
        const cascade = (state.wins.length % 6) * 28;
        const layout = {
            x: Math.round(centred(width, canvasWidth, cascade) - state.pan.x),
            y: Math.round(centred(height, canvasHeight, cascade) - state.pan.y),
            w: width,
            h: height,
            collapsed: false,
            maximized: false,
        };
        dispatch({ type: "add", fileId: file.id, layout });
    }, []);

    // Sync with what the API has open, closing windows for files it no longer has. Files it already had open
    // (e.g. before a page reload) don't get windows: the page starts empty until a file is opened.
    useEffect(() => {
        if (status !== "online") return;
        let cancelled = false;
        api.files().then((list) => {
            if (cancelled) return;
            setFiles(Object.fromEntries(list.map((f) => [f.id, f])));
            dispatch({ type: "keep", ids: list.map((f) => f.id) });
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [api, status]);

    // A file read on behalf of an open one (String.wz for names, Npc.wz for an NPC, ...) gets a window of its own,
    // opened behind the one in front. Once per page load: closing it means the next lookup doesn't bring it back.
    const autoOpened = useRef(new Set<string>());
    useEffect(function openFilesRead() {
        if (status !== "online") return;

        const hasWindow = (fileId: string) => stateRef.current.wins.some((win) => win.fileId === fileId);

        function frontWindow() {
            let front: Win | null = null;
            for (const win of stateRef.current.wins)
                if (!front || win.z > front.z) front = win;
            return front;
        }

        function openBehind(file: OpenedFile) {
            if (hasWindow(file.id)) return;
            const front = frontWindow();
            upsert(file);
            addWindow(file);
            if (front) dispatch({ type: "focus", id: front.fileId });
        }

        function skipUnopenable() {
            // A browse-only server only opens files with a view of their own: the others get no window.
        }

        function openRead(paths: string[]) {
            for (const path of paths) {
                const key = path.toLowerCase();
                if (autoOpened.current.has(key)) continue;
                autoOpened.current.add(key);
                const known = Object.values(filesRef.current).find((file) => file.path.toLowerCase() === key);
                if (known && hasWindow(known.id)) continue;
                api.open(path, null).then(openBehind, skipUnopenable);
            }
        }

        return onFilesRead(openRead);
    }, [api, status, upsert, addWindow]);

    const openFile = useCallback((file: OpenedFile) => {
        upsert(file);
        if (stateRef.current.wins.some((w) => w.fileId === file.id)) dispatch({ type: "focus", id: file.id });
        else addWindow(file);
    }, [upsert, addWindow]);

    /** Brings a file's window to the front, opening it if needed, showing what's asked for. */
    const showInWindow = useCallback(function showInWindow(file: OpenedFile, request: WindowRequest) {
        openFile(file);
        dispatch({ type: "patch", id: file.id, patch: { request, collapsed: false } });
        // The window may have just been created; wait a frame so it exists before measuring it.
        requestAnimationFrame(() => showWindow(file.id));
    }, [openFile, showWindow]);

    const openAt = useCallback<Actions["openAt"]>(function openAt(file, path) {
        showInWindow(file, { view: "raw" });
        reveal(file.id, path);
    }, [showInWindow, reveal]);

    const openQuest = useCallback<Actions["openQuest"]>(async function openQuest(archivePath, quest) {
        try {
            showInWindow(await api.open(archivePath, null), { view: "main", quest });
        } catch (reason) {
            toast("error", errorMessage(reason));
        }
    }, [api, showInWindow, toast]);

    const followRef = useCallback<Actions["followRef"]>(async (questFileId, kind, id) => {
        try {
            const r = await api.openRef(questFileId, kind, id);
            openAt(r.file, r.path);
        } catch (e) {
            toast("error", errorMessage(e));
        }
    }, [api, openAt, toast]);

    const edited = useCallback<Actions["edited"]>((file, reload) => {
        upsert(file);
        emit(file.id, { reload });
    }, [upsert, emit]);

    const refreshed = useCallback<Actions["refreshed"]>((changed) => {
        upsert(...changed);
        for (const file of changed) emit(file.id, { reloadUnder: "" });
    }, [upsert, emit]);

    const ask = useCallback((opts: ConfirmOptions) => new Promise<ConfirmAnswer>((resolve) => setConfirmState({ opts, resolve })), []);
    const confirm = useCallback(async (opts: ConfirmOptions) => (await ask(opts)) === "confirm", [ask]);
    const answer = (v: ConfirmAnswer) => { confirmState?.resolve(v); setConfirmState(null); };

    /** Asks what to do about added nodes whose names are already taken here. */
    const askAboutClashes = useCallback(async (clashes: string[]): Promise<ClashChoice> => {
        const names = clashes.map((c) => `“${c}”`).join(", ");
        let title = `Replace ${clashes.length} nodes?`;
        let body = `${names} already exist here.`;
        if (clashes.length === 1) {
            title = `Replace ${names}?`;
            body = `${names} already exists here.`;
        }
        const choice = await ask({
            title,
            body: `${body} Replace, or keep both and add renamed copies.`,
            confirmLabel: "Replace",
            alternativeLabel: "Keep both",
            danger: true,
        });
        if (choice === "confirm") return "replace";
        if (choice === "alternative") return "keepBoth";
        return "cancel";
    }, [ask]);

    const closeWindow = useCallback(async (id: string) => {
        const f = filesRef.current[id];
        if (f?.dirty && !(await confirm({
            title: `Close ${f.name}?`,
            body: "It has unsaved changes that will be lost. Use Save first to write them to a new file.",
            confirmLabel: "Close and discard",
            danger: true,
        }))) return;
        // The window goes first, so its views stop asking for a file that's closed.
        flushSync(() => {
            dispatch({ type: "remove", id });
            setFiles((cur) => { const { [id]: _gone, ...rest } = cur; return rest; });
            setClipboard((c) => (c?.fileId === id ? null : c));
        });
        await api.close(id).catch(() => {});
    }, [api, confirm]);

    /** When pasted nodes share names with what's already in the target, asks whether to replace those, keep both, or cancel. */
    const askToReplace = useCallback(async (targetFileId: string, targetPath: string, list: ClipItem[]): Promise<ClashChoice> => {
        let existing: WzNode[];
        try {
            existing = await api.children(targetFileId, targetPath);
        } catch {
            return "keepBoth";
        }
        const taken = new Set(existing.map((n) => n.name));
        // A node pasted into its own folder only clashes with itself, so it's renamed (copied) or stays put (moved).
        const isItself = (item: ClipItem) => item.fileId === targetFileId && parentPath(item.path) === targetPath;
        const clashes = list.filter((item) => taken.has(item.name) && !isItself(item));
        if (clashes.length === 0) return "keepBoth";
        return askAboutClashes(clashes.map((c) => c.name));
    }, [api, askAboutClashes]);

    const paste = useCallback<Actions["paste"]>(async (targetFileId, targetPath, src, move) => {
        const list = Array.isArray(src) ? src : [src];
        const choice = await askToReplace(targetFileId, targetPath, list);
        if (choice === "cancel") return;
        const replace = choice === "replace";
        let done = 0, targetName = "", lastPath: string | undefined;
        // One at a time: each paste changes the files the next one reads.
        for (const item of list) {
            try {
                const r = await api.paste(targetFileId, { sourceId: item.fileId, sourcePath: item.path, targetPath, move, replace });
                upsert(r.file, r.sourceFile);
                targetName = r.file.name;
                lastPath = r.path;
                done++;
                if (move) {
                    emit(item.fileId, { reload: [parentPath(item.path)] });
                    setClipboard((c) => (c && c.fileId === item.fileId && c.path === item.path ? null : c));
                }
            } catch (e) {
                // With several nodes, say which one failed.
                if (list.length > 1) toast("error", `“${item.name}”: ${errorMessage(e)}`);
                else toast("error", errorMessage(e));
            }
        }
        if (!done) return;
        emit(targetFileId, { reload: [targetPath], reveal: lastPath });
        let what: string;
        if (list.length === 1) what = `“${list[0].name}”`;
        else if (done === list.length) what = `${done} nodes`;
        else what = `${done} of ${list.length} nodes`;
        toast("success", `${move ? "Moved" : "Copied"} ${what} into ${targetName}${targetPath ? "/" + targetPath : ""}`);
    }, [api, upsert, emit, toast, askToReplace]);

    const deleteNode = useCallback<Actions["deleteNode"]>(async (fileId, path, name, opts) => {
        const ok = opts?.unasked || await confirm({
            title: `Delete “${name}”?`,
            body: opts?.body ?? DELETE_BODY,
            confirmLabel: "Delete",
            danger: true,
        });
        if (!ok) return false;
        try {
            const r = await api.deleteNode(fileId, path, opts?.strings);
            upsert(r.file);
            emit(fileId, { reload: [parentPath(path)] });
            for (const s of r.strings) {
                // Each String file opens in its own window, where the change waits to be saved.
                openFile(s.file);
                emit(s.file.id, { reload: [...new Set(s.paths.map(parentPath))] });
            }
            if (r.strings.length > 0) {
                requestAnimationFrame(() => dispatch({ type: "focus", id: fileId }));
                const count = r.strings.reduce((n, s) => n + s.paths.length, 0);
                toast("success", `Deleted “${name}” and ${count === 1 ? "its entry" : `${count} entries`} in ${r.strings.map((s) => s.file.name).join(", ")}. Save each file to keep it.`);
            }
            return true;
        } catch (e) {
            toast("error", errorMessage(e));
            return false;
        }
    }, [api, confirm, upsert, emit, openFile, toast]);

    const deleteNodes = useCallback<Actions["deleteNodes"]>(async (fileId, paths) => {
        if (paths.length === 1) {
            const deleted = await deleteNode(fileId, paths[0], baseName(paths[0]));
            return deleted ? paths : [];
        }
        const ok = await confirm({ title: `Delete ${paths.length} nodes?`, body: DELETE_BODY, confirmLabel: "Delete", danger: true });
        if (!ok) return [];
        const deleted: string[] = [];
        for (const path of paths)
            if (await deleteNode(fileId, path, baseName(path), { unasked: true })) deleted.push(path);
        return deleted;
    }, [confirm, deleteNode]);

    const editNode = useCallback<Actions["editNode"]>(async (fileId, path, edit) => {
        try {
            const r = await api.editNode(fileId, path, edit);
            upsert(r.file);
            emit(fileId, { reload: [parentPath(path)], reveal: r.path });
            return true;
        } catch (e) {
            toast("error", errorMessage(e));
            return false;
        }
    }, [api, upsert, emit, toast]);

    const createNode = useCallback<Actions["createNode"]>(async (fileId, parent, create) => {
        try {
            const r = await api.createNode(fileId, parent, create);
            upsert(r.file);
            emit(fileId, { reload: [parent], reveal: r.path });
            return true;
        } catch (e) {
            toast("error", errorMessage(e));
            return false;
        }
    }, [api, upsert, emit, toast]);

    const setCanvasImage = useCallback<Actions["setCanvasImage"]>(async (fileId, path, image, quality) => {
        try {
            const r = await api.setPng(fileId, path, image, quality);
            upsert(r.file);
            emit(fileId, { reload: [parentPath(path), path], reveal: r.path });
            return true;
        } catch (e) {
            toast("error", errorMessage(e));
            return false;
        }
    }, [api, upsert, emit, toast]);

    const importZip = useCallback<Actions["importZip"]>(async (fileId, path, zip) => {
        toast("info", `Importing “${zip.name}”…`);
        try {
            const r = await api.importZip(fileId, path, zip);
            upsert(r.file);
            emit(fileId, { reloadUnder: path });
            const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
            const done = [r.images && plural(r.images, "image"), r.properties && plural(r.properties, "value"), r.created && `${plural(r.created, "new node")}`]
                .filter(Boolean).join(", ") || "nothing changed";
            if (!r.warnings.length) toast("success", `Imported “${zip.name}”: ${done}.`);
            else toast(r.images + r.properties + r.created ? "info" : "error",
                `Imported “${zip.name}”: ${done}. Skipped: ${r.warnings.slice(0, 3).join(" ")}${r.warnings.length > 3 ? ` …and ${r.warnings.length - 3} more.` : ""}`);
        } catch (e) {
            toast("error", errorMessage(e));
        }
    }, [api, upsert, emit, toast]);

    const importXml = useCallback<Actions["importXml"]>(async (fileId, path, files, select) => {
        let what = `${files.length} XML files`;
        if (files.length === 1) what = `“${files[0].name}”`;
        try {
            let r = await api.importXml(fileId, path, files, undefined, select);
            if (r.conflicts.length > 0) {
                const choice = await askAboutClashes(r.conflicts);
                if (choice === "cancel") return;
                let onClash: "Replace" | "KeepBoth" = "KeepBoth";
                if (choice === "replace") onClash = "Replace";
                r = await api.importXml(fileId, path, files, onClash, select);
            }
            upsert(r.file);
            emit(fileId, { reloadUnder: path });
            toast("success", `Imported ${what}: ${r.imported} ${r.imported === 1 ? "node" : "nodes"}.`);
        } catch (e) {
            toast("error", `Couldn't import ${what}: ${errorMessage(e)}`);
        }
    }, [api, askAboutClashes, upsert, emit, toast]);

    const save = useCallback(async (fileId: string) => {
        try {
            const r = await api.save(fileId);
            upsert(r.file);
            toast("success", `Saved a new file: ${r.path} (${(r.size / 1048576).toFixed(1)} MB). The original is untouched.`);
        } catch (e) {
            toast("error", errorMessage(e));
        }
    }, [api, upsert, toast]);

    const revert = useCallback(async (fileId: string) => {
        const ok = await confirm({
            title: "Discard all unsaved changes?",
            body: "The file is reloaded from disk and every edit made in this window is lost.",
            confirmLabel: "Discard changes",
            danger: true,
        });
        if (!ok) return;
        try {
            upsert(await api.revert(fileId));
            emit(fileId, { reset: true });
        } catch (e) {
            toast("error", errorMessage(e));
        }
    }, [api, confirm, upsert, emit, toast]);

    const layout = useMemo<LayoutState>(() => ({ wins: state.wins, pan: state.pan }), [state.wins, state.pan]);
    const data = useMemo<DataState>(() => ({ files, clipboard }), [files, clipboard]);
    const actions = useMemo<Actions>(() => ({
        setClipboard,
        openFile,
        closeWindow,
        focusWindow: (id) => dispatch({ type: "focus", id }),
        patchWindow: (id, patch) => dispatch({ type: "patch", id, patch }),
        setPan: (x, y) => dispatch({ type: "pan", x, y }),
        tidy: () => dispatch({ type: "tidy" }),
        openPicker: () => setPickerOpen(true),
        paste, deleteNode, deleteNodes, editNode, createNode, setCanvasImage, importZip, importXml, save, revert, subscribe, toast,
        reveal, takePendingReveal, showWindow, openAt, openQuest, followRef, edited, refreshed, confirm,
    }), [openFile, closeWindow, paste, deleteNode, deleteNodes, editNode, createNode, setCanvasImage, importZip, importXml, save, revert, subscribe, toast, reveal, takePendingReveal, showWindow, openAt, openQuest, followRef, edited, refreshed, confirm]);

    return (
        <ActionsCtx.Provider value={actions}>
        <DataCtx.Provider value={data}>
        <LayoutCtx.Provider value={layout}>
            {children}

            <FilePicker open={pickerOpen} onClose={() => setPickerOpen(false)} onOpened={(f) => { setPickerOpen(false); openFile(f); }} />

            <div className="pointer-events-none fixed bottom-6 right-6 z-[70] flex w-full max-w-sm flex-col gap-3">
                {toasts.map((t) => (
                    <div
                        key={t.id}
                        role={t.kind === "error" ? "alert" : "status"}
                        className={`pointer-events-auto rounded-2xl border px-5 py-4 text-sm leading-6 shadow-lg backdrop-blur ${
                            t.kind === "error"
                                ? "border-rose-200 bg-rose-50/95 text-rose-800 dark:border-rose-900 dark:bg-rose-950/90 dark:text-rose-200"
                                : t.kind === "success"
                                    ? "border-emerald-200 bg-emerald-50/95 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/90 dark:text-emerald-200"
                                    : "border-zinc-200 bg-white/95 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-200"
                        }`}
                    >
                        {t.text}
                    </div>
                ))}
            </div>

            <Dialog open={confirmState !== null} onClose={() => answer("cancel")} className="relative z-[80]">
                <DialogBackdrop transition className="fixed inset-0 bg-zinc-950/40 backdrop-blur-sm transition duration-150 data-[closed]:opacity-0" />
                <div className="fixed inset-0 flex items-center justify-center p-6">
                    <DialogPanel
                        transition
                        className="w-full max-w-md space-y-8 rounded-2xl border border-zinc-200 bg-white p-8 shadow-xl transition duration-150 data-[closed]:scale-95 data-[closed]:opacity-0 dark:border-zinc-800 dark:bg-zinc-900"
                    >
                        <div className="space-y-3">
                            <DialogTitle className="text-lg font-semibold">{confirmState?.opts.title}</DialogTitle>
                            <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{confirmState?.opts.body}</p>
                        </div>
                        <div className="flex justify-end gap-3">
                            <button type="button" className="btn-secondary" onClick={() => answer("cancel")}>Cancel</button>
                            {confirmState?.opts.alternativeLabel && (
                                <button type="button" className="btn-secondary" onClick={() => answer("alternative")}>
                                    {confirmState.opts.alternativeLabel}
                                </button>
                            )}
                            <button
                                type="button"
                                autoFocus
                                className={confirmState?.opts.danger ? `btn-primary bg-rose-600 hover:bg-rose-700 focus-visible:outline-rose-600` : "btn-primary"}
                                onClick={() => answer("confirm")}
                            >
                                {confirmState?.opts.confirmLabel}
                            </button>
                        </div>
                    </DialogPanel>
                </div>
            </Dialog>
        </LayoutCtx.Provider>
        </DataCtx.Provider>
        </ActionsCtx.Provider>
    );
}
