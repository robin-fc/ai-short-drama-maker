import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listProviders } from './providers.mjs';
import { localComfy } from './local-comfy.mjs';
import { AppError, openWorkflow } from './workflow.mjs';
import { exportDraft, findJianyingDraftRoot, openDraftFolder, openJianying } from './jianying.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const webRoot = path.join(root, 'web');
const types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.zip': 'application/zip' };

function json(response, data, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function body(request, limit = 512000) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) throw new AppError(415, '请求需要 JSON 格式。');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new AppError(413, '内容过长。');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new AppError(400, '请求内容无效。'); }
}

function safeFile(folder, filename) {
  const full = path.resolve(folder, filename);
  if (!full.startsWith(`${path.resolve(folder)}${path.sep}`)) throw new AppError(404, '没有找到文件。');
  return full;
}

async function serve(request, response, file) {
  const size = (await stat(file).catch(() => null))?.size;
  if (size === undefined) throw new AppError(404, '没有找到文件。');
  const extension = path.extname(file);
  const type = types[extension];
  if (!type) throw new AppError(404, '没有找到文件。');
  const headers = { 'content-type': type, 'content-length': size, 'cache-control': /\.(jpg|mp4|png|webm|webp)$/.test(extension) ? 'private, max-age=3600' : 'no-cache' };
  if (extension === '.zip') headers['content-disposition'] = `attachment; filename="${path.basename(file)}"`;
  let range;
  if (extension === '.mp4' || extension === '.webm') {
    headers['accept-ranges'] = 'bytes';
    if (request.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
      if (match && (match[1] || match[2])) {
        const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
        if (start < size && end >= start) range = { start, end };
      }
      if (!range) {
        response.writeHead(416, { 'content-range': `bytes */${size}` });
        return response.end();
      }
      headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['content-length'] = range.end - range.start + 1;
    }
  }
  response.writeHead(range ? 206 : 200, headers);
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(file, range);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

async function draftDirectory() {
  if (process.env.JIANYING_DRAFT_ROOT) return path.resolve(process.env.JIANYING_DRAFT_ROOT);
  return findJianyingDraftRoot();
}

export async function createApp({ dataRoot = path.join(root, '.data'), workflowOptions = {}, detectDraft = draftDirectory, openEditor = openJianying, comfyService = localComfy } = {}) {
  const mediaRoot = path.join(dataRoot, 'media');
  const exportRoot = path.join(dataRoot, 'exports');
  const credentialFile = path.join(dataRoot, 'credentials.json');
  const workflow = await openWorkflow({ dataRoot, mediaRoot, ...workflowOptions });
  const credentials = await readFile(credentialFile, 'utf8').then(JSON.parse, (error) => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  });
  for (const provider of listProviders()) {
    const savedEndpoint = credentials[provider.baseEnv];
    if (credentials[provider.keyEnv] && provider.endpoints?.some(({ url }) => url === savedEndpoint)) {
      process.env[provider.baseEnv] = savedEndpoint;
      process.env[provider.keyEnv] = credentials[provider.keyEnv];
    } else if (provider.keyEnv && credentials[provider.keyEnv] && !process.env[provider.keyEnv]) {
      process.env[provider.keyEnv] = credentials[provider.keyEnv];
    }
  }
  let credentialWrite = Promise.resolve();
  const exports = new Map();
  const settings = async () => ({ providers: listProviders(), draftConfigured: Boolean(await detectDraft()),
    comfyui: await comfyService.status().catch(error => ({ running: false, managed: false, canStart: false, error: error.message })) });

  async function api(request, response, url) {
    const [, , resource, id, action, detail] = url.pathname.split('/');
    const method = request.method;
    if (resource === 'comfyui' && !id) {
      try {
        if (method === 'GET') return json(response, await comfyService.status());
        if (method === 'POST') {
          const { action: control } = await body(request);
          if (!['start', 'stop'].includes(control)) throw new AppError(400, '请选择启动或关闭本地 ComfyUI。');
          if (control === 'stop' && workflow.list().some(({ id: projectId }) => workflow.get(projectId).nodes
            .some(node => node.provider === 'comfyui' && node.status === 'running'))) {
            throw new AppError(409, '本地视频正在生成，请等待当前节点完成后再关闭 ComfyUI。');
          }
          return json(response, await comfyService[control]());
        }
      } catch (error) { throw error instanceof AppError ? error : new AppError(409, error.message); }
    }
    if (resource === 'settings' && !id) {
      if (method === 'GET') return json(response, await settings());
      if (method === 'POST') {
        const { providerId, apiKey, endpoint } = await body(request);
        const provider = listProviders().find((item) => item.id === providerId);
        if (!provider?.keyEnv || typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 4000 || /[\r\n]/.test(apiKey)) {
          throw new AppError(400, '请选择渠道并填写有效的 API Key。');
        }
        if (endpoint && !provider.endpoints?.some(({ url }) => url === endpoint)) {
          throw new AppError(400, '请选择支持的 API 站点。');
        }
        const save = credentialWrite.then(async () => {
          const next = { ...credentials, [provider.keyEnv]: apiKey.trim() };
          if (endpoint) next[provider.baseEnv] = endpoint;
          const temp = `${credentialFile}.tmp`;
          await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
          await rename(temp, credentialFile);
          Object.assign(credentials, next);
          if (endpoint) process.env[provider.baseEnv] = endpoint;
          process.env[provider.keyEnv] = next[provider.keyEnv];
        });
        credentialWrite = save.catch(() => {});
        await save;
        return json(response, await settings());
      }
    }
    if (resource === 'projects') {
      if (!id && method === 'GET') return json(response, workflow.list());
      if (!id && method === 'POST') return json(response, await workflow.create(await body(request)), 201);
      if (id && !action && method === 'GET') return json(response, workflow.get(id));
      if (id && !action && method === 'PATCH') return json(response, await workflow.edit(id, await body(request)));
      if (id && !action && method === 'DELETE') return json(response, await workflow.deleteProject(id));
      if (id && action === 'canvas' && method === 'POST') return json(response, await workflow.canvasCommand(id, await body(request)));
      if (id && action === 'script-optimization' && method === 'POST') {
        if (!detail) return json(response, await workflow.optimizeScript(id, await body(request)));
        if (detail === 'apply') return json(response, await workflow.applyScriptOptimization(id, await body(request)));
      }
      if (id && action === 'visual-assets' && detail && method === 'PATCH') return json(response, await workflow.editVisualAsset(id, detail, await body(request, 15_000_000)));
      if (id && action === 'nodes' && detail && method === 'PATCH') return json(response, await workflow.editNode(id, detail, await body(request)));
      if (id && action === 'nodes' && detail && method === 'DELETE') return json(response, await workflow.deleteNode(id, detail));
      if (id && action === 'scenes' && detail && method === 'POST') return json(response, await workflow.addScene(id, detail, await body(request)), 201);
      if (id && action === 'control' && method === 'POST') return json(response, await workflow.control(id, await body(request)));
      if (id && action === 'logs' && method === 'GET') {
        workflow.get(id);
        if (!detail) return json(response, workflow.logs(id, url.searchParams.get('node')));
        const log = workflow.log(id, detail);
        if (!log) throw new AppError(404, '没有找到该调用记录。');
        return json(response, log);
      }
      if (id && action === 'export' && method === 'POST') {
        const { episodeId, native } = await body(request);
        const project = workflow.get(id);
        if (episodeId && !project.episodes.some((episode) => episode.id === episodeId)) throw new AppError(404, '没有找到这一集。');
        if (!project.nodes.some((node) => node.type === 'video' && node.status === 'done' && (!episodeId || episodeId === node.episodeId))) {
          throw new AppError(409, '请先生成至少一个可用视频。');
        }
        const draftRoot = native ? await detectDraft() : undefined;
        const result = await exportDraft({ project, episodeId, draftRoot, exportRoot, mediaRoot, demoRoot: path.join(webRoot, 'assets'), publicOrigin: url.origin });
        if (result.draftCreated) {
          const key = path.basename(result.downloadPath);
          exports.set(key, result.path);
          result.openKey = key;
          if (native && result.indexRegistered) {
            try { await openEditor(process.env.JIANYING_EXE); result.opened = true; }
            catch { result.warnings.push('草稿已创建，启动剪映失败。可以在剪映首页中打开。'); }
          }
        } else if (native && !draftRoot) result.warnings.push('设置 JIANYING_DRAFT_ROOT 后，可在这里创建剪映草稿。');
        return json(response, result);
      }
      if (id && action === 'open-export' && method === 'POST') {
        const { key } = await body(request);
        if (!exports.has(key)) throw new AppError(404, '该本地草稿已不在当前会话中。');
        await openDraftFolder(exports.get(key));
        return json(response, { opened: true });
      }
    }
    throw new AppError(404, '没有找到该功能。');
  }

  await mkdir(dataRoot, { recursive: true });
  const server = createServer(async (request, response) => {
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(request.headers.host ?? '')) throw new AppError(403, '工作台仅在本机使用。');
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.host !== request.headers.host || (request.headers.origin && request.headers.origin !== url.origin) || request.headers['sec-fetch-site'] === 'cross-site') {
        throw new AppError(403, '仅接受工作台发起的请求。');
      }
      if (url.pathname.startsWith('/api/')) return await api(request, response, url);
      if (!['GET', 'HEAD'].includes(request.method)) throw new AppError(405, '请求方法不受支持。');
      if (url.pathname.startsWith('/media/')) return await serve(request, response, safeFile(mediaRoot, url.pathname.slice(7)));
      if (url.pathname.startsWith('/exports/')) return await serve(request, response, safeFile(exportRoot, url.pathname.slice(9)));
      return await serve(request, response, safeFile(webRoot, url.pathname === '/' ? 'index.html' : url.pathname.slice(1)));
    } catch (error) {
      if (response.headersSent) return response.destroy();
      if (!(error instanceof AppError)) console.error(error.message);
      json(response, { error: error instanceof AppError ? error.message : '本地服务处理失败，请查看终端。' }, error.status || 500);
    }
  });
  server.once('close', () => { void comfyService.close().catch(error => console.error(error.message)); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const app = await createApp({ dataRoot: process.env.TALEFRAME_DATA_ROOT || undefined });
  const port = Number(process.env.PORT || 4173);
  app.listen(port, '127.0.0.1', () => console.log(`TaleFrame 工作台 http://127.0.0.1:${app.address().port}`));
  let exiting = false;
  const shutdown = async () => {
    if (exiting) return;
    exiting = true;
    app.close();
    try { await localComfy.close(); }
    finally { process.exit(0); }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
