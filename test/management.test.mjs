import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { pasteNodes } from '../server/canvas.mjs';
import { demoProject } from '../server/demo.mjs';
import { createApp } from '../server/index.mjs';
import { openWorkflow } from '../server/workflow.mjs';

async function fixture(t) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'taleframe-management-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const project = demoProject();
  project.visualAssets = [{ id: 'character', kind: 'character', name: '阿雨', description: '雨衣女子' }];
  project.nodes.push({ id: 'asset-character', visualAssetId: 'character', type: 'asset', status: 'done', asset: { url: '/assets/demo-1.jpg' } });
  project.episodes[0].scenes[0].visualAssetIds = ['character'];
  project.nodes.find((node) => node.id === 'image-s02').asset.referenceSceneIds = ['s01'];
  await writeFile(path.join(dataRoot, 'projects.json'), JSON.stringify({ projects: [project], logs: [{ id: 'log', projectId: 'demo' }] }));
  const open = () => openWorkflow({ dataRoot, mediaRoot: path.join(dataRoot, 'media') });
  return { dataRoot, open, workflow: await open() };
}

test('项目管理 API 支持重命名、删除全部项目、持久化空列表和重新创建', async (t) => {
  const { dataRoot, open } = await fixture(t);
  const server = await createApp({ dataRoot });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (tail, method = 'GET', data) => fetch(`http://127.0.0.1:${server.address().port}/api/projects${tail}`, {
    method, headers: data ? { 'content-type': 'application/json' } : undefined, body: data ? JSON.stringify(data) : undefined,
  });
  const renamed = await request('/demo', 'PATCH', { title: '新名称' });
  assert.equal((await renamed.json()).title, '新名称');
  assert.equal((await request('/demo/nodes/video-s01', 'DELETE')).status, 200);
  assert.equal((await request('/demo/nodes/video-s01', 'DELETE')).status, 404);
  assert.equal((await request('/demo', 'DELETE')).status, 200);
  assert.equal((await request('/demo')).status, 404);
  assert.deepEqual(await (await request('')).json(), []);
  const restored = await open();
  assert.deepEqual(restored.list(), []);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataRoot, 'projects.json'), 'utf8')).logs, []);
  const created = await request('', 'POST', { title: '重新开始', script: '一段新的故事' });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).title, '重新开始');
});

test('删除分镜图清理对应视频和连续性引用，保留分镜信息供补全并持久化', async (t) => {
  const { workflow, open } = await fixture(t);
  await assert.rejects(workflow.deleteNode('demo', 'plan'), { status: 409 });
  const originalScene = structuredClone(workflow.get('demo').episodes[0].scenes[0]);
  const result = await workflow.deleteNode('demo', 'image-s01');
  assert.ok(!result.nodes.some((node) => node.sceneId === 's01'));
  assert.ok(result.episodes[0].scenes.some((scene) => scene.id === 's01'));
  assert.equal(result.episodes[0].scenes[0].imagePrompt, originalScene.imagePrompt);
  assert.equal(result.episodes[0].scenes[0].description, originalScene.description);
  assert.equal(result.nodes.find((node) => node.id === 'image-s02').status, 'stale');
  assert.equal(result.nodes.find((node) => node.id === 'video-s02').status, 'stale');
  assert.deepEqual(result.nodes.find((node) => node.id === 'image-s02').asset.referenceSceneIds, []);
  assert.equal(result.nodes.find((node) => node.id === 'video-s03').status, 'done');
  assert.deepEqual((await open()).get('demo'), result);
  assert.equal(result.job.status, 'idle');
});

test('删除素材节点移除所有引用，删除视频保留分镜图并允许继续运行', async (t) => {
  const { workflow } = await fixture(t);
  const result = await workflow.deleteNode('demo', 'asset-character');
  assert.deepEqual(result.visualAssets, []);
  assert.deepEqual(result.episodes[0].scenes[0].visualAssetIds, []);
  assert.equal(result.nodes.find((node) => node.id === 'image-s01').status, 'stale');
  assert.equal(result.nodes.find((node) => node.id === 'video-s02').status, 'stale');
  const after = await workflow.deleteNode('demo', 'video-s03');
  assert.ok(after.nodes.some((node) => node.id === 'image-s03'));
  assert.ok(after.episodes[0].scenes.some((scene) => scene.id === 's03'));
  await workflow.control('demo', { action: 'run' });
  for (let i = 0; i < 300 && workflow.get('demo').job.status === 'running'; i++) await setTimeout(10);
  assert.equal(workflow.get('demo').job.status, 'done');
  assert.equal(workflow.get('demo').nodes.find((node) => node.id === 'video-s03').status, 'done');
});

test('运行中及暂停后尚未完成的节点阻止删除项目和节点', async (t) => {
  const { workflow } = await fixture(t);
  await workflow.control('demo', { action: 'retry', nodeId: 'image-s01' });
  await assert.rejects(workflow.deleteProject('demo'), { status: 409 });
  await assert.rejects(workflow.deleteNode('demo', 'video-s03'), { status: 409 });
  await workflow.control('demo', { action: 'pause' });
  await assert.rejects(workflow.deleteProject('demo'), { status: 409 });
  for (let i = 0; i < 100 && workflow.get('demo').nodes.some((node) => node.status === 'running'); i++) await setTimeout(10);
  await setTimeout(0);
  await workflow.deleteProject('demo');
  assert.deepEqual(workflow.list(), []);
});

test('批量删除原子校验、去重和保护起点，撤销重做恢复完整关联', async (t) => {
  const { workflow, open } = await fixture(t);
  const original = structuredClone(workflow.get('demo'));
  await assert.rejects(workflow.canvasCommand('demo', { action: 'delete', nodeIds: ['video-s03', 'missing'] }), { status: 404 });
  assert.deepEqual(workflow.get('demo'), original);
  const { project } = await workflow.canvasCommand('demo', { action: 'delete', nodeIds: ['plan', 'image-s01', 'video-s01', 'image-s01', 'asset-character'] });
  assert.ok(project.nodes.some(({ id }) => id === 'plan'));
  assert.ok(!project.nodes.some(({ id }) => ['image-s01', 'video-s01', 'asset-character'].includes(id)));
  assert.deepEqual(project.visualAssets, []);
  const undone = await workflow.canvasCommand('demo', { action: 'undo' });
  assert.deepEqual(undone.project.nodes, original.nodes);
  assert.deepEqual(undone.project.episodes, original.episodes);
  assert.deepEqual(undone.project.visualAssets, original.visualAssets);
  const redone = await workflow.canvasCommand('demo', { action: 'redo' });
  assert.deepEqual(redone.project.nodes, project.nodes);
  assert.deepEqual((await open()).get('demo'), redone.project);
});

test('多节点移动、编组与解组可撤销，后续编辑阻止恢复旧画布', async (t) => {
  const { workflow } = await fixture(t);
  const nodeIds = ['image-s01', 'video-s01'];
  const grouped = await workflow.canvasCommand('demo', { action: 'group', nodeIds });
  const members = grouped.project.nodes.filter(({ id }) => nodeIds.includes(id));
  assert.ok(members[0].groupId);
  assert.equal(members[0].groupId, members[1].groupId);
  await workflow.canvasCommand('demo', { action: 'move', positions: [{ id: nodeIds[0], x: -8, y: 5 }, { id: nodeIds[1], x: 270, y: 5 }] });
  const restored = await workflow.canvasCommand('demo', { action: 'undo' });
  assert.equal(restored.project.nodes.find(({ id }) => id === nodeIds[0]).x, undefined);
  const ungrouped = await workflow.canvasCommand('demo', { action: 'ungroup', nodeIds: [nodeIds[0]] });
  assert.ok(ungrouped.project.nodes.filter(({ id }) => nodeIds.includes(id)).every((node) => !node.groupId));
  await workflow.editNode('demo', nodeIds[0], { prompt: '新的首帧提示词' });
  await assert.rejects(workflow.canvasCommand('demo', { action: 'undo' }), { status: 409 });
  assert.equal(workflow.get('demo').nodes.find(({ id }) => id === nodeIds[0]).prompt, '新的首帧提示词');
});

test('复制和剪切可跨项目粘贴，重建素材引用与分镜依赖并可撤销', async (t) => {
  const { workflow } = await fixture(t);
  const clip = await workflow.canvasCommand('demo', { action: 'copy', nodeIds: ['asset-character', 'image-s01', 'video-s01'] });
  const target = await workflow.create({ script: '新的项目' });
  const pasted = await workflow.canvasCommand(target.id, { action: 'paste', clipboardId: clip.clipboardId, episodeId: target.episodes[0].id });
  assert.equal(pasted.project.episodes[0].scenes.length, 1);
  assert.equal(pasted.selectedIds.length, 3);
  const scene = pasted.project.episodes[0].scenes[0];
  assert.notEqual(scene.id, 's01');
  assert.notEqual(scene.visualAssetIds[0], 'character');
  assert.equal(scene.visualAssetIds[0], pasted.project.visualAssets[0].id);
  assert.deepEqual(pasted.project.nodes.filter(({ sceneId }) => sceneId === scene.id).map(({ type }) => type), ['image', 'video']);
  await workflow.canvasCommand(target.id, { action: 'undo' });
  assert.equal(workflow.get(target.id).nodes.length, 4);
  const cut = await workflow.canvasCommand('demo', { action: 'cut', nodeIds: ['image-s01', 'video-s01'] });
  assert.ok(!cut.project.nodes.some(({ sceneId }) => sceneId === 's01'));
  const returned = await workflow.canvasCommand('demo', { action: 'paste', clipboardId: cut.clipboardId, episodeId: 'e01' });
  assert.equal(returned.project.episodes[0].scenes.length, 3);
  assert.ok(returned.project.nodes.some(({ type, sceneId }) => type === 'video' && sceneId === returned.project.episodes[0].scenes.at(-1).id));
});

test('素材库汇总节点位置持久化，参与批量移动及撤销重做', async (t) => {
  const { workflow, open } = await fixture(t);
  const positions = [{ id: '__library__', x: -120, y: 360 }, { id: 'image-s01', x: 600, y: 400 }];
  await workflow.canvasCommand('demo', { action: 'move', positions });
  assert.deepEqual((await open()).get('demo').canvasLayout.library, { x: -120, y: 360 });
  await workflow.canvasCommand('demo', { action: 'undo' });
  assert.deepEqual(workflow.get('demo').canvasLayout, {});
  assert.equal(workflow.get('demo').nodes.find(({ id }) => id === 'image-s01').x, undefined);
  await workflow.canvasCommand('demo', { action: 'redo' });
  assert.deepEqual(workflow.get('demo').canvasLayout.library, { x: -120, y: 360 });
  const before = structuredClone(workflow.get('demo'));
  await assert.rejects(workflow.canvasCommand('demo', { action: 'move', positions: [{ id: '__library__', x: 0, y: 0 }, { id: 'missing', x: 1, y: 1 }] }), { status: 404 });
  assert.deepEqual(workflow.get('demo'), before);
});


test('跨项目粘贴同步人物素材、入镜、视角和声音引用，保留叙事 ID', () => {
  const source = demoProject(), target = demoProject();
  target.id = 'other-project';
  source.visualAssets = [{ id: 'actor', kind: 'character', name: '阿雨', description: '雨衣女子' }];
  source.episodes[0].scenes[0].visualAssetIds = ['actor'];
  source.episodes[0].scenes[0].shot = {
    visibleCharacterIds: ['actor'], pov: { type: 'subjective', characterId: 'actor' },
    beatIds: ['beat_1'], speech: [{ eventId: 'event_1', speakerId: 'actor', listenerId: 'actor', text: '等我。' }],
  };
  const original = structuredClone(source);
  pasteNodes(target, source, [source.nodes.find(node => node.id === 'image-s01')], target.episodes[0].id);
  const scene = target.episodes[0].scenes.at(-1);
  const actorId = scene.visualAssetIds[0];
  assert.notEqual(actorId, 'actor');
  assert.equal(target.visualAssets.find(asset => asset.id === actorId).name, '阿雨');
  assert.deepEqual(scene.shot.visibleCharacterIds, [actorId]);
  assert.equal(scene.shot.pov.characterId, actorId);
  assert.equal(scene.shot.speech[0].speakerId, actorId);
  assert.equal(scene.shot.speech[0].listenerId, actorId);
  assert.equal(scene.shot.speech[0].eventId, 'event_1');
  assert.deepEqual(scene.shot.beatIds, ['beat_1']);
  assert.deepEqual(source, original);
});
