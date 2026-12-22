import test from 'node:test';
import assert from 'node:assert/strict';
import { applyArtifactPatches } from '../server/json-patch.mjs';

test('字段修订保留其余产物，支持数组及 JSON Pointer 转义', () => {
  const original = { scenes: [{ text: '原对白', refs: ['a'] }], 'a/b': { '~key': true } };
  const result = applyArtifactPatches(original, [
    { op: 'add', path: '/scenes/0/refs/-', value: 'b' },
    { op: 'replace', path: '/a~1b/~0key', value: false },
    { op: 'remove', path: '/scenes/0/refs/0' },
  ]);
  assert.equal(result.scenes[0].text, original.scenes[0].text);
  assert.deepEqual(result.scenes[0].refs, ['b']);
  assert.equal(result['a/b']['~key'], false);
  assert.deepEqual(original.scenes[0].refs, ['a']);
});

test('错误补丁不部分写入原产物，不接受继承属性、越界索引或不完整路径', () => {
  const original = { values: [1], text: '原文' };
  for (const patch of [
    { op: 'replace', path: '/missing', value: 2 },
    { op: 'add', path: '/values/2', value: 2 },
    { op: 'add', path: '/values/01', value: 2 },
    { op: 'remove', path: '/text/a' },
    { op: 'replace', path: '/text' },
    { op: 'replace', path: '', value: {} },
    { op: 'add', path: '/constructor/prototype/polluted', value: true },
    { op: 'add', path: '/__proto__', value: {} },
    { op: 'add', path: '/bad~2key', value: {} },
  ]) {
    assert.throws(() => applyArtifactPatches(original, [{ op: 'replace', path: '/text', value: '先修改' }, patch]));
    assert.equal(original.text, '原文');
    assert.deepEqual(original.values, [1]);
  }
  assert.equal({}.polluted, undefined);
});

test('重复删除造成越界时报告准确操作，整个补丁回滚', () => {
  const original = { reveals: ['truth'] };
  assert.throws(() => applyArtifactPatches(original, [
    { op: 'remove', path: '/reveals/0' },
    { op: 'remove', path: '/reveals/0' },
    { op: 'replace', path: '/reveals', value: [] },
  ]), /patches\[1\] \/reveals\/0.*越界/);
  assert.deepEqual(original.reveals, ['truth']);
});
