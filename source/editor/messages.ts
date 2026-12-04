export const EXTENSION = 'atlas-workbench';
export const CREATE_PANEL = `${EXTENSION}.create`;
export const DRAG_PANEL = `${EXTENSION}.drag`;
export const DRAG_TARGET_CHANGED = `${EXTENSION}:drag-target-changed`;
export const CONVERSION_PROGRESS = `${EXTENSION}:conversion-progress`;
export const CREATE_REQUEST_CHANGED = `${EXTENSION}:create-request-changed`;
export const RENAME_PANEL = `${EXTENSION}.rename`;
export const RENAME_REQUEST_CHANGED = `${EXTENSION}:rename-request-changed`;
export const RENAME_PROGRESS = `${EXTENSION}:rename-progress`;

export type AtlasChoice = { uuid: string; label: string };
export type CreateRequest = { revision: number; uuid: string; selection: string[]; convert: boolean; defaultName: string };

declare global {
    interface EditorMessageMaps {
        'atlas-workbench': {
            'open-drag': { params: [uuid?: string]; result: boolean };
            'get-drag-settings': { params: []; result: { atlas: AtlasChoice | null; directory: string } };
            'set-drag-target': { params: [uuid: string]; result: AtlasChoice | null };
            'choose-export-directory': { params: []; result: string | null };
            'set-dropped-export-directory': { params: [paths: string[], ids: string[]]; result: string };
            'reset-export-directory': { params: []; result: void };
            'export-panel-frame': { params: [uuid: string | string[]]; result: boolean };
            'add-dropped': { params: [uuid: string, files: string[]]; result: boolean };
            'split-frame': { params: [uuid: string | string[], folderUuid?: string]; result: boolean };
            'open-create': { params: [uuid: string, selection: string[], convert?: boolean]; result: boolean };
            'get-create-request': { params: []; result: CreateRequest | null };
            'create-atlas': { params: [name: string, uuid: string, selection: string[]]; result: boolean };
            'convert-atlas': { params: [name: string, uuid: string, selection: string[]]; result: boolean };
            'convert-to-sprites': { params: [uuid: string]; result: boolean };
            'add-images': { params: [uuid: string]; result: boolean };
            'remove-images': { params: [uuid: string, selection: string[]]; result: boolean };
            'open-rename': { params: [uuid: string]; result: boolean };
            'get-rename-request': { params: []; result: import('./rename-frame').RenameRequest | null };
            'rename-frame': { params: [uuid: string, name: string, expectedName: string]; result: boolean };
            'split-atlas': { params: [uuid: string]; result: boolean };
        };
    }
}

export function t(key: string): string {
    return Editor.I18n.t(`${EXTENSION}.${key}`);
}
