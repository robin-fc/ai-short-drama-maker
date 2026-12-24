import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { generate } from '../server/providers.mjs';
import { openWorkflow } from '../server/workflow.mjs';
import { FIRST_FRAME_CONSTRAINT, performanceConstraint } from '../server/storyboard.mjs';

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

test('删除全部分镜媒体后重启，一键生成复用分镜与自定义设置，先补首帧再补视频', async (t) => {
  const calls = mockProvider(t);
  const storage = await fixture(t);
  let workflow = await storage.open();
  const { id } = await workflow.create({ script: '甲集 站台来信。乙集 列车进站。' });
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'done', '首次生成未完成');
  const original = structuredClone(workflow.get(id));
  const firstImage = original.nodes.find(node => node.type === 'image');
  const firstVideo = original.nodes.find(node => node.type === 'video');
  await workflow.editNode(id, firstImage.id, { prompt: '站台中景，人物站在灯下。', inputText: '雨停后的站台', model: 'fixture-custom-image', x: 650, y: 40 });
  await workflow.editNode(id, firstVideo.id, { prompt: '人物缓慢抬头。', model: 'fixture-custom-video' });
  const removed = await workflow.canvasCommand(id, { action: 'delete', nodeIds: original.nodes.filter(node => node.sceneId).map(node => node.id) });
  assert.equal(removed.project.nodes.filter(node => node.sceneId).length, 0);
  assert.deepEqual(removed.project.episodes.map(ep => ep.scenes.map(scene => scene.id)), original.episodes.map(ep => ep.scenes.map(scene => scene.id)));
  workflow = await storage.open();
  calls.length = 0;
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'done', '删除全部媒体后未补全');
  const completed = workflow.get(id);
  assert.deepEqual(calls.map(call => call.type), ['image', 'video', 'image', 'video']);
  assert.equal(calls[0].model, 'fixture-custom-image');
  assert.ok(calls[0].prompt.includes('雨停后的站台'));
  assert.ok(calls[0].prompt.includes('站台中景，人物站在灯下。'));
  assert.ok(calls.filter(call => call.type === 'image').every(call => call.prompt.includes(FIRST_FRAME_CONSTRAINT)));
  assert.equal(calls[1].model, 'fixture-custom-video');
  assert.ok(calls[1].prompt.includes('人物缓慢抬头。'));
  assert.ok(calls.filter(call => call.type === 'video').every(call => call.image === image));
  assert.equal(completed.nodes.find(node => node.id === firstImage.id).x, 650);
  assert.equal(completed.nodes.find(node => node.id === firstImage.id).y, 40);
  assert.equal(completed.nodes.length, original.nodes.length);
  assert.ok(completed.nodes.every(node => node.status === 'done'));
  assert.ok(completed.episodes.every(ep => ep.scenes.every(scene => !scene.mediaSettings)));
  calls.length = 0;
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'done', '重复一键生成未结束');
  assert.deepEqual(calls, [], '已完成的节点不重复生成');
});

test('仅删除视频时复用首帧，按集补全不生成其他集的缺失视频', async (t) => {
  const calls = mockProvider(t);
  const storage = await fixture(t);
  const workflow = await storage.open();
  const { id } = await workflow.create({ script: '站台来信。' });
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'done', '首次生成未完成');
  const original = structuredClone(workflow.get(id));
  const videos = original.nodes.filter(node => node.type === 'video');
  for (const node of videos) await workflow.deleteNode(id, node.id);
  calls.length = 0;
  await workflow.control(id, { action: 'run', episodeId: original.episodes[0].id });
  await waitFor(() => workflow.get(id).job.status === 'done', '按集补全未结束');
  assert.deepEqual(calls.map(call => call.type), ['video']);
  assert.equal(calls[0].image, image);
  assert.ok(!workflow.get(id).nodes.some(node => node.id === videos[1].id));
  assert.deepEqual(workflow.get(id).nodes.filter(node => node.type === 'image'), original.nodes.filter(node => node.type === 'image'));
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'done', '整剧补全未结束');
  assert.deepEqual(calls.map(call => call.type), ['video', 'video']);
  assert.equal(workflow.get(id).nodes.length, original.nodes.length);
});

async function fixture(t, { release, modelRunner = runModel, retryDelays } = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'taleframe-workflow-'));
  const mediaRoot = path.join(dataRoot, 'media');
  const open = () => openWorkflow({ dataRoot, mediaRoot, runModel: modelRunner, ...(retryDelays && { retryDelays }) });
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
  assert.equal(calls[5].prompt, `分镜文本：乘客在雨中等车\n生成提示词：调整后的低机位画面\n${FIRST_FRAME_CONSTRAINT}`);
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

test('多轮改稿保留原稿，采用时标记分镜过期，并拒绝过期或并发的改稿', async (t) => {
  const previousKey = process.env.AGNES_API_KEY;
  const previousBase = process.env.AGNES_BASE_URL;
  process.env.AGNES_API_KEY = 'test-optimization-key';
  process.env.AGNES_BASE_URL = 'https://model.invalid/v1';
  t.after(() => {
    if (previousKey === undefined) delete process.env.AGNES_API_KEY;
    else process.env.AGNES_API_KEY = previousKey;
    if (previousBase === undefined) delete process.env.AGNES_BASE_URL;
    else process.env.AGNES_BASE_URL = previousBase;
  });
  const inFlight = Promise.withResolvers();
  const release = () => inFlight.resolve();
  const calls = [];
  const outputs = [
    { reply: '可以把开头的对白压缩。', script: null },
    { reply: '已调整开场。', script: '夜。阿雨穿过空巷。' },
    { reply: '已添加结尾对白。', script: '夜。阿雨穿过空巷。\n阿雨：「我回来了。」' },
    { reply: '已调整人物。', script: '夜。阿诚穿过空巷。' },
  ];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://model.invalid/v1/chat/completions');
    const { messages } = JSON.parse(body);
    const index = calls.push(messages) - 1;
    if (index === 3) await inFlight.promise;
    return Response.json({ choices: [{ message: { content: JSON.stringify(outputs[index]) } }] });
  });
  const storage = await fixture(t, { release, modelRunner: generate });
  const workflow = await storage.open();
  const id = 'demo';
  const original = workflow.get(id).script;
  const comments = await workflow.optimizeScript(id, { message: '开头有什么优化空间？' });
  assert.equal(comments.script, original);
  assert.equal(comments.scriptOptimization.turns[0].script, undefined);
  const draft = await workflow.optimizeScript(id, { message: '压缩开头的对白' });
  const [first, second] = draft.scriptOptimization.turns;
  assert.equal(draft.script, original);
  assert.equal(second.script, outputs[1].script);
  assert.equal(second.baseRevision, 0);
  assert.deepEqual(calls[1].slice(-2), [
    { role: 'assistant', content: first.reply },
    { role: 'user', content: second.message },
  ]);
  const revised = await workflow.optimizeScript(id, { message: '再添加一句结尾对白' });
  assert.ok(calls[2][1].content.includes(second.script));
  const third = revised.scriptOptimization.turns[2];
  const adopted = await workflow.applyScriptOptimization(id, { turnId: third.id });
  assert.equal(adopted.script, outputs[2].script);
  assert.ok(adopted.scriptOptimization.turns[2].appliedAt);
  assert.equal(adopted.scriptRevision, 1);
  assert.ok(adopted.nodes.every(({ status }) => status === 'stale'));
  await assert.rejects(workflow.applyScriptOptimization(id, { turnId: second.id }), { status: 409 });

  const pending = workflow.optimizeScript(id, { message: '调整主角' });
  await assert.rejects(workflow.optimizeScript(id, { message: '同时改场景' }), { status: 409 });
  await assert.rejects(workflow.edit(id, { script: '过时编辑稿。', baseRevision: 0 }), { status: 409 });
  await workflow.edit(id, { script: '新的手写剧本。', baseRevision: 1 });
  release();
  await assert.rejects(pending, { status: 409 });
  assert.equal(workflow.get(id).scriptOptimization.turns.length, 3);
  assert.equal(workflow.logs(id)[0].type, 'script-optimization');
  const reopened = await storage.open();
  assert.equal(reopened.get(id).script, '新的手写剧本。');
  assert.equal(reopened.get(id).scriptRevision, 2);
  assert.deepEqual(reopened.get(id).scriptOptimization, adopted.scriptOptimization);
});

test('跨分镜复用同一素材的首帧，换景时按实际入镜素材筛选', async (t) => {
  const calls = [];
  const visualAssets = [
    { id: 'lead', name: '林川', description: '短发、左眉有疤' },
    { id: 'station', name: '站台', description: '蓝色立柱' },
    { id: 'letter', name: '信封', description: '红色火漆封口' },
  ];
  const scenes = [
    { title: '接信', visualAssetIds: ['lead', 'station', 'letter'] },
    { title: '空站台', visualAssetIds: ['station'] },
    { title: '回家拆信', visualAssetIds: ['lead', 'letter', 'unknown'] },
    { title: '远山', visualAssetIds: [] },
  ].map((shot) => ({ ...shot, description: shot.title }));
  const setup = await fixture(t, { modelRunner: async ({ type, input, prompt }) => {
    if (type === 'plan') return { visualAssets, episodes: [{ title: '第一集', scenes }] };
    calls.push({ type, title: input.scene.title, references: input.referenceImages, prompt });
    return { url: type === 'image' ? image : video };
  } });
  const workflow = await setup.open();
  const { id } = await workflow.create({ script: '接信回家。' });
  await workflow.control(id, { action: 'run' });
  const completed = await waitFor(() => {
    const project = workflow.get(id);
    return project.job.status === 'done' && project;
  }, '分镜未完成');
  const [first, second, third, fourth] = calls.filter((call) => call.type === 'image');
  assert.deepEqual(first.references, []);
  assert.deepEqual(second.references, [image]);
  assert.match(second.prompt, /图 1（站台）/);
  assert.deepEqual(third.references, [image]);
  assert.match(third.prompt, /图 1（林川、信封）/);
  assert.doesNotMatch(third.prompt, /蓝色立柱/);
  assert.deepEqual(fourth.references, []);
  const thirdVideo = calls.find((call) => call.type === 'video' && call.title === third.title);
  assert.match(thirdVideo.prompt, /左眉有疤/);
  assert.match(thirdVideo.prompt, /红色火漆封口/);

  const firstImage = completed.nodes.find((node) => node.type === 'image' && node.title === first.title);
  const edited = await workflow.editNode(id, firstImage.id, { prompt: '调整接信画面' });
  for (const node of edited.nodes.filter((node) => node.sceneId || node.type === 'asset')) {
    assert.equal(node.status, node.title === fourth.title ? 'done' : 'stale');
  }
});

test('先生成共用多视图素材，再生成引用它们的分镜首帧和视频', async (t) => {
  const calls = [];
  const visualAssets = [
    { id: 'lead', kind: 'character', name: '余树', description: '短发，穿黑色补丁棉袄' },
    { id: 'room', kind: 'location', name: '老宅', description: '门对面有神龛，左侧有土炕' },
    { id: 'note', kind: 'prop', name: '纸条', description: '泛黄折纸，写有“树儿，饿了吃。”' },
  ];
  const actionGroups = [{ id: 'note-discovery', name: '发现纸条', setting: '晨 · 内 · 老宅', positive: '棉袄保持原样', negative: '禁止出现现代物品' }];
  const shot = { number: '3-1-1', group: 'note-discovery', positive: '纸条从袖口取出',
    negative: '禁止提前看见纸条，禁止屋外说话的人入镜', framing: '中景→近景', camera: '缓慢推进', sound: '衣料摩擦',
    dialogue: '余树（OS）：娘……\n婶婶（画外音）：有人吗？' };
  const scenes = [
    { title: '摸到纸条', visualAssetIds: ['lead', 'room', 'note'], shot, description: '余树寻找纸条。', duration: 4,
      imagePrompt: '余树坐在神龛前，右手停在袖口，纸条藏在袖内。', videoPrompt: '余树右手伸进袖口，取出纸条，最后用右手把纸条举到胸前。' },
    { title: '看见纸条', visualAssetIds: ['lead', 'note'], shot: { ...shot, number: '3-1-2' }, description: '余树读纸条。', duration: 4,
      imagePrompt: '余树右手把纸条举在胸前。', videoPrompt: '余树低头读纸条。' },
    { title: '老宅空镜', visualAssetIds: ['room'], shot: { ...shot, number: '3-2-1', dialogue: '无' }, description: '老宅。', duration: 4,
      imagePrompt: '窗光照在土炕上。', videoPrompt: '窗光微微变化。' },
  ];
  const taggedImage = (number) => `data:image/png;base64,${Buffer.concat([Buffer.from(image.split(',')[1], 'base64'), Buffer.from([number])]).toString('base64')}`;
  let failProp = true;
  const setup = await fixture(t, { modelRunner: async ({ type, input, prompt }) => {
    if (type === 'plan') return { visualAssets, episodes: [{ title: '前段', actionGroups, scenes: scenes.slice(0, 1) }, { title: '后段', actionGroups, scenes: scenes.slice(1) }] };
    calls.push({ type: input.imageSize ? 'asset' : type, prompt, input });
    if (failProp && input.imageSize && prompt.startsWith('为「纸条」')) throw new Error('图片任务失败');
    return { url: type === 'image' ? taggedImage(calls.length) : video };
  } });
  const workflow = await setup.open();
  const { id } = await workflow.create({ script: '余树寻找纸条。', aspect: '9:16' });
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'error', '素材生成错误未中止工作流');
  assert.deepEqual(calls.map(({ type }) => type), ['asset', 'asset', 'asset']);
  assert.match(calls[0].prompt, /正面全身.*侧面全身.*面部正面近景/);
  assert.match(calls[1].prompt, /垂直俯视空间布局/);
  assert.match(calls[2].prompt, /正面.*侧面.*垂直俯视/);
  assert.equal(calls[0].input.aspect, '16:9');

  failProp = false;
  await workflow.control(id, { action: 'resume' });
  await waitFor(() => workflow.get(id).job.status === 'done', '未完成分镜和视频生成');
  assert.deepEqual(calls.slice(3).map(({ type }) => type), ['asset', 'image', 'image', 'image', 'video', 'video', 'video']);
  const [first, second, empty, firstVideo, secondVideo] = calls.slice(4);
  assert.deepEqual(first.input.referenceImages, [taggedImage(1), taggedImage(2), taggedImage(4)]);
  assert.deepEqual(second.input.referenceImages, [taggedImage(1), taggedImage(4)]);
  assert.deepEqual(empty.input.referenceImages, [taggedImage(2)]);
  assert.equal(first.input.aspect, '9:16');
  assert.match(first.prompt, /图 1（余树）；图 2（老宅）；图 3（纸条）/);
  assert.match(first.prompt, /首帧画面（0 秒）：.+纸条藏在袖内/);
  assert.doesNotMatch(first.prompt, /包含对话|衣料摩擦/);
  assert.equal(firstVideo.input.imageUrl, taggedImage(5));
  assert.equal(secondVideo.input.imageUrl, taggedImage(6));
  assert.equal(firstVideo.input.requireFirstFrame, true);
  assert.deepEqual(firstVideo.input.referenceImages, []);
  assert.match(firstVideo.prompt, /镜号 3-1-1.*动作组 发现纸条/);
  assert.match(firstVideo.prompt, /画面提示词（0–4 秒）：.+取出纸条/);
  assert.match(firstVideo.prompt, /景别：中景→近景\n运镜：缓慢推进/);
  assert.match(firstVideo.prompt, /余树（OS）：娘……\n婶婶（画外音）：有人吗？\n包含音效：衣料摩擦/);
  assert.match(firstVideo.prompt, /正向锚定：棉袄保持原样\n本镜：纸条从袖口取出\n负向锚定：禁止出现现代物品/);
  assert.match(secondVideo.prompt, /正向锚定：棉袄保持原样/);

  const project = workflow.get(id);
  const prop = project.nodes.find((node) => node.visualAssetId === 'note');
  const edited = await workflow.editNode(id, prop.id, { prompt: `${prop.prompt}\n纸角磨损。` });
  assert.ok(edited.nodes.filter(({ title }) => ['摸到纸条', '看见纸条'].includes(title)).every(({ status }) => status === 'stale'));
  assert.ok(edited.nodes.filter(({ title }) => title === '老宅空镜').every(({ status }) => status === 'done'));
  await workflow.control(id, { action: 'retry', nodeId: prop.id, downstream: true });
  await waitFor(() => workflow.get(id).job.status === 'done', '素材下游重试未完成');
  assert.deepEqual(calls.slice(10).map(({ type, input }) => [type, input.scene?.title]), [
    ['asset', undefined], ['image', '摸到纸条'], ['image', '看见纸条'], ['video', '摸到纸条'], ['video', '看见纸条'],
  ]);
  assert.deepEqual(calls[12].input.referenceImages, [taggedImage(1), taggedImage(11)]);

  const imageNode = project.nodes.find(({ type, title }) => type === 'image' && title === '看见纸条');
  await assert.rejects(workflow.editNode(id, imageNode.id, { visualAssetIds: ['missing'] }), { status: 400 });
  await workflow.editNode(id, imageNode.id, { visualAssetIds: ['lead'], model: 'no-image-references' });
  await workflow.control(id, { action: 'run', nodeId: imageNode.id });
  await waitFor(() => workflow.get(id).job.status === 'error', '未拒绝不支持参考图的模型');
  assert.match(workflow.get(id).job.reason, /请选择 agnes-image-2.5-flash/);
  assert.equal(calls.length, 15);
  await workflow.editNode(id, imageNode.id, { model: 'agnes-image-2.5-flash' });
  await workflow.control(id, { action: 'resume' });
  await waitFor(() => workflow.get(id).job.status === 'done', '调整入镜素材后未完成生成');
  assert.deepEqual(calls[15].input.referenceImages, [taggedImage(1)]);
  await workflow.editVisualAsset(id, 'note', { referenceImage: image });
  assert.equal(workflow.get(id).nodes.find(node => node.id === prop.id).status, 'stale');
  const reopened = await setup.open();
  assert.match(reopened.get(id).visualAssets.find(asset => asset.id === 'note').referenceImage.url, /^\/media\//);
  await workflow.control(id, { action: 'run', nodeId: prop.id });
  await waitFor(() => workflow.get(id).job.status === 'done', '参考图素材未完成生成');
  assert.deepEqual(calls.at(-1).input.referenceImages, [image]);
  assert.match(calls.at(-1).prompt, /道具参考：保持道具的形状、比例、结构、材质、颜色、细节与状态/);
  assert.doesNotMatch(calls.at(-1).prompt, /场景参考：|人物参考：|床位数量/);
  await workflow.editNode(id, prop.id, { model: 'no-image-references' });
  const count = calls.length;
  await workflow.control(id, { action: 'run', nodeId: prop.id });
  await waitFor(() => workflow.get(id).job.status === 'error', '素材参考图未拒绝不支持的模型');
  assert.equal(calls.length, count);
  assert.match(workflow.get(id).job.reason, /此素材使用了生成参考图/);
  await assert.rejects(workflow.editVisualAsset(id, 'note', { referenceImage: 'data:image/png;base64,YmFk' }), { status: 400 });
  await workflow.editVisualAsset(id, 'note', { referenceImage: null });
  assert.equal(workflow.get(id).visualAssets.find(asset => asset.id === 'note').referenceImage, undefined);
});

test('专业分镜方案注入统一风格、首尾帧衔接与按人物优先的参考图顺序', async (t) => {
  const style = '写实生活喜剧，当代中国大学男生宿舍，自然光与顶灯，轻手持纪实感';
  const visualAssets = [
    { id: 'char_a', kind: 'character', name: '室友A', description: '20岁男性，寸头，白色宽松T恤，黑色运动短裤' },
    { id: 'char_b', kind: 'character', name: '室友B', description: '20岁男性，略乱中短发，灰色卫衣，蓝色牛仔裤' },
    { id: 'loc_room', kind: 'location', name: '男生宿舍', description: '上下铺，两张书桌，木门，白墙，顶灯' },
    { id: 'loc_toilet', kind: 'location', name: '宿舍厕所隔间', description: '狭小隔间，蹲便器，木门，瓷砖墙地，纸篓' },
    { id: 'prop_paper', kind: 'prop', name: '手纸卷', description: '白色卷纸，圆柱形' },
  ];
  const actionGroups = [{ id: 'g1', name: '质问', setting: '宿舍，夜晚', positive: '两人都在宿舍内', negative: '禁止出现第三人' }];
  const scenes = [
    { title: '试探', description: '室友A凑近室友B发问。', duration: 4, visualAssetIds: ['prop_paper', 'loc_room', 'char_b', 'char_a'],
      imagePrompt: '近景，室友A在画面左侧俯身凑近右侧的室友B，嘴角带笑；室友B坐在书桌前握笔。',
      videoPrompt: '0–2 秒：室友A继续前倾，手指点了点室友B；2–4 秒：室友A开口发问，室友B停笔抬头。',
      shot: { number: '', group: 'g1', purpose: '建立冲突', framing: '中景→近景', lens: '50mm 平视', camera: '起幅中景，缓慢前推至近景，匀速，停在A面部',
        cameraPath: '从两人侧面缓慢前推', transition: '开场建立', startState: '室友A在左俯身，室友B在右握笔',
        endState: '室友A手指停在半空，室友B停笔抬头看向左侧的室友A', sound: '环境：风扇声', dialogue: '室友A：“老大你是不是搞基的？”',
        positive: '白色T恤与灰色卫衣保持原样', negative: '禁止交换服装', setting: '' } },
    { title: 'B的疑惑', description: '室友B转头反问。', duration: 4, visualAssetIds: ['char_b', 'char_a', 'loc_room'],
      imagePrompt: '中景，室友B在画面右侧转头看向左侧的室友A，眉头微皱。',
      videoPrompt: '0–2 秒：室友B转头；2–4 秒：开口反问。',
      shot: { number: '1-2', group: 'g1', purpose: '反应', framing: '中景→中近景', lens: '50mm 平视', camera: '固定机位，轻微横移跟随B的视线',
        transition: '承接', startState: '室友B停笔抬头看向左侧的室友A', endState: '室友B皱眉看向左侧', sound: '无', dialogue: '室友B：“你为啥这么说？”' } },
    { title: '闪回：厕所喊话', description: '闪回厕所隔间，室友B拍门大喊。', duration: 3, visualAssetIds: ['char_b', 'loc_toilet', 'prop_paper'],
      imagePrompt: '厕所隔间内，室友B蹲在蹲便器旁拍打木门。', videoPrompt: '0–3 秒：室友B用力拍门大喊。',
      shot: { number: '1-3', group: 'g1', purpose: '闪回解释原因', framing: '中景', lens: '35mm 平视', camera: '手持轻晃，保持中景',
        transition: '闪回', startState: '室友B在隔间内拍门', endState: '室友B回头张望', sound: '拍门声', dialogue: '无' } },
  ];
  const calls = [];
  const setup = await fixture(t, { modelRunner: async ({ type, input, prompt }) => {
    if (type === 'plan') return { style, visualAssets, episodes: [{ title: '第一集', actionGroups, scenes }] };
    calls.push({ type: input.imageSize ? 'asset' : type, title: input.scene?.title, prompt, input });
    return { url: type === 'image' ? image : video, duration: 4 };
  } });
  const workflow = await setup.open();
  const { id } = await workflow.create({ script: '室友之间的误会。', aspect: '9:16' });
  await workflow.control(id, { action: 'run' });
  const project = await waitFor(() => {
    const value = workflow.get(id);
    return value.job.status === 'done' && value;
  }, '专业分镜工作流未完成');

  assert.equal(project.style, style);
  const shot1 = project.episodes[0].scenes[0].shot;
  assert.equal(shot1.number, '1-1');
  assert.equal(shot1.group, '质问');
  assert.equal(shot1.groupPositive, '两人都在宿舍内');
  const toiletAsset = project.nodes.find((node) => node.title === '宿舍厕所隔间');
  assert.match(toiletAsset.prompt, new RegExp(style));
  assert.match(toiletAsset.prompt, /禁止添加设定之外的家具、设备、装饰/);

  const assets = calls.filter(({ type }) => type === 'asset');
  assert.equal(assets.length, 5);
  const image1 = calls.find((call) => call.type === 'image' && call.title === '试探');
  assert.equal(image1.input.referenceImages.length, 4);
  assert.match(image1.prompt, /图 1（室友A）；图 2（室友B）；图 3（男生宿舍）；图 4（手纸卷）/);
  assert.match(image1.prompt, /图 1 = 室友A；图 2 = 室友B；图 3 = 男生宿舍；图 4 = 手纸卷/);
  assert.match(image1.prompt, /不得交换身份、串脸、换装或增减人物/);
  assert.match(image1.prompt, /单幅分镜首帧/);
  assert.match(image1.prompt, /严禁分屏、上下分格/);
  assert.match(image1.prompt, new RegExp(`全剧视觉风格：${style}`));
  assert.match(image1.prompt, /起幅景别：中景\n/);
  assert.doesNotMatch(image1.prompt, /起幅景别：中景→近景/);
  assert.match(image1.prompt, /入镜素材：室友A（人物）、室友B（人物）、男生宿舍（场景）、手纸卷（道具）/);
  assert.match(image1.prompt, /本集开场镜头/);
  assert.doesNotMatch(image1.prompt, /包含对话|包含音效|风扇声/);

  const image2 = calls.find((call) => call.type === 'image' && call.title === 'B的疑惑');
  assert.match(image2.prompt, /上一镜《试探》（镜号 1-1）的镜尾状态：室友A手指停在半空，室友B停笔抬头看向左侧的室友A/);
  assert.match(image2.prompt, /必须从该状态自然承接/);
  assert.match(image2.prompt, /衔接方式：承接/);

  const image3 = calls.find((call) => call.type === 'image' && call.title === '闪回：厕所喊话');
  assert.match(image3.prompt, /本镜为「闪回」/);
  assert.match(image3.prompt, /明确切换到新的时空/);
  assert.doesNotMatch(image3.prompt, /必须从该状态自然承接/);

  const video1 = calls.find((call) => call.type === 'video' && call.title === '试探');
  assert.match(video1.prompt, /运镜：起幅中景，缓慢前推至近景，匀速，停在A面部/);
  assert.match(video1.prompt, /镜头轨迹：从两人侧面缓慢前推/);
  assert.match(video1.prompt, /包含对话：室友A：“老大你是不是搞基的？”/);
  assert.match(video1.prompt, /镜尾落幅（必须停在）：室友A手指停在半空，室友B停笔抬头看向左侧的室友A/);
  assert.match(video1.prompt, /下一镜《B的疑惑》首帧将从此状态承接：室友B停笔抬头看向左侧的室友A/);
  assert.match(video1.prompt, /单镜头连续拍摄，不切镜、不分屏/);
});

test('已有项目保留旧提示词，重新生成时仍注入人物唯一性、对白对象与固定机位保护', async (t) => {
  const calls = [];
  const visualAssets = [{ id: 'a', name: '甲', kind: 'character', description: '白衣短发' }, { id: 'b', name: '乙', kind: 'character', description: '黑衣长发' }];
  const scenes = [{ title: '问答', description: '乙向甲提问', duration: 3, visualAssetIds: ['a', 'b'], imagePrompt: '侧面双人画面', videoPrompt: '乙问，甲听',
    shot: { pov: { type: 'objective' }, visibleCharacterIds: ['a', 'b'], speech: [{ speakerId: 'b', listenerId: 'a', text: '怎么了？', delivery: 'onscreen', start: 0, end: 2 }] } }];
  const setup = await fixture(t, { modelRunner: async ({ type, prompt, input }) => {
    if (type === 'plan') return { visualAssets, episodes: [{ title: '第一集', scenes }] };
    calls.push({ type, prompt, input });
    return { url: type === 'image' ? image : video };
  } });
  let workflow = await setup.open();
  const { id } = await workflow.create({ script: '乙向甲提问。' });
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'done', '初始生成未完成');
  const imageNode = workflow.get(id).nodes.find(node => node.type === 'image');
  const videoNode = workflow.get(id).nodes.find(node => node.type === 'video');
  await workflow.editNode(id, imageNode.id, { prompt: `旧构图：肩背前景\n${performanceConstraint(scenes[0].shot, visualAssets)}` });
  await workflow.editNode(id, videoNode.id, { prompt: '旧镜头缓慢推近，乙开口' });
  workflow = await setup.open();
  calls.length = 0;
  await workflow.control(id, { action: 'retry', nodeId: imageNode.id, downstream: true });
  await waitFor(() => workflow.get(id).job.status === 'done', '已有节点重试未完成');
  assert.deepEqual(calls.map(call => call.type), ['image', 'video']);
  for (const call of calls) {
    assert.match(call.prompt, /人物唯一性约束/);
    assert.match(call.prompt, /甲（a）仅一个身体、乙（b）仅一个身体/);
    assert.match(call.prompt, /乙（b）向甲（a）说话/);
    assert.match(call.prompt, /摄影机固定在对话轴线侧边/);
    assert.match(call.prompt, /优先于提示词中的推近/);
  }
  assert.match(calls[0].prompt, /旧构图：肩背前景/);
  assert.match(calls[0].prompt, /整个画布只有一个取景窗口、一个瞬间/);
  assert.doesNotMatch(calls[0].prompt, /0–2 秒/);
  assert.match(calls[1].prompt, /旧镜头缓慢推近/);
  assert.match(calls[1].prompt, /同一画面随时间依次变化/);
  assert.match(calls[1].prompt, /0–2 秒/);
  assert.deepEqual(calls[1].input.referenceImages, []);
  assert.equal(calls[1].input.requireFirstFrame, true);
  assert.equal(calls[1].input.imageUrl, image);
});

test('视频节点遇到额度不足时停止并给出切换渠道提示，不盲目重试', async (t) => {
  const episodes = [{ title: '第一集', scenes: [{ title: '镜头一', description: '雨夜站台', imagePrompt: '站台', videoPrompt: '推近', duration: 4 }] }];
  const calls = [];
  const setup = await fixture(t, { retryDelays: [1, 1], modelRunner: async ({ type, input }) => {
    calls.push(type);
    if (type === 'plan') return { episodes };
    if (type === 'image') return { url: image };
    throw Object.assign(new Error('模型服务返回 HTTP 403 · 用户额度不足，剩余额度: ￥0.000000'), { status: 403, providerCode: 'insufficient_user_quota' });
  } });
  const workflow = await setup.open();
  const { id } = await workflow.create({ script: '雨夜站台。' });
  await workflow.control(id, { action: 'run' });
  const failed = await waitFor(() => {
    const project = workflow.get(id);
    return project.job.status === 'error' && project;
  }, '视频节点失败后未停止工作流');
  assert.deepEqual(calls, ['plan', 'image', 'video']);
  assert.equal(failed.job.errorKind, 'quota');
  const videoNode = failed.nodes.find((node) => node.type === 'video');
  assert.equal(failed.job.failedNodeId, videoNode.id);
  assert.equal(videoNode.status, 'error');
  assert.match(videoNode.error, /HTTP 403/);
  assert.match(videoNode.error, /额度不足或余额用尽/);
  assert.match(videoNode.error, /切换为其他已配置的视频渠道/);
});

test('限流错误按退避重试后继续，不把整个工作流卡死', async (t) => {
  const episodes = [{ title: '第一集', scenes: [{ title: '镜头一', description: '雨夜站台', imagePrompt: '站台', videoPrompt: '推近', duration: 4 }] }];
  const calls = [];
  const setup = await fixture(t, { retryDelays: [1, 1], modelRunner: async ({ type }) => {
    calls.push(type);
    if (type === 'plan') {
      if (calls.filter((item) => item === 'plan').length === 1) {
        throw Object.assign(new Error('模型服务返回 HTTP 429 · too many requests'), { status: 429, retryAfter: '0' });
      }
      return { episodes };
    }
    return { url: type === 'image' ? image : video };
  } });
  const workflow = await setup.open();
  const { id } = await workflow.create({ script: '雨夜站台。' });
  await workflow.control(id, { action: 'run' });
  const done = await waitFor(() => {
    const project = workflow.get(id);
    return project.job.status === 'done' && project;
  }, '限流重试后工作流未完成');
  assert.deepEqual(calls, ['plan', 'plan', 'image', 'video']);
  assert.equal(done.nodes[0].status, 'done');
});

test('图片渠道内容审核拒绝时准确提示、保存请求信息并停止，不自动重试或提交视频', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: {
    code: 'content_policy_violation', param: 'prompt',
    message: '无法生成该内容，请修改提示词后重试 (request id: original-request)',
  } }, { status: 400, headers: { 'x-request-id': 'gateway-request' } }));
  const setup = await fixture(t, { retryDelays: [1, 1], modelRunner: async ({ type, request }) => {
    calls.push(type);
    if (type === 'plan') return { episodes: [{ title: '第一集', scenes: [{ title: '反应特写', description: '人物听见电话', imagePrompt: '面部特写', videoPrompt: '转头倾听', duration: 4 }] }] };
    return request('https://model.invalid/images/generations', { method: 'POST', body: JSON.stringify({ prompt: '面部特写' }) });
  } });
  const workflow = await setup.open();
  const { id } = await workflow.create({ script: '人物听见电话。' });
  await workflow.control(id, { action: 'run' });
  const failed = await waitFor(() => workflow.get(id).job.status === 'error' && workflow.get(id), '审核拒绝后工作流没有停止');
  assert.deepEqual(calls, ['plan', 'image']);
  assert.equal(failed.job.errorKind, 'content_policy');
  const node = failed.nodes.find(node => node.type === 'image');
  assert.match(node.error, /内容审核拒绝/);
  assert.match(node.error, /不会自动重试/);
  assert.match(node.error, /original-request/);
  assert.equal(failed.script, '人物听见电话。');
  const logs = workflow.logs(id);
  assert.equal(logs.length, 1);
  assert.equal(workflow.log(id, logs[0].id).response.error.code, 'content_policy_violation');
  assert.equal((await setup.open()).get(id).job.errorKind, 'content_policy');
});
