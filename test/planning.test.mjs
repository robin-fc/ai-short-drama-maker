import assert from 'node:assert/strict';
import test from 'node:test';
import { planScreenplay, validatePlanning, parseSemanticReview, PlanningValidationError, normalizeStoryboard, validateOpeningTiming } from '../server/planning.mjs';
import { changesSpaceTime, performanceConstraint, shotPrompts, speechText } from '../server/storyboard.mjs';
import { roommateCase, trainCase, quietCase, passingReview, confirmedVerification } from './fixtures/planning-cases.mjs';

const fixtureInput = fixture => ({ script: fixture.script, directorNotes: fixture.directorNotes || '', title: '验证项目', aspect: '9:16' });
const run = (fixture, options = {}) => {
  const complete = options.complete || (async stage => structuredClone(stage === 'review' ? passingReview : fixture[stage]));
  return planScreenplay({ input: fixtureInput(fixture), provider: 'fixture', model: 'text-model', prompt: '保留叙事意图', ...options,
    complete: (stage, system, content) => stage === 'verification' ? confirmedVerification(content) : complete(stage, system, content) });
};

test('自由素材在改编时才结构化，不输出原文索引并允许新增合理事件', async () => {
  for (const script of ['雨夜，一列停运的车又来了', '人物：未知。梗概：列车到站。\n梗概：列车到站。\n99）正文（未完成）']) {
    const input = { ...fixtureInput(trainCase), script };
    const seen = [];
    const output = await run(trainCase, { input, complete: async (stage, system, content) => {
      const context = JSON.parse(content);
      seen.push(stage);
      if (!['storyboard', 'performance'].includes(stage)) assert.equal(context.source, script);
      else { assert.equal(context.source, undefined); assert.equal(context.sceneId, 'station'); }
      assert.equal(context.sourceDocument, undefined);
      if (stage === 'adaptation') {
        assert.match(system, /丰富冲突/);
        assert.match(system, /每集前 10 秒/);
      } else if (!['storyboard', 'performance'].includes(stage)) assert.equal(context.adaptation.creativeBrief.premise, trainCase.adaptation.creativeBrief.premise);
      return structuredClone(stage === 'review' ? passingReview : trainCase[stage]);
    } });
    assert.equal(output.planning.status, 'passed');
    assert.equal(output.planning.version, 2);
    assert.equal(input.script, script);
    assert.equal(output.planning.adaptation.sourceUnits, undefined);
    assert.equal(output.planning.adaptation.scenes[0].events[0].sourceUnitIds, undefined);
    assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review']);
  }
});

test('创作纲领、每集真实开场事件和叙事承诺构成新改编契约', () => {
  for (const [code, mutate] of [
    ['invalid_creative_brief', v => { delete v.adaptation.creativeBrief; }],
    ['invalid_creative_brief', v => { v.adaptation.creativeBrief.retainedElements = []; }],
    ['missing_opening_hook', v => { v.adaptation.openingHooks = []; }],
    ['invalid_opening_hook', v => { v.adaptation.openingHooks[0].eventIds = ['invented']; }],
    ['invalid_opening_hook', v => { v.adaptation.openingHooks[0].promise = ''; }],
    ['invalid_opening_hook', v => { v.adaptation.openingHooks[0].eventIds = ['e1']; }],
  ]) {
    const value = structuredClone(roommateCase); mutate(value);
    assert.ok(validatePlanning(value).some(issue => issue.code === code), code);
  }
});

test('开场十秒只作节奏建议，节拍和分镜超时均不阻断，跨集分别计时', () => {
  const slowBeat = structuredClone(roommateCase);
  slowBeat.performance.scenes[0].beats[0].duration = 8;
  assert.deepEqual(validatePlanning(slowBeat), []);
  assert.ok(validateOpeningTiming(slowBeat).some(issue => issue.stage === 'performance' && issue.severity === 'warning'));
  const slowShot = structuredClone(roommateCase);
  slowShot.storyboard.episodes[0].scenes[0].duration = 8;
  assert.deepEqual(validatePlanning(slowShot), []);
  assert.ok(validateOpeningTiming(slowShot).some(issue => issue.stage === 'storyboard' && issue.severity === 'warning'));
  const multi = structuredClone(trainCase);
  const second = structuredClone(trainCase);
  second.adaptation.scenes[0].id = 'station2'; second.adaptation.scenes[0].episode = '第二集';
  second.adaptation.scenes[0].events[0].id = 'arrival2';
  second.performance.scenes[0].sceneId = 'station2'; second.performance.scenes[0].beats[0].id = 'beat2'; second.performance.scenes[0].beats[0].eventIds = ['arrival2'];
  second.storyboard.episodes[0].title = '第二集';
  const shot = second.storyboard.episodes[0].scenes[0].shot;
  shot.dramaticSceneId = 'station2'; shot.beatIds = ['beat2'];
  multi.adaptation.scenes.push(...second.adaptation.scenes);
  multi.adaptation.openingHooks.push({ episode: '第二集', eventIds: ['arrival2'], promise: '再次抵达的新变化' });
  multi.performance.scenes.push(...second.performance.scenes);
  multi.storyboard.episodes.push(...second.storyboard.episodes);
  assert.deepEqual(validatePlanning(multi), []);
  multi.storyboard.episodes[1].scenes[0].duration = 11;
  assert.deepEqual(validatePlanning(multi), []);
  assert.ok(validateOpeningTiming(multi).some(issue => issue.stage === 'storyboard' && issue.severity === 'warning' && issue.evidence === '第二集'));
});

test('字幕是可见动作，真正的声音仍必须绑定有效人物且反馈具体修订方式', () => {
  const value = structuredClone(trainCase);
  const event = value.adaptation.scenes[0].events[0];
  event.text = '屏幕显示字幕：列车从未停运。';
  assert.deepEqual(validatePlanning({ adaptation: value.adaptation }), []);
  event.kind = 'voiceover'; event.speakerId = 'undeclared';
  const issue = validatePlanning({ adaptation: value.adaptation }).find(issue => issue.code === 'unknown_speaker');
  assert.match(issue.evidence, /speakerId/);
  assert.match(issue.suggestion, /字幕或环境音效/);
});

test('未登记声音可联动补充角色表，修订与初次改编使用同一完整输出契约', async () => {
  const broken = structuredClone(quietCase.adaptation);
  broken.characters = [];
  const systems = [], seen = [];
  const output = await run(quietCase, { complete: async (stage, system, content) => {
    seen.push(stage);
    if (stage === 'adaptation') {
      systems.push(system);
      const context = JSON.parse(content);
      assert.equal(context.repairTargets, undefined);
      assert.equal(context.repairMode, undefined);
      if (systems.length === 1) return broken;
      assert.equal(context.revisionCandidate.value.characters.length, 0);
      assert.ok(context.revisionFeedback.some(issue => issue.code === 'unknown_speaker'));
    }
    return structuredClone(stage === 'review' ? passingReview : quietCase[stage]);
  } });
  assert.equal(systems[0], systems[1]);
  assert.deepEqual(seen, ['adaptation', 'adaptation', 'performance', 'storyboard', 'review']);
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.adaptation.scenes[0].events[0].text, broken.scenes[0].events[0].text);
  assert.deepEqual(output.planning.adaptation.characters, quietCase.adaptation.characters);
  assert.deepEqual(validatePlanning(output.planning), []);
});

test('旧字段补丁失败保留原候选，重试返回完整对象即可恢复，不再生成字段修订目标', async () => {
  const input = fixtureInput(quietCase);
  const broken = structuredClone(quietCase.adaptation); broken.characters = [];
  let calls = 0;
  await assert.rejects(run(quietCase, { input, complete: async () => ++calls === 1 ? broken : { updates: [{ targetId: 'field_1', value: null }] } }),
    error => error.issues.some(issue => issue.code === 'unknown_speaker') && error.issues.some(issue => issue.code === 'invalid_repair'));
  assert.deepEqual(input.planning.rejectedOutput.value, broken);
  const output = await run(quietCase, { input, complete: async (stage, _system, content) => {
    if (stage === 'adaptation') {
      const context = JSON.parse(content);
      assert.deepEqual(context.revisionCandidate.value, broken);
      assert.equal(context.failedRepair.updates[0].value, null);
      assert.equal(context.repairTargets, undefined);
    }
    return structuredClone(stage === 'review' ? passingReview : quietCase[stage]);
  } });
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.rejectedOutput, undefined);
});

test('开场超过十秒仍完成四阶段，仅在审查结果记录节奏建议，不重写或重复调用', async () => {
  const slow = structuredClone(trainCase);
  slow.performance.scenes[0].beats[0].duration = 15;
  slow.storyboard.episodes[0].scenes[0].duration = 15;
  const seen = [];
  const output = await run(slow, { complete: async stage => {
    seen.push(stage);
    return structuredClone(stage === 'review' ? passingReview : slow[stage]);
  } });
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.review.issues.length, 2);
  assert.ok(output.planning.review.issues.every(issue => issue.severity === 'warning' && issue.code === 'late_opening_hook'));
  assert.deepEqual(validatePlanning(output.planning), []);
});

test('独立表演节点超过十秒仍保留真实时长并完成，不回退改编', async () => {
  const input = { ...fixtureInput(trainCase), planningTarget: 'adaptation' };
  await run(trainCase, { input });
  input.planningTarget = 'performance';
  const seen = [];
  const output = await run(trainCase, { input, complete: async (stage, _system, content) => {
    seen.push(stage);
    const context = JSON.parse(content);
    return { beats: context.scene.events.map(event => ({ eventIds: [event.id], motivation: '建立到站', action: event.text,
      reaction: '列车接近', focus: '车门', duration: 15 })) };
  } });
  assert.deepEqual(seen, ['performance']);
  assert.equal(output.planning.status, 'ready');
  assert.equal(output.planning.performance.scenes[0].beats[0].duration, 15);
  assert.equal(output.planning.repairFrom, undefined);
});

test('完整修订返回空对象时保留原候选与核心事实反馈，格式错误不能覆盖创作问题', async () => {
  const input = { ...fixtureInput(trainCase), planningTarget: 'adaptation' };
  await run(trainCase, { input });
  input.planning.rejectedOutput = { stage: 'adaptation', value: structuredClone(trainCase.adaptation) };
  input.planning.feedback = [{ severity: 'error', stage: 'adaptation', code: 'character_relationship',
    evidence: '第一集', message: '人物关系错误', suggestion: '保留原稿的亲属关系' }];
  for (const response of [{}, null]) {
    await assert.rejects(run(trainCase, { input, complete: async () => response }), error =>
      error.issues.some(issue => issue.code === 'character_relationship') && error.issues.some(issue => issue.code === 'invalid_shape'));
    assert.deepEqual(input.planning.rejectedOutput.value, trainCase.adaptation);
    assert.deepEqual(input.planning.rejectedOutput.failedRepair, response);
  }
  await run(trainCase, { input, complete: async (_stage, _system, content) => {
    const context = JSON.parse(content);
    assert.ok(context.revisionFeedback.some(issue => issue.suggestion?.includes('亲属关系')));
    assert.deepEqual(context.revisionCandidate.value, trainCase.adaptation);
    return structuredClone(trainCase.adaptation);
  } });
  assert.equal(input.planning.feedback, undefined);
});

test('入镜清单不能用重复角色 ID 表示多个身体', () => {
  const value = structuredClone(roommateCase);
  const shot = value.storyboard.episodes[0].scenes.find(scene => scene.shot.visibleCharacterIds.length).shot;
  shot.visibleCharacterIds.push(shot.visibleCharacterIds[0]);
  assert.ok(validatePlanning(value).some(issue => issue.code === 'visible_characters' && /重复/.test(issue.message)));
});

test('模型把关联、声音和视角字段放在分镜外层时无损归位，不要求导演说明', async () => {
  const flat = structuredClone(roommateCase.storyboard);
  const keys = ['dramaticSceneId', 'locationId', 'timeId', 'beatIds', 'visibleCharacterIds', 'pov', 'speech', 'reveals'];
  for (const episode of flat.episodes) for (const scene of episode.scenes) for (const key of keys) {
    scene[key] = scene.shot[key];
    delete scene.shot[key];
  }
  const original = structuredClone(flat);
  assert.deepEqual(normalizeStoryboard(flat), roommateCase.storyboard);
  assert.deepEqual(flat, original, '不修改原始响应');
  const seen = [];
  const output = await run(roommateCase, {
    input: { ...fixtureInput(roommateCase), directorNotes: '' },
    complete: async (stage, _system, content) => {
      seen.push(stage);
      assert.equal(JSON.parse(content).directorNotes, '');
      return structuredClone(stage === 'storyboard' ? flat : stage === 'review' ? passingReview : roommateCase[stage]);
    },
  });
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.deepEqual(output.planning.storyboard.episodes[0].scenes.map(scene => scene.imagePrompt), roommateCase.storyboard.episodes[0].scenes.map(scene => scene.imagePrompt));
  assert.equal(output.planning.status, 'passed');
});

test('字段归位不覆盖冲突，不为缺失声音或视角编造默认值', () => {
  const value = structuredClone(roommateCase.storyboard);
  const scene = value.episodes[0].scenes[0];
  scene.visibleCharacterIds = ['a'];
  delete scene.shot.speech;
  delete scene.shot.pov;
  const result = normalizeStoryboard(value);
  assert.deepEqual(result.episodes[0].scenes[0].shot.visibleCharacterIds, ['a', 'b']);
  assert.equal(result.episodes[0].scenes[0].shot.speech, undefined);
  assert.equal(result.episodes[0].scenes[0].shot.pov, undefined);
  const issues = validatePlanning({ ...roommateCase, storyboard: result });
  for (const key of ['speech', 'pov']) {
    const issue = issues.find(issue => issue.code === 'invalid_shape' && issue.evidence === `episodes[0].scenes[0].shot.${key}`);
    assert.ok(issue);
    assert.match(issue.message, /实际为缺失/);
    assert.ok(issue.suggestion);
  }
  assert.ok(issues.some(issue => issue.code === 'conflicting_field' && issue.evidence.endsWith('shot.visibleCharacterIds')));
});

test('小数镜头时长向上取整保留表演时间，非法时长不截断或代填', async () => {
  const fractional = structuredClone(roommateCase.storyboard);
  fractional.episodes[0].scenes[0].duration = 2.5;
  fractional.episodes[0].scenes[1].duration = 5.5;
  const output = await run(roommateCase, { complete: async stage => structuredClone(stage === 'storyboard' ? fractional : stage === 'review' ? passingReview : roommateCase[stage]) });
  assert.deepEqual(output.planning.storyboard.episodes[0].scenes.slice(0, 2).map(scene => scene.duration), [3, 6]);
  assert.deepEqual(fractional.episodes[0].scenes.slice(0, 2).map(scene => scene.duration), [2.5, 5.5]);
  for (const duration of [0, -1, 30.5, 90, null, '4秒']) {
    const value = structuredClone(roommateCase.storyboard);
    value.episodes[0].scenes[0].duration = duration;
    const normalized = normalizeStoryboard(value);
    assert.equal(normalized.episodes[0].scenes[0].duration, duration);
    const issue = validatePlanning({ ...roommateCase, storyboard: normalized }).find(issue => issue.evidence === 'episodes[0].scenes[0].duration');
    assert.ok(issue);
    assert.match(issue.message, /duration/);
    assert.ok(issue.suggestion);
  }
});

test('缺少提示词或首尾状态时反馈具体字段，支持定位修订', () => {
  for (const path of ['imagePrompt', 'videoPrompt', 'shot.startState', 'shot.endState']) {
    const storyboard = structuredClone(roommateCase.storyboard);
    const scene = storyboard.episodes[0].scenes[0];
    if (path.startsWith('shot.')) delete scene.shot[path.split('.')[1]];
    else delete scene[path];
    const issue = validatePlanning({ ...roommateCase, storyboard }).find(issue => issue.evidence === `episodes[0].scenes[0].${path}`);
    assert.ok(issue, path);
    assert.ok(issue.message.includes(path));
    assert.ok(issue.suggestion);
  }
});

test('人物素材另编号时给出有效人物 ID，修订后才进入语义审查', async () => {
  const broken = structuredClone(roommateCase.storyboard);
  for (const asset of broken.visualAssets) if (asset.kind === 'character') asset.id = `V-${asset.id}`;
  for (const episode of broken.episodes) for (const scene of episode.scenes) scene.visualAssetIds = scene.visualAssetIds.map(id => ['a', 'b'].includes(id) ? `V-${id}` : id);
  const seen = [];
  let attempts = 0;
  const output = await run(roommateCase, { complete: async (stage, _system, content) => {
    seen.push(stage);
    if (stage === 'storyboard') {
      if (++attempts === 1) return structuredClone(broken);
      const context = JSON.parse(content);
      const issue = context.revisionFeedback.find(issue => issue.code === 'unknown_character_asset');
      assert.match(issue.message, /V-a/);
      assert.match(issue.suggestion, /a、b/);
      assert.match(issue.suggestion, /visualAssetIds/);
    }
    return structuredClone(stage === 'review' ? passingReview : roommateCase[stage]);
  } });
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'storyboard', 'review']);
  assert.equal(output.planning.status, 'passed');
});

test('口述原文与导演版本贯穿四阶段，保留听者主观镜头、画外现场对白与收尾反应', async () => {
  const seen = [], saved = [];
  const input = fixtureInput(roommateCase);
  const options = { input, onUpdate: async value => saved.push(value), complete: async (stage, _system, content) => {
    seen.push(stage);
    const context = JSON.parse(content);
    assert.equal(context.directorNotes, input.directorNotes);
    if (!['adaptation', 'performance'].includes(stage)) assert.equal(context.adaptation.summary, roommateCase.adaptation.summary);
    if (['storyboard', 'review'].includes(stage)) assert.deepEqual(context.performance, roommateCase.performance);
    if (stage === 'review') assert.deepEqual(context.storyboard.episodes[0].scenes.map(scene => scene.imagePrompt), roommateCase.storyboard.episodes[0].scenes.map(scene => scene.imagePrompt));
    return structuredClone(stage === 'review' ? passingReview : roommateCase[stage]);
  } };
  const output = await run(roommateCase, options);
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.equal(output.planning.status, 'passed');
  assert.ok(saved.some(value => value.adaptation && !value.performance));
  assert.deepEqual(validatePlanning({ script: roommateCase.script, ...roommateCase }), []);
  const scenes = output.episodes[0].scenes;
  assert.equal(scenes[1].shot.pov.characterId, 'b');
  assert.deepEqual(scenes[1].shot.visibleCharacterIds, ['a']);
  assert.deepEqual(scenes[1].shot.speech.map(item => item.delivery), ['offscreen', 'onscreen']);
  assert.match(scenes.at(-1).videoPrompt, /大笑/);
  assert.deepEqual(scenes.map(scene => scene.duration), [3, 6, 7, 9]);
  seen.length = 0;
  await run(roommateCase, options);
  assert.deepEqual(seen, [], '相同输入复用已通过阶段');
  input.directorNotes += ' 保留自然光。';
  await run(roommateCase, options);
  assert.equal(seen.length, 4, '导演要求变化后不能复用旧校验');
});

test('结构化语义检查能阻止错误归属、遗漏、视角混淆与提前揭示', () => {
  const cases = [
    ['invalid_creative_brief', value => { delete value.adaptation.creativeBrief; }],
    ['event_order', value => { value.performance.scenes[0].beats.reverse(); }],
    ['speech_delivery', value => { value.storyboard.episodes[0].scenes[1].shot.speech[0].delivery = 'innerVoice'; }],
    ['speech_assignment', value => { value.storyboard.episodes[0].scenes[1].shot.speech[0].speakerId = 'a'; }],
    ['dialogue_coverage', value => { value.storyboard.episodes[0].scenes[2].shot.speech = []; }],
    ['pov_observer_visible', value => { value.storyboard.episodes[0].scenes[1].shot.visibleCharacterIds.push('b'); }],
    ['early_reveal', value => { value.storyboard.episodes[0].scenes[0].shot.reveals = ['truth']; }],
    ['space_time', value => { value.storyboard.episodes[0].scenes[1].shot.locationId = 'toilet'; }],
    ['speech_timing', value => { value.storyboard.episodes[0].scenes[1].duration = 2; }],
    ['episode_assignment', value => { value.storyboard.episodes[0].title = '其他集'; }],
  ];
  for (const [code, mutate] of cases) {
    const value = structuredClone(roommateCase);
    mutate(value);
    assert.ok(validatePlanning(value).some(issue => issue.code === code), code);
  }
});

test('模型返回缺字段、空值或错误容器类型时返回校验问题，不抛 TypeError', async () => {
  const paths = [
    ['adaptation'], ['adaptation', 'characters'], ['adaptation', 'creativeBrief'], ['adaptation', 'openingHooks'], ['adaptation', 'information'], ['adaptation', 'scenes'], ['adaptation', 'scenes', 0], ['adaptation', 'scenes', 0, 'events'], ['adaptation', 'scenes', 0, 'events', 0],
    ['performance'], ['performance', 'scenes'], ['performance', 'scenes', 0], ['performance', 'scenes', 0, 'beats'], ['performance', 'scenes', 0, 'beats', 0],
    ['storyboard'], ['storyboard', 'visualAssets'], ['storyboard', 'episodes'], ['storyboard', 'episodes', 0], ['storyboard', 'episodes', 0, 'scenes'], ['storyboard', 'episodes', 0, 'scenes', 0], ['storyboard', 'episodes', 0, 'scenes', 0, 'shot'], ['storyboard', 'episodes', 0, 'scenes', 0, 'shot', 'speech'],
    ...['beatIds', 'visibleCharacterIds', 'reveals', 'pov'].map(key => ['storyboard', 'episodes', 0, 'scenes', 0, 'shot', key]),
    ['storyboard', 'episodes', 0, 'scenes', 0, 'visualAssetIds'], ['storyboard', 'episodes', 0, 'scenes', 1, 'shot', 'speech', 0],
  ];
  for (const path of paths) for (const bad of [null, true, 7, '错误类型', {}, [null], [[]]]) {
    const value = structuredClone(roommateCase);
    let target = value;
    for (const key of path.slice(0, -1)) target = target[key];
    target[path.at(-1)] = bad;
    assert.doesNotThrow(() => validatePlanning(value), `${path.join('.')} = ${JSON.stringify(bad)}`);
  }
  for (const stage of ['adaptation', 'performance', 'storyboard']) {
    const snapshots = [];
    await assert.rejects(run(roommateCase, { onUpdate: async value => snapshots.push(value), complete: async key => key === stage ? null : structuredClone(roommateCase[key]) }), error => error instanceof PlanningValidationError && !(error instanceof TypeError));
    assert.ok(snapshots.every(snapshot => snapshot[stage] === undefined), '不把结构无效的产物保存给界面');
  }
  assert.equal(speechText({ speech: [null] }, null), '无');
});

test('缺少人物名称或信息事实、揭示列表类型错误不能通过校验', () => {
  for (const [code, mutate] of [
    ['invalid_character', value => { value.adaptation.characters[0].name = ''; }],
    ['invalid_information', value => { value.adaptation.information[0].fact = null; }],
    ['invalid_shape', value => { value.storyboard.episodes[0].scenes[0].shot.reveals = 'truth'; }],
  ]) {
    const value = structuredClone(roommateCase);
    mutate(value);
    assert.ok(validatePlanning(value).some(issue => issue.code === code), code);
  }
});

test('同一节拍的问答顺序与跨场景顺序必须服从改编', () => {
  const value = structuredClone(roommateCase);
  const speech = value.storyboard.episodes[0].scenes[1].shot.speech;
  speech.reverse();
  Object.assign(speech[0], { start: 0.2, end: 1.5 });
  Object.assign(speech[1], { start: 2, end: 5 });
  assert.ok(validatePlanning(value).some(issue => issue.code === 'speech_event_order'));

  const adaptation = structuredClone(roommateCase.adaptation);
  const performance = structuredClone(roommateCase.performance);
  const next = { ...structuredClone(adaptation.scenes[0]), id: 'dorm-after', events: adaptation.scenes[0].events.splice(4) };
  adaptation.scenes.push(next);
  performance.scenes.push({ sceneId: next.id, beats: performance.scenes[0].beats.splice(3) });
  assert.deepEqual(validatePlanning({ script: value.script, adaptation, performance }), []);
  performance.scenes.reverse();
  assert.ok(validatePlanning({ script: value.script, adaptation, performance }).some(issue => issue.code === 'scene_order'));
});

test('审查格式持续无效时仅重试审查，手动继续仍复用前三阶段', async () => {
  const input = fixtureInput(trainCase), seen = [];
  const broken = { summary: '通过', issues: [{ severity: 'warning', stage: 'storyboard', code: 'style', message: '可优化' }] };
  await assert.rejects(run(trainCase, { input, complete: async stage => {
    seen.push(stage);
    return structuredClone(stage === 'review' ? broken : trainCase[stage]);
  } }), /具体证据/);
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review', 'review']);
  assert.equal(input.planning.status, 'rejected');
  assert.equal(input.planning.repairFrom, 'review');
  assert.deepEqual(input.planning.rejectedOutput, { stage: 'review', value: broken });
  seen.length = 0;
  const output = await run(trainCase, { input, complete: async (stage, _system, content) => {
    seen.push(stage);
    assert.deepEqual(JSON.parse(content).revisionCandidate, { stage: 'review', value: broken });
    return passingReview;
  } });
  assert.deepEqual(seen, ['review']);
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.rejectedOutput, undefined);
});

test('同一节拍跨镜时，信息不能早于实际对白所在镜头揭示', () => {
  const value = structuredClone(roommateCase);
  const scenes = value.storyboard.episodes[0].scenes;
  const last = scenes.at(-1);
  const preparation = structuredClone(last);
  preparation.title = '反应准备'; preparation.shot.speech = [];
  scenes.splice(scenes.length - 1, 0, preparation);
  assert.ok(validatePlanning(value).some(issue => issue.code === 'early_reveal'));
});

test('未附导演说明的原文同样走通用改编流程，不依赖作品标题分支', async () => {
  const input = fixtureInput(roommateCase);
  input.directorNotes = ''; input.title = '任意标题';
  const output = await run(roommateCase, { input });
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.adaptation.presentation, 'scene');
});

test('语义审查发现文本意义冲突后回到指定阶段修订，最多自动修订一次', async () => {
  const seen = [];
  let reviews = 0;
  const input = fixtureInput(roommateCase);
  const issue = { severity: 'error', stage: 'storyboard', code: 'relationship', message: '朋友打闹被写成真实冲突', evidence: '最后一镜动作意图', suggestion: '恢复打闹力度与阻挡反应' };
  const complete = async (stage, _system, content) => {
    seen.push(stage);
    if (stage === 'storyboard' && reviews) assert.equal(JSON.parse(content).revisionFeedback[0].code, 'relationship');
    if (stage === 'review') return ++reviews === 1 ? { summary: '需要修订', issues: [issue] } : passingReview;
    return structuredClone(roommateCase[stage]);
  };
  const output = await run(roommateCase, { input, complete });
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review', 'storyboard', 'review']);
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.history.length, 2);
  assert.equal(output.planning.feedback, undefined);
  reviews = 0; seen.length = 0;
  const rejectedInput = fixtureInput(roommateCase);
  await assert.rejects(run(roommateCase, { input: rejectedInput, complete: async stage => {
    seen.push(stage);
    return stage === 'review' ? { summary: '仍需修订', issues: [issue] } : structuredClone(roommateCase[stage]);
  } }), PlanningValidationError);
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review', 'storyboard', 'review']);
  assert.equal(rejectedInput.planning.status, 'rejected');
  seen.length = 0;
  await run(roommateCase, { input: rejectedInput, complete });
  assert.equal(seen[0], 'storyboard', '手动重试从被驳回阶段继续');
});

test('中断后复用已保存阶段，改编语义错误则重做其全部下游', async () => {
  const input = fixtureInput(trainCase), seen = [];
  await assert.rejects(run(trainCase, { input, complete: async stage => {
    seen.push(stage);
    if (stage === 'performance') throw new Error('服务暂时不可用');
    return structuredClone(trainCase[stage]);
  } }), /服务暂时不可用/);
  const checkpoint = structuredClone(input.planning);
  await run(trainCase, { input: { ...fixtureInput(trainCase), planning: checkpoint }, complete: async stage => {
    seen.push(stage);
    return structuredClone(stage === 'review' ? passingReview : trainCase[stage]);
  } });
  assert.deepEqual(seen, ['adaptation', 'performance', 'performance', 'storyboard', 'review']);
  seen.length = 0;
  let rejected = false;
  await run(trainCase, { complete: async stage => {
    seen.push(stage);
    if (stage === 'review' && !rejected) { rejected = true; return { summary: '改编事实有误', issues: [{ severity: 'error', stage: 'adaptation', code: 'fact', message: '事实错误', evidence: '改编事件 arrival' }] }; }
    return structuredClone(stage === 'review' ? passingReview : trainCase[stage]);
  } });
  assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review', 'adaptation', 'performance', 'storyboard', 'review']);
});

test('通用规则支持无人空镜、明确旁白、可见人物的内心独白和开放结尾', async () => {
  assert.equal((await run(trainCase)).planning.status, 'passed');
  assert.deepEqual(validatePlanning(quietCase), []);
  const narrated = await run(quietCase);
  assert.equal(narrated.planning.status, 'passed');
  assert.match(narrated.episodes[0].scenes.at(-1).videoPrompt, /沉默/);
  assert.throws(() => parseSemanticReview({ passed: true }), /有效审查/);
  assert.throws(() => parseSemanticReview({ summary: '通过', issues: [{ severity: 'unknown' }] }), /具体证据/);
});

test('主观镜头允许面向交流对象，反打不换时空，跨场不注入下一镜剧情', () => {
  const [first, second, third] = structuredClone(roommateCase.storyboard.episodes[0].scenes);
  first.shot.setting = '宿舍全景'; second.shot.setting = '宿舍近景';
  assert.equal(changesSpaceTime(second, first), false);
  const context = { previous: first, next: third, characters: roommateCase.adaptation.characters };
  const prompts = shotPrompts(second, context);
  assert.match(performanceConstraint(second.shot), /允许看向镜头方向/);
  assert.match(prompts.videoPrompt, /室友（画外现场对白/);
  assert.match(prompts.videoPrompt, /老大（口播/);
  assert.doesNotMatch(prompts.imagePrompt, /新的时空/);
  third.shot.locationId = 'other-room';
  assert.doesNotMatch(shotPrompts(second, context).videoPrompt, /下一镜/);
  assert.match(speechText({ speech: [] }), /^无$/);
});


test('动作事件 text 为空时携带失败产物和字段建议修订，通过后才运行下游', async () => {
  const broken = structuredClone(roommateCase.adaptation);
  const event = broken.scenes[0].events.find(event => event.kind === 'action');
  assert.ok(event);
  const originalText = event.text;
  event.text = '';
  event.intent = originalText;
  const seen = [], snapshots = [];
  let adaptations = 0;
  const output = await run(roommateCase, {
    onUpdate: async state => snapshots.push(state),
    complete: async (stage, system, content) => {
      seen.push(stage);
      const context = JSON.parse(content);
      if (stage === 'adaptation') {
        assert.match(system, /action 写可见可演的内容/);
        if (++adaptations === 1) return broken;
        assert.equal(context.adaptation, undefined);
        assert.deepEqual(context.revisionCandidate, { stage: 'adaptation', value: broken });
        const issue = context.revisionFeedback.find(issue => issue.code === 'invalid_event');
        assert.match(issue.evidence, /events\[\d+\].text$/);
        assert.ok(issue.message.includes(event.id));
        assert.match(issue.suggestion, /intent 不能代替 text/);
      } else {
        assert.equal(context.revisionCandidate, undefined);
        assert.equal(context.revisionFeedback, undefined, '已修复的字段意见不能继续传给下游');
      }
      return structuredClone(stage === 'review' ? passingReview : roommateCase[stage]);
    },
  });
  assert.deepEqual(seen, ['adaptation', 'adaptation', 'performance', 'storyboard', 'review']);
  assert.ok(snapshots.some(state => state.rejectedOutput && !state.adaptation));
  assert.equal(output.planning.rejectedOutput, undefined);
  assert.equal(output.planning.status, 'passed');
});

test('动作 text 持续为空仍然阻止下游，手动重试保留失败产物', async () => {
  const broken = structuredClone(roommateCase.adaptation);
  broken.scenes[0].events.find(event => event.kind === 'action').text = '';
  const input = fixtureInput(roommateCase), seen = [];
  await assert.rejects(run(roommateCase, { input, complete: async stage => {
    seen.push(stage);
    return structuredClone(broken);
  } }), error => error instanceof PlanningValidationError && /text/.test(error.message));
  assert.deepEqual(seen, ['adaptation', 'adaptation']);
  assert.equal(input.planning.adaptation, undefined);
  assert.equal(input.planning.repairFrom, 'adaptation');
  assert.deepEqual(input.planning.rejectedOutput.value, broken);
  await run(roommateCase, { input, complete: async (stage, _system, content) => {
    if (stage === 'adaptation') assert.deepEqual(JSON.parse(content).revisionCandidate.value, broken);
    return structuredClone(stage === 'review' ? passingReview : roommateCase[stage]);
  } });
  assert.equal(input.planning.status, 'passed');
  assert.equal(input.planning.rejectedOutput, undefined);
});
