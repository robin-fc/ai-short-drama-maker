import { setTimeout as wait } from 'node:timers/promises';
import { STORYBOARD_SYSTEM } from './storyboard.mjs';
import { planScreenplay, PlanningOutputError, PLANNING_STAGES } from './planning.mjs';
import { comfyVideo, H3_MODEL } from './comfyui.mjs';

export const DEFAULT_MODELS = Object.freeze({
  plan: Object.freeze({ provider: 'agnes', model: 'agnes-3.0-flash' }),
  image: Object.freeze({ provider: 'agnes', model: 'agnes-image-2.5-flash' }),
  video: Object.freeze({ provider: 'comfyui', model: H3_MODEL }),
});

export function supportsImageReferences(provider, model) {
  return provider === DEFAULT_MODELS.image.provider && model === DEFAULT_MODELS.image.model;
}

const SCRIPT_OPTIMIZATION_SYSTEM = [
  '你是短剧编剧助手。结合当前剧本、可用的拟稿和对话，按用户要求讨论或修改剧本。',
  '讨论、分析或需要澄清时只回答问题。改写时说明改了什么。',
  '延续拟稿修改时，以提供的最近拟稿为起点；用户要求从原稿开始时，使用项目剧本。',
  '保留未要求修改的剧情、人物、分集、场次、段落和原稿语言，除非用户明确提出改动。',
  '只输出 JSON 对象，reply 是必填的简短回复或改动说明。',
  '局部改写优先返回 base（"script" 表示项目剧本，"draft" 表示最近拟稿）和 edits 数组。每项包含 original 与 replacement 两个字符串。original 必须逐字复制底稿中唯一出现的连续片段，各片段不得重叠。删除片段时 replacement 为 ""。',
  '需要重写全文时返回完整 script，省略 edits。仅讨论时将 script 设为 null 并省略 edits。',
  '不要在 script 中添加说明、外层代码围栏或未修改部分的省略标记。',
].join('\n');

const ratios = new Set(['1:1', '4:3', '3:4', '16:9', '9:16', '21:9']);
const pendingFor = 20 * 60_000;
const failedStatuses = new Set(['fail', 'failed', 'error', 'canceled', 'cancelled', 'expired', 'unknown', 'aborted', 'rejected', 'deleted', 'incomplete', 'violation']);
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

function scriptOptimizationMessages({ title, script, draft, turns = [], message }) {
  const context = JSON.stringify({ title, script, ...(draft && { draft }) });
  return [...turns, { message }].flatMap((turn, index) => [
    { role: 'user', content: index === 0 ? `以下 JSON 是当前项目剧本的资料，draft 若存在则为最近拟稿。\n${context}\n\n用户请求：${turn.message}` : turn.message },
    ...(turn.reply ? [{ role: 'assistant', content: turn.reply }] : []),
  ]);
}

function parseTextObject(content, message, { sceneArray = false } = {}) {
  if (Array.isArray(content)) content = content.map(part => typeof part?.text === 'string' ? part.text : '').join('');
  const formatted = typeof content === 'string' ? content.trim() : '';
  let direct;
  try { direct = JSON.parse(formatted); } catch { /* Try wrapped JSON below. */ }
  if (direct !== undefined) {
    if (sceneArray && Array.isArray(direct)) return { shots: direct };
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
    throw new Error(message);
  }
  const candidates = [];
  // Models may put examples before the final object. Keep complete outer objects
  // separate; braces and escaped quotes inside JSON strings do not end an object.
  for (let start = 0; start < formatted.length; start++) {
    if (!['{', '['].includes(formatted[start])) continue;
    const stack = [];
    let quoted = false, escaped = false;
    for (let end = start; end < formatted.length; end++) {
      const char = formatted[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') stack.push(char);
      else if (char === '}' || char === ']') {
        const opening = stack.pop();
        if ((char === '}' && opening !== '{') || (char === ']' && opening !== '[')) {
          start = end;
          break;
        }
        if (!stack.length) {
          candidates.push(formatted.slice(start, end + 1));
          start = end;
          break;
        }
      }
      // Never salvage a nested object from a truncated outer result.
      if (end === formatted.length - 1) throw new Error(message);
    }
  }
  for (const candidate of candidates.reverse()) {
    try {
      const parsed = JSON.parse(candidate);
      if (sceneArray && Array.isArray(parsed)) return { shots: parsed };
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // The fallback handles responses wrapped in prose or a code block.
    }
  }
  throw new Error(message);
}

function applyScriptEdits(source, edits) {
  if (typeof source !== 'string' || !Array.isArray(edits) || !edits.length) {
    throw new Error('文本模型返回的局部改稿缺少底稿或修改内容。');
  }
  const replacements = edits.map((edit) => {
    const { original, replacement } = edit ?? {};
    if (typeof original !== 'string' || !original.trim() || typeof replacement !== 'string') {
      throw new Error('文本模型返回了无效的局部修改。');
    }
    const start = source.indexOf(original);
    if (start < 0 || source.indexOf(original, start + 1) >= 0) {
      throw new Error('局部修改无法在底稿中唯一定位，请指定场景后重试。');
    }
    return { start, end: start + original.length, replacement };
  }).sort((a, b) => a.start - b.start);

  const parts = [];
  let cursor = 0;
  for (const { start, end, replacement } of replacements) {
    if (start < cursor) throw new Error('文本模型返回的局部修改相互重叠，请重试。');
    parts.push(source.slice(cursor, start), replacement);
    cursor = end;
  }
  parts.push(source.slice(cursor));
  const revised = parts.join('').trim();
  if (!revised) throw new Error('局部修改后的剧本为空，请重试。');
  return revised;
}

function parseScriptOptimization(content, { script, draft }) {
  const parsed = parseTextObject(content, '文本模型未返回可解析的剧本优化结果，请检查调用记录并重试。');
  const reply = stringValue(parsed.reply);
  if (!reply || (parsed.script != null && typeof parsed.script !== 'string')) throw new Error('文本模型返回的剧本优化结果无效。');
  if (parsed.edits != null) {
    if (parsed.script || !['script', 'draft'].includes(parsed.base)) {
      throw new Error('文本模型返回的局部改稿格式无效。');
    }
    return { reply, script: applyScriptEdits(parsed.base === 'draft' ? draft : script, parsed.edits) };
  }
  return { reply, script: stringValue(parsed.script) || undefined };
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

export function retryAfterMs(error) {
  const value = error?.retryAfter ?? error?.cause?.retryAfter;
  if (value == null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), 60_000);
  return undefined;
}

export function classifyProviderError(error) {
  const status = Number(error?.status ?? error?.cause?.status) || 0;
  const code = String(error?.providerCode ?? error?.cause?.providerCode ?? '').toLowerCase();
  const message = String(error?.message || '');
  const detail = `${code} ${message}`;
  if (/(content[_\s-]*policy[_\s-]*violation|content[_\s-]*filter|responsible[_\s-]*ai[_\s-]*policy[_\s-]*violation|safety[_\s-]*(violation|blocked)|内容审核未通过|内容政策违规)/i.test(detail)) {
    return { kind: 'content_policy', retryable: false };
  }
  if (error?.retryable === false) return { kind: 'unknown', retryable: false };
  if (status === 402 || /(insufficient[_\s-]*quota|quota[_\s-]*(exceed|exhausted|limit)|insufficient[_\s-]*(balance|credit)|balance[_\s-]*insufficient|billing|payment[_\s-]*required|额度不足|余额不足|欠费|额度已用尽|额度用完)/i.test(detail)) {
    return { kind: 'quota', retryable: false };
  }
  if (status === 401 || (status === 403 && /(unauthor|invalid[_\s-]*key|api[_\s-]*key|forbidden|permission|鉴权|认证|密钥|无权限)/i.test(detail))) {
    return { kind: 'auth', retryable: false };
  }
  if (status === 429 || /(rate[_\s-]*limit|too[_\s-]*many[_\s-]*requests|限流|请求过于频繁|频率限制)/i.test(detail)) {
    return { kind: 'rate_limit', retryable: true };
  }
  if (status === 408 || status >= 500 || /(timeout|timed[_\s-]*out|econnreset|socket hang up|network|fetch failed|连接超时|服务不可用)/i.test(detail)) {
    return { kind: 'transient', retryable: true };
  }
  return { kind: 'unknown', retryable: false };
}

export async function pollTask({ vendor, get, state, value, interval = 3 * 60_000, maxInterval = interval, timeout = pendingFor, sleep = wait }) {
  const deadline = Date.now() + timeout;
  let delay = Math.min(interval, maxInterval);
  while (Date.now() < deadline) {
    let response;
    try {
      response = await get();
    } catch (error) {
      if (!retryableQuery(error)) throw error;
      const pause = Math.min(Math.max(retryAfterMs(error) ?? delay, interval), Math.max(0, deadline - Date.now()));
      if (pause > 0) await sleep(pause);
      delay = Math.min(Math.ceil(delay * 2), Math.max(interval, 60_000));
      continue;
    }
    const taskStatus = response && typeof response === 'object' && !Array.isArray(response) ? state(response) : undefined;
    if (typeof taskStatus !== 'string' || !taskStatus.trim()) {
      throw new Error(`${vendor} 的任务查询响应缺少有效状态，请检查模型调用记录`);
    }
    const status = taskStatus.trim().toLowerCase();
    if (successfulStatuses.has(status)) return value(response);
    if (failedStatuses.has(status)) throw taskError(response, vendor);
    // 默认每三分钟查询一次；自定义间隔时仍保留逐步退避。
    const pause = Math.min(delay, Math.max(0, deadline - Date.now()));
    if (pause > 0) await sleep(pause);
    delay = Math.min(Math.ceil(delay * 1.5), maxInterval);
  }
  throw new Error(`${vendor} 的任务仍未完成，请在调用记录查看上游任务 ID`);
}

async function chatCompletion({ model, textTask, request, base, headers, config }) {
  const body = {
    model,
    messages: [
      { role: config.id === 'openai' ? 'developer' : 'system', content: textTask.system },
      ...textTask.messages,
    ],
    ...config.chatOptions,
  };
  return completeTextJson(textTask, async messages => {
    const next = { ...body, messages: [{ ...body.messages[0], content: textSystem(textTask, messages) }, ...messages] };
    // JSON mode requires a fresh root object, which conflicts with a suffix.
    if (messages !== textTask.messages) delete next.response_format;
    const result = await json(request, `${base}/chat/completions`, headers, next);
    return { content: result?.choices?.[0]?.message?.content, limited: result?.choices?.[0]?.finish_reason === 'length' };
  });
}

function responseText(content) {
  return typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('') : '';
}

function textSystem(task, messages) {
  return messages === task.messages ? task.system : `${task.system}\n当前请求是上条 JSON 的后缀续传。上述“返回 JSON 对象”要求由多次回复拼接后满足；本次只返回尚缺的原始字符后缀，不返回新的对象、代码围栏或解释，不重复已输出字符。`;
}

function unfinishedObject(content) {
  // Follow outer values just as parseTextObject does. A prose preamble or an
  // earlier complete example must not hide the final unfinished root object.
  for (let start = 0; start < content.length; start++) {
    if (!['{', '['].includes(content[start])) continue;
    const stack = [];
    let quoted = false, escaped = false;
    for (let end = start; end < content.length; end++) {
      const char = content[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') stack.push(char);
      else if (char === '}' || char === ']') {
        if (stack.pop() !== (char === '}' ? '{' : '[')) return false;
        if (!stack.length) { start = end; break; }
      }
      if (end === content.length - 1) return /^\{\s*(?:"|$)/u.test(content.slice(start));
    }
  }
  return false;
}

async function completeTextJson(task, send) {
  let messages = task.messages, content = '', previous = '';
  let limited = false;
  for (let attempt = 0; ; attempt++) {
    const response = await send(messages);
    const chunk = responseText(response.content);
    // Some gateways resend the accumulated prefix instead of only the suffix.
    if (attempt && (!chunk || chunk === previous || chunk === content)) break;
    content = attempt && chunk.startsWith(content) ? chunk : content + chunk;
    previous = chunk;
    limited = response.limited;
    if (!task.continueJson || !unfinishedObject(content)) break;
    if (attempt >= 4 || content.length >= 512_000) break;
    messages = [...task.messages, { role: 'assistant', content }, { role: 'user', content:
      '上条 JSON 对象尚未完成。请从最后一个字符之后原样续写剩余内容，只输出缺少的后缀；不要重头生成、重复前文、添加说明或代码围栏。即使停在字符串、转义或字段名中间，也要接着完成。保留全部原文内容和当前阶段结构，不得用省略、总结或提前闭合来跳过剩余内容。' }];
  }
  if (task.continueJson && (limited || unfinishedObject(content))) {
    throw new PlanningOutputError(task.outputStage, `${PLANNING_STAGES[task.outputStage]}阶段输出被截断，未取得完整有效 JSON；请检查调用记录中的输出上限与续写响应。`, content, 'truncated_json');
  }
  return task.parse(content);
}

async function agnesImage({ model, prompt, input, request, base, headers }) {
  const aspect = input.aspect || '16:9';
  const result = await json(request, `${base}/images/generations`, headers, {
    model,
    prompt,
    size: input.imageSize || '1K',
    ratio: aspect,
    extra_body: { response_format: 'url',
      ...(supportsImageReferences('agnes', model) && input.referenceImages?.length && { image: input.referenceImages }) },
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
    ...(imageUrl ? { first_frame: imageUrl } : { aspect_ratio: input.aspect }),
  });
  if (task?.status === 'failed') throw taskError(task, 'Agnes');
  if (task?.url) return mediaResult(task.url, 'video', task.seconds || seconds);
  if (!task?.video_id) throw new Error('Agnes 未返回 video_id');
  const statusURL = new URL('/agnesapi', base);
  statusURL.search = new URLSearchParams({ video_id: task.video_id, model_name: model }).toString();
  return pollTask({
    vendor: 'Agnes',
    ...(textOnly && { timeout: 60 * 60_000 }),
    get: () => json(request, statusURL.href, headers),
    state: response => response.status,
    value: response => mediaResult(response.url, 'video', response.seconds || seconds),
  });
}

async function grsaiVideo({ model, prompt, input, request, base, headers }) {
  const vendor = 'Grsai';
  const firstFrame = remoteImage(input) || parseImageData(input)?.data;
  if (input.imageUrl && !firstFrame) throw new Error('Grsai 无法读取首帧图片，请重新生成分镜图');
  const isMinimaxH3 = model === 'minimax-h3';
  const duration = isMinimaxH3 ? durationWithin(input.duration, 1, 15) : durationWithin(input.duration, 4, 12);
  const aspectRatio = isMinimaxH3 ? (portrait(input.aspect) ? 'portrait' : 'landscape') : input.aspect;
  const resolution = isMinimaxH3 ? '480p' : '720p';
  const task = await json(request, `${base}/v1/api/generate`, headers, {
    model, prompt, duration, aspectRatio, resolution, replyType: 'async',
    ...(firstFrame && (isMinimaxH3 ? { images: [firstFrame] } : { firstFrame })),
  });
  const status = String(task?.status).toLowerCase();
  if (failedStatuses.has(status) || task?.error) throw taskError(task, vendor);
  const value = response => mediaResult(response.results?.[0]?.url, 'video', response.usage?.duration || duration);
  if (successfulStatuses.has(status)) return value(task);
  const id = requireId(task?.id, vendor);
  return pollTask({
    vendor,
    get: () => json(request, `${base}/v1/api/result?id=${id}`, headers),
    state: response => response.status,
    value,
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

async function anthropicPlan({ model, textTask, request, base, headers }) {
  return completeTextJson(textTask, async messages => {
    const result = await json(request, `${base}/messages`, headers, {
      model,
      max_tokens: 16_384,
      system: textSystem(textTask, messages),
      messages,
    });
    return { content: Array.isArray(result?.content) ? result.content.filter(part => part?.type === 'text') : undefined, limited: result?.stop_reason === 'max_tokens' };
  });
}

async function geminiPlan({ model, textTask, request, base, headers }) {
  return completeTextJson(textTask, async messages => {
    const result = await json(request, `${base}/models/${encodeURIComponent(model)}:generateContent`, headers, {
      systemInstruction: { parts: [{ text: textSystem(textTask, messages) }] },
      contents: messages.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : role, parts: [{ text: content }] })),
      generationConfig: messages === textTask.messages ? { responseMimeType: 'application/json' } : {},
    });
    const parts = result?.candidates?.[0]?.content?.parts;
    return { content: Array.isArray(parts) ? parts.filter(part => part && !part.thought) : undefined, limited: result?.candidates?.[0]?.finishReason === 'MAX_TOKENS' };
  });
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

const agnesEndpoints = [
  { label: '国际站', url: 'https://apihub.agnes-ai.com/v1' },
  { label: '国内站', url: 'https://api.agnes-ai.cn/v1' },
];

const grsaiEndpoints = [
  { label: '国内节点', url: 'https://grsai.dakka.com.cn' },
  { label: '全球节点', url: 'https://grsaiapi.com' },
];

const providers = [
  {
    id: 'comfyui', name: '本地 ComfyUI · MiniMax H3 / Wan2.2', optionalKey: true,
    base: 'http://127.0.0.1:8188', baseEnv: 'COMFYUI_BASE_URL',
    defaults: { video: H3_MODEL }, methods: { video: comfyVideo },
  },
  {
    id: 'agnes', name: 'Agnes AI', key: 'AGNES_API_KEY', base: agnesEndpoints[0].url, baseEnv: 'AGNES_BASE_URL', endpoints: agnesEndpoints,
    defaults: { plan: DEFAULT_MODELS.plan.model, image: DEFAULT_MODELS.image.model, video: 'agnes-video-2.5' },
    methods: { plan: chatCompletion, image: agnesImage, video: agnesVideo },
    chatOptions: { max_tokens: 16_384, response_format: { type: 'json_object' } },
  },
  {
    id: 'grsai', name: 'Grsai · 备用视频', key: 'GRSAI_API_KEY',
    base: grsaiEndpoints[0].url, baseEnv: 'GRSAI_BASE_URL', endpoints: grsaiEndpoints,
    defaults: { video: 'wan-3.0' }, methods: { video: grsaiVideo },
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
  return providers.map(({ id, name, key, baseEnv, base, optionalKey, defaults, methods, endpoints }) => ({
    id, name, types: Object.keys(methods), defaults: { ...defaults },
    configured: Boolean((optionalKey || envValue(key)) && (base || envValue(baseEnv))),
    keyEnv: key, baseEnv,
    ...(endpoints && { endpoints, endpoint: endpoints.find(({ url }) => url === (envValue(baseEnv) || base).replace(/\/+$/, ''))?.url }),
  }));
}

export async function generate({ type, provider, model, prompt, input = {}, request, onPlanningUpdate }) {
  const optimization = type === 'script-optimization';
  const modelType = optimization ? 'plan' : type;
  const selected = DEFAULT_MODELS[modelType];
  if (!selected) throw new Error(`未知生成类型：${type}`);
  const config = providers.find(item => item.id === (provider || selected.provider));
  if (!config || !Object.hasOwn(config.methods, modelType)) throw new Error('此渠道不支持当前节点类型');
  const key = envValue(config.key);
  if (!key && !config.optionalKey) throw new Error(`请在 .env 中填写 ${config.key} 并重启本地服务`);
  const chosenModel = stringValue(model) || config.defaults[modelType];
  if (!chosenModel || chosenModel.length > 256) throw new Error('请填写有效的模型 ID');
  if (type === 'video' && input.requireFirstFrame && (!input.imageUrl
    || (config.id === 'agnes' && chosenModel === 'agnes-video-3.0-preview')
    || (config.id === 'dashscope' && chosenModel.includes('-t2v'))
    || (config.id === 'fal' && chosenModel.endsWith('/text-to-video')))) {
    throw new Error('此分镜视频需要使用分镜图作为首帧，请选择图生视频模型并确认分镜图可用。');
  }
  const headers = config.auth ? config.auth(key) : key ? { Authorization: `Bearer ${key}` } : {};
  const context = { model: chosenModel, prompt: stringValue(prompt),
    input: { ...input, aspect: ratios.has(input.aspect) ? input.aspect : '16:9' }, request, headers, base: baseURL(config), config };
  if (modelType === 'plan' && !optimization) {
    return planScreenplay({ input, prompt: context.prompt, provider: config.id, model: chosenModel, onUpdate: onPlanningUpdate,
      complete: (stage, system, content) => config.methods.plan({ ...context,
        textTask: { system: system || STORYBOARD_SYSTEM, messages: [{ role: 'user', content }], continueJson: true, outputStage: stage === 'verification' ? 'review' : stage,
          parse: value => {
            const outputStage = stage === 'verification' ? 'review' : stage;
            const message = `${stage === 'verification' ? '校验复核' : PLANNING_STAGES[stage]}（${stage}）阶段未返回有效 JSON，请检查调用记录。`;
            try { return parseTextObject(value, message, { sceneArray: stage === 'storyboard' && JSON.parse(content).storyboardTask === 'scene' }); }
            catch { throw new PlanningOutputError(outputStage, message, value, 'invalid_json'); }
          } } }),
    });
  }
  if (optimization) context.textTask = { system: SCRIPT_OPTIMIZATION_SYSTEM, messages: scriptOptimizationMessages(context.input),
    parse: content => parseScriptOptimization(content, context.input) };
  return config.methods[modelType](context);
}
