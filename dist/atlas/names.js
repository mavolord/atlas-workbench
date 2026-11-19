"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fileName = fileName;
exports.frameStem = frameStem;
exports.nameKey = nameKey;
const node_path_1 = require("node:path");
function fileName(name) {
    if (!name || name === '.' || name === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(name)
        || /[ .]$/.test(name) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
        throw new Error(`不支持的文件名：${name}`);
    }
    return name;
}
function frameStem(name) {
    const ext = (0, node_path_1.extname)(name);
    return ext ? name.slice(0, -ext.length) : name;
}
function nameKey(name) {
    return name.normalize('NFC').toLowerCase();
}
