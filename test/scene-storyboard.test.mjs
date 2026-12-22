import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSceneStoryboard, storyboardUnits, sceneSpeechUnits } from '../server/scene-storyboard.mjs';
import { PlanningOutputError } from '../server/planning.mjs';
import { trainCase } from './fixtures/planning-cases.mjs';

function twoScenes() {
  const state = structuredClone({ adaptation: trainCase.adaptation, performance: trainCase.performance });
  const scene = structuredClone(state.adaptation.scenes[0]);
  scene.id = 'station2'; scene.events[0].id = 'arrival2';
  const performance = structuredClone(state.performance.scenes[0]);
  performance.sceneId = scene.id; performance.beats[0].id = 'beat2'; performance.beats[0].eventIds = ['arrival2'];
  state.adaptation.scenes.push(scene); state.performance.scenes.push(performance);
  return state;
}
function wire(context, extras = {}) {
  const shots = context.beats.map(beat => {
    const shot = structuredClone(trainCase.storyboard.episodes[0].scenes[0]);
    shot.duration = 2; shot.shot.beatIds = [beat.id];
    delete shot.shot.dramaticSceneId; delete shot.shot.locationId; delete shot.shot.timeId;
    return shot;
  });
  return { ...(!context.registry && { style: trainCase.storyboard.style, visualAssets: [] }), shots, ...extras };
}
const run = (state, complete, update = async () => {}) => generateSceneStoryboard({ state, complete, update, input: { title: '任意剧本', aspect: '16:9' }, prompt: '按场景创作', provider: 'fixture', model: 'text' });

test('逐场请求不包含整剧分镜或原文，程序绑定集次、场景归属与镜号', async () => {
  const state = twoScenes(), calls = [], saves = [];
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.sceneId);
    assert.equal(context.source, undefined);
    assert.equal(context.storyboard, undefined);
    assert.equal(context.adaptation.scenes.length, 1);
    assert.equal(context.scene.events.length, 1);
    if (context.sceneId === 'station2') { assert.ok(context.registry); assert.ok(context.previousEndState); }
    return wire(context);
  }, async () => saves.push(structuredClone(state.storyboardProgress)));
  assert.deepEqual(calls, ['station', 'station2']);
  assert.deepEqual(result.episodes[0].scenes.map(scene => scene.shot.dramaticSceneId), calls);
  assert.deepEqual(result.episodes[0].scenes.map(scene => scene.shot.number), ['1-1', '1-2']);
  assert.equal(result.episodes[0].actionGroups.length, 2);
  assert.ok(saves.some(progress => progress.completed === 1));
});

test('单场失败只重做该场，序列化断点后继续不重付已完成场景', async () => {
  let state = twoScenes(); const calls = [];
  await assert.rejects(run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.sceneId);
    if (context.sceneId === 'station2') throw new PlanningOutputError('storyboard', '无效 JSON', 'broken', 'invalid_json');
    return wire(context);
  }), error => error.sceneRetryExhausted);
  assert.equal(state.storyboardProgress.completed, 1);
  assert.equal(state.rejectedOutput.sceneId, 'station2');
  state = JSON.parse(JSON.stringify(state));
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.sceneId); return wire(context);
  });
  assert.equal(calls.filter(id => id === 'station').length, 1);
  assert.equal(calls.filter(id => id === 'station2').length, 4);
  assert.equal(result.episodes[0].scenes.length, 2);
});

test('长场景按节拍分批，组装后覆盖全部事件且保持单一动作组', async () => {
  const state = structuredClone({ adaptation: trainCase.adaptation, performance: trainCase.performance });
  const event = state.adaptation.scenes[0].events[0], beat = state.performance.scenes[0].beats[0];
  state.adaptation.scenes[0].events = Array.from({ length: 9 }, (_, i) => ({ ...event, id: `event_${i}` }));
  state.performance.scenes[0].beats = Array.from({ length: 9 }, (_, i) => ({ ...beat, id: `beat_${i}`, eventIds: [`event_${i}`], duration: 1 }));
  state.adaptation.openingHooks[0].eventIds = ['event_0'];
  assert.deepEqual(storyboardUnits(state.adaptation, state.performance).map(unit => unit.beats.length), [4, 4, 1]);
  const calls = [];
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); calls.push(context.part); return wire(context);
  });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.equal(result.episodes[0].scenes.length, 9);
  assert.equal(result.episodes[0].actionGroups.length, 1);
});

test('依赖变更使断点失效，跨场素材同 ID 冲突不能静默覆盖', async () => {
  const state = twoScenes();
  const location = { id: 'platform', kind: 'location', name: '站台', description: '雨夜空站台' };
  await assert.rejects(run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content);
    return wire(context, context.registry ? { newAssets: [{ ...location, description: '互相冲突的场景' }] } : { visualAssets: [location] });
  }), /设定冲突/);
  assert.equal(state.storyboardProgress.completed, 1);
  assert.equal(state.storyboardProgress.registry.visualAssets[0].description, location.description);
  state.adaptation.creativeBrief.centralConflict += ' 新要求';
  let first = false;
  await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content);
    if (context.sceneId === 'station') { first = true; assert.equal(context.registry, undefined); }
    return wire(context);
  });
  assert.ok(first);
});

test('扁平镜头由程序绑定完整原对白、说话人和素材引用，不让模型重复抄写', async () => {
  const state = structuredClone({ adaptation: trainCase.adaptation, performance: trainCase.performance });
  state.adaptation.characters = [{ id: 'a', name: '来客' }];
  const event = state.adaptation.scenes[0].events[0];
  event.kind = 'dialogue'; event.speakerId = 'a'; event.text = '这趟车昨晚已经停运了，怎么还会有人叫我上车？';
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content);
    const speech = context.speechUnits[0];
    assert.equal(speech.text, event.text);
    const legacy = wire(context).shots[0];
    const { shot, visualAssetIds, ...fields } = legacy;
    return { style: '写实', visualAssets: [{ id: 'a', kind: 'character', name: '来客', description: '年轻男性，深色雨衣' }], shots: [{ ...fields, ...shot, duration: 8, visibleCharacterIds: ['a'], assetIds: [], speech: [{ speechId: speech.speechId, delivery: 'onscreen', start: 0, end: 7 }] }] };
  });
  const speech = result.episodes[0].scenes[0].shot.speech[0];
  assert.equal(speech.text, event.text);
  assert.equal(speech.speakerId, 'a');
  assert.equal(speech.eventId, event.id);
  assert.deepEqual(result.episodes[0].scenes[0].visualAssetIds, ['a']);
  const long = sceneSpeechUnits([{ ...event, text: '保留完整原话😀'.repeat(30) }]);
  assert.equal(long.map(part => part.text).join(''), '保留完整原话😀'.repeat(30));
  assert.ok(long.every(part => [...part.text].length <= 40));
});

test('镜头引用缺少的静态素材时单独生成依赖，不重做镜头', async () => {
  const state = twoScenes(); const tasks = [];
  const result = await run(state, async (_stage, _system, content) => {
    const context = JSON.parse(content); tasks.push(context.storyboardTask);
    if (context.storyboardTask === 'assets') {
      assert.deepEqual(context.missingIds, ['platform']);
      return { visualAssets: [{ id: 'platform', kind: 'location', name: '站台', description: '雨夜空站台' }] };
    }
    const value = wire(context);
    value.shots[0].visualAssetIds = ['platform'];
    return value;
  });
  assert.deepEqual(tasks, ['scene', 'assets', 'scene']);
  assert.equal(result.visualAssets.length, 1);
});
