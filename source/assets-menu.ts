import type { AssetInfo } from '@cocos/creator-types/editor/packages/asset-db/@types/public';
import { isAtlas, isAtlasFrame, isImage } from './editor/assets';
import { EXTENSION, t } from './editor/messages';

export function onAssetMenu(asset: AssetInfo) {
    const label = (key: string) => `【${t('description')}】${t(key)}`;
    const selection = () => Editor.Selection.getSelected('asset');
    const editable = !asset.readonly && asset.url.startsWith('db://assets/');
    const selectedImages = selection();
    return [
        { label: label('create'), enabled: editable && isImage(asset),
            click: () => Editor.Message.request(EXTENSION, 'open-create', asset.uuid, selection()) },
        { label: label('add'), enabled: editable && isAtlas(asset),
            click: () => Editor.Message.request(EXTENSION, 'add-images', asset.uuid) },
        { label: label('remove'), enabled: editable && isAtlasFrame(asset),
            click: () => Editor.Message.request(EXTENSION, 'remove-images', asset.uuid, selection()) },
        { label: label('split'), enabled: editable && isAtlas(asset),
            click: () => Editor.Message.request(EXTENSION, 'split-atlas', asset.uuid) },
        { label: label('dragTitle'), visible: editable && (isAtlas(asset) || isAtlasFrame(asset)),
            click: () => isAtlas(asset)
                ? Editor.Message.request(EXTENSION, 'open-drag', asset.uuid)
                : Editor.Message.request(EXTENSION, 'open-drag') },
        { label: label('convert'), visible: editable && isImage(asset) && selectedImages.length > 1 && selectedImages.includes(asset.uuid),
            click: () => Editor.Message.request(EXTENSION, 'open-create', asset.uuid, selection(), true) },
        { label: label('splitConvert'), visible: editable && isAtlas(asset),
            click: () => Editor.Message.request(EXTENSION, 'convert-to-sprites', asset.uuid) },
        { label: label('rename'), visible: editable && isAtlasFrame(asset),
            click: () => Editor.Message.request(EXTENSION, 'open-rename', asset.uuid) },
    ];
}
