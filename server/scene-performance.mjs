import { createHash } from 'node:crypto';
import { validatePlanning, PlanningOutputError, PlanningValidationError } from './planning.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
export async function generateScenePerformance({ state, input, prompt, provider, model, complete, update }) {
  const upstreamIssues = validatePlanning({ adaptation: state.adaptation });
  if (upstreamIssues.length) throw new PlanningValidationError(upstreamIssues);
  const fingerprint = createHash('sha256').update(JSON.stringify([1, state.adaptation, prompt, provider, model, input.revisionInstructions])).digest('hex');
  const progress = state.performanceProgress?.fingerprint === fingerprint ? state.performanceProgress : { version: 1, fingerprint, accepted: {}, completed: 0 };
  state.performanceProgress = progress;
  progress.total = state.adaptation.scenes.length;
  for (const scene of state.adaptation.scenes) {
    if (progress.accepted[scene.id]) continue;
    progress.currentSceneId = scene.id;
    await update();
    let candidate, feedback;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const raw = await complete('performance', '当前阶段：表演节拍。只安排输入的单个已改编场景，原文创作已结束，不再回退重写剧情。返回紧凑 JSON {"beats":[{"eventId":"输入事件ID","motivation":"动机","action":"可演动作与起点过程落点","reaction":"具体回应","focus":"观众关注点","duration":秒数}]}。每个输入事件恰好一个节拍，不遗漏，不改写对白，不创造新事件。场景归属、节拍ID及事件顺序由程序绑定。对白长度、动作和停顿决定真实时长，不统一默认四秒，不靠加速长台词压时长。开场钩子事件须在本集前十秒完成，钩子与其后解释分开组织，避免加入无用等待。无人物或无对白时动作与环境反应仍须具体。只输出本场 beats，不输出全剧 scenes 或解释。', JSON.stringify({ performanceTask: 'scene', title: input.title, scene,
          sceneId: scene.id, characters: state.adaptation.characters, creativeBrief: state.adaptation.creativeBrief, directorNotes: input.directorNotes || '', requirements: prompt,
          openingHooks: state.adaptation.openingHooks.filter(hook => hook.episode === scene.episode),
          revisionCandidate: candidate === undefined ? undefined : { stage: 'performance', value: candidate }, revisionFeedback: feedback,
          revisionInstructions: input.revisionInstructions || '' }));
        candidate = raw;
        let beats;
        if (object(raw) && Array.isArray(raw.beats)) {
          if (raw.beats.length !== scene.events.length || new Set(raw.beats.map(beat => beat?.eventId)).size !== scene.events.length) throw new PlanningOutputError('performance', '本场 beats 必须恰好对应全部输入 eventId', raw);
          beats = scene.events.map((event, index) => {
            const beat = raw.beats.find(beat => beat?.eventId === event.id);
            if (!object(beat)) throw new PlanningOutputError('performance', `缺少事件 ${event.id} 的表演节拍`, raw);
            const { eventId, ...fields } = beat;
            return { ...fields, id: `beat_${scene.id}_${index + 1}`, eventIds: [event.id] };
          });
        } else if (object(raw) && raw.scenes?.length === 1 && raw.scenes[0]?.sceneId === scene.id) beats = raw.scenes[0].beats;
        else throw new PlanningOutputError('performance', '单场表演必须返回 beats，不能返回其他场景或整剧', raw);
        const eventIds = new Set(scene.events.map(event => event.id));
        const localAdaptation = { ...state.adaptation, scenes: [scene], information: state.adaptation.information.filter(info => eventIds.has(info.revealEventId)) };
        const issues = validatePlanning({ adaptation: localAdaptation, performance: { scenes: [{ sceneId: scene.id, beats }] }, checkOpeningHooks: false });
        if (issues.length) throw new PlanningValidationError(issues);
        progress.accepted[scene.id] = { sceneId: scene.id, beats };
        progress.completed = Object.keys(progress.accepted).length;
        delete progress.failedScene; delete progress.feedback;
        await update();
        break;
      } catch (error) {
        if (!(error instanceof PlanningValidationError)) throw error;
        if (candidate === undefined && error instanceof PlanningOutputError) candidate = error.output.value;
        feedback = error.issues;
        progress.failedScene = { id: scene.id, candidate }; progress.feedback = feedback;
        state.rejectedOutput = { stage: 'performance', sceneId: scene.id, value: candidate };
        await update();
        if (attempt === 2) { error.sceneRetryExhausted = true; throw error; }
      }
    }
  }
  const result = { scenes: state.adaptation.scenes.map(scene => progress.accepted[scene.id]) };
  const issues = validatePlanning({ adaptation: state.adaptation, performance: result });
  if (issues.length) {
    // Reopen only scenes identified by failed timing or event coverage.
    for (const scene of state.adaptation.scenes) if (issues.some(issue => issue.evidence === scene.id || issue.evidence === scene.episode)) delete progress.accepted[scene.id];
    progress.completed = Object.keys(progress.accepted).length;
    const needsOpeningRewrite = issues.every(issue => issue.code === 'late_opening_hook');
    const feedback = needsOpeningRewrite ? issues.map(issue => ({ ...issue, stage: 'adaptation', code: 'opening_hook_needs_rewrite',
      suggestion: '真实逐事件表演时长已证明所选开场超过十秒。回到改编重新创作一个短而有具体冲突或异常的冷开场，必要时重组开头事件和钩子引用；不要通过虚报 duration 或过快语速通过检查。后续核心设定与故事仍保留。' })) : issues;
    state.rejectedOutput = { stage: needsOpeningRewrite ? 'adaptation' : 'performance', value: needsOpeningRewrite ? state.adaptation : result }; state.feedback = feedback;
    const error = new PlanningValidationError(feedback); error.sceneRetryExhausted = !needsOpeningRewrite; throw error;
  }
  delete progress.currentSceneId;
  return result;
}
