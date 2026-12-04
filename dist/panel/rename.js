"use strict";
const messages_1 = require("../editor/messages");
let request = null;
let nameInput;
let targetLabel;
let submit;
let submitting = false;
let progressLabel;
function show(next) {
    if (submitting)
        return;
    if (next && request && next.uuid === request.uuid && next.name === request.name && next.atlas === request.atlas)
        return;
    request = next;
    if (nameInput)
        nameInput.value = next?.name ?? '';
    if (targetLabel)
        targetLabel.textContent = next ? `${next.atlas}\n${next.name}` : '';
    submit?.toggleAttribute('disabled', !next);
}
module.exports = Editor.Panel.define({
    template: `<section>
        <div id="target"></div>
        <ui-prop><ui-label slot="label">${(0, messages_1.t)('renameName')}</ui-label><ui-input id="name" slot="content"></ui-input></ui-prop>
        <p>${(0, messages_1.t)('renameHint')}</p>
        <div id="progress"></div>
        <ui-button id="submit" disabled>${(0, messages_1.t)('confirm')}</ui-button>
    </section>`,
    style: ':host { overflow: auto; } section { padding: 12px; } #target { white-space: pre-wrap; overflow-wrap: anywhere; margin-bottom: 8px; } p { margin: 8px 0; }',
    $: { name: '#name', target: '#target', submit: '#submit', progress: '#progress' },
    methods: {
        onRenameRequest(next) { show(next); },
        onProgress(status) { if (submitting && progressLabel)
            progressLabel.textContent = status; },
    },
    ready() {
        const name = this.$.name;
        const button = this.$.submit;
        nameInput = name;
        submit = button;
        targetLabel = this.$.target;
        progressLabel = this.$.progress;
        const initial = request;
        request = null;
        if (initial)
            show(initial);
        void Editor.Message.request(messages_1.EXTENSION, 'get-rename-request').then(next => {
            if (nameInput === name && !request)
                show(next);
        }).catch(error => console.error('[atlas-workbench]', error));
        button.addEventListener('confirm', async () => {
            if (!request || submitting)
                return;
            const current = request;
            submitting = true;
            if (progressLabel)
                progressLabel.textContent = (0, messages_1.t)('convertCheckDatabase');
            button.setAttribute('disabled', '');
            try {
                const done = await Editor.Message.request(messages_1.EXTENSION, 'rename-frame', current.uuid, name.value, current.name);
                if (done && request === current && nameInput === name)
                    await Editor.Panel.close(messages_1.RENAME_PANEL);
            }
            catch (error) {
                console.error('[atlas-workbench]', error);
                await Editor.Dialog.error((0, messages_1.t)('failed'), { detail: String(error) });
            }
            finally {
                submitting = false;
                if (progressLabel)
                    progressLabel.textContent = '';
                if (nameInput === name)
                    button.toggleAttribute('disabled', !request);
            }
        });
    },
    close() {
        request = null;
        nameInput = undefined;
        targetLabel = undefined;
        submit = undefined;
        progressLabel = undefined;
    },
});
