import { realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setImmediate as yieldToEditor, setTimeout as delay } from 'node:timers/promises';
import type { IAssetMeta } from '@cocos/creator-types/editor/packages/asset-db/@types/public';
import { assertUnique, prepareSprite } from '../atlas/codec';
import type { Sprite } from '../atlas/codec';
import { readOptional, writeAtlas } from '../atlas/files';
import { fileName, frameStem } from '../atlas/names';
import { inCreator, runImageJob } from '../atlas/packing';
import { checkImported, getMeta, isImage, owner, projectAssetPath, query, refresh } from './assets';
import { t } from './messages';
import { bundleDirectory, migrateAssets, spriteSettings } from './asset-conversion';

type SourceOnDisk = { path: string; metaPath: string; png: Buffer; metaBytes: Buffer; meta: IAssetMeta; frame: IAssetMeta };
type Source = SourceOnDisk & { sprite: Sprite };

async function readSource(uuid: string): Promise<SourceOnDisk> {
    const asset = await query(uuid);
    if (!isImage(asset)) throw new Error(`请只选择 PNG 散图：${asset.url}`);
    const path = await projectAssetPath(asset);
    const metaPath = `${path}.meta`;
    const [png, metaBytes] = await Promise.all([readOptional(path), readOptional(metaPath)]);
    if (!png || !metaBytes) throw new Error(`找不到源图或 meta：${path}`);
    const meta = JSON.parse(metaBytes.toString('utf8')) as IAssetMeta;
    const frames = Object.values(meta.subMetas ?? {}).filter(item => item.importer === 'sprite-frame');
    if (meta.uuid !== uuid || frames.length !== 1 || !frames[0].uuid) {
        throw new Error(`源图必须已导入为单个 SpriteFrame：${path}`);
    }
    return { path, metaPath, png, metaBytes, meta, frame: frames[0] };
}

function checkSourceGeometry(source: SourceOnDisk, sprite: Sprite): Source {
    const settings = source.frame.userData;
    const geometry = {
        rawWidth: sprite.sourceWidth, rawHeight: sprite.sourceHeight, width: sprite.pixels.width, height: sprite.pixels.height,
        offsetX: sprite.left - (sprite.sourceWidth - sprite.pixels.width) / 2,
        offsetY: (sprite.sourceHeight - sprite.pixels.height) / 2 - sprite.top,
    };
    if ((settings.meshType ?? 0) !== 0 || Object.entries(geometry).some(([key, value]) =>
        settings[key] !== undefined && settings[key] !== value)) {
        throw new Error(`无法原样保留源图的裁切或网格设置：${source.path}`);
    }
    return { ...source, sprite };
}

/** Creator may publish subMetas before the new atlas is visible in AssetDB.
 * Read one parent snapshot per attempt. Its subAssets keys are not full UUIDs. */
async function verifyAtlasFrames(plist: string, atlasId: string, expected: Map<string, string>): Promise<void> {
    const deadline = performance.now() + 2000;
    let missing = [...expected];
    const timeout = () => new Error(`等待 Creator 登记图集子图超时：${basename(plist)}（${atlasId}）\n缺失或类型不符：\n` +
        missing.map(([id, name]) => `${name}（${id}）`).join('\n'));
    while (true) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw timeout();
        // Bound a slow IPC request too. Real AssetDB errors must propagate to rollback.
        let timer: NodeJS.Timeout | undefined;
        try {
            const atlas = await Promise.race([
                Editor.Message.request('asset-db', 'query-asset-info', atlasId),
                new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeout()), remaining); }),
            ]);
            const registered = new Set(Object.values(atlas?.uuid === atlasId ? atlas.subAssets ?? {} : {})
                .filter(frame => frame.importer === 'sprite-frame').map(frame => frame.uuid));
            missing = [...expected].filter(([id]) => !registered.has(id));
            if (!missing.length) return;
        } finally {
            clearTimeout(timer);
        }
        await delay(Math.min(200, deadline - performance.now()));
    }
}

async function importFrames(plist: string, png: string, sources: Source[]): Promise<Map<string, string>> {
    await refresh(png);
    await refresh(plist);
    const meta = await getMeta(plist);
    const sprites = sources.map(source => source.sprite);
    checkImported(meta, sprites);
    const frames = new Map(Object.values(meta.subMetas).filter(frame => frame.importer === 'sprite-frame').map(frame => [frame.name, frame]));
    const replacements = new Map<string, string>();
    let settingsChanged = false;
    for (const source of sources) {
        const frame = frames.get(frameStem(source.sprite.name))!;
        replacements.set(source.frame.uuid, frame.uuid);
        for (const key of spriteSettings) {
            const value = source.frame.userData[key];
            if (value === undefined || frame.userData[key] === value) continue;
            frame.userData[key] = value;
            settingsChanged = true;
        }
    }
    if (new Set(replacements.values()).size !== sources.length) throw new Error('新图集的子图 UUID 重复。');
    if (settingsChanged && !await Editor.Message.request('asset-db', 'save-asset-meta', meta.uuid, JSON.stringify(meta))) {
        throw new Error('无法保存新图集的九宫格或子图设置。');
    }
    const saved = await getMeta(plist);
    checkImported(saved, sprites, meta);
    const savedFrames = new Map(Object.values(saved.subMetas).map(frame => [frame.uuid, frame]));
    for (const source of sources) {
        const imported = savedFrames.get(replacements.get(source.frame.uuid)!);
        if (spriteSettings.some(key => source.frame.userData[key] !== undefined && imported?.userData[key] !== source.frame.userData[key])) {
            throw new Error(`Creator 未保留源图的子图设置：${source.path}`);
        }
    }
    const expected = new Map<string, string>();
    for (const frameId of replacements.values()) {
        const frame = savedFrames.get(frameId);
        if (!frame || owner(frameId) !== saved.uuid) throw new Error(`新图集子图归属不符：${basename(plist)}（${frameId}）`);
        expected.set(frameId, frame.name);
    }
    await verifyAtlasFrames(plist, saved.uuid, expected);
    return replacements;
}

export async function convertAtlas(name: string, clicked: string, selection: string[], progress: (status: string) => void = () => {}): Promise<boolean> {
    name = fileName(name.trim());
    if (/\.(plist|png)$/i.test(name)) throw new Error('请输入图集名称，不带 .plist 或 .png。');
    const selected = [...new Set(selection)];
    if (!selected.includes(clicked) || selected.length < 2) throw new Error('请选中至少两张 PNG 散图。');
    const root = await realpath(join(Editor.Project.path, 'assets'));
    const onDisk: SourceOnDisk[] = [];
    progress(t('convertReadImages'));
    for (const id of selected) {
        onDisk.push(await readSource(id));
        progress(`${t('convertReadImages')} ${onDisk.length}/${selected.length}`);
        await yieldToEditor();
    }
    const inputs = onDisk.map(source => [basename(source.path), source.png, source.frame.userData.trimType !== 'none'] as Parameters<typeof prepareSprite>);
    const sprites = inCreator ? await runImageJob({ kind: 'prepare', inputs }) : inputs.map(args => prepareSprite(...args));
    const sources = onDisk.map((source, index) => checkSourceGeometry(source, sprites[index]));
    assertUnique(sprites);
    const output = dirname(sources[selected.indexOf(clicked)].path);
    const plist = join(output, `${name}.plist`);
    const png = join(output, `${name}.png`);
    for (const path of [plist, png, `${plist}.meta`, `${png}.meta`]) {
        if (await readOptional(path)) throw new Error(`输出已存在，请更换图集名称：${path}`);
    }
    const bundles = await Promise.all(sources.map(source => bundleDirectory(root, source.path)));
    if (new Set(bundles).size !== 1) throw new Error('请选择同一个 Asset Bundle 内的散图。');
    return migrateAssets({
        root, bundle: bundles[0], sources: sources.map(source => ({ ...source, data: source.png })),
        oldFrames: new Set(sources.map(source => source.frame.uuid)),
        title: t('convertTitle'), destination: plist, count: sources.length, progress,
        async create(stage, written) {
            progress(t('convertBuildAtlas'));
            await writeAtlas(plist, sprites, stage, undefined, async () => {
                for (const path of [plist, png]) {
                    const data = await readOptional(path);
                    if (!data) throw new Error('Creator 没有生成图集文件：' + path);
                    written.set(path, data);
                }
            });
            return importFrames(plist, png, sources);
        },
    });
}
