import assert from 'node:assert/strict';
import test from 'node:test';
import { planScreenplay, planningFingerprint, verifySemanticReview, PlanningValidationError } from '../server/planning.mjs';
import { quietCase, trainCase, passingReview } from './fixtures/planning-cases.mjs';

const issue = { severity: 'error', stage: 'storyboard', code: 'continuity', message: '需要复核的连续性意见', evidence: '相邻镜头状态' };
const context = { source: '来客等待后走向出口。', directorNotes: '全程实时连续。', storyboard: { before: '来客站在柜台前。', after: '来客准备向出口迈步。' } };
const references = [
  { path: ['storyboard', 'before'], quote: context.storyboard.before },
  { path: ['storyboard', 'after'], quote: context.storyboard.after },
];
const verification = (verdict, refs = []) => ({ summary: '完成独立证据复核', decisions: [{ index: 0, verdict, reason: '基于产物证据判断，不推断未写出的距离或路径。', references: refs }] });

test('每条拟阻断意见均需独立判断，确认错误需有两个不同字段的真实引文', () => {
  const review = { summary: '初审', issues: [issue] };
  assert.equal(verifySemanticReview(review, verification('confirmed', references), context).issues[0].severity, 'error');
  for (const mutate of [
    value => { value.decisions = []; },
    value => { value.decisions.push(value.decisions[0]); },
    value => { value.decisions[0].index = 2; },
    value => { value.decisions[0].references = []; },
    value => { value.decisions[0].references[1] = value.decisions[0].references[0]; },
    value => { value.decisions[0].references[1].quote = '产物从未出现的引文'; },
    value => { value.decisions[0].references[1].path = ['findings', 0, 'issue']; },
    value => { value.decisions[0].references[1].path = ['storyboard', '__proto__']; },
  ]) {
    const value = structuredClone(verification('confirmed', references));
    mutate(value);
    assert.throws(() => verifySemanticReview(review, value, context), /可核对的原文证据/);
  }
});

test('缺少交代保留为建议，误判移除；原始意见及复核理由始终保留', () => {
  const review = { summary: '初审', issues: [issue, { ...issue, severity: 'warning', code: 'style', message: '原有建议' }] };
  const warned = verifySemanticReview(review, verification('downgrade'), context);
  assert.deepEqual(warned.issues.map(value => value.severity), ['warning', 'warning']);
  assert.equal(warned.issues[0].message, verification('downgrade').decisions[0].reason);
  const dismissed = verifySemanticReview(review, verification('dismiss'), context);
  assert.deepEqual(dismissed.issues.map(value => value.code), ['style']);
  assert.deepEqual(dismissed.verification.originalReview, review);
  assert.equal(review.issues[0].severity, 'error', '不修改初审记录');
});

test('不同题材均走相同复核协议，原有审查意见不作为新一轮审查的事实', async () => {
  for (const fixture of [trainCase, quietCase]) for (const verdict of ['confirmed', 'downgrade', 'dismiss']) {
    const input = { script: fixture.script, title: '通用连续性案例', aspect: '16:9', directorNotes: fixture.directorNotes || '', planningTarget: 'review' };
    input.planning = { fingerprint: planningFingerprint(input), ...structuredClone({ adaptation: fixture.adaptation, performance: fixture.performance, storyboard: fixture.storyboard }), feedback: [issue] };
    const calls = [];
    const execute = () => planScreenplay({ input, provider: 'fixture', model: 'text', prompt: '审查产物', complete: async (stage, _system, content) => {
      calls.push(stage);
      const data = JSON.parse(content);
      if (stage === 'review') {
        assert.deepEqual(data.revisionFeedback, []);
        return { ...passingReview, issues: [issue] };
      }
      assert.equal(stage, 'verification');
      assert.equal(data.revisionFeedback, undefined);
      assert.equal(data.findings[0].issue.code, 'continuity');
      return verification(verdict, verdict === 'confirmed' ? [
        { path: ['source'], quote: fixture.script },
        { path: ['storyboard', 'episodes', 0, 'scenes', 0, 'imagePrompt'], quote: fixture.storyboard.episodes[0].scenes[0].imagePrompt },
      ] : []);
    } });
    if (verdict === 'confirmed') {
      await assert.rejects(execute, PlanningValidationError);
      assert.equal(input.planning.status, 'rejected');
      assert.equal(input.planning.repairFrom, 'storyboard');
    } else {
      const output = await execute();
      assert.equal(output.planning.status, 'passed');
      assert.equal(output.planning.review.issues.length, verdict === 'dismiss' ? 0 : 1);
    }
    assert.deepEqual(calls, ['review', 'verification']);
  }
});

test('复核伪造引用时保持阻断并报告复核格式错误，不以建议兜底放行', async () => {
  const input = { script: trainCase.script, title: '独立案例', aspect: '16:9', directorNotes: '', planningTarget: 'review' };
  input.planning = { fingerprint: planningFingerprint(input), ...structuredClone({ adaptation: trainCase.adaptation, performance: trainCase.performance, storyboard: trainCase.storyboard }) };
  const calls = [];
  await assert.rejects(planScreenplay({ input, provider: 'fixture', model: 'text', complete: async stage => {
    calls.push(stage);
    return stage === 'review' ? { ...passingReview, issues: [issue] } : verification('confirmed', [{ path: ['source'], quote: '不存在的原文' }]);
  } }), /可核对的原文证据/);
  assert.deepEqual(calls, ['review', 'verification', 'review', 'verification']);
  assert.equal(input.planning.status, 'rejected');
  assert.equal(input.planning.feedback[0].code, 'invalid_verification');
  assert.equal(input.planning.repairFrom, 'review');
});

test('复核不能用数字与字符串索引把同一字段伪装成两个证据', () => {
  const data = { source: '独立文本', storyboard: { items: ['同一状态'] } };
  const decision = verification('confirmed', [
    { path: ['storyboard', 'items', 0], quote: '同一状态' },
    { path: ['storyboard', 'items', '0'], quote: '同一状态' },
  ]);
  assert.throws(() => verifySemanticReview({ summary: '初审', issues: [issue] }, decision, data), /可核对的原文证据/);
});

test('排除模型意见不能绕过程序发现的时长、声音和引用错误', async () => {
  const input = { script: trainCase.script, title: '程序校验门禁', aspect: '16:9', directorNotes: '', planningTarget: 'review' };
  input.planning = { fingerprint: planningFingerprint(input), ...structuredClone({ adaptation: trainCase.adaptation, performance: trainCase.performance, storyboard: trainCase.storyboard }) };
  input.planning.storyboard.episodes[0].scenes[0].duration = 0;
  await assert.rejects(planScreenplay({ input, provider: 'fixture', model: 'text', complete: async stage => stage === 'review'
    ? { ...passingReview, issues: [issue] } : verification('dismiss') }), error => error instanceof PlanningValidationError && error.issues.some(issue => issue.code === 'incomplete_shot'));
  assert.equal(input.planning.status, 'rejected');
  assert.equal(input.planning.repairFrom, 'storyboard');
});
