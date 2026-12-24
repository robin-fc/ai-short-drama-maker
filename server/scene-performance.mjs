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
        const raw = await complete('performance', '当前阶段：表演节拍。只安排输入的单个已改编场景，原文创作已结束，不再回退重写剧情。首次生成与修订都返回紧凑 JSON {"beats":[{"eventIds":["输入事件ID"],"motivation":"动机","action":"可演动作与起点过程落点","reaction":"具体回应","focus":"观众关注点","duration":秒数}]}。每个事件在全部 eventIds 中恰好出现一次，整体顺序与输入一致，不遗漏，不改写对白，不创造新事件。一个节拍可包含相邻的多条事件；同一段表演中可并行的动作、对白、倾听和即时反应应组织在同一节拍，时长覆盖其共同发生的过程，不为每条事件机械另加几秒。真正依次发生的多轮对白仍须留足各自时间。场景归属与节拍ID由程序绑定。对白长度、动作和必要停顿决定真实时长，不统一默认四秒，不靠加速长台词压时长，不擅加长时间停顿。开场尽量简洁抓人，十秒是节奏建议，允许自然表演超出，不为卡时间重写剧情或压缩语速。无人物或无对白时动作与环境反应仍须具体。只输出本场 beats，不输出全剧 scenes 或解释。', JSON.stringify({ performanceTask: 'scene', title: input.title, scene,
          sceneId: scene.id, characters: state.adaptation.characters, creativeBrief: state.adaptation.creativeBrief, directorNotes: input.directorNotes || '', requirements: prompt,
          openingHooks: state.adaptation.openingHooks.filter(hook => hook.episode === scene.episode),
          revisionCandidate: candidate === undefined ? undefined : { stage: 'performance', value: candidate }, revisionFeedback: feedback,
          revisionInstructions: input.revisionInstructions || '' }));
        candidate = raw;
        let beats;
        if (object(raw) && Array.isArray(raw.beats)) {
          const order = new Map(scene.events.map((event, index) => [event.id, index]));
          const groups = raw.beats.map(beat => {
            if (!object(beat)) throw new PlanningOutputError('performance', 'beats 必须为节拍对象数组', raw);
            const { eventId, ...fields } = beat;
            return { ...fields, eventIds: fields.eventIds ?? (eventId ? [eventId] : []) };
          });
          groups.sort((a, b) => (order.get(a.eventIds?.[0]) ?? Infinity) - (order.get(b.eventIds?.[0]) ?? Infinity));
          if (JSON.stringify(groups.flatMap(beat => beat.eventIds)) !== JSON.stringify(scene.events.map(event => event.id))) throw new PlanningOutputError('performance', '本场 beats 的 eventIds 必须按顺序恰好覆盖全部输入事件，可将相邻事件合为同一节拍', raw);
          beats = groups.map((beat, index) => ({ ...beat, id: `beat_${scene.id}_${index + 1}` }));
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
    state.rejectedOutput = { stage: 'performance', value: result };
    const error = new PlanningValidationError(issues); error.sceneRetryExhausted = true; throw error;
  }
  delete progress.currentSceneId;
  return result;
}
