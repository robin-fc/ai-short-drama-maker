import { mountCanvas } from './canvas.mjs';
import { icon } from './icons.mjs';

const $ = (selector) => document.querySelector(selector);
const escape = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const localAsset = (value) => /^\/(?:media|assets)\/[a-z0-9.-]+$/i.test(value ?? '') ? escape(value) : '';
const id = (value) => encodeURIComponent(value);
const labels = { plan: '剧本拆解', image: '分镜图', video: '视频生成' };
const typeIcons = { plan: 'text', image: 'image', video: 'video' };
const statuses = { idle: '待生成', done: '已完成', running: '生成中', error: '失败', stale: '待更新' };
const jobs = { idle: '准备就绪', done: '生成完成', running: '工作流运行中', error: '生成中断', paused: '已暂停' };
const state = { project: null, episodeId: null, selected: null, settings: { providers: [] }, panel: 'inspect', sequence: 0, inspectorKey: '', logs: [] };
const dialog = $('#dialog');
const inspector = $('#inspector');
const viewportStore = (() => { try { return JSON.parse(localStorage.getItem('taleframe.viewport')) || {}; } catch { return {}; } })();

document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = icon(element.dataset.icon); });

async function api(url, method = 'GET', data) {
  const response = await fetch(url, { method, headers: data ? { 'content-type': 'application/json' } : undefined, body: data ? JSON.stringify(data) : undefined });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '操作失败，请重试。');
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

function accept(project, { initial = false } = {}) {
  const currentId = state.project?.id;
  if (initial || currentId !== project.id) {
    state.episodeId = project.episodes[0]?.id;
    state.selected = project.mode === 'demo' ? project.nodes.find((node) => node.type === 'image')?.id ?? 'plan' : 'plan';
    state.panel = 'inspect';
    state.inspectorKey = '';
    try { localStorage.setItem('taleframe.project', project.id); } catch { /* storage is optional */ }
  }
  state.project = project;
  if (!activeEpisode()) state.episodeId = project.episodes[0]?.id;
  if (state.selected && !selectedNode()) state.selected = 'plan';
  render();
}

async function openProject(projectId) {
  const version = ++state.sequence;
  const project = await api(`/api/projects/${id(projectId)}`);
  if (version === state.sequence) accept(project, { initial: true });
}

async function change(tail, method, data) {
  const url = projectUrl(tail);
  const version = ++state.sequence;
  const result = await api(url, method, data);
  if (version === state.sequence) accept(result);
  return result;
}

const canvas = mountCanvas($('#canvas'), {
  onSelect(nodeId) {
    state.selected = nodeId;
    state.panel = 'inspect';
    if (nodeId && matchMedia('(max-width: 900px)').matches) document.body.classList.add('show-right');
    render();
  },
  onMove(nodeId, point) {
    void change(`/nodes/${id(nodeId)}`, 'PATCH', point).catch((error) => toast(error.message, true));
  },
  onAdd: () => showAddScene(),
  onViewChange(view) {
    if (!state.project || !state.episodeId) return;
    viewportStore[state.project.id] ??= {};
    viewportStore[state.project.id][state.episodeId] = view;
    try { localStorage.setItem('taleframe.viewport', JSON.stringify(viewportStore)); } catch { /* storage is optional */ }
  },
});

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
  const providers = state.settings.providers.filter((provider) => provider.types.includes(node.type));
  return providers.map((provider) => `<option value="${escape(provider.id)}" ${provider.id === node.provider ? 'selected' : ''}>${escape(provider.name)}</option>`).join('');
}

function renderInspector(force = false) {
  document.querySelector('[data-action="inspect"]').setAttribute('aria-selected', String(state.panel === 'inspect'));
  document.querySelector('[data-action="logs"]').setAttribute('aria-selected', String(state.panel === 'logs'));
  if (state.panel === 'logs') return renderLogs();
  const node = selectedNode();
  const key = JSON.stringify([node?.id, node?.status, node?.error, node?.prompt, node?.inputText, node?.provider, node?.model, node?.asset, state.settings.providers.length]);
  if (!force && key === state.inspectorKey) return;
  if (!force && inspector.querySelector('form[data-dirty="true"]')?.dataset.node === node?.id) return;
  state.inspectorKey = key;
  if (!node) {
    inspector.innerHTML = `<div class="panel-empty"><span>${icon('tune')}</span><strong>选择一个节点</strong><p>在画布中选择节点，查看素材并调整生成设置。</p></div>`;
    return;
  }
  const scene = activeEpisode()?.scenes.find((item) => item.id === node.sceneId);
  const preview = localAsset(node.asset?.url);
  const poster = localAsset(node.asset?.poster);
  const disabled = node.status === 'running' ? 'disabled' : '';
  inspector.innerHTML = `<div class="node-head"><span class="node-kind ${node.type}">${icon(typeIcons[node.type])}</span><div><strong>${escape(node.title)}</strong><span>${labels[node.type]}</span></div>
    <span class="node-status ${node.status}"><i></i>${statuses[node.status]}</span></div>
    ${preview && node.type === 'image' ? `<img class="inspector-media" src="${preview}" alt="${escape(node.title)}">` : ''}
    ${preview && node.type === 'video' ? `<video class="inspector-media" src="${preview}" poster="${poster}" controls playsinline preload="metadata"></video>` : ''}
    ${scene ? '' : `<button class="button quiet script-link" data-action="edit-script">${icon('text')}查看和编辑剧本${icon('arrow')}</button>`}
    ${node.error ? `<div class="notice danger">${escape(node.error)}</div>` : ''}
    <form class="inspector-form" data-form="node" data-node="${escape(node.id)}">
      <div class="form-section-title">生成配置</div>
      <label>模型渠道<select name="provider" ${disabled}>${providerChoices(node)}</select></label>
      <label>模型<input name="model" value="${escape(node.model)}" maxlength="200" required ${disabled}></label>
      ${scene ? `<label>分镜文本<textarea class="shot-text" name="inputText" maxlength="8000" rows="2" ${disabled}>${escape(node.inputText ?? scene.description)}</textarea></label>` : ''}
      <label>提示词<textarea name="prompt" required maxlength="30000" rows="5" ${disabled}>${escape(node.prompt)}</textarea></label>
      <button class="button outlined save-node" hidden type="submit">保存配置</button>
    </form>
    <div class="inspector-actions"><button class="button outlined" data-action="run-node" ${disabled}>${icon('play')}运行此节点</button>
      <button class="button quiet" data-action="retry-node" ${disabled}>${icon('reload')}从此处重试</button></div>`;
}

function render() {
  const project = state.project;
  if (!project) return;
  const episode = activeEpisode();
  $('#top-project').textContent = project.title;
  $('#episode-crumb').textContent = episode?.title ?? '';
  $('#workspace-status').innerHTML = `<span class="job-dot ${project.job.status}"></span><span>${jobs[project.job.status] || '准备就绪'}</span>${episode?.scenes.length ? `<span class="status-count">${progressMarkup(project, episode)}</span>` : ''}`;
  const run = $('#run-button');
  const mode = project.job.status;
  run.disabled = false;
  run.dataset.action = mode === 'running' ? 'pause' : ['paused', 'error'].includes(mode) ? 'resume' : 'run';
  run.innerHTML = `${icon(mode === 'running' ? 'pause' : 'play')}<span>${mode === 'running' ? '暂停' : mode === 'paused' ? '继续生成' : mode === 'error' ? '重试并继续' : '一键生成'}</span>`;
  renderLeft(project, episode);
  canvas.update({ project: { ...project, viewport: viewportStore[project.id] }, episodeId: state.episodeId, selectedId: state.selected, mode: project.mode });
  renderInspector();
}

function renderLogs() {
  state.inspectorKey = '';
  const { logs } = state;
  inspector.innerHTML = `<div class="log-header"><div class="form-section-title">AI 调用历史</div><button class="icon-button" data-action="refresh-logs" title="刷新" aria-label="刷新调用历史">${icon('reload')}</button></div>
    ${logs.length ? `<div class="log-list">${logs.map((log) => `<button class="log-entry" data-action="log" data-id="${escape(log.id)}">
      <span><strong>${escape(log.nodeTitle || labels[log.type])}</strong><span>${escape(log.model)} · ${escape(new Date(log.createdAt).toLocaleTimeString('zh-CN'))}</span></span>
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

function showCreate(editing = false) {
  const project = editing ? state.project : null;
  modal(editing ? '项目剧本' : '新建短剧项目', `<form class="modal-form" data-form="${editing ? 'script' : 'create'}">
    <label>项目名称<input name="title" maxlength="120" placeholder="例如：雨夜信号" value="${escape(project?.title)}"></label>
    <label>剧本内容<textarea name="script" placeholder="粘贴剧本，或写下故事梗概…" rows="9" maxlength="30000" required>${escape(project?.script)}</textarea></label>
    <label class="upload-area" data-upload>${icon('upload')}<span>导入剧本 <small>TXT、Markdown、Fountain、SRT、JSON</small></span><input type="file" accept=".txt,.md,.fountain,.srt,.json" data-script-file aria-label="导入剧本文件"></label>
    ${editing ? '' : '<label>画面比例<select name="aspect"><option>16:9</option><option>9:16</option><option>1:1</option></select></label>'}
    <div class="modal-actions"><button class="button quiet" type="button" data-action="close-dialog">取消</button><button type="submit" class="button primary">${editing ? '保存剧本' : '进入画布'}${icon('arrow')}</button></div></form>`, true);
}

async function importScript(file) {
  if (!file) return;
  if (!/\.(txt|md|fountain|srt|json)$/i.test(file.name) || file.size > 1_000_000) throw new Error('请选择 1 MB 以内的受支持文件。');
  let content = (await file.text()).replace(/^\uFEFF/, '');
  if (/\.json$/i.test(file.name)) {
    const parsed = JSON.parse(content);
    content = typeof parsed === 'string' ? parsed : typeof parsed?.script === 'string' ? parsed.script : JSON.stringify(parsed, null, 2);
  }
  if (!content.trim() || content.length > 30000) throw new Error('剧本需包含 1 到 30,000 个字符。');
  dialog.querySelector('[name="script"]').value = content;
  const name = dialog.querySelector('[name="title"]');
  if (!name.value) name.value = file.name.replace(/\.[^.]+$/, '').slice(0, 120);
  toast('已导入剧本');
}

async function showProjects() {
  const projects = await api('/api/projects');
  modal('项目', `<div class="project-menu">${projects.map((project) => `<button data-action="open-project" data-id="${escape(project.id)}" class="project-menu-row">
    <span>${icon(project.mode === 'demo' ? 'video' : 'folder')}${escape(project.title)}</span><span>${project.mode === 'demo' ? '示例' : ''}${project.id === state.project?.id ? icon('check') : icon('chevron')}</span></button>`).join('')}</div>
    <div class="modal-actions"><button class="button primary" data-action="create">${icon('plus')}新建项目</button></div>`);
}

function showSettings(providerId = 'agnes') {
  const channels = state.settings.providers.filter((item) => item.keyEnv);
  const provider = channels.find((item) => item.id === providerId) || channels[0];
  modal('模型设置', `<form class="modal-form" data-form="settings">
    <p class="modal-copy">新节点默认使用 Agnes。连接渠道后，可在各节点中单独选择模型。</p>
    <label>渠道<select name="providerId" data-provider-setting>${channels.map((item) => `<option value="${escape(item.id)}" ${provider?.id === item.id ? 'selected' : ''}>${escape(item.name)}${item.configured ? ' · 已配置' : ''}</option>`).join('')}</select></label>
    <label>API Key<input type="password" name="apiKey" maxlength="4000" autocomplete="off" placeholder="${provider?.configured ? '已配置，输入新密钥可更新' : '粘贴平台签发的 API Key'}" required></label>
    <p class="fine-print">密钥保存在本机服务端。也可在 .env 中设置 ${escape(provider?.keyEnv)}。${provider?.baseEnv ? `自定义地址使用 ${escape(provider.baseEnv)}。` : ''}</p>
    <div class="modal-actions"><button type="button" class="button quiet" data-action="close-dialog">关闭</button><button class="button primary" type="submit">保存密钥</button></div></form>`);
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
  const data = Object.fromEntries(new FormData(form));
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
  const form = inspector.querySelector('form[data-dirty="true"]');
  if (form && ['retry-node', 'run-node'].includes(action)) {
    if (!form.reportValidity()) return;
    await saveNode(form);
  }
  if (action === 'run' && state.project.nodes.every((item) => item.status === 'done')) {
    toast('所有分镜已完成。可从任意节点重试。');
    return;
  }
  const data = action === 'retry-node' || action === 'run-node'
    ? { action: node.status === 'done' || action === 'retry-node' ? 'retry' : 'run', nodeId: node.id, downstream: action === 'retry-node' }
    : { action };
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
    else if (action === 'close-dialog') closeDialog();
    else if (action === 'toggle-left' || action === 'toggle-right') document.body.classList.toggle(action.replace('toggle', 'show'));
    else if (!state.project) return;
    else if (action === 'edit-script') showCreate(true);
    else if (action === 'settings') showSettings();
    else if (action === 'export') showExport();
    else if (action === 'open-export') { await api(projectUrl('/open-export'), 'POST', { key: button.dataset.id }); toast('已打开草稿目录'); }
    else if (action === 'add-scene') showAddScene();
    else if (action === 'focus-node') {
      state.selected = button.dataset.node; state.panel = 'inspect'; render(); canvas.center(state.selected);
      document.body.classList.remove('show-left');
    } else if (action === 'inspect') { state.panel = 'inspect'; renderInspector(true); }
    else if (action === 'logs' || action === 'refresh-logs') { state.panel = 'logs'; renderInspector(); await refreshLogs(); }
    else if (action === 'log') await showLog(button.dataset.id);
    else if (action === 'shortcuts') modal('画布快捷键', '<div class="modal-form shortcut-list"><div><kbd>空格 + 拖动</kbd>平移画布</div><div><kbd>滚轮</kbd>缩放画布</div><div><kbd>V</kbd>选择工具</div><div><kbd>H</kbd>平移工具</div><div><kbd>0</kbd>适配视图</div><div><kbd>Esc</kbd>取消选择</div></div>');
    else if (['run', 'pause', 'resume', 'run-node', 'retry-node'].includes(action)) {
      button.disabled = true;
      try { await operate(action); } finally { button.disabled = false; }
    }
  } catch (error) { toast(error.message, true); }
});

document.addEventListener('change', (event) => {
  const control = event.target;
  if (control.id === 'episode-select') { state.episodeId = control.value; state.selected = 'plan'; render(); }
  else if (control.matches('[data-script-file]')) void importScript(control.files[0]).catch((error) => toast(error.message, true));
  else if (control.matches('[data-provider-setting]')) showSettings(control.value);
  else if (control.matches('.inspector-form select[name="provider"]')) {
    const preset = state.settings.providers.find((item) => item.id === control.value)?.defaults?.[selectedNode().type];
    if (preset) control.form.elements.model.value = typeof preset === 'string' ? preset : preset.model;
  }
});

document.addEventListener('input', (event) => {
  const form = event.target.closest('.inspector-form');
  if (form) { form.dataset.dirty = 'true'; form.querySelector('.save-node').hidden = false; }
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
    } else if (form.dataset.form === 'script') {
      if (!data.title.trim()) delete data.title;
      await change('', 'PATCH', data); closeDialog(); toast('剧本已保存');
    } else if (form.dataset.form === 'settings') {
      state.settings = await api('/api/settings', 'POST', data); closeDialog(); renderInspector(true); toast('模型密钥已保存');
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
}, 950);

try {
  const [settings, projects] = await Promise.all([api('/api/settings'), api('/api/projects')]);
  state.settings = settings;
  let previous;
  try { previous = localStorage.getItem('taleframe.project'); } catch { /* storage is optional */ }
  await openProject(projects.find((project) => project.id === previous)?.id || projects[0].id);
} catch (error) {
  $('#inspector').innerHTML = '<div class="panel-empty">本地工作台加载失败，请刷新页面。</div>';
  toast(error.message, true);
}
