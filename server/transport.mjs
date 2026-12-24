import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import path from 'node:path';

const MEDIA_LIMIT = 150 * 1024 * 1024;
const secret = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|token|key|secret|password|signature|sig|x-goog-api-key|x-amz-signature)$/i;
const hidden = '[已隐藏]';
const privateIpv4Networks = new BlockList();
const privateIpv6Networks = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
  privateIpv4Networks.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['::ffff:0:0', 96], ['64:ff9b::', 96]]) {
  privateIpv6Networks.addSubnet(network, prefix, 'ipv6');
}

function isPrivateAddress(address, family) {
  return family === 4 ? privateIpv4Networks.check(address, 'ipv4') : privateIpv6Networks.check(address, 'ipv6');
}

function scrubUrl(value) {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    for (const key of url.searchParams.keys()) {
      if (secret.test(key) || /signature|credential|token|policy|security/i.test(key)) url.searchParams.set(key, hidden);
    }
    return url.href;
  } catch {
    return value;
  }
}

function scrub(value, depth = 0) {
  if (depth > 25) return '[嵌套过深]';
  if (typeof value === 'string') {
    if (value.startsWith('data:') || (/^[A-Za-z0-9+/=]+$/.test(value) && value.length > 2000)) return `[内联数据，${value.length} 字符]`;
    const excerpt = value.length > 80000 ? `${value.slice(0, 80000)}…[已截断]` : value;
    return excerpt.replace(/https?:\/\/[^\s"'<>]+/g, scrubUrl);
  }
  if (Array.isArray(value)) return value.slice(0, 1000).map((item) => scrub(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, secret.test(key) ? hidden : scrub(item, depth + 1)]));
  }
  return value;
}

function loggedBody(body) {
  if (body instanceof FormData) {
    return Object.fromEntries([...body.entries()].map(([key, value]) => [key,
      value instanceof Blob ? { name: value.name, type: value.type, bytes: value.size } : value]));
  }
  if (typeof body !== 'string') return body instanceof Blob ? { bytes: body.size, type: body.type } : undefined;
  try { return JSON.parse(body); } catch { return body; }
}

export function createTransport(meta, save) {
  return async (url, init = {}) => {
    const { responseType, ...options } = init;
    const start = Date.now();
    const log = { id: randomUUID(), ...meta, createdAt: new Date(start).toISOString(), status: 'pending',
      method: options.method ?? 'GET', url: scrubUrl(url), request: scrub({
        headers: Object.fromEntries(new Headers(options.headers)), body: loggedBody(options.body),
      }) };
    await save(log);
    try {
      const timeout = AbortSignal.timeout(150000);
      const response = await fetch(url, { ...options, redirect: 'error', signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout });
      log.httpStatus = response.status;
      log.requestId = response.headers.get('x-request-id') || response.headers.get('x-dashscope-request-id') || undefined;
      let payload;
      if (response.ok && responseType === 'binary') {
        payload = new Uint8Array(await response.arrayBuffer());
        log.response = { contentType: response.headers.get('content-type'), bytes: payload.byteLength };
      } else {
        const content = await response.text();
        try { payload = JSON.parse(content); } catch { payload = content; }
        log.response = scrub(payload);
        log.usage = scrub(payload?.usage || payload?.usageMetadata);
      }
      if (!response.ok) {
        const detail = payload?.error;
        const message = typeof detail === 'string' ? detail : detail?.message || payload?.message || detail?.code;
        const failure = new Error(`模型服务返回 HTTP ${response.status}${typeof message === 'string' ? ` · ${scrub(message).slice(0, 300)}` : ''}`);
        failure.retryAfter = response.headers.get('retry-after') || undefined;
        failure.providerCode = payload?.code || detail?.code;
        failure.providerParam = detail?.param;
        failure.requestId = log.requestId;
        throw failure;
      }
      log.status = 'success';
      return payload;
    } catch (error) {
      log.status = 'error';
      log.error = scrub(error.message);
      throw Object.assign(new Error(log.error, { cause: error }), { status: log.httpStatus, retryAfter: error.retryAfter,
        providerCode: error.providerCode, providerParam: error.providerParam, requestId: error.requestId || log.requestId });
    } finally {
      log.durationMs = Date.now() - start;
      await save(log);
    }
  };
}

function publicLookup(hostname, options, done) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error);
    const safe = addresses.filter(({ address, family }) => !isPrivateAddress(address, family));
    if (!safe.length) return done(new Error('模型媒体地址未解析到公开网络。'));
    if (options.all) return done(null, safe);
    done(null, safe[0].address, safe[0].family);
  });
}

function download(url, headers, depth = 0) {
  return new Promise((resolve, reject) => {
    const location = new URL(url);
    const hostname = location.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(hostname);
    if (location.protocol !== 'https:' || location.username || location.password || depth > 4 || (family && isPrivateAddress(hostname, family))) {
      return reject(new Error('模型返回了无法下载的媒体地址。'));
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    timeout.unref();
    const request = get(location, { headers, lookup: publicLookup, signal: controller.signal }, (response) => {
      response.on('error', reject);
      response.on('close', () => clearTimeout(timeout));
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        const redirect = new URL(response.headers.location, location);
        resolve(download(redirect.href, redirect.origin === location.origin ? headers : undefined, depth + 1));
        return;
      }
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > MEDIA_LIMIT) {
        response.resume();
        reject(new Error(`模型媒体下载失败（HTTP ${response.statusCode} 或媒体超过大小限制）。`));
        return;
      }
      const buffers = [];
      let length = 0;
      response.on('data', (buffer) => {
        length += buffer.length;
        if (length > MEDIA_LIMIT) response.destroy(new Error('模型媒体超过 150 MB。'));
        else buffers.push(buffer);
      });
      response.on('end', () => resolve(Buffer.concat(buffers, length)));
    });
    request.on('error', (error) => { clearTimeout(timeout); reject(error); });
  });
}

const formats = {
  image: [
    ['png', (data) => data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))],
    ['jpg', (data) => data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))],
    ['webp', (data) => data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'],
  ],
  video: [
    ['mp4', (data) => data.toString('ascii', 4, 8) === 'ftyp'],
    ['webm', (data) => data.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))],
  ],
};

export async function persistAsset(output, type, mediaRoot) {
  if (typeof output?.url !== 'string') throw new Error('模型未返回可保存的媒体。');
  const remote = /^https:\/\//.test(output.url);
  const inline = /^data:[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(output.url);
  if (!remote && !inline) throw new Error('模型返回了不支持的媒体地址。');
  if (inline && inline[1].length > MEDIA_LIMIT * 4 / 3 + 4) throw new Error('模型媒体超过 150 MB。');
  const data = remote ? await download(output.url, output.headers) : Buffer.from(inline[1], 'base64');
  const extension = formats[type].find(([, check]) => check(data))?.[0];
  if (!extension) throw new Error('模型媒体格式不受支持或文件损坏。');
  const filename = `${randomUUID()}.${extension}`;
  await mkdir(mediaRoot, { recursive: true });
  await writeFile(path.join(mediaRoot, filename), data, { flag: 'wx' });
  return { url: `/media/${filename}`, sourceUrl: remote && !output.headers ? output.url : undefined };
}

export async function imageDataUrl(url, mediaRoot) {
  const match = /^\/media\/([a-f0-9-]+\.(png|jpg|webp))$/i.exec(url);
  if (!match) return undefined;
  const file = await readFile(path.join(mediaRoot, match[1]));
  return `data:image/${match[2] === 'jpg' ? 'jpeg' : match[2]};base64,${file.toString('base64')}`;
}
