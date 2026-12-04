"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readReferenceFile = readReferenceFile;
exports.uuidSpellings = uuidSpellings;
exports.scanReferenceFiles = scanReferenceFiles;
exports.findReferences = findReferences;
exports.rewriteReferences = rewriteReferences;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const node_worker_threads_1 = require("node:worker_threads");
const serialized = /\.(?:prefab|scene)$/i;
const textAsset = /\.(?:anim|atlas|csv|effect|fnt|json|meta|mtl|plist|[cm]?[jt]s|tsx|txt|xml|ya?ml)$/i;
const uuidLiteral = /["']([0-9a-f-]{36}(?:@[\w-]+)?|[0-9a-f]{2}[A-Za-z0-9+/]{20}(?:@[\w-]+)?|[0-9a-f]{5}[A-Za-z0-9+/]{18}(?:@[\w-]+)?)["']/gi;
const uuidField = /("__uuid__"\s*:\s*)("(?:\\.|[^"\\])*")/g;
const atlasField = /("_atlas"\s*:\s*)(\{[^{}]*\})/g;
/** Read an AssetDB-reported direct user, without enumerating the project. */
async function readReferenceFile(path, sources, frames) {
    if (!serialized.test(path))
        throw new Error(`Creator 检测到无法迁移的子图引用（仅支持 Prefab / Scene）：${path}`);
    const before = await (0, promises_1.readFile)(path);
    const references = referencesIn(before.toString('utf8'), sources, frames, path);
    if (!references.frames.size)
        throw new Error(`Creator 使用者索引与文件内容不一致，请刷新资源后重试：${path}`);
    return { path, before, ...references };
}
/** Creator stores some UUIDs with a 2- or 5-hex-digit prefix and a base64 tail. */
function uuidSpellings(uuid) {
    const [id, sub] = uuid.split('@');
    const hex = id.replace(/-/g, '');
    if (!/^[\da-f]{32}$/i.test(hex))
        return [uuid];
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    return [uuid, ...[2, 5].map(prefix => {
            let encoded = hex.slice(0, prefix);
            for (let offset = prefix; offset < hex.length; offset += 3) {
                const value = parseInt(hex.slice(offset, offset + 3), 16);
                encoded += alphabet[value >> 6] + alphabet[value & 63];
            }
            return sub ? `${encoded}@${sub}` : encoded;
        })];
}
function assetReference(value) {
    if (!value || typeof value !== 'object' || !('__uuid__' in value) || typeof value.__uuid__ !== 'string')
        return;
    return value;
}
function referencesIn(text, sources, frames, path, atlas) {
    const found = new Map();
    let atlasLinks = 0;
    const pending = [JSON.parse(text.replace(/^\uFEFF/, ''))];
    while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== 'object')
            continue;
        const properties = value;
        for (const [key, entry] of Object.entries(properties)) {
            if (atlas && properties.__type__ === 'cc.Sprite' && key === '_atlas') {
                const link = assetReference(entry);
                const paired = assetReference(properties._spriteFrame);
                if (link && sources.get(link.__uuid__) === atlas && paired && frames.has(sources.get(paired.__uuid__) ?? '')
                    && (!link.__expectedType__ || link.__expectedType__ === 'cc.SpriteAtlas')
                    && Object.keys(link).every(field => field === '__uuid__' || field === '__expectedType__')) {
                    // Creator fills this secondary pointer when a SpriteFrame is dragged from an atlas.
                    // The Sprite keeps displaying its migrated SpriteFrame with a null atlas pointer.
                    atlasLinks++;
                    continue;
                }
            }
            if (typeof entry !== 'string' || !sources.has(entry)) {
                if (entry && typeof entry === 'object')
                    pending.push(entry);
                continue;
            }
            const frame = sources.get(entry);
            if (key !== '__uuid__' || !frames.has(frame)
                || (properties.__expectedType__ !== undefined && properties.__expectedType__ !== 'cc.SpriteFrame')) {
                throw new Error(`检测到无法迁移的原图引用：${path}\n${entry}`);
            }
            found.set(frame, (found.get(frame) ?? 0) + 1);
        }
    }
    return { frames: found, atlasLinks };
}
async function scanReferenceFiles({ root, sources, frames, ownMetas, pathLiterals, atlas, previous }, progress) {
    const files = [];
    const snapshot = new Map();
    let visited = 0;
    let read = 0;
    let lastProgress = 0;
    const directories = [root];
    const queue = [];
    const readBatch = async () => {
        const batch = queue.splice(0);
        const results = await Promise.allSettled(batch.map(async (path) => {
            // Check ctime as well as mtime so edits that restore mtime still get scanned.
            const info = await (0, promises_1.stat)(path, { bigint: true });
            const version = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
            if (!previous)
                snapshot.set(path, version);
            if (previous?.get(path) === version)
                return null;
            const before = await (0, promises_1.readFile)(path);
            read += 1;
            const text = before.toString('utf8');
            const display = (0, node_path_1.relative)(root, path);
            if (/^\.[cm]?[jt]sx?$/i.test((0, node_path_1.extname)(path))) {
                for (const [, literal] of text.matchAll(/["'`]([^"'\x60\r\n]+)["'`]/g)) {
                    if (pathLiterals.has(literal))
                        throw new Error(`检测到按路径引用原图：${display}\n${literal}`);
                }
            }
            let containsSource = false;
            for (const [, uuid] of text.matchAll(uuidLiteral)) {
                if (!sources.has(uuid))
                    continue;
                containsSource = true;
                break;
            }
            if (!containsSource)
                return null;
            if (!serialized.test(path))
                throw new Error(`检测到 Prefab 或场景以外的原图引用：${display}`);
            try {
                const references = referencesIn(text, sources, frames, display, atlas);
                return references.frames.size ? { path, before, ...references } : null;
            }
            catch (error) {
                if (error instanceof SyntaxError)
                    throw new Error(`无法解析资源引用：${display}`);
                throw error;
            }
        }));
        for (const result of results) {
            if (result.status === 'rejected')
                throw result.reason;
            if (result.value)
                files.push(result.value);
        }
        visited += batch.length;
        if (Date.now() - lastProgress >= 350) {
            lastProgress = Date.now();
            progress(visited);
        }
    };
    for (let directory = directories.pop(); directory; directory = directories.pop()) {
        const entries = await (0, promises_1.readdir)(directory, { withFileTypes: true });
        for (const entry of entries) {
            const path = (0, node_path_1.join)(directory, entry.name);
            if (entry.isDirectory()) {
                if (!entry.name.startsWith('.'))
                    directories.push(path);
                continue;
            }
            if (!entry.isFile() || ownMetas.has(path) || (!serialized.test(path) && !textAsset.test(path)))
                continue;
            queue.push(path);
            if (queue.length >= 16)
                await readBatch();
        }
    }
    if (queue.length)
        await readBatch();
    return { files, snapshot, visited, read };
}
function findReferences(input, progress) {
    return new Promise((resolve, reject) => {
        const worker = new node_worker_threads_1.Worker(require.resolve('./reference-scan-worker'), { workerData: input });
        worker.on('message', (message) => {
            if ('count' in message) {
                progress(message.count);
            }
            else if ('result' in message) {
                const { result } = message;
                // Node delivers Buffers as Uint8Arrays across worker boundaries.
                for (const file of result.files)
                    file.before = Buffer.from(file.before);
                resolve(result);
            }
            else {
                reject(new Error(message.error));
            }
        });
        worker.once('error', reject);
        worker.once('exit', code => reject(new Error(`引用扫描进程未返回结果（退出码 ${code}）`)));
    });
}
function rewriteReferences(file, sources, replacements, atlas) {
    let text = file.before.toString('utf8');
    if (atlas && file.atlasLinks) {
        let cleared = 0;
        text = text.replace(atlasField, (match, prefix, token) => {
            const link = assetReference(JSON.parse(token));
            if (!link || sources.get(link.__uuid__) !== atlas)
                return match;
            cleared++;
            return prefix + 'null';
        });
        if (cleared !== file.atlasLinks)
            throw new Error(`无法完整解除原图集引用：${file.path}`);
    }
    const next = text.replace(uuidField, (match, prefix, token) => {
        const id = sources.get(JSON.parse(token));
        const replacement = id && replacements.get(id);
        return replacement ? prefix + JSON.stringify(replacement) : match;
    });
    const newIds = new Set(replacements.values());
    const after = referencesIn(next, new Map([...newIds].map(id => [id, id])), newIds, file.path);
    const remaining = referencesIn(next, sources, new Set(replacements.keys()), file.path);
    if (remaining.frames.size || [...file.frames].some(([id, count]) => after.frames.get(replacements.get(id)) !== count)) {
        throw new Error(`无法完整迁移资源引用：${file.path}`);
    }
    return { path: file.path, before: file.before, data: Buffer.from(next) };
}
