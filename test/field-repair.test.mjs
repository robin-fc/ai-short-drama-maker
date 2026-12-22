import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldRepairTargets, applyFieldUpdates } from '../server/field-repair.mjs';

test('程序合并同一字段的错误并定位，模型仅提供 ID 与最终值', () => {
  const base = { scenes: [{ refs: ['a'], text: '保留剧情' }] };
  const targets = fieldRepairTargets(base, [
    { evidence: '/scenes/0/refs', code: 'missing' },
    { evidence: '/scenes/0/refs', code: 'visibility' },
  ]);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].issues.length, 2);
  const result = applyFieldUpdates(base, targets, [{ targetId: 'field_1', value: ['a', 'b'] }]);
  assert.deepEqual(result.scenes[0].refs, ['a', 'b']);
  assert.equal(result.scenes[0].text, base.scenes[0].text);
  assert.deepEqual(base.scenes[0].refs, ['a']);
});

test('不猜测无法定位的字段，未知目标、重复目标和类型错误均不应用', () => {
  const base = { refs: ['a'], text: '原文' };
  assert.deepEqual(fieldRepairTargets(base, [{ evidence: '镜头一' }]), []);
  const targets = fieldRepairTargets(base, [{ evidence: '/refs' }, { evidence: '/text' }]);
  for (const updates of [
    [{ targetId: 'field_1', value: [] }],
    [{ targetId: 'field_1', value: [] }, { targetId: 'field_1', value: [] }],
    [{ targetId: 'field_1', value: '错误类型' }, { targetId: 'field_2', value: '改稿' }],
    [{ targetId: 'field_1', value: [] }, { targetId: 'guessed', value: '改稿' }],
  ]) {
    assert.throws(() => applyFieldUpdates(base, targets, updates));
    assert.deepEqual(base, { refs: ['a'], text: '原文' });
  }
});
