import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteJson } from '../server/storage.mjs';

test('瞬时 Windows 占用只重试原子替换，旧文件在成功前始终可读', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'taleframe-storage-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const filename = path.join(folder, 'state.json');
  await fs.writeFile(filename, '{"value":"old"}');
  let attempts = 0, writes = 0;
  await atomicWriteJson(filename, { value: 'new' }, { sleep: async () => {}, fs: { ...fs,
    writeFile: async (...args) => { writes++; return fs.writeFile(...args); },
    rename: async (...args) => {
      attempts++;
      if (attempts <= 2) {
        assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).value, 'old');
        throw Object.assign(new Error('busy'), { code: 'EPERM' });
      }
      return fs.rename(...args);
    },
  } });
  assert.equal(attempts, 3); assert.equal(writes, 1);
  assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).value, 'new');
  assert.deepEqual(await fs.readdir(folder), ['state.json']);
});

test('永久保存失败保留原文件，不删除旧数据或留下临时文件', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'taleframe-storage-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const filename = path.join(folder, 'state.json');
  await fs.writeFile(filename, '{"value":"old"}');
  await assert.rejects(atomicWriteJson(filename, { value: 'new' }, { sleep: async () => {}, fs: { ...fs,
    rename: async () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); },
  } }), /permission denied/);
  assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).value, 'old');
  assert.deepEqual(await fs.readdir(folder), ['state.json']);
});
