import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { generate } from '../server/providers.mjs';
import { openWorkflow } from '../server/workflow.mjs';
import { legacyPlanningPrompts } from '../server/demo.mjs';
import { roommateCase, passingReview, stageFromSystem, confirmedVerification } from './fixtures/planning-cases.mjs';

const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=';
const video = `data:video/mp4;base64,${Buffer.from('000000106674797069736f6d00000200', 'hex').toString('base64')}`;
async function waitFor(check) {
  for (let i = 0; i < 600; i++) { const result = check(); if (result) return result; await setTimeout(10); }
  assert.fail('工作流没有到达预期状态');
}
async function fixture(t, { hold, rejectReview, transient, invalidStage, onUpdate, lateOpening, timingReview, verifyVerdict = 'confirmed' } = {}) {
  for (const [name, value] of [['AGNES_API_KEY', 'fixture-key'], ['AGNES_BASE_URL', 'https://model.invalid/v1']]) {
    const old = process.env[name]; process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'taleframe-planning-'));
  const mediaCalls = [], textCalls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body), stage = stageFromSystem(body.messages[0].content);
    textCalls.push(stage);
    await hold?.(stage);
    if (transient && stage === 'performance' && textCalls.filter(value => value === stage).length === 1) return Response.json({ error: { message: 'Service unavailable' } }, { status: 503 });
    if (stage === invalidStage) return Response.json({ choices: [{ message: { content: stage === 'review' ? '{"summary":"通过","issues":null}' : '未返回 JSON' } }] });
    const rejected = rejectReview && (rejectReview !== 'once' || textCalls.filter(value => value === 'review').length === 1);
    const value = structuredClone(stage === 'verification' ? confirmedVerification(body.messages[1].content) : stage === 'review' ? rejected ? { summary: '存在语义冲突', issues: [{ severity: 'error', stage: 'storyboard', code: 'spoiler', message: '画面提前泄露真相', evidence: '开场镜头出现揭示道具' }] } : passingReview : roommateCase[stage]);
    if (stage === 'review' && timingReview) value.issues = [{ severity: 'error', stage: 'performance', code: 'late_opening_hook', message: '开场超过十秒', evidence: '第一集' }];
    if (stage === 'performance' && lateOpening && (lateOpening === 'always' || textCalls.filter(value => value === 'performance').length === 1)) value.scenes[0].beats[0].duration = 11;
    if (stage === 'verification' && verifyVerdict !== 'confirmed') {
      value.summary = '没有明确冲突，保留补充交代的建议。';
      for (const decision of value.decisions) { decision.verdict = verifyVerdict; decision.reason = '现有证据不足以认定冲突，可补充动作过程。'; decision.references = []; }
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
  });
  const open = () => openWorkflow({ dataRoot, mediaRoot: path.join(dataRoot, 'media'), retryDelays: [1], runModel: async args => {
    if (args.type === 'plan') return generate({ ...args, onPlanningUpdate: async planning => { await onUpdate?.(planning); await args.onPlanningUpdate(planning); } });
    mediaCalls.push(args);
    return { url: args.type === 'image' ? image : video };
  } });
  const workflow = await open();
  t.after(async () => {
    for (const project of workflow.list()) if (workflow.get(project.id).job.status === 'running') await workflow.control(project.id, { action: 'pause' });
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { id } = await workflow.create({ title: '神一般的室友', script: roommateCase.script });
  await workflow.editNode(id, 'plan', { directorNotes: roommateCase.directorNotes });
  return { workflow, id, open, dataRoot, textCalls, mediaCalls };
}

test('实际文本适配器分四阶段执行，校验通过前零媒体请求，元数据与阶段日志持久化', async t => {
  const gate = Promise.withResolvers();
  const setup = await fixture(t, { hold: stage => stage === 'review' ? gate.promise : undefined, transient: true });
  t.after(() => gate.resolve());
  const { workflow, id, textCalls, mediaCalls } = setup;
  await workflow.control(id, { action: 'run' });
  await waitFor(() => textCalls.includes('review'));
  assert.equal(mediaCalls.length, 0);
  const reviewing = workflow.get(id);
  assert.ok(reviewing.planning.adaptation && reviewing.planning.performance && reviewing.planning.storyboard);
  assert.deepEqual(reviewing.nodes.slice(0, 4).map(node => node.type), ['plan', 'performance', 'storyboard', 'review']);
  assert.deepEqual(reviewing.nodes.slice(0, 4).map(node => node.status), ['done', 'done', 'done', 'running']);
  gate.resolve();
  await waitFor(() => workflow.get(id).job.status === 'done');
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'performance', 'storyboard', 'review']);
  const completed = workflow.get(id);
  assert.equal(completed.planning.status, 'passed');
  const scene = completed.episodes[0].scenes[1];
  assert.equal(scene.shot.pov.characterId, 'b');
  assert.deepEqual(scene.shot.visibleCharacterIds, ['a']);
  assert.equal(scene.shot.speech[0].delivery, 'offscreen');
  assert.match(scene.shot.dialogue, /室友（画外现场对白/);
  const videoCall = mediaCalls.find(args => args.type === 'video' && args.input.scene.id === scene.id);
  assert.match(videoCall.prompt, /允许看向镜头方向/);
  assert.match(videoCall.prompt, /室友（画外现场对白/);
  assert.equal(mediaCalls.filter(args => args.input.imageSize).length, 3, '只生成人物与宿舍，无厕所和纸卷');
  const reopened = await setup.open();
  assert.deepEqual(reopened.get(id).planning, JSON.parse(JSON.stringify(completed.planning)));
  assert.deepEqual(reopened.get(id).episodes[0].scenes[1].shot.pov, scene.shot.pov);
  assert.ok(workflow.logs(id, 'plan').every(log => ['adaptation', 'performance', 'storyboard', 'review'].includes(log.planningStage)));
  assert.equal(workflow.logs(id, 'plan').length, 1);
  assert.equal(workflow.logs(id, 'performance').length, 2);
  assert.equal(workflow.logs(id, 'storyboard').length, 1);
  assert.equal(workflow.logs(id, 'review').length, 1);
  assert.equal(JSON.parse(await readFile(path.join(setup.dataRoot, 'projects.json'), 'utf8')).projects.find(project => project.id === id).planning.status, 'passed');
  await workflow.editNode(id, 'plan', { directorNotes: '新的导演要求' });
  assert.equal(workflow.get(id).planning, undefined);
});

test('旧逐行覆盖失败项目在修订或继续时从新契约重做规划，不携带旧反馈或生成媒体', async t => {
  for (const action of ['repair', 'resume']) await t.test(action, async t => {
    const { id, dataRoot, open, textCalls, mediaCalls } = await fixture(t);
    const filename = path.join(dataRoot, 'projects.json');
    const data = JSON.parse(await readFile(filename, 'utf8'));
    const project = data.projects.find(project => project.id === id);
    const originalScript = project.script;
    project.nodes[0].prompt = legacyPlanningPrompts.plan;
    project.nodes[1].prompt = '用户自定义表演要求';
    project.nodes[0].status = 'error';
    project.job = { status: 'error', nodeId: 'plan', reason: '旧原文覆盖失败' };
    project.planning = { version: 1, status: 'rejected', stage: 'adaptation', feedback: [{ severity: 'error', stage: 'adaptation', code: 'omitted_dialogue', message: '旧逐行规则' }], rejectedOutput: { stage: 'adaptation', value: { sourceUnits: [{ id: 'src_1', treatment: 'context' }] } } };
    await writeFile(filename, JSON.stringify(data));
    const workflow = await open();
    await workflow.control(id, { action });
    await waitFor(() => workflow.get(id).job.status === 'done');
    const result = workflow.get(id);
    assert.equal(result.planning.version, 2);
    assert.equal(result.planning.status, 'passed');
    assert.equal(result.planning.feedback, undefined);
    assert.equal(result.script, originalScript);
    assert.equal(result.nodes[1].prompt, '用户自定义表演要求');
    assert.match(result.nodes[0].prompt, /前十秒/);
    assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review']);
    assert.equal(mediaCalls.length, 0);
    const call = workflow.logs(id).find(log => log.planningStage === 'adaptation');
    const content = JSON.parse(workflow.log(id, call.id).request.body.messages[1].content);
    assert.equal(content.revisionFeedback, undefined);
    assert.equal(content.revisionCandidate, undefined);
    assert.equal(content.sourceDocument, undefined);
  });
});

test('语义校验反复驳回时停止在规划节点，保留意见，禁止图片和视频请求', async t => {
  const { workflow, id, mediaCalls, textCalls } = await fixture(t, { rejectReview: true });
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'error');
  assert.equal(mediaCalls.length, 0);
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review', 'verification']);
  assert.equal(workflow.get(id).planning.status, 'rejected');
  assert.match(workflow.get(id).job.reason, /语义校验未通过/);
  assert.equal(workflow.get(id).nodes.length, 4);
  assert.equal(workflow.get(id).job.failedNodeId, 'review');
});

test('规划阶段暂停后保存已完成改编，继续时从表演节拍开始', async t => {
  const gate = Promise.withResolvers();
  const { workflow, id, textCalls, mediaCalls } = await fixture(t, { hold: stage => stage === 'adaptation' ? gate.promise : undefined });
  t.after(() => gate.resolve());
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => textCalls.length === 1);
  await workflow.control(id, { action: 'pause' });
  gate.resolve();
  await waitFor(() => workflow.get(id).nodes[0].status !== 'running');
  assert.equal(workflow.get(id).job.status, 'paused');
  assert.ok(workflow.get(id).planning.adaptation);
  assert.deepEqual(textCalls, ['adaptation']);
  await workflow.control(id, { action: 'resume' });
  await waitFor(() => workflow.get(id).job.status === 'done');
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.equal(mediaCalls.length, 0, '单独运行规划节点不会自动生成媒体');
});

test('无效 JSON 和错误审查格式持续失败时保存反馈，禁止生成媒体', async t => {
  for (const invalidStage of ['storyboard', 'review']) await t.test(invalidStage, async t => {
    const { workflow, id, mediaCalls, textCalls } = await fixture(t, { invalidStage });
    await workflow.control(id, { action: 'run' });
    await waitFor(() => workflow.get(id).job.status === 'error');
    const project = workflow.get(id);
    assert.equal(mediaCalls.length, 0);
    assert.equal(project.planning.status, 'rejected');
    assert.equal(project.planning.repairFrom, invalidStage);
    assert.equal(project.planning.rejectedOutput.stage, invalidStage);
    assert.equal(textCalls.filter(stage => stage === invalidStage).length, invalidStage === 'storyboard' ? 3 : 2);
    assert.equal(project.nodes.length, 4);
  });
});

test('四节点可单独执行，修改分镜配置仅失效其下游，媒体等待审查通过', async t => {
  const { workflow, id, textCalls, mediaCalls } = await fixture(t);
  for (const [nodeId, stage] of [['plan', 'adaptation'], ['performance', 'performance'], ['storyboard', 'storyboard'], ['review', 'review']]) {
    await workflow.control(id, { action: 'run', nodeId });
    await waitFor(() => workflow.get(id).job.status === 'done');
    assert.equal(textCalls.at(-1), stage);
    assert.equal(mediaCalls.length, 0);
  }
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review']);
  const accepted = structuredClone(workflow.get(id).planning.adaptation);
  await workflow.editNode(id, 'storyboard', { model: 'custom-text-model', revisionInstructions: '补清动作起点与迈步过程。' });
  let project = workflow.get(id);
  assert.deepEqual(project.nodes.slice(0, 4).map(node => node.status), ['done', 'done', 'stale', 'stale']);
  assert.deepEqual(project.planning.adaptation, accepted);
  assert.equal(project.planning.storyboard, undefined);
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => workflow.get(id).job.status === 'done');
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review', 'storyboard', 'review']);
  assert.equal(mediaCalls.length, 0);
  const log = workflow.logs(id, 'storyboard')[0];
  const body = workflow.log(id, log.id).request.body;
  assert.equal(body.model, 'custom-text-model');
  assert.equal(JSON.parse(body.messages[1].content).revisionInstructions, '补清动作起点与迈步过程。');
  for (const nodeId of ['plan', 'performance', 'storyboard', 'review']) await assert.rejects(workflow.deleteNode(id, nodeId), { status: 409 });
});

test('按反馈修订从最早失败阶段重做并复查，保留原剧本且不提交媒体', async t => {
  const { workflow, id, textCalls, mediaCalls } = await fixture(t, { rejectReview: 'once' });
  const original = workflow.get(id).script;
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => workflow.get(id).job.status === 'error');
  await workflow.control(id, { action: 'repair', revisionInstructions: '保留对白，只补清动作准备与信息揭示顺序。' });
  await waitFor(() => workflow.get(id).job.status === 'done');
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review', 'verification', 'storyboard', 'review']);
  const project = workflow.get(id);
  assert.equal(project.planning.status, 'passed');
  assert.equal(project.script, original);
  assert.equal(mediaCalls.length, 0);
  const log = workflow.logs(id, 'storyboard')[0];
  const content = JSON.parse(workflow.log(id, log.id).request.body.messages[1].content);
  assert.equal(content.revisionFeedback[0].code, 'spoiler');
  assert.match(content.revisionInstructions, /保留对白/);
  await assert.rejects(workflow.control(id, { action: 'repair' }), { status: 409 });
});

test('正式工作流开场超过十秒仍完成四阶段，建议与原稿一并持久化，不重写改编', async t => {
  const { workflow, id, textCalls, mediaCalls, open } = await fixture(t, { lateOpening: 'always' });
  const script = workflow.get(id).script;
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => ['done', 'error'].includes(workflow.get(id).job.status));
  const project = workflow.get(id);
  assert.equal(project.job.status, 'done', project.job.reason);
  assert.equal(project.planning.status, 'passed');
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.ok(project.planning.review.issues.some(issue => issue.code === 'late_opening_hook' && issue.severity === 'warning'));
  assert.equal(project.script, script);
  assert.equal(mediaCalls.length, 0);
  assert.equal((await open()).get(id).planning.status, 'passed');
});

test('模型把纯开场超时误报为错误时降为节奏建议，不触发复核、重写或媒体请求', async t => {
  const { workflow, id, textCalls, mediaCalls } = await fixture(t, { lateOpening: 'always', timingReview: true });
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => ['done', 'error'].includes(workflow.get(id).job.status));
  const project = workflow.get(id);
  assert.equal(project.job.status, 'done', project.job.reason);
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.ok(project.planning.review.issues.every(issue => issue.severity === 'warning'));
  assert.equal(mediaCalls.length, 0);
});

test('旧单规划节点迁移为四节点后保留失败意见和已完成阶段，可直接修订', async t => {
  const { workflow, id, dataRoot, open, textCalls, mediaCalls } = await fixture(t, { rejectReview: 'once' });
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => workflow.get(id).job.status === 'error');
  const data = JSON.parse(await readFile(path.join(dataRoot, 'projects.json'), 'utf8'));
  const legacy = data.projects.find(project => project.id === id);
  legacy.nodes = [{ ...legacy.nodes[0], title: '剧本拆解', status: 'error', error: legacy.job.reason, planningStage: 'review' }];
  legacy.job.nodeId = legacy.job.failedNodeId = 'plan';
  legacy.planning.fingerprint = 'legacy-fingerprint';
  await writeFile(path.join(dataRoot, 'projects.json'), JSON.stringify(data));
  const reopened = await open();
  const migrated = reopened.get(id);
  assert.deepEqual(migrated.nodes.map(node => node.status), ['done', 'done', 'done', 'error']);
  assert.equal(migrated.job.failedNodeId, 'review');
  assert.equal(migrated.planning.feedback[0].code, 'spoiler');
  await reopened.control(id, { action: 'repair' });
  await waitFor(() => reopened.get(id).job.status === 'done');
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review', 'verification', 'storyboard', 'review']);
  assert.equal(mediaCalls.length, 0);
});

test('独立复核将无确定矛盾的意见转为建议，保留原意见与复核记录', async t => {
  const { workflow, id, textCalls, mediaCalls } = await fixture(t, { rejectReview: true, verifyVerdict: 'downgrade' });
  await workflow.control(id, { action: 'run', nodeId: 'review' });
  await waitFor(() => workflow.get(id).job.status === 'done');
  const planning = workflow.get(id).planning;
  assert.deepEqual(textCalls, ['adaptation', 'performance', 'storyboard', 'review', 'verification']);
  assert.equal(planning.status, 'passed');
  assert.equal(planning.review.issues[0].severity, 'warning');
  assert.equal(planning.review.verification.originalReview.issues[0].severity, 'error');
  assert.equal(planning.review.verification.decisions[0].verdict, 'downgrade');
  assert.equal(planning.history[0].verification.decisions[0].verdict, 'downgrade');
  assert.equal(mediaCalls.length, 0);
});


test('校验通过的保存时刻暂停仍交接分镜，继续后不丢失媒体任务', async t => {
  let workflow, id;
  const setup = await fixture(t, { onUpdate: async planning => {
    if (planning.status === 'passed') await workflow.control(id, { action: 'pause' });
  } });
  ({ workflow, id } = setup);
  await workflow.control(id, { action: 'run' });
  await waitFor(() => workflow.get(id).job.status === 'paused' && workflow.get(id).nodes.every(node => node.status !== 'running'));
  const paused = workflow.get(id);
  assert.equal(paused.planning.status, 'passed');
  assert.equal(paused.episodes[0].scenes.length, roommateCase.storyboard.episodes[0].scenes.length);
  assert.equal(paused.nodes.filter(node => node.type === 'asset').length, 3);
  assert.equal(setup.mediaCalls.length, 0);
  await workflow.control(id, { action: 'resume' });
  await waitFor(() => workflow.get(id).job.status === 'done');
  assert.equal(setup.mediaCalls.length, 11);
  assert.deepEqual(setup.textCalls, ['adaptation', 'performance', 'storyboard', 'review']);
});
