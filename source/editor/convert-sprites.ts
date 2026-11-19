import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { IAssetMeta } from '@cocos/creator-types/editor/packages/asset-db/@types/public';
import { readDescription, restoreSprite } from '../atlas/codec';
import type { Sprite } from '../atlas/codec';
import { commitFiles, readAtlas, readOptional } from '../atlas/files';
import { fileName, frameStem, nameKey } from '../atlas/names';
import { inCreator, runImageJob } from '../atlas/packing';
import { bundleDirectory, migrateAssets, spriteSettings } from './asset-conversion';
import type { ConversionSource } from './asset-conversion';
import { checkImported, getMeta, isImage, owner, projectAssetPath, query, refresh } from './assets';
import { t } from './messages';
import { target } from './operations';

async function snapshot(path: string, data: Buffer, uuid: string): Promise<ConversionSource> {
    const metaPath = `${path}.meta`;
    const metaBytes = await readOptional(metaPath);
    if (!metaBytes) throw new Error(`找不到图集资源的 meta：${path}`);
    const meta = JSON.parse(metaBytes.toString('utf8')) as IAssetMeta;
    if (meta.uuid !== uuid) throw new Error(`Creator 的资源 UUID 与磁盘上的 meta 不符：${path}`);
    return { path, data, meta, metaPath, metaBytes };
}

async function checkCompanionTexture(plist: string, png: string): Promise<void> {
    const dir = dirname(plist);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.plist$/i.test(entry.name) || entry.name === basename(plist)) continue;
        const path = join(dir, entry.name);
        const data = await readOptional(path);
        if (!data) continue;
        const description = await readDescription(data).catch(() => null);
        if (description && nameKey(description.textureName) === nameKey(basename(png))) {
            throw new Error(`不能删除共享图集贴图，另一个图集正在使用它：${path}`);
        }
    }
}

async function checkDestination(directory: string, paths: readonly string[]): Promise<void> {
    const dir = await lstat(directory).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (!dir) {
        if (await readOptional(`${directory}.meta`)) throw new Error(`输出目录已存在孤立的 meta：${directory}`);
        return;
    }
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error(`输出位置不是普通文件夹：${directory}`);
    const existing = new Set((await readdir(directory)).map(nameKey));
    for (const path of paths) {
        const key = nameKey(basename(path));
        if (existing.has(key) || existing.has(`${key}.meta`)) throw new Error(`输出已存在同名 PNG 或 meta：${path}`);
    }
}

function onlyFrame(meta: IAssetMeta): IAssetMeta | undefined {
    const frames = Object.values(meta.subMetas ?? {}).filter(frame => frame.importer === 'sprite-frame');
    return frames.length === 1 ? frames[0] : undefined;
}

async function saveMeta(meta: IAssetMeta, path: string): Promise<IAssetMeta> {
    if (!await Editor.Message.request('asset-db', 'save-asset-meta', meta.uuid, JSON.stringify(meta))) {
        throw new Error(`Creator 无法保存散图设置：${path}`);
    }
    return getMeta(path);
}

async function importSprite(path: string, sprite: Sprite, original: IAssetMeta): Promise<string> {
    await refresh(path);
    let meta = await getMeta(path);
    if (meta.importer !== 'image') throw new Error(`Creator 没有把输出导入为 PNG 资源：${path}`);
    if (!onlyFrame(meta)) {
        meta.userData.type = 'sprite-frame';
        meta = await saveMeta(meta, path);
    }
    const frame = onlyFrame(meta);
    if (!frame) throw new Error(`Creator 没有生成对应的 SpriteFrame：${path}`);

    const { sourceWidth, sourceHeight, left, top, pixels } = sprite;
    const geometry = { rawWidth: sourceWidth, rawHeight: sourceHeight, width: pixels.width, height: pixels.height,
        offsetX: left - (sourceWidth - pixels.width) / 2, offsetY: (sourceHeight - pixels.height) / 2 - top };
    const settings: Record<string, unknown> = {};
    if (Object.entries(geometry).some(([key, value]) => frame.userData[key] !== value)) {
        // Keep the atlas trim even if the standalone importer would trim this PNG differently.
        Object.assign(settings, geometry, { trimType: 'custom', trimX: left, trimY: top });
    }
    for (const key of spriteSettings) {
        if (original.userData[key] !== undefined && original.userData[key] !== frame.userData[key]) {
            settings[key] = original.userData[key];
        }
    }
    if (Object.keys(settings).length) {
        Object.assign(frame.userData, settings);
        meta = await saveMeta(meta, path);
    }
    const restored = onlyFrame(meta);
    if (!restored || restored.uuid !== frame.uuid || owner(restored.uuid) !== meta.uuid
        || (await query(restored.uuid)).importer !== 'sprite-frame') {
        throw new Error(`散图 SpriteFrame 标识校验失败：${path}`);
    }
    const values = { ...Object.fromEntries(spriteSettings.map(key => [key, original.userData[key]])), ...geometry };
    for (const [key, value] of Object.entries(values)) {
        if (value !== undefined && restored.userData[key] !== value) {
            throw new Error(`散图设置校验失败：${path}\n${key}：预期 ${value}，实际 ${restored.userData[key]}`);
        }
    }
    return restored.uuid;
}

export async function convertToSprites(uuid: string, progress: (status: string) => void = () => {}): Promise<boolean> {
    progress(t('splitConvertRead'));
    const root = await realpath(join(Editor.Project.path, 'assets'));
    const plist = await target(uuid);
    const old = await readAtlas(plist);
    const texture = await query(old.pngPath);
    if (!isImage(texture) || await projectAssetPath(texture) !== old.pngPath) {
        throw new Error(`图集贴图必须是项目内可写的 PNG：${old.pngPath}`);
    }
    const [atlas, png] = await Promise.all([snapshot(plist, old.plist, uuid), snapshot(old.pngPath, old.png, texture.uuid)]);
    checkImported(atlas.meta, old.sprites);
    const frames = new Map(Object.values(atlas.meta.subMetas).filter(frame => frame.importer === 'sprite-frame').map(frame => [frame.name, frame]));
    if ([...frames.values()].some(frame => (frame.userData.meshType ?? 0) !== 0)) {
        throw new Error('图集含有自定义网格子图，无法无损转换为独立 PNG。');
    }
    const dir = join(dirname(plist), fileName(frameStem(basename(plist))));
    const outputs = old.sprites.map(sprite => join(dir, `${fileName(frameStem(sprite.name))}.png`));
    if (new Set(outputs.map(nameKey)).size !== outputs.length) throw new Error('图集含有同名子图。');
    await checkDestination(dir, outputs);
    await checkCompanionTexture(plist, old.pngPath);
    const bundle = await bundleDirectory(root, plist);
    const outputBundle = await bundleDirectory(root, outputs[0]);
    if (outputBundle !== bundle) throw new Error(`散图输出目录属于不同的 Asset Bundle：${dir}`);

    return migrateAssets({
        root, bundle, sources: [atlas, png], oldFrames: new Set([...frames.values()].map(frame => frame.uuid)), atlas: uuid,
        title: t('splitConvertTitle'), destination: dir, count: outputs.length, progress,
        async create(stage, written) {
            await checkDestination(dir, outputs);
            progress(t('splitConvertWrite'));
            const images = inCreator ? await runImageJob({ kind: 'restore', sprites: old.sprites }) : old.sprites.map(restoreSprite);
            await mkdir(dir, { recursive: true });
            await checkDestination(dir, outputs);
            const writes = outputs.map((path, index) => ({ path, data: images[index] }));
            await commitFiles(writes, stage);
            for (const file of writes) written.set(file.path, file.data);
            const replacements = new Map<string, string>();
            for (const [index, sprite] of old.sprites.entries()) {
                progress(`${t('splitConvertImport')} ${index + 1}/${outputs.length}`);
                const from = frames.get(frameStem(sprite.name))!;
                replacements.set(from.uuid, await importSprite(outputs[index], sprite, from));
            }
            return replacements;
        },
    });
}
