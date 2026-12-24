import { randomInt, randomUUID } from 'node:crypto';
import { comfyBase, localComfy } from './local-comfy.mjs';

export const WAN_MODEL = 'wan2.2-ti2v-5b';
export const H3_MODEL = 'minimax-h3-fl2va-q4';
export const H3_FILES = Object.freeze({
  unet_gguf: 'minimax_h3_fl2va_pruned-Q4_K.gguf',
  clip_gguf: 'qwen3vl-32B-MiniMax-H3-Q2_K.gguf',
  vae: ['minimax_h3_video_vae_fp16.safetensors', 'minimax_h3_audio_vae_fp32.safetensors'],
});
export function isNativeH3Prompt(prompt) {
  return typeof prompt === 'string' && prompt.startsWith('For the target video,')
    && ['integrated_multimodal_description:', 'overall_soundscape:', 'non_diegetic_music:'].every(field => prompt.includes(field));
}
export const WAN_FILES = Object.freeze({
  diffusion_models: 'wan2.2_ti2v_5B_fp16.safetensors',
  text_encoders: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae: 'wan2.2_vae.safetensors',
});
const sizes = { '16:9': [864, 480], '9:16': [480, 864], '1:1': [640, 640],
  '4:3': [736, 544], '3:4': [544, 736], '21:9': [960, 416] };
const negative = 'overexposed, oversaturated, blurry face, low quality, distorted hands, extra fingers, fused fingers, extra limbs, face morphing, identity change, clothing change, disappearing props, extra people, duplicate person, subtitles, text, watermark, split screen, collage, jump cut, frozen image';

export function wanWorkflow({ image, prompt, aspect, duration, seed = randomInt(2 ** 48 - 1) }) {
  const seconds = duration == null ? 5 : Number(duration);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 10) throw new Error('本地 Wan2.2 5B 每镜支持 1～10 秒，请拆分镜头或切换 Grsai 视频渠道。');
  const [width, height] = sizes[aspect] || sizes['16:9'];
  const frames = Math.round(seconds * 24 / 4) * 4 + 1;
  const node = (class_type, inputs) => ({ class_type, inputs });
  return { duration: frames / 24, prompt: {
    '37': node('UNETLoader', { unet_name: WAN_FILES.diffusion_models, weight_dtype: 'default' }),
    '38': node('CLIPLoader', { clip_name: WAN_FILES.text_encoders, type: 'wan', device: 'default' }),
    '39': node('VAELoader', { vae_name: WAN_FILES.vae }),
    '56': node('LoadImage', { image }),
    '55': node('Wan22ImageToVideoLatent', { vae: ['39', 0], start_image: ['56', 0], width, height, length: frames, batch_size: 1 }),
    '6': node('CLIPTextEncode', { clip: ['38', 0], text: prompt }),
    '7': node('CLIPTextEncode', { clip: ['38', 0], text: negative }),
    '48': node('ModelSamplingSD3', { model: ['37', 0], shift: 8 }),
    '3': node('KSampler', { model: ['48', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['55', 0],
      seed, steps: 20, cfg: 5, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1 }),
    '8': node('VAEDecode', { samples: ['3', 0], vae: ['39', 0] }),
    '57': node('CreateVideo', { images: ['8', 0], fps: 24 }),
    '58': node('SaveVideo', { video: ['57', 0], filename_prefix: `taleframe/${randomUUID()}`, format: 'auto' }),
  } };
}

export function h3Workflow({ image, prompt, aspect, duration, seed = randomInt(2 ** 48 - 1) }) {
  const seconds = duration == null ? 5 : Number(duration);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 10) throw new Error('本地 H3 每镜目标时长支持 1～10 秒，短于 4 秒按 4 秒生成，请将长镜头拆分。');
  const [width, height] = sizes[aspect] || sizes['16:9'];
  // H3's joint audio/video latent requires 17*k+5 frames. Minimum four seconds.
  let frames = Math.ceil(Math.max(4, seconds) * 24);
  frames += (5 - frames % 17 + 17) % 17;
  const node = (class_type, inputs) => ({ class_type, inputs });
  return { duration: frames / 24, prompt: {
    '6': node('UnetLoaderGGUF', { unet_name: H3_FILES.unet_gguf }),
    '13': node('CLIPLoaderGGUF', { clip_name: H3_FILES.clip_gguf, type: 'minimax' }),
    '11': node('VAELoader', { vae_name: H3_FILES.vae[0] }),
    '24': node('VAELoader', { vae_name: H3_FILES.vae[1] }),
    '56': node('LoadImage', { image }),
    '104': node('MiniMaxH3ImageToVideo', { clip: ['13', 0], vae: ['11', 0], prompt,
      width, height, length: frames, first_frame: ['56', 0] }),
    '15': node('RandomNoise', { noise_seed: seed }),
    '16': node('BasicGuider', { model: ['6', 0], conditioning: ['104', 0] }),
    '17': node('KSamplerSelect', { sampler_name: 'res_multistep' }),
    '9': node('BasicScheduler', { model: ['6', 0], scheduler: 'simple', steps: 20, denoise: 1 }),
    '14': node('SamplerCustomAdvanced', { noise: ['15', 0], guider: ['16', 0], sampler: ['17', 0],
      sigmas: ['9', 0], latent_image: ['104', 1] }),
    '8': node('VAEDecode', { samples: ['14', 0], vae: ['11', 0] }),
    '23': node('VAEDecodeAudio', { samples: ['14', 0], vae: ['24', 0] }),
    '57': node('CreateVideo', { images: ['8', 0], audio: ['23', 0], fps: 24 }),
    '58': node('SaveVideo', { video: ['57', 0], filename_prefix: `taleframe/${randomUUID()}`, format: 'auto' }),
  } };
}

export async function comfyVideo({ model, prompt, input, request, base, service = localComfy }) {
  if (![WAN_MODEL, H3_MODEL].includes(model)) throw new Error(`本地 ComfyUI 支持的模型 ID 为 ${H3_MODEL}、${WAN_MODEL}。`);
  base = comfyBase(base);
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z0-9+/=\s]+)$/i.exec(input.imageDataUrl || input.imageUrl || '');
  if (!match) throw new Error('本地视频需要分镜首帧图片，请先生成或上传分镜图。');
  const image = Buffer.from(match[2], 'base64');
  if (!image.length || image.length > 10 * 1024 * 1024) throw new Error('本地视频首帧图片必须在 10 MB 以内。');
  // A complete native H3 prompt already owns its scene/style/speech fields.
  // Preserve it exactly instead of appending generic storyboard boilerplate.
  const effectivePrompt = model === H3_MODEL && isNativeH3Prompt(input.videoPrompt) ? input.videoPrompt : prompt;
  const workflow = (model === H3_MODEL ? h3Workflow : wanWorkflow)({ image: '', prompt: effectivePrompt, aspect: input.aspect, duration: input.duration });
  await service.ensure();
  for (const [folder, names] of Object.entries(model === H3_MODEL ? H3_FILES : WAN_FILES)) {
    const files = await request(`${base}/models/${folder}`);
    for (const name of [].concat(names)) {
      if (!Array.isArray(files) || !files.includes(name)) throw new Error(`ComfyUI 缺少模型文件：${folder}/${name}。`);
    }
  }
  const form = new FormData();
  form.append('image', new Blob([image], { type: match[1] }), `taleframe-${randomUUID()}.${match[1] === 'image/jpeg' ? 'jpg' : match[1].slice(6)}`);
  form.append('type', 'input');
  form.append('overwrite', 'false');
  const upload = await request(`${base}/upload/image`, { method: 'POST', body: form });
  if (typeof upload?.name !== 'string' || !upload.name || (upload.subfolder != null && typeof upload.subfolder !== 'string')) throw new Error('ComfyUI 未返回有效的首帧文件名。');
  workflow.prompt['56'].inputs.image = upload.subfolder ? `${upload.subfolder}/${upload.name}` : upload.name;
  let id;
  try {
    const task = await request(`${base}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow.prompt, client_id: `taleframe-${randomUUID()}` }) });
    id = task?.prompt_id;
    if (typeof id !== 'string' || !id || Object.keys(task.node_errors || {}).length) throw new Error('ComfyUI 未接受视频工作流，请检查模型文件和节点版本。');
    const { pollTask } = await import('./providers.mjs');
    const entry = await pollTask({ vendor: 'ComfyUI', timeout: 45 * 60_000,
      get: () => request(`${base}/history/${encodeURIComponent(id)}`),
      state: result => {
        const history = result?.[id];
        if (!history) return 'pending';
        const failure = history.status?.messages?.find(([kind]) => ['execution_error', 'execution_interrupted'].includes(kind));
        if (failure || history.status?.status_str === 'error') throw new Error(`本地视频生成失败：${failure?.[1]?.exception_message || '任务被中断或节点出错'}。`);
        return history.status?.completed === true ? 'success' : 'pending';
      }, value: result => result[id],
    });
    // Only fetch our SaveVideo node, never an unrelated task or preview image.
    const outputs = entry.outputs?.['58'];
    const file = [...(outputs?.images || []), ...(outputs?.videos || [])].find(item => item.type === 'output' && /\.mp4$/i.test(item.filename));
    if (!file) throw new Error('ComfyUI 任务完成，但未返回 MP4 视频。');
    const url = new URL(`${base}/view`);
    for (const [name, value] of Object.entries({ filename: file.filename, subfolder: file.subfolder || '', type: 'output' })) url.searchParams.set(name, value);
    const bytes = await request(url.href, { responseType: 'binary' });
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 150 * 1024 * 1024) throw new Error('本地视频为空或超过 150 MB，无法保存。');
    return { url: `data:video/mp4;base64,${Buffer.from(bytes).toString('base64')}`, duration: workflow.duration };
  } catch (error) {
    // A lost submit response or polling connection must not submit a second render.
    throw Object.assign(new Error(`${error.message}${id ? ` 本地任务 ID：${id}。` : ''} 请检查 ComfyUI 任务状态后再重试，或手动切换备用渠道。`, { cause: error }), { retryable: false });
  }
}
