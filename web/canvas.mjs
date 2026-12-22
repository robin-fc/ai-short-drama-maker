const SVG_NS = 'http://www.w3.org/2000/svg';
const CARD_WIDTH = 222;
const COLUMN_GAP = 56;
const ROW_STEP = 232;
const CARD_HEIGHT = { plan: 170, performance: 170, storyboard: 170, review: 170, library: 170, asset: 188, image: 188, video: 188 };
const MIN_SCALE = 0.02;
const MAX_SCALE = 2.5;
const STAGES = { plan: '影视化改编', performance: '表演节拍', storyboard: '分镜拆解', review: '语义校验', asset: '素材库', image: '分镜图', video: '分镜视频' };
const planningTypes = ['plan', 'performance', 'storyboard', 'review'];
const isPlanning = node => planningTypes.includes(node.type);
const LIBRARY_ID = '__library__';
const STATUSES = {
  idle: '待生成', queued: '排队中', running: '生成中', done: '已完成',
  error: '失败', stale: '待更新', paused: '已暂停', skipped: '已跳过',
};
const ICONS = {
  select: '<path d="m4 3 15 9-7 1.4L9 20 4 3Z"/>',
  hand: '<path d="M8 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-2a1.5 1.5 0 0 1 3 0v4a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7l-3-4.4a1.6 1.6 0 0 1 2.5-1.9L8 13Z"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  arrange: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  plan: '<path d="M7 3h7l4 4v14H6V3h1Z"/><path d="M14 3v5h4M9 12h6m-6 4h6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m3 17 5-5 4 4 4-5 5 5"/>',
  video: '<rect x="3" y="5" width="14" height="14" rx="3"/><path d="m17 10 4-3v10l-4-3"/>',
  play: '<path fill="currentColor" stroke="none" d="M8 5.5a1 1 0 0 1 1.5-.86l10 6.5a1 1 0 0 1 0 1.72l-10 6.5A1 1 0 0 1 8 18.5v-13Z"/>',
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[planningTypes.includes(name) ? 'plan' : name === 'asset' || name === 'library' ? 'image' : name];
  return svg;
}

function element(tag, className, content) {
  const item = document.createElement(tag);
  item.className = className;
  if (content) item.textContent = content;
  return item;
}

function control(label, glyph, action, text, shortcut) {
  const button = element('button', 'tf-canvas-control');
  button.type = 'button';
  button.title = shortcut ? `${label}（${shortcut}）` : label;
  button.setAttribute('aria-label', label);
  if (shortcut) button.setAttribute('aria-keyshortcuts', shortcut);
  if (glyph) button.append(icon(glyph));
  if (text) button.append(element('span', '', text));
  button.addEventListener('click', action);
  return button;
}

function constrain(value, min, max) {
  return Math.min(Math.max(min, value), max);
}

function distance(first, second) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function midpoint(first, second) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

function assetUrl(asset) {
  return typeof asset === 'string' ? asset : asset?.url;
}

function createThumbnail(node, fallbackPoster) {
  const media = element('div', 'tf-node-media');
  const asset = node.asset;
  const url = assetUrl(asset);
  const poster = asset?.poster || fallbackPoster;
  const isImage = Boolean(url && /^(?:data:image\/)|\.(?:png|jpe?g|avif|webp|gif)(?:[?#]|$)/i.test(url));
  const canPlay = node.type === 'video' && url && !isImage;
  const thumbnail = ['asset', 'image'].includes(node.type) || isImage ? url : poster;

  if (thumbnail) {
    const image = element('img', 'tf-node-thumbnail');
    image.src = thumbnail;
    image.alt = '';
    image.draggable = false;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => image.remove(), { once: true });
    media.append(image);
  } else if (!canPlay) {
    const missing = element('span', 'tf-node-media-placeholder');
    missing.append(icon(node.type));
    if (node.status === 'running') missing.append(element('span', '', '正在生成'));
    media.append(missing);
  }

  if (canPlay) {
    const video = element('video', 'tf-node-player');
    video.preload = poster ? 'none' : 'metadata';
    video.playsInline = true;
    video.tabIndex = -1;
    if (poster) video.poster = poster;
    if (!poster) video.src = url;
    const play = control('预览视频', 'play', async () => {
      if (!video.hasAttribute('src')) video.src = url;
      video.controls = true;
      video.tabIndex = 0;
      play.hidden = true;
      try {
        await video.play();
      } catch {
        play.hidden = false;
      }
    });
    play.classList.add('tf-node-play');
    media.append(video, play);
  } else if (node.type === 'video' && thumbnail) {
    const preview = element('span', 'tf-node-play tf-node-play-static');
    preview.append(icon('play'));
    media.append(preview);
  }
  return media;
}

export function mountCanvas(host, { onSelect, onMove, onAdd, onViewChange, onCommand, onHelp } = {}) {
  const root = element('section', 'tf-canvas');
  root.setAttribute('aria-label', '分镜工作流画布');
  root.tabIndex = 0;
  const world = element('div', 'tf-canvas-world');
  const grid = element('div', 'tf-canvas-grid');
  const lanes = element('div', 'tf-canvas-lanes');
  const edges = document.createElementNS(SVG_NS, 'svg');
  edges.setAttribute('class', 'tf-canvas-edges');
  edges.setAttribute('aria-hidden', 'true');
  const cards = element('div', 'tf-canvas-cards');
  const empty = element('div', 'tf-canvas-empty', '导入剧本后，在这里生成分镜');
  const marquee = element('div', 'tf-canvas-marquee');
  marquee.hidden = true;
  const groups = element('div', 'tf-canvas-groups');
  const selectionBar = element('div', 'tf-canvas-selection');
  const selectionLabel = element('span', '');
  const deleteButton = control('删除选中节点', null, () => command('delete'), '删除', 'Delete');
  selectionBar.append(selectionLabel, deleteButton);
  selectionBar.hidden = true;
  const toolbar = element('div', 'tf-canvas-toolbar');
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', '画布工具');
  const selectButton = control('选择和移动节点', 'select', () => setTool('select'), null, 'V');
  const handButton = control('平移画布', 'hand', () => setTool('hand'), null, 'H');
  const addButton = control('添加分镜', 'add', () => onAdd?.(episodeId), '添加分镜');
  const arrangeButton = control('自动排版对齐', 'arrange', arrange, '自动排版', 'Alt+Shift+F');
  arrangeButton.disabled = true;
  toolbar.append(selectButton, handButton, element('span', 'tf-canvas-separator'), addButton, arrangeButton);
  const zoomPanel = element('div', 'tf-canvas-zoom');
  zoomPanel.setAttribute('role', 'group');
  zoomPanel.setAttribute('aria-label', '视图比例');
  const zoomOut = control('缩小', 'minus', () => zoomBy(1 / 1.2), null, '-');
  const zoomLabel = control('重置缩放比例', null, () => setZoom(1, viewportCenter()), '100%', '1');
  const zoomIn = control('放大', 'add', () => zoomBy(1.2), null, '+');
  const fitButton = control('缩放以容纳整张画布', 'fit', () => fit(), null, 'F');
  zoomPanel.append(zoomOut, zoomLabel, zoomIn, element('span', 'tf-canvas-separator'), fitButton);
  const minimap = control('缩略图，点击定位画布', null, mapClick);
  minimap.classList.add('tf-canvas-minimap');
  const mapSurface = element('canvas', 'tf-canvas-minimap-surface');
  mapSurface.setAttribute('aria-hidden', 'true');
  minimap.append(mapSurface);
  const help = element('div', 'tf-canvas-hint', '拖动空白框选 · Shift 点选 · 空格平移 · ? 快捷键');
  help.setAttribute('aria-hidden', 'true');
  world.append(groups, lanes, edges, cards);
  root.append(grid, world, empty, marquee, toolbar, zoomPanel, minimap, help, selectionBar);
  host.replaceChildren(root);

  let project;
  let episodeId;
  let selectedId;
  let selectedIds = new Set();
  let signature;
  let models = [];
  let modelById = new Map();
  let byScene = new Map();
  let connectors = [];
  let viewport = { x: 0, y: 0, scale: 1 };
  let pendingFit = true;
  let tool = 'select';
  let spaceDown = false;
  let drag = null;
  let pinch = null;
  let mapProjection;
  let viewTimer;
  let dirtyRepaint;
  let observedSize;
  const savedViews = new Map();
  const pointers = new Map();

  function viewKey() {
    return JSON.stringify([project?.id, episodeId]);
  }

  function viewportCenter() {
    return { x: root.clientWidth / 2, y: root.clientHeight / 2 };
  }

  function notifyView() {
    clearTimeout(viewTimer);
    savedViews.set(viewKey(), { ...viewport });
    onViewChange?.({ ...viewport });
  }

  function bounds(includeLanes = true, items = models) {
    if (!items.length) return null;
    const left = Math.min(...items.map(model => model.x));
    const top = Math.min(...items.map(model => model.y));
    const right = Math.max(...items.map(model => model.x + CARD_WIDTH));
    const bottom = Math.max(...items.map(model => model.y + model.height));
    return { left, top: top - (includeLanes ? 36 : 0), right, bottom };
  }

  function fit(notify = true, selection = false) {
    const area = bounds(true, selection && selectedIds.size ? models.filter(({ node }) => selectedIds.has(node.id)) : models);
    const { clientWidth: width, clientHeight: height } = root;
    if (!width || !height) return;
    pendingFit = false;
    if (!area) {
      viewport = { x: width / 2, y: height / 2, scale: 1 };
    } else {
      const horizontalPadding = width < 500 ? 15 : 36;
      const graphWidth = area.right - area.left;
      const graphHeight = area.bottom - area.top;
      const scale = constrain(Math.min((width - horizontalPadding * 2) / graphWidth, (height - 118) / graphHeight), MIN_SCALE, 1.12);
      viewport = {
        x: width / 2 - (area.left + graphWidth / 2) * scale,
        y: height / 2 + 4 - (area.top + graphHeight / 2) * scale,
        scale,
      };
    }
    paint();
    if (notify) notifyView();
  }

  function setZoom(target, origin, notify = true) {
    const scale = constrain(target, MIN_SCALE, MAX_SCALE);
    const ratio = scale / viewport.scale;
    viewport = {
      x: origin.x - (origin.x - viewport.x) * ratio,
      y: origin.y - (origin.y - viewport.y) * ratio,
      scale,
    };
    paint();
    if (notify) notifyView();
  }

  function zoomBy(factor) {
    setZoom(viewport.scale * factor, viewportCenter());
  }

  function setTool(next) {
    tool = next === 'hand' || next === 'pan' ? 'hand' : 'select';
    root.dataset.tool = tool;
    selectButton.setAttribute('aria-pressed', String(tool === 'select'));
    handButton.setAttribute('aria-pressed', String(tool === 'hand'));
  }

  function center(id) {
    const model = modelById.get(id);
    if (!model) return;
    const screenCenter = viewportCenter();
    viewport.x = screenCenter.x - (model.x + CARD_WIDTH / 2) * viewport.scale;
    viewport.y = screenCenter.y - (model.y + model.height / 2) * viewport.scale;
    paint();
    notifyView();
  }

  function drawMap() {
    const area = bounds(false);
    minimap.hidden = !area;
    if (!area) return;
    const width = mapSurface.clientWidth;
    const height = mapSurface.clientHeight;
    if (!width || !height) return;
    const density = window.devicePixelRatio || 1;
    const bitmapWidth = Math.round(width * density);
    const bitmapHeight = Math.round(height * density);
    if (mapSurface.width !== bitmapWidth || mapSurface.height !== bitmapHeight) {
      mapSurface.width = bitmapWidth;
      mapSurface.height = bitmapHeight;
    }
    const view = {
      left: -viewport.x / viewport.scale,
      top: -viewport.y / viewport.scale,
      width: root.clientWidth / viewport.scale,
      height: root.clientHeight / viewport.scale,
    };
    const scale = Math.min((width - 18) / (area.right - area.left), (height - 18) / (area.bottom - area.top));
    const x = (width - (area.right + area.left) * scale) / 2;
    const y = (height - (area.bottom + area.top) * scale) / 2;
    mapProjection = { scale, x, y };
    const ctx = mapSurface.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(density, 0, 0, density, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (const model of models) {
      ctx.fillStyle = selectedIds.has(model.node.id) || model.node.id === selectedId ? '#a7d65c' : '#50515b';
      ctx.fillRect(x + model.x * scale, y + model.y * scale, CARD_WIDTH * scale, model.height * scale);
    }
    const frameX = x + view.left * scale;
    const frameY = y + view.top * scale;
    ctx.fillStyle = 'rgba(197, 255, 84, .07)';
    ctx.strokeStyle = 'rgba(197, 255, 84, .6)';
    ctx.fillRect(frameX, frameY, view.width * scale, view.height * scale);
    ctx.strokeRect(frameX, frameY, view.width * scale, view.height * scale);
  }

  function mapClick(event) {
    if (!event.detail || !mapProjection) return fit();
    const point = coordinates(event, mapSurface);
    const { x, y, scale } = mapProjection;
    const screenCenter = viewportCenter();
    viewport.x = screenCenter.x - (point.x - x) / scale * viewport.scale;
    viewport.y = screenCenter.y - (point.y - y) / scale * viewport.scale;
    paint();
    notifyView();
  }

  function paint() {
    world.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
    const dotSpacing = Math.max(12, 21 * viewport.scale);
    grid.style.backgroundSize = `${dotSpacing}px ${dotSpacing}px`;
    grid.style.backgroundPosition = `${viewport.x % dotSpacing}px ${viewport.y % dotSpacing}px`;
    zoomLabel.firstElementChild.textContent = `${Math.round(viewport.scale * 100)}%`;
    zoomOut.disabled = viewport.scale <= MIN_SCALE;
    zoomIn.disabled = viewport.scale >= MAX_SCALE;
    if (dirtyRepaint) return;
    dirtyRepaint = requestAnimationFrame(() => {
      dirtyRepaint = null;
      drawMap();
    });
  }

  function positionCard(model) {
    model.card.style.transform = `translate(${model.x}px, ${model.y}px)`;
  }

  function createCard(model, fallbackPoster) {
    const { node, scene, index } = model;
    const card = element('article', `tf-node tf-node-${node.type}`);
    card.dataset.nodeId = node.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `${node.type === 'library' ? '素材库步骤' : STAGES[node.type]}：${node.title || scene?.title || ''}`);
    const header = element('div', 'tf-node-header');
    const typeIcon = element('span', 'tf-node-type-icon');
    typeIcon.append(icon(node.type));
    const status = element('span', 'tf-node-status', STATUSES[node.status] || STATUSES.idle);
    status.dataset.status = node.status;
    header.append(typeIcon, element('span', 'tf-node-type', node.type === 'library' ? '素材库' : STAGES[node.type]), status);
    const title = node.title || scene?.title || STAGES[node.type];
    const body = element('div', 'tf-node-body');
    if (isPlanning(node) || node.type === 'library') {
      const copy = node.text || node.script || (node.type === 'plan' ? project?.script : node.prompt) || '等待上游阶段完成';
      body.append(element('h3', 'tf-node-script-title', title), element('p', 'tf-node-script-text', copy));
    } else {
      const media = createThumbnail(node, fallbackPoster);
      const duration = node.asset?.duration ?? scene?.duration;
      if (node.type === 'video' && Number.isFinite(Number(duration)) && Number(duration) > 0) {
        media.append(element('span', 'tf-node-duration', `${Number(duration)} 秒`));
      }
      const footer = element('div', 'tf-node-footer');
      const sceneNumber = Number.isInteger(index) ? `${String(index + 1).padStart(2, '0')}` : null;
      if (sceneNumber) footer.append(element('span', 'tf-node-scene-number', sceneNumber));
      footer.append(element('span', 'tf-node-title', scene?.title || title));
      body.append(media, footer);
    }
    card.append(header, body);
    if (node.type !== 'plan') card.append(element('span', 'tf-node-port tf-node-port-in'));
    if (node.type !== 'video') card.append(element('span', 'tf-node-port tf-node-port-out'));
    return card;
  }

  function drawLanes() {
    lanes.replaceChildren();
    for (const [type, label] of Object.entries(STAGES)) {
      const first = models.filter(model => model.node.type === type || type === 'asset' && model.node.type === 'library').sort((left, right) => left.y - right.y)[0];
      if (!first) continue;
      const item = element('span', 'tf-canvas-lane', `${String(Object.keys(STAGES).indexOf(type) + 1).padStart(2, '0')} · ${label}`);
      item.style.transform = `translate(${first.x}px, ${first.y - 36}px)`;
      lanes.append(item);
    }
    groups.replaceChildren();
    const grouped = new Map();
    for (const model of models) {
      if (!model.node.groupId) continue;
      if (!grouped.has(model.node.groupId)) grouped.set(model.node.groupId, []);
      grouped.get(model.node.groupId).push(model);
    }
    for (const items of grouped.values()) {
      const area = bounds(false, items);
      const box = element('div', 'tf-canvas-group');
      box.textContent = `节点组 · ${items.length}`;
      Object.assign(box.style, { left: `${area.left - 14}px`, top: `${area.top - 29}px`, width: `${area.right - area.left + 28}px`, height: `${area.bottom - area.top + 43}px` });
      groups.append(box);
    }
  }

  function buildEdges() {
    const review = models.find(model => model.node.type === 'review');
    const libraryStep = modelById.get(LIBRARY_ID);
    const library = new Map(models.filter(({ node }) => node.type === 'asset').map((model) => [model.node.visualAssetId, model]));
    connectors = [];
    for (const target of models) {
      const { node, scene } = target;
      const references = node.type === 'image' ? (scene?.visualAssetIds ?? []).map((id) => library.get(id)).filter(Boolean) : [];
      const fallback = isPlanning(node) ? models.find(model => model.node.type === planningTypes[planningTypes.indexOf(node.type) - 1])
        : node.type === 'video' ? byScene.get(node.sceneId)?.image : node.type === 'library' ? review : libraryStep;
      if (node.type === 'plan') continue;
      for (const source of (references.length ? references : [fallback]).filter(Boolean)) {
        const path = document.createElementNS(SVG_NS, 'path');
        connectors.push({ source, target, path });
      }
    }
    edges.replaceChildren(...connectors.map(connector => connector.path));
  }

  function drawEdges(movedId) {
    for (const { source, target, path } of connectors) {
      if (movedId && movedId !== source.node.id && movedId !== target.node.id) continue;
      const startX = source.x + CARD_WIDTH;
      const endX = target.x;
      const startY = source.y + source.height / 2;
      const endY = target.y + target.height / 2;
      const handle = constrain(Math.abs(endX - startX) * 0.63, 23, 108);
      path.setAttribute('d', `M${startX},${startY} C${startX + handle},${startY} ${endX - handle},${endY} ${endX},${endY}`);
      const isSelected = selectedIds.has(target.node.id) || selectedIds.has(source.node.id) || target.node.id === selectedId || source.node.id === selectedId;
      path.classList.toggle('tf-edge-active', isSelected);
    }
  }

  function markSelection() {
    for (const model of models) {
      const active = selectedIds.has(model.node.id) || model.node.id === selectedId;
      model.card.classList.toggle('tf-node-selected', active);
      if (active) model.card.setAttribute('aria-current', 'true');
      else model.card.removeAttribute('aria-current');
    }
    drawEdges();
    selectionBar.hidden = !selectedIds.size;
    selectionLabel.textContent = `已选择 ${selectedIds.size} 个节点`;
    deleteButton.disabled = !models.some(({ node }) => selectedIds.has(node.id) && !isPlanning(node));
    paint();
  }

  function rebuild(nodes, scenes) {
    let lastIndex = scenes.length;
    let assetIndex = 0;
    const sceneMeta = new Map(scenes.map((scene, index) => [scene.id, { scene, index }]));
    const posters = new Map(nodes.filter(node => node.type === 'image').map(node => [node.sceneId, assetUrl(node.asset)]));
    const oldModels = modelById;
    const stages = Object.keys(STAGES);
    byScene = new Map();
    models = nodes.map(node => {
      if (node.sceneId && !sceneMeta.has(node.sceneId)) sceneMeta.set(node.sceneId, { index: lastIndex++ });
      const { scene, index } = sceneMeta.get(node.sceneId) ?? {};
      const row = node.type === 'asset' ? assetIndex++ : index ?? 0;
      const stage = node.type === 'library' ? 4 : stages.indexOf(node.type);
      const oldModel = oldModels.get(node.id);
      const last = drag?.positions?.some((point) => point.id === node.id) ? oldModel : null;
      const poster = node.type === 'video' ? posters.get(node.sceneId) : null;
      const cardSignature = JSON.stringify([
        node.type, node.title, node.status, node.asset, node.text, node.script, node.prompt,
        scene?.title, scene?.duration, index, poster, node.type === 'plan' ? project?.script : null,
      ]);
      const model = {
        node, scene, index, cardSignature, height: CARD_HEIGHT[node.type],
        x: last?.x ?? (Number.isFinite(node.x) ? node.x : stage * (CARD_WIDTH + COLUMN_GAP)),
        y: last?.y ?? (Number.isFinite(node.y) ? node.y : node.type === 'plan' ? 9 : row * ROW_STEP),
      };
      if (node.sceneId) {
        if (!byScene.has(node.sceneId)) byScene.set(node.sceneId, {});
        byScene.get(node.sceneId)[node.type] = model;
      }
      model.card = oldModel?.cardSignature === cardSignature ? oldModel.card : createCard(model, poster);
      positionCard(model);
      return model;
    });
    const previouslyFocused = document.activeElement?.dataset.nodeId;
    modelById = new Map(models.map(model => [model.node.id, model]));
    if (drag?.model) drag.model = modelById.get(drag.model.node.id);
    for (const model of oldModels.values()) {
      if (modelById.get(model.node.id)?.card !== model.card) model.card.remove();
    }
    for (const model of models) {
      if (model.card.parentNode !== cards) cards.append(model.card);
    }
    empty.hidden = !!models.length;
    addButton.disabled = !project || typeof onAdd !== 'function';
    arrangeButton.disabled = !models.some(({ node }) => node.type !== 'library');
    drawLanes();
    buildEdges();
    markSelection();
    if (previouslyFocused && document.activeElement === document.body) modelById.get(previouslyFocused)?.card.focus({ preventScroll: true });
  }

  function update({ project: nextProject, episodeId: nextEpisodeId, selectedId: nextSelectedId, selectedIds: nextSelectedIds = [] } = {}) {
    const initialChange = nextProject?.id !== project?.id || nextEpisodeId !== episodeId;
    if (initialChange && project) {
      clearTimeout(viewTimer);
      savedViews.set(viewKey(), { ...viewport });
    }
    project = nextProject;
    episodeId = nextEpisodeId;
    const newSelection = selectedId !== nextSelectedId || JSON.stringify([...selectedIds]) !== JSON.stringify(nextSelectedIds);
    selectedId = nextSelectedId;
    selectedIds = new Set(nextSelectedIds);
    const episode = project?.episodes?.find(item => item.id === episodeId);
    const scenes = episode?.scenes || [];
    const sceneIds = new Set(scenes.map(scene => scene.id));
    const nodes = (project?.nodes || []).filter(node => {
      if (!Object.hasOwn(CARD_HEIGHT, node.type)) return false;
      if (node.episodeId) return node.episodeId === episodeId || !episodeId;
      return isPlanning(node) || node.type === 'asset' || !episodeId || sceneIds.has(node.sceneId);
    }).map(node => {
      if (!isPlanning(node)) return node;
      const stage = node.type === 'plan' ? 'adaptation' : node.type;
      const output = project.planning?.[stage];
      const text = output?.summary || (stage === 'performance' && output ? `${output.scenes?.flatMap(scene => scene.beats || []).length || 0} 个表演节拍` : stage === 'storyboard' && output ? `${output.episodes?.flatMap(episode => episode.scenes || []).length || 0} 个镜头，等待语义校验` : '');
      return { ...node, text };
    });
    if (project) {
      const assets = project.visualAssets ?? [];
      const ready = nodes.filter(({ type, status }) => type === 'asset' && status === 'done').length;
      const counts = [['character', '人物'], ['location', '场景'], ['prop', '道具']].map(([kind, label]) => `${label} ${assets.filter((asset) => asset.kind === kind).length}`).join(' · ');
      nodes.push({ id: LIBRARY_ID, type: 'library', title: '素材库 · 共用视觉设定',
        x: project.canvasLayout?.library?.x ?? 1112, y: project.canvasLayout?.library?.y ?? -ROW_STEP,
        status: nodes.some(({ type, status }) => type === 'asset' && status === 'running') ? 'running' : assets.length ? ready === assets.length ? 'done' : 'idle' : 'idle',
        text: assets.length ? `${counts}\n设定图 ${ready} / ${assets.length} 已完成\n点击查看素材与引用关系` : '拆解剧本 → 提取人物、场景、道具\n生成共用设定图 → 引用到分镜\n旧项目可重新拆解以建立素材库' });
    }
    const nextSignature = JSON.stringify([project?.script, nodes, scenes]);
    if (initialChange || nextSignature !== signature) {
      const uninitialized = !models.length || models.every(model => isPlanning(model.node));
      const addedLibrary = nodes.some(({ type }) => type === 'asset') && !models.some(({ node }) => node.type === 'asset');
      signature = nextSignature;
      rebuild(nodes, scenes);
      if (!initialChange && (addedLibrary || (uninitialized && models.some(model => !isPlanning(model.node))))) fit(false);
    } else if (newSelection) markSelection();
    if (initialChange) {
      const configured = savedViews.get(viewKey()) ?? project?.viewport?.[episodeId] ?? project?.viewport;
      if (configured && Number.isFinite(configured.scale) && Number.isFinite(configured.x) && Number.isFinite(configured.y)) {
        viewport = { ...configured, scale: constrain(configured.scale, MIN_SCALE, MAX_SCALE) };
        pendingFit = false;
        paint();
      } else {
        pendingFit = true;
        fit(false);
      }
    }
  }

  function coordinates(event, target = root) {
    const box = target.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function isControl(target) {
    return target instanceof Element && target.closest('button, video, a, input, textarea, select, [contenteditable="true"]');
  }

  function select(ids, primary = ids.at(-1) ?? null) {
    selectedIds = new Set(ids.filter((id) => id !== LIBRARY_ID && modelById.has(id)));
    selectedId = primary;
    markSelection();
    onSelect?.(primary, [...selectedIds]);
  }

  function expandGroups(ids) {
    const selected = new Set(ids);
    const groupIds = new Set(models.filter(({ node }) => selected.has(node.id)).map(({ node }) => node.groupId).filter(Boolean));
    for (const { node } of models) if (groupIds.has(node.groupId)) selected.add(node.id);
    return [...selected];
  }

  function command(action, extra = {}) {
    onCommand?.(action, { nodeIds: [...selectedIds], ...extra });
  }

  function commitMove(positions) {
    if (!positions?.length) return;
    if (onCommand) command('move', { positions });
    else for (const { id, x, y } of positions) onMove?.(id, { x, y });
  }

  function movedPositions(gesture) {
    return (gesture.positions ?? []).map(({ id }) => modelById.get(id)).filter(Boolean).map(({ node, x, y }) => ({ id: node.id, x, y }));
  }

  function arrange() {
    if (drag || !models.length) return;
    let assetRow = 0;
    // Use storyboard order rather than node storage order so image/video pairs align.
    const sceneRows = new Map(models.filter(({ node }) => node.sceneId)
      .sort((left, right) => left.index - right.index)
      .map(({ node }) => node.sceneId).filter((id, index, ids) => ids.indexOf(id) === index)
      .map((id, index) => [id, index]));
    const positions = [];
    for (const model of models) {
      const { node } = model;
      const x = node.type === 'library' ? 1112 : Object.keys(STAGES).indexOf(node.type) * (CARD_WIDTH + COLUMN_GAP);
      const y = node.type === 'library' ? -ROW_STEP : node.type === 'plan' ? 9 : node.type === 'asset' ? assetRow++ * ROW_STEP : (sceneRows.get(node.sceneId) ?? 0) * ROW_STEP;
      if (node.x !== x || node.y !== y) positions.push({ id: node.id, x, y });
      model.x = x;
      model.y = y;
      positionCard(model);
    }
    drawEdges();
    drawLanes();
    fit();
    commitMove(positions);
  }

  function pointerDown(event) {
    if (isControl(event.target) || ![0, 1, 2].includes(event.button)) return;
    const point = coordinates(event);
    pointers.set(event.pointerId, point);
    root.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      const [first, second] = [...pointers.values()];
      if (drag?.moved && drag.action === 'node') commitMove(movedPositions(drag));
      drag = null;
      marquee.hidden = true;
      pinch = { center: midpoint(first, second), distance: distance(first, second) };
      return;
    }
    if (pointers.size > 2) return;
    const card = event.target.closest('[data-node-id]');
    const model = modelById.get(card?.dataset.nodeId);
    const pan = tool === 'hand' || spaceDown || event.button === 1 || event.button === 2 || event.pointerType === 'touch' && !model;
    const box = !pan && !model;
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    if (event.button !== 0) event.preventDefault();
    (pan || box ? root : card).focus({ preventScroll: true });
    if (box) root.focus({ preventScroll: true });
    if (!pan && model) {
      if (model.node.type === 'library') select([], LIBRARY_ID);
      else {
        const members = expandGroups([model.node.id]);
        if (additive) {
          const next = new Set(selectedIds);
          const removing = next.has(model.node.id);
          for (const id of members) { if (removing) next.delete(id); else next.add(id); }
          select([...next]);
        } else if (!selectedIds.has(model.node.id)) select(members, model.node.id);
      }
    }
    drag = {
      id: event.pointerId, action: pan ? 'pan' : box ? 'box' : 'node', model: pan || box ? null : model,
      origin: point, x: viewport.x, y: viewport.y, moved: false, additive, baseSelection: [...selectedIds],
      positions: !pan && !box ? models.filter(({ node }) => selectedIds.has(node.id) || model.node.type === 'library' && node.id === LIBRARY_ID).map(({ node, x, y }) => ({ id: node.id, x, y })) : [],
    };
    if (box && !additive) select([]);
  }

  function pointerMove(event) {
    if (!pointers.has(event.pointerId)) return;
    const point = coordinates(event);
    pointers.set(event.pointerId, point);
    if (pinch && pointers.size >= 2) {
      const [first, second] = [...pointers.values()];
      const next = { center: midpoint(first, second), distance: distance(first, second) };
      if (pinch.distance > 0) setZoom(viewport.scale * next.distance / pinch.distance, pinch.center, false);
      viewport.x += next.center.x - pinch.center.x;
      viewport.y += next.center.y - pinch.center.y;
      pinch = next;
      paint();
      return;
    }
    if (drag?.id !== event.pointerId) return;
    const dx = point.x - drag.origin.x;
    const dy = point.y - drag.origin.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    root.dataset.dragging = drag.action;
    if (drag.action === 'pan') {
      viewport.x = drag.x + dx;
      viewport.y = drag.y + dy;
    } else if (drag.action === 'box') {
      const left = Math.min(point.x, drag.origin.x), top = Math.min(point.y, drag.origin.y);
      const right = Math.max(point.x, drag.origin.x), bottom = Math.max(point.y, drag.origin.y);
      marquee.hidden = false;
      Object.assign(marquee.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
      const hits = models.filter(({ node, x, y, height }) => node.type !== 'library'
        && x * viewport.scale + viewport.x <= right && (x + CARD_WIDTH) * viewport.scale + viewport.x >= left
        && y * viewport.scale + viewport.y <= bottom && (y + height) * viewport.scale + viewport.y >= top).map(({ node }) => node.id);
      select([...new Set([...(drag.additive ? drag.baseSelection : []), ...expandGroups(hits)])]);
    } else if (drag.action === 'node') {
      for (const initial of drag.positions) {
        const model = modelById.get(initial.id);
        if (!model) continue;
        model.x = initial.x + dx / viewport.scale; model.y = initial.y + dy / viewport.scale;
        positionCard(model);
      }
      drawEdges(); drawLanes();
    }
    paint();
  }

  function pointerEnd(event) {
    // A queued capture-loss event from the previous click can arrive during
    // the next gesture. Do not cancel a pointer whose button is still held.
    if (event.type === 'lostpointercapture' && (event.buttons || root.hasPointerCapture(event.pointerId))) return;
    pointers.delete(event.pointerId);
    if (pinch && pointers.size < 2) {
      pinch = null;
      notifyView();
    }
    if (drag?.id !== event.pointerId) return;
    const finished = drag;
    drag = null;
    marquee.hidden = true;
    delete root.dataset.dragging;
    if (finished.moved) {
      if (finished.action === 'node') {
        drawLanes();
        commitMove(movedPositions(finished));
      } else if (finished.action === 'pan') notifyView();
    } else if (finished.action === 'box' && !finished.additive && event.type === 'pointerup') {
      select([]);
    }
  }

  function wheel(event) {
    if (event.target instanceof HTMLVideoElement) return;
    event.preventDefault();
    const multiplier = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 18 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? root.clientHeight : 1;
    if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
      viewport.x -= (event.deltaX || event.deltaY) * multiplier;
      paint();
    } else {
      setZoom(viewport.scale * Math.exp(-event.deltaY * multiplier * 0.0018), coordinates(event), false);
    }
    clearTimeout(viewTimer);
    viewTimer = setTimeout(notifyView, 180);
  }

  function keyboard(event) {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    if (isControl(event.target) && !event.target.closest('.tf-canvas-control')) return;
    if (!root.contains(event.target) && event.target !== document.body) return;
    const key = event.key.toLowerCase();
    const modifier = event.ctrlKey || event.metaKey;
    const directions = { arrowup: [0, -1], arrowdown: [0, 1], arrowleft: [-1, 0], arrowright: [1, 0] };
    if (event.altKey && event.shiftKey && (key === 'f' || event.code === 'KeyF')) { if (!event.repeat) arrange(); }
    else if (event.altKey) return;
    else if (modifier) {
      if (key === 'a') select(models.filter(({ node }) => node.type !== 'library').map(({ node }) => node.id));
      else if (key === 'z') { if (!event.repeat) command(event.shiftKey ? 'redo' : 'undo'); }
      else if (key === 'y') { if (!event.repeat) command('redo'); }
      else if (key === 'c') { if (!event.repeat) command('copy'); }
      else if (key === 'x') { if (!event.repeat) command('cut'); }
      else if (key === 'v') { if (!event.repeat) command('paste'); }
      else if (key === 'd') { if (!event.repeat) command('duplicate'); }
      else if (key === 'g') { if (!event.repeat) command(event.shiftKey ? 'ungroup' : 'group'); }
      else if (key === 's') command('save');
      else if (key === '0') fit();
      else if (key === '1') setZoom(1, viewportCenter());
      else if (key === '+' || key === '=') zoomBy(1.2);
      else if (key === '-') zoomBy(1 / 1.2);
      else return;
    } else if (key === ' ') {
      spaceDown = true;
      root.dataset.space = 'true';
    } else if (key === 'v') setTool('select');
    else if (key === 'h') setTool('hand');
    else if (key === 'f') fit(true, true);
    else if (key === '0') fit();
    else if (key === '1') setZoom(1, viewportCenter());
    else if (key === '2') fit(true, true);
    else if (key === '+' || key === '=') zoomBy(1.2);
    else if (key === '-') zoomBy(1 / 1.2);
    else if (key === 'escape') select([]);
    else if (key === '?' || key === '/') onHelp?.();
    else if (key === 'delete' || key === 'backspace') { if (!event.repeat && selectedIds.size) command('delete'); }
    else if (key === 'enter') { if (!event.repeat) command('run'); }
    else if ((selectedIds.size || selectedId === LIBRARY_ID) && directions[key]) {
      const [dx, dy] = directions[key];
      const step = event.shiftKey ? 32 : 8;
      const positions = models.filter(({ node }) => selectedIds.has(node.id) || selectedId === LIBRARY_ID && node.id === LIBRARY_ID).map((model) => {
        model.x += dx * step; model.y += dy * step;
        positionCard(model);
        return { id: model.node.id, x: model.x, y: model.y };
      });
      drawEdges();
      drawLanes();
      paint();
      commitMove(positions);
    } else return;
    event.preventDefault();
  }

  function stopSpace(event) {
    if (event.type === 'keyup' && event.key !== ' ') return;
    spaceDown = false;
    delete root.dataset.space;
  }

  setTool('select');
  root.addEventListener('pointerdown', pointerDown);
  root.addEventListener('pointermove', pointerMove);
  root.addEventListener('pointerup', pointerEnd);
  root.addEventListener('pointercancel', pointerEnd);
  root.addEventListener('lostpointercapture', pointerEnd);
  root.addEventListener('wheel', wheel, { passive: false });
  root.addEventListener('contextmenu', (event) => event.preventDefault());
  root.addEventListener('dblclick', (event) => { if (!isControl(event.target) && !event.target.closest('[data-node-id]')) onAdd?.(episodeId); });
  document.addEventListener('keydown', keyboard);
  window.addEventListener('keyup', stopSpace);
  window.addEventListener('blur', stopSpace);
  const observer = new ResizeObserver(() => {
    const size = { width: root.clientWidth, height: root.clientHeight };
    if (!size.width || !size.height) return;
    if (pendingFit) fit(false);
    else {
      if (observedSize) {
        viewport.x += (size.width - observedSize.width) / 2;
        viewport.y += (size.height - observedSize.height) / 2;
      }
      paint();
    }
    observedSize = size;
  });
  observer.observe(root);
  return {
    update, fit, zoomBy, setTool, center,
    destroy() {
      observer.disconnect();
      clearTimeout(viewTimer);
      if (dirtyRepaint) cancelAnimationFrame(dirtyRepaint);
      document.removeEventListener('keydown', keyboard);
      window.removeEventListener('keyup', stopSpace);
      window.removeEventListener('blur', stopSpace);
      root.remove();
    },
  };
}
