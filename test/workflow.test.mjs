import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { openWorkflow } from '../server/workflow.mjs';

const apiKey = 'fixture-request-api-key';
const responseKey = 'fixture-response-api-key';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=';
// Only the file signature is needed to exercise persistence and the video dependency.
const video = `data:video/mp4;base64,${Buffer.from('000000106674797069736f6d00000200', 'hex').toString('base64')}`;
const episodes = ['甲集', '乙集'].map((title) => ({
  title,
  scenes: [{ title: `${title}镜头`, description: '雨中站台', imagePrompt: '画一张站台', videoPrompt: '缓慢推近', duration: 5 }],
}));

async function waitFor(check, message) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await setTimeout(10);
  }
  assert.fail(message);
}

function runModel({ type, model, prompt, input, request }) {
  return request(`https://model.invalid/${type}?api_key=${apiKey}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt, script: input.script, scene: input.scene?.title, image: input.imageUrl }),
  });
}

function mockProvider(t, { hold } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const type = new URL(url).pathname.slice(1);
    const call = { type, ...JSON.parse(options.body) };
    calls.push(call);
    await hold?.(call, calls);
    const output = type === 'plan' ? { episodes, usage: { prompt_tokens: 12 } }
      : { url: type === 'image' ? image : video, duration: 5 };
    return Response.json({ ...output, api_key: responseKey }, { headers: { 'x-request-id': `fixture-${type}` } });
  });
  return calls;
}

async function fixture(t, { release } = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'taleframe-workflow-'));
  const mediaRoot = path.join(dataRoot, 'media');
  const open = () => openWorkflow({ dataRoot, mediaRoot, runModel });
  let workflow;
  t.after(async () => {
    try {
      const projects = workflow?.list() || [];
      const running = projects.filter(({ id }) => workflow.get(id).job.status === 'running');
      for (const { id } of running) await workflow.control(id, { action: 'pause' });
      release?.();
      for (const { id } of release ? projects : running) {
        await waitFor(() => workflow.get(id).nodes.every((node) => node.status !== 'running'), '测试工作流未退出');
      }
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });
  return { dataRoot, mediaRoot, async open() { workflow = await open(); return workflow; } };
}

test('按依赖生成多集分镜，暂停后继续，并按节点重试和保留调用明细', async (t) => {
  const firstImage = Promise.withResolvers();
  const release = () => firstImage.resolve();
  const calls = mockProvider(t, { hold: (call, history) => {
    if (call.type === 'image' && history.length === 2) return firstImage.promise;
  } });
  const storage = await fixture(t, { release });
  const workflow = await storage.open();
  const { id } = await workflow.create({ title: '雨夜列车', script: '甲集 站台来信。\n乙集 列车进站。' });
  await workflow.control(id, { action: 'run' });

  await waitFor(() => calls.length === 2, '未到达第一个分镜图请求');
  const planLog = workflow.logs(id, 'plan')[0];
  assert.equal(planLog.status, 'success');
  assert.equal(planLog.requestId, 'fixture-plan');
  assert.deepEqual(planLog.usage, { prompt_tokens: 12 });
  const paused = await workflow.control(id, { action: 'pause' });
  assert.equal(paused.job.status, 'paused');
  const firstImageId = paused.nodes.find((node) => node.type === 'image').id;
  await assert.rejects(workflow.control(id, { action: 'resume' }), { status: 409 });
  release();
  await waitFor(() => workflow.get(id).nodes.find((node) => node.id === firstImageId).status === 'done', '暂停时当前分镜图没有收尾');
  assert.equal(workflow.get(id).job.status, 'paused');
  assert.deepEqual(calls.map(({ type }) => type), ['plan', 'image']);

  await workflow.control(id, { action: 'resume' });
  await waitFor(() => workflow.get(id).job.status === 'done', '继续后工作流未结束');
  const completed = workflow.get(id);
  assert.deepEqual(completed.episodes.map(({ title }) => title), ['甲集', '乙集']);
  assert.deepEqual(calls.map(({ type, scene }) => [type, scene]), [
    ['plan', undefined], ['image', '甲集镜头'], ['video', '甲集镜头'], ['image', '乙集镜头'], ['video', '乙集镜头'],
  ]);
  assert.ok(calls.filter(({ type }) => type === 'video').every((call) => call.image === image));
  const [firstEpisode, secondEpisode] = completed.episodes;
  const firstVideo = completed.nodes.find((node) => node.episodeId === firstEpisode.id && node.type === 'video');
  assert.equal(firstVideo.asset.poster, completed.nodes.find((node) => node.id === firstImageId).asset.url);
  assert.ok((await readFile(path.join(storage.mediaRoot, path.basename(firstVideo.asset.url)))).length > 0);

  const edited = await workflow.editNode(id, firstImageId, {
    inputText: '乘客在雨中等车', prompt: '调整后的低机位画面', model: 'fixture-custom-image',
  });
  assert.deepEqual(edited.nodes.filter((node) => node.episodeId === firstEpisode.id).map(({ status }) => status), ['stale', 'stale']);
  assert.ok(edited.nodes.filter((node) => node.episodeId === secondEpisode.id).every(({ status }) => status === 'done'));
  await workflow.control(id, { action: 'retry', nodeId: firstImageId, downstream: true });
  await waitFor(() => workflow.get(id).job.status === 'done', '按节点重试未结束');
  assert.deepEqual(calls.slice(5).map(({ type, scene }) => [type, scene]), [['image', '甲集镜头'], ['video', '甲集镜头']]);
  assert.equal(calls[5].prompt, '分镜文本：乘客在雨中等车\n生成提示词：调整后的低机位画面');
  assert.equal(calls[5].model, 'fixture-custom-image');

  const reopened = await storage.open();
  assert.deepEqual(reopened.get(id), JSON.parse(JSON.stringify(workflow.get(id))));
  assert.equal(reopened.logs(id).length, 7);
  assert.equal(reopened.logs(id, firstImageId).length, 2);
  const record = reopened.log(id, planLog.id);
  assert.equal(record.request.headers.authorization, '[已隐藏]');
  assert.equal(new URL(record.url).searchParams.get('api_key'), '[已隐藏]');
  assert.equal(record.response.api_key, '[已隐藏]');
  assert.equal(record.request.body.script, '甲集 站台来信。\n乙集 列车进站。');
  const persisted = await readFile(path.join(storage.dataRoot, 'projects.json'), 'utf8');
  assert.ok(!persisted.includes(apiKey) && !persisted.includes(responseKey));
});

test('暂停期间退出仍可恢复在途节点与调用记录', async (t) => {
  const inFlight = Promise.withResolvers();
  const release = () => inFlight.resolve();
  const calls = mockProvider(t, { hold: (_call, history) => history.length === 1 ? inFlight.promise : undefined });
  const beforeRestart = await fixture(t, { release });
  const workflow = await beforeRestart.open();
  const { id } = await workflow.create({ script: '车站来信。' });
  await workflow.control(id, { action: 'run', nodeId: 'plan' });
  await waitFor(() => calls.length === 1, '未到达剧本拆解请求');
  await workflow.control(id, { action: 'pause' });

  const afterRestart = await fixture(t);
  await copyFile(path.join(beforeRestart.dataRoot, 'projects.json'), path.join(afterRestart.dataRoot, 'projects.json'));
  const restarted = await afterRestart.open();
  assert.equal(restarted.get(id).job.status, 'paused');
  assert.equal(restarted.get(id).nodes[0].status, 'idle');
  assert.equal(restarted.logs(id)[0].status, 'interrupted');
  await restarted.control(id, { action: 'resume' });
  await waitFor(() => restarted.get(id).job.status === 'done', '重启暂停项目后未完成在途节点');
  assert.equal(restarted.get(id).nodes[0].status, 'done');
  assert.deepEqual(restarted.logs(id).map(({ status }) => status), ['success', 'interrupted']);
  release();
});
