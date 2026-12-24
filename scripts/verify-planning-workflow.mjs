import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openWorkflow } from '../server/workflow.mjs';
import { generate, listProviders } from '../server/providers.mjs';
import { validatePlanning } from '../server/planning.mjs';

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
if (!args.includes('--live') || !option('--project')) throw new Error('用法：node scripts/verify-planning-workflow.mjs --live --project ID [--resume .data/evaluations/目录]');
const root = fileURLToPath(new URL('..', import.meta.url));
const evaluations = path.join(root, '.data', 'evaluations');
const source = JSON.parse(await readFile(path.join(root, '.data', 'projects.json'), 'utf8')).projects.find(project => project.id === option('--project'));
if (!source) throw new Error('本地项目不存在');
const saved = JSON.parse(await readFile(path.join(root, '.data', 'credentials.json'), 'utf8'));
for (const provider of listProviders()) for (const key of [provider.keyEnv, provider.baseEnv].filter(Boolean)) {
  if (saved[key] && !process.env[key]) process.env[key] = saved[key];
}
const folder = option('--resume') ? path.resolve(root, option('--resume')) : path.join(evaluations, `planning-workflow-${Date.now()}`);
if (!folder.startsWith(evaluations + path.sep)) throw new Error('验证目录必须位于 .data/evaluations 内');
await mkdir(folder, { recursive: true });
if (!option('--resume')) {
  if (source.job.status === 'running' || source.nodes.some(node => node.status === 'running')) throw new Error('原项目尚有运行中的任务，请等待完成后验收');
  // Preserve the actual failed candidate, feedback, settings and screenplay.
  // The production workflow performs invalidation and recovery itself.
  await writeFile(path.join(folder, 'projects.json'), JSON.stringify({ projects: [source], logs: [] }, null, 2));
}
let mediaCalls = 0;
const workflow = await openWorkflow({ dataRoot: folder, mediaRoot: path.join(folder, 'media'), runModel: async request => {
  if (request.type !== 'plan') { mediaCalls++; throw new Error('规划验收不应请求媒体'); }
  return generate(request);
} });
const initial = workflow.get(source.id);
if (initial.script !== source.script) throw new Error('恢复目录的原稿与当前项目不同');
if (initial.planning?.status !== 'passed') await workflow.control(source.id, { action: initial.planning?.feedback?.some(issue => issue.severity === 'error') ? 'repair' : 'run', nodeId: 'review' });
console.log(JSON.stringify({ folder, sourceProjectId: source.id, title: source.title, mode: 'production-workflow-planning-only' }));
let signature = '', lastReport = 0;
for (;;) {
  const current = workflow.get(source.id);
  const progress = current.planning?.stage === 'performance' ? current.planning.performanceProgress : current.planning?.stage === 'storyboard' ? current.planning.storyboardProgress : undefined;
  const status = { job: current.job.status, stage: current.planning?.stage, status: current.planning?.status,
    completed: progress?.completed, total: progress?.total, unit: progress?.currentUnitId || progress?.currentSceneId };
  const next = JSON.stringify(status);
  if (next !== signature || Date.now() - lastReport > 30_000) { console.log(next); signature = next; lastReport = Date.now(); }
  if (['error', 'done', 'paused'].includes(current.job.status)) {
    const issues = current.planning?.status === 'passed' ? validatePlanning(current.planning) : current.planning?.feedback || [];
    const logs = workflow.logs(source.id);
    const reopened = await openWorkflow({ dataRoot: folder, mediaRoot: path.join(folder, 'media') });
    const persisted = reopened.get(source.id);
    const passed = current.job.status === 'done' && current.planning?.status === 'passed' && !issues.length && mediaCalls === 0
      && current.script === source.script && persisted.planning?.status === 'passed';
    const report = { passed, sourceProjectId: source.id, title: source.title, folder, status: current.job.status,
      planningStatus: current.planning?.status, issues, failure: current.job.reason, mediaCalls, sourceUnchanged: current.script === source.script,
      persistedStatus: persisted.planning?.status, timingWarnings: current.planning?.review?.issues?.filter(issue => issue.code === 'late_opening_hook') || [], scenes: current.planning?.adaptation?.scenes?.length,
      shots: current.episodes.flatMap(episode => episode.scenes).length,
      nodes: current.nodes.filter(node => ['plan', 'performance', 'storyboard', 'review'].includes(node.type)).map(node => ({ type: node.type, status: node.status })),
      calls: logs.map(log => ({ id: log.id, stage: log.planningStage, sceneId: log.planningSceneId, unitId: log.planningUnitId, status: log.status, usage: log.usage })) };
    await writeFile(path.join(folder, 'verification-report.json'), JSON.stringify(report, null, 2));
    if (passed) await writeFile(path.join(folder, 'result.json'), JSON.stringify({ ...current.planning.storyboard, planning: current.planning }, null, 2));
    console.log(JSON.stringify(report));
    if (!passed) process.exitCode = 1;
    break;
  }
  await delay(1000);
}
