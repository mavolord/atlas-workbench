"use strict";
const messages_1 = require("../editor/messages");
let changeTarget;
let dispose;
function draggedIds(event) {
    const payload = event.dataTransfer?.getData('application/x-atlas-workbench-frame');
    if (payload) {
        try {
            const ids = payload.startsWith('[') ? JSON.parse(payload) : [payload];
            if (Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string'))
                return ids;
        }
        catch { /* Fall back to Creator's drag information. */ }
    }
    // Creator can clear its shared drag information before the drop event runs.
    const ui = Editor.UI;
    const current = ui?.DragArea?.currentDragInfo;
    const items = Array.isArray(current) ? current : current ? [current] : [];
    const values = items.flatMap(item => [item.value, ...(Array.isArray(item.additional) ? item.additional.map(a => a.value) : [])]);
    if (!values.some(value => typeof value === 'string' && value))
        values.push(event.dataTransfer?.getData('value'));
    return [...new Set(values.filter((value) => typeof value === 'string' && value.length > 0))];
}
function droppedPaths(event) {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length)
        return [];
    // Electron 31 supplies File.path. Newer Electron versions expose webUtils.
    const { webUtils } = require('electron');
    return files.map(file => webUtils?.getPathForFile(file) || file.path || '').filter(Boolean);
}
function bindDrop(zone, handler, report, queue = false) {
    let pendingIds = [];
    let active = true;
    let pending = 0;
    function intercept(event) {
        event.preventDefault();
        event.stopPropagation();
    }
    function over(event) {
        intercept(event);
        const ids = draggedIds(event);
        if (ids.length)
            pendingIds = ids;
        if (event.dataTransfer)
            event.dataTransfer.dropEffect = pending && !queue ? 'none' : 'copy';
        if (!pending || queue)
            zone.classList.add('over');
    }
    function reset() {
        pendingIds = [];
        zone.classList.remove('over');
    }
    function leave(event) {
        if (!(event.relatedTarget instanceof Node) || !zone.contains(event.relatedTarget))
            reset();
    }
    async function drop(event) {
        intercept(event);
        const remembered = pendingIds;
        reset();
        if (pending && !queue)
            return;
        if (pending && active)
            report((0, messages_1.t)('addQueued'));
        pending++;
        try {
            const ids = draggedIds(event);
            const done = await handler({ ids: ids.length ? ids : remembered, paths: droppedPaths(event) });
            if (active)
                report(pending > 1 ? (0, messages_1.t)('addQueued') : done ? (0, messages_1.t)('dropDone') : '');
        }
        catch (error) {
            if (active)
                report(error instanceof Error ? error.message : String(error));
        }
        finally {
            pending--;
        }
    }
    zone.addEventListener('dragenter', over);
    zone.addEventListener('dragover', over);
    zone.addEventListener('dragleave', leave);
    zone.addEventListener('drop', drop);
    return () => {
        active = false;
        reset();
        zone.removeEventListener('dragenter', over);
        zone.removeEventListener('dragover', over);
        zone.removeEventListener('dragleave', leave);
        zone.removeEventListener('drop', drop);
    };
}
module.exports = Editor.Panel.define({
    template: `<section>
        <div id="append" class="zone">
            ${(0, messages_1.t)('dropAppend')}
            <div class="path">${(0, messages_1.t)('dropTargetAtlas')}<span id="target"></span></div>
        </div>
        <div id="export" class="zone">${(0, messages_1.t)('dropExport')}</div>
        <div>
            <div id="directory-zone" class="zone">
                <div class="path">${(0, messages_1.t)('dropDirectory')}<span id="directory"></span></div>
                <div class="hint">${(0, messages_1.t)('dropDirectoryHint')}</div>
            </div>
            <div class="buttons">
                <ui-button id="choose" disabled>${(0, messages_1.t)('dropChooseDirectory')}</ui-button>
                <ui-button id="reset" disabled>${(0, messages_1.t)('dropResetDirectory')}</ui-button>
            </div>
        </div>
        <div id="status" role="status"></div>
    </section>`,
    style: `:host { overflow: auto; }
        section { padding: 10px; display: grid; gap: 8px; }
        .zone { border: 1px dashed var(--color-normal-contrast-emphasis, #666); padding: 12px; }
        .zone.over { border-style: solid; background: var(--color-focus-fill, #384d69); }
        .path { margin-top: 6px; }
        .path span { display: block; margin-top: 3px; overflow-wrap: anywhere; user-select: text; }
        #directory-zone .path { margin-top: 0; }
        .hint { margin-top: 6px; }
        .buttons { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
        #status { white-space: pre-wrap; overflow-wrap: anywhere; }`,
    $: { output: '#export', append: '#append', target: '#target', directory: '#directory', directoryZone: '#directory-zone',
        choose: '#choose', reset: '#reset', status: '#status' },
    methods: {
        onTargetChanged(choice) {
            changeTarget?.(choice);
        },
    },
    ready() {
        const output = this.$.output;
        const append = this.$.append;
        const target = this.$.target;
        const directoryLabel = this.$.directory;
        const directoryZone = this.$.directoryZone;
        const choose = this.$.choose;
        const reset = this.$.reset;
        const status = this.$.status;
        let atlas = null;
        let directory = '';
        let active = true;
        let editingDirectory = false;
        const report = (message) => { if (active)
            status.textContent = message; };
        const reportError = (error) => report(error instanceof Error ? error.message : String(error));
        const showAtlas = () => {
            target.textContent = atlas?.label ?? (0, messages_1.t)('dropNoAtlas');
            target.title = atlas?.label ?? '';
        };
        const showDirectory = () => {
            directoryLabel.textContent = directory || (0, messages_1.t)('dropDefaultDirectory');
            directoryLabel.title = directory;
            choose.toggleAttribute('disabled', editingDirectory);
            reset.toggleAttribute('disabled', editingDirectory || !directory);
        };
        let receivedTarget = false;
        changeTarget = choice => {
            receivedTarget = true;
            atlas = choice;
            showAtlas();
        };
        showAtlas();
        const settingsReady = Editor.Message.request(messages_1.EXTENSION, 'get-drag-settings').then(settings => {
            if (!active)
                return;
            if (!receivedTarget) {
                atlas = settings.atlas;
                showAtlas();
            }
            directory = settings.directory;
            showDirectory();
        }).catch(error => {
            reportError(error);
            if (active)
                showDirectory();
        });
        async function editDirectory(action) {
            await settingsReady;
            if (!active || editingDirectory)
                return false;
            editingDirectory = true;
            showDirectory();
            report('');
            try {
                const value = await action();
                if (active && value !== null)
                    directory = value;
                return value !== null;
            }
            finally {
                editingDirectory = false;
                if (active)
                    showDirectory();
            }
        }
        const chooseDirectory = () => editDirectory(() => Editor.Message.request(messages_1.EXTENSION, 'choose-export-directory')).catch(reportError);
        const restoreDefault = () => editDirectory(async () => {
            await Editor.Message.request(messages_1.EXTENSION, 'reset-export-directory');
            return '';
        }).catch(reportError);
        choose.addEventListener('confirm', chooseDirectory);
        reset.addEventListener('confirm', restoreDefault);
        const unbindDirectory = bindDrop(directoryZone, ({ ids, paths }) => editDirectory(() => Editor.Message.request(messages_1.EXTENSION, 'set-dropped-export-directory', paths, ids)), report);
        const unbindExport = bindDrop(output, async ({ ids, paths }) => {
            if (paths.length || !ids.length)
                throw new Error((0, messages_1.t)('dropOneFrame'));
            await settingsReady;
            if (editingDirectory)
                throw new Error((0, messages_1.t)('busy'));
            return active && Editor.Message.request(messages_1.EXTENSION, 'export-panel-frame', ids);
        }, report);
        const unbindAppend = bindDrop(append, async ({ ids, paths }) => {
            if (paths.length) {
                await settingsReady;
                if (!active)
                    return false;
                if (!atlas)
                    throw new Error((0, messages_1.t)('dropNoAtlas'));
                return Editor.Message.request(messages_1.EXTENSION, 'add-dropped', atlas.uuid, paths);
            }
            if (ids.length !== 1)
                throw new Error((0, messages_1.t)('dropNoAtlas'));
            if (!await Editor.Message.request(messages_1.EXTENSION, 'set-drag-target', ids[0]))
                throw new Error((0, messages_1.t)('dropNoAtlas'));
            return true;
        }, report, true);
        dispose = () => {
            active = false;
            choose.removeEventListener('confirm', chooseDirectory);
            reset.removeEventListener('confirm', restoreDefault);
            unbindDirectory();
            unbindExport();
            unbindAppend();
        };
    },
    close() {
        dispose?.();
        dispose = undefined;
        changeTarget = undefined;
    },
});
