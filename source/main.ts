import { add, addDropped, create, defaultAtlasName, remove, split, splitFrame, exportPanelFrame } from './editor/operations';
import { CONVERSION_PROGRESS, CREATE_PANEL, CREATE_REQUEST_CHANGED, DRAG_PANEL, t } from './editor/messages';
import type { CreateRequest } from './editor/messages';
import { chooseExportDirectory, dragSettings, exportDirectory, rememberDragTarget, resetExportDirectory, setDroppedExportDirectory } from './editor/drag-settings';
import { enableNativeDrop } from './editor/native-drop';
import { convertAtlas } from './editor/convert-atlas';
import { convertToSprites } from './editor/convert-sprites';

let running = false;
let stopNativeDrop: (() => void) | undefined;
let createRequest: CreateRequest | null = null;
let createRevision = 0;

function showCreationProgress(status: string): void {
    Editor.Message.broadcast(CONVERSION_PROGRESS, status);
}

async function run(operation: () => Promise<boolean>): Promise<boolean> {
    if (running) {
        await Editor.Dialog.info(t('busy'));
        return false;
    }
    running = true;
    try {
        return await operation();
    } catch (error) {
        console.error('[atlas-workbench]', error);
        await Editor.Dialog.error(t('failed'), { detail: error instanceof Error ? error.message : String(error) });
        return false;
    } finally {
        running = false;
    }
}

export const methods = {
    openDrag(uuid?: string) {
        return run(async () => {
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
        return run(async () => exportPanelFrame(uuid, await exportDirectory()));
    },
    addDropped(uuid: string, files: string[]) {
        return run(() => addDropped(uuid, files));
    },
    splitFrame(uuid: string | string[], folderUuid?: string) {
        return run(() => splitFrame(uuid, folderUuid));
    },
    openCreate(uuid: string, selection: string[], convert = false) {
        return run(async () => {
            createRequest = { revision: ++createRevision, uuid, selection, convert, defaultName: await defaultAtlasName(uuid, selection, convert) };
            const opened = await Editor.Panel.open(CREATE_PANEL);
            if (opened) Editor.Message.broadcast(CREATE_REQUEST_CHANGED, createRequest);
            else createRequest = null;
            return opened;
        });
    },
    getCreateRequest() { return createRequest; },
    createAtlas(name: string, uuid: string, selection: string[]) {
        return run(() => create(name, uuid, selection, showCreationProgress));
    },
    convertAtlas(name: string, uuid: string, selection: string[]) {
        return run(() => convertAtlas(name, uuid, selection, showCreationProgress));
    },
    convertToSprites(uuid: string) {
        return run(async () => {
            const converted = await convertToSprites(uuid);
            if (converted) Editor.Task.addNotice({ title: t('splitConvertDone'), type: 'success', timeout: 3500 });
            return converted;
        });
    },
    addImages(uuid: string) {
        return run(() => add(uuid));
    },
    removeImages(uuid: string, selection: string[]) {
        return run(() => remove(uuid, selection));
    },
    splitAtlas(uuid: string) {
        return run(() => split(uuid));
    },
};

export function load(): void {
    stopNativeDrop = enableNativeDrop();
}

export function unload(): void {
    createRequest = null;
    stopNativeDrop?.();
    stopNativeDrop = undefined;
}
