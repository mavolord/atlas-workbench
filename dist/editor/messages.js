"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CREATE_REQUEST_CHANGED = exports.CONVERSION_PROGRESS = exports.DRAG_TARGET_CHANGED = exports.DRAG_PANEL = exports.CREATE_PANEL = exports.EXTENSION = void 0;
exports.t = t;
exports.EXTENSION = 'atlas-workbench';
exports.CREATE_PANEL = `${exports.EXTENSION}.create`;
exports.DRAG_PANEL = `${exports.EXTENSION}.drag`;
exports.DRAG_TARGET_CHANGED = `${exports.EXTENSION}:drag-target-changed`;
exports.CONVERSION_PROGRESS = `${exports.EXTENSION}:conversion-progress`;
exports.CREATE_REQUEST_CHANGED = `${exports.EXTENSION}:create-request-changed`;
function t(key) {
    return Editor.I18n.t(`${exports.EXTENSION}.${key}`);
}
