import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useEffect, useMemo, useState } from "react";
import type { XmlNameTree } from "../lib/api";
import { useConnection } from "../lib/connection";
import { errorMessage } from "../lib/errors";
import { Check, ChevronRight, Minus, XMark } from "./icons";
import { TypeIcon } from "./node-tree";

/** One node of an uploaded XML file, as the import will see it. `path` runs from the import target. */
interface XmlNode {
    name: string;
    path: string;
    type: string;
    value: string | null;
    children: XmlNode[];
}

/** XML tags as the raw tree names their node types. */
const TYPES: Record<string, string> = {
    imgdir: "sub", extended: "convex", wzdir: "directory", wzimg: "image",
    canvas: "canvas", sound: "sound", vector: "vector", uol: "uol", string: "string", int: "int", short: "short",
    long: "long", float: "float", double: "double", null: "null", png: "canvas", PNG: "canvas", lua: "string", WzLua: "string",
};

function valueOf(e: Element): string | null {
    switch (e.tagName) {
        case "canvas": {
            const w = e.getAttribute("width"), h = e.getAttribute("height");
            return w && h ? `${w}×${h}` : null;
        }
        case "vector": return `${e.getAttribute("x") ?? 0}, ${e.getAttribute("y") ?? 0}`;
        case "imgdir": case "extended": case "wzdir": case "wzimg": case "null": case "sound": return null;
        default: return e.getAttribute("value");
    }
}

function toNode(e: Element, name: string, parentPath: string): XmlNode {
    const path = parentPath ? `${parentPath}/${name}` : name;
    return {
        name,
        path,
        type: TYPES[e.tagName] ?? e.tagName,
        value: valueOf(e),
        children: [...e.children].map((c) => toNode(c, c.getAttribute("name") ?? "", path)),
    };
}

/** The ".img" an .img.xml becomes in a folder: its own name, else the file's ("0100100.img.xml" -> "0100100.img"). */
function imageName(name: string, fileName: string) {
    let n = name.trim() ? name : fileName.replace(/\.[^.]*$/, "");
    if (!n.toLowerCase().endsWith(".img")) n += ".img";
    return n;
}

/**
 * What the files put into the target, mirroring WzService.ReadXmlNodes: into the file or a folder, an .img.xml is one
 * .img and an xmldump its folders and images; into anything else, each file's top-level properties.
 */
async function readFiles(files: File[], intoFolder: boolean): Promise<XmlNode[]> {
    const result: XmlNode[] = [];
    for (const file of files) {
        const doc = new DOMParser().parseFromString(await file.text(), "application/xml");
        const error = doc.querySelector("parsererror");
        if (error) throw new Error(`“${file.name}” isn't valid XML: ${error.textContent?.trim().split("\n")[0] ?? ""}`);
        const root = doc.documentElement;
        if (root.tagName === "xmldump") {
            if (!intoFolder) throw new Error(`“${file.name}” holds folders, which only go into the file or a folder.`);
            result.push(...[...root.children].map((c) => toNode(c, c.getAttribute("name") ?? "", "")));
        } else if (root.tagName === "imgdir") {
            if (intoFolder) {
                const node = toNode(root, imageName(root.getAttribute("name") ?? "", file.name), "");
                result.push({ ...node, type: "image" });
            } else result.push(...[...root.children].map((c) => toNode(c, c.getAttribute("name") ?? "", "")));
        } else throw new Error(`“${file.name}” isn't server XML (its root is <${root.tagName}>).`);
    }
    return result;
}

const isUnder = (path: string, ancestor: string) => path.startsWith(`${ancestor}/`);

/** The names alone, which is all the comparison with the target needs. */
function nameTree(nodes: XmlNode[]): XmlNameTree[] {
    return nodes.map((node) => {
        if (node.children.length === 0) return { name: node.name };
        return { name: node.name, children: nameTree(node.children) };
    });
}

/** How the XML compares with the target: the topmost paths it lacks, at any depth, or unknown when that failed. */
type Comparison = { status: "loading" } | { status: "ready"; newPaths: Set<string> } | { status: "unknown" };

/**
 * Shows what XML files hold, as the raw tree shows a file, and lets nodes be ticked to import. A ticked node brings
 * everything under it; ticking only some of a node's children adds to that node when the target already has it.
 * The whole tree is compared with the target up front, so nodes are marked new or already there at every depth,
 * rows hiding new nodes say so, and every new node starts ticked.
 */
export function XmlImportDialog({ fileId, targetPath, targetType, files, onImport, onClose }: {
    fileId: string;
    targetPath: string;
    /** The target's node type: "file" or "directory" get .imgs, anything else properties. */
    targetType: string;
    files: File[] | null;
    onImport: (select: string[]) => void;
    onClose: () => void;
}) {
    const { api } = useConnection();
    const [nodes, setNodes] = useState<XmlNode[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [expanded, setExpanded] = useState<Set<string>>(new Set());
    const [comparison, setComparison] = useState<Comparison>({ status: "loading" });
    /** The row last ticked or unticked, where a Shift+click range starts. */
    const [anchor, setAnchor] = useState<string | null>(null);

    const intoFolder = targetType === "file" || targetType === "directory";

    // Reads the files, compares them with the target, then ticks every node the target doesn't have yet.
    useEffect(() => {
        if (!files) return;
        let cancelled = false;
        setNodes(null); setError(null); setPicked(new Set()); setExpanded(new Set()); setComparison({ status: "loading" }); setAnchor(null);
        (async () => {
            let read: XmlNode[];
            try { read = await readFiles(files, intoFolder); }
            catch (e) { if (!cancelled) setError(errorMessage(e)); return; }
            if (cancelled) return;
            setNodes(read);
            let newPaths: Set<string> | null = null;
            try { newPaths = new Set(await api.newXmlPaths(fileId, targetPath, nameTree(read))); } catch { /* unknown: tick everything */ }
            if (cancelled) return;
            if (newPaths) {
                setComparison({ status: "ready", newPaths });
                setPicked(new Set(newPaths));
            } else {
                setComparison({ status: "unknown" });
                setPicked(new Set(read.map((n) => n.path)));
            }
        })();
        return () => { cancelled = true; };
    }, [api, fileId, targetPath, files, intoFolder]);

    const byPath = useMemo(() => {
        const map = new Map<string, XmlNode>();
        const add = (list: XmlNode[]) => list.forEach((n) => { map.set(n.path, n); add(n.children); });
        if (nodes) add(nodes);
        return map;
    }, [nodes]);

    const childrenAt = (path: string) => (path ? byPath.get(path)?.children : nodes) ?? [];

    const newPaths = useMemo(() => {
        if (comparison.status !== "ready") return [];
        return [...comparison.newPaths];
    }, [comparison]);

    /** How many new nodes each node holds below it, so a closed row can say it hides some. */
    const newInside = useMemo(() => {
        const counts = new Map<string, number>();
        for (const path of newPaths) {
            for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
                const ancestor = path.slice(0, slash);
                counts.set(ancestor, (counts.get(ancestor) ?? 0) + 1);
            }
        }
        return counts;
    }, [newPaths]);

    /** Whether the target holds this node: true, false, or null while unknown. */
    const exists = (path: string): boolean | null => {
        if (comparison.status === "loading") return null;
        if (comparison.status === "unknown") return false;
        return !newPaths.some((p) => p === path || isUnder(path, p));
    };

    const toggleOpen = (node: XmlNode) => setExpanded((cur) => {
        const next = new Set(cur);
        if (next.has(node.path)) next.delete(node.path); else next.add(node.path);
        return next;
    });

    const pickedAncestor = (path: string) => [...picked].find((p) => p === path || isUnder(path, p));
    const state = (path: string): "on" | "some" | "off" => {
        if (pickedAncestor(path)) return "on";
        return [...picked].some((p) => isUnder(p, path)) ? "some" : "off";
    };

    /** Ticks a node in `set`, taking in whatever was ticked under it; a node already ticked through an ancestor stays so. */
    const pick = (set: Set<string>, path: string) => {
        if ([...set].some((p) => p === path || isUnder(path, p))) return;
        for (const p of [...set]) if (isUnder(p, path)) set.delete(p);
        set.add(path);
    };

    /** Unticks a node in `set`; inside a ticked node, the rest of it stays ticked, one level at a time down to it. */
    const unpick = (set: Set<string>, path: string) => {
        for (const p of [...set]) if (isUnder(p, path)) set.delete(p);
        const ancestor = [...set].find((p) => p === path || isUnder(path, p));
        if (!ancestor) return;
        set.delete(ancestor);
        let at = ancestor;
        while (at !== path) {
            const slash = path.indexOf("/", at.length + 1);
            const step = slash === -1 ? path : path.slice(0, slash);
            for (const sibling of childrenAt(at)) if (sibling.path !== step) set.add(sibling.path);
            at = step;
        }
    };

    /** A click ticks or unticks one node; Shift+click gives every shown row from the last one clicked the same state. */
    const onTick = (path: string, shift: boolean) => {
        const on = state(path) !== "on";
        let range = [path];
        const from = anchor != null && shift ? rows.findIndex((r) => r.node.path === anchor) : -1;
        const to = rows.findIndex((r) => r.node.path === path);
        if (from !== -1 && to !== -1) range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((r) => r.node.path);
        setPicked((cur) => {
            const next = new Set(cur);
            for (const p of range) {
                if (on) pick(next, p); else unpick(next, p);
            }
            return next;
        });
        setAnchor(path);
    };

    const rows: { node: XmlNode; depth: number }[] = [];
    const walk = (list: XmlNode[], depth: number) => {
        for (const node of list) {
            rows.push({ node, depth });
            if (expanded.has(node.path)) walk(node.children, depth + 1);
        }
    };
    if (nodes) walk(nodes, 0);

    const target = targetPath || "the file";

    return (
        <Dialog open={files != null} onClose={onClose} className="relative z-50">
            <DialogBackdrop transition className="dialog-backdrop" />
            <div className="fixed inset-0 flex items-center justify-center p-4 sm:p-6">
                <DialogPanel
                    transition
                    className="flex h-[85dvh] w-full max-w-3xl flex-col rounded-2xl border border-zinc-200 bg-white shadow-xl transition duration-200 data-[closed]:scale-95 data-[closed]:opacity-0 dark:border-zinc-800 dark:bg-zinc-900"
                >
                    <div className="flex items-start justify-between gap-6 p-8 pb-6">
                        <div className="min-w-0 space-y-2">
                            <DialogTitle className="text-xl font-semibold">Import XML</DialogTitle>
                            <p className="text-sm text-zinc-500 dark:text-zinc-400">
                                Tick what to add to <span className="font-medium text-zinc-700 dark:text-zinc-200">{target}</span>.
                                A ticked node brings everything under it; pictures are stored as lossless BGRA8888.
                            </p>
                        </div>
                        <button type="button" onClick={onClose} aria-label="Close" className="btn-close">
                            <XMark className="size-5" />
                        </button>
                    </div>

                    {nodes && (
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-8 pb-3 text-sm">
                            <span className="text-zinc-500">Select</span>
                            <button type="button" className="font-medium text-accent-600 hover:underline dark:text-accent-400"
                                onClick={() => setPicked(new Set(nodes.map((n) => n.path)))}>
                                All
                            </button>
                            <button type="button" className="font-medium text-accent-600 hover:underline dark:text-accent-400"
                                onClick={() => setPicked(new Set())}>
                                None
                            </button>
                            <button type="button" disabled={newPaths.length === 0}
                                title="Tick every node the target doesn't have yet, at any depth, and nothing else"
                                className="font-medium text-accent-600 hover:underline disabled:text-zinc-400 disabled:no-underline dark:text-accent-400 dark:disabled:text-zinc-600"
                                onClick={() => setPicked(new Set(newPaths))}>
                                New{newPaths.length > 0 ? ` (${newPaths.length})` : ""}
                            </button>
                            <span className="ml-auto text-xs text-zinc-400">Shift+click ticks a range</span>
                        </div>
                    )}

                    <div role="tree" aria-label="XML contents" className="min-h-0 flex-1 overflow-auto border-y border-zinc-100 p-2 dark:border-zinc-800">
                        {error && <div role="alert" className="alert m-4">{error}</div>}
                        {!nodes && !error && <p className="px-4 py-10 text-center text-sm text-zinc-500">Reading {files?.length === 1 ? `“${files[0].name}”` : "the files"}…</p>}
                        {rows.map(({ node, depth }) => {
                            const isOpen = expanded.has(node.path);
                            const tick = state(node.path);
                            const there = exists(node.path);
                            const hidden = newInside.get(node.path) ?? 0;
                            return (
                                <div
                                    key={node.path}
                                    role="treeitem"
                                    aria-expanded={node.children.length ? isOpen : undefined}
                                    aria-selected={tick === "on"}
                                    style={{ paddingLeft: 8 + depth * 20 }}
                                    className="flex h-10 w-full items-center gap-2.5 rounded-lg pr-3 text-[13px] hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                                >
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        aria-label={isOpen ? "Collapse" : "Expand"}
                                        onClick={() => toggleOpen(node)}
                                        className={`-m-1 grid shrink-0 place-items-center rounded p-1 hover:bg-zinc-200/70 dark:hover:bg-zinc-700/60 ${node.children.length ? "" : "invisible"}`}
                                    >
                                        <ChevronRight className={`size-4 text-zinc-400 transition-transform ${isOpen ? "rotate-90" : ""}`} />
                                    </button>
                                    <button
                                        type="button"
                                        role="checkbox"
                                        aria-checked={tick === "on" ? true : tick === "some" ? "mixed" : false}
                                        aria-label={`Import ${node.name}`}
                                        onClick={(e) => onTick(node.path, e.shiftKey)}
                                        // Keep Shift+click from also selecting the rows' text.
                                        onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
                                        className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${tick === "off" ? "border-zinc-300 dark:border-zinc-600" : "border-accent-600 bg-accent-600 text-white"}`}
                                    >
                                        {tick === "on" && <Check className="size-3.5" strokeWidth={2.5} />}
                                        {tick === "some" && <Minus className="size-3.5" strokeWidth={2.5} />}
                                    </button>
                                    <button type="button" onClick={(e) => (node.children.length && !e.shiftKey ? toggleOpen(node) : onTick(node.path, e.shiftKey))}
                                        onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
                                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none">
                                        <TypeIcon type={node.type} />
                                        <span className="min-w-0 truncate font-medium">{node.name}</span>
                                        {comparison.status === "ready" && comparison.newPaths.has(node.path) && (
                                            <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">new</span>
                                        )}
                                        {there === true && (
                                            <span className="shrink-0 rounded-md bg-zinc-100 px-1.5 text-[11px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">exists</span>
                                        )}
                                        {hidden > 0 && (
                                            <span className="shrink-0 rounded-md border border-emerald-200 px-1.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300">
                                                {hidden.toLocaleString()} new inside
                                            </span>
                                        )}
                                        {node.value != null && (
                                            <span className="ml-auto max-w-[45%] shrink-0 truncate pl-3 font-mono text-xs text-zinc-500">{node.value}</span>
                                        )}
                                    </button>
                                </div>
                            );
                        })}
                    </div>

                    <div className="flex items-center justify-between gap-4 p-6 px-8">
                        <span className="text-sm text-zinc-500">
                            {picked.size === 0 ? "Nothing ticked" : `${picked.size} ${picked.size === 1 ? "node" : "nodes"} ticked`}
                        </span>
                        <div className="flex gap-3">
                            <button type="button" className="btn-secondary px-4 py-2 text-[13px]" onClick={onClose}>Cancel</button>
                            <button type="button" className="btn-primary px-4 py-2 text-[13px]" disabled={picked.size === 0}
                                onClick={() => onImport([...picked])}>
                                Import
                            </button>
                        </div>
                    </div>
                </DialogPanel>
            </div>
        </Dialog>
    );
}
