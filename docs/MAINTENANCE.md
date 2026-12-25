# 图集工作台维护指南

本指南依据当前 `source/`、扩展清单和现有测试整理。维护时优先核对实际安装的 Creator 版本及其消息接口。历史实测耗时仅用于定位问题，不能作为每台机器的性能承诺。

## 目录与职责

| 文件 | 职责 |
| --- | --- |
| `package.json` | 扩展 ID、面板入口、菜单、消息路由、配置默认值和依赖版本 |
| `source/main.ts` | 消息入口、写操作互斥、错误弹窗、创建选区状态、扩展加载与卸载 |
| `source/assets-menu.ts` | 资源右键菜单和显示条件 |
| `source/editor/messages.ts` | 消息类型、面板 ID、广播名称和翻译入口 |
| `source/editor/operations.ts` | 新建、添加、删除、拆分、单帧导出和导入校验的编排 |
| `source/editor/assets.ts` | AssetDB 查询、项目路径校验、meta 读取、导入结果核对 |
| `source/editor/convert-atlas.ts` | 散图转图集、输入几何检查、复制子图设置、构造 UUID 映射 |
| `source/editor/convert-sprites.ts` | 图集转散图、共享贴图检查、恢复画布、配置独立 SpriteFrame |
| `source/editor/asset-conversion.ts` | 两种转换共用的引用迁移、删除前校验和失败回退 |
| `source/editor/reference-migration.ts` | 扫描、压缩 UUID 别名、定点替换和引用数量校验 |
| `source/editor/reference-scan-worker.ts` | 引用扫描的 Worker 入口 |
| `source/editor/native-drop.ts` | Creator 3.8.7 / 3.8.8 资源树拖放、拖出图标、窗口事件和清理 |
| `source/editor/drag-file.ts` | 为 Explorer / Finder 准备原名临时 PNG |
| `source/editor/drag-settings.ts` | 最近目标图集、导出目录、选择事件串行化和设置恢复 |
| `source/panel/create.ts` | 创建 / 转换输入面板、主动读取选区、显示进度 |
| `source/panel/drag.ts` | 备用拖放面板、选择目标、目录拖入、关闭清理 |
| `source/editor/rename-frame.ts`、`source/panel/rename.ts` | 单张子图重命名、名称校验、UUID 与设置核对、失败恢复 |
| `source/editor/frame-references.ts` | 查询 Creator 的单个子图使用者、定向读取与迁移、依赖校验，保留 Sprite 的图集指针 |
| `source/atlas/codec.ts` | plist 格式、PNG 像素、裁切 / 旋转 / 原始画布、生成 plist |
| `source/atlas/compose-atlas.ts` | MaxRects 排布、RGBA 行拷贝、边缘扩边和最终 PNG 压缩 |
| `source/atlas/files.ts` | 合并帧、文件快照、确认前文件名检查、暂存提交和回退 |
| `source/atlas/packing.ts` | 图像任务子进程、IPC 类型、超时和错误回传 |
| `source/atlas/names.ts` | 跨平台文件名校验、去扩展名和名称匹配 |
| `i18n/zh.js`、`i18n/en.js` | 用户可见文案 |
| `test/atlas.test.cjs` | 自动生成图像样本的像素回归、编辑器接口模拟、面板和原生拖放模拟 |
| `dist/` | Creator 实际加载的编译产物，随源码一同提交 |
| `scripts/package.cjs` | 为目标平台安装运行依赖、检查 sharp 原生文件，并用 yazl 流式生成发布 ZIP |

图像算法和文件提交保持在 `atlas/`，Creator 的资源、meta 和窗口交互放在 `editor/`。面板通过消息调用主进程。现有 `atlas/` 会用 `process.type` 判断是否需要转发子进程，新增算法应尽量保持可在普通 Node 中调用。

## 运行链路

### 添加和替换散图

1. 右键选择文件或拖放入口调用 `add-images` / `add-dropped`。文件夹只取当前层 PNG。
2. `addFiles` 读取 plist 描述和输入文件名，核对合图贴图、自身覆盖及同名规则。
3. 拖入时弹出新增 / 替换清单。取消时无需解码输入 PNG。
4. `prepareAddition` 在 Creator 中发起一个 `add` 子进程任务。读取旧图集、解码新图、合并、重新排布和压缩在同一进程内完成。
5. IPC 返回压缩后的 plist / PNG、旧文件快照和 `FrameGeometry`。完整的子图 RGBA 缓冲区留在子进程。
6. `commitAtlas` 暂存输出，核对旧文件是否变化，写回原路径。
7. `saveWithImport` 定向刷新 PNG 和 plist，再核对纹理 UUID、图集 UUID、保留帧 UUID、尺寸和偏移等设置。
8. 导入检查失败时触发文件回退，并尝试刷新和恢复已有 meta 设置。

保留现有帧键是替换的关键。plist 的帧名可能省略 `.png`，例如 `img_topbottom`。同名匹配使用 `nameKey(frameStem(name))`，实际替换还要求主文件名大小写一致。新像素沿用旧帧键和附加属性。一次输入多个同名 PNG 会被拒绝，以免覆盖顺序决定结果。

### 新建和创建面板

`main.openCreate` 保存带 `revision` 的 `CreateRequest`，先打开面板，再广播选区。面板 `ready` 主动请求 `get-create-request`，这样即使打开广播早于面板就绪，也能恢复选区。相同 revision 的广播不会覆盖用户输入的名称。

曾经只依靠面板 `update` 接收 `Panel.open` 参数，实际 3.8.7 面板没有拿到选区，点击确认直接返回。扩展这段流程时要验证真实面板打开和点击确认的入口。

普通新建的输出位置是最后一张有效选中散图的目录，默认名取该目录名。转换为图集的输出位置取右键点击图片的目录。多目录选区时，两个入口的位置规则存在差异。

### 子图重命名

`open-rename` 保存当前子图 UUID 和名称，面板主动读取 `get-rename-request`，确认后调用 `rename-frame`。确认时重新读取子图并核对旧名，避免覆盖面板打开期间发生的改名。操作参与主进程的写操作互斥。

Creator 3.8.7 按帧名生成子图 UUID：只修改 submeta 名称或移动名称索引，都不能保留旧 UUID。使用官方 `Editor.Utils.UUID.nameToSubId` 将原设置移到新名称对应的 submeta 索引，写入新 plist 帧键后导入，读取实际新 UUID；不重新打包 PNG。检查其他子图 UUID、子图数量和所有 userData，确保九宫格等设置保持。名称匹配忽略大小写和 Unicode 表示差异，拒绝冲突。

`frame-references.ts` 直接调用 `asset-db.query-asset-users(uuid, 'all')`，只读取返回的直接使用者，不遍历项目目录。复用 UUID 写法处理、编辑场景检查和 AssetDB 使用者检查。迁移 `.prefab` / `.scene` 的 SpriteFrame UUID，保留 `_atlas`；写引用前重新查询，阻止漏掉导入期间新出现的使用者，写入后刷新并核对依赖，再查询旧 UUID 的使用者确保清除。Creator 报告不支持的使用者类型、索引与文件内容不一致或资源不可写时中止。迁移校验失败时，嵌套字节事务回退引用和 plist，随后恢复 meta 并重新刷新引用。如果引用回退本身失败，保留新图集和原图备份，明确报告恢复路径。

重命名的检查范围与 Creator 使用者索引一致，不再额外全文搜索脚本 / JSON 中未被登记为依赖的普通 UUID 字符串。这些内容以及按名称加载的代码或外部配置需手动维护。控制台输出「查找子图引用耗时」，分别记录使用者数量、查询耗时和定向读取耗时。双向转换仍采用原来的后台全文扫描流程。

Creator 3.8.7 独立项目实测，2 个使用者的查询约 2 ms、定向读取约 5–7 ms，整次重命名约 2.4 秒；查询之外仍需等待图集和受影响资源导入。该数据仅作为小样本验证，排查实际项目时应分别观察查询、读取和 AssetDB 导入等待，不能把总耗时都归为查找依赖。

Creator 会在导入时改写 meta，因此 meta 恢复不能直接依赖 plist 的字节事务：失败后先恢复 plist，再确认 meta 没有被其他操作改动，然后恢复原 meta 并刷新、核对原名与 UUID。Editor 返回值可能来自其他 JS 上下文，深比较前先做 JSON 归一化。

引用迁移不会自动修正 `getSpriteFrame('旧名')` 等按名称查询的代码或外部配置；面板提示用户同步更新。该入口只处理右键点击的一张子图。

已在 Creator 3.8.7 独立项目中，用 55 帧图集从真实菜单打开面板并触发确认，核对 Prefab 和 Scene 文件及 AssetDB 依赖均切换至新 UUID、`_atlas` 不变、PNG 字节不变、导入设置（含自定义九宫格）保持，并验证改回原名。设置保存后需等待导入完成再记录基线，不能将导入器尚未接受的临时值当作原设置。

### 双向转换

`convert-atlas.ts` 和 `convert-sprites.ts` 负责准备输入和导入输出，`migrateAssets` 负责共有流程。

1. 读取源 PNG / plist 和 meta 快照，列出全部源资源 UUID 与可迁移的 SpriteFrame UUID。
2. 后台扫描项目引用，查询受影响资源及 AssetDB 的使用者。
3. 检查场景状态，显示输出位置、输入数量和受影响文件清单，默认允许用户取消。
4. 创建并导入目标资源，复制九宫格、轴心、pixelsToUnit、packable 等当前支持的设置，核对实际导入结果。
5. 建立旧 SpriteFrame UUID 到新 SpriteFrame UUID 的一一映射。
6. 改写受影响 Prefab / Scene 中的引用，刷新这些文件，查询 AssetDB 依赖确认新 UUID 已生效。
7. 再扫描新增 / 变动文件并查询旧资源使用者，确认没有待迁移引用。
8. 备份源文件和 meta，调用 AssetDB `delete-asset` 删除源资源，核对磁盘和数据库结果。
9. 失败时尝试恢复源文件和引用；恢复不完整时保留备份，并保留可能仍被引用的新资源。

转换为图集时，`convert-atlas.ts` 的 `importFrames` 保存九宫格等设置并重新核对 meta 后，通过父图集 UUID 查询 `query-asset-info`。Creator 3.8.7 可能已生成子图 meta，但单独查询子图仍返回空。校验时在同一次父图集查询的 `subAssets` 值中匹配每个完整 UUID，并要求类型为 `sprite-frame`。不能只看 meta、子图数量或短 ID。

父图集或子图尚未登记完整时约每 200 ms 重查一次，查询总预算 2 秒。等待期间不重复保存设置或刷新资源。超时会列出图集、缺失或类型不符的帧名和 UUID，查询本身抛错则立即进入现有回退流程。此时尚未迁移引用或删除原图。此逻辑仅用于新建图集的转换流程，不改变通用资源查询。

在 Windows 的 Creator 3.8.7 中，已用发布包、两张 PNG 和一个同时引用两张图的 Prefab 验证。正常转换时，一次父图集查询就找到了全部子图。Prefab 文件与 AssetDB 依赖均指向新的 UUID，两帧的九宫格左边距分别保留为 1 和 2，原 PNG 和 meta 在依赖验证通过后才被删除。

回退测试只在隔离项目中模拟父图集持续缺少一帧。实测查询父图集 10 次，保存设置和刷新 plist 各 1 次，没有单独查询子图。超时后新图集及贴图已清理，原 PNG、meta 和 Prefab 文件逐字节不变，AssetDB 仍指向原子图。自动测试还覆盖父图集暂时查不到、子图延迟出现、短 ID 相同但完整 UUID 不同、类型错误和查询抛错。

### 引用迁移边界

- PNG ImageAsset、Texture2D 和 SpriteFrame 是不同资源。合并多张散图会产生新的图集和子图 UUID，通过改写引用维持 Prefab / Scene 的使用关系。
- 当前只改写可验证的 `.prefab` / `.scene` SpriteFrame 引用，支持普通和两种压缩 UUID 写法。
- 反向转换时，`cc.Sprite` 同时保存 `_spriteFrame` 和 `_atlas`。只有绑定到本次迁移子图的对应 `_atlas` 才能置空，独立的图集引用会阻止删除。
- 材质、动画、脚本或其他资源的直接引用无法按当前规则迁移时会停止。脚本只对可识别的完整路径字面量进行检查。
- 运行时拼接路径、服务器配置、项目 assets 以外的使用关系无法由当前扫描完整证明。增加这些能力需要补足对应的数据读取与改写规则。
- 扫描针对指定文本扩展名，跳过隐藏目录、符号链接以及源文件自己的 meta。扩展扫描范围时同步检查性能和误匹配。
- 扫描 Worker 每批最多并行处理 16 个文件，进度约每 350 ms 报告一次。复查通过 inode、文件大小、mtime 和 ctime 判断是否需要重读内容。
- 当前检查全部已打开场景 / Prefab 的 dirty 状态；有未保存内容会停止。已保存但需要迁移的场景 / Prefab 也需要先关闭，避免内存中的旧引用再次写回。

## 图像、身份和文件约束

### 图像约束

`Sprite` 保存直立的裁切像素，以及 `sourceWidth`、`sourceHeight`、`left`、`top`。拆图时用这些字段补回透明画布。旋转帧按 plist 记录的方向解旋转后再处理。

默认只裁掉 alpha 为 0 的边缘。输出单页最大 4096 × 4096，每侧扩边 1 像素并留 2 像素透明边距。读取 PNG 的边长上限是 8192。当前新打包关闭旋转和相同图片去重。

坐标换算需要保持 Cocos 的 Y 轴方向。

```text
offsetX = left - (sourceWidth - trimmedWidth) / 2
offsetY = (sourceHeight - trimmedHeight) / 2 - top
```

修改像素路径后要比较尺寸、Alpha 和可见 RGBA，并检查四边和四角扩边。sharp 当前使用无损 RGBA PNG，未启用 palette 量化，编码参数为 compressionLevel 4 和 adaptiveFiltering。

图集转散图时，独立 PNG 的自动裁切可能比旧图集裁得更紧。代码会改成 custom trim，并同时保存原始尺寸、宽高、trimX / trimY 和 offsetX / offsetY。只保存裁切矩形可能让 Creator 保留错误偏移，这个问题已在 3.8.7 实测中遇到。

多边形、自定义网格、非法矩形、非整数偏移和多页图集超出当前能力。图集中已经丢弃的透明区 RGB 以及源 PNG 的元数据无法从图集恢复。

### UUID 与 meta

- 常规添加 / 删除子图保留原图集和贴图路径，保留帧沿用原键，并在导入后验证身份。
- `checkImported` 核对图集 UUID、子图数量、保留帧 UUID、尺寸、偏移以及已有九宫格、轴心、pixelsToUnit。
- 双向转换会生成新 UUID。不要通过拼接 UUID、手改子图前缀来模拟迁移。
- 常规编辑要求 plist 与 PNG 同名，共享或异名伴随贴图仍可读取和拆分。
- 转换为散图会核对输出重名、所属 Bundle 和共享贴图。发现同目录的其他 plist 使用该贴图时停止。
- 源图的自定义裁切或网格无法按当前转换路径保持一致时，转换为图集会停止。

### 文件事务和恢复

`commitFiles` 在写入前保存新旧字节，每次提交前与旧快照比较。新文件优先通过硬链接发布；文件系统不支持硬链接时尝试排他复制。已有文件通过 rename 替换。后续写入或验证失败时按逆序回退。

暂存目录默认是项目内 `temp/atlas-workbench/`。导出到系统自定义目录时在目标目录暂存，避免跨磁盘 rename 失败。该目录必须允许创建临时文件。普通导出仅在目录属于项目 assets 时请求 AssetDB 刷新。

删除源资源必须通过 AssetDB。曾经直接删磁盘文件并刷新目录，数据库仍返回旧资源，验证失败；现有删除流程会备份源 PNG / plist 和 meta，并用 `delete-asset` 处理。

回退时先恢复 meta，再恢复资产文件，按依赖顺序刷新，并核对恢复 UUID。出现 `FileRollbackError` 时错误信息包含备份目录。保留该目录，结合 `paths.json` 与编号备份逐项核对，确认引用和源资源均恢复后再清理。

事务依赖操作期间的快照检查，仍包含多个独立文件和 AssetDB 请求。进程崩溃或断电不具备完整自动恢复保证，恢复未完成时也可能留下空输出目录及目录 meta。扩展这些流程时不要把回退能力描述成数据库级原子提交。

## 编辑器交互与兼容

### 原生资源树拖放

`native-drop.ts` 通过 Electron 向本地 Creator 窗口注入运行期监听。没有修改编辑器安装目录或引擎源码。已核对 macOS 安装包，3.8.7 和 3.8.8 的资源树模板和行组件相同。主进程仅为这两个版本启用监听，清单中的 `>=3.8.7` 不代表原生拖放在更高版本已适配。

依赖点包括 `div.assets`、`ui-drag-area.tree`、`div.tree-node`、行的 `__vue__.$props.asset` 和拖拽数据。资源树复用行节点，处理事件时重新取行资源，避免导错子图。

图集展开后的子图行要解析到所属 plist。外部图片拖入时，捕获阶段阻止 Creator 默认复制，显示琥珀色提示。新版本适配要一起检查折叠行、展开行、空白区域和原生事件优先级。

Windows 资源管理器 / Finder 拖出使用独立的 ↗ 图标。原生 SpriteFrame 拖动带的是编辑器资源信息，OS 文件拖动需要已存在的磁盘 PNG。资源预览中的缩略图可能叫 `thumbnail-middle.png`，不能拿它当原名导出文件。

临时 PNG 位于 `temp/atlas-workbench/drag-file-*/`，15 分钟后清理，为系统读取文件留出时间。macOS 的 Electron startDrag 需要非空图标，当前生成最大 48 × 48 的预览。Windows 已实测，macOS 已在 Creator 3.8.8 真机验证拖入和拖出，Linux 未接入 OS 文件拖出通道。

注入函数通过 `toString()` 传入窗口，函数体必须自包含。扩展卸载和窗口重载要清理 AbortController、MutationObserver、定时器、IPC 监听和窗口回调。

### 面板与配置

`ui-button` 使用 `confirm` 事件。设置控件值应使用 Creator 控件的 `value`，长路径用 `textContent` 回填，保留换行或 title 以便读到完整路径。

Creator 有时在 drop 执行前清空共享拖拽信息，因此备用面板会在 dragover 保存 UUID。Electron File 路径先尝试 `webUtils.getPathForFile`，再兼容 `File.path`。

导出目录拖入一份文件或目录。目录直接使用，文件取父目录。导出目录只作用于备用面板的导出区；拖到 OS 文件夹或 Creator 项目目录时使用实际落点。

拖放目标保留最近的合法 plist，选中子图或其他资源不会清空。目标 UUID 和导出绝对路径分别存入 `dragTargetUuid`、`dragExportDirectory`，通过 `Editor.Profile.getConfig/setConfig(..., 'local')` 按当前项目本机保存。

面板关闭后异步回调必须检查当前实例是否仍有效。选择目标的写入已串行化，创建面板请求用 revision 丢弃重复广播；新增状态也要明确谁负责保存和重置。

## 性能诊断

先从用户操作的真实入口采样。子进程已预热的纯算法耗时与拖入到完成的耗时可能差很多。

新建合图（新目标）和整图拆分各使用一次图像子进程，合图仅回传压缩文件和几何信息，拆分仅回传生成的 PNG。整图拆分使用 sharp 无损编码，首次覆盖旧版输出时，压缩字节差异可能触发覆盖确认。控制台的 `packMs` / `splitMs` 包含进程启动、图像处理和进程间传输，`writeMs` 为文件操作等耗时，`importMs` 为 Creator 刷新及相关核对时间。拆分写入计时扣除覆盖确认的等待时间。

添加散图成功后控制台会输出 `[atlas-workbench] 添加散图耗时`。

| 字段 | 当前计时范围 |
| --- | --- |
| `previewMs` | 加入确认前的查询、文件名和 plist 检查；直接拖入还包含目标解析和目录枚举 |
| `packMs` | 用户确认后，启动一次后台任务、解码旧图和输入、合并、排布、PNG 编码及 IPC 返回 |
| `writeMs` | 取 meta、暂存、写回等，按保存总时长减去 importMs 计算 |
| `importMs` | PNG / plist 刷新请求、等待 AssetDB、读取 meta 和导入后核对 |

用户确认弹窗等待时间没有计入上述字段。

实际项目曾出现 packMs 为 522 ms、importMs 为 14094 ms。同一时段 AssetDB 日志先报“资源数据库已锁定”，全库刷新结束后才执行定向请求。调整 PNG 算法只能改善打包部分。

插件成功路径调用 `refresh-asset` 定向刷新 PNG 和 plist。错误回退可能刷新所在目录。Creator 在从外部切回时可能自动发起全库扫描，两者共用 AssetDB 队列。当前没有实现跳过全库锁，也没有修改自动刷新偏好。

排查时把控制台耗时和项目的 `temp/asset-db/log/` 同时段日志对照，查找 `refresh-all-database`、数据库锁提示、`start refresh asset` 和目标文件名。项目日志位于 `temp/logs/project.log`。

此前的性能问题及处理方式包括以下几项。

- 逐帧 PNG 编码后再由打包器解码，会重复压缩和解压。主路径已改为 MaxRects 排布、RGBA 行拷贝、sharp 编码一次最终贴图；单页放不下时保留旧打包器的回退策略。
- 旧图读取、输入解码和打包原本分别起子进程并传输大量 RGBA 数据。添加路径合成一个 `add` 任务，IPC 只返回压缩文件和几何信息。
- 引用迁移原本串行读取整个项目两遍。现在使用后台 Worker，复查只读新增和变动文件。
- 添加前原本先解码图片再弹确认。现在先用名称构造清单，取消无需解码。

目前没有 GPU 路径。sharp 使用 CPU 原生图像库。当前没有自定义 CPU 线程池或持久化后台进程池，排布与行拷贝仍在一个图像任务内执行；进一步并行化需要分别量化时间和内存开销。

## 增加功能的接入步骤

1. 确定入口和数据语义。普通编辑复用 `operations.ts`，涉及删除源文件和 UUID 改写的功能复用 `migrateAssets`。
2. 在 `source/editor/messages.ts` 添加参数和返回类型，在 `package.json.contributions.messages` 注册，在 `main.methods` 接入。会写资源的操作通过 `run` 串行执行，相同参数的未完成请求共用结果。添加操作允许排队；其他写操作在已有任务时显示当前任务、阶段和耗时。面板打开通过 `openPanel` 处理，资源锁在任务及其回退完成后释放，错误弹窗的关闭独立等待。卸载扩展时使尚未执行的排队任务失效。
3. 添加菜单时同步检查资源类型、只读、选区和 `db://assets/` 范围。目标文件使用 `projectAssetPath` 做真实路径检查。
4. 面板保留读取初始化状态的入口。广播用于后续更新，需要考虑先后顺序、重复广播、关闭和重开。
5. 用户文案同步加入中英文 i18n。纯文件名、UUID 和路径通过参数传递。
6. 大量图像处理在 `packing.ts` 的 Job / Results / execute 三处同步扩展。只回传可序列化数据，禁止把含函数的 description 或 Editor 对象传给子进程。
7. 新的图像结果走 `commitFiles` / `commitAtlas` 并核对导入。新迁移输出要及时登记到 `written`，让失败清理知道哪些文件属于本次操作。
8. 构建、针对变动验证，再在真实 Creator 中走完整入口。提交源码时同步更新 `dist/`、所需的锁文件和相关文档。

新增依赖时记录用途和运行进程。解析库当前只动态导入纯 ESM 入口，它的 CommonJS 产物与 ESM plist 不兼容。`.npmrc` 的 `legacy-peer-deps=true` 用于处理解析库未使用的可选 sharp 入口依赖约束，升级时要重新确认。

Creator 会干预原生模块加载。图像任务通过当前 Electron 可执行文件、`ELECTRON_RUN_AS_NODE=1`、清空 execArgv 和 advanced IPC 序列化运行。启动子进程需要允许创建进程；EPERM 要核对运行环境权限。图像任务超时为 120 秒，随后终止子进程。

## 测试与手动验证

### 发布包

`npm run package` 先编译，再依次生成 darwin-arm64、darwin-x64 和 win32-x64 的 ZIP。用 `npm run package -- win32-x64` 可以只生成一个目标。命令和安装路径见 README 的“打包分享”。

打包使用开发依赖 yazl，通过 Node.js 流式写 ZIP。开发机先执行 `npm ci` 安装完整依赖。发布包使用 `npm ci --omit=dev --include=optional --ignore-scripts --no-bin-links` 安装运行依赖，因此 yazl 和 TypeScript 不进入发布包。

ZIP 内的顶层目录为 `atlas-workbench/`。脚本按目标平台检查 sharp 的 .node 和 libvips 动态库，压缩完成后才发布正式文件。Windows 的 tar.exe 和其他系统的 zip 命令已由 Node.js 实现替代。

修改打包脚本后，实际生成 ZIP、解压检查目录与目标原生库，并在匹配目标平台的运行时加载 sharp 验证。跨平台生成成功只代表对应文件已打包，接收方 Creator 的实际加载仍需在目标系统验证。

### 自动测试

在插件根目录运行以下命令。

```sh
npm ci
npm run build
npm test
```

仓库跟踪 `dist/`。修改源码后需要构建并重新加载扩展，单独保存 TypeScript 不会改变 Creator 正在运行的 JS。

测试自动生成 53 张包含透明边和半透明像素的散图，并包含全透明输入。格式 2 / 3 的旋转样本由测试独立构造 plist 和旋转像素，覆盖非对称裁切和原始画布还原。全部临时资源写入系统临时目录并注册清理，单独克隆仓库即可运行完整测试。

已有测试覆盖散图打包后的 Alpha / 可见像素，格式 2 / 3 的旋转裁切，扩边与透明间距，写回失败回退，同名无扩展名帧替换，双向引用迁移、取消和校验失败，创建面板主动取选区，以及模拟的资源树拖放。重命名测试核对 Creator 使用者定向读取、无关文件不扫描、UUID 引用迁移、保留 `_atlas`、不支持的使用者拦截、导入期间新增使用者拦截和失败恢复；连续添加测试核对排队及重复请求共用结果。实际项目资源的导入和显示需要额外做 Creator 手动验证。

Windows 下还可用实际 Creator 自带运行时跑同一套测试。安装路径按本机调整。

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
try {
    & '<Creator 安装目录>/CocosCreator.exe' test/atlas.test.cjs
} finally {
    Remove-Item Env:ELECTRON_RUN_AS_NODE
}
```

Creator 真机验证使用独立测试项目，重点检查以下场景。

| 变更范围 | 使用场景 |
| --- | --- |
| 创建面板 | 首次打开、关闭重开、切换选区、默认目录名、修改名称后收到重复广播、点击确认真实提交 |
| 子图重命名 | 右键子图后面板显示原名，确认后核对 Prefab / Scene 的新 UUID 和保留的 `_atlas`；检查 PNG 字节不变、九宫格和轴心保留、同名拦截、改回原名、导入或引用校验失败后恢复 |
| 添加 / 替换 | 新增、完全同名、旧键省略扩展名、大小写冲突、批量重复名、取消后无文件变化 |
| 图像算法 | 大小不一的图、半透明边、全透明图、旋转帧、非对称裁切、原始画布、九宫格 |
| 引用转换 | 同时使用于 Prefab 和 Scene，已有图集附带引用，导入后依赖可解析，删除原资源后重开可显示 |
| 保护与恢复 | 未保存场景、已打开的目标 Prefab、共享贴图、同名输出、直接 Texture 引用、模拟导入失败 |
| Creator 拖放 | plist 折叠 / 展开、拖到子图行、拖到项目文件夹、重复拖入、重载后无重复监听 |
| 系统拖放 | Windows / macOS 原名 PNG、拖出图标、取消拖动、连续导出、长路径和非 ASCII 路径 |
| 性能 | 小图集与大图集、后台任务首次启动、碰到全库扫描时的排队、计时字段含义 |

Windows 和 Creator 3.8.7 下已做过独立项目验证。macOS 真机验证、更高 Creator 版本原生拖放适配、进程崩溃后的自动恢复属于后续工作。
