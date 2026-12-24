import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { comfyVideo, wanWorkflow, h3Workflow, H3_FILES, H3_MODEL, WAN_FILES, WAN_MODEL } from '../server/comfyui.mjs';
import { comfyBase, createComfyService } from '../server/local-comfy.mjs';
import { classifyProviderError, DEFAULT_MODELS, generate, listProviders } from '../server/providers.mjs';
import { createTransport, persistAsset } from '../server/transport.mjs';
import { createApp } from '../server/index.mjs';

const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=';
const video = Buffer.from('000000106674797069736f6d00000200', 'hex');

async function fixture(t, { missing, missingFile, failSubmission, failExecution } = {}) {
  const calls = [], logs = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, `http://${req.headers.host}`);
    calls.push({ path: url.pathname, url, body, headers: req.headers });
    let data;
    if (url.pathname === '/system_stats') data = { system: {}, devices: [{ type: 'cuda' }] };
    else if (url.pathname === '/queue') data = { queue_running: [], queue_pending: [] };
    else if (url.pathname.startsWith('/models/')) {
      const folder = url.pathname.split('/').at(-1);
      data = missing === folder ? [] : [WAN_FILES[folder], ...[].concat(H3_FILES[folder] || [])].filter(name => name && name !== missingFile);
    } else if (url.pathname === '/upload/image') data = { name: 'first-frame.png', subfolder: 'taleframe', type: 'input' };
    else if (url.pathname === '/prompt') {
      if (failSubmission) { res.writeHead(500); res.end(JSON.stringify({ error: 'lost response' })); return; }
      data = { prompt_id: 'our-task', node_errors: {} };
    } else if (url.pathname === '/history/our-task') data = {
      'unrelated-task': { outputs: { '58': { images: [{ filename: 'wrong.mp4', type: 'output' }] } } },
      'our-task': { status: failExecution ? { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] }
        : { status_str: 'success', completed: true, messages: [] },
      outputs: { '58': { images: [{ filename: 'shot.mp4', subfolder: 'taleframe', type: 'output' }] },
        preview: { images: [{ filename: 'preview.png', type: 'temp' }] } } },
    };
    else if (url.pathname === '/view') { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(video); return; }
    else { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const previous = process.env.COMFYUI_BASE_URL;
  process.env.COMFYUI_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { if (previous === undefined) delete process.env.COMFYUI_BASE_URL; else process.env.COMFYUI_BASE_URL = previous; });
  return { calls, logs, request: createTransport({ type: 'video', provider: 'comfyui' }, async log => logs.push(structuredClone(log))) };
}

test('默认文本图片保留 Agnes，视频使用本地模型，Grsai 保留自己的模型', () => {
  assert.equal(DEFAULT_MODELS.plan.provider, 'agnes');
  assert.equal(DEFAULT_MODELS.image.provider, 'agnes');
  assert.deepEqual(DEFAULT_MODELS.video, { provider: 'comfyui', model: H3_MODEL });
  const local = listProviders().find(({ id }) => id === 'comfyui');
  assert.equal(local.keyEnv, undefined);
  assert.equal(local.configured, true);
  assert.equal(listProviders().find(({ id }) => id === 'grsai').defaults.video, 'wan-3.0');
});

test('本地图生视频上传持久化首帧，只查询自己的任务并保存 MP4，不放宽远程下载限制', async t => {
  const { calls, logs, request } = await fixture(t);
  const output = await generate({ type: 'video', provider: 'comfyui', model: WAN_MODEL, prompt: '保持人物身份，缓慢抬眼',
    input: { imageUrl: 'https://expired.example/old.png', imageDataUrl: image, aspect: '9:16', duration: 5 }, request });
  const upload = calls.find(call => call.path === '/upload/image');
  assert.match(upload.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.ok(upload.body.includes(Buffer.from(image.split(',')[1], 'base64')));
  const task = JSON.parse(calls.find(call => call.path === '/prompt').body);
  assert.equal(task.prompt['56'].inputs.image, 'taleframe/first-frame.png');
  assert.equal(task.prompt['55'].inputs.length, 121);
  assert.equal(task.prompt['55'].inputs.width, 480);
  assert.equal(task.prompt['55'].inputs.height, 864);
  assert.equal(task.prompt['6'].inputs.text, '保持人物身份，缓慢抬眼');
  assert.equal(calls.find(call => call.path === '/view').url.searchParams.get('filename'), 'shot.mp4');
  assert.equal(output.duration, 121 / 24);
  const root = await mkdtemp(path.join(tmpdir(), 'taleframe-comfy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const asset = await persistAsset(output, 'video', root);
  assert.deepEqual(await readFile(path.join(root, path.basename(asset.url))), video);
  assert.ok(logs.some(log => log.response?.bytes === video.length));
  assert.ok(logs.some(log => log.request?.body?.image?.bytes));
  await assert.rejects(persistAsset({ url: `${process.env.COMFYUI_BASE_URL}/view` }, 'video', root), /不支持的媒体地址/);
});

test('H3 默认工作流使用 GGUF 和原生音视频双解码，实际时长按合法帧数返回', async t => {
  const { calls, request } = await fixture(t);
  const output = await generate({ type: 'video', prompt: '男人低声说：“小凡。”病房安静。',
    input: { imageDataUrl: image, aspect: '9:16', duration: 8 }, request });
  const graph = JSON.parse(calls.find(call => call.path === '/prompt').body).prompt;
  assert.equal(graph['6'].class_type, 'UnetLoaderGGUF');
  assert.equal(graph['13'].inputs.type, 'minimax');
  assert.equal(graph['104'].inputs.length, 192);
  assert.equal(graph['104'].inputs.width, 480);
  assert.equal(graph['104'].inputs.image, undefined);
  assert.deepEqual(graph['104'].inputs.first_frame, ['56', 0]);
  assert.deepEqual(graph['57'].inputs.audio, ['23', 0]);
  assert.equal(graph['23'].class_type, 'VAEDecodeAudio');
  assert.equal(graph['24'].inputs.vae_name, H3_FILES.vae[1]);
  assert.equal(output.duration, 8);
  for (const duration of [1, 3, 4, 5, 8, 10]) {
    const workflow = h3Workflow({ duration });
    assert.equal(workflow.prompt['104'].inputs.length % 17, 5);
    assert.ok(workflow.duration >= Math.max(4, duration));
  }
  for (const duration of [0, 11, 'bad']) assert.throws(() => h3Workflow({ duration }), /1～10 秒/);
});

test('完整 H3 原生提示词逐字传入，避免通用分镜描述重复对白或改变首帧', async t => {
  const { calls, request } = await fixture(t);
  const native = 'For the target video, the first frame follows Picture 1.\n\nintegrated_multimodal_description: [Shot 1] The man (S1) says <d>[Chinese] 小凡。</d>\noverall_soundscape: Quiet room.\nnon_diegetic_music: N/A';
  await generate({ type: 'video', prompt: '通用风格和冗余对白', input: { imageDataUrl: image, videoPrompt: native }, request });
  const graph = JSON.parse(calls.find(call => call.path === '/prompt').body).prompt;
  assert.equal(graph['104'].inputs.prompt, native);
});

test('模型缺失时不提交任务；执行失败时不读取其他节点或其他任务的结果', async t => {
  await t.test('模型缺失', async t => {
    const { calls, request } = await fixture(t, { missing: 'vae' });
    await assert.rejects(generate({ type: 'video', input: { imageUrl: image }, request }), /缺少模型文件.*vae/);
    assert.equal(calls.filter(call => call.path === '/prompt').length, 0);
  });
  await t.test('执行失败', async t => {
    const { calls, request } = await fixture(t, { failExecution: true });
    await assert.rejects(generate({ type: 'video', input: { imageUrl: image }, request }), error => {
      assert.match(error.message, /CUDA out of memory/);
      assert.match(error.message, /our-task/);
      assert.equal(classifyProviderError(error).retryable, false);
      return true;
    });
    assert.equal(calls.filter(call => call.path === '/view').length, 0);
  });
  await t.test('H3 缺少音频 VAE 时不降级生成无声视频', async t => {
    const { calls, request } = await fixture(t, { missingFile: H3_FILES.vae[1] });
    await assert.rejects(generate({ type: 'video', input: { imageUrl: image }, request }), /缺少模型文件.*audio_vae/);
    assert.ok(calls.every(call => !['/upload/image', '/prompt'].includes(call.path)));
  });
});

test('提交响应失败后不自动重提，也不切换付费渠道', async t => {
  const { calls, request } = await fixture(t, { failSubmission: true });
  await assert.rejects(generate({ type: 'video', input: { imageUrl: image }, request }), error => {
    assert.equal(error.cause.status, 500);
    assert.equal(classifyProviderError(error).retryable, false);
    return true;
  });
  assert.equal(calls.filter(call => call.path === '/prompt').length, 1);
  assert.ok(calls.every(call => call.url.hostname === '127.0.0.1'));
});

test('不同画幅使用合法的 Wan 尺寸与帧数，超长镜头和远程 ComfyUI 地址被拒绝', async () => {
  for (const aspect of ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']) {
    const result = wanWorkflow({ image: 'first.png', prompt: '抬眼', aspect, duration: 10 });
    const latent = result.prompt['55'].inputs;
    assert.equal(latent.width % 32, 0); assert.equal(latent.height % 32, 0);
    assert.equal(latent.length, 241);
    assert.equal(result.duration, 241 / 24);
  }
  for (const duration of [0, -1, 11, 'invalid']) assert.throws(() => wanWorkflow({ duration }), /1～10 秒/);
  for (const url of ['https://example.com', 'http://10.0.0.1:8188', 'http://127.0.0.1:8188/path', 'http://user:pass@127.0.0.1:8188']) assert.throws(() => comfyBase(url), /本机/);
  let starts = 0;
  await assert.rejects(comfyVideo({ model: WAN_MODEL, input: {}, base: 'http://127.0.0.1:8188', service: { ensure() { starts++; } } }), /首帧/);
  assert.equal(starts, 0);
});

function serviceFixture({ external = false, home = '/comfy' } = {}) {
  let running = external, busy = false, starts = 0, stops = 0;
  const service = createComfyService({ getBase: () => 'http://127.0.0.1:8188', getHome: () => home,
    check: async () => ({ running, busy }), startProcess: async () => {
      starts++; running = true;
      return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, pid: 42 });
    }, stopProcess: async child => { stops++; running = false; child.exitCode = 0; child.emit('exit'); },
  });
  return { service, counts: () => ({ starts, stops }), busy: value => { busy = value; } };
}

test('按需启动合并并发请求；忙碌时拒绝关闭，只终止本工作台的进程', async () => {
  const { service, counts, busy } = serviceFixture();
  await Promise.all([service.ensure(), service.ensure(), service.start()]);
  assert.deepEqual(counts(), { starts: 1, stops: 0 });
  assert.equal((await service.status()).managed, true);
  busy(true);
  await assert.rejects(service.stop(), /仍有运行中/);
  assert.deepEqual(counts(), { starts: 1, stops: 0 });
  busy(false);
  assert.equal((await service.stop()).running, false);
  assert.deepEqual(counts(), { starts: 1, stops: 1 });
  await service.ensure(); await service.close();
  assert.deepEqual(counts(), { starts: 2, stops: 2 });
});

test('复用手动启动的 ComfyUI；退出 TaleFrame 不杀外部进程，未配置目录时提示手动启动', async () => {
  const { service, counts } = serviceFixture({ external: true, home: '' });
  assert.equal((await service.ensure()).managed, false);
  await assert.rejects(service.stop(), /Ctrl\+C/);
  await service.close();
  assert.deepEqual(counts(), { starts: 0, stops: 0 });
  await assert.rejects(serviceFixture({ home: '' }).service.ensure(), /COMFYUI_HOME/);
});

test('启动超时会收回自建进程，启动中退出也不会遗留进程', async () => {
  let stopped = 0;
  const child = () => Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, pid: 42 });
  const timedOut = createComfyService({ getHome: () => '/comfy', check: async () => ({ running: false }),
    startProcess: async () => child(), stopProcess: async () => { stopped++; }, sleep: async () => {}, startupTimeout: 1 });
  await assert.rejects(timedOut.start(), /启动超时/);
  assert.equal(stopped, 1);
  let release;
  const firstCheck = new Promise(resolve => { release = resolve; });
  let running = false, checked = false;
  const starting = createComfyService({ getHome: () => '/comfy', check: async () => {
    if (!checked) { checked = true; return firstCheck; }
    return { running };
  }, startProcess: async () => { running = true; return child(); }, stopProcess: async () => { stopped++; running = false; } });
  const ready = starting.start();
  const closing = starting.close();
  release({ running: false });
  await Promise.all([ready, closing]);
  assert.equal(running, false);
  assert.equal(stopped, 2);
});

test('ComfyUI 控制 API 返回状态、启动关闭，并阻止跨站控制', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'taleframe-comfy-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { service, counts } = serviceFixture();
  const server = await createApp({ dataRoot: root, comfyService: service });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (action, origin) => fetch(`${base}/api/comfyui`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin && { Origin: origin }) }, body: JSON.stringify({ action }) });
  const settings = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(settings.comfyui.running, false);
  assert.equal((await request('start', 'https://example.com')).status, 403);
  assert.equal((await request('execute')).status, 400);
  assert.equal((await (await request('start')).json()).managed, true);
  assert.equal((await (await request('stop')).json()).running, false);
  assert.deepEqual(counts(), { starts: 1, stops: 1 });
});
