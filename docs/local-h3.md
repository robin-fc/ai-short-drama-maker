# 在 D 盘运行 MiniMax H3

本项目默认配置为：Agnes 生文、生图；本地 ComfyUI 运行 H3 生成音视频；Grsai 手动备用。既有节点保留原来的模型，新节点使用新默认值。

## 本机目录与组件

- ComfyUI：`D:\AI\ComfyUI`，Python 环境：`.venv`。
- 量化扩展：`custom_nodes\ComfyUI-GGUF`，采用支持 MiniMax 架构的 [leejet 分支](https://github.com/leejet/ComfyUI-GGUF)。不能仅凭同名节点判断其他分支兼容。
- 本配置的编码器已内置视觉权重，该分支需要一处保留原生 H3 权重结构的兼容修复，已应用并保留原文件。重装同版本扩展后可运行 `D:\AI\ComfyUI\.venv\Scripts\python.exe scripts\patch-h3-gguf.py D:\AI\ComfyUI`。脚本遇到不同代码结构会停止；记录位于 `h3-install\gguf-compatibility-fix.json`。
- 模型下载、校验记录：`D:\AI\ComfyUI\h3-install`。
- 模型合计约 25.7 GB，此外需要 ComfyUI、PyTorch 和缓存的空间。低显存指量化权重与卸载策略，文件总大小不等于运行显存。

| 文件 | 安装子目录 | 大小约 |
| --- | --- | --- |
| `minimax_h3_fl2va_pruned-Q4_K.gguf` | `models\unet` | 11.42 GB |
| `qwen3vl-32B-MiniMax-H3-Q2_K.gguf` | `models\text_encoders` | 8.49 GB |
| `minimax_h3_video_vae_fp16.safetensors` | `models\vae` | 5.21 GB |
| `minimax_h3_audio_vae_fp32.safetensors` | `models\vae` | 0.61 GB |

模型来源及许可证请查看 [MiniMax 本地运行指南](https://github.com/MiniMax-AI/awesome-minimax-h3-integration/blob/main/docs/run-h3-locally.md)。本机下载脚本 `D:\AI\download_h3.py` 支持断点续传，并将完整文件的 SHA256 与模型仓库元数据核对；不必重复下载。


## TaleFrame 配置

项目 `.env`：

```dotenv
COMFYUI_HOME=D:/AI/ComfyUI
COMFYUI_BASE_URL=http://127.0.0.1:8188
```

修改 `.env` 或服务器代码后重启 TaleFrame，沿用 `http://127.0.0.1:4173`。文本模型保留 Agnes 的 `agnes-3.0-flash`，图片保留 `agnes-image-2.5-flash`。

视频节点选择“本地 ComfyUI”，模型 ID 填 `minimax-h3-fl2va-q4`。原有 Wan2.2 视频节点不会自动变更，需要逐节点选择；已有成片保留。Grsai 备用渠道继续使用其独立模型，切换前按平台实际计费确认额度，系统不会自动付费回退。

## 日常使用

1. 先检查首帧：单幅画面，没有分屏；人数、面孔、手脚和道具正确。
2. 使用短镜头和单一动作，给完整对白留足时间。输入中的相机运动、站位与首帧应一致。
3. 运行视频节点，TaleFrame 会按需启动或复用 ComfyUI。首次加载比后续复用慢。
4. 每镜验收人物稳定性、对白内容、说话人和声音；原生音视频生成并不保证逐字准确或精确口型。
5. 完成后在“模型设置 → 本地 ComfyUI”点关闭，释放模型占用。已保存视频仍可预览、导出。

H3 工作流使用 20 步、`res_multistep`、约 480p、24fps，并将视频 VAE、音频 VAE 的输出共同接到 `CreateVideo`。目标时长范围 1～10 秒，最低按 4 秒生成，再向上取 `17k+5` 帧：5 秒目标约 5.17 秒，8 秒目标正好 8 秒。导出以实际媒体时长为准。

精确控制对白时，优先采用 [H3 官方提示词格式](https://docs.comfy.org/zh/tutorials/video/minimax/minimax-h3-prompt-guide)：英文描述动作，原中文台词置于 `<d>[Chinese] …</d>` 中，绑定稳定的说话人 ID。完整提示词以 `For the target video,` 开始，并包含 `integrated_multimodal_description`、`overall_soundscape`、`non_diegetic_music` 三个字段时，TaleFrame 将其原样交给 H3，避免再追加通用分镜约束。普通提示词仍保留既有处理方式。

手动启动可双击 `D:\AI\ComfyUI\Start-ComfyUI.cmd`；该脚本仅放行 GGUF 扩展。手动启动的实例在其窗口按 `Ctrl+C` 关闭。关闭浏览器不会停止后台；TaleFrame 的终端 `Ctrl+C` 会一并收回其管理的 ComfyUI。运行中或排队时，先等待结束再关闭。

日志：`D:\AI\ComfyUI\user\taleframe-service.log`。若报模型缺失，先核对四个完整文件和扩展加载情况；若报显存不足，保留失败日志后评估卸载与解码配置，避免把再次提交误认为恢复原任务。

## 本次“残酷真相”验收资料

首帧、原始状态备份、实际运行记录位于项目 `.data\h3-acceptance`。原场景存在上下分屏首帧、相机指令冲突，以及 6 秒内对白过密的问题。本次保留对白，改为固定相机、克制的情绪动作并延长到 8 秒；该镜头的测试结果不代表其他镜头都能达到同样效果。

实测完成：8 秒、480×864、24fps、AAC 双声道，点击生成至保存共 620.87 秒（约 10 分 21 秒），安装下载不计入。详细记录见 `.data\h3-acceptance\RESULT.md`。本次另将《时空囚犯》中 15 个未生成的本地 Wan 节点改为 H3，已生成视频保留。
