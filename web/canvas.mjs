const SVG_NS = 'http://www.w3.org/2000/svg';
const CARD_WIDTH = 222;
const COLUMN_GAP = 56;
const ROW_STEP = 232;
const CARD_HEIGHT = { plan: 170, image: 188, video: 188 };
const MIN_SCALE = 0.02;
const MAX_SCALE = 2.5;
const STAGES = { plan: '剧本', image: '分镜图', video: '分镜视频' };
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
  svg.innerHTML = ICONS[name];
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
  const thumbnail = node.type === 'image' || isImage ? url : poster;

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

export function mountCanvas(host, { onSelect, onMove, onAdd, onViewChange } = {}) {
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
  const toolbar = element('div', 'tf-canvas-toolbar');
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', '画布工具');
  const selectButton = control('选择和移动节点', 'select', () => setTool('select'), null, 'V');
  const handButton = control('平移画布', 'hand', () => setTool('hand'), null, 'H');
  const addButton = control('添加分镜', 'add', () => onAdd?.(episodeId), '添加分镜');
  toolbar.append(selectButton, handButton, element('span', 'tf-canvas-separator'), addButton);
  const zoomPanel = element('div', 'tf-canvas-zoom');
  zoomPanel.setAttribute('role', 'group');
  zoomPanel.setAttribute('aria-label', '视图比例');
  const zoomOut = control('缩小', 'minus', () => zoomBy(1 / 1.2), null, '-');
  const zoomLabel = control('重置缩放比例', null, () => setZoom(1, viewportCenter()), '100%', '0');
  const zoomIn = control('放大', 'add', () => zoomBy(1.2), null, '+');
  const fitButton = control('缩放以容纳整张画布', 'fit', () => fit(), null, 'F');
  zoomPanel.append(zoomOut, zoomLabel, zoomIn, element('span', 'tf-canvas-separator'), fitButton);
  const minimap = control('缩略图，点击定位画布', null, mapClick);
  minimap.classList.add('tf-canvas-minimap');
  const mapSurface = element('canvas', 'tf-canvas-minimap-surface');
  mapSurface.setAttribute('aria-hidden', 'true');
  minimap.append(mapSurface);
  const help = element('div', 'tf-canvas-hint', '空格 + 拖动平移 · 滚轮缩放');
  help.setAttribute('aria-hidden', 'true');
  world.append(lanes, edges, cards);
  root.append(grid, world, empty, toolbar, zoomPanel, minimap, help);
  host.replaceChildren(root);

  let project;
  let episodeId;
  let selectedId;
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

  function bounds(includeLanes = true) {
    if (!models.length) return null;
    const left = Math.min(...models.map(model => model.x));
    const top = Math.min(...models.map(model => model.y));
    const right = Math.max(...models.map(model => model.x + CARD_WIDTH));
    const bottom = Math.max(...models.map(model => model.y + model.height));
    return { left, top: top - (includeLanes ? 36 : 0), right, bottom };
  }

  function fit(notify = true) {
    const area = bounds();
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
      ctx.fillStyle = model.node.id === selectedId ? '#a7d65c' : '#50515b';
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
    card.setAttribute('aria-label', `${STAGES[node.type]}：${node.title || scene?.title || ''}`);
    const header = element('div', 'tf-node-header');
    const typeIcon = element('span', 'tf-node-type-icon');
    typeIcon.append(icon(node.type));
    const status = element('span', 'tf-node-status', STATUSES[node.status] || STATUSES.idle);
    status.dataset.status = node.status;
    header.append(typeIcon, element('span', 'tf-node-type', STAGES[node.type]), status);
    const title = node.title || scene?.title || STAGES[node.type];
    const body = element('div', 'tf-node-body');
    if (node.type === 'plan') {
      const copy = node.text || node.script || project?.script || node.prompt || '添加剧本文字后生成分镜';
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
    for (const [type, label] of Object.entries({ plan: '剧本规划', image: '绘制分镜图', video: '生成分镜视频' })) {
      const first = models.filter(model => model.node.type === type).sort((left, right) => left.y - right.y)[0];
      if (!first) continue;
      const item = element('span', 'tf-canvas-lane', label);
      item.style.transform = `translate(${first.x}px, ${first.y - 36}px)`;
      lanes.append(item);
    }
  }

  function buildEdges() {
    const plan = models.find(model => model.node.type === 'plan');
    connectors = [];
    for (const target of models) {
      const { node } = target;
      const source = node.type === 'image' ? plan : node.type === 'video' ? byScene.get(node.sceneId)?.image : null;
      if (!source) continue;
      const path = document.createElementNS(SVG_NS, 'path');
      connectors.push({ source, target, path });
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
      const isSelected = target.node.id === selectedId || source.node.id === selectedId;
      path.classList.toggle('tf-edge-active', isSelected);
    }
  }

  function markSelection() {
    for (const model of models) {
      const active = model.node.id === selectedId;
      model.card.classList.toggle('tf-node-selected', active);
      if (active) model.card.setAttribute('aria-current', 'true');
      else model.card.removeAttribute('aria-current');
    }
    drawEdges();
    paint();
  }

  function rebuild(nodes, scenes) {
    let lastIndex = scenes.length;
    const sceneMeta = new Map(scenes.map((scene, index) => [scene.id, { scene, index }]));
    const posters = new Map(nodes.filter(node => node.type === 'image').map(node => [node.sceneId, assetUrl(node.asset)]));
    const oldModels = modelById;
    byScene = new Map();
    models = nodes.map(node => {
      if (!sceneMeta.has(node.sceneId) && node.type !== 'plan') sceneMeta.set(node.sceneId, { index: lastIndex++ });
      const { scene, index } = sceneMeta.get(node.sceneId) ?? {};
      const stage = Object.keys(STAGES).indexOf(node.type);
      const oldModel = oldModels.get(node.id);
      const last = drag?.model?.node.id === node.id ? oldModel : null;
      const poster = node.type === 'video' ? posters.get(node.sceneId) : null;
      const cardSignature = JSON.stringify([
        node.type, node.title, node.status, node.asset, node.text, node.script, node.prompt,
        scene?.title, scene?.duration, index, poster, node.type === 'plan' ? project?.script : null,
      ]);
      const model = {
        node, scene, index, cardSignature, height: CARD_HEIGHT[node.type],
        x: last?.x ?? (Number.isFinite(node.x) ? node.x : stage * (CARD_WIDTH + COLUMN_GAP)),
        y: last?.y ?? (Number.isFinite(node.y) ? node.y : node.type === 'plan' ? 9 : (index ?? 0) * ROW_STEP),
      };
      if (!byScene.has(node.sceneId)) byScene.set(node.sceneId, {});
      byScene.get(node.sceneId)[node.type] = model;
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
    drawLanes();
    buildEdges();
    markSelection();
    if (previouslyFocused && document.activeElement === document.body) modelById.get(previouslyFocused)?.card.focus({ preventScroll: true });
  }

  function update({ project: nextProject, episodeId: nextEpisodeId, selectedId: nextSelectedId } = {}) {
    const initialChange = nextProject?.id !== project?.id || nextEpisodeId !== episodeId;
    if (initialChange && project) {
      clearTimeout(viewTimer);
      savedViews.set(viewKey(), { ...viewport });
    }
    project = nextProject;
    episodeId = nextEpisodeId;
    const newSelection = selectedId !== nextSelectedId;
    selectedId = nextSelectedId;
    const episode = project?.episodes?.find(item => item.id === episodeId);
    const scenes = episode?.scenes || [];
    const sceneIds = new Set(scenes.map(scene => scene.id));
    const nodes = (project?.nodes || []).filter(node => {
      if (!Object.hasOwn(CARD_HEIGHT, node.type)) return false;
      if (node.episodeId) return node.episodeId === episodeId || !episodeId;
      return node.type === 'plan' || !episodeId || sceneIds.has(node.sceneId);
    });
    const nextSignature = JSON.stringify([project?.script, nodes, scenes]);
    if (initialChange || nextSignature !== signature) {
      const uninitialized = !models.length || models.every(model => model.node.type === 'plan');
      signature = nextSignature;
      rebuild(nodes, scenes);
      if (!initialChange && uninitialized && models.some(model => model.node.type !== 'plan')) fit(false);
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

  function pointerDown(event) {
    if (isControl(event.target) || ![0, 1].includes(event.button)) return;
    const point = coordinates(event);
    pointers.set(event.pointerId, point);
    root.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      const [first, second] = [...pointers.values()];
      if (drag?.moved && drag.model) onMove?.(drag.model.node.id, { x: drag.model.x, y: drag.model.y });
      drag = null;
      pinch = { center: midpoint(first, second), distance: distance(first, second) };
      return;
    }
    if (pointers.size > 2) return;
    const card = event.target.closest('[data-node-id]');
    const model = modelById.get(card?.dataset.nodeId);
    const pan = !model || tool === 'hand' || spaceDown || event.button === 1;
    if (event.button === 1) event.preventDefault();
    (pan ? root : card).focus({ preventScroll: true });
    drag = {
      id: event.pointerId, action: pan ? 'pan' : 'node', model: pan ? null : model,
      origin: point, x: pan ? viewport.x : model.x, y: pan ? viewport.y : model.y, moved: false,
      allowDeselect: !model && event.button === 0 && tool === 'select' && !spaceDown,
    };
    if (!pan && selectedId !== model.node.id) onSelect?.(model.node.id);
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
    } else if (drag.model) {
      drag.model.x = drag.x + dx / viewport.scale;
      drag.model.y = drag.y + dy / viewport.scale;
      positionCard(drag.model);
      drawEdges(drag.model.node.id);
    }
    paint();
  }

  function pointerEnd(event) {
    pointers.delete(event.pointerId);
    if (pinch && pointers.size < 2) {
      pinch = null;
      notifyView();
    }
    if (drag?.id !== event.pointerId) return;
    const finished = drag;
    drag = null;
    delete root.dataset.dragging;
    if (finished.moved) {
      if (finished.model) {
        drawLanes();
        onMove?.(finished.model.node.id, { x: finished.model.x, y: finished.model.y });
      } else notifyView();
    } else if (finished.allowDeselect && event.type === 'pointerup') {
      onSelect?.(null);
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
    if (isControl(event.target) || event.target instanceof Element && event.target.closest('dialog[open]')) return;
    if (!root.contains(event.target) && event.target !== document.body) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const id = event.target.dataset?.nodeId;
    const model = modelById.get(id);
    const key = event.key.toLowerCase();
    const directions = { arrowup: [0, -1], arrowdown: [0, 1], arrowleft: [-1, 0], arrowright: [1, 0] };
    if (key === ' ') {
      spaceDown = true;
      root.dataset.space = 'true';
    } else if (key === 'v') setTool('select');
    else if (key === 'h') setTool('hand');
    else if (key === 'f') fit();
    else if (key === '0') setZoom(1, viewportCenter());
    else if (key === '+' || key === '=') zoomBy(1.2);
    else if (key === '-') zoomBy(1 / 1.2);
    else if (key === 'escape') onSelect?.(null);
    else if (key === 'enter' && id) onSelect?.(id);
    else if (model && directions[key]) {
      const [dx, dy] = directions[key];
      const step = event.shiftKey ? 32 : 8;
      model.x += dx * step;
      model.y += dy * step;
      positionCard(model);
      drawEdges(id);
      drawLanes();
      paint();
      onMove?.(id, { x: model.x, y: model.y });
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
