import { mountCanvas } from './canvas.mjs';
import { icon } from './icons.mjs';
import { mountScriptWorkspace, readScriptFile } from './script-workspace.mjs';

const $ = (selector) => document.querySelector(selector);
const escape = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const localAsset = (value) => /^\/(?:media|assets)\/[a-z0-9.-]+$/i.test(value ?? '') ? escape(value) : '';
const id = (value) => encodeURIComponent(value);
const labels = { plan: '影视化改编', performance: '表演节拍', storyboard: '分镜拆解', review: '语义校验', asset: '素材设定图', image: '分镜图', video: '视频生成' };
const typeIcons = { plan: 'text', performance: 'text', storyboard: 'text', review: 'text', asset: 'image', image: 'image', video: 'video' };
const planningType = node => ['plan', 'performance', 'storyboard', 'review'].includes(node?.type);
const assetKinds = { character: '人物', location: '场景', prop: '道具' };
const providerType = (node) => planningType(node) ? 'plan' : node.type === 'asset' ? 'image' : node.type;
const statuses = { idle: '待生成', done: '已完成', running: '生成中', error: '失败', stale: '待更新' };
const jobs = { idle: '准备就绪', done: '生成完成', running: '工作流运行中', error: '生成中断', paused: '已暂停' };
const planningStages = { adaptation: '影视化改编', performance: '表演节拍', storyboard: '分镜拆解', review: '语义校验' };
const state = { project: null, episodeId: null, selected: null, selectedIds: [], settings: { providers: [] }, panel: 'inspect', sequence: 0, inspectorKey: '', logs: [] };
let clipboardId;
let canvasQueue = Promise.resolve();
const dialog = $('#dialog');
const inspector = $('#inspector');
const viewportStore = (() => { try { return JSON.parse(localStorage.getItem('taleframe.viewport')) || {}; } catch { return {}; } })();

document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = icon(element.dataset.icon); });

async function api(url, method = 'GET', data) {
  const response = await fetch(url, { method, headers: data ? { 'content-type': 'application/json' } : undefined, body: data ? JSON.stringify(data) : undefined });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '操作失败，请重试。');
    error.status = response.status;
    throw error;
  }
  return result;
}

function toast(message, error = false) {
  const element = document.createElement('div');
  element.className = `toast${error ? ' toast-error' : ''}`;
  element.innerHTML = `${icon(error ? 'help' : 'check')}<span>${escape(message)}</span>`;
  $('#toast-region').append(element);
  setTimeout(() => element.remove(), error ? 7200 : 3400);
}

const projectUrl = (tail = '') => `/api/projects/${id(state.project.id)}${tail}`;
const activeEpisode = () => state.project?.episodes.find((episode) => episode.id === state.episodeId);
const selectedNode = () => state.project?.nodes.find((node) => node.id === state.selected);
const scriptWorkspace = mountScriptWorkspace($('#script-workspace'), {
  escape, getProject: () => state.project, getProviders: () => state.settings.providers,
  change: (tail, method, data) => change(tail, method, data, { reconcile: true }), showSettings,
});

function accept(project, { initial = false } = {}) {
  const currentId = state.project?.id;
  if (initial || currentId !== project.id) {
    state.episodeId = project.episodes[0]?.id;
    state.selected = project.mode === 'demo' ? project.nodes.find((node) => node.type === 'image')?.id ?? 'plan' : 'plan';
    state.selectedIds = [state.selected];
    state.panel = 'inspect';
    state.inspectorKey = '';
    try { localStorage.setItem('taleframe.project', project.id); } catch { /* storage is optional */ }
  }
  state.project = project;
  if (!activeEpisode()) state.episodeId = project.episodes[0]?.id;
  state.selectedIds = state.selectedIds.filter((id) => project.nodes.some((node) => node.id === id));
  if (state.selected && state.selected !== '__library__' && !selectedNode()) state.selected = state.selectedIds.at(-1) ?? null;
  render();
  scriptWorkspace.update();
}

async function openProject(projectId) {
  const version = ++state.sequence;
  const project = await api(`/api/projects/${id(projectId)}`);
  if (version === state.sequence) accept(project, { initial: true });
}

async function refreshProject(projectId) {
  if (state.project?.id !== projectId) return;
  const version = state.sequence;
  const latest = await api(projectUrl()).catch(() => null);
  if (latest && version === state.sequence) accept(latest);
}

async function change(tail, method, data, { reconcile = false } = {}) {
  const projectId = state.project.id;
  const url = projectUrl(tail);
  const version = ++state.sequence;
  try {
    const result = await api(url, method, data);
    if (version === state.sequence) accept(result);
    else if (reconcile) await refreshProject(projectId);
    return result;
  } catch (error) {
    if (reconcile && error.status === 409) await refreshProject(projectId);
    throw error;
  }
}

const canvas = mountCanvas($('#canvas'), {
  onSelect(nodeId, nodeIds = nodeId ? [nodeId] : []) {
    state.selected = nodeId;
    state.selectedIds = nodeIds;
    state.panel = 'inspect';
    if (nodeId && matchMedia('(max-width: 900px)').matches) document.body.classList.add('show-right');
    render();
  },
  onMove(nodeId, point) {
    void change(`/nodes/${id(nodeId)}`, 'PATCH', point).catch((error) => toast(error.message, true));
  },
  onCommand: (action, data) => { void canvasAction(action, data).catch((error) => toast(error.message, true)); },
  onHelp: () => showShortcuts(),
  onAdd: () => showAddScene(),
  onViewChange(view) {
    if (!state.project || !state.episodeId) return;
    viewportStore[state.project.id] ??= {};
    viewportStore[state.project.id][state.episodeId] = view;
    try { localStorage.setItem('taleframe.viewport', JSON.stringify(viewportStore)); } catch { /* storage is optional */ }
  },
});

function canvasAction(action, data = {}) {
  if (!state.project) return Promise.resolve();
  if (action === 'save') return canvasQueue.then(() => toast('画布操作会自动保存到本机，无需手动保存'));
  if (action === 'run') {
    if (state.selectedIds.length !== 1 || !selectedNode()) return Promise.resolve(toast('请选择一个节点运行'));
    return operate('run-node');
  }
  const projectId = state.project.id;
  const episodeId = state.episodeId;
  const nodeIds = data.nodeIds ?? state.selectedIds;
  const task = canvasQueue.then(async () => {
    const version = ++state.sequence;
    try {
      const result = await api(`/api/projects/${id(projectId)}/canvas`, 'POST', { ...data, action, episodeId, nodeIds, clipboardId });
      if (result.clipboardId) clipboardId = result.clipboardId;
      if (state.project?.id === projectId && version === state.sequence) {
        if (state.episodeId === episodeId && !['move', 'copy', 'group', 'ungroup'].includes(action)) {
          state.selectedIds = result.selectedIds;
          state.selected = result.selectedIds.at(-1) ?? null;
        }
        accept(result.project);
        if (state.episodeId === episodeId && ['paste', 'duplicate'].includes(action)) canvas.fit();
      }
      if (action !== 'move') toast(({ copy: '已复制，分镜将连同图片与视频一起粘贴', cut: '已剪切，可粘贴或撤销', paste: '已粘贴', duplicate: '已创建副本', delete: '已删除，可按 Ctrl/Cmd + Z 撤销', undo: '已撤销', redo: '已重做', group: '已编组', ungroup: '已解组' })[action] ?? '已保存');
      return result;
    } catch (error) {
      if (state.project?.id === projectId) await refreshProject(projectId);
      throw error;
    }
  });
  canvasQueue = task.catch(() => {});
  return task;
}

function showShortcuts() {
  const shortcuts = [
    ['拖动空白 / Shift 拖动空白', '框选 / 追加框选'], ['Shift / Ctrl / Cmd + 点选', '追加或取消选择'],
    ['Ctrl/Cmd + A', '全选当前画布'], ['Del / Backspace', '删除选中节点'],
    ['Ctrl/Cmd + C / X / V', '复制 / 剪切 / 粘贴'], ['Ctrl/Cmd + D', '创建副本'],
    ['Ctrl/Cmd + Z', '撤销画布操作'], ['Ctrl/Cmd + Shift + Z / Ctrl + Y', '重做'],
    ['Ctrl/Cmd + G / Ctrl/Cmd + Shift + G', '编组 / 解组'], ['Shift + Alt/Option + F', '整理画布'],
    ['空格 / 中键 / 右键 + 拖动', '平移画布'], ['滚轮 / Ctrl/Cmd + 滚轮', '缩放画布'],
    ['Ctrl/Cmd + + / -', '放大 / 缩小'], ['0 / Ctrl/Cmd + 0', '适配整张画布'],
    ['1 / Ctrl/Cmd + 1', '恢复 100%'], ['F / 2', '适配选中节点（无选择时适配画布）'],
    ['V / H', '选择 / 平移工具'], ['方向键 / Shift + 方向键', '移动选中节点 8 / 32 像素'],
    ['Enter', '运行单个选中节点'], ['Ctrl/Cmd + S', '确认自动保存'], ['Esc', '清空选择'], ['? / /', '打开快捷键帮助'],
  ];
  modal('画布快捷键', `<div class="modal-form shortcut-list">${shortcuts.map(([key, label]) => `<div><kbd>${escape(key)}</kbd><span>${escape(label)}</span></div>`).join('')}<p class="fine-print">Mac 使用 Cmd 替代 Ctrl。双击空白可添加分镜。输入框、视频和弹窗内不触发画布操作。撤销历史保留本次服务会话最近 30 次画布操作；生成或修改剧本后不能恢复旧画布。</p></div>`, true);
}

function progressMarkup(project, episode) {
  const video = project.nodes.filter((node) => node.type === 'video' && node.episodeId === episode.id);
  const complete = video.filter((node) => node.status === 'done').length;
  return `${complete} / ${video.length}`;
}

function renderLeft(project, episode) {
  const cover = localAsset(project.nodes.find((node) => node.type === 'image' && node.asset)?.asset.url);
  $('#left-project').innerHTML = `<button class="project-card" data-action="edit-script">
    <span class="project-cover">${cover ? `<img src="${cover}" alt="">` : icon('folder')}</span>
    <span class="project-info"><strong>${escape(project.title)}</strong><span>${project.mode === 'demo' ? '示例项目' : '短剧项目'} · ${project.episodes.length} 集</span></span>
    <span class="project-arrow">${icon('chevron')}</span></button>`;
  const scenes = episode?.scenes ?? [];
  const episodes = project.episodes.map((item) => `<option value="${escape(item.id)}" ${item.id === episode?.id ? 'selected' : ''}>${escape(item.title)}</option>`).join('');
  $('#scene-list').innerHTML = `<div class="sidebar-section"><div class="section-label">剧集</div>
    <div class="episode-select">${icon('video')}<select aria-label="切换剧集" id="episode-select">${episodes}</select>${icon('down')}</div></div>
    <div class="sidebar-section shot-section"><div class="section-header"><span class="section-label">分镜 <span class="section-count">${scenes.length}</span></span>
      <button class="icon-button" data-action="add-scene" title="添加分镜" aria-label="添加分镜">${icon('plus')}</button></div>
      <div class="scene-items">${scenes.map((scene, index) => {
        const image = project.nodes.find((node) => node.type === 'image' && node.sceneId === scene.id);
        const video = project.nodes.find((node) => node.type === 'video' && node.sceneId === scene.id);
        const poster = localAsset(image?.asset?.url);
        const active = selectedNode()?.sceneId === scene.id;
        return `<button class="scene-row${active ? ' active' : ''}" data-action="focus-node" data-node="${escape(image?.id)}" aria-pressed="${active}">
          <span class="scene-thumb">${poster ? `<img src="${poster}" alt="">` : icon('image')}</span>
          <span class="scene-name"><strong>${escape(scene.title)}</strong><span>${String(index + 1).padStart(2, '0')} · ${scene.duration} 秒</span></span>
          <span class="small-status ${video?.status === 'done' ? 'done' : video?.status === 'error' ? 'error' : 'idle'}" title="${escape(statuses[video?.status])}"></span></button>`;
      }).join('') || '<p class="empty-small">运行剧本拆解后，这里会出现分镜。</p>'}</div>
    </div><button class="sidebar-new" data-action="create">${icon('plus')}新建项目</button>`;
}

function providerChoices(node) {
  const providers = state.settings.providers.filter((provider) => provider.types.includes(providerType(node)));
  return providers.map((provider) => `<option value="${escape(provider.id)}" ${provider.id === node.provider ? 'selected' : ''}>${escape(provider.name)}</option>`).join('');
}

function planningMarkup(planning, stage) {
  if (!planning) return '<p class="planning-hint">直接输入故事素材，AI 丰富情节并设计每集前十秒的开场，再生成表演节拍与分镜。</p>';
  const records = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
  const names = new Map(records(planning.adaptation?.characters).map(item => [item.id, item.name]));
  const stages = Object.entries(planningStages).map(([key, label]) => {
    const node = state.project.nodes.find(node => (node.type === 'plan' ? 'adaptation' : node.type) === key);
    return `<li${node?.status === 'running' ? ' aria-current="step"' : ''}>${escape(label)} · ${node?.status === 'done' ? '已完成' : node?.status === 'error' ? '待修订' : node?.status === 'running' ? '处理中' : '待处理'}</li>`;
  }).join('');
  const adaptation = records(planning.adaptation?.scenes).map(scene => `<section><strong>${escape(scene.episode)} · ${escape(scene.title || scene.setting)}</strong>${records(scene.events).map(event => `<p>${event.speakerId ? `${escape(names.get(event.speakerId) || event.speakerId)}：` : ''}${escape(event.text)}</p>`).join('')}</section>`).join('');
  const brief = planning.adaptation?.creativeBrief;
  const creation = brief ? `<section><strong>创作方向</strong><p>${escape(brief.premise)}</p><p>核心冲突：${escape(brief.centralConflict)}</p><p>人物变化：${escape(brief.characterArc)}</p>${(Array.isArray(brief.retainedElements) ? brief.retainedElements : []).map(item => `<p>保留：${escape(item)}</p>`).join('')}${(Array.isArray(brief.enhancements) ? brief.enhancements : []).map(item => `<p>创作：${escape(item)}</p>`).join('')}</section>` : '';
  const hooks = records(planning.adaptation?.openingHooks).map(hook => `<section><strong>${escape(hook.episode)} · 前十秒开场</strong><p>${escape(hook.promise)}</p></section>`).join('');
  const beats = records(planning.performance?.scenes).flatMap(scene => records(scene.beats)).map(beat => `<section><p><strong>${escape(beat.focus)}</strong> · ${escape(beat.duration)} 秒</p><p>${escape(beat.action)}</p><p>回应：${escape(beat.reaction)}</p></section>`).join('');
  const issues = [...new Map([...records(planning.review?.issues), ...records(planning.feedback)].map(issue => [JSON.stringify([issue.stage, issue.code, issue.message, issue.evidence]), issue])).values()];
  return `<div class="planning-results"><ol class="planning-stages">${stages}</ol>
    ${stage === 'storyboard' && planning.storyboardProgress ? `<p class="planning-hint">场景分镜：已保存 ${escape(planning.storyboardProgress.completed)} / ${escape(planning.storyboardProgress.total)} 批${planning.storyboardProgress.currentSceneId ? ` · 当前 ${escape(planning.storyboardProgress.currentSceneId)}` : ''}。中断后可继续已保存的进度。</p>` : ''}
    ${stage === 'adaptation' && adaptation ? `<details open><summary>影视化改编产物</summary><p>${escape(planning.adaptation.summary)}</p>${creation}${hooks}${adaptation}</details>` : ''}
    ${stage === 'performance' && beats ? `<details open><summary>表演节拍产物</summary>${beats}</details>` : ''}
    ${stage === 'storyboard' && planning.storyboard ? `<details open><summary>分镜拆解产物</summary><pre class="planning-json">${escape(JSON.stringify(planning.storyboard, null, 2))}</pre></details>` : ''}
    ${stage === 'review' && planning.review ? `<p>${escape(planning.review.summary)}</p>` : ''}
    ${stage === 'review' && planning.review?.verification ? `<details><summary>校验复核记录</summary>${planning.review.verification.decisions.map(decision => `<section><p>原意见：${escape(planning.review.verification.originalReview.issues[decision.index]?.message || '')}</p><p>${escape({ confirmed: '确认错误', downgrade: '转为建议', dismiss: '未发现该错误' }[decision.verdict] || '')}：${escape(decision.reason)}</p></section>`).join('')}</details>` : ''}
    ${planning.status === 'passed' ? `<p class="planning-hint">语义校验已通过${issues.some(item => item.severity === 'warning') ? '，有可选优化建议' : ''}。</p>` : ''}
    ${issues.length ? `<details open><summary>校验意见</summary>${issues.map(item => `<p>${item.severity === 'error' ? '需修订' : '建议'} · ${escape(planningStages[item.stage] || '')}：${escape(item.message)}${item.evidence ? `<small>${escape(item.evidence)}</small>` : ''}</p>`).join('')}</details>` : ''}</div>`;
}

function renderInspector(force = false) {
  document.querySelector('[data-action="inspect"]').setAttribute('aria-selected', String(state.panel === 'inspect'));
  document.querySelector('[data-action="logs"]').setAttribute('aria-selected', String(state.panel === 'logs'));
  if (state.panel === 'logs') return renderLogs();
  if (state.selected === '__library__') {
    state.inspectorKey = '';
    const assets = state.project.visualAssets ?? [];
    inspector.innerHTML = `<div class="panel-empty"><span>${icon('image')}</span><strong>素材库 · 共用视觉设定</strong><p>剧本拆解 → 人物 / 场景 / 道具设定图 → 引用到分镜图 → 视频</p></div><div class="scene-items">${assets.map((asset) => {
      const node = state.project.nodes.find((node) => node.visualAssetId === asset.id);
      const count = state.project.episodes.flatMap(({ scenes }) => scenes).filter((scene) => scene.visualAssetIds?.includes(asset.id)).length;
      return `<button class="button quiet library-entry" data-action="focus-node" data-node="${escape(node?.id ?? 'plan')}">${icon('image')}<span>${escape(asset.name)}<small>${assetKinds[asset.kind] ?? '视觉素材'} · ${count} 个分镜引用 · ${statuses[node?.status] ?? '需重新拆解'}</small></span></button>`;
    }).join('') || '<p class="empty-small">尚未建立素材库。运行剧本拆解后，这里会列出人物、场景与道具。旧项目可重新拆解以启用素材库。</p>'}</div><button class="button outlined" data-action="focus-node" data-node="plan">查看剧本拆解节点</button>`;
    return;
  }
  if (state.selectedIds.length > 1) {
    state.inspectorKey = '';
    inspector.innerHTML = `<div class="panel-empty"><span>${icon('workflow')}</span><strong>已选择 ${state.selectedIds.length} 个节点</strong><p>拖动任意选中节点可整体移动；按 Del 删除，Ctrl/Cmd + C 复制。</p></div><div class="inspector-actions"><button class="button outlined" data-action="copy-nodes">复制节点</button><button class="button quiet danger-text" data-action="delete-node">删除选中节点</button></div>`;
    return;
  }
  const node = selectedNode();
  const scene = activeEpisode()?.scenes.find((item) => item.id === node?.sceneId);
  const assets = state.project.visualAssets ?? [];
  const key = JSON.stringify([node, scene?.visualAssetIds, assets, state.settings.providers.length, planningType(node) ? state.project.planning : null]);
  if (!force && key === state.inspectorKey) return;
  if (!force && inspector.querySelector('form[data-dirty="true"]')?.dataset.node === node?.id) return;
  state.inspectorKey = key;
  if (!node) {
    inspector.innerHTML = `<div class="panel-empty"><span>${icon('tune')}</span><strong>选择一个节点</strong><p>在画布中选择节点，查看素材并调整生成设置。</p></div>`;
    return;
  }
  const definition = assets.find(({ id }) => id === node.visualAssetId);
  const preview = localAsset(node.asset?.url);
  const poster = localAsset(node.asset?.poster);
  const disabled = node.status === 'running' ? 'disabled' : '';
  const chosen = new Set(scene?.visualAssetIds);
  const hasAssetPicker = node.type === 'image' && scene && assets.length > 0;
  inspector.innerHTML = `<div class="node-head"><span class="node-kind ${node.type}">${icon(typeIcons[node.type])}</span><div><strong>${escape(node.title)}</strong><span>${labels[node.type]}${definition ? ` · ${assetKinds[definition.kind]}` : ''}</span></div>
    <span class="node-status ${node.status}"><i></i>${statuses[node.status]}</span></div>
    ${preview && node.type === 'asset' ? `<a class="asset-preview" href="${preview}" target="_blank" rel="noopener"><img class="inspector-media" src="${preview}" alt="${escape(node.title)}的多视图设定图（打开原图）"></a>` : ''}
    ${preview && node.type === 'image' ? `<img class="inspector-media" src="${preview}" alt="${escape(node.title)}">` : ''}
    ${preview && node.type === 'video' ? `<video class="inspector-media" src="${preview}" poster="${poster}" controls playsinline preload="metadata"></video>` : ''}
    ${node.type === 'plan' ? `<button class="button quiet script-link" data-action="edit-script">${icon('text')}查看和编辑剧本${icon('arrow')}</button>` : ''}
    ${planningType(node) ? planningMarkup(state.project.planning, node.type === 'plan' ? 'adaptation' : node.type) : ''}
    ${node.error ? `<div class="notice danger">${escape(node.error)}</div>` : ''}
${node.visualAssetUpdated ? '<div class="notice">引用素材已更新。已有图片和视频保持原样，需要时可手动重新生成。</div>' : ''}
    ${definition ? `<form class="inspector-form" data-form="visual-asset" data-node="${escape(node.id)}" data-asset="${escape(definition.id)}">
      <div class="form-section-title">编辑素材</div>
      <label>素材名称<input name="name" value="${escape(definition.name)}" maxlength="120" required ${disabled}></label>
      <label>外观描述<textarea name="description" maxlength="4000" required ${disabled}>${escape(definition.description)}</textarea></label>
      <label>替换设定图<input type="file" name="image" accept="image/png,image/jpeg,image/webp" ${disabled}></label>
      <label>生成参考图<input type="file" name="referenceImage" accept="image/png,image/jpeg,image/webp" ${disabled}></label>
      ${localAsset(definition.referenceImage?.url) ? `<a href="${localAsset(definition.referenceImage.url)}" target="_blank" rel="noopener"><img class="inspector-media" src="${localAsset(definition.referenceImage.url)}" alt="生成参考图"></a><label><input type="checkbox" name="removeReferenceImage" ${disabled}>移除生成参考图</label>` : ''}
      <p class="fine-print">可上传人物、场景或道具的参考图片，结合外观描述指导下次生成。保存后选择支持参考图的 agnes-image-2.5-flash，手动运行素材节点。生成后仍需核对。上传图片合计不超过 10 MB。</p>
      <p class="fine-print">保存后同步全部 ${state.project.episodes.flatMap(ep => ep.scenes).filter(scene => scene.visualAssetIds?.includes(definition.id)).length} 个引用分镜的名称与描述。已有图片和视频保留，不会自动重新生成。未上传图片时可手动运行素材节点生成新设定图。</p>
      <button class="button outlined" type="submit" ${disabled}>保存素材并同步引用</button>
    </form>` : ''}

    <form class="inspector-form" data-form="node" data-node="${escape(node.id)}">
      <div class="form-section-title">生成配置</div>
      <label>模型渠道<select name="provider" ${disabled}>${providerChoices(node)}</select></label>
      <label>模型<input name="model" value="${escape(node.model)}" maxlength="200" required ${disabled}></label>
      ${node.provider === 'comfyui' ? `<p class="fine-print">${node.model === 'wan2.2-ti2v-5b' ? 'Wan2.2：约 480p 无声视频，每镜 1～10 秒。' : 'H3：约 480p，支持生成对白和音效；目标每镜 1～10 秒，短于 4 秒按 4 秒生成，实际时长按模型帧数取整。'}生成时按需启动 ComfyUI；备用渠道可选 Grsai。</p>` : ''}
      ${node.type === 'plan' ? `<label>导演要求<textarea name="directorNotes" maxlength="4000" rows="4" placeholder="人物关系、表演意图、视角或信息揭示要求" ${disabled}>${escape(node.directorNotes || '')}</textarea></label>` : ''}
      ${planningType(node) ? `<label>修订要求<textarea name="revisionInstructions" maxlength="4000" rows="3" placeholder="补充如何处理反馈，例如保留对白，补清动作起点和移动过程" ${disabled}>${escape(node.revisionInstructions || '')}</textarea></label>` : ''}
      ${scene ? `<label>分镜文本<textarea class="shot-text" name="inputText" maxlength="8000" rows="2" ${disabled}>${escape(node.inputText ?? scene.description)}</textarea></label>` : ''}
      ${hasAssetPicker ? `<fieldset class="asset-picker" data-asset-picker ${disabled}><legend>入镜素材</legend><div>${assets.map(({ id, kind, name }) => `
        <label><input type="checkbox" name="visualAssetIds" value="${escape(id)}" ${chosen.has(id) ? 'checked' : ''}><span>${escape(name)}</span><small>${assetKinds[kind] ?? ''}</small></label>`).join('')}</div></fieldset>` : ''}
      <label>提示词<textarea name="prompt" required maxlength="30000" rows="5" ${disabled}>${escape(node.prompt)}</textarea></label>
      <button class="button outlined save-node" hidden type="submit">保存配置</button>
    </form>
    <div class="inspector-actions"><button class="button outlined" data-action="run-node" ${disabled}>${icon('play')}运行此节点</button>
      <button class="button quiet" data-action="retry-node" ${disabled}>${icon('reload')}从此处重试</button>
      ${planningType(node) && state.project.planning?.feedback?.some(issue => issue.severity === 'error') ? `<button class="button outlined" data-action="repair-planning" ${disabled}>${icon('reload')}按反馈修订规划</button><button class="button quiet" data-action="feedback-script" ${disabled}>${icon('edit')}用反馈调整剧本</button>` : ''}
      ${!planningType(node) ? `<button class="button quiet danger-text" data-action="delete-node" ${state.project.job.status === 'running' || state.project.nodes.some((item) => item.status === 'running') ? 'disabled' : ''}>${icon('trash')}删除节点</button>` : ''}</div>`;
}

function render() {
  const project = state.project;
  if (!project) {
    $('#top-project').textContent = '项目管理';
    $('#episode-crumb').textContent = '';
    $('#workspace-status').textContent = '暂无项目';
    $('#left-project').innerHTML = '';
    $('#scene-list').innerHTML = '<div class="panel-empty"><strong>还没有项目</strong><p>新建项目，开始制作短剧。</p><button class="button primary" data-action="create">新建项目</button></div>';
    $('#run-button').disabled = true;
    $('.workspace-script').disabled = true;
    inspector.innerHTML = '<div class="panel-empty">新建项目后可在这里查看节点。</div>';
    canvas.update({ project: null });
    return;
  }
  const episode = activeEpisode();
  $('#top-project').textContent = project.title;
  $('.workspace-script').disabled = false;
  $('#episode-crumb').textContent = episode?.title ?? '';
  const planningLabel = project.nodes.find(node => planningType(node) && node.status === 'running')?.planningStage;
  $('#workspace-status').innerHTML = `<span class="job-dot ${project.job.status}"></span><span>${planningStages[planningLabel] || jobs[project.job.status] || '准备就绪'}</span>${episode?.scenes.length ? `<span class="status-count">${progressMarkup(project, episode)}</span>` : ''}`;
  $('#workspace-status').title = project.job.reason || '';
  const run = $('#run-button');
  const mode = project.job.status;
  run.disabled = false;
  run.dataset.action = mode === 'running' ? 'pause' : ['paused', 'error'].includes(mode) ? 'resume' : 'run';
  run.innerHTML = `${icon(mode === 'running' ? 'pause' : 'play')}<span>${mode === 'running' ? '暂停' : mode === 'paused' ? '继续生成' : mode === 'error' ? '重试并继续' : '一键生成'}</span>`;
  renderLeft(project, episode);
  canvas.update({ project: { ...project, viewport: viewportStore[project.id] }, episodeId: state.episodeId, selectedId: state.selected, selectedIds: state.selectedIds, mode: project.mode });
  renderInspector();
}

function renderLogs() {
  state.inspectorKey = '';
  const { logs } = state;
  inspector.innerHTML = `<div class="log-header"><div class="form-section-title">AI 调用历史</div><button class="icon-button" data-action="refresh-logs" title="刷新" aria-label="刷新调用历史">${icon('reload')}</button></div>
    ${logs.length ? `<div class="log-list">${logs.map((log) => `<button class="log-entry" data-action="log" data-id="${escape(log.id)}">
      <span><strong>${escape(log.nodeTitle || labels[log.type])}${log.planningStage ? ` · ${escape(planningStages[log.planningStage] || '')}` : ''}</strong><span>${escape(log.model)} · ${escape(new Date(log.createdAt).toLocaleTimeString('zh-CN'))}</span></span>
      <span class="log-state ${escape(log.status)}">${log.status === 'success' ? '成功' : log.status === 'pending' ? '请求中' : log.status === 'interrupted' ? '已中断' : '失败'}</span></button>`).join('')}</div>`
    : `<div class="panel-empty"><span>${icon('activity')}</span><strong>暂无 AI 调用</strong><p>${state.project.mode === 'demo' ? '在新项目运行工作流后，即可查看每次 AI 请求。示例使用本地素材。' : '运行工作流后，即可查看每次请求、结果与错误。'}</p></div>`}`;
}

async function refreshLogs() {
  const projectId = state.project.id;
  const logs = await api(projectUrl('/logs'));
  if (state.project.id !== projectId || state.panel !== 'logs') return;
  state.logs = logs;
  renderLogs();
}

function modal(title, content, wide = false) {
  dialog.classList.toggle('wide', wide);
  dialog.innerHTML = `<div class="modal-head"><h1>${escape(title)}</h1><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close')}</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
}

const closeDialog = () => { if (dialog.open) dialog.close(); };

function showCreate() {
  modal('新建短剧项目', `<form class="modal-form" data-form="create">
    <label>项目名称<input name="title" maxlength="120" placeholder="例如：雨夜信号"></label>
    <label>剧本内容<textarea name="script" placeholder="粘贴剧本，或写下故事梗概…" rows="9" maxlength="30000" required></textarea></label>
    <label class="upload-area" data-upload>${icon('upload')}<span>导入剧本 <small>TXT、Markdown、Fountain、SRT、JSON</small></span><input type="file" accept=".txt,.md,.fountain,.srt,.json" data-script-file aria-label="导入剧本文件"></label>
    <label>画面比例<select name="aspect"><option>16:9</option><option>9:16</option><option>1:1</option></select></label>
    <div class="modal-actions"><button class="button quiet" type="button" data-action="close-dialog">取消</button><button type="submit" class="button primary">进入画布${icon('arrow')}</button></div></form>`, true);
}

async function importScript(file) {
  if (!file) return;
  const form = dialog.querySelector('[data-form="create"]');
  const { title, script } = await readScriptFile(file);
  if (!dialog.open || form !== dialog.querySelector('[data-form="create"]')) return;
  form.elements.script.value = script;
  if (!form.elements.title.value) form.elements.title.value = title;
  toast('已导入剧本');
}

async function showProjects() {
  const projects = await api('/api/projects');
  modal('项目管理', `<div class="project-menu">${projects.map((project) => `<div class="project-manager-row">
    <button data-action="open-project" data-id="${escape(project.id)}" class="project-menu-row">
    <span>${icon(project.mode === 'demo' ? 'video' : 'folder')}<span>${escape(project.title)}<small>${project.mode === 'demo' ? '示例项目 · ' : ''}更新于 ${escape(new Date(project.updatedAt).toLocaleString('zh-CN'))}</small></span></span><span>${project.id === state.project?.id ? icon('check') : icon('chevron')}</span></button>
    <button class="icon-button" data-action="rename-project" data-id="${escape(project.id)}" aria-label="重命名 ${escape(project.title)}" title="重命名">${icon('edit')}</button>
    <button class="icon-button danger-text" data-action="delete-project" data-id="${escape(project.id)}" aria-label="删除 ${escape(project.title)}" title="删除项目">${icon('trash')}</button></div>`).join('') || '<p class="panel-empty">暂无项目，点击下方按钮创建。</p>'}</div>
    <div class="modal-actions"><button class="button primary" data-action="create">${icon('plus')}新建项目</button></div>`);
}

async function showProjectAction(projectId, deleting) {
  const project = await api(`/api/projects/${id(projectId)}`);
  if (deleting) {
    modal('删除项目', `<form class="modal-form" data-form="delete-project" data-id="${escape(project.id)}"><p class="modal-copy">确定删除「${escape(project.title)}」？项目、剧本、节点和调用记录将被永久移除。已导出的文件和本地媒体文件会保留。</p><div class="modal-actions"><button type="button" class="button quiet" data-action="projects">取消</button><button class="button outlined danger-text" type="submit">确认删除项目</button></div></form>`);
  } else {
    modal('重命名项目', `<form class="modal-form" data-form="rename-project" data-id="${escape(project.id)}"><label>项目名称<input name="title" value="${escape(project.title)}" maxlength="120" required></label><div class="modal-actions"><button type="button" class="button quiet" data-action="projects">取消</button><button class="button primary" type="submit">保存名称</button></div></form>`);
  }
}

function showDeleteNode() {
  void canvasAction('delete').catch((error) => toast(error.message, true));
}

function showSettings(providerId = 'agnes') {
  const channels = state.settings.providers.filter((item) => item.keyEnv || item.id === 'comfyui');
  const provider = channels.find((item) => item.id === providerId) || channels[0];
  const local = provider?.id === 'comfyui';
  const service = state.settings.comfyui || {};
  const serviceStatus = service.running ? `已运行${service.managed ? ' · 由 TaleFrame 管理' : ' · 手动启动'}${service.busy ? ' · 正在生成或排队' : ''}`
    : service.canStart ? '未运行 · 生成视频时自动启动' : '未运行 · 请先启动本地 ComfyUI';
  modal('模型设置', `<form class="modal-form" data-form="settings">
    <p class="modal-copy">文本、图片默认使用 Agnes，视频默认使用本地 MiniMax H3。可在各节点切换渠道；Grsai 作为手动选择的备用渠道。</p>
    <label>渠道<select name="providerId" data-provider-setting>${channels.map((item) => `<option value="${escape(item.id)}" ${provider?.id === item.id ? 'selected' : ''}>${escape(item.name)}${item.configured ? ' · 已配置' : ''}</option>`).join('')}</select></label>
    ${local ? `<p class="notice" data-comfy-status>${escape(service.error || serviceStatus)}</p>
    <p class="fine-print">H3 支持带声音的视频，约 480p，目标每镜 1～10 秒（最短约 4 秒，按帧数取整）；无需 API Key。模型 ID：minimax-h3-fl2va-q4。原有 Wan2.2 无声模型仍可选用：wan2.2-ti2v-5b。${service.canStart ? '生成时会自动启动，已运行时直接复用。' : '在 .env 设置 COMFYUI_HOME 为安装目录后，可由 TaleFrame 自动启动。'}</p>
    <p class="fine-print">在这里关闭由 TaleFrame 启动的 ComfyUI，可释放显存；在 TaleFrame 终端按 Ctrl+C 退出时也会一并关闭它。手动启动的 ComfyUI 请在其启动窗口按 Ctrl+C 关闭。关闭浏览器页面不会停止服务。</p>
    <div class="modal-actions"><button type="button" class="button quiet" data-action="comfy-refresh">刷新状态</button>
      <button type="button" class="button outlined" data-action="comfy-start" ${service.running || !service.canStart ? 'disabled' : ''}>启动 ComfyUI</button>
      <button type="button" class="button outlined" data-action="comfy-stop" ${!service.managed || !service.running || service.busy ? 'disabled' : ''}>关闭 ComfyUI</button>
      <button type="button" class="button quiet" data-action="close-dialog">关闭窗口</button></div>` : `
    ${provider?.endpoints ? `<label>API 站点<select name="endpoint">
      ${provider.endpoint ? '' : '<option value="">保留当前自定义地址</option>'}
      ${provider.endpoints.map(({ label, url }) => `<option value="${escape(url)}" ${url === provider.endpoint ? 'selected' : ''}>${escape(label)} · ${escape(url)}</option>`).join('')}
    </select></label>` : ''}
    <label>API Key<input type="password" name="apiKey" maxlength="4000" autocomplete="off" placeholder="${provider?.configured ? '已配置，输入新密钥可更新' : '粘贴平台签发的 API Key'}" required></label>
    <p class="fine-print">密钥保存在本机服务端。也可在 .env 中设置 ${escape(provider?.keyEnv)}。${provider?.baseEnv ? `自定义地址使用 ${escape(provider.baseEnv)}。` : ''}</p>
    <div class="modal-actions"><button type="button" class="button quiet" data-action="close-dialog">关闭</button><button class="button primary" type="submit">保存配置</button></div>`}</form>`);
}

function showAddScene() {
  if (!state.project || state.project.nodes[0].status !== 'done') return toast('请先完成剧本拆解。', true);
  modal('添加分镜', `<form class="modal-form" data-form="scene"><label>分镜名称<input name="title" required maxlength="120"></label>
    <label>画面描述<textarea name="description" rows="5" required maxlength="30000"></textarea></label>
    <label>目标时长（秒）<input name="duration" type="number" value="5" min="1" max="30" required></label>
    <div class="modal-actions"><button class="button primary">${icon('plus')}添加</button></div></form>`);
}

function showExport() {
  modal('在剪映中编辑', `<form class="modal-form" data-form="export"><p class="modal-copy">将已生成的视频按剧集、分镜顺序排入时间轴。未完成的分镜会跳过。</p>
    <label>导出范围<select name="scope"><option value="episode">当前集 · ${escape(activeEpisode()?.title)}</option><option value="series">整部剧 · 所有分镜</option></select></label>
    <div class="notice">${state.settings.draftConfigured ? '已找到剪映草稿目录。可以创建本地草稿并同时下载素材包。' : '当前可下载有序素材包。配置本机剪映草稿位置后，可直接创建时间轴。'}</div>
    <div class="modal-actions"><button class="button outlined" type="submit" value="portable">${icon('download')}素材包</button><button class="button primary" type="submit" value="native">${icon('export')}创建剪映草稿</button></div></form>`);
}

function showExportResult(result) {
  const download = /^\/exports\/[a-z0-9_-]+\.zip$/i.test(result.downloadPath ?? '') ? result.downloadPath : null;
  modal(result.draftCreated ? '剪映草稿已创建' : '分镜素材包已准备好', `<div class="modal-form"><p class="modal-copy">${result.clipCount} 个分镜${result.skippedCount ? ` · 跳过 ${result.skippedCount} 个` : ''}</p>
    ${result.draftCreated ? `<p class="fine-print">${result.opened ? '已启动剪映，在首页打开草稿。' : '在剪映首页打开新草稿。'}<br>${escape(result.path)}</p>` : ''}
    ${result.warnings?.length ? `<div class="notice">${result.warnings.map((warning) => `<div>${escape(warning)}</div>`).join('')}</div>` : ''}
    <div class="modal-actions">${result.openKey ? `<button class="button outlined" data-action="open-export" data-id="${escape(result.openKey)}">${icon('folder')}打开草稿目录</button>` : ''}
    ${download ? `<a class="button primary" href="${escape(download)}" download>${icon('download')}下载素材包</a>` : ''}</div></div>`);
}

async function showLog(logId) {
  const log = await api(projectUrl(`/logs/${id(logId)}`));
  const field = (title, value) => `<section class="trace-block"><h2>${title}</h2><pre>${escape(typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2))}</pre></section>`;
  modal('AI 调用详情', `<div class="modal-form"><p class="modal-copy">${escape(log.provider)} / ${escape(log.model)} · ${escape(log.httpStatus ?? log.status)} · ${escape(log.durationMs ?? '–')} ms</p>
    ${field('请求地址', `${log.method} ${log.url}`)}${log.requestId ? field('请求 ID', log.requestId) : ''}${log.usage ? field('用量', log.usage) : ''}
    ${log.error ? field('错误', log.error) : ''}${field('请求', log.request)}${field('响应', log.response)}</div>`, true);
}

async function saveNode(form) {
  const fields = new FormData(form);
  const data = Object.fromEntries(fields);
  if (form.querySelector('[data-asset-picker]')) data.visualAssetIds = fields.getAll('visualAssetIds');
  delete form.dataset.dirty;
  try { return await change(`/nodes/${id(form.dataset.node)}`, 'PATCH', data); }
  catch (error) { form.dataset.dirty = 'true'; throw error; }
}

async function operate(action) {
  const node = selectedNode();
  if (action === 'run' && state.project.mode === 'live' && !state.settings.providers.find((item) => item.id === state.project.nodes[0].provider)?.configured && state.project.nodes[0].status !== 'done') {
    showSettings(state.project.nodes[0].provider);
    return;
  }
  const form = inspector.querySelector('form[data-form="node"][data-dirty="true"]');
  if (form && ['retry-node', 'run-node'].includes(action)) {
    if (!form.reportValidity()) return;
    await saveNode(form);
  }
  const data = action === 'retry-node' || action === 'run-node'
    ? { action: node.status === 'done' || action === 'retry-node' ? 'retry' : 'run', nodeId: node.id, downstream: action === 'retry-node' }
    : { action };
  if (action === 'repair-planning') Object.assign(data, { action: 'repair', revisionInstructions: inspector.querySelector('[name="revisionInstructions"]')?.value || '' });
  await change('/control', 'POST', data);
  if (action === 'pause') toast('工作流已暂停，当前节点可以完成。');
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  try {
    if (action === 'create') showCreate();
    else if (action === 'projects') await showProjects();
    else if (action === 'open-project') { await openProject(button.dataset.id); closeDialog(); }
    else if (action === 'rename-project' || action === 'delete-project') await showProjectAction(button.dataset.id, action === 'delete-project');
    else if (action === 'close-dialog') closeDialog();
    else if (action === 'toggle-left' || action === 'toggle-right') document.body.classList.toggle(action.replace('toggle', 'show'));
    else if (action === 'settings') { state.settings = await api('/api/settings'); showSettings(); }
    else if (['comfy-start', 'comfy-stop', 'comfy-refresh'].includes(action)) {
      button.disabled = true;
      try {
        state.settings.comfyui = action === 'comfy-refresh' ? await api('/api/comfyui')
          : await api('/api/comfyui', 'POST', { action: action === 'comfy-start' ? 'start' : 'stop' });
        showSettings('comfyui');
        if (action !== 'comfy-refresh') toast(action === 'comfy-start' ? '本地 ComfyUI 已启动' : '本地 ComfyUI 已关闭');
      } finally { button.disabled = false; }
    }
    else if (!state.project) return;
    else if (action === 'delete-node') showDeleteNode();
    else if (action === 'copy-nodes') await canvasAction('copy');
    else if (action === 'edit-script') scriptWorkspace.open(button);
    else if (action === 'feedback-script') {
      const issues = state.project.planning?.feedback || [];
      const message = `请结合以下规划校验反馈核对原剧本。先区分有明确证据的问题与审查误判，保留原有事实、直接对白和结局，只在必要处补清动作起点、移动、人物各自知道什么及反应原因。给出最小改动的建议稿，不凭空增加情节。\n${issues.map(issue => `${planningStages[issue.stage] || issue.stage}：${issue.message}\n证据：${issue.evidence || ''}\n建议：${issue.suggestion || ''}`).join('\n')}`.slice(0, 4000);
      scriptWorkspace.open(button, { message, chatOpen: true });
    }
    else if (action === 'export') showExport();
    else if (action === 'open-export') { await api(projectUrl('/open-export'), 'POST', { key: button.dataset.id }); toast('已打开草稿目录'); }
    else if (action === 'add-scene') showAddScene();
    else if (action === 'focus-node') {
      state.selected = button.dataset.node; state.selectedIds = [state.selected]; state.panel = 'inspect'; render(); canvas.center(state.selected);
      document.body.classList.remove('show-left');
    } else if (action === 'inspect') { state.panel = 'inspect'; renderInspector(true); }
    else if (action === 'logs' || action === 'refresh-logs') { state.panel = 'logs'; renderInspector(); await refreshLogs(); }
    else if (action === 'log') await showLog(button.dataset.id);
    else if (action === 'shortcuts') showShortcuts();
    else if (['run', 'pause', 'resume', 'run-node', 'retry-node', 'repair-planning'].includes(action)) {
      button.disabled = true;
      try { await operate(action); } finally { button.disabled = false; }
    }
  } catch (error) { toast(error.message, true); }
});

document.addEventListener('change', (event) => {
  const control = event.target;
  if (control.id === 'episode-select') { state.episodeId = control.value; state.selected = 'plan'; state.selectedIds = ['plan']; render(); }
  else if (control.matches('[data-script-file]')) void importScript(control.files[0]).catch((error) => toast(error.message, true));
  else if (control.matches('[data-provider-setting]')) showSettings(control.value);
  else if (control.matches('.inspector-form select[name="provider"]')) {
    const preset = state.settings.providers.find((item) => item.id === control.value)?.defaults?.[providerType(selectedNode())];
    if (preset) control.form.elements.model.value = typeof preset === 'string' ? preset : preset.model;
    // 渠道切换同时会更新该渠道的默认模型，立即保存，避免切换节点后回填旧渠道。
    const form = control.form;
    form.dataset.dirty = 'true';
    void saveNode(form).catch((error) => toast(error.message, true));
  }
});

document.addEventListener('input', (event) => {
  const form = event.target.closest('.inspector-form');
  if (form) { form.dataset.dirty = 'true'; const save = form.querySelector('.save-node'); if (save) save.hidden = false; }
});

dialog.addEventListener('dragover', (event) => {
  if (event.target.closest('[data-upload]')) { event.preventDefault(); event.target.closest('[data-upload]').classList.add('dragging'); }
});
dialog.addEventListener('dragleave', (event) => event.target.closest('[data-upload]')?.classList.remove('dragging'));
dialog.addEventListener('drop', (event) => {
  const zone = event.target.closest('[data-upload]');
  if (zone) { event.preventDefault(); zone.classList.remove('dragging'); void importScript(event.dataTransfer.files[0]).catch((error) => toast(error.message, true)); }
});

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    if (form.dataset.form === 'create') {
      const project = await api('/api/projects', 'POST', data);
      ++state.sequence;
      accept(project, { initial: true }); closeDialog(); toast('画布已就绪。点击一键生成开始拆解。');
    } else if (form.dataset.form === 'rename-project') {
      const project = await api(`/api/projects/${id(form.dataset.id)}`, 'PATCH', data);
      if (state.project?.id === project.id) { ++state.sequence; accept(project); }
      await showProjects(); toast('项目名称已更新');
    } else if (form.dataset.form === 'delete-project') {
      button.disabled = true;
      const projectId = form.dataset.id;
      await api(`/api/projects/${id(projectId)}`, 'DELETE');
      delete viewportStore[projectId];
      try { localStorage.setItem('taleframe.viewport', JSON.stringify(viewportStore)); } catch { /* storage is optional */ }
      if (state.project?.id === projectId) {
        ++state.sequence;
        state.project = null; state.selected = null; state.selectedIds = []; state.episodeId = null; state.logs = []; state.inspectorKey = '';
        try { localStorage.removeItem('taleframe.project'); } catch { /* storage is optional */ }
        render();
        const projects = await api('/api/projects');
        if (projects.length) await openProject(projects[0].id);
      }
      await showProjects(); toast('项目已删除');
    } else if (form.dataset.form === 'delete-node') {
      if (state.project?.id !== form.dataset.project) throw new Error('当前项目已切换，请重新选择节点。');
      await change(`/nodes/${id(form.dataset.id)}`, 'DELETE');
      closeDialog(); renderInspector(true); toast('节点已删除');
    } else if (form.dataset.form === 'settings') {
      state.settings = await api('/api/settings', 'POST', data); closeDialog(); renderInspector(true); scriptWorkspace.update(); toast('模型配置已保存');
    } else if (form.dataset.form === 'visual-asset') {
      const referenceFile = data.referenceImage;
      const removeReference = data.removeReferenceImage;
      delete data.removeReferenceImage;
      if ((data.image?.size || 0) + (referenceFile?.size || 0) > 10 * 1024 * 1024) throw new Error('上传图片合计不能超过 10 MB。');
      for (const key of ['image', 'referenceImage']) {
      const file = data[key];
      delete data[key];
      if (file?.size) {
        if (file.size > 10 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择不超过 10 MB 的 PNG、JPEG 或 WebP 图片。');
        data[key] = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('读取图片失败。'));
          reader.readAsDataURL(file);
        });
      }
      }
      if (removeReference && !referenceFile?.size) data.referenceImage = null;
      await change('/visual-assets/' + id(form.dataset.asset), 'PATCH', data);
      renderInspector(true); toast('素材已保存并同步引用，已有图片和视频保持原样');
    } else if (form.dataset.form === 'node') {
      await saveNode(form); renderInspector(true); toast('节点配置已保存');
    } else if (form.dataset.form === 'scene') {
      await change(`/scenes/${id(state.episodeId)}`, 'POST', data); closeDialog(); canvas.fit(); toast('分镜已添加');
    } else if (form.dataset.form === 'export') {
      const result = await api(projectUrl('/export'), 'POST', { episodeId: data.scope === 'episode' ? state.episodeId : undefined, native: button.value === 'native' });
      showExportResult(result);
    }
  } catch (error) { toast(error.message, true); }
  finally { if (button) button.disabled = false; }
});

let checking = false;
setInterval(async () => {
  if (!state.project || checking) return;
  if (!['running', 'paused'].includes(state.project.job.status) && !state.project.nodes.some((node) => node.status === 'running')) return;
  checking = true;
  const version = state.sequence;
  try {
    const project = await api(projectUrl());
    if (version !== state.sequence) return;
    if (project.updatedAt !== state.project.updatedAt) accept(project);
    if (state.panel === 'logs') await refreshLogs();
  } catch { /* the next poll retries a transient failure */ }
  finally { checking = false; }
}, 3 * 60_000);

try {
  const [settings, projects] = await Promise.all([api('/api/settings'), api('/api/projects')]);
  state.settings = settings;
  let previous;
  try { previous = localStorage.getItem('taleframe.project'); } catch { /* storage is optional */ }
  if (projects.length) await openProject(projects.find((project) => project.id === previous)?.id || projects[0].id);
  else { render(); await showProjects(); }
} catch (error) {
  $('#inspector').innerHTML = '<div class="panel-empty">本地工作台加载失败，请刷新页面。</div>';
  toast(error.message, true);
}
