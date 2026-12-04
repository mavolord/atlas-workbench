import { add, addDropped, create, defaultAtlasName, remove, split, splitFrame, exportPanelFrame } from './editor/operations';
import { CONVERSION_PROGRESS, CREATE_PANEL, CREATE_REQUEST_CHANGED, DRAG_PANEL, RENAME_PANEL, RENAME_REQUEST_CHANGED, t } from './editor/messages';
import type { CreateRequest } from './editor/messages';
import { chooseExportDirectory, dragSettings, exportDirectory, rememberDragTarget, resetExportDirectory, setDroppedExportDirectory } from './editor/drag-settings';
import { enableNativeDrop } from './editor/native-drop';
import { convertAtlas } from './editor/convert-atlas';
import { convertToSprites } from './editor/convert-sprites';
import { readRenameRequest, renameFrame } from './editor/rename-frame';
import type { RenameRequest } from './editor/rename-frame';
import { RENAME_PROGRESS } from './editor/messages';

type Operation = { key: string; label: string; started: number; phase?: string };
let activeOperation: Operation | undefined;
let operationGeneration = 0;
let operationTail: Promise<unknown> = Promise.resolve();
const pendingOperations = new Map<string, Promise<boolean>>();
let busyNotice: Promise<unknown> | undefined;
let stopNativeDrop: (() => void) | undefined;
let createRequest: CreateRequest | null = null;
let createRevision = 0;
let renameRequest: RenameRequest | null = null;
let renameRevision = 0;

function showCreationProgress(status: string): void {
    if (activeOperation) activeOperation.phase = status;
    Editor.Message.broadcast(CONVERSION_PROGRESS, status);
}

async function reportFailure(error: unknown): Promise<boolean> {
    console.error('[atlas-workbench]', error);
    await Editor.Dialog.error(t('failed'), { detail: error instanceof Error ? error.message : String(error) });
    return false;
}

function openPanel(operation: () => Promise<boolean>): Promise<boolean> {
    return Promise.resolve().then(operation).catch(reportFailure);
}

function run(label: string, params: unknown[], operation: () => Promise<boolean>, queue = false): Promise<boolean> {
    const key = JSON.stringify([label, params]);
    const pending = pendingOperations.get(key);
    if (pending) return pending;
    if (pendingOperations.size && !queue) {
        if (!busyNotice) {
            const current = activeOperation;
            const detail = current
                ? [t(current.label), current.phase, `${t('busyElapsed')} ${Math.floor((Date.now() - current.started) / 1000)} s`].filter(Boolean).join('\n')
                : t('addQueued');
            busyNotice = Editor.Dialog.info(t('busy'), { detail }).finally(() => { busyNotice = undefined; });
        }
        return busyNotice.then(() => false);
    }
    const task: Operation = { key, label, started: 0 };
    const generation = operationGeneration;
    if (pendingOperations.size) console.info('[atlas-workbench]', t('addQueued'), { pending: pendingOperations.size });
    const executing = operationTail.then(async () => {
        if (generation !== operationGeneration) return false;
        task.started = Date.now();
        activeOperation = task;
        console.info('[atlas-workbench] Operation started', { operation: label, params });
        return operation();
    }).finally(() => {
        if (activeOperation === task) activeOperation = undefined;
        pendingOperations.delete(key);
        if (task.started) console.info('[atlas-workbench] Operation finished', { operation: label, elapsedMs: Date.now() - task.started });
    });
    // The resource lock ends with the operation, before any error dialog awaits user input.
    operationTail = executing.catch(() => undefined);
    const result = executing.catch(reportFailure);
    pendingOperations.set(key, result);
    return result;
}

export const methods = {
    openDrag(uuid?: string) {
        return openPanel(async () => {
            await rememberDragTarget(typeof uuid === 'string' && uuid ? [uuid] : [...Editor.Selection.getSelected('asset')].reverse());
            return Editor.Panel.open(DRAG_PANEL);
        });
    },
    getDragSettings: dragSettings,
    onAssetSelected(type: string, selection: string | string[]) {
        if (type !== 'asset' || !selection?.length) return;
        const uuids = Array.isArray(selection) ? [...selection].reverse() : [selection];
        return rememberDragTarget(uuids).catch(error => console.error('[atlas-workbench]', error));
    },
    setDragTarget(uuid: string) {
        return rememberDragTarget([uuid]);
    },
    chooseExportDirectory,
    setDroppedExportDirectory,
    resetExportDirectory,
    exportPanelFrame(uuid: string | string[]) {
        return run('dropExport', [uuid], async () => exportPanelFrame(uuid, await exportDirectory()));
    },
    addDropped(uuid: string, files: string[]) {
        return run('add', [uuid, files], () => addDropped(uuid, files), true);
    },
    splitFrame(uuid: string | string[], folderUuid?: string) {
        return run('split', [uuid, folderUuid], () => splitFrame(uuid, folderUuid));
    },
    openCreate(uuid: string, selection: string[], convert = false) {
        return openPanel(async () => {
            const revision = ++createRevision;
            const defaultName = await defaultAtlasName(uuid, selection, convert);
            if (revision !== createRevision) return false;
            const request = { revision, uuid, selection, convert, defaultName };
            createRequest = request;
            const opened = await Editor.Panel.open(CREATE_PANEL);
            if (createRequest !== request) return opened;
            if (opened) Editor.Message.broadcast(CREATE_REQUEST_CHANGED, request);
            else createRequest = null;
            return opened;
        });
    },
    getCreateRequest() { return createRequest; },
    openRename(uuid: string) {
        return openPanel(async () => {
            const revision = ++renameRevision;
            const request = await readRenameRequest(uuid);
            if (revision !== renameRevision) return false;
            renameRequest = request;
            const opened = await Editor.Panel.open(RENAME_PANEL);
            if (renameRequest === request && opened) Editor.Message.broadcast(RENAME_REQUEST_CHANGED, request);
            return opened;
        });
    },
    getRenameRequest() { return renameRequest; },
    renameFrame(uuid: string, name: string, expectedName: string) {
        return run('rename', [uuid, name, expectedName], () => renameFrame(uuid, name, expectedName, status => {
            if (activeOperation) activeOperation.phase = status;
            Editor.Message.broadcast(RENAME_PROGRESS, status);
        }));
    },
    createAtlas(name: string, uuid: string, selection: string[]) {
        return run('create', [name, uuid, selection], () => create(name, uuid, selection, showCreationProgress));
    },
    convertAtlas(name: string, uuid: string, selection: string[]) {
        return run('convert', [name, uuid, selection], () => convertAtlas(name, uuid, selection, showCreationProgress));
    },
    convertToSprites(uuid: string) {
        return run('splitConvert', [uuid], async () => {
            const converted = await convertToSprites(uuid);
            if (converted) Editor.Task.addNotice({ title: t('splitConvertDone'), type: 'success', timeout: 3500 });
            return converted;
        });
    },
    addImages(uuid: string) {
        return run('add', [uuid], () => add(uuid), true);
    },
    removeImages(uuid: string, selection: string[]) {
        return run('remove', [uuid, selection], () => remove(uuid, selection));
    },
    splitAtlas(uuid: string) {
        return run('split', [uuid], () => split(uuid));
    },
};

export function load(): void {
    stopNativeDrop = enableNativeDrop();
}

export function unload(): void {
    operationGeneration++;
    createRequest = null;
    renameRequest = null;
    renameRevision++;
    stopNativeDrop?.();
    stopNativeDrop = undefined;
}
