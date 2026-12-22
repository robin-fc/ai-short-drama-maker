# AI Short Drama Maker 产品与实现计划

面向第一次制作 AI 短剧的个人创作者。打开本地工作台，粘贴文本或导入剧本，为每集展开可缩放的分镜画布，从剧本一路生成镜头视频。

| 环节 | 交付与验收 |
| --- | --- |
| 剧本 | 支持文本与常见 UTF-8 剧本格式导入，自动初始化剧本节点，按集规划分镜。 |
| 画布 | 深色工作台，支持框选、多选、整组拖动、批量删除、复制粘贴、编组、撤销重做、快捷键、平移、缩放、缩略导航和分镜定位。参考 LibTV 的节点式创作方式。 |
| 生成 | 剧本规划、素材库设定图、分镜图、分镜视频按依赖运行，画布展示四步与素材引用连线。可调整节点提示词、渠道与模型，暂停批次、继续或从指定节点重试。 |
| 模型 | 默认 Agnes 三种模型，增加 OpenAI 兼容渠道和主流原生渠道适配。按实际协议记录可用能力，允许配置自定义模型。 |
| 记录 | 记录每次模型网络请求的节点、时间、状态、模型标识、请求、响应、错误和上游用量，认证凭据仅在服务端使用。 |
| 剪映 | 按集或整剧打包分镜素材与顺序，提供配置本地剪映草稿位置后创建顺序时间轴的入口。用真机验证结果确定支持范围。 |
| 发布 | GitHub 仓库名 `ai-short-drama-maker`，提供许可证、快速开始、模型配置、操作指南及清晰的兼容范围。 |

## 实现原则

- Node.js 本地服务负责持久化、密钥、AI 任务和导出。浏览器负责画布与项目管理，无需前端编译。
- 项目包含多集，分集包含分镜。各分镜的图片与视频节点独立，可分别控制。画布布局与配置随项目保存。
- 暂停阻止新的任务发起，已提交的请求允许完成。重试会更新关联产物并将受影响的下游节点标为待运行。
- 采用明确标记的示例项目演示首次使用体验，连接真实模型后可用自己的剧本生成。
- 先验证主流程与失败恢复，再检查浏览器布局、媒体产物和导出。远程初始化使用当前 GitHub 账户。

## 示例素材

《雨夜信号》的三张电影静帧使用内置 ImageGen 生成，随后切成独立分镜。提示词如下。

> Create a production storyboard contact sheet consisting of EXACTLY 3 evenly sized horizontal 16:9 landscape images stacked vertically, touching directly, no gaps, boundaries exactly at one third and two thirds of canvas height. Total canvas should be portrait 16:27. The three images are three consecutive shots in a Chinese cinematic indie sci-fi short film titled Rain Signals. Shot 1: wide view of a dark neon-lit late-night urban alley of a near-future East Asian city in teal-green and violet light, rain glistening on wet concrete, a single person in a long charcoal raincoat walking away, small in the center. Shot 2: scene inside old electronics repair shop with large window covered in blue rain, tight medium close-up portrait of a young East Asian woman with dark bob haircut and charcoal raincoat gazing at the glow of a tiny old brass radio light, skin tone natural, teal and warm amber lighting, woman in the right half. Shot 3: wide street-level tracking shot of the same dark bob-haired woman from behind on a rain-soaked elevated train platform, a retro silver train approaching in cool violet and cyan fog, receding perspective, restrained orange lights. Same film coherent photoreal cinematography, 35mm lens, grain, dark but readable and strong compositions, distinct scenes. No letters, captions, lines, symbols, borders, logos or watermarks anywhere. Each frame should be usable as its own fully independent landscape movie still.
