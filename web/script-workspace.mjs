import { icon } from './icons.mjs';

const scriptLimit = 30000;
const messageLimit = 4000;
const suggestions = [
  '压缩重复台词，让人物说话更自然。',
  '加强开场冲突，保留现有的人物关系和结局。',
  '看看哪些场景节奏偏慢，先给我修改建议。',
];
const normalizedScript = (script) => script.replace(/\r\n?/g, '\n').trim();
const hasChanges = (draft) => draft && (draft.title.trim() !== draft.originalTitle || normalizedScript(draft.script) !== draft.originalScript);

export async function readScriptFile(file) {
  if (!/\.(txt|md|fountain|srt|json)$/i.test(file.name) || file.size > 1_000_000) throw new Error('请选择 1 MB 以内的受支持文件。');
  let script = (await file.text()).replace(/^\uFEFF/, '');
  if (/\.json$/i.test(file.name)) {
    const parsed = JSON.parse(script);
    script = typeof parsed === 'string' ? parsed : typeof parsed?.script === 'string' ? parsed.script : JSON.stringify(parsed, null, 2);
  }
  if (!script.trim() || script.length > scriptLimit) throw new Error('剧本需包含 1 到 30,000 个字符。');
  return { script, title: file.name.replace(/\.[^.]+$/, '').slice(0, 120) };
}

export function mountScriptWorkspace(dialog, { escape, getProject, getProviders, change, showSettings }) {
  dialog.setAttribute('aria-labelledby', 'script-workspace-title');
  dialog.innerHTML = `<div class="script-shell">
    <header class="script-bar">
      <button type="button" class="button quiet script-back" data-script-action="close" autofocus>${icon('arrow')}返回画布</button>
      <span id="script-workspace-title" class="script-bar-label">剧本工作区</span>
      <div class="script-actions">
        <div class="script-modes" aria-label="剧本视图">
          <button type="button" class="button quiet" data-script-action="read" aria-pressed="true">${icon('book')}阅读</button>
          <button type="button" class="button quiet" data-script-action="edit" aria-pressed="false">${icon('edit')}编辑</button>
        </div>
        <button type="button" class="button outlined script-chat-toggle" data-script-action="chat" aria-controls="script-chat" aria-expanded="false">${icon('chat')}<span>优化对话</span></button>
      </div>
    </header>
    <div class="script-layout">
      <main class="script-reader" aria-label="剧本正文" tabindex="0"></main>
      <aside class="script-chat" id="script-chat" aria-labelledby="script-chat-title" hidden>
        <header class="script-chat-head">
          <span class="script-chat-mark">${icon('spark')}</span>
          <div><h2 id="script-chat-title">剧本优化</h2><p>讨论修改方向，生成建议稿</p></div>
          <button type="button" class="icon-button" data-script-action="hide-chat" aria-label="收起优化对话">${icon('close')}</button>
        </header>
        <div class="script-conversation" role="log" aria-label="剧本优化对话" tabindex="0"></div>
        <form class="script-compose">
          <div class="script-chat-error notice danger" role="alert" hidden></div>
          <div class="script-compose-field">
            <textarea name="message" aria-label="优化要求" placeholder="你想怎么调整这部剧？" rows="2" maxlength="${messageLimit}" required></textarea>
            <button type="submit" class="button primary" aria-label="发送优化要求" title="发送优化要求">${icon('send')}</button>
          </div>
          <p class="script-compose-note">对话参考已保存的剧本和最近的建议稿。<button type="button" class="script-model-link" data-script-action="settings" hidden>配置文本模型</button></p>
        </form>
      </aside>
    </div>
  </div>`;

  const find = (selector) => dialog.querySelector(selector);
  const reader = find('.script-reader');
  const chat = find('.script-chat');
  const conversation = find('.script-conversation');
  const composer = find('.script-compose');
  const messageField = composer.elements.message;
  const chatButton = find('[data-script-action="chat"]');
  const compact = matchMedia('(max-width: 760px)');
  const sessions = new Map();
  let view;
  let documentKey;
  let chatKey;
  let opener;

  const turns = () => getProject().scriptOptimization?.turns ?? [];
  const canApply = (turn) => !turn.appliedAt && turn.baseRevision === (getProject().scriptRevision ?? 0);
  const chatVisible = () => view.chatOpen && (!compact.matches || view.showChat);
  const proposalStatus = (turn) => turn.appliedAt ? '已采用' : canApply(turn) ? '可预览和采用' : '正文已更新';

  function renderLayout() {
    find('.script-layout').classList.toggle('has-chat', view.chatOpen);
    find('.script-layout').classList.toggle('show-chat', view.showChat);
    chat.hidden = !view.chatOpen;
    chatButton.setAttribute('aria-expanded', String(chatVisible()));
    find('[data-script-action="read"]').setAttribute('aria-pressed', String(view.mode !== 'edit'));
    find('[data-script-action="edit"]').setAttribute('aria-pressed', String(view.mode === 'edit'));
  }

  function renderDocument() {
    const project = getProject();
    const preview = turns().find((turn) => turn.id === view.preview);
    const editing = view.mode === 'edit';
    const script = preview?.script ?? project.script;
    const key = JSON.stringify([project.id, project.title, project.script, project.scriptRevision, view.mode, preview?.id, preview?.appliedAt, view.busy, view.documentError]);
    if (key === documentKey) return;
    if (editing && reader.querySelector('.script-editor')) {
      const error = reader.querySelector('.script-document-error');
      error.textContent = view.documentError;
      error.hidden = !view.documentError;
      for (const control of reader.querySelector('.script-editor').elements) control.disabled = Boolean(view.busy);
      documentKey = key;
      return;
    }
    documentKey = key;
    const label = `<span class="script-document-label">${icon('book')}项目剧本</span>`;
    if (editing) {
      const draft = view.draft ??= {
        title: project.title, script: project.script, originalTitle: project.title,
        originalScript: normalizedScript(project.script), baseRevision: project.scriptRevision ?? 0,
      };
      reader.innerHTML = `<div class="script-page"><form class="script-editor">
        <header class="script-document-head">${label}<h1>编辑剧本</h1></header>
        <label>项目名称<input name="title" maxlength="120" value="${escape(draft.title)}"></label>
        <label class="script-edit-body">剧本内容<textarea name="script" rows="12" maxlength="${scriptLimit}" required></textarea></label>
        <div class="script-document-error notice danger" role="alert" ${view.documentError ? '' : 'hidden'}>${escape(view.documentError)}</div>
        <div class="script-edit-actions">
          <label class="upload-area" data-script-upload>${icon('upload')}<span>导入剧本 <small>TXT、Markdown、Fountain、SRT、JSON</small></span><input type="file" accept=".txt,.md,.fountain,.srt,.json" aria-label="导入剧本文件"></label>
          <button type="button" class="button quiet" data-script-action="discard" ${view.busy ? 'disabled' : ''}>取消编辑</button>
          <button type="submit" class="button primary" ${view.busy ? 'disabled' : ''}>保存剧本</button>
        </div>
      </form></div>`;
      const form = reader.querySelector('.script-editor');
      form.elements.script.value = draft.script;
      for (const control of form.elements) control.disabled = Boolean(view.busy);
      return;
    }
    reader.innerHTML = `<article class="script-page">
      <header class="script-document-head">${label}<h1>${escape(project.title)}</h1>
        <p class="script-document-meta">${new Intl.NumberFormat('zh-CN').format(script.length)} 字符</p>
      </header>
      ${preview ? `<div class="script-preview"><div><strong class="script-preview-tag">优化建议稿</strong><p>${canApply(preview) ? '采用后将替换当前剧本。' : proposalStatus(preview)}</p></div>
        <div class="script-preview-actions"><button type="button" class="button quiet" data-script-action="read">返回正文</button>
        ${canApply(preview) ? `<button type="button" class="button primary" data-script-action="apply" ${view.busy ? 'disabled' : ''}>采用到剧本</button>` : ''}</div>
      </div>` : ''}
      <div class="script-document-error notice danger" role="alert" ${view.documentError ? '' : 'hidden'}>${escape(view.documentError)}</div>
      <div class="script-text">${script.split(/\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*/).map((block) => `<p>${escape(block)}</p>`).join('')}</div>
    </article>`;
  }

  const userMessage = (message) => `<div class="script-message user"><span class="script-message-label">你</span><p>${escape(message)}</p></div>`;

  function renderChat(scrollToLatest = false) {
    const current = turns();
    const latest = current.at(-1);
    const received = latest?.id !== view.lastTurnId && latest?.message === view.pending;
    const pending = received ? '' : view.pending;
    const key = JSON.stringify([getProject().id, getProject().scriptRevision, current.map(({ id, appliedAt }) => [id, appliedAt]), pending]);
    if (key !== chatKey) {
      chatKey = key;
      const nearBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 60;
      conversation.innerHTML = current.length || pending ? current.map((turn) => `<div class="script-turn">
        ${userMessage(turn.message)}
        <div class="script-message assistant"><span class="script-message-label">优化助手</span><p>${escape(turn.reply)}</p>
          ${turn.script ? `<div class="script-proposal"><div><strong>优化建议稿</strong><small>${proposalStatus(turn)}</small></div>
          <button type="button" class="button outlined" data-script-action="preview" data-turn="${escape(turn.id)}">预览</button></div>` : ''}
        </div>
      </div>`).join('') + (pending ? `<div class="script-turn">${userMessage(pending)}<p class="script-pending">优化助手正在处理…</p></div>` : '') :
        `<div class="script-chat-empty"><span class="script-chat-mark">${icon('chat')}</span>
          <strong>你想改哪里？</strong><p>可以指定一场戏、一段台词，或讨论整部剧的节奏。</p>
          <div class="script-suggestions">${suggestions.map((suggestion, index) => `<button type="button" class="button quiet" data-script-action="suggest" data-suggestion="${index}">${escape(suggestion)}${icon('arrow')}</button>`).join('')}</div>
        </div>`;
      scrollToLatest ||= nearBottom;
    }
    if (scrollToLatest) conversation.scrollTop = conversation.scrollHeight;
    const error = find('.script-chat-error');
    error.textContent = view.chatError;
    error.hidden = !view.chatError;
    messageField.readOnly = Boolean(view.pending);
    composer.querySelector('[type="submit"]').disabled = Boolean(view.pending);
    find('.script-model-link').hidden = getProviders().some((provider) => provider.configured && provider.types.includes('plan'));
  }

  function update() {
    if (!dialog.open || view?.projectId !== getProject()?.id) return;
    renderLayout();
    renderDocument();
    renderChat();
  }

  function showReader(mode, preview = null) {
    if (mode === 'edit' && view.mode !== 'edit' && !hasChanges(view.draft)) view.draft = null;
    view.showChat = false;
    view.mode = mode;
    view.preview = preview;
    view.documentError = '';
    update();
    reader.scrollTop = 0;
    if (mode === 'edit') reader.querySelector('[name="script"]').focus();
    else reader.focus();
  }

  async function updateScript(tail, method, data) {
    if (view.busy) return;
    const active = view;
    active.busy = true;
    active.documentError = '';
    update();
    try {
      await change(tail, method, data);
      active.draft = null;
      if (view === active) {
        active.mode = 'read';
        active.preview = null;
        active.showChat = false;
      }
    } catch (error) {
      active.documentError = error.message;
    } finally {
      active.busy = false;
      if (view === active) update();
    }
    if (dialog.open && view === active && !active.documentError) {
      reader.scrollTop = 0;
      reader.focus();
    }
  }

  async function sendMessage() {
    const active = view;
    const message = messageField.value.trim();
    if (!message || active.pending) return;
    active.pending = message;
    active.lastTurnId = turns().at(-1)?.id;
    active.chatError = '';
    messageField.value = '';
    active.message = '';
    renderChat(true);
    try {
      await change('/script-optimization', 'POST', { message });
    } catch (error) {
      active.chatError = error.message;
      active.message = message;
      if (view === active) messageField.value = message;
    } finally {
      active.pending = '';
      if (dialog.open && view === active) renderChat(true);
    }
  }

  async function importFile(form, file) {
    if (!file || view.busy) return;
    const active = view;
    try {
      const { title, script } = await readScriptFile(file);
      if (view !== active || active.busy || form !== reader.querySelector('.script-editor')) return;
      form.elements.script.value = script;
      if (!form.elements.title.value) form.elements.title.value = title;
      Object.assign(active.draft, { title: form.elements.title.value, script });
      active.documentError = '';
    } catch (error) {
      if (view !== active || form !== reader.querySelector('.script-editor')) return;
      active.documentError = error.message;
    }
    if (view === active) update();
  }

  dialog.addEventListener('click', (event) => {
    const button = event.target.closest('[data-script-action]');
    if (!button) return;
    const action = button.dataset.scriptAction;
    if (action === 'close') dialog.close();
    else if (action === 'read' || action === 'edit') showReader(action);
    else if (action === 'discard' && !view.busy) { view.draft = null; showReader('read'); }
    else if (action === 'chat' || action === 'hide-chat') {
      view.chatOpen = action === 'chat' && !chatVisible();
      view.showChat = view.chatOpen;
      update();
      if (view.chatOpen) { renderChat(true); (compact.matches ? conversation : messageField).focus(); }
      else chatButton.focus();
    } else if (action === 'settings') showSettings();
    else if (action === 'suggest') {
      messageField.value = suggestions[Number(button.dataset.suggestion)];
      view.message = messageField.value;
      messageField.focus();
    } else if (action === 'preview') showReader('preview', button.dataset.turn);
    else if (action === 'apply') {
      if (hasChanges(view.draft)) {
        view.documentError = '请先保存或取消手工编辑，再采用建议稿。';
        update();
        return;
      }
      void updateScript('/script-optimization/apply', 'POST', { turnId: view.preview });
    }
  });

  dialog.addEventListener('input', (event) => {
    const form = event.target.form;
    if (form === composer) view.message = messageField.value;
    else if (form?.matches('.script-editor')) Object.assign(view.draft, { title: form.elements.title.value, script: form.elements.script.value });
  });
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target;
    if (form === composer) void sendMessage();
    else if (form.matches('.script-editor')) {
      const data = {};
      const draft = view.draft;
      const title = form.elements.title.value.trim();
      const script = normalizedScript(form.elements.script.value);
      if (!script) { view.documentError = '剧本不能为空。'; update(); return; }
      if (title && title !== draft.originalTitle) data.title = title;
      if (script !== draft.originalScript) Object.assign(data, { script, baseRevision: draft.baseRevision });
      if (Object.keys(data).length) void updateScript('', 'PATCH', data);
      else { view.draft = null; showReader('read'); }
    }
  });
  messageField.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (messageField.value.trim() && !view.pending) composer.requestSubmit();
  });
  dialog.addEventListener('change', (event) => {
    if (event.target.matches('[data-script-upload] input')) {
      void importFile(event.target.form, event.target.files[0]);
      event.target.value = '';
    }
  });
  dialog.addEventListener('dragover', (event) => {
    const upload = event.target.closest('[data-script-upload]');
    if (upload) { event.preventDefault(); upload.classList.add('dragging'); }
  });
  dialog.addEventListener('dragleave', (event) => event.target.closest('[data-script-upload]')?.classList.remove('dragging'));
  dialog.addEventListener('drop', (event) => {
    const upload = event.target.closest('[data-script-upload]');
    if (upload) {
      event.preventDefault();
      upload.classList.remove('dragging');
      void importFile(upload.querySelector('input').form, event.dataTransfer.files[0]);
    }
  });
  compact.addEventListener('change', () => { if (dialog.open) renderLayout(); });
  dialog.addEventListener('close', () => {
    if (!opener?.isConnected) document.querySelector('.workspace-script')?.focus();
  });

  return {
    open(button, { message, chatOpen = false } = {}) {
      const projectId = getProject().id;
      if (!sessions.has(projectId)) sessions.set(projectId, { projectId, mode: 'read', chatOpen: false, showChat: false, message: '', chatError: '', documentError: '' });
      view = sessions.get(projectId);
      if (message !== undefined) view.message = message;
      if (chatOpen) { view.chatOpen = true; view.showChat = true; }
      opener = button;
      documentKey = chatKey = null;
      reader.replaceChildren();
      messageField.value = view.message;
      dialog.showModal();
      update();
      if (chatVisible()) renderChat(true);
    },
    update,
  };
}
