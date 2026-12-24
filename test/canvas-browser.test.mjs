import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { createApp } from '../server/index.mjs';
import { demoProject } from '../server/demo.mjs';
import { roommateCase, passingReview } from './fixtures/planning-cases.mjs';
import { planScreenplay, planningFingerprint, PLANNING_VERSION } from '../server/planning.mjs';

// Opt in to a real Chromium interaction test without adding npm dependencies.
test('真实浏览器：多选、批量移动、删除撤销、复制编组及输入保护', { skip: !process.env.TALEFRAME_BROWSER_TEST, timeout: 45000 }, async (t) => {
  const executable = process.env.TALEFRAME_BROWSER_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  await access(executable);
  const temp = await mkdtemp(path.join(tmpdir(), 'taleframe-canvas-browser-'));
  await mkdir(path.join(temp, 'data'));
  const seed = demoProject();
  seed.planning = { version: PLANNING_VERSION, stage: 'review', status: 'passed', adaptation: roommateCase.adaptation, performance: roommateCase.performance, storyboard: roommateCase.storyboard, review: passingReview };
  seed.planning.review = { ...passingReview, verification: {
    originalReview: { summary: '待复核', issues: [{ severity: 'error', stage: 'storyboard', code: 'continuity', message: '切换景别导致断裂', evidence: '两镜头景别不同' }] },
    decisions: [{ index: 0, verdict: 'dismiss', reason: '未提供无法移动的约束，不能仅凭景别变化判错。', references: [] }],
  } };
  seed.nodes.find(node => node.type === 'plan').directorNotes = roommateCase.directorNotes;
  seed.visualAssets = [{ id: 'character', kind: 'character', name: '阿雨', description: '雨衣女子' }];
  seed.nodes.push({ id: 'asset-character', visualAssetId: 'character', title: '阿雨', type: 'asset', status: 'done', asset: { url: '/assets/demo-1.jpg' }, prompt: '多视图人物设定', provider: 'agnes', model: 'agnes-image-2.5-flash' });
  seed.episodes[0].scenes[0].visualAssetIds = ['character'];
  // Start with a legacy Agnes node, while keeping the new-project default covered.
  const legacyVideo = seed.nodes.find((node) => node.id === 'video-s01');
  assert.equal(legacyVideo.provider, 'comfyui');
  assert.equal(legacyVideo.model, 'minimax-h3-fl2va-q4');
  legacyVideo.provider = 'agnes';
  legacyVideo.model = 'agnes-video-3.0-preview';
  const rejected = structuredClone(seed);
  rejected.id = 'feedback'; rejected.mode = 'live'; rejected.script = roommateCase.script;
  const issue = { severity: 'error', stage: 'storyboard', code: 'continuity', message: '补清动作起点及移动过程', evidence: '镜头1-4', suggestion: '保留原对白，补充站位' };
  rejected.planning.status = 'rejected'; rejected.planning.feedback = [issue]; rejected.planning.review = { summary: '需修订', issues: [issue] };
  rejected.planning.fingerprint = planningFingerprint({ ...rejected, directorNotes: roommateCase.directorNotes, planningTarget: 'review' });
  rejected.nodes.find(node => node.id === 'review').status = 'error';
  rejected.job = { status: 'error', failedNodeId: 'review' };
  seed.nodes.reverse(); // Storage order must not determine storyboard layout.
  await writeFile(path.join(temp, 'data', 'projects.json'), JSON.stringify({ projects: [seed, rejected], logs: [] }));
  const modelCalls = [];
  let localRunning = false, localStarts = 0, localStops = 0;
  const localStatus = () => ({ running: localRunning, managed: localRunning, canStart: true, busy: false, url: 'http://127.0.0.1:8188' });
  const server = await createApp({ dataRoot: path.join(temp, 'data'), comfyService: {
    status: async () => localStatus(),
    start: async () => { localRunning = true; localStarts++; return localStatus(); },
    stop: async () => { localRunning = false; localStops++; return localStatus(); },
    close: async () => {},
  }, workflowOptions: { runModel: async args => {
    modelCalls.push(args.input.planningTarget || args.type);
    assert.equal(args.type, 'plan', '按反馈修订不会触发媒体请求');
    return planScreenplay({ ...args, onUpdate: args.onPlanningUpdate, complete: async stage => structuredClone(stage === 'review' ? passingReview : roommateCase[stage]) });
  } } });
  let browser, socket;
  t.after(async () => {
    if (socket?.readyState === WebSocket.OPEN) socket.close();
    if (browser) {
      // Closing the browser through CDP shuts down its renderer processes too.
      try {
        const info = JSON.parse(await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).text());
        const closeSocket = new WebSocket(info.webSocketDebuggerUrl);
        await Promise.race([new Promise((resolve, reject) => { closeSocket.addEventListener('open', resolve, { once: true }); closeSocket.addEventListener('error', reject, { once: true }); }), setTimeout(2000).then(() => { throw new Error('浏览器未响应关闭请求'); })]);
        closeSocket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
        await Promise.race([new Promise((resolve) => browser.once('exit', resolve)), setTimeout(3000)]);
        closeSocket.close();
      } catch { browser.kill(); }
    }
    await new Promise((resolve) => server.close(resolve));
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const profile = path.join(temp, 'profile');
  browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let debugPort;
  for (let i = 0; i < 300; i++) {
    try { debugPort = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; } catch { await setTimeout(50); }
  }
  assert.ok(debugPort, '浏览器调试端口未启动');
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (!message.id) return;
    const promise = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) promise.reject(new Error(message.error.message)); else promise.resolve(message.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < 150; i++) { if (await evaluate(expression)) return; await setTimeout(20); }
    assert.fail(`界面未达到预期：${expression}\n${JSON.stringify(await evaluate("({ selected: [...document.querySelectorAll('.tf-node-selected')].map(n=>n.dataset.nodeId), toast: document.querySelector('#toast-region').textContent, events: window.testEvents })"))}\n${JSON.stringify(errors)}`);
  };
  const key = async (value, modifiers = 0, code = '') => {
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: value, code, modifiers });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code, modifiers });
  };
  const rect = (id) => evaluate(`(() => { const r = document.querySelector('[data-node-id="${id}"]').getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height }; })()`);
  const click = async (id, modifiers = 0) => {
    const r = await rect(id);
    const point = { x: r.x + r.width / 2, y: r.y + 6, button: 'left', modifiers, clickCount: 1 };
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, buttons: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, buttons: 0 });
    await setTimeout(30);
  };
  const project = () => evaluate("fetch('/api/projects/demo').then(r => r.json())");
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}` });
  await wait("document.querySelectorAll('.tf-node').length === 12");
  assert.equal(await evaluate("document.querySelectorAll('.tf-canvas-lane').length"), 8);
  const library = await rect('__library__'), asset = await rect('asset-character');
  assert.ok(library.x + library.width < asset.x, '素材应位于素材库右侧');
  assert.ok(Math.abs(library.y - asset.y) < 0.02, '素材库与首个素材顶部对齐');
  assert.equal(await evaluate("document.querySelectorAll('.tf-canvas-edges path').length"), 11);
  await evaluate("document.querySelector('[data-action=settings]').click()");
  await wait("document.querySelector('dialog [data-provider-setting]')");
  await evaluate("const localChannel = document.querySelector('dialog [data-provider-setting]'); localChannel.value='comfyui'; localChannel.dispatchEvent(new Event('change',{bubbles:true}))");
  await wait("document.querySelector('[data-comfy-status]')?.textContent.includes('自动启动')");
  assert.equal(await evaluate("document.querySelector('dialog [name=apiKey]')"), null);
  await evaluate("document.querySelector('[data-action=comfy-start]').click()");
  await wait("document.querySelector('[data-comfy-status]')?.textContent.includes('由 TaleFrame 管理')");
  await evaluate("document.querySelector('[data-action=comfy-stop]').click()");
  await wait("document.querySelector('[data-comfy-status]')?.textContent.includes('未运行')");
  assert.equal(localStarts, 1); assert.equal(localStops, 1);
  await evaluate("document.querySelector('dialog [data-action=close-dialog]').click()");
  await click('plan');
  await wait("document.querySelector('.inspector-form')?.dataset.node === 'plan'");
  assert.equal(await evaluate("document.querySelector('[name=directorNotes]').value"), roommateCase.directorNotes);
  assert.equal(await evaluate("document.querySelectorAll('.planning-stages li').length"), 4);
  assert.ok(await evaluate("document.querySelector('.planning-results').textContent.includes('影视化改编') && document.querySelector('.planning-results').textContent.includes('语义校验已通过')"));
  await click('performance');
  await wait("document.querySelector('.inspector-form')?.dataset.node === 'performance'");
  assert.ok(await evaluate("document.querySelector('.planning-results').textContent.includes('听者老大的反应')"));
  assert.equal(await evaluate("document.querySelector('[name=provider]').value"), 'agnes');
  await click('storyboard');
  await wait("document.querySelector('.planning-json')?.textContent.includes('dramaticSceneId')");
  await click('review');
  await wait("document.querySelector('.inspector-form')?.dataset.node === 'review'");
  assert.ok(await evaluate("document.querySelector('.planning-results').textContent.includes('原文事实')"));
  assert.ok(await evaluate("document.querySelector('.planning-results').textContent.includes('校验复核记录') && document.querySelector('.planning-results').textContent.includes('不能仅凭景别变化判错')"));
  assert.equal(await evaluate("document.querySelector('[data-action=delete-node]')"), null);
  // Channel changes must survive leaving the inspector and reloading the page.
  await click('video-s01');
  await wait("document.querySelector('.inspector-form')?.dataset.node === 'video-s01'");
  assert.equal(await evaluate("document.querySelector('[name=provider]').value"), 'agnes');
  await evaluate("const select = document.querySelector('.inspector-form [name=provider]'); select.value = 'grsai'; select.dispatchEvent(new Event('change', { bubbles: true }))");
  await click('image-s01');
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.nodes.some(n=>n.id==='video-s01' && n.provider==='grsai' && n.model==='wan-3.0'))");
  await click('video-s01');
  await wait("document.querySelector('.inspector-form')?.dataset.node === 'video-s01'");
  assert.equal(await evaluate("document.querySelector('.inspector-form [name=provider]').value"), 'grsai');
  assert.equal(await evaluate("document.querySelector('.inspector-form [name=model]').value"), 'wan-3.0');
  await call('Page.reload');
  await wait("document.querySelectorAll('.tf-node').length === 12");
  await click('video-s01');
  await wait("document.querySelector('.inspector-form')?.dataset.node === 'video-s01'");
  assert.equal(await evaluate("document.querySelector('.inspector-form [name=provider]').value"), 'grsai');
  assert.equal(await evaluate("document.querySelector('.inspector-form [name=model]').value"), 'wan-3.0');
  await evaluate("window.testEvents = []; for (const type of ['pointerdown','pointermove','pointerup','lostpointercapture']) document.querySelector('.tf-canvas').addEventListener(type, e => testEvents.push({type, x:e.clientX, y:e.clientY, target:e.target.className?.baseVal ?? e.target.className, drag:document.querySelector('.tf-canvas').dataset.dragging}));");
  await click('__library__');
  await wait("document.querySelector('#inspector').textContent.includes('人物 / 场景 / 道具')");
  assert.ok(await evaluate("document.querySelector('#inspector').textContent.includes('阿雨')"));
  const libraryStart = await rect('__library__');
  const oldEdge = await evaluate("document.querySelector('.tf-canvas-edges path:last-child').getAttribute('d')");
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: libraryStart.x + 50, y: libraryStart.y + 6, button: 'left', buttons: 1, clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: libraryStart.x + 95, y: libraryStart.y + 45, buttons: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: libraryStart.x + 95, y: libraryStart.y + 45, button: 'left', buttons: 0, clickCount: 1 });
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>Number.isFinite(p.canvasLayout?.library?.x))");
  const savedLibrary = (await project()).canvasLayout.library;
  assert.notEqual(savedLibrary.x, 1112);
  assert.notEqual(await evaluate("document.querySelector('.tf-canvas-edges path:last-child').getAttribute('d')"), oldEdge);
  await call('Page.reload');
  await wait("document.querySelectorAll('.tf-node').length === 12");
  const libraryPosition = await evaluate("(() => { const m = new DOMMatrix(document.querySelector('[data-node-id=\"__library__\"]').style.transform); return { x: m.m41, y: m.m42 }; })()");
  assert.ok(Math.abs(libraryPosition.x - savedLibrary.x) < 0.02, JSON.stringify({ libraryPosition, savedLibrary }));
  assert.ok(Math.abs(libraryPosition.y - savedLibrary.y) < 0.02);
  await evaluate("document.querySelector('.tf-canvas').focus()");
  await key('z', 2);
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>!p.canvasLayout?.library)");
  await click('image-s01'); await click('video-s01', 8);
  await wait("document.querySelectorAll('.tf-node-selected').length === 2");
  const start = await rect('image-s01');
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x + 50, y: start.y + 6, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + 95, y: start.y + 45, buttons: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x + 95, y: start.y + 45, button: 'left', clickCount: 1 });
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.nodes.filter(n=>['image-s01','video-s01'].includes(n.id)).every(n=>Number.isFinite(n.x)))");
  const moved = await project();
  assert.equal(moved.nodes.find(n => n.id === 'image-s01').y, moved.nodes.find(n => n.id === 'video-s01').y);
  await key('z', 2);
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>!('x' in p.nodes.find(n=>n.id==='image-s01')))");
  // One click arranges the entire canvas, even with an existing selection.
  await evaluate("document.querySelector('[aria-label=\"自动排版对齐\"]').click()");
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.nodes.every(n=>Number.isFinite(n.x) && Number.isFinite(n.y)))");
  const arranged = await project();
  assert.equal(arranged.nodes.find(n => n.type === 'plan').x, 0);
  assert.deepEqual(arranged.canvasLayout.library, { x: 1112, y: 0 });
  assert.equal(arranged.nodes.find(n => n.type === 'asset').x, 1390);
  for (const [index, scene] of arranged.episodes[0].scenes.entries()) {
    const image = arranged.nodes.find(n => n.sceneId === scene.id && n.type === 'image');
    const video = arranged.nodes.find(n => n.sceneId === scene.id && n.type === 'video');
    assert.deepEqual([image.x, video.x, image.y, video.y], [1668, 1946, index * 232, index * 232]);
  }
  assert.equal(await evaluate("document.querySelectorAll('.tf-canvas-edges path').length"), 11);
  // Reload confirms persistence; a single undo restores every original position.
  await call('Page.reload');
  await wait("document.querySelectorAll('.tf-node').length === 12");
  assert.equal(await evaluate("document.querySelector('[data-node-id=\"image-s01\"]').style.transform"), 'translate(1668px, 0px)');
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await evaluate("document.querySelector('[aria-label=\"缩放以容纳整张画布\"]').click()");
  const narrowLibrary = await rect('__library__'), narrowAsset = await rect('asset-character');
  assert.ok(narrowLibrary.x + narrowLibrary.width < narrowAsset.x, '窄屏仍保持左右关系');
  assert.ok(Math.abs(narrowLibrary.y - narrowAsset.y) < 0.02);
  await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate("document.querySelector('[aria-label=\"缩放以容纳整张画布\"]').click()");
  await evaluate("document.querySelector('.tf-canvas').focus()");
  await key('z', 2);
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.nodes.every(n=>!('x' in n)))");
  await click('image-s01');
  await evaluate("document.querySelector('.inspector-form textarea').focus()");
  await key('Delete');
  assert.equal((await project()).nodes.length, 11);
  await evaluate("document.querySelector('.tf-canvas').focus()");
  await key('a', 2);
  await wait("document.querySelectorAll('.tf-node-selected').length === 11");
  await key('Delete');
  await wait("document.querySelectorAll('.tf-node').length === 5");
  await key('z', 2);
  await wait("document.querySelectorAll('.tf-node').length === 12");
  await key('z', 10);
  await wait("document.querySelectorAll('.tf-node').length === 5");
  await key('z', 2);
  await wait("document.querySelectorAll('.tf-node').length === 12");
  // Select and drag at a non-default zoom.
  await key('-'); await key('-');
  const image = await rect('image-s01'), video = await rect('video-s01');
  const x = image.x - 5, y = image.y - 5;
  const endX = video.x + video.width + 5, endY = image.y + image.height + 5;
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endX, y: endY, buttons: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', clickCount: 1 });
  await wait("document.querySelectorAll('.tf-node-selected').length === 2");
  // Drag the second selected card: both move, all others stay, one undo restores all.
  const positions = () => evaluate("Object.fromEntries([...document.querySelectorAll('.tf-node')].map(n => { const m = new DOMMatrix(n.style.transform); return [n.dataset.nodeId, { x: m.m41, y: m.m42 }]; }))");
  const beforeMove = await positions();
  const pairStart = await rect('video-s01');
  const dragX = pairStart.x + 50, dragY = pairStart.y + 6;
  const scale = await evaluate("new DOMMatrix(getComputedStyle(document.querySelector('.tf-canvas-world')).transform).a");
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragX, y: dragY, button: 'left', buttons: 1, clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragX + 60, y: dragY + 35, buttons: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragX + 60, y: dragY + 35, button: 'left', buttons: 0, clickCount: 1 });
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.nodes.filter(n=>['image-s01','video-s01'].includes(n.id)).every(n=>Number.isFinite(n.x)))");
  const afterMove = await positions();
  const savedMove = await project();
  for (const id of Object.keys(beforeMove)) {
    if (['image-s01', 'video-s01'].includes(id)) {
      assert.ok(Math.abs(afterMove[id].x - beforeMove[id].x - 60 / scale) < 0.02);
      assert.ok(Math.abs(afterMove[id].y - beforeMove[id].y - 35 / scale) < 0.02);
      const saved = savedMove.nodes.find(n => n.id === id);
      assert.ok(Math.abs(saved.x - afterMove[id].x) < 0.02);
      assert.ok(Math.abs(saved.y - afterMove[id].y) < 0.02);
    } else assert.deepEqual(afterMove[id], beforeMove[id]);
  }
  assert.equal(await evaluate("document.querySelectorAll('.tf-node-selected').length"), 2);
  await key('z', 2);
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.nodes.every(n=>!('x' in n)))");
  assert.deepEqual(await positions(), beforeMove);
  await click('image-s01'); await click('video-s01', 8);
  await wait("document.querySelectorAll('.tf-node-selected').length === 2");
  await key('g', 2);
  await wait("document.querySelectorAll('.tf-canvas-group').length === 1");
  await key('g', 10);
  await wait("document.querySelectorAll('.tf-canvas-group').length === 0");
  await key('c', 2); await key('v', 2);
  await wait("document.querySelectorAll('.tf-node').length === 14");
  assert.equal((await project()).episodes[0].scenes.length, 4);
  await key('z', 2);
  await wait("document.querySelectorAll('.tf-node').length === 12");
  // Regenerate deleted media through the actual one-click button.
  const beforeRegenerate = await project();
  await click('image-s01'); await click('video-s01', 8);
  await key('Delete');
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>!p.nodes.some(n=>n.sceneId==='s01'))");
  assert.deepEqual((await project()).episodes[0].scenes.map(scene => scene.id), beforeRegenerate.episodes[0].scenes.map(scene => scene.id));
  await evaluate("document.querySelector('#run-button').click()");
  await wait("fetch('/api/projects/demo').then(r=>r.json()).then(p=>p.job.status==='done' && p.nodes.filter(n=>n.sceneId==='s01').length===2 && p.nodes.filter(n=>n.sceneId==='s01').every(n=>n.status==='done'))");
  await wait("document.querySelectorAll('.tf-node').length === 12");
  assert.deepEqual((await project()).episodes[0].scenes.map(scene => scene.id), beforeRegenerate.episodes[0].scenes.map(scene => scene.id));
  await key('?');
  await wait("document.querySelector('#dialog').open && document.querySelector('#dialog').textContent.includes('快捷键')");
  await evaluate("document.querySelector('#dialog').close(); localStorage.setItem('taleframe.project', 'feedback')");
  await call('Page.reload');
  await wait("document.querySelector('[data-node-id=review]') !== null");
  await click('review');
  await wait("document.querySelector('[data-action=feedback-script]') !== null");
  await evaluate("document.querySelector('[data-action=feedback-script]').click()");
  await wait("document.querySelector('#script-workspace').open && !document.querySelector('#script-chat').hidden");
  assert.ok(await evaluate("document.querySelector('.script-compose textarea').value.includes('补清动作起点及移动过程')"));
  assert.equal(await evaluate("fetch('/api/projects/feedback').then(r=>r.json()).then(p=>p.script)"), roommateCase.script);
  assert.deepEqual(modelCalls, [], '仅带入反馈时不自动改写剧本');
  await evaluate("document.querySelector('[data-script-action=close]').click(); document.querySelector('[data-action=repair-planning]').click()");
  await wait("fetch('/api/projects/feedback').then(r=>r.json()).then(p=>p.job.status==='done' && p.planning.status==='passed')");
  assert.deepEqual(modelCalls, ['storyboard', 'review']);
  assert.equal(await evaluate("fetch('/api/projects/feedback').then(r=>r.json()).then(p=>p.script)"), roommateCase.script);
  assert.deepEqual(errors, []);
});
