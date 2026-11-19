"use strict";
const messages_1 = require("../editor/messages");
let request = null;
let nameInput;
let submitButton;
let progressLabel;
let submitting = false;
function showRequest(next) {
    request = next;
    if (nameInput)
        nameInput.value = next?.defaultName ?? '';
    if (submitButton) {
        submitButton.textContent = (0, messages_1.t)(next?.convert ? 'convert' : 'confirm');
        submitButton.toggleAttribute('disabled', !next || submitting);
    }
    if (progressLabel)
        progressLabel.textContent = next ? '' : (0, messages_1.t)('createSelectImages');
}
module.exports = Editor.Panel.define({
    template: `<section>
        <ui-prop>
            <ui-label slot="label">${(0, messages_1.t)('name')}</ui-label>
            <ui-input slot="content" id="name"></ui-input>
        </ui-prop>
        <div class="actions"><ui-button id="submit" disabled>${(0, messages_1.t)('confirm')}</ui-button></div>
        <div id="progress" role="status"></div>
    </section>`,
    style: 'section { padding: 12px; } .actions { display: flex; justify-content: flex-end; margin-top: 12px; } #progress { margin-top: 8px; }',
    $: { name: '#name', submit: '#submit', progress: '#progress' },
    methods: {
        onCreateRequest(next) {
            if (!request || next.revision > request.revision)
                showRequest(next);
        },
        onConversionProgress(status) {
            if (progressLabel && submitting)
                progressLabel.textContent = status;
        },
    },
    ready() {
        const name = this.$.name;
        const button = this.$.submit;
        const progress = this.$.progress;
        submitButton = button;
        nameInput = name;
        progressLabel = progress;
        // The open broadcast can arrive before this panel has finished loading.
        void Editor.Message.request(messages_1.EXTENSION, 'get-create-request').then(next => {
            if (nameInput === name && !request)
                showRequest(next);
        }).catch(error => {
            if (nameInput === name && !request)
                progress.textContent = String(error);
        });
        button.addEventListener('confirm', async () => {
            if (!request || submitting)
                return;
            const active = request;
            submitting = true;
            button.setAttribute('disabled', '');
            progress.textContent = (0, messages_1.t)('createResolve');
            try {
                const message = active.convert ? 'convert-atlas' : 'create-atlas';
                const done = await Editor.Message.request(messages_1.EXTENSION, message, name.value, active.uuid, active.selection);
                if (done && request === active)
                    await Editor.Panel.close(messages_1.CREATE_PANEL);
            }
            catch (error) {
                await Editor.Dialog.error((0, messages_1.t)('failed'), { detail: String(error) });
            }
            finally {
                submitting = false;
                progress.textContent = '';
                if (button.isConnected)
                    button.toggleAttribute('disabled', !request);
            }
        });
    },
    close() {
        request = null;
        nameInput = undefined;
        submitButton = undefined;
        progressLabel = undefined;
    },
});
