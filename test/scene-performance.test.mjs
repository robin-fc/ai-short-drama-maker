import test from 'node:test';
import assert from 'node:assert/strict';
import { generateScenePerformance } from '../server/scene-performance.mjs';
import { trainCase } from './fixtures/planning-cases.mjs';

const run = (state, complete) => generateScenePerformance({ state, input: {}, prompt: '表演要求', provider: 'fixture', model: 'text', complete, update: async () => {} });
const beatFor = event => ({ eventId: event.id, motivation: '观察变化', action: '列车缓慢进站', reaction: '环境随之变化', focus: '车门', duration: 2 });

test('表演按单场输入，程序绑定事件顺序与节拍 ID，不交给模型维护整剧列表', async () => {
  const state = { adaptation: structuredClone(trainCase.adaptation) };
  state.adaptation.scenes[0].events.push({ ...state.adaptation.scenes[0].events[0], id: 'arrival2' });
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content);
    assert.equal(context.source, undefined);
    assert.equal(context.sceneId, 'station');
    return { beats: context.scene.events.map(beatFor).reverse() };
  });
  assert.deepEqual(result.scenes[0].beats.map(beat => beat.eventIds), [['arrival'], ['arrival2']]);
  assert.deepEqual(result.scenes[0].beats.map(beat => beat.id), ['beat_station_1', 'beat_station_2']);
});

test('表演漏事件不能通过，失败断点仅重跑当前场景', async () => {
  let state = { adaptation: structuredClone(trainCase.adaptation) };
  const second = structuredClone(state.adaptation.scenes[0]); second.id = 'station2'; second.events[0].id = 'arrival2';
  state.adaptation.scenes.push(second);
  const calls = [];
  await assert.rejects(run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.sceneId);
    return { beats: context.sceneId === 'station2' ? [] : context.scene.events.map(beatFor) };
  }));
  assert.equal(state.performanceProgress.completed, 1);
  state = JSON.parse(JSON.stringify(state));
  await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.sceneId); return { beats: context.scene.events.map(beatFor) };
  });
  assert.equal(calls.filter(id => id === 'station').length, 1);
  assert.equal(calls.filter(id => id === 'station2').length, 4);
});

test('真实开场超时返回改编重写，不通过虚报节拍时长放行', async () => {
  const state = { adaptation: structuredClone(trainCase.adaptation) };
  await assert.rejects(run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); return { beats: context.scene.events.map(event => ({ ...beatFor(event), duration: 11 })) };
  }), error => error.issues[0].stage === 'adaptation' && error.issues[0].code === 'opening_hook_needs_rewrite');
  assert.equal(state.rejectedOutput.stage, 'adaptation');
  assert.equal(state.performanceProgress.completed, 0);
});
