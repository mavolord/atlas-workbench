# 图集工作台 · atlas-workbench

Cocos Creator 图集编辑扩展，使用 TypeScript 开发，当前以 Creator 3.8.7 验证。启用后，在资源管理器右键菜单找「图集工作台」。可以和 atlas-kit 并存。

开发与排查问题请阅读 [维护指南](docs/MAINTENANCE.md)。其中包含模块职责、功能接入步骤、引用迁移流程、已知问题和验证场景。

| 操作 | 入口与行为 |
| --- | --- |
| 新建合图 | 选中 PNG 散图，默认使用输出文件夹名作为图集名，可手动修改。输出到最后一张有效选中图片的目录；同名图集可确认后合并。 |
| 转换为图集 | 在同一个 Asset Bundle 中选中至少两张 PNG 散图，右键输入图集名称。图集生成在右键点击的图片所在目录。核对 Prefab 和场景的 SpriteFrame 引用后，删除原 PNG 和 .meta。 |
| 添加到合图 | 右键 plist，选择磁盘里的 PNG；替换同名帧前列出受影响的名字。 |
| 删除图片 | 右键子图。只接受同一图集的选区，列出待删除帧后再确认，至少保留一帧。 |
| 子图重命名 | 右键单张子图，输入新名称（可省略 `.png`）。自动迁移 Prefab 和场景引用，校验通过后完成；不重新打包 PNG。先保存并关闭受影响的场景或 Prefab。无法迁移的引用会阻止改名；按名称加载的代码和配置需手动修改。 |
| 拆分合图 | 右键 plist，导出到旁边的同名目录。恢复旋转、原始画布尺寸和裁切位置。已有不同内容的同名 PNG 需要确认覆盖，其他文件保留。 |
| 转换为散图 | 右键 plist，在旁边的同名目录生成原名 PNG。将 Prefab 和场景的 SpriteFrame 引用迁移到散图，校验后删除原 plist、贴图及对应 meta。输出同名文件、共享贴图或无法迁移的图集引用会阻止转换。 |

子图重命名直接复用 Creator 的 UUID 使用者查询，只读取命中的资源，不全文扫描项目。检查范围以 Creator 的依赖索引为准；脚本、JSON 中未被登记为依赖的普通 UUID 字符串需手动更新。

从「面板 → 图集拖放」打开面板，在资源管理器选中目标 `.plist`。面板显示并记住最近选中的 `assets/…/*.plist` 路径。把系统文件管理器中的 PNG 或文件夹拖入加入区，确认窗口会列出新增和替换的文件。整个文件夹只读取其当前层的 PNG。

把一张或多张图集子图拖入导出区，按原名生成 PNG。可用「选择目录」或者把文件夹拖到「导出目录」区域来设置路径。拖入文件时使用它的父目录。面板显示完整路径，并将目录和目标图集都保存在当前项目的本机编辑器配置中。「恢复默认」后，PNG 导出到该子图所属图集旁的同名文件夹。

在 Creator 3.8.7 和 3.8.8 也可以直接使用资源管理器。把一张或多张图集子图拖到项目文件夹可导出 PNG，完成时会提示文件路径。把系统文件管理器中的 PNG 或包含 PNG 的文件夹拖到目标 `.plist` 行或它展开后的子图行，确认后写回所属图集。此功能依赖这两个版本的资源树结构，其他版本仍可使用拖放面板。

在 Windows 或 macOS 上，展开图集，多选子图后，将任一已选行右侧的「↗」拖到系统文件夹，即可一次导出整组选中的 PNG。跨图集的同名子图会提示冲突。导出的 PNG 保留子图原名和原始画布尺寸。拖动子图行本身仍走原有的 Creator 拖拽流程，资源预览保持 Creator 的默认行为。macOS 上已在 Creator 3.8.8 实测 Finder 拖入和拖出。

从 Windows 资源管理器或 Finder 拖入 PNG 时，图集和可见子图会一起显示琥珀色边框和「松开后确认加入图集」提示。

连续添加不同批次散图时会按顺序排队，每批从最新图集重新读取并确认。同一请求仍在执行时重复提交会共用结果。备用拖放面板会显示排队状态，控制台记录任务开始与完成。

转换前请保存并关闭待迁移的场景或 Prefab。转换会保留九宫格与轴心，发现原图的 Texture2D、其他资源引用或可识别的脚本路径时会停止。运行时拼接出的路径无法通过静态检查识别。
转换为图集和转换为散图共用引用迁移和回退流程。首轮在后台扫描项目文件，删除前只重读新增或变动的文件，并再次核对 Creator 的依赖记录。

转换为图集时，插件会等待 Creator 在父图集下登记全部 SpriteFrame，最多等待 2 秒。校验超时会显示图集名、缺失或类型不符的子图名称和 UUID，保留原 PNG、meta 和原引用。

支持单页 PNG 和 Cocos plist 格式 2、3。新图集使用格式 3；更新已有图集时沿用原格式。打包只裁掉全透明外边，每侧留 2 像素间距并扩边 1 像素，最大 4096 × 4096。输出不旋转，拆图支持还原已有旋转帧。暂不处理多边形图集。拆出的透明边补为透明像素，图集中已经丢掉的颜色或源 PNG 元数据无法恢复。

添加散图时按去掉扩展名后的名称匹配。旧帧键为 `img_topbottom` 或 `img_topbottom.png`，都可用 `img_topbottom.png` 确认替换。替换沿用旧帧键并核对子图 UUID。大小写不同、同批出现多个同名输入时会提示冲突。

## 安装与验证

将仓库放在 Creator 项目的 `extensions/atlas-workbench/`。在插件目录使用 Node.js 20.9 或更高版本执行以下命令。

```sh
npm ci
npm run build
```

Creator 加载 `dist/`，本仓库同时跟踪源码和编译产物。修改 TypeScript 后重新构建，并在扩展管理器重新加载扩展。首次安装需要安装依赖，已提交的 `dist/` 不包含 `node_modules/`。

`npm test` 会先构建，再验证像素、旋转和裁切、九宫格扩边、引用迁移、回退和拖放事件路由。测试自动生成 PNG 和格式 2 / 3 的旋转裁切样本，写入系统临时目录并在完成后清理。克隆本仓库并安装依赖后即可运行。其他验证步骤见 [测试与手动验证](docs/MAINTENANCE.md#测试与手动验证)。

## AI 和脚本调用

支持终端的 AI 可以直接运行 CLI。使用 Node.js 20.9+，其平台和 CPU 架构需与插件依赖匹配。从 Creator 项目根目录运行：

```sh
node extensions/atlas-workbench/dist/cli.js --help
node extensions/atlas-workbench/dist/cli.js pack out/ui.plist "images/play button.png" images/pause.png
node extensions/atlas-workbench/dist/cli.js inspect out/ui.plist
node extensions/atlas-workbench/dist/cli.js split out/ui.plist out/frames
```

也可以在插件目录运行 `npm run --silent atlas -- --help`。路径相对于调用进程的工作目录。调用方应将路径作为独立参数传入。成功时退出码为 0，stdout 输出单个含 `ok: true` 的 JSON 对象；失败时退出码为 1，stderr 输出含 `ok: false` 和 `error` 的 JSON 错误。

- `inspect` 读取 plist，返回贴图路径、格式、尺寸、帧名、原始画布尺寸和旋转标记。
- `pack` 从显式列出的 PNG 新建一对同名 plist / PNG，保留源文件。目标已存在时会报错。
- `split` 恢复原始画布并返回输出 PNG 的绝对路径列表。相同文件可重复导出，遇到同名且内容不同的文件时整批停止。

CLI 可在 Creator 关闭时使用。需要迁移场景或 Prefab 引用的资源转换仍通过 Creator 编辑器执行。

## 打包分享

开发机安装 Node.js 20.9+ 和 npm 10.1+，在仓库根目录执行：

```sh
npm ci
npm run package
```

命令先编译扩展，然后按锁文件为每个目标安装运行依赖，并通过 Node.js ZIP 库生成以下压缩包。可以在同一台开发机上交叉打包，安装依赖后即可执行。

| 接收方的 Creator 架构 | 单独打包命令 |
| --- | --- |
| macOS Apple 芯片原生版 | `npm run package -- darwin-arm64` |
| macOS Intel 版（含 Rosetta 运行） | `npm run package -- darwin-x64` |
| Windows x64 版 | `npm run package -- win32-x64` |

产物位于 `release/atlas-workbench-<版本>-<平台与架构>.zip`。将对应 ZIP 解压到接收方项目的 `extensions/`，确认路径为 `extensions/atlas-workbench/package.json`，再到 Creator 扩展管理器启用或重新加载。发布包已包含运行依赖，接收方无需运行 npm。

## 维护入口

- `source/atlas/codec.ts`：用 `@jeansoft/cocos-atlas-tool` 解读 Cocos 帧，`pngjs` 按像素还原，并以原始尺寸、偏移和附加帧属性生成 plist。
- `source/atlas/compose-atlas.ts`：用 `maxrects-packer` 排布、直接拼合 RGBA 像素，通过 `sharp` 无损编码最终贴图。放不进单页时由 `free-tex-packer-core` 尝试原有排布策略。
- `source/atlas/files.ts`：读写文件、合并子图、暂存结果和失败回退。保留原路径与 Cocos 的 `.meta`，禁止无确认覆盖不同内容的导出文件。
- `source/editor/`：项目资源路径、选区、确认窗口、AssetDB 刷新和导入核对。重打后检查保留帧的 UUID、九宫格、中心点等设置，发现变化时回退。
- `source/assets-menu.ts`、`source/main.ts`、`source/panel/`：菜单注册、消息与命名面板。文件和图像逻辑不依赖编辑器全局对象。

解析库使用纯 ESM 入口，因为其 CommonJS 产物会调用只提供 ESM 入口的 plist。图集合成使用项目锁定的 sharp，解析库只使用纯 ESM 入口。升级依赖时，先在 Creator 自带的 Node 版本下跑测试。

PNG 解码、裁切、编码和图集打包在独立的 Node 子进程里执行，打包器使用扩展自己的 sharp 原生模块。直接拖放的版本检查、事件监听和清理位于 `source/editor/native-drop.ts`。
