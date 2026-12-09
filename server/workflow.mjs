import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { demoProject, demoScenes, planNode, sceneNodes } from './demo.mjs';
import { generate, listProviders } from './providers.mjs';
import { createTransport, persistAsset, imageDataUrl } from './transport.mjs';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function string(value, limit = 30000) {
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

function pending(node) {
  return node.status !== 'done';
}

function invalidate(node) {
  node.status = node.asset || node.status === 'done' ? 'stale' : 'idle';
  delete node.error;
}

function invalidateDownstream(project, node) {
  for (const item of project.nodes) {
    if ((node.type === 'plan' && item.type !== 'plan') || (node.type === 'image' && item.type === 'video' && node.sceneId === item.sceneId)) {
      invalidate(item);
    }
  }
}

function orderedNodes(project, job) {
  const plan = project.nodes[0];
  if (pending(plan)) return [plan];
  if (job.nodeId && job.nodeId !== plan.id) {
    const node = nodeById(project, job.nodeId);
    const image = node.type === 'video' && imageFor(project, node);
    const child = job.downstream && node.type === 'image' && project.nodes.find((item) => item.type === 'video' && item.sceneId === node.sceneId);
    return [image, node, child].filter(Boolean);
  }
  if (job.nodeId && !job.downstream) return [plan];
  return project.nodes.filter((node) => node.type !== 'plan' && (!job.episodeId || node.episodeId === job.episodeId));
}

function applyPlan(project, output) {
  if (!Array.isArray(output.episodes) || !output.episodes.length) throw new Error('模型没有返回有效分集。');
  const episodes = output.episodes.slice(0, 50).map((item, index) => ({
    id: project.episodes[index]?.id || randomUUID(),
    title: string(item.title, 120) || `第 ${index + 1} 集`,
    scenes: (Array.isArray(item.scenes) ? item.scenes : []).slice(0, 60).map((scene, sceneIndex) => ({
      id: randomUUID(), title: string(scene.title, 120) || `分镜 ${sceneIndex + 1}`,
      description: string(scene.description), imagePrompt: string(scene.imagePrompt), videoPrompt: string(scene.videoPrompt),
      duration: Math.round(Math.max(1, Math.min(30, Number(scene.duration) || 5))), demoIndex: scene.demoIndex,
    })),
  })).filter((item) => item.scenes.length);
  if (!episodes.length) throw new Error('模型没有返回有效分镜。');
  project.episodes = episodes;
  project.nodes = [project.nodes[0], ...episodes.flatMap((episode) => episode.scenes.flatMap((scene) => sceneNodes(episode.id, scene)))];
}

async function demoOutput(project, node) {
  await new Promise((resolve) => setTimeout(resolve, 350));
  if (node.type === 'plan') {
    return { episodes: [{ title: '第一集 · 雨夜来信', scenes: demoScenes.map((scene, index) => ({ ...scene, demoIndex: index + 1 })) }] };
  }
  const scene = project.episodes.flatMap((episode) => episode.scenes).find((item) => item.id === node.sceneId);
  const index = scene.demoIndex ?? (project.episodes[0].scenes.indexOf(scene) % demoScenes.length + 1);
  const poster = `/assets/demo-${index}.jpg`;
  return node.type === 'image' ? { url: poster, demo: true }
    : { url: `/assets/demo-${index}.mp4`, poster, duration: demoScenes[index - 1].duration, demo: true };
}

export async function openWorkflow({ dataRoot, mediaRoot, transport = createTransport, runModel = generate }) {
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

  function mutate(fn) {
    const result = writeQueue.then(async () => {
      const draft = structuredClone(state);
      const result = await fn(draft);
      const tmp = `${stateFile}.tmp`;
      await writeFile(tmp, JSON.stringify(draft), { mode: 0o600 });
      await rename(tmp, stateFile);
      state = draft;
      return structuredClone(result);
    });
    writeQueue = result.catch(() => {});
    return result;
  }

  async function change(id, fn) {
    return mutate((draft) => {
      const project = projectById(draft, id);
      fn(project);
      project.updatedAt = new Date().toISOString();
      return project;
    });
  }

  const wasInterrupted = (project) => project.job.status === 'running' || project.nodes.some((node) => node.status === 'running');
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
      const scene = snapshot.episodes.flatMap((episode) => episode.scenes).find((item) => item.id === node.sceneId);
      try {
        let output;
        if (snapshot.mode === 'demo') {
          output = await demoOutput(snapshot, node);
        } else {
          const image = node.type === 'video' && imageFor(snapshot, node)?.asset;
          const source = image?.sourceUrl;
          const imageData = image ? await imageDataUrl(image.url, mediaRoot) : undefined;
          const meta = { projectId: id, episodeId: node.episodeId, nodeId, nodeTitle: node.title, type: node.type, provider: node.provider, model: node.model };
          const request = transport(meta, (log) => mutate((draft) => {
            const index = draft.logs.findIndex((item) => item.id === log.id);
            if (index < 0) draft.logs.unshift(log);
            else draft.logs[index] = log;
          }));
          const text = node.inputText ?? scene?.description;
          const prompt = text ? `分镜文本：${text}\n生成提示词：${node.prompt}` : node.prompt;
          output = await runModel({ type: node.type, provider: node.provider, model: node.model, prompt,
            input: { script: snapshot.script, title: snapshot.title, aspect: snapshot.aspect, scene, duration: scene?.duration,
              imageUrl: source || imageData, imageSourceUrl: source, imageDataUrl: imageData }, request });
          if (node.type !== 'plan') {
            const poster = node.type === 'video' ? image?.url : undefined;
            output = { ...await persistAsset(output, node.type, mediaRoot), poster,
              duration: node.type === 'video' ? output.duration || scene?.duration : undefined };
          }
        }
        await change(id, (project) => {
          const target = nodeById(project, nodeId);
          if (node.type === 'plan') applyPlan(project, output);
          else target.asset = output;
          target.status = 'done';
        });
      } catch (error) {
        await change(id, (project) => {
          const target = nodeById(project, nodeId);
          target.status = 'error';
          target.error = string(error.message, 1000) || '模型调用失败。';
          project.job.status = 'error';
          project.job.reason = target.error;
          project.job.failedNodeId = nodeId;
        });
      }
    }
  }

  return {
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
        episodes: [{ id: randomUUID(), title: '第一集', scenes: [] }], nodes: [planNode()], job: { status: 'idle' }, createdAt: now, updatedAt: now };
      draft.projects.unshift(project);
      return project;
    }),
    edit: (id, patch) => change(id, (project) => {
      if (patch.title !== undefined) project.title = required(patch.title, '请输入项目名称。', 120);
      if (patch.script !== undefined) {
        if (project.nodes.some((node) => node.status === 'running')) throw new AppError(409, '请先暂停工作流并等待当前节点结束。');
        const script = required(patch.script, '剧本不能为空。');
        if (script !== project.script) {
          project.script = script;
          invalidate(project.nodes[0]);
          invalidateDownstream(project, project.nodes[0]);
        }
      }
    }),
    editNode: (id, nodeId, patch) => change(id, (project) => {
      const node = nodeById(project, nodeId);
      if (Number.isFinite(patch.x) && Number.isFinite(patch.y)) {
        node.x = Math.max(-100000, Math.min(100000, patch.x));
        node.y = Math.max(-100000, Math.min(100000, patch.y));
      }
      const fields = ['prompt', 'model', 'provider', ...(node.type === 'plan' ? [] : ['inputText'])].filter((key) => patch[key] !== undefined && patch[key] !== node[key]);
      if (!fields.length) return;
      if (project.nodes.some((item) => item.status === 'running')) throw new AppError(409, '请先暂停工作流并等待当前节点结束。');
      if (patch.provider !== undefined && !listProviders().some((provider) => provider.id === patch.provider && provider.types.includes(node.type))) {
        throw new AppError(400, '该渠道不支持这一类型的节点。');
      }
      for (const key of fields) {
        node[key] = key === 'inputText' ? string(patch[key], 8000)
          : required(patch[key], '提示词、渠道或模型不能为空。', key === 'prompt' ? 30000 : 200);
      }
      invalidate(node);
      invalidateDownstream(project, node);
    }),
    addScene: (id, episodeId, patch) => change(id, (project) => {
      const episode = project.episodes.find((item) => item.id === episodeId);
      if (!episode) throw new AppError(404, '没有找到这一集。');
      if (project.nodes.some((node) => node.status === 'running') || pending(project.nodes[0])) throw new AppError(409, '请先完成剧本拆解并暂停生成。');
      if (episode.scenes.length >= 60) throw new AppError(400, '一集最多支持 60 个分镜。');
      const scene = { id: randomUUID(), title: required(patch.title, '请输入分镜名称。', 120),
        description: required(patch.description, '请输入画面描述。'), duration: Math.round(Math.max(1, Math.min(30, Number(patch.duration) || 5))) };
      episode.scenes.push(scene);
      project.nodes.push(...sceneNodes(episodeId, scene));
    }),
    control: async (id, { action, episodeId, nodeId, downstream } = {}) => {
      const project = await change(id, (item) => {
        if (action === 'pause') {
          if (item.job.status === 'running') item.job.status = 'paused';
          return;
        }
        if (!['run', 'retry', 'resume'].includes(action)) throw new AppError(400, '无法识别该工作流操作。');
        if (item.nodes.some((node) => node.status === 'running') || item.job.status === 'running') throw new AppError(409, '正在执行节点，请先暂停并等待当前节点结束。');
        if (action === 'resume') {
          if (!['paused', 'error'].includes(item.job.status)) throw new AppError(409, '当前没有可继续的任务。');
          item.job.status = 'running';
          delete item.job.reason;
          return;
        }
        const node = nodeId ? nodeById(item, nodeId) : undefined;
        if (episodeId && !item.episodes.some((episode) => episode.id === episodeId)) throw new AppError(404, '没有找到这一集。');
        if (node && pending(item.nodes[0]) && node.type !== 'plan') throw new AppError(409, '剧本已更新，请先重新拆解后再运行分镜节点。');
        if (action === 'retry' && node) {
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
