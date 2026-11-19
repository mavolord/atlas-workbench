import { mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AssetInfo, IAssetMeta } from '@cocos/creator-types/editor/packages/asset-db/@types/public';
import { frameStem } from '../atlas/names';
import type { FrameGeometry } from '../atlas/codec';

export function isImage(asset: AssetInfo): boolean {
    return asset.importer === 'image' && /\.png$/i.test(asset.file ?? '') && !asset.url.includes('.plist/');
}

export function isAtlas(asset: AssetInfo): boolean {
    return asset.importer === 'sprite-atlas' && /\.plist$/i.test(asset.file ?? '');
}

export function owner(uuid: string): string {
    return uuid.split('@', 1)[0];
}

export function isAtlasFrame(asset: AssetInfo): boolean {
    return asset.importer === 'sprite-frame' && asset.url.includes('.plist/') && owner(asset.uuid) !== asset.uuid;
}

export async function query(uuid: string): Promise<AssetInfo> {
    const asset = await Editor.Message.request('asset-db', 'query-asset-info', uuid);
    if (!asset) throw new Error(`资源已不存在：${uuid}`);
    return asset;
}

export async function projectAssetPath(asset: AssetInfo, allowRoot = false): Promise<string> {
    const isRoot = allowRoot && asset.isDirectory && asset.url === 'db://assets';
    if (asset.readonly || (!isRoot && !asset.url.startsWith('db://assets/')) || !isAbsolute(asset.file)) {
        throw new Error(`资源不可写：${asset.url}`);
    }
    const root = await realpath(join(Editor.Project.path, 'assets'));
    const file = await realpath(asset.file);
    const local = relative(root, file);
    if ((!local && !isRoot) || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
        throw new Error(`资源不在项目 assets 目录：${asset.url}`);
    }
    return resolve(file);
}

export async function stagingRoot(): Promise<string> {
    // Keep staging on the project's volume without exposing incomplete files to AssetDB.
    const root = join(Editor.Project.path, 'temp', 'atlas-workbench');
    await mkdir(root, { recursive: true });
    return root;
}

export async function refresh(path: string): Promise<void> {
    await Editor.Message.request('asset-db', 'refresh-asset', path);
}

export async function getMeta(id: string): Promise<IAssetMeta> {
    const meta = await Editor.Message.request('asset-db', 'query-asset-meta', id);
    if (!meta?.uuid) throw new Error(`Creator 没有导入资源：${id}`);
    return meta;
}

export function checkImported(meta: IAssetMeta, sprites: readonly FrameGeometry[], before?: IAssetMeta): void {
    const prev = new Map(Object.values(before?.subMetas ?? {}).map(frame => [frame.name, frame]));
    const imported = new Map(Object.values(meta.subMetas ?? {})
        .filter(frame => frame.importer === 'sprite-frame').map(frame => [frame.name, frame]));
    if ((before && meta.uuid !== before.uuid) || imported.size !== sprites.length) {
        throw new Error('Creator 导入后的图集 UUID 或子图数量不符。');
    }
    for (const sprite of sprites) {
        const name = frameStem(sprite.name);
        const frame = imported.get(name);
        const old = prev.get(name);
        if (!frame || (old && frame.uuid !== old.uuid)) throw new Error(`Creator 导入后的子图标识不符：${name}`);
        const users = frame.userData;
        const { sourceWidth, sourceHeight, left, top, pixels } = sprite;
        if (users.rawWidth !== sourceWidth || users.rawHeight !== sourceHeight
            || users.width !== pixels.width || users.height !== pixels.height
            || users.offsetX !== left - (sourceWidth - pixels.width) / 2
            || users.offsetY !== (sourceHeight - pixels.height) / 2 - top) {
            throw new Error(`Creator 导入后的子图尺寸或裁切偏移不符：${name}`);
        }
        for (const key of ['borderLeft', 'borderRight', 'borderTop', 'borderBottom', 'pivotX', 'pivotY', 'pixelsToUnit']) {
            if (old?.userData[key] !== undefined && frame.userData[key] !== old.userData[key]) {
                throw new Error(`Creator 导入后子图的 ${key} 发生变化：${name}`);
            }
        }
    }
}
