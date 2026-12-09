# AI Short Drama Maker

TaleFrame 是一个开源的本地 AI 短剧工作台。输入故事或导入剧本，在无限画布上生成分镜图和视频，再将镜头交给剪映。默认由 Agnes AI 完成剧本拆解、分镜绘图和视频生成。

![TaleFrame 的深色分镜工作台](docs/workspace.jpg)

## 快速开始

安装 Node.js 24 或更新版本，然后在仓库目录运行以下命令。本项目没有 npm 依赖。

```sh
node --env-file-if-exists=.env server/index.mjs
```

打开 [本地工作台](http://127.0.0.1:4173)。内置项目《雨夜信号》可离线体验画布、预览和导出。示例图片由 ImageGen 生成，示例视频为基于静帧的推镜动画。

1. 在**模型设置**中填写 [Agnes 平台](https://platform.agnes-ai.com/)签发的 API Key。也可将 `.env.example` 复制为 `.env` 并填写 `AGNES_API_KEY`。
2. 点击**新建项目**，粘贴剧本或导入 UTF-8 编码的 `.txt`、`.md`、`.fountain`、`.srt` 或 `.json`，选择画面比例后进入画布。
3. 点击**一键生成**。工作台自动拆解剧本，依次生成每集的分镜图和视频。分镜图会作为相应视频的首帧传入支持的模型。
4. 选中节点可查看素材、编辑分镜文本和提示词并切换模型。在左侧选择项目卡片可修改剧本。使用**运行此节点**单独生成，或用**从此处重试**更新该节点及其下游。

## 画布和工作流

- 拖动节点调整布局。滚轮或双指缩放，空格加拖动平移。`V` 选择、`H` 平移、`0` 适配视图。点击缩略图或左侧分镜可定位。
- 一键生成覆盖整部剧。暂停后当前已提交的节点可以完成，后续节点等待继续。服务重启会将中断的工作流恢复到暂停状态，主动继续会重新提交未完成的节点。
- 修改剧本后需重新拆解，重新拆解会生成新的分镜结构。修改图片节点后，依赖它的视频会标为待更新。重试会再次调用渠道，可能产生费用。
- **调用记录**保存每个 AI API 请求的渠道、模型、请求参数、响应、耗时、HTTP 状态、请求 ID 和渠道返回的用量。轮询请求也会记录，认证字段和大型内联媒体会被隐藏或缩略记录。
- 项目、媒体、调用记录、导出和从界面保存的模型密钥存放在 `.data`。工作台只监听本机。备份项目时应同时保护这个目录和 `.env`。

## 模型渠道

每个节点可单独选择渠道并填写模型 ID。可用 ID、配额与参数由对应服务和账号决定。

| 渠道 | 文本 | 图片 | 视频 | 密钥变量 |
| --- | :---: | :---: | :---: | --- |
| Agnes AI | ✓ | ✓ | ✓ | `AGNES_API_KEY` |
| OpenAI | ✓ | ✓ | | `OPENAI_API_KEY` |
| Anthropic Claude | ✓ | | | `ANTHROPIC_API_KEY` |
| Google Gemini | ✓ | ✓ | ✓ | `GEMINI_API_KEY` |
| DeepSeek | ✓ | | | `DEEPSEEK_API_KEY` |
| 月之暗面 Kimi | ✓ | | | `MOONSHOT_API_KEY` |
| 阿里云百炼 | ✓ | ✓ | ✓ | `DASHSCOPE_API_KEY` |
| 火山方舟 | ✓ | ✓ | ✓ | `ARK_API_KEY` |
| 智谱 GLM | ✓ | ✓ | ✓ | `ZHIPU_API_KEY` |
| Runway | | ✓ | ✓ | `RUNWAYML_API_SECRET` |
| xAI Grok | ✓ | ✓ | ✓ | `XAI_API_KEY` |
| fal（FLUX、可灵、海螺、PixVerse 等） | | ✓ | ✓ | `FAL_KEY` |
| 自定义 OpenAI 兼容网关 | ✓ | ✓ | 按网关实现 | `OPENAI_COMPATIBLE_API_KEY` |

- 默认模型为 `agnes-3.0-flash`、`agnes-image-2.5-flash`、`agnes-video-2.5`。Agnes 图生视频要求可从公网访问的首帧 URL。如果上游图片渠道只返回 Base64，可以为视频节点选择支持内联首帧的渠道。 [Agnes 文本](https://wiki.agnes-ai.com/en/docs/agnes-30-flash.md) · [Agnes 图片](https://wiki.agnes-ai.com/en/docs/agnes-image-25-flash.md) · [Agnes 视频](https://wiki.agnes-ai.com/zh-Hans/docs/agnes-video-25)
- 自定义网关在 `.env` 设置 `OPENAI_COMPATIBLE_BASE_URL`，重启后在节点详情选择渠道并填写模型 ID。文本和图片使用 OpenAI 兼容接口；视频需实现视频创建和查询协议。
- 视频服务接受的时长、画面比例和分辨率由模型决定。涉及这些参数时，可在提示词中描述目标，并查看实际输出。剪映时间轴优先读取 MP4 的真实时长。

## 剪映

点击**剪映导出**并选择当前集或整部剧。**素材包**会生成按剧集和镜头编号排列的 ZIP，其中包含视频与清单。**创建剪映草稿**会同时生成素材包，并在本地草稿目录可用时创建内含顺序时间轴的草稿。

应用会尝试查找 Windows 和 macOS 的常见剪映草稿位置。若剪映使用了自定义位置，请在 `.env` 设置 `JIANYING_DRAFT_ROOT`。也可以用 `JIANYING_EXE` 指定桌面启动程序。草稿登记后，应用会尝试启动剪映，在首页打开对应草稿即可编辑。

剪映草稿采用本地格式，兼容性随剪映版本变化。导出测试覆盖草稿文件、索引登记、素材时长和 ZIP 归档。遇到版本兼容问题，可从 ZIP 将顺序编号的素材导入剪映。

## 开发

```sh
node --test
```

产品范围和验收约定见[实现计划](docs/plan.md)。代码使用 [MIT 许可证](LICENSE)。
