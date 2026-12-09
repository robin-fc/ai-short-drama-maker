import { setTimeout as wait } from 'node:timers/promises';

export const DEFAULT_MODELS = Object.freeze({
  plan: Object.freeze({ provider: 'agnes', model: 'agnes-3.0-flash' }),
  image: Object.freeze({ provider: 'agnes', model: 'agnes-image-2.5-flash' }),
  video: Object.freeze({ provider: 'agnes', model: 'agnes-video-2.5' }),
});

const STORYBOARD_SYSTEM = [
  '你是短片分镜导演。根据输入剧本规划可单独生成的视频镜头。',
  '严格按 JSON 对象输出，包含 episodes 数组，每项包含 title 和 scenes。',
  '每个 scenes 元素必须包含 title、description、imagePrompt、videoPrompt 和 duration（整数秒）。',
  '保留明确的集次与剧情顺序，未分集的输入生成一集。每集至少一个镜头，每个镜头聚焦一个动作。',
  'imagePrompt 描述首帧的构图、光线、景别和人物特征。videoPrompt 描述动作、运镜、节奏和环境音，并明确有对白时的说话内容。',
  '各镜头重复必要的人物外观与场景特征，确保形象一致。没有额外要求时，每镜头 4 至 8 秒。',
].join('\n');

const ratios = new Set(['1:1', '4:3', '3:4', '16:9', '9:16', '21:9']);
const pendingFor = 20 * 60_000;
const failedStatuses = new Set(['fail', 'failed', 'error', 'canceled', 'cancelled', 'expired', 'unknown', 'aborted', 'rejected', 'deleted', 'incomplete']);
const successfulStatuses = new Set(['succeeded', 'success', 'completed', 'complete', 'done']);

function envValue(name) {
  return name ? process.env[name]?.trim() || '' : '';
}

function baseURL(config) {
  const configuredURL = envValue(config.baseEnv) || config.base;
  if (!configuredURL) throw new Error(`请在 .env 中填写 ${config.baseEnv}`);
  let url;
  try {
    url = new URL(configuredURL);
  } catch {
    throw new Error(`${config.baseEnv || config.name} 的 API 地址无效`);
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) || url.username || url.password || url.hash || url.search) {
    throw new Error(`${config.baseEnv || config.name} 需要不带凭据和查询参数的 HTTPS 地址，本机网关可用 HTTP`);
  }
  return url.href.replace(/\/+$/, '');
}

function json(request, url, headers, body) {
  if (body === undefined) return request(url, { headers });
  return request(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function storyboardInput(prompt, input) {
  const sections = [`作品标题：${input.title || '未命名短剧'}`, `画幅：${input.aspect || '16:9'}`];
  if (prompt) sections.push(`分镜要求：${prompt}`);
  if (input.script) sections.push(`剧本原文\n${input.script}`);
  return sections.join('\n\n');
}

function parseStoryboard(content) {
  if (Array.isArray(content)) content = content.map(part => part.text || '').join('');
  const formatted = typeof content === 'string' ? content.trim() : '';
  const fenced = formatted.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const block = fenced?.[1] || formatted;
  let parsed;
  try {
    parsed = JSON.parse(block.slice(block.indexOf('{'), block.lastIndexOf('}') + 1));
  } catch {
    throw new Error('文本模型未返回可解析的分镜 JSON，请检查调用记录并重试');
  }
  if (!Array.isArray(parsed.episodes) || !parsed.episodes.length || parsed.episodes.some(episode => !Array.isArray(episode?.scenes) || !episode.scenes.length)) {
    throw new Error('文本模型返回的分集或分镜为空，请检查调用记录并重试');
  }
  return {
    episodes: parsed.episodes.map((episode, episodeIndex) => ({
      title: stringValue(episode.title) || `第 ${episodeIndex + 1} 集`,
      scenes: episode.scenes.map((scene, sceneIndex) => {
        const title = stringValue(scene?.title) || `分镜 ${sceneIndex + 1}`;
        const imagePrompt = stringValue(scene?.imagePrompt);
        const videoPrompt = stringValue(scene?.videoPrompt);
        const description = stringValue(scene?.description) || imagePrompt || videoPrompt;
        if (!description) throw new Error(`文本模型未填写第 ${episodeIndex + 1} 集分镜 ${sceneIndex + 1} 的内容`);
        return { title, description, imagePrompt: imagePrompt || description, videoPrompt: videoPrompt || description, duration: durationWithin(scene?.duration, 4, 12) };
      }),
    })),
  };
}

function stringValue(input) {
  return typeof input === 'string' ? input.trim() : '';
}

function durationWithin(input, min, max, fallback = 5) {
  const number = Number(input);
  return Number.isFinite(number) && number > 0 ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

function portrait(aspect) {
  return aspect === '9:16' || aspect === '3:4';
}

function mediaResult(url, type, duration, headers) {
  if (typeof url !== 'string' || (!/^https?:\/\//i.test(url) && !new RegExp(`^data:${type}/[a-z0-9.+-]+;base64,`, 'i').test(url))) {
    throw new Error(`${type === 'image' ? '图片' : '视频'}模型未返回可用的媒体地址`);
  }
  const result = { url };
  if (duration != null && Number.isFinite(Number(duration)) && Number(duration) > 0) result.duration = Number(duration);
  if (headers) result.headers = headers;
  return result;
}

function imageResult(data) {
  if (data?.url) return mediaResult(data.url, 'image');
  const encoded = data?.b64_json || data?.data;
  return mediaResult(encoded ? `data:${data.mimeType || 'image/png'};base64,${encoded}` : null, 'image');
}

function remoteImage(input) {
  return [input.imageSourceUrl, input.imageUrl].find(url => /^https?:\/\//i.test(url || ''));
}

function parseImageData(input) {
  const dataURL = input.imageDataUrl || input.imageUrl;
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataURL || '');
  if (match) return { mimeType: match[1], data: match[2] };
  return null;
}

function requireImageData(input, vendor) {
  const image = parseImageData(input);
  if (!image) throw new Error(`${vendor} 需要本地分镜图片数据，请先重新生成图片`);
  return image;
}

function requireId(id, vendor) {
  if (!id || typeof id !== 'string') throw new Error(`${vendor} 未返回有效任务 ID`);
  return encodeURIComponent(id);
}

function taskError(value, vendor) {
  const detail = value?.error?.message || value?.error || value?.errors?.[0]?.message || value?.failure || value?.output?.message || value?.message;
  return new Error(stringValue(detail) || `${vendor} 返回了失败状态`);
}

function retryableQuery(error) {
  const status = Number(error.status);
  const code = error.cause?.cause?.code || error.cause?.code || error.code;
  return status === 408 || status === 429 || status >= 500 ||
    ['ETIMEDOUT', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code) ||
    error.cause?.name === 'TimeoutError';
}

async function pollTask({ vendor, get, state, value, interval = 5_000, timeout = pendingFor }) {
  const deadline = Date.now() + timeout;
  let delay = interval;
  while (Date.now() < deadline) {
    let response;
    try {
      response = await get();
    } catch (error) {
      if (!retryableQuery(error)) throw error;
      await wait(Math.min(delay, Math.max(0, deadline - Date.now())));
      delay = Math.min(delay * 2, 60_000);
      continue;
    }
    delay = interval;
    const status = String(state(response)).toLowerCase();
    if (successfulStatuses.has(status)) return value(response);
    if (failedStatuses.has(status)) throw taskError(response, vendor);
    await wait(interval);
  }
  throw new Error(`${vendor} 的任务仍未完成，请在调用记录查看上游任务 ID`);
}

async function chatCompletion({ model, prompt, input, request, base, headers, config }) {
  const body = {
    model,
    messages: [
      { role: config.id === 'openai' ? 'developer' : 'system', content: STORYBOARD_SYSTEM },
      { role: 'user', content: storyboardInput(prompt, input) },
    ],
    ...config.chatOptions,
  };
  const result = await json(request, `${base}/chat/completions`, headers, body);
  return parseStoryboard(result?.choices?.[0]?.message?.content);
}

async function agnesImage({ model, prompt, input, request, base, headers }) {
  const aspect = input.aspect || '16:9';
  const result = await json(request, `${base}/images/generations`, headers, {
    model,
    prompt,
    size: '1K',
    ratio: aspect,
    extra_body: { response_format: 'url' },
  });
  return imageResult(result?.data?.[0]);
}

async function agnesVideo({ model, prompt, input, request, base, headers }) {
  const textOnly = model === 'agnes-video-3.0-preview';
  const imageUrl = textOnly ? null : remoteImage(input);
  if (!textOnly && input.imageUrl && !imageUrl) {
    throw new Error('Agnes 2.5 视频需要公网首帧链接，请选择能返回公网地址的图片模型，例如 Agnes Image');
  }
  const motionPrompt = textOnly && input.scene?.imagePrompt ? `${input.scene.imagePrompt}\n${prompt}` : prompt;
  const seconds = durationWithin(input.duration, 4, 12);
  const task = await json(request, `${base}/videos`, headers, {
    model,
    prompt: motionPrompt,
    mode: imageUrl ? 'keyframe' : 'text',
    seconds: String(seconds),
    size: '720P',
    aspect_ratio: input.aspect || '16:9',
    ...(imageUrl && { first_frame: imageUrl }),
  });
  if (task?.status === 'failed') throw taskError(task, 'Agnes');
  if (task?.url) return mediaResult(task.url, 'video', task.seconds || seconds);
  if (!task?.video_id) throw new Error('Agnes 未返回 video_id');
  const statusURL = new URL('/agnesapi', base);
  statusURL.search = new URLSearchParams({ video_id: task.video_id, model_name: model }).toString();
  return pollTask({
    vendor: 'Agnes',
    ...(textOnly && { timeout: 60 * 60_000, interval: 10_000 }),
    get: () => json(request, statusURL.href, headers),
    state: response => response.status,
    value: response => mediaResult(response.url, 'video', response.seconds || seconds),
  });
}

async function openaiImage({ model, prompt, input, request, base, headers, config }) {
  const size = portrait(input.aspect) ? '1024x1536' : input.aspect === '1:1' ? '1024x1024' : '1536x1024';
  const result = await json(request, `${base}/images/generations`, headers, {
    model,
    prompt,
    size: config.id === 'compatible' ? '1024x1024' : size,
    n: 1,
    ...(config.id === 'openai' && !model.startsWith('dall-e') && { quality: 'medium' }),
  });
  return imageResult(result?.data?.[0]);
}

async function compatibleVideo({ model, prompt, input, request, base, headers }) {
  const duration = durationWithin(input.duration, 4, 12);
  const seconds = duration <= 6 ? '4' : duration <= 10 ? '8' : '12';
  const task = await json(request, `${base}/videos`, headers, {
    model,
    prompt,
    seconds,
    size: portrait(input.aspect) ? '720x1280' : '1280x720',
    ...(input.imageUrl && { input_reference: { image_url: input.imageUrl } }),
  });
  if (failedStatuses.has(String(task?.status).toLowerCase())) throw taskError(task, '兼容网关');
  if (task?.url) return mediaResult(task.url, 'video', task.seconds || seconds);
  const taskURL = `${base}/videos/${requireId(task?.id, '兼容网关')}`;
  const value = response => response.url ? mediaResult(response.url, 'video', response.seconds || seconds) : mediaResult(`${taskURL}/content`, 'video', response.seconds || seconds, headers);
  if (successfulStatuses.has(String(task?.status).toLowerCase())) return value(task);
  return pollTask({ vendor: '兼容网关', get: () => json(request, taskURL, headers), state: response => response.status, value });
}

async function anthropicPlan({ model, prompt, input, request, base, headers }) {
  const result = await json(request, `${base}/messages`, headers, {
    model,
    max_tokens: 16_384,
    system: STORYBOARD_SYSTEM,
    messages: [{ role: 'user', content: storyboardInput(prompt, input) }],
  });
  return parseStoryboard(result?.content?.filter(part => part.type === 'text'));
}

async function geminiPlan({ model, prompt, input, request, base, headers }) {
  const result = await json(request, `${base}/models/${encodeURIComponent(model)}:generateContent`, headers, {
    systemInstruction: { parts: [{ text: STORYBOARD_SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: storyboardInput(prompt, input) }] }],
    generationConfig: { responseMimeType: 'application/json' },
  });
  return parseStoryboard(result?.candidates?.[0]?.content?.parts?.filter(part => !part.thought));
}

async function geminiImage({ model, prompt, input, request, base, headers }) {
  const aspectRatio = input.aspect || '16:9';
  const result = await json(request, `${base}/interactions`, { ...headers, 'Api-Revision': '2026-05-20' }, {
    model, input: prompt,
    response_format: { type: 'image', aspect_ratio: aspectRatio },
  });
  const output = geminiOutput(result, 'image');
  return imageResult({ data: output?.data, mimeType: output?.mime_type });
}

function geminiOutput(result, type) {
  if (failedStatuses.has(result?.status)) throw taskError(result, 'Gemini');
  return result?.[`output_${type}`] || result?.steps?.filter(step => step.type === 'model_output').flatMap(step => step.content || []).find(part => part.type === type);
}

async function geminiVideo({ model, prompt, input, request, base, headers }) {
  const parts = [{ type: 'text', text: prompt }];
  if (input.imageUrl || input.imageDataUrl) {
    const image = requireImageData(input, 'Gemini');
    parts.unshift({ type: 'image', data: image.data, mime_type: image.mimeType });
  }
  const duration = durationWithin(input.duration, 3, 15, 6);
  const interactionHeaders = { ...headers, 'Api-Revision': '2026-05-20' };
  const endpoint = `${base}/interactions`;
  const task = await json(request, endpoint, interactionHeaders, {
    model,
    input: parts,
    response_format: { type: 'video', duration: `${duration}s`, resolution: '720p', aspect_ratio: portrait(input.aspect) ? '9:16' : '16:9' },
  });
  if (failedStatuses.has(task?.status)) throw taskError(task, 'Gemini');
  const result = task?.status === 'completed' ? task : await pollTask({
    vendor: 'Gemini',
    get: () => json(request, `${endpoint}/${requireId(task?.id, 'Gemini')}`, interactionHeaders),
    state: response => response.status,
    value: response => response,
  });
  const output = geminiOutput(result, 'video');
  const url = output?.data ? `data:${output.mime_type || 'video/mp4'};base64,${output.data}` : output?.uri;
  return mediaResult(url, 'video', duration);
}

async function seedreamImage({ model, prompt, input, request, base, headers }) {
  const size = portrait(input.aspect) ? '1440x2560' : input.aspect === '1:1' ? '2048x2048' : '2560x1440';
  const result = await json(request, `${base}/images/generations`, headers, { model, prompt, size, response_format: 'url' });
  return imageResult(result?.data?.[0]);
}

async function seedanceVideo({ model, prompt, input, request, base, headers }) {
  const seconds = durationWithin(input.duration, 4, 12);
  const content = [{ type: 'text', text: prompt }];
  if (input.imageUrl) content.push({ type: 'image_url', image_url: { url: input.imageUrl }, role: 'first_frame' });
  const tasksURL = `${base}/contents/generations/tasks`;
  const task = await json(request, tasksURL, headers, {
    model, content, ratio: input.aspect || '16:9', resolution: '720p', duration: seconds,
  });
  return pollTask({
    vendor: '火山方舟',
    get: () => json(request, `${tasksURL}/${requireId(task?.id, '火山方舟')}`, headers),
    state: response => response.status,
    value: response => mediaResult(response.content?.video_url, 'video', response.duration || seconds),
  });
}

async function dashscopeImage({ model, prompt, input, request, base, headers }) {
  const size = portrait(input.aspect) ? '720*1280' : input.aspect === '1:1' ? '1024*1024' : '1280*720';
  const result = await json(request, `${base}/api/v1/services/aigc/multimodal-generation/generation`, headers, {
    model,
    input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
    parameters: { size, n: 1, prompt_extend: true },
  });
  const content = result?.output?.choices?.[0]?.message?.content || [];
  return mediaResult(content.find(item => item.image)?.image, 'image');
}

async function dashscopeVideo({ model, prompt, input, request, base, headers }) {
  const videoInput = { prompt };
  const isTextModel = model.includes('-t2v');
  if (!isTextModel && input.imageUrl) videoInput.img_url = input.imageUrl;
  if (!isTextModel && !videoInput.img_url) throw new Error('通义万相图生视频需要先生成分镜图片');
  const requested = durationWithin(input.duration, 5, 15);
  const seconds = requested < 8 ? 5 : requested < 13 ? 10 : 15;
  const parameters = { duration: seconds, prompt_extend: true };
  if (isTextModel) parameters.size = portrait(input.aspect) ? '720*1280' : '1280*720';
  else parameters.resolution = '720P';
  const task = await json(request, `${base}/api/v1/services/aigc/video-generation/video-synthesis`, { ...headers, 'X-DashScope-Async': 'enable' }, {
    model, input: videoInput, parameters,
  });
  return pollTask({
    vendor: '通义万相',
    get: () => json(request, `${base}/api/v1/tasks/${requireId(task?.output?.task_id, '通义万相')}`, headers),
    state: response => response.output?.task_status,
    value: response => mediaResult(response.output?.video_url, 'video', seconds),
  });
}

async function runwayVideo({ model, prompt, input, request, base, headers }) {
  const image = input.imageUrl || input.imageDataUrl;
  const duration = durationWithin(input.duration, 5, 10) < 8 ? 5 : 10;
  const task = await json(request, `${base}/${image ? 'image_to_video' : 'text_to_video'}`, headers, {
    model, promptText: prompt.slice(0, 1000), ratio: portrait(input.aspect) ? '720:1280' : '1280:720', duration,
    ...(image && { promptImage: image }),
  });
  return pollTask({
    vendor: 'Runway',
    get: () => json(request, `${base}/tasks/${requireId(task?.id, 'Runway')}`, headers),
    state: response => response.status,
    value: response => mediaResult(response.output?.[0], 'video', duration),
  });
}

async function runwayImage({ model, prompt, input, request, base, headers }) {
  const ratio = portrait(input.aspect) ? '1080:1920' : input.aspect === '1:1' ? '1080:1080' : '1920:1080';
  const task = await json(request, `${base}/text_to_image`, headers, { model, promptText: prompt.slice(0, 1000), ratio });
  return pollTask({
    vendor: 'Runway',
    get: () => json(request, `${base}/tasks/${requireId(task?.id, 'Runway')}`, headers),
    state: response => response.status,
    value: response => mediaResult(response.output?.[0], 'image'),
  });
}

async function grokImage({ model, prompt, input, request, base, headers }) {
  const result = await json(request, `${base}/images/generations`, headers, { model, prompt, aspect_ratio: input.aspect, n: 1 });
  return imageResult(result?.data?.[0]);
}

async function grokVideo({ model, prompt, input, request, base, headers }) {
  const duration = durationWithin(input.duration, 3, 15);
  const task = await json(request, `${base}/videos/generations`, headers, {
    model, prompt, duration, resolution: '720p',
    ...(input.imageUrl ? { image: { url: input.imageUrl } } : { aspect_ratio: input.aspect }),
  });
  const statusURL = `${base}/videos/${requireId(task?.request_id, 'Grok')}`;
  return pollTask({
    vendor: 'Grok',
    get: () => json(request, statusURL, headers),
    state: response => response.status,
    value: response => mediaResult(response.video?.url, 'video', response.video?.duration || duration),
  });
}

async function zhipuImage({ model, prompt, input, request, base, headers }) {
  const size = portrait(input.aspect) ? '960x1728' : input.aspect === '1:1' ? '1280x1280' : '1728x960';
  const result = await json(request, `${base}/images/generations`, headers, { model, prompt, size });
  return imageResult(result?.data?.[0]);
}

async function zhipuVideo({ model, prompt, input, request, base, headers }) {
  const size = portrait(input.aspect) ? '720x1280' : input.aspect === '1:1' ? '1024x1024' : '1280x720';
  const duration = durationWithin(input.duration, 5, 10) < 8 ? 5 : 10;
  const firstFrame = remoteImage(input) || parseImageData(input)?.data;
  const task = await json(request, `${base}/videos/generations`, headers, {
    model, size, duration, prompt: [...prompt].slice(0, 512).join(''),
    ...(firstFrame && { image_url: [firstFrame] }),
  });
  if (failedStatuses.has(String(task?.task_status).toLowerCase())) throw taskError(task, '智谱');
  const endpoint = `${base}/async-result/${requireId(task?.id, '智谱')}`;
  return pollTask({
    vendor: '智谱',
    get: () => json(request, endpoint, headers),
    state: response => response.task_status,
    value: response => mediaResult(response.video_result?.[0]?.url, 'video', duration),
  });
}

function falQueueURL(url, base) {
  try {
    const endpoint = new URL(url);
    if (endpoint.origin === base && !endpoint.username && !endpoint.password && !endpoint.hash) return endpoint.href;
  } catch {
    // A malformed queue response cannot be queried safely.
  }
  throw new Error('fal 未返回有效的队列查询地址');
}

async function falRequest({ model, request, base, headers }, body) {
  if (!/^[\w-]+\/[\w.-]+(?:\/[\w.-]+)*$/.test(model) || model.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('fal 模型 ID 应采用命名空间/模型/版本的格式');
  }
  const task = await json(request, `${base}/${model}`, headers, body);
  const statusURL = falQueueURL(task?.status_url, base);
  const responseURL = falQueueURL(task?.response_url, base);
  return pollTask({
    vendor: 'fal',
    get: () => json(request, statusURL, headers),
    state: response => response.status,
    value: () => json(request, responseURL, headers),
  });
}

async function falImage(context) {
  const { model, prompt, input } = context;
  const body = { prompt };
  if (model.includes('/flux')) {
    const frame = portrait(input.aspect) ? 'portrait_16_9' : input.aspect === '1:1' ? 'square_hd' : 'landscape_16_9';
    body.image_size = frame;
    body.num_images = 1;
  }
  const result = await falRequest(context, body);
  return imageResult(result?.images?.[0] || result?.image);
}

async function falVideo(context) {
  const { model, prompt, input } = context;
  const image = input.imageUrl || input.imageDataUrl;
  const isTextToVideo = model.endsWith('/text-to-video');
  if (!image && !isTextToVideo) throw new Error('fal 图生视频需要先生成分镜图片');
  const body = { prompt };
  let duration;
  if (model.includes('/kling-video/')) {
    const requested = durationWithin(input.duration, 3, 15);
    duration = model.includes('/v3/') ? requested : requested < 8 ? 5 : 10;
    body.duration = String(duration);
    if (!isTextToVideo) body[model.includes('/v3/') ? 'start_image_url' : 'image_url'] = image;
  } else if (model.includes('/minimax/hailuo-2.3/')) {
    duration = durationWithin(input.duration, 6, 10, 6) < 8 ? 6 : 10;
    body.duration = String(duration);
    if (!isTextToVideo) body.image_url = image;
  } else if (model.includes('/pixverse/')) {
    const requested = durationWithin(input.duration, 5, 10);
    duration = requested < 7 ? 5 : requested < 9 ? 8 : 10;
    body.duration = String(duration);
    if (!isTextToVideo) body.image_url = image;
  } else if (!isTextToVideo) {
    body.image_url = image;
  }
  const result = await falRequest(context, body);
  return mediaResult(result?.video?.url || result?.videos?.[0]?.url, 'video', result?.video?.duration || duration);
}

function planProvider(id, name, key, base, model, chatOptions) {
  return { id, name, key, base, defaults: { plan: model }, methods: { plan: chatCompletion }, chatOptions };
}

const providers = [
  {
    id: 'agnes', name: 'Agnes AI', key: 'AGNES_API_KEY', base: 'https://apihub.agnes-ai.com/v1', baseEnv: 'AGNES_BASE_URL',
    defaults: { plan: DEFAULT_MODELS.plan.model, image: DEFAULT_MODELS.image.model, video: DEFAULT_MODELS.video.model },
    methods: { plan: chatCompletion, image: agnesImage, video: agnesVideo },
    chatOptions: { max_tokens: 16_384 },
  },
  {
    id: 'openai', name: 'OpenAI', key: 'OPENAI_API_KEY', base: 'https://api.openai.com/v1',
    defaults: { plan: 'gpt-6.1-terra', image: 'gpt-image-2.5-flare' }, methods: { plan: chatCompletion, image: openaiImage },
    chatOptions: { max_completion_tokens: 16_384, response_format: { type: 'json_object' } },
  },
  {
    id: 'anthropic', name: 'Anthropic · Claude', key: 'ANTHROPIC_API_KEY', base: 'https://api.anthropic.com/v1',
    auth: key => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    defaults: { plan: 'claude-sonnet-5-5' }, methods: { plan: anthropicPlan },
  },
  {
    id: 'gemini', name: 'Google · Gemini', key: 'GEMINI_API_KEY', base: 'https://generativelanguage.googleapis.com/v1beta',
    auth: key => ({ 'x-goog-api-key': key }),
    defaults: { plan: 'gemini-3.8-flash', image: 'gemini-3.1-flash-image', video: 'gemini-omni-1.2-flash' },
    methods: { plan: geminiPlan, image: geminiImage, video: geminiVideo },
  },
  planProvider('deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY', 'https://api.deepseek.com', 'deepseek-flash', { response_format: { type: 'json_object' }, max_tokens: 8192 }),
  planProvider('moonshot', '月之暗面 · Kimi', 'MOONSHOT_API_KEY', 'https://api.moonshot.cn/v1', 'kimi-k3.1-pro', { max_tokens: 16_384 }),
  {
    id: 'dashscope', name: '阿里云 · 通义千问 / 万相', key: 'DASHSCOPE_API_KEY', base: 'https://dashscope.aliyuncs.com', baseEnv: 'DASHSCOPE_BASE_URL',
    defaults: { plan: 'qwen-flash', image: 'qwen-image-2.0', video: 'wan2.6-i2v-flash' },
    methods: {
      plan: context => chatCompletion({ ...context, base: `${context.base}/compatible-mode/v1` }),
      image: dashscopeImage,
      video: dashscopeVideo,
    },
    chatOptions: { max_tokens: 16_384 },
  },
  {
    id: 'ark', name: '火山方舟 · 豆包 / Seedream / Seedance', key: 'ARK_API_KEY', base: 'https://ark.cn-beijing.volces.com/api/v3', baseEnv: 'ARK_BASE_URL',
    defaults: { plan: 'doubao-seed-2-0-mini-260428', image: 'doubao-seedream-5-0-260128', video: 'doubao-seedance-2-5-260628' },
    methods: { plan: chatCompletion, image: seedreamImage, video: seedanceVideo },
  },
  {
    id: 'zhipu', name: '智谱 · GLM / CogVideoX', key: 'ZHIPU_API_KEY', base: 'https://open.bigmodel.cn/api/paas/v4', baseEnv: 'ZHIPU_BASE_URL',
    defaults: { plan: 'glm-5.4', image: 'glm-image', video: 'cogvideox-3' },
    methods: { plan: chatCompletion, image: zhipuImage, video: zhipuVideo },
  },
  {
    id: 'runway', name: 'Runway', key: 'RUNWAYML_API_SECRET', base: 'https://api.dev.runwayml.com/v1',
    auth: key => ({ Authorization: `Bearer ${key}`, 'X-Runway-Version': '2024-11-06' }),
    defaults: { image: 'gen4_image', video: 'seedance2_5' }, methods: { image: runwayImage, video: runwayVideo },
  },
  {
    id: 'xai', name: 'xAI · Grok', key: 'XAI_API_KEY', base: 'https://api.x.ai/v1',
    defaults: { plan: 'grok-4.7', image: 'grok-imagine-image-2.0', video: 'grok-imagine-video-1.5' },
    methods: { plan: chatCompletion, image: grokImage, video: grokVideo },
  },
  {
    id: 'fal', name: 'fal · FLUX / 可灵 / 海螺 / PixVerse', key: 'FAL_KEY', base: 'https://queue.fal.run',
    auth: key => ({ Authorization: `Key ${key}` }),
    defaults: { image: 'fal-ai/flux/schnell', video: 'fal-ai/kling-video/v3/standard/image-to-video' },
    methods: { image: falImage, video: falVideo },
  },
  {
    id: 'compatible', name: '自定义 · OpenAI 兼容网关', key: 'OPENAI_COMPATIBLE_API_KEY', baseEnv: 'OPENAI_COMPATIBLE_BASE_URL', optionalKey: true,
    defaults: { plan: '', image: '', video: '' }, methods: { plan: chatCompletion, image: openaiImage, video: compatibleVideo },
  },
];

export function listProviders() {
  return providers.map(({ id, name, key, baseEnv, base, optionalKey, defaults, methods }) => ({
    id, name, types: Object.keys(methods), defaults: { ...defaults },
    configured: Boolean((optionalKey || envValue(key)) && (base || envValue(baseEnv))),
    keyEnv: key, baseEnv,
  }));
}

export async function generate({ type, provider, model, prompt, input = {}, request }) {
  const selected = DEFAULT_MODELS[type];
  if (!selected) throw new Error(`未知生成类型：${type}`);
  const config = providers.find(item => item.id === (provider || selected.provider));
  if (!config || !Object.hasOwn(config.methods, type)) throw new Error('此渠道不支持当前节点类型');
  const key = envValue(config.key);
  if (!key && !config.optionalKey) throw new Error(`请在 .env 中填写 ${config.key} 并重启本地服务`);
  const chosenModel = stringValue(model) || config.defaults[type];
  if (!chosenModel || chosenModel.length > 256) throw new Error('请填写有效的模型 ID');
  const headers = config.auth ? config.auth(key) : key ? { Authorization: `Bearer ${key}` } : {};
  return config.methods[type]({
    model: chosenModel, prompt: stringValue(prompt),
    input: { ...input, aspect: ratios.has(input.aspect) ? input.aspect : '16:9' },
    request, headers, base: baseURL(config), config,
  });
}
