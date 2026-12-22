import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openWorkflow } from '../server/workflow.mjs';
import { generate, listProviders } from '../server/providers.mjs';
import { validatePlanning, planningFingerprint } from '../server/planning.mjs';

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
if (!args.includes('--live') || !option('--project') || !option('--planning')) throw new Error('用法：node scripts/verify-project.mjs --live --project ID --planning .data/evaluations/.../result.json [--resume DIR]');
const root = fileURLToPath(new URL('..', import.meta.url));
const evaluations = path.join(root, '.data', 'evaluations');
const withinEvaluations = value => {
  const resolved = path.resolve(root, value);
  if (!resolved.startsWith(evaluations + path.sep)) throw new Error('验证产物必须位于 .data/evaluations 内');
  return resolved;
};
const source = JSON.parse(await readFile(path.join(root, '.data', 'projects.json'), 'utf8')).projects.find(project => project.id === option('--project'));
if (!source) throw new Error('项目不存在');
const output = JSON.parse(await readFile(withinEvaluations(option('--planning')), 'utf8'));
if (output.planning?.status !== 'passed' || validatePlanning(output.planning).length) throw new Error('必须先取得程序与语义审查通过的完整规划');
const saved = JSON.parse(await readFile(path.join(root, '.data', 'credentials.json'), 'utf8'));
for (const provider of listProviders()) for (const key of [provider.keyEnv, provider.baseEnv].filter(Boolean)) if (saved[key] && !process.env[key]) process.env[key] = saved[key];
const folder = option('--resume') ? withinEvaluations(option('--resume')) : path.join(evaluations, `end-to-end-${Date.now()}`);
await mkdir(folder, { recursive: true });
let importedStages = 0;
const workflow = await openWorkflow({ dataRoot: folder, mediaRoot: path.join(folder, 'media'), runModel: async request => {
  if (request.type !== 'plan') return generate(request);
  // These four stages were generated and reviewed live by the planning run.
  // Import the verified checkpoint through the normal workflow handoff; all
  // image/video requests below use the real adapter, transport and persistence.
  importedStages++;
  const checkpoint = structuredClone(output);
  checkpoint.planning.fingerprint = planningFingerprint(request.input, request.prompt, request.provider, request.model);
  return checkpoint;
} });
let project;
if (option('--resume')) project = workflow.list().find(project => project.title === source.title && project.mode !== 'demo');
else {
  project = await workflow.create({ title: source.title, script: source.script, aspect: source.aspect });
  const plan = source.nodes.find(node => node.type === 'plan');
  if (plan?.directorNotes) await workflow.editNode(project.id, 'plan', { directorNotes: plan.directorNotes });
}
if (!project) throw new Error('没有找到可恢复的验证项目');
if (option('--resume')) {
  const current = workflow.get(project.id);
  if (current.script !== source.script || JSON.stringify(current.planning?.storyboard) !== JSON.stringify(output.planning.storyboard)) throw new Error('恢复目录与所选原稿或规划不匹配');
}
if (option('--video-provider')) {
  if (!option('--video-model')) throw new Error('切换验证渠道须明确指定 --video-model');
  for (const node of workflow.get(project.id).nodes.filter(node => node.type === 'video' && node.status !== 'done')) await workflow.editNode(project.id, node.id, { provider: option('--video-provider'), model: option('--video-model') });
}
await workflow.control(project.id, { action: option('--resume') ? 'resume' : 'run' });
console.log(JSON.stringify({ folder, projectId: project.id, title: source.title, planningCheckpoint: option('--planning') }));
let signature = '', lastReport = 0;
for (;;) {
  const current = workflow.get(project.id);
  const counts = Object.fromEntries(['plan', 'performance', 'storyboard', 'review', 'asset', 'image', 'video'].map(type => [type, {
    done: current.nodes.filter(node => node.type === type && node.status === 'done').length,
    total: current.nodes.filter(node => node.type === type).length,
  }]));
  const running = current.nodes.find(node => node.status === 'running');
  const next = JSON.stringify({ status: current.job.status, counts, running: running?.title });
  if (next !== signature || Date.now() - lastReport > 30_000) { console.log(next); signature = next; lastReport = Date.now(); }
  if (current.job.status === 'error' || current.job.status === 'done') {
    const report = { title: source.title, sourceProjectId: source.id, projectId: project.id, status: current.job.status,
      counts, importedPlanningStages: importedStages, folder, failure: current.job.reason,
      videoProviderOverride: option('--video-provider'), videoModelOverride: option('--video-model'),
      logs: workflow.logs(project.id).map(log => ({ id: log.id, type: log.type, status: log.status, provider: log.provider })) };
    await writeFile(path.join(folder, 'verification-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    if (current.job.status === 'error') process.exitCode = 1;
    break;
  }
  await delay(1000);
}
