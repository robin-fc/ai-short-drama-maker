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

test('同一段并行表演可把动作和对白合为一个节拍，不因逐事件串行累计误报开场超时', async () => {
  const state = { adaptation: structuredClone(trainCase.adaptation) };
  state.adaptation.characters = [{ id: 'announcer', name: '广播员' }];
  state.adaptation.scenes[0].events.push({ id: 'announcement', kind: 'voiceover', speakerId: 'announcer', text: '列车即将进站。' });
  state.adaptation.openingHooks[0].eventIds.push('announcement');
  const result = await run(state, async (_stage, system) => {
    assert.match(system, /一个节拍可包含相邻的多条事件/);
    return { beats: [{ eventIds: ['arrival', 'announcement'], motivation: '广播与列车一起提示到站', action: '列车进站时响起广播',
      reaction: '广播回荡在站台', focus: '驶来的列车', duration: 6 }] };
  });
  assert.equal(result.scenes[0].beats.length, 1);
  assert.deepEqual(result.scenes[0].beats[0].eventIds, ['arrival', 'announcement']);
  assert.equal(result.scenes[0].beats[0].duration, 6);
});

test('多事件节拍不能遗漏、重复、伪造或打乱事件', async () => {
  for (const ids of [['arrival'], ['arrival', 'arrival'], ['arrival', 'invented'], ['announcement', 'arrival']]) {
    const state = { adaptation: structuredClone(trainCase.adaptation) };
    state.adaptation.scenes[0].events.push({ id: 'announcement', kind: 'action', text: '站台指示灯亮起' });
    await assert.rejects(run(state, async () => ({ beats: [{ ...beatFor({ id: 'ignored' }), eventIds: ids }] })),
      error => error.issues.some(issue => issue.message.includes('覆盖全部输入事件')));
  }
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

test('真实开场超过十秒仍完成表演，不靠压低时长放行', async () => {
  const state = { adaptation: structuredClone(trainCase.adaptation) };
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); return { beats: context.scene.events.map(event => ({ ...beatFor(event), duration: 11 })) };
  });
  assert.equal(result.scenes[0].beats[0].duration, 11);
  assert.equal(state.rejectedOutput, undefined);
  assert.equal(state.performanceProgress.completed, 1);
});

test('开场超过十秒继续后续场景，各场只调用一次', async () => {
  const state = { adaptation: structuredClone(trainCase.adaptation) };
  const second = structuredClone(state.adaptation.scenes[0]);
  second.id = 'later'; second.events[0].id = 'later_event';
  state.adaptation.scenes.push(second);
  const calls = [];
  await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.sceneId);
    return { beats: context.scene.events.map(event => ({ ...beatFor(event), duration: 11 })) };
  });
  assert.deepEqual(calls, ['station', 'later']);
  assert.equal(state.performanceProgress.completed, 2);
});

test('跨场开场累计真实时长，不把尚未生成的后续钩子事件误判为缺失', async () => {
  for (const duration of [4, 6]) {
    const state = { adaptation: structuredClone(trainCase.adaptation) };
    const second = structuredClone(state.adaptation.scenes[0]);
    second.id = 'later'; second.events[0].id = 'later_event';
    state.adaptation.scenes.push(second);
    state.adaptation.openingHooks[0].eventIds.push('later_event');
    const calls = [];
    const result = run(state, async (_stage, _system, content) => {
      const context = JSON.parse(content); calls.push(context.sceneId);
      return { beats: context.scene.events.map(event => ({ ...beatFor(event), duration })) };
    });
    assert.equal((await result).scenes.length, 2);
    assert.deepEqual(calls, ['station', 'later']);
  }
});
