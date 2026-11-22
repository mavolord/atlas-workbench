/// <reference types="@cocos/creator-types/editor/electron" />
import type { IpcMainEvent, WebContents } from 'electron';
import { stageSpriteDragFiles } from './drag-file';
import { t } from './messages';

type Contents = {
    getURL(): string;
    isDestroyed(): boolean;
    executeJavaScript(code: string): Promise<unknown>;
    on(event: 'did-finish-load', callback: () => void): void;
    off(event: 'did-finish-load', callback: () => void): void;
};

type NativeRow = {
    uuid: string;
    url: string;
    importer: string;
    isDirectory: boolean;
    readonly?: boolean;
};

/**
 * Runs in Creator's renderer. Keep this function self-contained: the main
 * process sends its compiled body to local editor windows.
 */
export function installDropListeners(enable: boolean, fileDragChannel?: string, dragHint?: string, addHint?: string): void {
    const key = Symbol.for('atlas-workbench.native-drop.3.8.7');
    const scope = window as unknown as Record<symbol, AbortController | undefined>;
    scope[key]?.abort();
    delete scope[key];
    if (!enable || typeof Editor === 'undefined') return;

    const controller = new AbortController();
    scope[key] = controller;
    const options = { capture: true, signal: controller.signal };
    const frameDragType = 'application/x-atlas-workbench-frame';
    const handleSelector = '[data-atlas-workbench-drag-file]';
    let draggedFrameUuid: string | string[] | undefined;
    let pressed: { uuid: string; ids: string[] } | undefined;
    let dropOutline: HTMLElement | undefined;
    let dropLabel: HTMLElement | undefined;
    let leaveTimer: number | undefined;

    function rowAsset(node: Element | undefined): NativeRow | undefined {
        // The Vue prop belongs to the row and changes when Creator reuses it.
        const row = node as (Element & { __vue__?: { $props?: { asset?: NativeRow } } }) | undefined;
        const asset = row?.__vue__?.$props?.asset;
        if (typeof asset?.uuid === 'string' && asset.uuid && typeof asset.url === 'string') return asset;
    }

    function row(event: Event): NativeRow | undefined {
        const elements = event.composedPath().filter((entry): entry is Element => entry instanceof Element);
        if (!elements.some(el => el.matches('ui-drag-area.tree')) || !elements.some(el => el.matches('div.assets'))) return;
        return rowAsset(elements.find(el => el.matches('div.tree-node')));
    }

    function isFrame(asset: NativeRow): boolean {
        return asset.importer === 'sprite-frame' && asset.uuid.includes('@') && /\.plist\//i.test(asset.url);
    }

    function mountHandles(): void {
        const trees = new Map<Element, MutationObserver>();
        function update(tree: Element): void {
            for (const item of tree.querySelectorAll('div.tree-node > ui-drag-item.drag-item')) {
                const asset = rowAsset(item.parentElement ?? undefined);
                const existing = item.querySelector(handleSelector);
                if (!asset || !isFrame(asset) || !asset.url.startsWith('db://assets/')) {
                    existing?.remove();
                    continue;
                }
                if (existing) continue;
                const icon = document.createElement('span');
                icon.setAttribute('data-atlas-workbench-drag-file', '');
                icon.setAttribute('aria-label', dragHint ?? 'Drag to a folder to export this PNG');
                icon.title = icon.getAttribute('aria-label')!;
                icon.draggable = true;
                icon.textContent = '↗';
                icon.style.cssText = 'margin-left:auto;flex:0 0 18px;display:grid;place-items:center;'
                    + 'align-self:stretch;cursor:grab;user-select:none;position:relative;z-index:1;';
                for (const event of ['mousedown', 'click', 'dblclick']) icon.addEventListener(event, input => input.stopPropagation());
                item.append(icon);
            }
        }
        function watch(tree: Element): void {
            for (const [old, observer] of trees) {
                if (!old.isConnected) {
                    observer.disconnect();
                    trees.delete(old);
                }
            }
            if (trees.has(tree)) return;
            update(tree);
            const observer = new MutationObserver(() => update(tree));
            observer.observe(tree, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });
            trees.set(tree, observer);
        }
        let retry: number | undefined;
        function discover(root: Document | ShadowRoot): void {
            // Do not assume which dock host owns the Assets frame. Dock layout changes
            // add shadow roots between the top document and the same resource tree.
            for (const tree of root.querySelectorAll('div.assets ui-drag-area.tree')) watch(tree);
            for (const host of root.querySelectorAll('*')) {
                if (host.shadowRoot) discover(host.shadowRoot);
            }
        }
        function findWhenReady(attempts: number): void {
            discover(document);
            if (!trees.size && attempts > 0) retry = window.setTimeout(() => findWhenReady(attempts - 1), 1000);
        }
        findWhenReady(30);
        window.addEventListener('pointerover', event => {
            const path = event.composedPath();
            if (!path.some(entry => entry instanceof Element && entry.matches('div.assets'))) return;
            const tree = path.find((entry): entry is Element => entry instanceof Element && entry.matches('ui-drag-area.tree'));
            if (tree) watch(tree);
        }, options);
        controller.signal.addEventListener('abort', () => {
            if (retry !== undefined) window.clearTimeout(retry);
            for (const [tree, observer] of trees) {
                observer.disconnect();
                for (const icon of tree.querySelectorAll(handleSelector)) icon.remove();
            }
            trees.clear();
        }, { once: true });
    }
    if (fileDragChannel) mountHandles();

    function isAtlas(asset: NativeRow): boolean {
        return asset.importer === 'sprite-atlas' && /\.plist$/i.test(asset.url);
    }

    function atlasTarget(asset: NativeRow): string | undefined {
        if (isAtlas(asset)) return asset.uuid;
        if (isFrame(asset)) return asset.uuid.split('@', 1)[0];
    }

    function clearDropHint(): void {
        if (leaveTimer !== undefined) {
            window.clearTimeout(leaveTimer);
            leaveTimer = undefined;
        }
        dropOutline?.remove();
        dropOutline = undefined;
        dropLabel = undefined;
    }

    function showDropHint(event: DragEvent, atlasUuid: string): void {
        if (leaveTimer !== undefined) {
            window.clearTimeout(leaveTimer);
            leaveTimer = undefined;
        }
        const elements = event.composedPath().filter((entry): entry is Element => entry instanceof Element);
        const tree = elements.find(el => el.matches('ui-drag-area.tree'));
        const hit = elements.find(el => el.matches('div.tree-node'));
        if (!tree?.parentElement || !hit) return;

        const rows = Array.from(tree.querySelectorAll('div.tree-node'));
        const index = rows.indexOf(hit);
        if (index < 0) return;
        const belongsToAtlas = (node: Element) => {
            const asset = rowAsset(node);
            return asset && atlasTarget(asset) === atlasUuid;
        };
        // Outline only the contiguous group. Search can list unrelated rows nearby.
        let first = index;
        let last = index;
        while (first > 0 && belongsToAtlas(rows[first - 1])) first--;
        while (last + 1 < rows.length && belongsToAtlas(rows[last + 1])) last++;
        const viewport = tree.parentElement.getBoundingClientRect();
        const start = rows[first].getBoundingClientRect();
        const end = rows[last].getBoundingClientRect();
        const left = Math.max(viewport.left, start.left);
        const right = Math.min(viewport.right, start.right);
        const top = Math.max(viewport.top, start.top);
        const bottom = Math.min(viewport.bottom, end.bottom);
        if (right <= left || bottom <= top) {
            clearDropHint();
            return;
        }
        if (!dropOutline || !dropLabel) {
            dropOutline = document.createElement('div');
            dropOutline.setAttribute('data-atlas-workbench-drop-hint', '');
            dropOutline.style.cssText = 'position:fixed;box-sizing:border-box;pointer-events:none;z-index:2147483646;'
                + 'border:2px solid #f5ad42;border-radius:4px;background:rgba(245,173,66,.13);';
            dropLabel = document.createElement('div');
            dropLabel.style.cssText = 'position:absolute;right:2px;max-width:calc(100% - 4px);box-sizing:border-box;'
                + 'padding:2px 7px;border-radius:3px;background:#f5ad42;color:#211708;'
                + 'font:600 12px/16px system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
            dropLabel.textContent = addHint ?? 'Release to confirm adding to atlas';
            dropOutline.append(dropLabel);
            document.body.append(dropOutline);
        }
        Object.assign(dropOutline.style, {
            left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px`,
        });
        // Put the label just below the outline when it would cover the hovered row.
        const labelBelow = event.clientY < top + 25 && bottom + 24 <= window.innerHeight;
        dropLabel.style.top = labelBelow ? '100%' : '1px';
    }

    function canHintFileDrop(data: DataTransfer): boolean {
        // Chromium protects local names until drop. Empty types can be folders.
        const files = Array.from(data.items ?? []).filter(item => item.kind === 'file');
        return files.every(item => !item.type || /^(image\/(x-)?png|application\/octet-stream)$/i.test(item.type));
    }

    function externalPaths(data: DataTransfer): string[] {
        if (!data.files.length) return [];
        const { webUtils } = require('electron') as { webUtils?: { getPathForFile(file: File): string } };
        const { lstatSync } = require('node:fs') as typeof import('node:fs');
        const paths: string[] = [];
        for (const file of Array.from(data.files)) {
            const path = webUtils?.getPathForFile(file) || (file as File & { path?: string }).path;
            if (!path) return [];
            try {
                const stat = lstatSync(path);
                if (!stat.isDirectory() && !(stat.isFile() && /\.png$/i.test(path))) return [];
            } catch { return []; }
            paths.push(path);
        }
        return paths;
    }

    // Capture the selection before Creator handles the row press and can collapse it.
    window.addEventListener('pointerdown', event => {
        pressed = undefined;
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const asset = row(event);
        if (!asset || !isFrame(asset)) return;
        const ids = [...Editor.Selection.getSelected('asset')];
        if (ids.includes(asset.uuid)) pressed = { uuid: asset.uuid, ids };
    }, options);
    window.addEventListener('pointerup', () => { pressed = undefined; }, options);
    window.addEventListener('pointercancel', () => { pressed = undefined; }, options);

    window.addEventListener('dragstart', event => {
        const asset = row(event);
        draggedFrameUuid = undefined;
        const snapshot = pressed;
        pressed = undefined;
        if (!asset || !isFrame(asset)) return;
        const selected = snapshot?.uuid === asset.uuid ? snapshot.ids : Editor.Selection.getSelected('asset');
        const ids = selected.includes(asset.uuid) ? [...new Set([asset.uuid, ...selected])] : [asset.uuid];
        const payload = ids.length === 1 ? asset.uuid : ids;
        if (fileDragChannel && event.composedPath().some(entry => entry instanceof Element && entry.matches(handleSelector))) {
            event.preventDefault();
            event.stopImmediatePropagation();
            const { ipcRenderer } = require('electron') as typeof import('electron');
            ipcRenderer.send(fileDragChannel, payload);
            return;
        }
        if (!event.dataTransfer || !ids.every(id => id.includes('@'))) return;
        // The asset tree updates selection during a drag and after an import.
        // Use the source and selection from the start of this particular drag.
        draggedFrameUuid = payload;
        event.dataTransfer.setData(frameDragType, typeof payload === 'string' ? payload : JSON.stringify(payload));
        // The normal tree has no move operation for atlas subassets. Advertise
        // copy at drag start so Chromium can deliver a drop onto our export target.
        event.dataTransfer.effectAllowed = 'copyMove';
    }, options);
    window.addEventListener('dragend', () => {
        draggedFrameUuid = undefined;
        clearDropHint();
    }, options);
    window.addEventListener('dragleave', () => {
        // Crossing a child row emits leave before the next dragover.
        if (dropOutline && leaveTimer === undefined) leaveTimer = window.setTimeout(clearDropHint, 90);
    }, options);
    window.addEventListener('blur', clearDropHint, options);
    controller.signal.addEventListener('abort', clearDropHint, { once: true });
    function allowDrop(event: DragEvent): void {
        const asset = row(event);
        const data = event.dataTransfer;
        if (!asset || asset.readonly || !data || !/^db:\/\/assets(?:\/|$)/.test(asset.url)) {
            clearDropHint();
            return;
        }
        const files = data.types.includes('Files');
        const exportFrame = !files && asset.isDirectory && (draggedFrameUuid || data.types.includes(frameDragType));
        const atlasUuid = files && atlasTarget(asset);
        if (atlasUuid && canHintFileDrop(data)) showDropHint(event, atlasUuid);
        else clearDropHint();
        if (exportFrame || atlasUuid) {
            event.preventDefault();
            event.stopImmediatePropagation();
            data.dropEffect = exportFrame && /^(move|linkMove)$/.test(data.effectAllowed) ? 'move' : 'copy';
        }
    }
    window.addEventListener('dragenter', allowDrop, options);
    window.addEventListener('dragover', allowDrop, options);
    window.addEventListener('drop', event => {
        clearDropHint();
        const localFrameUuid = draggedFrameUuid;
        draggedFrameUuid = undefined;
        const asset = row(event);
        const data = event.dataTransfer;
        if (!asset || asset.readonly || !data || !/^db:\/\/assets(?:\/|$)/.test(asset.url)) return;
        const files = data.types.includes('Files');
        const encoded = !files && data.getData(frameDragType);
        let frameUuid = localFrameUuid;
        if (!files && !frameUuid && encoded) {
            try {
                const parsed = encoded.startsWith('[') ? JSON.parse(encoded) : encoded;
                if (typeof parsed === 'string' || (Array.isArray(parsed) && parsed.length && parsed.every(id => typeof id === 'string'))) frameUuid = parsed;
            } catch { return; }
        }
        if (!files && frameUuid && asset.isDirectory) {
            event.preventDefault();
            event.stopImmediatePropagation();
            void Editor.Message.request('atlas-workbench', 'split-frame', frameUuid, asset.uuid).catch(console.error);
            return;
        }
        const atlasUuid = files && atlasTarget(asset);
        if (atlasUuid) {
            const paths = externalPaths(data);
            if (!paths.length) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            void Editor.Message.request('atlas-workbench', 'add-dropped', atlasUuid, paths).catch(console.error);
        }
    }, options);
}

export function enableNativeDrop(): () => void {
    if (!['3.8.7', '3.8.8'].includes(Editor.App.version)) return () => {};
    const { app, BrowserWindow, ipcMain, nativeImage } = require('electron') as typeof import('electron');
    const windows = new Map<Contents, () => void>();
    const fileDragChannel = process.platform === 'win32' || process.platform === 'darwin'
        ? 'atlas-workbench:start-file-drag' : undefined;
    let active = true;
    let draggingFile = false;
    const isLocalEditor = (contents: Contents) => !contents.isDestroyed()
        && /^file:\/\/.*\/resources\/app\.asar\//i.test(contents.getURL());
    const canDrag = (sender: WebContents) => active && windows.has(sender) && isLocalEditor(sender);
    async function startFileDrag(event: IpcMainEvent, uuid: unknown): Promise<void> {
        const sender = event.sender;
        const ids = Array.isArray(uuid) ? uuid : [uuid];
        if (draggingFile || !canDrag(sender) || event.senderFrame !== sender.mainFrame
            || !ids.length || !ids.every(id => typeof id === 'string' && /^[\w-]+@[\w-]+$/.test(id))) return;
        draggingFile = true;
        try {
            const files = await stageSpriteDragFiles(ids);
            if (!canDrag(sender)) return;
            // Electron requires a non-empty drag image on macOS. Keep even very
            // tall or wide PNGs within the same 48 × 48 preview bounds.
            const image = nativeImage.createFromPath(files[0]);
            if (image.isEmpty()) throw new Error(t('dragIconFailed'));
            const { width, height } = image.getSize();
            const scale = Math.min(1, 48 / Math.max(width, height));
            const icon = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
            const item = { file: files[0], files, icon };
            sender.startDrag(item);
        } catch (error) {
            if (canDrag(sender)) await Editor.Dialog.error(t('failed'), { detail: error instanceof Error ? error.message : String(error) });
        } finally {
            draggingFile = false;
        }
    }
    if (fileDragChannel) ipcMain.on(fileDragChannel, startFileDrag);
    const apply = (contents: Contents, enable: boolean) => {
        if (!isLocalEditor(contents)) return;
        const args = [enable, fileDragChannel ?? null, t('dragFileHint'), t('dropAtlasHint')];
        void contents.executeJavaScript(`(${installDropListeners.toString()})(...${JSON.stringify(args)})`).catch(error => {
            if (!contents.isDestroyed()) console.warn('[atlas-workbench] Native drop:', error);
        });
    };
    const watch = (contents: Contents) => {
        if (windows.has(contents)) return;
        const ready = () => apply(contents, true);
        windows.set(contents, ready);
        contents.on('did-finish-load', ready);
        ready();
    };
    const created = (_event: unknown, window: { webContents: Contents }) => watch(window.webContents);
    for (const window of BrowserWindow.getAllWindows()) watch(window.webContents);
    app.on('browser-window-created', created);
    return () => {
        active = false;
        if (fileDragChannel) ipcMain.off(fileDragChannel, startFileDrag);
        app.off('browser-window-created', created);
        for (const [contents, ready] of windows) {
            if (contents.isDestroyed()) continue;
            contents.off('did-finish-load', ready);
            apply(contents, false);
        }
        windows.clear();
    };
}
