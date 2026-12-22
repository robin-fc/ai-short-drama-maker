import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODELS, generate, listProviders } from '../server/providers.mjs';
import { createTransport } from '../server/transport.mjs';
import { planPrompt } from '../server/demo.mjs';
import { planningFingerprint, validatePlanning, PLANNING_VERSION } from '../server/planning.mjs';
import { roommateCase, quietCase } from '../test/fixtures/planning-cases.mjs';

const args = process.argv.slice(2);
if (!args.includes('--live')) {
  console.log('真实文本验证：node scripts/evaluate-planning.mjs --live --case roommate-directed|roommate-source|quiet');
  console.log('仅请求改编、节拍、分镜和语义审查；不生成图片或视频。结果保存到 .data/evaluations。');
} else {
  const selected = args[args.indexOf('--case') + 1];
  const cases = { 'roommate-directed': roommateCase, 'roommate-source': { ...roommateCase, directorNotes: '' }, quiet: quietCase };
  const projectIndex = args.indexOf('--project');
  const projectId = projectIndex >= 0 ? args[projectIndex + 1] : undefined;
  if (!projectId && !Object.hasOwn(cases, selected)) throw new Error('请用 --case 选择验证案例，或 --project 指定本地项目 ID。');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const saved = await readFile(path.join(root, '.data', 'credentials.json'), 'utf8').then(JSON.parse, error => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  });
  const provider = listProviders().find(item => item.id === DEFAULT_MODELS.plan.provider);
  if (saved[provider.keyEnv] && !process.env[provider.keyEnv]) process.env[provider.keyEnv] = saved[provider.keyEnv];
  if (provider.endpoints?.some(item => item.url === saved[provider.baseEnv]) && !process.env[provider.baseEnv]) process.env[provider.baseEnv] = saved[provider.baseEnv];
  const project = projectId ? JSON.parse(await readFile(path.join(root, '.data', 'projects.json'), 'utf8')).projects.find(project => project.id === projectId) : undefined;
  if (projectId && !project) throw new Error('本地项目不存在');
  const folder = path.join(root, '.data', 'evaluations', `${projectId || selected}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const resumeIndex = args.indexOf('--resume');
  let checkpoint;
  if (resumeIndex >= 0) {
    const source = path.resolve(root, args[resumeIndex + 1] || '');
    const evaluations = path.join(root, '.data', 'evaluations');
    if (!source.startsWith(`${evaluations}${path.sep}`)) throw new Error('--resume 仅支持 .data/evaluations 内的评估目录。');
    checkpoint = JSON.parse(await readFile(path.join(source, 'planning.json'), 'utf8'));
  }
  await mkdir(folder, { recursive: true });
  const logs = [];
  const meta = { type: 'plan', case: selected };
  const request = createTransport(meta, async log => {
    const index = logs.findIndex(item => item.id === log.id);
    if (index < 0) logs.push(log); else logs[index] = log;
    await writeFile(path.join(folder, 'calls.json'), JSON.stringify(logs, null, 2));
  });
  let planning;
  try {
    const fixture = project ? { script: project.script, directorNotes: project.nodes.find(node => node.type === 'plan')?.directorNotes || '' } : cases[selected];
    const evaluationInput = { title: project?.title || (selected === 'quiet' ? '未寄出的信' : '神一般的室友'), script: fixture.script, directorNotes: fixture.directorNotes, aspect: project?.aspect || '9:16' };
    if (args.includes('--reuse-creative') && !checkpoint) {
      if (!project?.planning?.adaptation || !project?.planning?.performance) throw new Error('项目没有可复用的改编和节拍');
      const creative = { adaptation: project.planning.adaptation, performance: project.planning.performance };
      const issues = validatePlanning(creative);
      if (issues.length) throw new Error('现有创作阶段未通过当前校验：' + JSON.stringify(issues));
      checkpoint = { version: PLANNING_VERSION, fingerprint: planningFingerprint(evaluationInput, planPrompt, DEFAULT_MODELS.plan.provider, DEFAULT_MODELS.plan.model), history: [], ...creative };
      console.log('复用经当前校验通过的项目改编与节拍，从逐场分镜开始');
    }
    const output = await generate({ type: 'plan', prompt: planPrompt, input: { ...evaluationInput, ...(checkpoint && { planning: checkpoint }) }, request,
      onPlanningUpdate: async state => {
        const changed = planning?.stage !== state.stage || planning?.status !== state.status;
        planning = state; meta.planningStage = state.stage;
        meta.planningSceneId = state.stage === 'performance' ? state.performanceProgress?.currentSceneId : state.storyboardProgress?.currentSceneId;
        meta.planningUnitId = state.stage === 'storyboard' ? state.storyboardProgress?.currentUnitId : undefined;
        await writeFile(path.join(folder, 'planning.json'), JSON.stringify(state, null, 2));
        const progress = state.stage === 'performance' ? state.performanceProgress : state.stage === 'storyboard' ? state.storyboardProgress : undefined;
        if (changed || progress) console.log(`${state.stage}: ${state.status} ${progress ? `${progress.completed}/${progress.total} ${progress.currentUnitId || progress.currentSceneId || ''}` : ''}`);
      },
    });
    await writeFile(path.join(folder, 'result.json'), JSON.stringify(output, null, 2));
    console.log(JSON.stringify({ status: output.planning.status, scenes: output.planning.adaptation.scenes.length, beats: output.planning.performance.scenes.flatMap(scene => scene.beats).length,
      shots: output.episodes.flatMap(episode => episode.scenes).length, reviews: output.planning.history, output: folder }));
  } catch (error) {
    console.error(JSON.stringify({ status: 'failed', message: error.message, issues: error.issues, output: folder }));
    process.exitCode = 1;
  }
}
