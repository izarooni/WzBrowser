import { useEffect, useState, type ChangeEvent, type KeyboardEvent } from "react";
import type { Mob, MobInfo, NodeCreate, PropTree } from "../lib/api";
import { useConnection } from "../lib/connection";
import { errorMessage } from "../lib/errors";
import { mobId } from "../lib/game-ids";
import { useLibraryApi } from "../lib/library-api";
import { missingStats } from "../lib/mob-stats";
import { baseName } from "../lib/paths";
import { child, kids } from "../lib/prop-tree";
import { useActions, useWorkspaceData } from "../lib/workspace";
import { XMark } from "./icons";
import {
    DIVIDER,
    HEADING,
    InfoNodes,
    Picture,
    SECONDARY_BUTTON,
    Skeleton,
    type PropertyEdits,
} from "./info-nodes";
import { NewPropertyDialog } from "./new-property-dialog";
import { paneStyle, type PaneWidth } from "./pane-resizer";

/** The menu's "Custom…"; a stat can't be called this, as a name never holds a slash. */
const CUSTOM = "/custom";

/** A folder a new property is being named for. */
interface Folder {
    path: string;
    type: string;
}

/** A monster's info, again after each edit; what's shown stays until the new one is in. Null while first loading. */
function useMobInfo(fileId: string, id: number) {
    const { api, status } = useConnection();
    const { files } = useWorkspaceData();
    const [loaded, setLoaded] = useState<{ fileId: string; id: number; info: MobInfo } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const info = loaded?.fileId === fileId && loaded.id === id ? loaded.info : null;
    const revision = files[info?.file.id ?? fileId]?.revision;

    useEffect(function loadInfo() {
        if (status !== "online") return;
        let cancelled = false;
        setError(null);

        function showInfo(reply: MobInfo) {
            if (!cancelled) setLoaded({ fileId, id, info: reply });
        }

        function showError(reason: unknown) {
            if (!cancelled) setError(errorMessage(reason));
        }

        api.mobInfo(fileId, id).then(showInfo, showError);
        return () => { cancelled = true; };
    }, [api, status, fileId, id, revision]);

    return { info, error };
}

/** The names in the folder at `path`, which is `infoPath` or below it. */
function namesIn(info: PropTree | null, infoPath: string, path: string) {
    let folder: PropTree | null | undefined = info;
    for (const name of path.slice(infoPath.length).split("/").filter(Boolean)) folder = child(folder, name);
    return kids(folder).map((node) => node.name);
}

/** A monster beside the table: its sprite and everything in its info node, to edit, add to and remove from. */
export function MobDetails({ pane, fileId, mob, onShowRaw, onClose }: {
    pane: PaneWidth;
    fileId: string;
    mob: Mob;
    /** Missing on a server with no raw tree to show. */
    onShowRaw?: (mobId: number) => void;
    onClose: () => void;
}) {
    const libraryApi = useLibraryApi();
    const { info, error } = useMobInfo(fileId, mob.id);
    const pictureWidth = pane.width - 32;

    return (
        <aside
            aria-label="Monster details"
            style={paneStyle(pane)}
            className="flex shrink flex-col overflow-y-auto border-l border-zinc-100 dark:border-zinc-800"
        >
            <div className={`flex items-start gap-3 p-4 pb-3 ${DIVIDER}`}>
                <div className="min-w-0 flex-1 space-y-1">
                    <p className="truncate text-sm font-semibold" title={mob.name ?? undefined}>
                        {mob.name ?? <i className="font-normal text-zinc-400">No name</i>}
                    </p>
                    <p className="font-mono text-xs tabular-nums text-zinc-500">{mobId(mob.id)}</p>
                    {info && <p className="break-all font-mono text-[11px] text-zinc-400">{info.path}</p>}
                </div>
                <button type="button" onClick={onClose} aria-label="Close details" className="btn-icon -mr-1 -mt-1">
                    <XMark className="size-4" />
                </button>
            </div>
            <div className={`p-4 ${DIVIDER}`}>
                <Picture
                    key={mob.id}
                    src={libraryApi.mobSpriteUrl(mob.id)}
                    width={pictureWidth}
                    height={Math.round(Math.min(360, Math.max(160, pictureWidth * 0.6)))}
                />
            </div>
            <section aria-label="Stats" className={`space-y-3 p-4 ${DIVIDER}`}>
                {error && <p role="alert" className="error-text text-xs">{error}</p>}
                {!info && !error && <div className="space-y-1.5"><Skeleton rows={8} className="h-4" /></div>}
                {info && <Stats key={`${info.file.id}/${info.path}`} mobInfo={info} />}
                {info && info.file.id !== fileId && (
                    <p className="text-[11px] leading-4 text-zinc-400">
                        This monster is in <span className="break-all font-mono">{info.file.name}</span>.
                    </p>
                )}
            </section>
            {onShowRaw && (
                <div className="flex flex-wrap gap-2 p-4">
                    <button type="button" onClick={() => onShowRaw(mob.id)} className={SECONDARY_BUTTON}>
                        Show in raw tree
                    </button>
                </div>
            )}
        </aside>
    );
}

/** Everything in the info node, editable unless the server is read only. Edits go to the file holding the monster. */
function Stats({ mobInfo }: { mobInfo: MobInfo }) {
    const { readOnly } = useConnection();
    const actions = useActions();
    const [addingTo, setAddingTo] = useState<Folder | null>(null);
    const { file, path, info } = mobInfo;
    const infoPath = `${path}/info`;
    const stats = kids(info);

    function askForProperty(folderPath: string, folderType: string) {
        setAddingTo({ path: folderPath, type: folderType });
    }

    /** Adds a property, after the info node itself when the monster has none. */
    async function create(folderPath: string, property: NodeCreate) {
        if (!info && !await actions.createNode(file.id, path, { name: "info", type: "sub" })) return false;
        return actions.createNode(file.id, folderPath, property);
    }

    function set(nodePath: string, value: string) {
        return actions.editNode(file.id, nodePath, { value });
    }

    function remove(nodePath: string) {
        void actions.deleteNode(file.id, nodePath, baseName(nodePath), { unasked: true });
    }

    const edits: PropertyEdits = { set, remove, add: askForProperty, removeButtons: true };

    return (
        <div className="space-y-1.5 text-[12px]">
            <h3 className={HEADING}>Stats</h3>
            {stats.length === 0 && <p className="text-xs text-zinc-400">This monster has no stats.</p>}
            <InfoNodes
                nodes={stats}
                path={infoPath}
                edits={readOnly ? undefined : edits}
                everyType
                className="space-y-0.5 font-mono"
            />
            {!readOnly && (
                <>
                    <AddStat
                        names={stats.map((stat) => stat.name)}
                        onAdd={(stat) => create(infoPath, stat)}
                        onCustom={() => askForProperty(infoPath, "sub")}
                    />
                    <NewPropertyDialog
                        open={addingTo != null}
                        parentName={addingTo?.path ?? ""}
                        parentType={addingTo?.type ?? "sub"}
                        siblings={addingTo && namesIn(info, infoPath, addingTo.path)}
                        onSubmit={(property) => create(addingTo?.path ?? infoPath, property)}
                        onClose={() => setAddingTo(null)}
                    />
                </>
            )}
        </div>
    );
}

/** A menu of the known stats the monster doesn't have, each added as soon as it's picked, then "Custom…". */
function AddStat({ names, onAdd, onCustom }: {
    names: string[];
    onAdd: (stat: NodeCreate) => Promise<boolean>;
    onCustom: () => void;
}) {
    const [busy, setBusy] = useState(false);
    const offered = missingStats(names);

    async function pick(event: ChangeEvent<HTMLSelectElement>) {
        const picked = event.target.value;
        if (picked === CUSTOM) {
            onCustom();
            return;
        }
        const stat = offered.find((entry) => entry.name === picked);
        if (!stat) return;
        setBusy(true);
        await onAdd({ name: stat.name, type: stat.type, value: stat.value });
        setBusy(false);
    }

    /** Arrow keys on a closed menu would pick, and so add, the next stat: they open it instead. */
    function openWithArrows(event: KeyboardEvent<HTMLSelectElement>) {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        event.currentTarget.showPicker();
    }

    return (
        <select
            aria-label="Add a stat"
            value=""
            disabled={busy}
            onChange={(event) => void pick(event)}
            onKeyDown={openWithArrows}
            className="input mt-2 py-1.5 text-[13px]"
        >
            <option value="">Add a stat…</option>
            {offered.map((stat) => (
                <option key={stat.name} value={stat.name}>{`${stat.label} (${stat.name})`}</option>
            ))}
            <option value={CUSTOM}>Custom…</option>
        </select>
    );
}
