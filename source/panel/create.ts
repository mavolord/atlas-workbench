import { CREATE_PANEL, EXTENSION, t } from '../editor/messages';
import type { CreateRequest } from '../editor/messages';

type NameInput = HTMLElement & { value: string };
let request: CreateRequest | null = null;
let nameInput: NameInput | undefined;
let submitButton: HTMLElement | undefined;
let progressLabel: HTMLElement | undefined;
let submitting = false;

function showRequest(next: CreateRequest | null): void {
    request = next;
    if (nameInput) nameInput.value = next?.defaultName ?? '';
    if (submitButton) {
        submitButton.textContent = t(next?.convert ? 'convert' : 'confirm');
        submitButton.toggleAttribute('disabled', !next || submitting);
    }
    if (progressLabel) progressLabel.textContent = next ? '' : t('createSelectImages');
}

export = Editor.Panel.define({
    template: `<section>
        <ui-prop>
            <ui-label slot="label">${t('name')}</ui-label>
            <ui-input slot="content" id="name"></ui-input>
        </ui-prop>
        <div class="actions"><ui-button id="submit" disabled>${t('confirm')}</ui-button></div>
        <div id="progress" role="status"></div>
    </section>`,
    style: 'section { padding: 12px; } .actions { display: flex; justify-content: flex-end; margin-top: 12px; } #progress { margin-top: 8px; }',
    $: { name: '#name', submit: '#submit', progress: '#progress' },
    methods: {
        onCreateRequest(next: CreateRequest) {
            if (!request || next.revision > request.revision) showRequest(next);
        },
        onConversionProgress(status: string) {
            if (progressLabel && submitting) progressLabel.textContent = status;
        },
    },
    ready() {
        const name = this.$.name as NameInput;
        const button = this.$.submit as HTMLElement;
        const progress = this.$.progress as HTMLElement;
        submitButton = button;
        nameInput = name;
        progressLabel = progress;
        // The open broadcast can arrive before this panel has finished loading.
        void Editor.Message.request(EXTENSION, 'get-create-request').then(next => {
            if (nameInput === name && !request) showRequest(next);
        }).catch(error => {
            if (nameInput === name && !request) progress.textContent = String(error);
        });
        button.addEventListener('confirm', async () => {
            if (!request || submitting) return;
            const active = request;
            submitting = true;
            button.setAttribute('disabled', '');
            progress.textContent = t('createResolve');
            try {
                const message = active.convert ? 'convert-atlas' : 'create-atlas';
                const done = await Editor.Message.request(EXTENSION, message, name.value, active.uuid, active.selection);
                if (done && request === active) await Editor.Panel.close(CREATE_PANEL);
            } catch (error) {
                await Editor.Dialog.error(t('failed'), { detail: String(error) });
            } finally {
                submitting = false;
                progress.textContent = '';
                if (button.isConnected) button.toggleAttribute('disabled', !request);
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
