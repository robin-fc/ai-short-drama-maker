import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { demoProject, demoScenes, planningNodes, planningTypes, planningStage, sceneNodes, legacyPlanningPrompts } from './demo.mjs';
import { classifyProviderError, DEFAULT_MODELS, generate, listProviders, retryAfterMs, supportsImageReferences } from './providers.mjs';
import { ASSET_VIEWS, DEFAULT_STYLE, assetSheetPrompt, shotPrompts, performanceConstraint, castConstraint, speechText, FIRST_FRAME_CONSTRAINT, VIDEO_FRAME_CONSTRAINT } from './storyboard.mjs';
import { createTransport, persistAsset, imageDataUrl } from './transport.mjs';
import { removeNodes, pasteNodes } from './canvas.mjs';
import { syncVisualAsset } from './visual-assets.mjs';
import { planningFingerprint, PLANNING_VERSION } from './planning.mjs';
import { atomicWriteJson } from './storage.mjs';
import { invalidateReviewedStoryboard } from './scene-storyboard.mjs';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const scriptLimit = 30_000;
const optimizationMessageLimit = 4_000;

function string(value, limit = scriptLimit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function required(value, message, limit) {
  const result = string(value, limit);
  if (!result) throw new AppError(400, message);
  return result;
}

function projectById(state, id) {
  const project = state.projects.find((item) => item.id === id);
  if (!project) throw new AppError(404, '没有找到该项目。');
  return project;
}

function nodeById(project, id) {
  const node = project.nodes.find((item) => item.id === id);
  if (!node) throw new AppError(404, '没有找到该节点。');
  return node;
}

function imageFor(project, node) {
  return project.nodes.find((item) => item.type === 'image' && item.sceneId === node.sceneId);
}

function sceneFor(project, node) {
  return project.episodes.find((episode) => episode.id === node.episodeId)?.scenes.find((scene) => scene.id === node.sceneId);
}

function pending(node) {
  return node.status !== 'done';
}

function invalidate(node) {
  node.status = node.asset || node.status === 'done' ? 'stale' : 'idle';
  delete node.error;
}

function invalidateDownstream(project, node) {
  if (planningStage(node)) {
    const index = planningTypes.indexOf(node.type);
    for (const item of project.nodes) if (item !== node && (!planningStage(item) || planningTypes.indexOf(item.type) > index)) invalidate(item);
    return;
  }
  if (node.type !== 'image' && node.type !== 'asset') return;
  const affected = node.type === 'asset'
    ? new Set(project.episodes.flatMap(({ scenes }) => scenes).filter(({ visualAssetIds }) => visualAssetIds?.includes(node.visualAssetId)).map(({ id }) => id))
    : new Set([node.sceneId]);
  const images = project.nodes.filter((item) => item.type === 'image' && item.asset?.referenceSceneIds?.length);
  for (const sceneId of affected) {
    for (const item of images) {
      if (item.asset.referenceSceneIds.includes(sceneId)) affected.add(item.sceneId);
    }
  }
  for (const item of project.nodes) {
    if (item !== node && affected.has(item.sceneId)) invalidate(item);
  }
}

function clearPlanning(project, node) {
  const stage = planningStage(node);
  if (!stage || !project.planning) return;
  const scopedRevision = stage === 'storyboard' && invalidateReviewedStoryboard(project.planning);
  for (const key of ['adaptation', 'performance', 'storyboard', 'review'].slice(planningTypes.indexOf(node.type))) delete project.planning[key];
  if (stage !== 'review' && !scopedRevision) delete project.planning.storyboardProgress;
  if (stage === 'adaptation' || stage === 'performance') delete project.planning.performanceProgress;
  project.planning.status = 'ready';
}

function updateScript(project, value, baseRevision) {
  if (project.nodes.some((node) => node.status === 'running')) throw new AppError(409, '请先暂停工作流并等待当前节点结束。');
  const script = required(value, '剧本不能为空。');
  if (script === project.script) return;
  const currentRevision = project.scriptRevision ?? 0;
  if (baseRevision !== undefined && baseRevision !== currentRevision) throw new AppError(409, '当前剧本已在别处更改，请重新打开编辑。');
  project.script = script;
  project.scriptRevision = currentRevision + 1;
  delete project.planning;
  invalidate(project.nodes[0]);
  invalidateDownstream(project, project.nodes[0]);
}

function optimizationModel(project) {
  const plan = project.nodes[0];
  const configured = listProviders().filter((provider) => provider.configured && provider.types.includes('plan'));
  const preferred = configured.find((provider) => provider.id === plan.provider);
  if (preferred && (plan.model || preferred.defaults.plan)) return { provider: preferred.id, model: plan.model || preferred.defaults.plan };
  const fallback = configured.find((provider) => provider.defaults.plan);
  if (!fallback) throw new AppError(400, '请在模型设置中配置文本渠道。使用自定义渠道时，还需在剧本拆解节点选择渠道和模型。');
  return { provider: fallback.id, model: fallback.defaults.plan };
}

function orderedNodes(project, job) {
  const planning = planningTypes.map(type => project.nodes.find(node => node.type === type)).filter(Boolean);
  const requested = job.nodeId && project.nodes.find(node => node.id === job.nodeId);
  const limit = requested && planningStage(requested) && !job.downstream ? planningTypes.indexOf(requested.type) : 3;
  const neededPlanning = planning.slice(0, limit + 1);
  if (neededPlanning.some(pending)) return neededPlanning;
  if (job.planningOnly || requested && planningStage(requested) && !job.downstream) return [];
  const scope = requested?.episodeId || job.episodeId;
  for (const episode of project.episodes) {
    if (scope && episode.id !== scope) continue;
    for (const [index, scene] of episode.scenes.entries()) {
      if (requested && !planningStage(requested) && requested.type !== 'asset' && requested.sceneId !== scene.id) continue;
      const missing = ['image', 'video'].filter(type => !project.nodes.some(node => node.sceneId === scene.id && node.type === type));
      if (!missing.length) continue;
      const defaults = sceneNodes(episode.id, scene, {
        style: project.style, previous: episode.scenes[index - 1], next: episode.scenes[index + 1],
        assets: continuityFor(project, scene), characters: project.planning?.adaptation?.characters,
      });
      for (const node of defaults.filter(node => missing.includes(node.type))) {
        Object.assign(node, scene.mediaSettings?.[node.type]);
        project.nodes.push(node);
        if (scene.mediaSettings) delete scene.mediaSettings[node.type];
      }
      if (scene.mediaSettings && !Object.keys(scene.mediaSettings).length) delete scene.mediaSettings;
      if (missing.includes('image')) {
        const video = project.nodes.find(node => node.sceneId === scene.id && node.type === 'video');
        if (video) invalidate(video);
      }
    }
  }
  const library = project.nodes.filter(({ type }) => type === 'asset');
  const assetsFor = (scenes) => {
    const ids = new Set(scenes.flatMap((scene) => scene?.visualAssetIds ?? []));
    return library.filter(({ visualAssetId }) => ids.has(visualAssetId));
  };
  const stages = (nodes) => [...nodes.filter(({ type }) => type === 'image'), ...nodes.filter(({ type }) => type === 'video')];
  if (requested && !planningStage(requested)) {
    const node = nodeById(project, job.nodeId);
    if (node.type === 'asset') {
      if (!job.downstream) return [node];
      const scenes = project.episodes.flatMap(({ scenes }) => scenes).filter(({ visualAssetIds }) => visualAssetIds?.includes(node.visualAssetId));
      const ids = new Set(scenes.map(({ id }) => id));
      return [node, ...assetsFor(scenes).filter((item) => item !== node), ...stages(project.nodes.filter(({ sceneId }) => ids.has(sceneId)))];
    }
    const image = node.type === 'video' && imageFor(project, node);
    const child = job.downstream && node.type === 'image' && project.nodes.find((item) => item.type === 'video' && item.sceneId === node.sceneId);
    return [...assetsFor([sceneFor(project, node)]), ...[image, node, child].filter(Boolean)];
  }
  const nodes = project.nodes.filter((node) => node.sceneId && (!job.episodeId || node.episodeId === job.episodeId));
  const episodes = project.episodes.filter(({ id }) => !job.episodeId || id === job.episodeId);
  const scenes = episodes.flatMap(({ scenes }) => scenes);
  const neededAssets = job.episodeId ? assetsFor(scenes) : library;
  return neededAssets.length || scenes.some(({ shot }) => shot) ? [...neededAssets, ...stages(nodes)] : nodes;
}

const ASSET_KIND_ORDER = { character: 0, location: 1, prop: 2 };

function continuityFor(project, scene) {
  const ids = new Set(scene.visualAssetIds ?? []);
  return (project.visualAssets ?? [])
    .map((asset, index) => ({ asset, index }))
    .filter(({ asset }) => ids.has(asset.id))
    .sort((a, b) => (ASSET_KIND_ORDER[a.asset.kind] ?? 3) - (ASSET_KIND_ORDER[b.asset.kind] ?? 3) || a.index - b.index)
    .map(({ asset }) => asset);
}

async function priorReferences(project, scene, assets, mediaRoot) {
  const scenes = project.episodes.flatMap((episode) => episode.scenes);
  const earlier = scenes.slice(0, scenes.indexOf(scene));
  const images = new Map(project.nodes.filter((node) => node.type === 'image' && node.status === 'done')
    .map((node) => [node.sceneId, node.asset]));
  const uncovered = new Set(assets.map((asset) => asset.id));
  const references = [];
  for (const shot of earlier.reverse()) {
    const matches = (shot.visualAssetIds ?? []).filter((id) => uncovered.has(id));
    const image = images.get(shot.id);
    if (!matches.length || !image?.url) continue;
    const url = await imageDataUrl(image.url, mediaRoot).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }) || image.sourceUrl;
    if (!url) continue;
    references.push({ url, sceneId: shot.id, names: assets.filter((asset) => matches.includes(asset.id)).map((asset) => asset.name) });
    for (const id of matches) uncovered.delete(id);
    if (!uncovered.size || references.length === 3) break;
  }
  return references;
}

async function libraryReferences(project, assets, mediaRoot) {
  const ready = new Map(project.nodes.filter(({ type, status }) => type === 'asset' && status === 'done')
    .map((node) => [node.visualAssetId, node.asset]));
  return Promise.all(assets.map(async ({ id, name }) => {
    const asset = ready.get(id);
    const url = await imageDataUrl(asset?.url, mediaRoot).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!url) throw new Error(`素材「${name}」的设定图不可用，请在素材库中重新生成。`);
    return { url, names: [name] };
  }));
}

const SHOT_FIELDS = ['number', 'setting', 'group', 'purpose', 'positive', 'negative', 'framing', 'lens', 'camera', 'cameraPath', 'transition', 'startState', 'endState', 'sound', 'dialogue', 'dramaticSceneId', 'locationId', 'timeId'];

function applyPlan(project, output) {
  if (!Array.isArray(output.episodes) || !output.episodes.length) throw new Error('模型没有返回有效分集。');
  const style = string(output.style, 2000) || DEFAULT_STYLE;
  const visualAssets = new Map();
  for (const item of (Array.isArray(output.visualAssets) ? output.visualAssets : []).slice(0, 400)) {
    const id = string(item?.id, 120);
    const name = string(item?.name, 120);
    const description = string(item?.description, 600);
    const kind = typeof item?.kind === 'string' && Object.hasOwn(ASSET_VIEWS, item.kind) ? item.kind : undefined;
    if (id && name && description && !visualAssets.has(id)) visualAssets.set(id, { id, kind, name, description });
  }
  const episodes = output.episodes.slice(0, 50).map((item, index) => {
    const groups = new Map((Array.isArray(item.actionGroups) ? item.actionGroups : [])
      .map((group) => [string(group?.id, 120), group]).filter(([id]) => id));
    const scenes = (Array.isArray(item.scenes) ? item.scenes : []).slice(0, 60).map((scene, sceneIndex) => {
      const title = string(scene.title, 120) || `分镜 ${sceneIndex + 1}`;
      const description = string(scene.description);
      const shot = scene.shot && typeof scene.shot === 'object' && !Array.isArray(scene.shot)
        ? Object.fromEntries(SHOT_FIELDS.map((key) => [key, string(scene.shot[key], 2400)])) : undefined;
      const group = shot && (groups.get(string(shot.group, 120))
        || [...groups.values()].find((candidate) => string(candidate?.name, 120) === shot.group));
      if (shot) {
        for (const key of ['pov', 'speech', 'beatIds', 'visibleCharacterIds', 'reveals']) {
          if (scene.shot[key] !== undefined) shot[key] = structuredClone(scene.shot[key]);
        }
        if (shot.speech) shot.dialogue = speechText(shot, output.planning?.adaptation?.characters);
        if (!shot.number) shot.number = `${index + 1}-${sceneIndex + 1}`;
        if (!shot.dialogue) shot.dialogue = '无';
        if (!shot.sound) shot.sound = '无';
      }
      if (group) {
        shot.group = string(group.name, 120) || shot.group;
        shot.setting ||= string(group.setting, 2400);
        shot.groupPositive = string(group.positive, 2400);
        shot.groupNegative = string(group.negative, 2400);
      }
      const ids = Array.isArray(scene.visualAssetIds) ? [...new Set(scene.visualAssetIds.map((id) => string(id, 120)).filter(Boolean))] : [];
      if (shot && (!Array.isArray(scene.visualAssetIds) || ids.some((id) => !visualAssets.get(id)?.kind) || ids.length > 24)) {
        throw new Error(`分镜「${title}」的素材引用无效，请重新拆解剧本并检查素材 ID 和类别。`);
      }
      return { id: randomUUID(), title, description, shot,
        imagePrompt: string(scene.imagePrompt) || description, videoPrompt: string(scene.videoPrompt) || description,
        visualAssetIds: ids.filter((id) => visualAssets.has(id)).slice(0, 24),
        duration: Math.round(Math.max(1, Math.min(30, Number(scene.duration) || (shot ? 4 : 5)))), demoIndex: scene.demoIndex };
    });
    return { id: project.episodes[index]?.id || randomUUID(), title: string(item.title, 120) || `第 ${index + 1} 集`, scenes };
  }).filter((item) => item.scenes.length);
  if (!episodes.length) throw new Error('模型没有返回有效分镜。');
  project.style = style;
  project.episodes = episodes;
  project.visualAssets = [...visualAssets.values()];
  if (output.planning) project.planning = output.planning;
  const library = project.visualAssets.filter(({ kind }) => kind).map((asset) => ({
    id: `asset-${randomUUID()}`, title: asset.name, type: 'asset', visualAssetId: asset.id,
    prompt: assetSheetPrompt(asset, { style }), ...DEFAULT_MODELS.image, status: 'idle',
  }));
  const nodesFor = (episode) => episode.scenes.flatMap((scene, sceneIndex) => sceneNodes(episode.id, scene, {
    style,
    previous: episode.scenes[sceneIndex - 1],
    next: episode.scenes[sceneIndex + 1],
    assets: continuityFor(project, scene),
    characters: project.planning?.adaptation?.characters,
  }));
  project.nodes = [...project.nodes.filter(node => planningStage(node)), ...library, ...episodes.flatMap(nodesFor)];
}

async function demoOutput(project, node) {
  await new Promise((resolve) => setTimeout(resolve, 350));
  if (planningStage(node)) {
    return { episodes: [{ title: '第一集 · 雨夜来信', scenes: demoScenes.map((scene, index) => ({ ...scene, demoIndex: index + 1 })) }] };
  }
  const scene = project.episodes.flatMap((episode) => episode.scenes).find((item) => item.id === node.sceneId);
  const index = scene.demoIndex ?? (project.episodes[0].scenes.indexOf(scene) % demoScenes.length + 1);
  const poster = `/assets/demo-${index}.jpg`;
  return node.type === 'image' ? { url: poster, demo: true }
    : { url: `/assets/demo-${index}.mp4`, poster, duration: demoScenes[index - 1].duration, demo: true };
}

export async function openWorkflow({ dataRoot, mediaRoot, transport = createTransport, runModel = generate, retryDelays = [2000, 5000] }) {
  await mkdir(dataRoot, { recursive: true });
  const stateFile = path.join(dataRoot, 'projects.json');
  let state;
  try {
    state = JSON.parse(await readFile(stateFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { projects: [demoProject()], logs: [] };
  }
  let writeQueue = Promise.resolve();
  const runners = new Set();
  const optimizingProjects = new Set();
  const cooldowns = new Map();
  const canvasHistories = new Map();
  const canvasClipboard = new Map();
  const graph = (project) => structuredClone({ nodes: project.nodes, episodes: project.episodes, visualAssets: project.visualAssets ?? [], canvasLayout: project.canvasLayout ?? {} });
  const fingerprint = (project) => JSON.stringify([project.scriptRevision ?? 0, project.script, graph(project)]);

  function assertCanDelete(project) {
    if (runners.has(project.id) || optimizingProjects.has(project.id) || project.job.status === 'running'
      || project.nodes.some((node) => node.status === 'running')) {
      throw new AppError(409, '请先暂停工作流，并等待节点生成和剧本优化结束后再删除。');
    }
  }

  function mutate(fn) {
    const result = writeQueue.then(async () => {
      const draft = structuredClone(state);
      const result = await fn(draft);
      await atomicWriteJson(stateFile, draft);
      state = draft;
      return structuredClone(result);
    });
    writeQueue = result.catch(() => {});
    return result;
  }

  async function change(id, fn) {
    return mutate(async (draft) => {
      const project = projectById(draft, id);
      await fn(project);
      project.updatedAt = new Date().toISOString();
      return project;
    });
  }

  async function canvasCommand(id, command) {
    const result = await mutate((draft) => {
      const project = projectById(draft, id);
      const { action } = command;
      const ids = command.nodeIds ?? [];
      if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => typeof id !== 'string')) throw new AppError(400, '节点选择无效。');
      const nodes = [...new Set(ids)].map((id) => nodeById(project, id));
      let selectedIds = nodes.map(({ id }) => id);
      let clipboard;
      if (['copy', 'cut'].includes(action)) {
        const copyable = nodes.filter(node => !planningStage(node));
        if (!copyable.length) throw new AppError(400, '请先选择素材或分镜节点。');
        clipboard = { id: randomUUID(), project: structuredClone(project), nodeIds: copyable.map(({ id }) => id) };
        if (action === 'copy') return { project, selectedIds, clipboard };
      }
      assertCanDelete(project);
      const before = graph(project);
      const beforeKey = fingerprint(project);
      const history = structuredClone(canvasHistories.get(id) ?? { undo: [], redo: [] });
      if (action === 'undo' || action === 'redo') {
        const stack = history[action];
        const entry = stack.at(-1);
        if (!entry) throw new AppError(409, action === 'undo' ? '暂无可撤销的画布操作。' : '暂无可重做的画布操作。');
        if (beforeKey !== (action === 'undo' ? entry.afterKey : entry.beforeKey)) throw new AppError(409, '节点已生成或被其他操作修改，无法恢复旧画布。');
        Object.assign(project, structuredClone(action === 'undo' ? entry.before : entry.after));
        project.job = { status: 'idle' };
        stack.pop(); history[action === 'undo' ? 'redo' : 'undo'].push(entry);
        selectedIds = [];
      } else {
        if (action === 'delete' || action === 'cut') {
          const removable = nodes.filter(node => !planningStage(node));
          if (!removable.length) throw new AppError(409, '四个规划节点不能删除。');
          removeNodes(project, removable, invalidateDownstream, { preserveScenes: action !== 'cut' });
          selectedIds = [];
        } else if (action === 'move') {
          if (!Array.isArray(command.positions) || !command.positions.length || command.positions.length > 1000) throw new AppError(400, '节点位置无效。');
          for (const point of command.positions) {
            if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new AppError(400, '节点位置无效。');
            const node = point.id === '__library__'
              ? ((project.canvasLayout ??= {}).library ??= {})
              : nodeById(project, point.id);
            node.x = Math.max(-100000, Math.min(100000, point.x)); node.y = Math.max(-100000, Math.min(100000, point.y));
          }
        } else if (action === 'group' || action === 'ungroup') {
          if (!nodes.length || (action === 'group' && nodes.length < 2)) throw new AppError(400, '请选择至少两个节点进行编组。');
          const groups = new Set(nodes.map(({ groupId }) => groupId).filter(Boolean));
          const groupId = randomUUID();
          for (const node of project.nodes) {
            if (nodes.includes(node) || groups.has(node.groupId)) {
              if (action === 'group') node.groupId = groupId;
              else delete node.groupId;
            }
          }
        } else if (action === 'paste' || action === 'duplicate') {
          const clip = action === 'duplicate' ? { project: structuredClone(project), nodeIds: ids } : canvasClipboard.get(command.clipboardId);
          if (!clip) throw new AppError(409, '剪贴板为空或本地服务已重启，请重新复制。');
          const sourceNodes = clip.project.nodes.filter((node) => clip.nodeIds.includes(node.id) && !planningStage(node));
          if (!sourceNodes.length) throw new AppError(400, '请先选择素材或分镜节点。');
          try { selectedIds = pasteNodes(project, clip.project, sourceNodes, command.episodeId); }
          catch (error) { throw new AppError(400, error.message); }
          project.job = { status: 'idle' };
        } else throw new AppError(400, '无法识别画布操作。');
        const afterKey = fingerprint(project);
        if (beforeKey !== afterKey) {
          if (history.undo.at(-1)?.afterKey !== beforeKey) history.undo = [];
          history.undo.push({ before, after: graph(project), beforeKey, afterKey });
          history.undo = history.undo.slice(-30); history.redo = [];
        }
      }
      project.updatedAt = new Date().toISOString();
      return { project, selectedIds, clipboard, history };
    });
    if (result.history) canvasHistories.set(id, result.history);
    if (result.clipboard) {
      canvasClipboard.set(result.clipboard.id, result.clipboard);
      if (canvasClipboard.size > 10) canvasClipboard.delete(canvasClipboard.keys().next().value);
    }
    return { project: result.project, selectedIds: result.selectedIds, ...(result.clipboard && { clipboardId: result.clipboard.id }) };
  }

  function modelRequest(meta) {
    return transport(meta, (log) => mutate((draft) => {
      const index = draft.logs.findIndex((item) => item.id === log.id);
      if (index < 0) draft.logs.unshift(log);
      else draft.logs[index] = log;
    }));
  }

  async function waitCooldown(provider) {
    const remaining = (cooldowns.get(provider) || 0) - Date.now();
    if (remaining > 0) await sleep(Math.min(remaining, 60_000));
  }

  // 所有节点串行提交；仅在明确可重试的限流/服务端错误上按退避节奏重试，额度与鉴权错误立即停止。
  async function invokeModel(provider, fn) {
    await waitCooldown(provider);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        const info = classifyProviderError(error);
        if (!info.retryable || attempt >= retryDelays.length) throw error;
        const pause = Math.min(retryAfterMs(error) ?? retryDelays[attempt], 30_000);
        if (info.kind === 'rate_limit') cooldowns.set(provider, Date.now() + Math.max(pause, 1_000));
        await sleep(Math.max(0, pause));
        await waitCooldown(provider);
      }
    }
  }

  function failureMessage(error, node) {
    const info = classifyProviderError(error);
    const raw = string(error.message, 1000) || '模型调用失败。';
    const providerName = listProviders().find((item) => item.id === node.provider)?.name || node.provider;
    const channel = node.type === 'video' ? '视频' : node.type === 'image' || node.type === 'asset' ? '图片' : '文本';
    const guidance = info.kind === 'quota'
      ? `${providerName} 额度不足或余额用尽：请到模型设置充值，或在右侧把「${node.title}」的模型渠道切换为其他已配置的${channel}渠道后，点击“重试并继续”。`
      : info.kind === 'content_policy'
        ? `${providerName} 的内容审核拒绝了「${node.title}」。请查看调用记录中的实际提示词和参考素材，调整该镜头的表现内容后再手动重试；当前请求不会自动重试。`
      : info.kind === 'auth'
        ? `请到模型设置检查 ${providerName} 的 API Key 与站点配置，或在右侧切换「${node.title}」的模型渠道后重试。`
        : info.kind === 'rate_limit'
          ? `${providerName} 触发限流，已按退避节奏重试仍失败，请稍后点击“重试并继续”。`
          : '';
    return { kind: info.kind, message: (guidance ? `${raw} · ${guidance}` : raw).slice(0, 1200) };
  }

  const wasInterrupted = (project) => project.job.status === 'running' || project.nodes.some((node) => node.status === 'running');
  if (state.projects.some(project => planningTypes.some((type, index) => project.nodes[index]?.type !== type))) {
    await mutate(draft => {
      for (const project of draft.projects) {
        const first = project.nodes.find(node => node.type === 'plan');
        if (!first) continue;
        const legacy = planningTypes.some(type => !project.nodes.some(node => node.type === type));
        const legacyDone = first.status === 'done';
        const failedStage = project.planning?.status === 'rejected' ? project.planning.stage : undefined;
        const oldError = first.error;
        const planning = planningNodes().map((fallback, index) => {
          const node = project.nodes.find(item => item.type === fallback.type) || { ...fallback, provider: first.provider, model: first.model };
          node.title = fallback.title; node.planningStage = planningStage(node);
          if (legacy) {
            node.status = failedStage === node.planningStage ? 'error' : legacyDone || project.planning?.[node.planningStage] ? 'done' : 'idle';
            if (failedStage === node.planningStage) node.error = oldError;
            else delete node.error;
            if (index && Number.isFinite(first.x)) { node.x = first.x + index * 278; node.y = first.y || 0; }
          }
          return node;
        });
        const rest = project.nodes.filter(node => !planningStage(node));
        if (legacy) for (const node of rest) if (Number.isFinite(node.x)) node.x += 834;
        project.nodes = [...planning, ...rest];
        if (legacy) {
          if (project.planning) project.planning.fingerprint = planningFingerprint({ ...project, directorNotes: first.directorNotes || '', planningTarget: 'adaptation' });
          if (project.job.nodeId === 'plan') project.job.nodeId = 'review';
          if (project.job.failedNodeId === 'plan' && failedStage) project.job.failedNodeId = failedStage === 'adaptation' ? 'plan' : failedStage;
          if (project.canvasLayout?.library && Number.isFinite(project.canvasLayout.library.x)) project.canvasLayout.library.x += 834;
        }
      }
    });
  }
  if (state.projects.some(wasInterrupted) || state.logs.some((log) => log.status === 'pending')) {
    await mutate((draft) => {
      for (const project of draft.projects.filter(wasInterrupted)) {
        project.job.status = 'paused';
        project.job.reason = '本地服务曾关闭。继续会重新提交未完成的节点。';
        for (const node of project.nodes.filter((node) => node.status === 'running')) invalidate(node);
      }
      for (const log of draft.logs.filter((log) => log.status === 'pending')) {
        log.status = 'interrupted';
        log.error = '本地服务关闭，未收到最终响应。';
      }
    });
  }

  function startRunner(id) {
    if (runners.has(id)) return;
    runners.add(id);
    void run(id).catch(async (error) => {
      console.error('工作流持久化失败', error.message);
      await change(id, (project) => {
        project.job.status = 'error';
        project.job.reason = '工作流保存失败。请检查本地磁盘后重试。';
        for (const node of project.nodes.filter((item) => item.status === 'running')) invalidate(node);
      }).catch(() => {});
    }).finally(() => {
      runners.delete(id);
      if (projectById(state, id).job.status === 'running') startRunner(id);
    });
  }

  async function run(id) {
    while (projectById(state, id).job.status === 'running') {
      let nodeId;
      const snapshot = await change(id, (project) => {
        if (project.job.status !== 'running') return;
        const node = orderedNodes(project, project.job).find(pending);
        if (!node) { project.job = { status: 'done' }; return; }
        nodeId = node.id;
        node.status = 'running';
        delete node.error;
      });
      if (!nodeId) return;
      const node = nodeById(snapshot, nodeId);
      const scene = sceneFor(snapshot, node);
      try {
        let output;
        if (snapshot.mode === 'demo') {
          output = await demoOutput(snapshot, node);
        } else {
          const type = planningStage(node) ? 'plan' : node.type === 'asset' ? 'image' : node.type;
          const image = node.type === 'video' && imageFor(snapshot, node)?.asset;
          const source = image?.sourceUrl;
          const imageData = image ? await imageDataUrl(image.url, mediaRoot) : undefined;
          const meta = { projectId: id, episodeId: node.episodeId, nodeId, nodeTitle: node.title, type: node.type, provider: node.provider, model: node.model };
          const request = modelRequest(meta);
          const assets = scene ? continuityFor(snapshot, scene) : [];
          const libraryAssets = assets.filter(({ kind }) => kind);
          let references = [];
          const definition = snapshot.visualAssets?.find(item => item.id === node.visualAssetId);
          if (node.type === 'asset' && definition?.referenceImage) {
            if (!supportsImageReferences(node.provider, node.model)) throw new Error(`此素材使用了生成参考图，请选择 ${DEFAULT_MODELS.image.model} 以传入参考图。`);
            references = [{ url: await imageDataUrl(definition.referenceImage.url, mediaRoot), names: [definition.name] }];
          }
          if (node.type === 'image' && assets.length) {
            const supported = supportsImageReferences(node.provider, node.model);
            if (libraryAssets.length) {
              if (!supported) throw new Error(`此分镜引用了素材库，请选择 ${DEFAULT_MODELS.image.model} 以传入多张参考图。`);
              references = await libraryReferences(snapshot, libraryAssets, mediaRoot);
            } else if (supported && !scene.shot) {
              references = await priorReferences(snapshot, scene, assets, mediaRoot);
            }
          }
          const text = scene?.shot && (!node.inputText || node.inputText === scene.description)
            ? '' : node.inputText ?? scene?.description;
          const style = snapshot.style;
          const referenceBlock = node.type === 'asset' && references.length ? [
            '图 1 是用户提供的素材生成参考图。结合素材类型与外观描述生成设定图，提取与当前素材相关的视觉特征，各视图保持一致。不要将参考图中的文字、标注或辅助线条当作真实物体，不照搬无关背景或其他主体。',
            ({
              character: '人物参考：保持人物身份、脸型、五官、发型、体型与服装特征，不混入其他人物的外观。',
              location: '场景参考：保持空间布局、主体数量、相对位置、固定设施、材质与光线方向；参考图为平面图时，将布局约束一致地还原到各视图。',
              prop: '道具参考：保持道具的形状、比例、结构、材质、颜色、细节与状态，不增减关键部件。',
            })[definition?.kind] || '保持素材的主体形态、比例、材质、颜色与关键细节。',
          ] : references.length ? [
            `参考图（按输入顺序）：${references.map(({ names }, index) => `图 ${index + 1}（${names.join('、')}）`).join('；')}。`,
            `素材与参考图对应：${references.map(({ names }, index) => `图 ${index + 1} = ${names.join('、')}`).join('；')}。每个人物只取自己参考图中的脸型、五官、发型、体型与服装，不得交换身份、串脸、换装或增减人物。`,
            '参考图是外观设定参考，不是成片构图或拼图模板：场景参考只还原空间结构、固定设施、材质与光线方向，不照搬取景；道具参考只锁定外形与状态。最终只生成一张单幅完整画面，禁止把设定图、四格、多视图、白底人像、分屏或拼贴画进成片，禁止重复主体。',
          ] : [];
          const characters = [...(snapshot.planning?.adaptation?.characters || []), ...assets];
          // Older saved image nodes contain the generated timed performance block.
          // Replace only that known block; preserve the user's other prompt edits.
          const nodePrompt = node.type === 'image' && scene?.shot
            ? node.prompt.replace(performanceConstraint(scene.shot, characters), performanceConstraint(scene.shot, characters, { firstFrame: true }))
              .replace(`起幅景别：${scene.shot.framing}`, `起幅景别：${scene.shot.framing?.split(/→|->|至/)[0].trim()}`)
            : node.prompt;
          const performanceGuard = scene?.shot ? [performanceConstraint(scene.shot, characters, { firstFrame: node.type === 'image' }), castConstraint(scene.shot, assets, characters)] : [];
          const prompt = [
            text ? `分镜文本：${text}\n生成提示词：${nodePrompt}` : nodePrompt,
            node.type !== 'plan' && scene?.shot && style && !node.prompt.includes(style) && `全剧视觉风格：${style}`,
            ...referenceBlock,
            assets.length && `共用视觉设定（补充参考画面与首帧，本镜明确安排的状态变化优先）：\n${assets.map(({ name, description }) => `- ${name}：${description}`).join('\n')}`,
            ...performanceGuard,
            node.type === 'image' && scene?.shot?.startState && `本镜首帧状态（只绘制此瞬间）：${scene.shot.startState}`,
            node.type === 'image' && FIRST_FRAME_CONSTRAINT,
            node.type === 'video' && VIDEO_FRAME_CONSTRAINT,
          ].filter(Boolean).join('\n');
          const requireFirstFrame = type === 'video' && Boolean(scene?.shot || libraryAssets.length);
          if (requireFirstFrame && !(source || imageData)) throw new Error('分镜图不可用，请重新生成后再运行视频。');
          const modelInput = { script: snapshot.script, title: snapshot.title, aspect: node.type === 'asset' ? '16:9' : snapshot.aspect, scene, duration: scene?.duration,
              ...(type === 'video' && { videoPrompt: node.prompt }),
              ...(type === 'plan' && { planning: snapshot.planning, planningTarget: planningStage(node), directorNotes: snapshot.nodes[0].directorNotes || '', revisionInstructions: node.revisionInstructions || '' }),
              ...(node.type === 'asset' && { imageSize: '2K' }), requireFirstFrame,
              referenceImages: references.map(({ url }) => url), imageUrl: source || imageData, imageSourceUrl: source, imageDataUrl: imageData };
          output = await invokeModel(node.provider, () => runModel({ type, provider: node.provider, model: node.model, prompt,
            input: modelInput, request,
            ...(type === 'plan' && { onPlanningUpdate: async planning => {
              meta.planningStage = planning.stage;
              meta.planningSceneId = planning.stage === 'performance' ? planning.performanceProgress?.currentSceneId : planning.storyboardProgress?.currentSceneId;
              meta.planningUnitId = planning.storyboardProgress?.currentUnitId;
              const current = await change(id, project => {
                project.planning = planning;
                nodeById(project, nodeId).planningStage = planningStage(node);
              });
              if (current.job.status === 'paused') throw Object.assign(new Error('已保存当前规划阶段，等待继续。'), { code: 'PLANNING_PAUSED' });
            } }),
          }));
          if (type !== 'plan') {
            const poster = node.type === 'video' ? image?.url : undefined;
            const referenceSceneIds = references.map(({ sceneId }) => sceneId).filter(Boolean);
            output = { ...await persistAsset(output, type, mediaRoot), poster,
              ...(referenceSceneIds.length && { referenceSceneIds }),
              duration: node.type === 'video' ? output.duration || scene?.duration : undefined };
          }
        }
        await change(id, (project) => {
          const target = nodeById(project, nodeId);
          if (planningStage(node)) {
            if (output.planning) project.planning = output.planning;
            if (node.type === 'review' || !output.planning && output.episodes) {
              if (!output.planning) for (const stageNode of project.nodes.filter(item => planningStage(item))) stageNode.status = 'done';
              applyPlan(project, output);
            }
          }
          else { target.asset = output; delete target.visualAssetUpdated; }
          target.status = 'done';
        });
      } catch (error) {
        if (error.code === 'PLANNING_PAUSED') {
          await change(id, project => {
            const target = nodeById(project, nodeId), stage = planningStage(target);
            if (stage === 'review' && project.planning?.status === 'passed') {
              // Publish the accepted graph before marking review complete, even
              // when its final checkpoint is the pause boundary.
              applyPlan(project, { ...project.planning.storyboard, planning: project.planning });
              target.status = 'done';
            } else if (stage && stage !== 'review' && project.planning?.[stage]) target.status = 'done';
            else invalidate(target);
          });
          return;
        }
        const failure = failureMessage(error, node);
        await change(id, (project) => {
          const target = nodeById(project, nodeId);
          target.status = 'error';
          target.error = failure.message;
          project.job.status = 'error';
          project.job.reason = target.error;
          project.job.failedNodeId = nodeId;
          project.job.errorKind = failure.kind;
        });
      }
    }
  }

  async function optimizeScript(id, { message: value }) {
    const project = projectById(state, id);
    const message = typeof value === 'string' ? value.trim() : '';
    if (!message) throw new AppError(400, '请输入希望如何优化剧本。');
    if (message.length > optimizationMessageLimit) throw new AppError(400, '优化要求最多支持 4,000 个字符。');
    if (optimizingProjects.has(id)) throw new AppError(409, '剧本优化正在进行，请等待当前回复。');
    const { provider, model } = optimizationModel(project);
    const baseRevision = project.scriptRevision ?? 0;
    const turns = project.scriptOptimization?.turns ?? [];
    const draft = turns.findLast((turn) => turn.baseRevision === baseRevision && turn.script)?.script;
    const type = 'script-optimization';
    optimizingProjects.add(id);
    try {
      const request = modelRequest({ projectId: id, nodeTitle: '剧本优化', type, provider, model });
      let result;
      try {
        result = await runModel({ type, provider, model, request, input: {
          title: project.title, script: project.script, draft, message,
          turns: turns.slice(-6).map(({ message, reply }) => ({ message, reply })),
        } });
      } catch (error) {
        throw new AppError(502, string(error.message, 1000) || '剧本优化失败，请检查调用记录并重试。');
      }
      const reply = string(result?.reply, 8000);
      if (!reply) throw new AppError(502, '文本模型没有提供有效的回复。');
      const script = typeof result.script === 'string' ? result.script.trim() : '';
      if (script.length > scriptLimit) throw new AppError(502, '改稿超过 30,000 个字符，请缩小修改范围后重试。');
      return await change(id, (current) => {
        if ((current.scriptRevision ?? 0) !== baseRevision) throw new AppError(409, '当前剧本已更改，请基于最新剧本重新发送。');
        current.scriptOptimization ??= { turns: [] };
        current.scriptOptimization.turns.push({ id: randomUUID(), message, reply, createdAt: new Date().toISOString(), baseRevision,
          ...(script && script !== current.script && { script }) });
      });
    } finally {
      optimizingProjects.delete(id);
    }
  }

  return {
    canvasCommand,
    list: () => state.projects.map(({ id, title, mode, updatedAt }) => ({ id, title, mode, updatedAt })),
    get: (id) => projectById(state, id),
    logs: (id, nodeId) => state.logs.filter((log) => log.projectId === id && (!nodeId || log.nodeId === nodeId))
      .map(({ request, response, ...summary }) => summary),
    log: (id, logId) => state.logs.find((log) => log.projectId === id && log.id === logId),
    create: ({ title, script, aspect }) => mutate((draft) => {
      const now = new Date().toISOString();
      const source = required(script, '请先输入或导入剧本。');
      const project = { id: randomUUID(), title: string(title, 120) || source.split('\n')[0].slice(0, 35), script: source,
        mode: 'live', aspect: ['16:9', '9:16', '1:1'].includes(aspect) ? aspect : '16:9',
        episodes: [{ id: randomUUID(), title: '第一集', scenes: [] }], nodes: planningNodes(), job: { status: 'idle' }, createdAt: now, updatedAt: now };
      draft.projects.unshift(project);
      return project;
    }),
    edit: (id, patch) => change(id, (project) => {
      if (patch.title !== undefined) project.title = required(patch.title, '请输入项目名称。', 120);
      if (patch.script !== undefined) updateScript(project, patch.script, patch.baseRevision);
    }),
    deleteProject: (id) => mutate((draft) => {
      const project = projectById(draft, id);
      assertCanDelete(project);
      draft.projects = draft.projects.filter((item) => item.id !== id);
      draft.logs = draft.logs.filter((log) => log.projectId !== id);
      return { deleted: true, id };
    }),
    deleteNode: (id, nodeId) => change(id, (project) => {
      const node = nodeById(project, nodeId);
      assertCanDelete(project);
      if (planningStage(node)) throw new AppError(409, '规划阶段是工作流必需节点，不能删除。');
      removeNodes(project, [node], invalidateDownstream);
    }),
    optimizeScript,
    applyScriptOptimization: (id, { turnId }) => change(id, (project) => {
      const turn = project.scriptOptimization?.turns.find((item) => item.id === turnId);
      if (!turn?.script) throw new AppError(404, '没有找到该改稿。');
      if (turn.appliedAt || turn.baseRevision !== (project.scriptRevision ?? 0)) throw new AppError(409, '该改稿已处理或原稿已更改，请使用最新改稿。');
      if (project.job.status === 'running') throw new AppError(409, '请先暂停工作流并等待当前节点结束。');
      updateScript(project, turn.script);
      turn.appliedAt = new Date().toISOString();
    }),
    editVisualAsset: (id, assetId, patch) => change(id, async (project) => {
      if (project.job.status === 'running' || runners.has(id) || optimizingProjects.has(id) || project.nodes.some(node => node.status === 'running')) throw new AppError(409, '请先暂停工作流并等待当前任务结束。');
      const definition = project.visualAssets?.find(item => item.id === assetId);
      if (!definition) throw new AppError(404, '没有找到该素材。');
      const name = required(patch.name ?? definition.name, '请输入素材名称。', 120);
      const description = required(patch.description ?? definition.description, '请输入外观描述。', 4000);
      if (project.visualAssets.some(item => item.id !== assetId && item.name === name)) throw new AppError(400, '已有同名素材，请使用不同名称。');
      let image;
      if (patch.image !== undefined) {
        if (typeof patch.image !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(patch.image) || patch.image.length > 14_000_000) throw new AppError(400, '请选择不超过 10 MB 的 PNG、JPEG 或 WebP 图片。');
        try { image = await persistAsset({ url: patch.image }, 'image', mediaRoot); }
        catch { throw new AppError(400, '图片格式无效，请选择 PNG、JPEG 或 WebP 图片。'); }
      }
      syncVisualAsset(project, definition, { name, description, image });
      if (patch.referenceImage !== undefined) {
        let referenceImage;
        if (patch.referenceImage !== null) {
          if (typeof patch.referenceImage !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(patch.referenceImage) || patch.referenceImage.length > 14_000_000) throw new AppError(400, '参考图请选择不超过 10 MB 的 PNG、JPEG 或 WebP 图片。');
          try { referenceImage = await persistAsset({ url: patch.referenceImage }, 'image', mediaRoot); }
          catch { throw new AppError(400, '参考图格式无效，请选择 PNG、JPEG 或 WebP 图片。'); }
        }
        if (referenceImage) definition.referenceImage = referenceImage;
        else delete definition.referenceImage;
        const node = project.nodes.find(item => item.type === 'asset' && item.visualAssetId === assetId);
        if (node && !image) node.status = node.asset ? 'stale' : 'idle';
      }
    }),
    editNode: (id, nodeId, patch) => change(id, (project) => {
      const node = nodeById(project, nodeId);
      if (Number.isFinite(patch.x) && Number.isFinite(patch.y)) {
        node.x = Math.max(-100000, Math.min(100000, patch.x));
        node.y = Math.max(-100000, Math.min(100000, patch.y));
      }
      const scene = sceneFor(project, node);
      const fields = ['prompt', 'model', 'provider', ...(node.type === 'plan' ? ['directorNotes'] : []), ...(planningStage(node) ? ['revisionInstructions'] : []), ...(scene ? ['inputText'] : [])]
        .filter((key) => patch[key] !== undefined && patch[key] !== (key === 'inputText' ? node.inputText ?? scene.description : node[key]));
      let assetIds;
      if (patch.visualAssetIds !== undefined) {
        const available = new Set((project.visualAssets ?? []).map(({ id }) => id));
        if (node.type !== 'image' || !scene || !Array.isArray(patch.visualAssetIds) || patch.visualAssetIds.length > 24
          || patch.visualAssetIds.some((id) => !available.has(id))) throw new AppError(400, '请选择素材库中的有效素材，每个分镜最多引用 24 项。');
        const ids = [...new Set(patch.visualAssetIds)];
        const current = scene.visualAssetIds ?? [];
        if (ids.length !== current.length || ids.some((id) => !current.includes(id))) assetIds = ids;
      }
      if (!fields.length && !assetIds) return;
      if (project.nodes.some((item) => item.status === 'running')) throw new AppError(409, '请先暂停工作流并等待当前节点结束。');
      const modelType = planningStage(node) ? 'plan' : node.type === 'asset' ? 'image' : node.type;
      if (patch.provider !== undefined && !listProviders().some((provider) => provider.id === patch.provider && provider.types.includes(modelType))) {
        throw new AppError(400, '该渠道不支持这一类型的节点。');
      }
      for (const key of fields) {
        node[key] = ['directorNotes', 'revisionInstructions'].includes(key) ? string(patch[key], 4000) : key === 'inputText' ? string(patch[key], 8000)
          : required(patch[key], '提示词、渠道或模型不能为空。', key === 'prompt' ? 30000 : 200);
      }
      if (assetIds) scene.visualAssetIds = assetIds;
      if (node.type === 'plan' && fields.includes('directorNotes')) delete project.planning;
      else clearPlanning(project, node);
      invalidate(node);
      invalidateDownstream(project, node);
    }),
    addScene: (id, episodeId, patch) => change(id, (project) => {
      const episode = project.episodes.find((item) => item.id === episodeId);
      if (!episode) throw new AppError(404, '没有找到这一集。');
      if (project.nodes.some((node) => node.status === 'running') || project.nodes.some(node => planningStage(node) && pending(node))) throw new AppError(409, '请先完成四阶段规划并暂停生成。');
      if (episode.scenes.length >= 60) throw new AppError(400, '一集最多支持 60 个分镜。');
      const scene = { id: randomUUID(), title: required(patch.title, '请输入分镜名称。', 120),
        description: required(patch.description, '请输入画面描述。'), duration: Math.round(Math.max(1, Math.min(30, Number(patch.duration) || 5))) };
      episode.scenes.push(scene);
      project.nodes.push(...sceneNodes(episodeId, scene));
    }),
    control: async (id, { action, episodeId, nodeId, downstream, revisionInstructions } = {}) => {
      const project = await change(id, (item) => {
        if (action === 'pause') {
          if (item.job.status === 'running') item.job.status = 'paused';
          return;
        }
        if (!['run', 'retry', 'resume', 'repair'].includes(action)) throw new AppError(400, '无法识别该工作流操作。');
        if (item.nodes.some((node) => node.status === 'running') || item.job.status === 'running') throw new AppError(409, '正在执行节点，请先暂停并等待当前节点结束。');
        for (const fallback of planningNodes()) {
          const node = item.nodes.find(node => node.type === fallback.type);
          if (node && node.prompt === legacyPlanningPrompts[node.type]) node.prompt = fallback.prompt;
        }
        const legacyPlanning = item.planning && Number(item.planning.version || 1) < PLANNING_VERSION;
        const needsPlanning = !nodeId || planningStage(item.nodes.find(node => node.id === nodeId)) || item.nodes.some(node => planningStage(node) && pending(node));
        if (legacyPlanning && needsPlanning) {
          delete item.planning;
          const plan = item.nodes.find(node => node.type === 'plan');
          invalidate(plan); invalidateDownstream(item, plan);
          // Old row-coverage feedback cannot be used to repair the new contract.
          if (action === 'repair' || action === 'resume') {
            item.job = { status: 'running', nodeId: plan.id, downstream: true, planningOnly: true };
            return;
          }
        }
        if (action === 'repair') {
          const feedback = item.planning?.feedback?.filter(issue => issue.severity === 'error') || [];
          if (!feedback.length) throw new AppError(409, '当前没有待修订的校验反馈。');
          const stage = ['adaptation', 'performance', 'storyboard', 'review'].find(stage => feedback.some(issue => issue.stage === stage)) || 'storyboard';
          const node = item.nodes.find(node => planningStage(node) === stage);
          if (string(revisionInstructions, 4000)) node.revisionInstructions = string(revisionInstructions, 4000);
          clearPlanning(item, node); invalidate(node); invalidateDownstream(item, node);
          item.job = { status: 'running', nodeId: node.id, downstream: true, planningOnly: true };
          return;
        }
        if (action === 'resume') {
          if (!['paused', 'error'].includes(item.job.status)) throw new AppError(409, '当前没有可继续的任务。');
          item.job.status = 'running';
          delete item.job.reason;
          delete item.job.failedNodeId;
          delete item.job.errorKind;
          return;
        }
        const node = nodeId ? nodeById(item, nodeId) : undefined;
        if (episodeId && !item.episodes.some((episode) => episode.id === episodeId)) throw new AppError(404, '没有找到这一集。');
        if (node && !planningStage(node) && item.nodes.some(item => planningStage(item) && pending(item))) throw new AppError(409, '请先完成四阶段规划后再运行媒体节点。');
        if (action === 'retry' && node) {
          clearPlanning(item, node);
          invalidate(node);
          invalidateDownstream(item, node);
        }
        item.job = { status: 'running', episodeId: node?.episodeId || episodeId, nodeId, downstream: Boolean(downstream) };
      });
      if (project.job.status === 'running') startRunner(id);
      return project;
    },
  };
}
