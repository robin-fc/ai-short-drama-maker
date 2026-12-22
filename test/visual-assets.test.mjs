import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { demoProject } from '../server/demo.mjs';
import { createApp } from '../server/index.mjs';
import { openWorkflow } from '../server/workflow.mjs';

test('素材 API 改名换图同步引用、保留成片并持久化，拒绝无效及运行中修改', async t => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'taleframe-asset-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const seed = demoProject();
  seed.visualAssets = [{ id: 'chair', kind: 'prop', name: '黑色折叠椅', description: '黑色金属椅' }];
  seed.nodes.push({ id: 'chair-node', type: 'asset', visualAssetId: 'chair', title: '黑色折叠椅', prompt: '黑色折叠椅：黑色金属椅', status: 'done', asset: { url: '/assets/demo-1.jpg' } });
  const scene = seed.episodes[0].scenes[0];
  scene.visualAssetIds = ['chair']; scene.description = '坐在黑色折叠椅上';
  scene.shot = { startState: '黑色金属椅', speech: [{ text: '黑色折叠椅' }] };
  seed.nodes.find(n => n.id === 'image-s01').prompt = '黑色折叠椅：黑色金属椅';
  await writeFile(path.join(dataRoot, 'projects.json'), JSON.stringify({ projects: [seed], logs: [] }));
  const server = await createApp({ dataRoot });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const patch = data => fetch(`http://127.0.0.1:${server.address().port}/api/projects/demo/visual-assets/chair`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1sAAAAASUVORK5CYII=';
  const response = await patch({ name: '木制靠背椅', description: '原木椅背', image });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.visualAssets[0].id, 'chair');
  assert.equal(result.nodes.find(n => n.id === 'chair-node').title, '木制靠背椅');
  const media = result.nodes.find(n => n.id === 'chair-node').asset;
  assert.match(media.url, /^\/media\/.+\.png$/);
  assert.ok((await readFile(path.join(dataRoot, media.url))).length);
  assert.equal(result.nodes.find(n => n.id === 'image-s01').prompt, '木制靠背椅：原木椅背');
  assert.equal(result.episodes[0].scenes[0].shot.startState, '原木椅背');
  assert.equal(result.episodes[0].scenes[0].shot.speech[0].text, '黑色折叠椅');
  for (const node of seed.nodes.filter(n => ['image', 'video'].includes(n.type))) {
    const after = result.nodes.find(n => n.id === node.id);
    assert.deepEqual(after.asset, node.asset);
    assert.equal(after.status, node.status);
  }
  assert.deepEqual(result.episodes[0].scenes[0].visualAssetIds, ['chair']);
  assert.equal(result.job.status, seed.job.status);
  assert.equal((await patch({ name: '' })).status, 400);
  assert.equal((await patch({ image: 'data:image/png;base64,YmFk' })).status, 400);
  const workflow = await openWorkflow({ dataRoot, mediaRoot: path.join(dataRoot, 'media') });
  assert.deepEqual(workflow.get('demo'), result);
  const renamed = await workflow.editVisualAsset('demo', 'chair', { name: '扶手椅' });
  assert.equal(renamed.nodes.find(n => n.id === 'chair-node').status, 'stale');
  assert.equal(renamed.nodes.find(n => n.id === 'image-s01').status, 'done');
  await workflow.control('demo', { action: 'retry', nodeId: 'image-s01' });
  await assert.rejects(workflow.editVisualAsset('demo', 'chair', { name: '新椅子' }), { status: 409 });
  await workflow.control('demo', { action: 'pause' });
  while (workflow.get('demo').nodes.some(node => node.status === 'running')) await new Promise(resolve => setTimeout(resolve, 10));
});

test('同步仅修改关联分镜，保留 ID、对白、原稿和其他素材，正确处理特殊字符', async () => {
  const { syncVisualAsset } = await import('../server/visual-assets.mjs');
  const definition = { id: 'chair', kind: 'prop', name: '椅子(A)+', description: '旧木椅' };
  const linked = { id: 's1', visualAssetIds: ['chair'], description: '椅子(A)+：旧木椅', shot: { locationId: '椅子(A)+', speech: [{ text: '椅子(A)+' }] } };
  const unrelated = { id: 's2', visualAssetIds: [], description: '椅子(A)+' };
  const project = { script: '椅子(A)+', visualAssets: [definition], episodes: [{ scenes: [linked, unrelated] }], nodes: [
    { type: 'asset', visualAssetId: 'chair', prompt: '椅子(A)+：旧木椅', status: 'idle' },
  ], planning: { storyboard: { visualAssets: [structuredClone(definition)], episodes: [{ scenes: [structuredClone(linked)] }] } } };
  syncVisualAsset(project, definition, { name: '新椅子', description: '新木椅' });
  assert.equal(linked.description, '新椅子：新木椅');
  assert.equal(unrelated.description, '椅子(A)+');
  assert.equal(linked.shot.locationId, '椅子(A)+');
  assert.equal(project.script, '椅子(A)+');
  assert.equal(project.planning.storyboard.visualAssets[0].name, '新椅子');
  assert.equal(project.planning.storyboard.episodes[0].scenes[0].description, '新椅子：新木椅');
});
