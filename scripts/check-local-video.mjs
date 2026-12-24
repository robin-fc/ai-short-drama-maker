import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../server/index.mjs';
import { demoProject, planningTypes } from '../server/demo.mjs';
import { localComfy } from '../server/local-comfy.mjs';

const option = name => process.argv[process.argv.indexOf(name) + 1];
if (!process.argv.includes('--image')) throw new Error('请通过 --image 指定一张本地分镜图片。');
const image = path.resolve(option('--image'));
const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const dataRoot = path.join(projectRoot, '.data', `local-video-check-${Date.now()}`);
await mkdir(path.join(dataRoot, 'media'), { recursive: true });
const filename = `${randomUUID()}${path.extname(image)}`;
await copyFile(image, path.join(dataRoot, 'media', filename));
const seed = demoProject();
seed.id = 'local-video-check'; seed.title = '本地视频接入验收'; seed.mode = 'live'; seed.aspect = '9:16';
seed.job = { status: 'idle' };
const prompt = process.argv.includes('--prompt') ? option('--prompt')
  : '保持首帧的人物身份、服装和宿舍空间不变。坐在椅子上手持手机的男子缓慢抬眼看向对面室友，轻微挑眉，双手保持握持同一部手机。镜头缓慢向他推进。一个连续镜头，无字幕，无切换。';
const scene = seed.episodes[0].scenes[0];
Object.assign(scene, { title: '本地图生视频', description: prompt, videoPrompt: prompt, duration: 5 });
seed.episodes = [{ ...seed.episodes[0], scenes: [scene] }];
seed.nodes = seed.nodes.filter(node => planningTypes.includes(node.type) || node.sceneId === scene.id);
const firstFrame = seed.nodes.find(node => node.type === 'image');
firstFrame.title = scene.title;
firstFrame.asset = { url: `/media/${filename}` };
const video = seed.nodes.find(node => node.type === 'video');
video.title = scene.title; video.status = 'idle'; video.prompt = prompt; delete video.asset;
await writeFile(path.join(dataRoot, 'projects.json'), JSON.stringify({ projects: [seed], logs: [] }));
// An isolated data set and ephemeral HTTP port keep acceptance out of user projects.
const server = await createApp({ dataRoot });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const api = async (tail, data) => {
  const response = await fetch(`${base}/api${tail}`, data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const output = await response.json();
  if (!response.ok) throw new Error(output.error || `HTTP ${response.status}`);
  return output;
};
const result = { dataRoot, startedAt: new Date().toISOString(), before: await api('/comfyui') };
try {
  const start = Date.now();
  await api(`/projects/${seed.id}/control`, { action: 'run', nodeId: video.id, downstream: false });
  let last = 0;
  for (;;) {
    const project = await api(`/projects/${seed.id}`);
    const node = project.nodes.find(node => node.id === video.id);
    const elapsed = (Date.now() - start) / 1000;
    if (elapsed - last >= 25) { console.log(`${elapsed.toFixed(0)}s: ${node.status}`); last = elapsed; }
    if (node.status === 'error' || project.job.status === 'error') throw new Error(node.error || project.job.reason);
    if (node.status === 'done' && project.job.status !== 'running') { result.asset = node.asset; break; }
    if (elapsed > 1800) throw new Error('验收超过 30 分钟。');
    await sleep(1000);
  }
  result.elapsedSeconds = (Date.now() - start) / 1000;
  result.generated = await api('/comfyui');
  result.logs = await api(`/projects/${seed.id}/logs`);
  assert.ok(result.logs.length && result.logs.every(log => log.provider === 'comfyui'));
  if (result.generated.managed) {
    result.stopped = await api('/comfyui', { action: 'stop' });
    assert.equal(result.stopped.running, false);
  }
  const media = await fetch(`${base}${result.asset.url}`, { headers: { Range: 'bytes=0-31' } });
  assert.equal(media.status, 206);
  assert.equal(Buffer.from(await media.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
  result.mediaAvailableAfterStop = true;
  result.export = await api(`/projects/${seed.id}/export`, { native: false });
  assert.ok(result.export.downloadPath);
  const archive = await fetch(`${base}${result.export.downloadPath}`);
  assert.equal(archive.status, 200);
  result.success = true;
  await writeFile(path.join(dataRoot, 'result.json'), JSON.stringify(result, null, 2));
  const { logs, ...summary } = result;
  console.log(JSON.stringify({ ...summary, requestCount: logs.length }, null, 2));
} finally {
  await localComfy.close();
  await new Promise(resolve => server.close(resolve));
}
