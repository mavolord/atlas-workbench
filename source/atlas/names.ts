import { extname } from 'node:path';

export function fileName(name: string): string {
    if (!name || name === '.' || name === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(name)
        || /[ .]$/.test(name) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
        throw new Error(`不支持的文件名：${name}`);
    }
    return name;
}

export function frameStem(name: string): string {
    const ext = extname(name);
    return ext ? name.slice(0, -ext.length) : name;
}

export function nameKey(name: string): string {
    return name.normalize('NFC').toLowerCase();
}
