import { EXTENSION, RENAME_PANEL, t } from '../editor/messages';
import type { RenameRequest } from '../editor/rename-frame';

type Input = HTMLElement & { value: string };
let request: RenameRequest | null = null;
let nameInput: Input | undefined;
let targetLabel: HTMLElement | undefined;
let submit: HTMLElement | undefined;
let submitting = false;
let progressLabel: HTMLElement | undefined;

function show(next: RenameRequest | null): void {
    if (submitting) return;
    if (next && request && next.uuid === request.uuid && next.name === request.name && next.atlas === request.atlas) return;
    request = next;
    if (nameInput) nameInput.value = next?.name ?? '';
    if (targetLabel) targetLabel.textContent = next ? `${next.atlas}\n${next.name}` : '';
    submit?.toggleAttribute('disabled', !next);
}

export = Editor.Panel.define({
    template: `<section>
        <div id="target"></div>
        <ui-prop><ui-label slot="label">${t('renameName')}</ui-label><ui-input id="name" slot="content"></ui-input></ui-prop>
        <p>${t('renameHint')}</p>
        <div id="progress"></div>
        <ui-button id="submit" disabled>${t('confirm')}</ui-button>
    </section>`,
    style: ':host { overflow: auto; } section { padding: 12px; } #target { white-space: pre-wrap; overflow-wrap: anywhere; margin-bottom: 8px; } p { margin: 8px 0; }',
    $: { name: '#name', target: '#target', submit: '#submit', progress: '#progress' },
    methods: {
        onRenameRequest(next: RenameRequest) { show(next); },
        onProgress(status: string) { if (submitting && progressLabel) progressLabel.textContent = status; },
    },
    ready() {
        const name = this.$.name as Input;
        const button = this.$.submit as HTMLElement;
        nameInput = name;
        submit = button;
        targetLabel = this.$.target as HTMLElement;
        progressLabel = this.$.progress as HTMLElement;
        const initial = request;
        request = null;
        if (initial) show(initial);
        void Editor.Message.request(EXTENSION, 'get-rename-request').then(next => {
            if (nameInput === name && !request) show(next);
        }).catch(error => console.error('[atlas-workbench]', error));
        button.addEventListener('confirm', async () => {
            if (!request || submitting) return;
            const current = request;
            submitting = true;
            if (progressLabel) progressLabel.textContent = t('convertCheckDatabase');
            button.setAttribute('disabled', '');
            try {
                const done = await Editor.Message.request(EXTENSION, 'rename-frame', current.uuid, name.value, current.name);
                if (done && request === current && nameInput === name) await Editor.Panel.close(RENAME_PANEL);
            } catch (error) {
                console.error('[atlas-workbench]', error);
                await Editor.Dialog.error(t('failed'), { detail: String(error) });
            } finally {
                submitting = false;
                if (progressLabel) progressLabel.textContent = '';
                if (nameInput === name) button.toggleAttribute('disabled', !request);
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
