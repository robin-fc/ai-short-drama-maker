import { spawn, execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

export function comfyBase(value = process.env.COMFYUI_BASE_URL || 'http://127.0.0.1:8188') {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('COMFYUI_BASE_URL 必须是本机 ComfyUI 的 HTTP 根地址，例如 http://127.0.0.1:8188。');
  }
  return url.origin;
}

async function probe(base) {
  try {
    const response = await fetch(`${base}/system_stats`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    const stats = response.ok && await response.json();
    if (!stats?.system || !Array.isArray(stats.devices)) return { running: false, busy: false };
    try {
      const queueResponse = await fetch(`${base}/queue`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
      if (!queueResponse.ok) return { running: true, busy: true };
      const queue = await queueResponse.json();
      return { running: true, busy: !Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending)
        || queue.queue_running.length + queue.queue_pending.length > 0 };
    } catch { return { running: true, busy: true }; }
  } catch { return { running: false, busy: false }; }
}

async function launch(home, base) {
  const directory = path.resolve(home);
  const python = path.join(directory, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const main = path.join(directory, 'main.py');
  try { await Promise.all([access(python), access(main)]); }
  catch { throw new Error('COMFYUI_HOME 中未找到 main.py 或 .venv Python，请检查本地 ComfyUI 安装目录。'); }
  const logs = path.join(directory, 'user');
  const temp = path.join(directory, 'temp');
  await Promise.all([mkdir(logs, { recursive: true }), mkdir(temp, { recursive: true })]);
  const url = new URL(base);
  const fd = openSync(path.join(logs, 'taleframe-service.log'), 'a');
  let child;
  try {
    child = spawn(python, ['-u', main, '--listen', url.hostname.replace(/^\[|\]$/g, ''), '--port', url.port || '80',
      '--offline', '--disable-all-custom-nodes', '--whitelist-custom-nodes', 'ComfyUI-GGUF', '--disable-auto-launch', '--log-stdout'], {
      cwd: directory, windowsHide: true, stdio: ['ignore', fd, fd],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTHONIOENCODING: 'utf-8', TEMP: temp, TMP: temp },
    });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    return child;
  } finally { closeSync(fd); }
}

async function terminate(child) {
  if (child.exitCode !== null || child.signalCode) return;
  // Windows venv's python.exe launches another Python process. Stop only our tree.
  if (process.platform === 'win32') await promisify(execFile)('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(5000).then(() => {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    })]);
  }
}

export function createComfyService({ getBase = comfyBase, getHome = () => process.env.COMFYUI_HOME?.trim(),
  check = probe, startProcess = launch, stopProcess = terminate, sleep = delay, startupTimeout = 60_000 } = {}) {
  let child, starting, stopping;
  const owned = () => Boolean(child && child.exitCode === null && !child.signalCode);
  async function status() {
    const url = getBase();
    return { ...await check(url), managed: owned(), canStart: Boolean(getHome()), url };
  }
  function start() {
    if (starting) return starting;
    starting = (async () => {
      if (stopping) await stopping;
      const current = await status();
      if (current.running) return current;
      const home = getHome();
      if (!home) throw new Error('本地 ComfyUI 未运行。请先启动 ComfyUI，或在 .env 配置 COMFYUI_HOME 后重启 TaleFrame，以便自动启动。');
      if (!owned()) {
        child = await startProcess(home, current.url);
        const launched = child;
        child.once('exit', () => { if (child === launched) child = undefined; });
      }
      const deadline = Date.now() + startupTimeout;
      while (Date.now() < deadline) {
        const ready = await status();
        if (ready.running) return ready;
        if (!owned()) throw new Error('ComfyUI 启动失败，请查看安装目录 user/taleframe-service.log。');
        await sleep(1000);
      }
      await stop({ force: true });
      throw new Error('ComfyUI 启动超时，请查看安装目录 user/taleframe-service.log。');
    })().finally(() => { starting = undefined; });
    return starting;
  }
  function stop({ force = false } = {}) {
    if (stopping) return stopping;
    stopping = (async () => {
      if (!owned()) {
        if (force) return;
        const current = await status();
        if (current.running) throw new Error('ComfyUI 是手动启动的，请在其启动窗口按 Ctrl+C 关闭。');
        return current;
      }
      if (!force && (await status()).busy) throw new Error('ComfyUI 仍有运行中或排队的任务，请等待生成结束后再关闭。');
      const target = child;
      await stopProcess(target);
      if (child === target) child = undefined;
      if (!force) return status();
    })().finally(() => { stopping = undefined; });
    return stopping;
  }
  return { status, start, ensure: start, stop, close: async () => {
    if (starting) await starting.catch(() => {});
    return stop({ force: true });
  } };
}

export const localComfy = createComfyService();
