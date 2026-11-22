import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { IAssetMeta } from '@cocos/creator-types/editor/packages/asset-db/@types/public';
import { readDescription } from '../atlas/codec';
import type { FrameGeometry, Sprite } from '../atlas/codec';
import { commitAtlas, exportImages, exportSprites, loadPngInputs, mergeSprites, packPngFiles, pngInputNames, prepareAddition, readAtlas, readOptional, replacementNames, splitAtlasImages, writeAtlas } from '../atlas/files';
import type { AtlasOnDisk, AtlasSnapshot } from '../atlas/files';
import { fileName, frameStem, nameKey } from '../atlas/names';
import { checkImported, getMeta, isAtlas, isAtlasFrame, isImage, owner, projectAssetPath, query, refresh, stagingRoot } from './assets';
import { requireExportDirectory } from './drag-settings';
import { t } from './messages';

export async function confirm(title: string, detail: string): Promise<boolean> {
    const result = await Editor.Dialog.warn(title, { detail, buttons: [t('cancel'), t('confirm')], default: 0, cancel: 0 });
    return result.response === 1;
}

export async function target(uuid: string): Promise<string> {
    const asset = await query(uuid);
    if (!isAtlas(asset)) throw new Error('请选择一个 plist 图集。');
    return projectAssetPath(asset);
}

async function save(plistPath: string, sprites: Sprite[], old?: AtlasOnDisk, progress?: (status: string) => void): Promise<void> {
    await saveWithImport(plistPath, sprites, (stage, verify) => writeAtlas(plistPath, sprites, stage, old, verify), old, progress);
}

async function saveWithImport(
    plistPath: string, sprites: readonly FrameGeometry[],
    write: (stage: string, verify: (pngPath: string) => Promise<void>) => Promise<void>,
    old?: AtlasSnapshot, progress?: (status: string) => void, timing?: { importMs?: number },
): Promise<void> {
    const previous = old && await getMeta(plistPath);
    const previousTexture = old && await getMeta(old.pngPath);
    // The editing workflow owns a plist/PNG pair. An externally named companion may
    // be shared by several atlases and is safe to read but not to overwrite here.
    if (old && basename(old.pngPath) !== `${frameStem(basename(plistPath))}.png`) {
        throw new Error('编辑已有图集时要求 plist 与 PNG 同名；仍可拆分这个图集。');
    }
    let importAttempted = false;
    try {
        progress?.(t('createPack'));
        await write(await stagingRoot(), async pngPath => {
            importAttempted = true;
            progress?.(t('createImport'));
            const importStarted = performance.now();
            await refresh(pngPath);
            await refresh(plistPath);
            const texture = await getMeta(pngPath);
            if (previousTexture && texture.uuid !== previousTexture.uuid) throw new Error('Creator 导入后的贴图 UUID 发生变化。');
            checkImported(await getMeta(plistPath), sprites, previous);
            if (timing) timing.importMs = Math.round(performance.now() - importStarted);
        });
    } catch (error) {
        if (importAttempted) {
            try {
                await refresh(dirname(plistPath));
                if (previous && old && (await readOptional(plistPath))?.equals(old.plist)) {
                    if (previousTexture) await restoreEditorSettings(old.pngPath, previousTexture);
                    await restoreEditorSettings(plistPath, previous);
                }
            } catch (recoveryError) {
                throw new Error(`${error}\nCreator 资源恢复检查失败：${recoveryError}`);
            }
        }
        throw error;
    }
}

async function restoreEditorSettings(path: string, previous: IAssetMeta): Promise<void> {
    const now = await getMeta(path);
    if (JSON.stringify(now) === JSON.stringify(previous)) return;
    if (!await Editor.Message.request('asset-db', 'save-asset-meta', now.uuid, JSON.stringify(previous))) {
        throw new Error(`无法恢复资源导入设置：${path}`);
    }
}

async function confirmReplacements(old: AtlasOnDisk, incoming: readonly Sprite[]): Promise<boolean> {
    const matching = replacementNames(old.sprites.map(sprite => sprite.name), incoming.map(sprite => sprite.name));
    return !matching.size || confirm(t('replaceTitle'), [...matching].join('\n'));
}

function creationSelection(clicked: string, selection: string[]): string[] {
    return selection.includes(clicked) ? [...new Set(selection)] : [clicked];
}

export async function defaultAtlasName(clicked: string, selection: string[], convert: boolean): Promise<string> {
    const ordered = convert ? [clicked] : creationSelection(clicked, selection).reverse();
    for (const id of ordered) {
        const asset = await query(id);
        if (isImage(asset)) return basename(dirname(asset.file));
    }
    throw new Error('请在资源管理器选择 PNG 散图。');
}

export async function create(name: string, clicked: string, selection: string[], progress?: (status: string) => void): Promise<boolean> {
    name = fileName(name.trim());
    if (/\.(plist|png)$/i.test(name)) throw new Error('请输入图集名称，不带 .plist 或 .png。');
    progress?.(t('createResolve'));
    const images = (await Promise.all(creationSelection(clicked, selection).map(query))).filter(isImage);
    if (!images.length) throw new Error('请在资源管理器选择 PNG 散图。');
    const paths = await Promise.all(images.map(asset => projectAssetPath(asset)));
    const plistPath = join(dirname(paths[paths.length - 1]), `${name}.plist`);
    const pngPath = join(dirname(plistPath), `${name}.png`);
    if (paths.some(path => nameKey(path) === nameKey(pngPath))) throw new Error('图集名称会覆盖选中的源图片，请换一个名称。');
    const hasAtlas = !!await readOptional(plistPath);
    if (!hasAtlas && await readOptional(pngPath)) throw new Error(`输出位置已有同名 PNG：${pngPath}`);
    if (hasAtlas) {
        progress?.(t('createWaitMerge'));
        if (!await confirm(t('mergeTitle'), plistPath)) return false;
    }
    progress?.(t('convertReadImages'));
    if (!hasAtlas) {
        const started = performance.now();
        progress?.(t('createPack'));
        const { frames, packed } = await packPngFiles(paths, basename(pngPath));
        const ready = performance.now();
        const timing: { importMs?: number } = {};
        await saveWithImport(plistPath, frames, (stage, verify) => commitAtlas(plistPath, pngPath, packed, stage, undefined, verify),
            undefined, progress, timing);
        console.info('[atlas-workbench] 新建合图耗时', { frames: frames.length, packMs: Math.round(ready - started),
            writeMs: Math.round(performance.now() - ready) - (timing.importMs ?? 0), importMs: timing.importMs });
        return true;
    }
    const old = await readAtlas(plistPath);
    const incoming = await loadPngInputs(paths);
    progress?.(t('createWaitReplace'));
    if (!await confirmReplacements(old, incoming)) return false;
    await save(plistPath, mergeSprites(old.sprites, incoming), old, progress);
    return true;
}

export async function add(uuid: string): Promise<boolean> {
    const path = await target(uuid);
    const result = await Editor.Dialog.select({ type: 'file', path: dirname(path), multi: true,
        filters: [{ name: 'PNG', extensions: ['png'] }] });
    const files: string[] = result.filePaths;
    if (result.canceled || !files.length) return false;
    return addFiles(path, files);
}

async function addFiles(path: string, files: string[], dropped = false, started = performance.now()): Promise<boolean> {
    const [plist, resolved] = await Promise.all([readOptional(path), Promise.all(files.map(file => realpath(file)))]);
    if (!plist) throw new Error(`找不到图集：${path}`);
    const description = await readDescription(plist);
    const pngPath = join(dirname(path), description.textureName);
    if (resolved.some(file => nameKey(file) === nameKey(pngPath))) throw new Error('请选择散图，不能将合图贴图加入自身。');
    if (description.textureName !== `${frameStem(basename(path))}.png`) {
        throw new Error('编辑已有图集时要求 plist 与 PNG 同名；仍可拆分这个图集。');
    }
    const incoming = pngInputNames(files);
    const matching = replacementNames(description.atlas.frames.map(frame => frame.name), incoming);
    const previewMs = Math.round(performance.now() - started);
    if (dropped) {
        const changes = incoming.map(name => `${t(matching.has(name) ? 'dropReplace' : 'dropAdd')} ${name}`);
        if (!await confirm(t('dropConfirm'), `${path}\n\n${changes.join('\n')}`)) return false;
    } else if (matching.size && !await confirm(t('replaceTitle'), [...matching].join('\n'))) return false;
    const packingStarted = performance.now();
    const { old, frames, packed } = await prepareAddition(path, plist, files);
    const packMs = Math.round(performance.now() - packingStarted);
    const timing: { importMs?: number } = {};
    const writeStarted = performance.now();
    await saveWithImport(path, frames, (stage, verify) => commitAtlas(path, old.pngPath, packed, stage, old, verify), old, undefined, timing);
    const writeAndImportMs = Math.round(performance.now() - writeStarted);
    console.info(`[atlas-workbench] 添加散图耗时 ${basename(path)} (${files.length} PNG)`,
        { previewMs, packMs, writeMs: Math.max(0, writeAndImportMs - (timing.importMs ?? 0)), importMs: timing.importMs });
    return true;
}

export async function addDropped(uuid: string, entries: string[]): Promise<boolean> {
    const started = performance.now();
    const path = await target(uuid);
    const files = new Set<string>();
    for (const entry of entries) {
        if (!isAbsolute(entry)) throw new Error('拖入的文件必须有有效的磁盘路径。');
        const item = await lstat(entry);
        if (item.isDirectory()) {
            const children = await readdir(entry, { withFileTypes: true });
            for (const child of children) {
                if (child.isFile() && /\.png$/i.test(child.name)) files.add(join(entry, child.name));
            }
        } else if (item.isFile() && /\.png$/i.test(entry)) {
            files.add(entry);
        }
    }
    if (!files.size) throw new Error('请拖入 PNG 文件，或包含 PNG 的文件夹。');
    return addFiles(path, [...files], true, started);
}

export async function remove(clicked: string, selection: string[]): Promise<boolean> {
    const atlasId = owner(clicked);
    const path = await target(atlasId);
    const old = await readAtlas(path);
    const selected = selection.includes(clicked) ? selection : [clicked];
    const assets = await Promise.all([...new Set(selected)].map(query));
    if (assets.some(asset => !isAtlasFrame(asset) || owner(asset.uuid) !== atlasId)) {
        throw new Error('请只选择同一张图集内的子图。');
    }
    const meta = await getMeta(atlasId);
    const names = new Map(Object.values(meta.subMetas).map(frame => [frame.uuid, frame.name]));
    const deleting = new Set(assets.map(asset => names.get(asset.uuid)));
    const removed = old.sprites.filter(s => deleting.has(frameStem(s.name)));
    if (removed.length !== deleting.size || !removed.length) throw new Error('选区与 plist 子图不一致，请刷新图集后重试。');
    const remaining = old.sprites.filter(s => !deleting.has(frameStem(s.name)));
    if (!remaining.length) throw new Error('图集至少要保留一张子图。');
    if (!await confirm(t('deleteTitle'), `${basename(path)}\n${removed.map(s => s.name).join('\n')}`)) return false;
    await save(path, remaining, old);
    return true;
}

export async function split(uuid: string): Promise<boolean> {
    const path = await target(uuid);
    const started = performance.now();
    const images = await splitAtlasImages(path);
    const ready = performance.now();
    const output = join(dirname(path), fileName(frameStem(basename(path))));
    let promptMs = 0;
    const wrote = await exportImages(images, output, await stagingRoot(), async names => {
        const prompt = performance.now();
        const answer = await confirm(t('overwriteExportsTitle'), names.join('\n'));
        promptMs += performance.now() - prompt;
        return answer;
    });
    if (!wrote) return false;
    const written = performance.now();
    await refresh(output);
    console.info('[atlas-workbench] 拆分合图耗时', { frames: images.length, splitMs: Math.round(ready - started),
        writeMs: Math.round(written - ready - promptMs), importMs: Math.round(performance.now() - written) });
    return true;
}

export async function readSpriteFrames(input: string | string[]) {
    const ids = [...new Set(typeof input === 'string' ? [input] : input)];
    if (!ids.length) throw new Error(t('dropOneFrame'));
    const groups = new Map<string, string[]>();
    for (const id of ids) {
        if (!isAtlasFrame(await query(id))) throw new Error(t('dropOneFrame'));
        const atlas = owner(id);
        if (!groups.has(atlas)) groups.set(atlas, []);
        groups.get(atlas)!.push(id);
    }
    const result = new Map<string, { path: string; pngPath: string; sprite: Sprite }>();
    const outputNames = new Set<string>();
    for (const [atlas, selected] of groups) {
        const path = await target(atlas);
        const meta = await getMeta(atlas);
        const byId = new Map(Object.values(meta.subMetas).map(frame => [frame.uuid, frame.name]));
        const names = selected.map(id => {
            const name = byId.get(id);
            if (!name) throw new Error('子图已不存在，请刷新图集后重试。');
            const key = nameKey(name);
            if (outputNames.has(key)) throw new Error(`选中的子图有同名输出：${name}.png`);
            outputNames.add(key);
            return name;
        });
        const old = await readAtlas(path, names);
        const sprites = new Map(old.sprites.map(sprite => [frameStem(sprite.name), sprite]));
        selected.forEach((id, index) => {
            const sprite = sprites.get(names[index]);
            if (!sprite) throw new Error('子图与 plist 不一致，请刷新图集后重试。');
            result.set(id, { path, pngPath: old.pngPath, sprite });
        });
    }
    return ids.map(id => result.get(id)!);
}

export async function splitFrame(input: string | string[], folderUuid?: string): Promise<boolean> {
    let directory = '';
    if (folderUuid) {
        const folder = await query(folderUuid);
        if (!folder.isDirectory) throw new Error('请把子图拖到项目文件夹。');
        directory = await projectAssetPath(folder, true);
    }
    return exportSelected(input, directory, !!folderUuid);
}

export async function exportPanelFrame(input: string | string[], directory: string): Promise<boolean> {
    return exportSelected(input, directory && await requireExportDirectory(directory), false);
}

async function exportSelected(input: string | string[], directory: string, notify: boolean): Promise<boolean> {
    const frames = await readSpriteFrames(input);
    const first = frames[0];
    if (!directory && frames.some(frame => frame.path !== first.path)) {
        throw new Error(t('dropChooseBatchDirectory'));
    }
    const output = directory || join(dirname(first.path), fileName(frameStem(basename(first.path))));
    const textures = new Set(await Promise.all([...new Set(frames.map(frame => frame.pngPath))].map(async path => nameKey(await realpath(path)))));
    const destinations = frames.map(({ sprite }) => join(output, `${fileName(frameStem(sprite.name))}.png`));
    if (destinations.some(path => textures.has(nameKey(path)))) throw new Error(t('dropAtlasTextureConflict'));
    const local = relative(await realpath(join(Editor.Project.path, 'assets')), output);
    const inProject = local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
    if (!await exportSprites(frames.map(frame => frame.sprite), output, inProject ? await stagingRoot() : output,
        names => confirm(t('overwriteExportsTitle'), names.join('\n')))) return false;
    if (inProject) await refresh(output);
    if (notify) {
        Editor.Task.addNotice({ title: t('frameExportReady'),
            message: destinations.map(path => relative(Editor.Project.path, path)).join('\n'), type: 'success', timeout: 3500 });
    }
    return true;
}
