"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RENAME_PROGRESS = exports.RENAME_REQUEST_CHANGED = exports.RENAME_PANEL = exports.CREATE_REQUEST_CHANGED = exports.CONVERSION_PROGRESS = exports.DRAG_TARGET_CHANGED = exports.DRAG_PANEL = exports.CREATE_PANEL = exports.EXTENSION = void 0;
exports.t = t;
exports.EXTENSION = 'atlas-workbench';
exports.CREATE_PANEL = `${exports.EXTENSION}.create`;
exports.DRAG_PANEL = `${exports.EXTENSION}.drag`;
exports.DRAG_TARGET_CHANGED = `${exports.EXTENSION}:drag-target-changed`;
exports.CONVERSION_PROGRESS = `${exports.EXTENSION}:conversion-progress`;
exports.CREATE_REQUEST_CHANGED = `${exports.EXTENSION}:create-request-changed`;
exports.RENAME_PANEL = `${exports.EXTENSION}.rename`;
exports.RENAME_REQUEST_CHANGED = `${exports.EXTENSION}:rename-request-changed`;
exports.RENAME_PROGRESS = `${exports.EXTENSION}:rename-progress`;
function t(key) {
    return Editor.I18n.t(`${exports.EXTENSION}.${key}`);
}
