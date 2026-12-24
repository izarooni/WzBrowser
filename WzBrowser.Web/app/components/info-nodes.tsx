import { useEffect, useState, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import type { NodeType, PropTree } from "../lib/api";
import { EDITABLE, invalid } from "../lib/values";
import { Photo, Plus, XMark } from "./icons";
import { InlineEdit } from "./node-tree";
import { PropertyRow } from "./property-row";

/** Changes to the property at a path in the file. `set` resolves false when the save failed. */
export interface PropertyEdits {
    set: (path: string, value: string) => Promise<boolean>;
    remove: (path: string) => void;
    /** Asks for a new property below a container; its rows then have a + button. */
    add?: (parentPath: string, parentType: NodeType) => void;
    /** Whether each row has an x button that removes it, besides the Delete key. */
    removeButtons?: boolean;
}

/** Pictures, positions and sounds: nothing to read in a list of values. */
const HIDDEN_TYPES = new Set(["canvas", "uol", "vector", "convex", "sound"]);

export const DELETE_BUTTON = [
    "btn-secondary px-4 py-2 text-[13px] text-rose-600 hover:bg-rose-50",
    "dark:text-rose-400 dark:hover:bg-rose-950/40",
].join(" ");
export const HEADING = "text-[11px] font-semibold uppercase tracking-wide text-zinc-400";
export const DIVIDER = "border-b border-zinc-100 dark:border-zinc-800";
export const SECONDARY_BUTTON = "btn-secondary px-4 py-2 text-[13px]";
const ROW_BUTTON = [
    "grid h-4.5 w-5 place-items-center rounded text-zinc-400 outline-none transition-colors hover:bg-zinc-200/70",
    "focus-visible:ring-2 focus-visible:ring-accent-500/60 dark:text-zinc-500 dark:hover:bg-zinc-700/70",
].join(" ");

/** The values worth listing under a node: everything but pictures, positions and sounds. */
export const shownChildren = (node: PropTree) =>
    (node.children ?? []).filter((child) => !HIDDEN_TYPES.has(child.type));

export function Skeleton({ rows, className }: { rows: number; className: string }) {
    const rowClass = `skeleton rounded bg-zinc-100 dark:bg-zinc-800 ${className}`;
    return Array.from({ length: rows }, (_, index) => <div key={index} className={rowClass} />);
}

/**
 * The picture as large as the box allows, scaled by whole steps (up to 4x) so pixel art stays sharp; one larger
 * than the box is shrunk to fit.
 */
export function Picture({ src, width, height }: { src: string; width: number; height: number }) {
    const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(function retryNewPicture() {
        setFailed(false);
    }, [src]);

    let scale = 1;
    if (natural) {
        const fit = Math.min((width - 16) / natural.width, (height - 16) / natural.height);
        scale = fit >= 1 ? Math.min(4, Math.floor(fit)) : fit;
    }

    function measure(event: SyntheticEvent<HTMLImageElement>) {
        const image = event.currentTarget;
        setNatural({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 });
    }

    const frame = "grid w-full place-items-center overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50"
        + " dark:border-zinc-800 dark:bg-zinc-950";
    return (
        <span style={{ height }} className={frame}>
            {failed ? <Photo className="size-8 text-zinc-300 dark:text-zinc-600" /> : (
                <img
                    src={src}
                    alt=""
                    draggable={false}
                    onLoad={measure}
                    onError={() => setFailed(true)}
                    style={{
                        imageRendering: "pixelated",
                        maxWidth: "none",
                        width: natural ? natural.width * scale : undefined,
                        height: natural ? natural.height * scale : undefined,
                        visibility: natural ? undefined : "hidden",
                    }}
                />
            )}
        </span>
    );
}

/** What a list shows before the values below a path, if anything. */
type Lead = (path: string) => ReactNode;

/** Raw values below `path`, as a list, after what `lead` gives for `path`. */
export function InfoNodes({ nodes, path, edits, lead, everyType, className }: {
    nodes: PropTree[];
    path: string;
    edits?: PropertyEdits;
    lead?: Lead;
    /** Also lists the pictures, positions and links below the nodes. */
    everyType?: boolean;
    className: string;
}) {
    return (
        <ul className={className}>
            {lead?.(path)}
            {nodes.map((node) => (
                <InfoNode
                    key={node.name}
                    node={node}
                    path={`${path}/${node.name}`}
                    edits={edits}
                    lead={lead}
                    everyType={everyType}
                />
            ))}
        </ul>
    );
}

/**
 * One raw value at `path`, editable in place when `edits` is given and its type holds a value, with what's below it
 * indented.
 */
function InfoNode({ node, path, edits, lead, everyType }: {
    node: PropTree;
    path: string;
    edits?: PropertyEdits;
    lead?: Lead;
    everyType?: boolean;
}) {
    const children = everyType ? node.children ?? [] : shownChildren(node);
    return (
        <li>
            <PropertyRow
                name={node.name}
                title={`${node.type} · ${path}`}
                onDelete={edits && (() => edits.remove(path))}
                buttons={edits && <RowButtons node={node} path={path} edits={edits} />}
            >
                <InfoValue node={node} path={path} edits={edits} />
            </PropertyRow>
            {children.length > 0 && (
                <InfoNodes
                    nodes={children}
                    path={path}
                    edits={edits}
                    lead={lead}
                    everyType={everyType}
                    className="ml-3 space-y-0.5 border-l border-zinc-100 pl-2 dark:border-zinc-800"
                />
            )}
        </li>
    );
}

/** A row's + (containers only) and x buttons, for those `edits` asks for. The x comes last, so it lines up in a list. */
function RowButtons({ node, path, edits }: { node: PropTree; path: string; edits: PropertyEdits }) {
    const { add, remove, removeButtons } = edits;
    const canAdd = add != null && node.type === "sub";
    if (!canAdd && !removeButtons) return null;
    return (
        <span className="flex shrink-0 gap-0.5 self-start">
            {canAdd && (
                <RowButton
                    label={`Add a property to ${node.name}`}
                    onClick={() => add(path, node.type)}
                    className="hover:text-accent-700 dark:hover:text-accent-300"
                >
                    <Plus className="size-3.5" />
                </RowButton>
            )}
            {removeButtons && (
                <RowButton
                    label={`Remove ${node.name}`}
                    onClick={() => remove(path)}
                    className="hover:text-rose-600 dark:hover:text-rose-400"
                >
                    <XMark className="size-3.5" />
                </RowButton>
            )}
        </span>
    );
}

/** Keeps the focus where it is: leaving an open value would save it, and could move the button from under the mouse. */
function keepFocus(event: MouseEvent) {
    event.preventDefault();
}

function RowButton({ label, onClick, className, children }: {
    label: string;
    onClick: () => void;
    className: string;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            onMouseDown={keepFocus}
            onClick={onClick}
            className={`${ROW_BUTTON} ${className}`}
        >
            {children}
        </button>
    );
}

function InfoValue({ node, path, edits }: { node: PropTree; path: string; edits?: PropertyEdits }) {
    if (node.value == null || node.children) return null;
    if (!edits || !EDITABLE.has(node.type))
        return <span className="break-all text-right text-zinc-800 dark:text-zinc-200">{node.value}</span>;
    return (
        <span className="min-w-0 flex-1 text-right text-zinc-800 dark:text-zinc-200">
            <InlineEdit
                key={`${path}:${node.value}`}
                label={node.name}
                value={node.value}
                multiline={node.type === "string"}
                check={(value) => invalid(node.type, value)}
                onSave={(value) => edits.set(path, value)}
            />
        </span>
    );
}
