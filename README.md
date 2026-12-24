# AI Short Drama Maker

TaleFrame 是一个开源的本地 AI 短剧工作台。输入故事或导入剧本，在无限画布上生成分镜图和视频，再将镜头交给剪映。默认由 Agnes AI 完成剧本规划和分镜绘图，由本机 ComfyUI 的 MiniMax H3 生成带声音的视频，Grsai 保留为备用视频渠道。

![TaleFrame 的深色分镜工作台](docs/workspace.jpg)

## 项目网站

[项目介绍页](https://taleframe.lancy.site/)部署在 Vercel，发布目录为 `site/`，无需安装依赖或构建。只发布 HTML、CSS 和介绍截图；`.data`、`.env` 与本地工作台服务均不上传。主站 [lancy.site](https://lancy.site/) 提供项目入口。完整工作台按下方步骤在本机运行。

### 发布介绍页

在 `site/` 目录使用 Vercel CLI，将目录明确关联到 `fancong120-4108s-projects/taleframe` 后，先运行 `npx vercel project inspect --non-interactive --scope fancong120-4108s-projects` 核对目标，再执行 `npx vercel deploy --prod --non-interactive --scope fancong120-4108s-projects`。当前采用目录直接部署，未连接 Git 自动部署。默认生产地址为 https://taleframe-steel.vercel.app/。

Namecheap 的 `lancy.site` → **Advanced DNS → Host Records**：添加 `CNAME`，Host 为 `taleframe`，Value 为 `8615ac3c5dced956.vercel-dns-017.com`，TTL 为 Automatic。保持现有 Nameservers、主站、简历和邮件记录不变。若同名 Host 有旧记录，先移除冲突项。保存后在 Vercel 项目的 Domains 中刷新校验，等待 DNS 生效及 HTTPS 证书签发。

## 快速开始

安装 Node.js 24 或更新版本，然后在仓库目录运行以下命令。本项目没有 npm 依赖。

```sh
node --env-file-if-exists=.env server/index.mjs
```

打开 [本地工作台](http://127.0.0.1:4173)。内置项目《雨夜信号》可离线体验画布、预览和导出。示例图片由 ImageGen 生成，示例视频为基于静帧的推镜动画。

1. 在**模型设置**中填写 [Agnes 平台](https://platform.agnes-ai.com/)签发的 API Key。本地视频不需要密钥：先安装 ComfyUI 和 MiniMax H3，再在 `.env` 设置 `COMFYUI_HOME`；使用 Grsai 备用渠道时填写其 API Key。也可将 `.env.example` 复制为 `.env` 并填写对应配置。
2. 点击**新建项目**，粘贴剧本或导入 UTF-8 编码的 `.txt`、`.md`、`.fountain`、`.srt` 或 `.json`，选择画面比例后进入画布。
3. 点击**一键生成**。工作台依次执行**影视化改编 → 表演节拍 → 分镜拆解 → 语义校验**四个独立节点，通过后生成角色、场景和道具设定图，再绘制分镜首帧和视频。每步可独立设置模型、运行和查看产物；影视化改编节点可填写共同的**导演要求**。删除分镜图或视频后会保留分镜信息及节点的提示词、模型设置，再次点击一键生成即可补全；仅删除视频时复用已有首帧。分镜图按单幅完整画面生成，人物与背景不分层展示，素材设定图的四格布局不会作为首帧排版要求。
4. 选中节点可查看素材、编辑分镜文本和提示词并切换模型。在左侧选择项目卡片可修改剧本。使用**运行此节点**单独生成，或用**从此处重试**更新该节点及其下游。

输入按自由创作素材处理，无需标准剧本格式。AI 在改编阶段理解故事、丰富情节、润色对白并设计每集前十秒的具体冲突或悬念，再产出结构化场景供节拍与分镜执行。节点详情展示创作方向和开场承诺；校验核对核心设定、明确保留要求、因果与实际规划时长，不再要求逐行抄录原文。原稿始终保留。

## 画布和工作流

- 点击顶部项目名称进入**项目管理**，可切换、新建、重命名和删除项目。删除当前项目后自动切换到其他项目；全部删除后可重新创建。
- 拖动空白区域框选，按住 `Shift`、`Ctrl` 或 `Cmd` 点选可追加或取消选择，`Ctrl/Cmd + A` 全选当前剧集画布。拖动任一选中节点可整体移动，方向键微移，`Shift + 方向键` 加大步长。
- 按 `Del` / `Backspace`，或在**节点详情**点击**删除节点**直接删除选择。删除分镜图会连同对应视频和分镜一起删除；删除素材设定图会清理入镜引用，并将受影响的分镜图和视频标记为待更新。视频节点可单独删除，剧本拆解节点保留。删除、移动、粘贴、编组等画布操作可用 `Ctrl/Cmd + Z` 撤销，`Ctrl/Cmd + Shift + Z` 或 `Ctrl + Y` 重做。本次服务会话最多保留 30 次；生成或修改节点配置、剧本后，旧历史不能覆盖新结果。项目删除不支持撤销，本地媒体和已导出文件会保留。
- `Ctrl/Cmd + C / X / V` 复制、剪切和粘贴，可在本次服务会话中跨项目粘贴；分镜会连同图片与视频依赖复制，素材引用会自动重建。`Ctrl/Cmd + D` 创建副本，`Ctrl/Cmd + G` 编组，`Ctrl/Cmd + Shift + G` 解组。点击已编组节点会选中当前画布内的整组。
- 滚轮或双指缩放，空格、中键或右键加拖动平移。`V` 选择、`H` 平移、`0` / `Ctrl/Cmd + 0` 适配画布，`1` 恢复 100%，`F` / `2` 适配选择。`Shift + Alt/Option + F` 整理画布；`Enter` 运行单个选中节点。按 `?` 或 `/` 查看完整快捷键帮助。输入框、视频与弹窗内不触发画布操作。
- 画布始终展示**剧本规划 → 素材库 / 设定图 → 分镜图 → 分镜视频**四步。素材库汇总节点展示人物、场景、道具数量及生成进度，点击可查看引用次数；拆解后展开各素材设定图节点，并按入镜引用连接分镜。尚未拆解或旧项目也会展示素材库步骤提示。
- 一键生成覆盖整部剧。暂停后当前已提交的节点可以完成，后续节点等待继续。服务重启会将中断的工作流恢复到暂停状态，主动继续会重新提交未完成的节点。节点按顺序串行提交，结果轮询和页面自动刷新间隔均为 3 分钟；遇到 429 限流或临时服务端错误至少等待 3 分钟后重试，并遵守更长的 Retry-After，额度不足或鉴权失败则立即停止并提示充值或切换该节点的模型渠道，避免无效重试。
- 可以单独运行**语义校验**以依次完成四步规划，之后在画布的**素材库**列逐项检查并生成设定图。人物设定图含全身正面、侧面、背面及脸部近景，场景和道具设定图包含俯视角度。选中分镜图，在**节点详情 → 入镜素材**勾选或取消引用。角色服装、道具状态和其他剧情变化可写入该镜头的锚定提示词。
- 剧本拆解会先生成全剧统一的视觉风格 `style`，素材设定图、分镜首帧和视频提示词都会自动继承该风格与“单幅画面、禁止分屏/拼图/设定图排版”的约束。素材设定要求只写静态可见外观，场景与道具设施必须符合现实空间功能，避免臆造不锈钢柜等不合理物件。分镜提示词包含镜号、叙事目的、起止景别、焦段、完整运镜轨迹、首帧状态、镜尾落幅、衔接方式、原对白、音效与正负向锚定；连续镜头的首帧会自动注入上一镜镜尾状态，视频提示词会写明落幅状态与下一镜承接状态。入镜素材按人物、场景、道具排序并逐张标注参考图对应关系，明确禁止交换身份、串脸、换装和增减人物。重新生成素材设定图后，引用它的分镜图和视频会标记为待更新。
- 修改剧本后需重新规划，重新规划会生成新的素材清单与分镜结构。旧项目会自动迁移为四个规划节点并保留产物与失败反馈。四个规划节点均不可删除。重试会再次调用渠道，可能产生费用。
- **调用记录**保存每个 AI API 请求的渠道、模型、请求参数、响应、耗时、HTTP 状态、请求 ID 和渠道返回的用量。轮询请求也会记录，认证字段和大型内联媒体会被隐藏或缩略记录。
- 项目、媒体、调用记录、导出和从界面保存的模型密钥存放在 `.data`。工作台只监听本机。备份项目时应同时保护这个目录和 `.env`。

## 模型渠道

分镜按场景和节拍分批调用，程序组装整剧；每批通过即保存，中断可复用断点，失败仅重做当前批次（最多三次尝试）。对白与人物引用由程序绑定；全剧校验通过后才生成媒体。改编与表演的结构错误会在当前节点自动修订一次；初审提出阻断意见时增加一次独立证据复核，明确冲突继续拦截，缺少交代或审查误判转为建议或排除，并保留复核记录。语义校验失败时可填写修订要求并点击**按反馈修订规划**，只重做必要的阶段并复查，不自动生成媒体；也可点击**用反馈调整剧本**，把意见带入剧本助手，生成建议稿后自行决定是否采用。已完成阶段支持暂停恢复，修改某个节点配置仅失效该阶段及下游。流程和验证方式见[影视化规划说明](docs/planning-workflow.md)。

每个节点可单独选择渠道并填写模型 ID。可用 ID、配额与参数由对应服务和账号决定。

| 渠道 | 文本 | 图片 | 视频 | 密钥变量 |
| --- | :---: | :---: | :---: | --- |
| 本地 ComfyUI · MiniMax H3 / Wan2.2 | | | ✓ | 无需密钥 |
| Agnes AI | ✓ | ✓ | ✓ | `AGNES_API_KEY` |
| Grsai · Agnes Video | | | ✓ | `GRSAI_API_KEY` |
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

- 默认模型为 Agnes 的 `agnes-3.0-flash`、`agnes-image-2.5-flash` 和本地 `minimax-h3-fl2va-q4`；视频节点切换到 Grsai 时默认使用 `wan-3.0`，切换到 Agnes 时默认使用 `agnes-video-2.5`。本地视频直接上传工作台已保存的分镜首帧，不依赖公网图片 URL。本地失败时不自动切换到付费渠道；需要备用时在节点详情手动选择 Grsai。Agnes 图生视频要求可从公网访问的首帧 URL。 [Agnes 文本](https://wiki.agnes-ai.com/en/docs/agnes-30-flash.md) · [Agnes 图片](https://wiki.agnes-ai.com/en/docs/agnes-image-25-flash.md) · [Agnes 视频](https://wiki.agnes-ai.com/zh-Hans/docs/agnes-video-25)
- 引用了素材库的分镜图使用 `agnes-image-2.5-flash` 接收多张参考图。素材设定图本身可使用任一已配置的图片模型生成。
- 编辑素材时可上传一张“生成参考图”（PNG、JPEG、WebP），适用于人物、场景或道具。保存后使用 Agnes 的 `agnes-image-2.5-flash` 手动运行素材节点。参考图会持久保存，可预览和移除；它用于生成约束，不直接替换设定图。生成时按素材类型分别保持人物外观、场景空间关系或道具形态细节，生成结果仍需核对。“替换设定图”仍用于直接上传成品，两类上传合计不超过 10 MB。
- 自定义网关在 `.env` 设置 `OPENAI_COMPATIBLE_BASE_URL`，重启后在节点详情选择渠道并填写模型 ID。文本和图片使用 OpenAI 兼容接口；视频需实现视频创建和查询协议。
- 视频服务接受的时长、画面比例和分辨率由模型决定。涉及这些参数时，可在提示词中描述目标，并查看实际输出。剪映时间轴优先读取 MP4 的真实时长。

## 本地视频与 ComfyUI 启停

安装支持 MiniMax H3 的 ComfyUI，以及支持 `minimax` 架构的 [leejet/ComfyUI-GGUF](https://github.com/leejet/ComfyUI-GGUF) 扩展，在安装目录建立 `.venv` 环境并安装各自依赖。H3 低显存配置需要以下四个文件，共约 25.7 GB：

- `models/unet/minimax_h3_fl2va_pruned-Q4_K.gguf`（约 11.42 GB）
- `models/text_encoders/qwen3vl-32B-MiniMax-H3-Q2_K.gguf`（约 8.49 GB）
- `models/vae/minimax_h3_video_vae_fp16.safetensors`（约 5.21 GB）
- `models/vae/minimax_h3_audio_vae_fp32.safetensors`（约 0.61 GB）

TaleFrame 管理的进程仅放行 `ComfyUI-GGUF` 自定义节点。模型来源、低显存运行说明与许可证见 [MiniMax 本地运行指南](https://github.com/MiniMax-AI/awesome-minimax-h3-integration/blob/main/docs/run-h3-locally.md)。量化降低权重占用，实际显存还包含激活和解码缓冲，12 GB 显卡需要内存卸载；耗时应以本机实测为准。

原有无声模型仍可使用，在视频节点填入 `wan2.2-ti2v-5b`，需要：

- `models/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors`
- `models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`
- `models/vae/wan2.2_vae.safetensors`

在 TaleFrame 的 `.env` 中设置 `COMFYUI_HOME=D:/AI/ComfyUI`，重启工作台。默认地址为 `http://127.0.0.1:8188`；可用 `COMFYUI_BASE_URL` 设置其他本机端口。

生成视频时会按需启动 ComfyUI，已经运行时直接复用，不必每次手动开启。**模型设置 → 本地 ComfyUI** 可查看状态、手动启动或关闭。关闭浏览器页面不会停止服务；在工作台终端按 `Ctrl+C` 会退出 TaleFrame，并收回它启动的 ComfyUI。若是手动运行 ComfyUI，请在其启动窗口按 `Ctrl+C` 关闭，TaleFrame 不会结束外部进程。排队或生成中不能通过模型设置关闭。

H3 默认生成约 480p、24fps 的原生音视频，20 步采样，支持横屏、竖屏和方形画幅。目标时长可设 1～10 秒，短于 4 秒按 4 秒生成，再向上取合法的 `17k+5` 帧；5 秒目标输出约 5.17 秒，8 秒目标输出 8 秒。声音内容、对白准确度和人物稳定性需要逐镜验收，不能保证精确口型。Wan2.2 仍只输出无声视频，5 秒目标约 5.04 秒。已保存的视频不依赖 ComfyUI 继续运行，可正常预览和导出剪映。

本地进程日志保存在 ComfyUI 的 `user/taleframe-service.log`。

本机 D 盘目录、模型清单及使用步骤见 [H3 本地安装与使用说明](docs/local-h3.md)。

## 剪映

点击**剪映导出**并选择当前集或整部剧。**素材包**会生成按剧集和镜头编号排列的 ZIP，其中包含视频与清单。**创建剪映草稿**会同时生成素材包，并在本地草稿目录可用时创建内含顺序时间轴的草稿。

应用会尝试查找 Windows 和 macOS 的常见剪映草稿位置。若剪映使用了自定义位置，请在 `.env` 设置 `JIANYING_DRAFT_ROOT`。也可以用 `JIANYING_EXE` 指定桌面启动程序。草稿登记后，应用会尝试启动剪映，在首页打开对应草稿即可编辑。

剪映草稿采用本地格式，兼容性随剪映版本变化。导出测试覆盖草稿文件、索引登记、素材时长和 ZIP 归档。遇到版本兼容问题，可从 ZIP 将顺序编号的素材导入剪映。

## 开发

```sh
node --test
```

可选的真实浏览器交互测试无需额外 npm 依赖。在 Windows PowerShell 中运行 `$env:TALEFRAME_BROWSER_TEST='1'; node --test`，默认使用 Chrome；其他 Chromium 浏览器可通过 `TALEFRAME_BROWSER_PATH` 指定可执行文件。测试使用独立临时数据和端口，结束后关闭浏览器与测试服务。

产品范围和验收约定见[实现计划](docs/plan.md)。代码使用 [MIT 许可证](LICENSE)。
