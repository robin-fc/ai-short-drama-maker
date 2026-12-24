import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_MODELS, generate, listProviders } from '../server/providers.mjs';
import { trainCase, replyFor, stageFromSystem } from './fixtures/planning-cases.mjs';

function setEnv(context, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  context.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

test('默认 Agnes 模型按分镜依赖交接并使用视频 ID 查询', async (context) => {
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-key');
  setEnv(context, 'AGNES_BASE_URL', 'https://apihub.agnes-ai.com/v1');
  const imageUrl = 'https://example.com/first-frame.png';
  const videoUrl = 'https://example.com/shot.mp4';
  const shotFields = trainCase.storyboard.episodes[0].scenes[0].shot;
  const actionGroups = trainCase.storyboard.episodes[0].actionGroups;
  const planningStages = [];
  const seen = [];
  const request = async (url, init) => {
    const address = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    seen.push(address.pathname);
    assert.equal(init.headers.Authorization, 'Bearer test-agnes-key');
    switch (address.pathname) {
      case '/v1/chat/completions':
        assert.equal(body.model, DEFAULT_MODELS.plan.model);
        planningStages.push(stageFromSystem(body.messages[0].content));
        if (planningStages.at(-1) === 'storyboard') assert.match(body.messages[0].content, /集次、镜号、动作组/);
        assert.match(body.messages[1].content, /雨夜列车/);
        return { choices: [{ message: { content: `说明 {已整理}\n\`\`\`json\n${JSON.stringify(replyFor(body.messages[0].content, trainCase))}\n\`\`\`\n备注 {完成}` } }] };
      case '/v1/images/generations':
        assert.equal(body.model, DEFAULT_MODELS.image.model);
        assert.equal(body.ratio, '9:16');
        assert.deepEqual(body.extra_body, { response_format: 'url', image: [imageUrl] });
        assert.equal(body.response_format, undefined);
        return { data: [{ url: imageUrl }] };
      case '/v1/videos':
        assert.equal(body.model, 'agnes-video-2.5');
        assert.equal(body.mode, 'keyframe');
        assert.equal(body.first_frame, imageUrl);
        assert.equal(Object.hasOwn(body, 'aspect_ratio'), false);
        assert.equal(body.seconds, '6');
        return { id: 'task_1', video_id: 'video_2', status: 'queued' };
      case '/agnesapi':
        assert.equal(address.searchParams.get('video_id'), 'video_2');
        assert.equal(address.searchParams.get('model_name'), 'agnes-video-2.5');
        return { url: videoUrl, status: 'completed', seconds: '6' };
      default:
        assert.fail(`非预期的模型路径 ${address.pathname}`);
    }
  };

  const plan = await generate({ type: 'plan', input: { script: '雨夜列车' }, request });
  const shot = plan.episodes[0].scenes[0];
  assert.equal(plan.episodes[0].actionGroups[0].id, 'group_station');
  assert.deepEqual(shot.shot, { ...shotFields, number: '1-1', group: 'group_station' });
  const image = await generate({ type: 'image', prompt: shot.imagePrompt, input: { aspect: '9:16', referenceImages: [imageUrl] }, request });
  const video = await generate({ type: 'video', provider: 'agnes', prompt: shot.videoPrompt, input: { imageUrl: image.url, duration: shot.duration, requireFirstFrame: true }, request });

  assert.deepEqual(video, { url: videoUrl, duration: 6 });
  assert.deepEqual(planningStages, ['adaptation', 'performance', 'storyboard', 'review']);
  assert.deepEqual(seen, [...Array(4).fill('/v1/chat/completions'), '/v1/images/generations', '/v1/videos', '/agnesapi']);
  assert.equal(listProviders().find(provider => provider.id === 'agnes').configured, true);
});

test('规划修订解析解释和示例后的最终 JSON，保留字符串中的括号及转义', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  const broken = structuredClone(trainCase.adaptation);
  broken.scenes[0].events[0].text = '';
  const stages = [];
  const output = await generate({ type: 'plan', input: { script: trainCase.script }, request: async (_url, init) => {
    const body = JSON.parse(init.body);
    const stage = stageFromSystem(body.messages[0].content);
    stages.push(stage);
    if (stages.length === 1) return { choices: [{ message: { content: JSON.stringify(broken) } }] };
    if (stage === 'adaptation') {
      const context = JSON.parse(body.messages[1].content);
      assert.deepEqual(context.revisionCandidate.value, broken);
      assert.ok(context.revisionFeedback.some(issue => issue.code === 'invalid_event'));
    }
    const value = structuredClone(replyFor(body.messages[0].content, trainCase));
    value.summary = '内容包含 {括号}、"引号" 和反斜杠 \\';
    const content = `说明 {summary,presentation,scenes}。示例：\n\`\`\`json\n{"example":true}\n\`\`\`\n最终结果：\n${JSON.stringify(value)}\n备注 {完成}`;
    return { choices: [{ message: { content } }] };
  } });
  assert.equal(output.planning.status, 'passed');
  assert.equal(output.planning.adaptation.summary, '内容包含 {括号}、"引号" 和反斜杠 \\');
  assert.deepEqual(stages, ['adaptation', 'adaptation', 'performance', 'storyboard', 'review']);
});

test('截断的 JSON 不把内部完整对象当成最终结果', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  await assert.rejects(generate({ type: 'plan', input: { script: trainCase.script }, request: async () => ({
    choices: [{ message: { content: '说明\n{"summary":"未结束","scenes":[{"id":"s1"}]' } }],
  }) }), /有效 JSON/);
});

test('文本渠道异常响应返回可读解析错误，不出现类型异常', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  setEnv(context, 'ANTHROPIC_API_KEY', 'fixture-key');
  setEnv(context, 'GEMINI_API_KEY', 'fixture-key');
  const cases = [
    ['agnes', { choices: [{ message: { content: [null, { text: 3 }] } }] }],
    ['anthropic', { content: {} }], ['anthropic', { content: [null, { type: 'text', text: null }] }],
    ['gemini', { candidates: [{ content: { parts: {} } }] }], ['gemini', { candidates: [{ content: { parts: [null] } }] }],
  ];
  for (const [provider, response] of cases) await assert.rejects(generate({ type: 'plan', provider, input: { script: '一段剧本' }, request: async () => response }), error => !(error instanceof TypeError) && /有效 JSON/.test(error.message));
});

test('四阶段的无效 JSON 均携带原响应修订一次，不重复已完成阶段', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  for (const target of ['adaptation', 'performance', 'storyboard', 'review']) {
    const seen = [];
    const output = await generate({ type: 'plan', input: { script: trainCase.script }, request: async (_url, init) => {
      const body = JSON.parse(init.body), stage = stageFromSystem(body.messages[0].content);
      seen.push(stage);
      const count = seen.filter(value => value === target).length;
      if (stage === target && count === 1) return { choices: [{ message: { content: '只返回了说明，没有 JSON。' } }] };
      if (stage === target) {
        const input = JSON.parse(body.messages[1].content);
        assert.deepEqual(input.revisionCandidate, { stage: target, value: '只返回了说明，没有 JSON。' });
        assert.equal(input.revisionFeedback[0].code, 'invalid_json');
      }
      return { choices: [{ message: { content: JSON.stringify(replyFor(body.messages[0].content, trainCase)) } }] };
    } });
    const expected = ['adaptation', 'performance', 'storyboard', 'review'];
    expected.splice(expected.indexOf(target), 0, target);
    assert.deepEqual(seen, expected, target);
    assert.equal(output.planning.status, 'passed');
  }
});

test('改编首次生成和修订使用相同完整输出格式，再执行完整校验', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  for (const [target, value, breakValue] of [
    ['adaptation', '列车开进站台', a => { a.scenes[0].events[0].text = ''; }],
  ]) {
    const seen = [];
    const output = await generate({ type: 'plan', input: { script: trainCase.script }, request: async (_url, init) => {
      const body = JSON.parse(init.body), stage = stageFromSystem(body.messages[0].content);
      const input = JSON.parse(body.messages[1].content);
      seen.push(stage);
      let result = structuredClone(replyFor(body.messages[0].content, trainCase));
      if (stage === target) {
        if (!input.revisionCandidate) breakValue(result);
        else {
          assert.equal(input.repairMode, undefined);
          assert.equal(input.repairTargets, undefined);
          assert.match(body.messages[0].content, /首次生成与任何修订始终返回同一完整改编对象/);
          assert.equal(input.revisionCandidate.stage, target);
          assert.equal(input.revisionCandidate.value.scenes[0].events[0].text, '');
          result.scenes[0].events[0].text = value;
        }
      }
      return { choices: [{ message: { content: JSON.stringify(result) } }] };
    } });
    assert.equal(output.planning.status, 'passed');
    assert.equal(seen.length, 5);
    assert.equal(output.planning.adaptation.scenes[0].events[0].id, 'arrival');
  }
});

test('完整修订 JSON 解析失败时保留原产物，手动重试仍使用同一输出格式', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  const input = { script: trainCase.script };
  let failRepair = true;
  const request = async (_url, init) => {
    const body = JSON.parse(init.body), stage = stageFromSystem(body.messages[0].content);
    const data = JSON.parse(body.messages[1].content);
    let result = structuredClone(replyFor(body.messages[0].content, trainCase));
    if (stage === 'adaptation') {
      if (!data.revisionCandidate) result.scenes[0].events[0].text = '';
      else if (failRepair) return { choices: [{ message: { content: '修订返回格式错误' } }] };
      else { assert.ok(data.revisionFeedback.some(issue => issue.code === 'invalid_event')); assert.equal(data.repairMode, undefined); }
    }
    return { choices: [{ message: { content: JSON.stringify(result) } }] };
  };
  await assert.rejects(generate({ type: 'plan', input, request }), /有效 JSON/);
  assert.equal(input.planning.rejectedOutput.value.scenes[0].events[0].text, '');
  assert.equal(input.planning.rejectedOutput.failedRepair, '修订返回格式错误');
  assert.ok(input.planning.feedback.some(issue => issue.code === 'invalid_event'));
  input.planning.feedback = input.planning.feedback.filter(issue => issue.code === 'invalid_json');
  failRepair = false;
  const output = await generate({ type: 'plan', input, request });
  assert.equal(output.planning.status, 'passed');
});

test('各文本渠道的四阶段长 JSON 可在字符串和转义中间截断后续写，保留完整原文与上游', async context => {
  for (const name of ['AGNES_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY']) setEnv(context, name, 'fixture-key');
  for (const provider of ['agnes', 'anthropic', 'gemini']) for (const target of ['adaptation', 'performance', 'storyboard', 'review']) {
    let pending, requests = 0;
    const seen = [];
    const output = await generate({ type: 'plan', provider, input: { script: trainCase.script }, request: async (_url, init) => {
      requests++;
      const body = JSON.parse(init.body);
      const system = body.system || body.systemInstruction?.parts[0].text || body.messages[0].content;
      const stage = stageFromSystem(system);
      const messages = body.contents || body.messages;
      const isContinuation = messages.at(-2)?.role === 'assistant' || messages.at(-2)?.role === 'model';
      let content, limited = false;
      if (isContinuation) {
        assert.equal(stage, target);
        const prefix = messages.at(-2).content ?? messages.at(-2).parts[0].text;
        assert.equal(prefix, pending.prefix);
        content = pending.suffix;
        pending = undefined;
      } else {
        seen.push(stage);
        const value = structuredClone(replyFor(system, trainCase));
        // Split in an escaped quote, rather than at an easy object boundary.
        value.summary = '测试字符串包含 "引号"、反斜杠 \\ 和 {括号}';
        content = JSON.stringify(value);
        if (stage === target) {
          const split = content.indexOf('\\"') + 1;
          pending = { prefix: content.slice(0, split), suffix: content.slice(split) };
          content = pending.prefix;
          // The original failure also occurred with finish_reason=stop.
          limited = provider !== 'agnes';
        }
      }
      if (provider === 'anthropic') return { content: [{ type: 'text', text: content }], stop_reason: limited ? 'max_tokens' : 'end_turn' };
      if (provider === 'gemini') return { candidates: [{ content: { parts: [{ text: content }] }, finishReason: limited ? 'MAX_TOKENS' : 'STOP' }] };
      return { choices: [{ message: { content }, finish_reason: limited ? 'length' : 'stop' }] };
    } });
    assert.equal(output.planning.status, 'passed', `${provider}/${target}`);
    assert.equal(requests, 5);
    assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'review']);
    assert.deepEqual(output.planning.adaptation.creativeBrief, trainCase.adaptation.creativeBrief);
  }
});

test('续写次数有上限且不把完整但标记截断的 JSON 或重复响应交给下游', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  for (const mode of ['limit', 'repeated', 'complete-limited', 'empty']) {
    const input = { script: trainCase.script }, seen = [];
    await assert.rejects(generate({ type: 'plan', input, request: async (_url, init) => {
      seen.push(stageFromSystem(JSON.parse(init.body).messages[0].content));
      const content = mode === 'complete-limited' ? JSON.stringify(trainCase.adaptation)
        : seen.length === 1 || mode === 'repeated' ? '{"summary":"未完成'
        : mode === 'empty' ? '' : `新增片段${seen.length}`;
      return { choices: [{ message: { content }, finish_reason: 'length' }] };
    } }), error => error.issues[0].code === 'truncated_json' && /输出不完整/.test(error.message));
    assert.equal(seen.length, mode === 'limit' ? 5 : mode === 'complete-limited' ? 1 : 2);
    assert.ok(seen.every(stage => stage === 'adaptation'));
    assert.equal(input.planning.adaptation, undefined);
    assert.equal(input.planning.rejectedOutput.stage, 'adaptation');
    assert.equal(input.planning.feedback[0].code, 'truncated_json');
  }
});

test('长响应带解释、围栏或前置示例时可多次续写最终对象，保留字符边界', async context => {
  setEnv(context, 'DEEPSEEK_API_KEY', 'fixture-key');
  for (const preamble of ['这个 JSON 数据需要补全，以下是结果：\n```json\n', '示例：{"example":true}\n最终结果：\n']) {
    const value = structuredClone(trainCase.adaptation);
    value.summary = '完整长文本 {带括号} \\ "引用" '.repeat(1800);
    const serialized = JSON.stringify(value);
    const split = Math.floor(serialized.length / 3);
    const chunks = [preamble + serialized.slice(0, split), serialized.slice(split, split * 2), serialized.slice(split * 2)];
    let count = 0;
    const output = await generate({ type: 'plan', provider: 'deepseek', input: { script: trainCase.script, planningTarget: 'adaptation' }, request: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (count === 0) assert.deepEqual(body.response_format, { type: 'json_object' });
      else {
        assert.equal(body.response_format, undefined, '续写不能被 JSON 模式强制开启另一个对象');
        assert.match(body.messages[0].content, /后缀续传/);
      }
      return { choices: [{ finish_reason: 'stop', message: { content: chunks[count++] } }] };
    } });
    assert.equal(count, 3);
    assert.equal(output.planning.adaptation.summary, value.summary);
  }
});

test('分镜的空列表、空提示词与错误容器交回校验修订，不用描述代填', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  for (const mutate of [
    value => { value.episodes = []; },
    value => { value.episodes[0].scenes = []; },
    value => { value.episodes[0].scenes[0].imagePrompt = ''; },
    value => { value.episodes[0].scenes[0].videoPrompt = null; },
    value => { value.episodes[0].scenes[0].shot.speech = {}; },
  ]) {
    const broken = structuredClone(trainCase.storyboard);
    mutate(broken);
    const seen = [];
    const output = await generate({ type: 'plan', input: { script: trainCase.script }, request: async (_url, init) => {
      const body = JSON.parse(init.body), stage = stageFromSystem(body.messages[0].content);
      seen.push(stage);
      if (stage === 'storyboard') {
        if (seen.filter(value => value === stage).length === 1) return { choices: [{ message: { content: JSON.stringify(broken) } }] };
        assert.deepEqual(JSON.parse(body.messages[1].content).revisionCandidate.value, broken);
      }
      return { choices: [{ message: { content: JSON.stringify(replyFor(body.messages[0].content, trainCase)) } }] };
    } });
    assert.deepEqual(seen, ['adaptation', 'performance', 'storyboard', 'storyboard', 'review']);
    assert.equal(output.planning.status, 'passed');
  }
});

test('对象数组不能被当成单个有效改编，错误保留且不运行下游', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  for (const wrap of [value => value, value => `说明\n\`\`\`json\n${value}\n\`\`\``]) {
    const input = { script: trainCase.script }, seen = [];
    await assert.rejects(generate({ type: 'plan', input, request: async (_url, init) => {
      seen.push(stageFromSystem(JSON.parse(init.body).messages[0].content));
      return { choices: [{ message: { content: wrap(JSON.stringify([trainCase.adaptation])) } }] };
    } }), /有效 JSON/);
    assert.deepEqual(seen, ['adaptation', 'adaptation']);
    assert.equal(input.planning.status, 'rejected');
    assert.equal(input.planning.rejectedOutput.stage, 'adaptation');
  }
});

test('最终 JSON 截断时不能退回先前的完整示例继续生成', async context => {
  setEnv(context, 'AGNES_API_KEY', 'fixture-key');
  const input = { script: trainCase.script }, seen = [];
  await assert.rejects(generate({ type: 'plan', input, request: async (_url, init) => {
    seen.push(stageFromSystem(JSON.parse(init.body).messages[0].content));
    return { choices: [{ message: { content: `示例：${JSON.stringify(trainCase.adaptation)}\n最终结果：{"summary":"未完成","scenes":[` } }] };
  } }), /有效 JSON/);
  assert.deepEqual(seen, ['adaptation', 'adaptation']);
  assert.equal(input.planning.adaptation, undefined);
});

test('Agnes 国内站使用国内域名提交和查询视频任务', async (context) => {
  const origin = 'https://api.agnes-ai.cn';
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-cn-key');
  setEnv(context, 'AGNES_BASE_URL', origin + '/v1');
  const calls = [];
  const request = async (url, init) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, origin);
    assert.equal(init.headers.Authorization, 'Bearer test-agnes-cn-key');
    calls.push(endpoint.pathname);
    return init.method === 'POST' ? { video_id: 'cn-task' }
      : { status: 'completed', url: 'https://example.com/shot.mp4' };
  };
  await generate({ type: 'video', provider: 'agnes', request });
  assert.deepEqual(calls, ['/v1/videos', '/agnesapi']);
});

test('Grsai 按指定节点提交 Agnes 视频并获取异步结果', async (context) => {
  setEnv(context, 'GRSAI_API_KEY', 'test-grsai-key');
  setEnv(context, 'GRSAI_BASE_URL', 'https://grsai.dakka.com.cn');
  const provider = () => listProviders().find(({ id }) => id === 'grsai');
  for (const { url } of provider().endpoints) {
    process.env.GRSAI_BASE_URL = url;
    assert.deepEqual(provider().types, ['video']);
    assert.equal(provider().endpoint, url);
    const paths = [];
    const firstFrame = 'https://example.com/first.png';
    const request = async (address, init) => {
      const endpoint = new URL(address);
      assert.equal(endpoint.origin, url);
      assert.equal(init.headers.Authorization, 'Bearer test-grsai-key');
      paths.push(endpoint.pathname);
      if (init.method === 'POST') {
        assert.deepEqual(JSON.parse(init.body), { model: 'wan-3.0', prompt: '推进镜头',
          duration: 6, aspectRatio: '9:16', resolution: '720p', replyType: 'async', firstFrame });
        return { id: 'grsai-task' };
      }
      assert.equal(endpoint.searchParams.get('id'), 'grsai-task');
      return { status: 'succeeded', results: [{ url: 'https://example.com/shot.mp4' }] };
    };
    const output = await generate({ type: 'video', provider: 'grsai', prompt: '推进镜头',
      input: { imageUrl: firstFrame, duration: 6, aspect: '9:16' }, request });
    assert.deepEqual(output, { url: 'https://example.com/shot.mp4', duration: 6 });
    assert.deepEqual(paths, ['/v1/api/generate', '/v1/api/result']);
  }
});

test('Grsai MiniMax H3 使用支持的分辨率、画面方向和参考图参数', async (context) => {
  setEnv(context, 'GRSAI_API_KEY', 'test-grsai-key');
  const imageUrl = 'https://example.com/reference.png';
  for (const [aspect, aspectRatio, duration] of [['9:16', 'portrait', 15], ['16:9', 'landscape', 1]]) {
    const request = async (_url, init) => {
      assert.deepEqual(JSON.parse(init.body), { model: 'minimax-h3', prompt: '', duration,
        aspectRatio, resolution: '480p', replyType: 'async', images: [imageUrl] });
      return { status: 'succeeded', results: [{ url: 'https://example.com/shot.mp4' }] };
    };
    await generate({ type: 'video', provider: 'grsai', model: 'minimax-h3',
      input: { aspect, duration, imageUrl }, request });
  }
});

test('Grsai 支持本地首帧并保留任务失败原因', async (context) => {
  setEnv(context, 'GRSAI_API_KEY', 'test-grsai-key');
  const request = async (_url, init) => {
    if (init.method === 'POST') {
      assert.equal(JSON.parse(init.body).firstFrame, 'aW1hZ2U=');
      return { id: 'failed-task' };
    }
    return { status: 'violation', error: '首帧未通过审核' };
  };
  await assert.rejects(generate({ type: 'video', provider: 'grsai',
    input: { imageDataUrl: 'data:image/png;base64,aW1hZ2U=' }, request }), /首帧未通过审核/);
});

test('Agnes 纯文本视频请求保留画面比例', async (context) => {
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-key');
  const request = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.mode, 'text');
    assert.equal(body.aspect_ratio, '9:16');
    assert.equal(Object.hasOwn(body, 'first_frame'), false);
    return { url: 'https://example.com/shot.mp4' };
  };
  await generate({ type: 'video', provider: 'agnes', input: { aspect: '9:16' }, request });
  await assert.rejects(generate({ type: 'video', provider: 'agnes', model: 'agnes-video-3.0-preview',
    input: { imageUrl: 'https://example.com/first-frame.png', requireFirstFrame: true }, request: () => assert.fail('不应提交文生视频') }), /请选择图生视频模型/);
});

test('Agnes 轮询失败时保留服务返回的原因', async (context) => {
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-key');
  const request = async (_url, init) => init.method === 'POST'
    ? { video_id: 'video_3', status: 'queued' }
    : { status: 'failed', error: { message: '首帧文件已经过期' } };
  await assert.rejects(generate({ type: 'video', provider: 'agnes', input: { imageUrl: 'https://example.com/old.png' }, request }), /首帧文件已经过期/);
});

test('Agnes 视频查询遇到无效状态响应时给出可定位的错误', async (context) => {
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-key');
  for (const response of [undefined, null, '', {}, { status: ' ' }]) {
    const request = async (_url, init) => init.method === 'POST'
      ? { video_id: 'video_4', status: 'queued' }
      : response;
    await assert.rejects(generate({ type: 'video', provider: 'agnes', request }), /Agnes 的任务查询响应缺少有效状态/);
  }
});

test('剧本优化将局部修改合并到指定的长底稿，拒绝歧义及重叠片段', async (context) => {
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-key');
  const middle = '车驶过无人的小镇。\n'.repeat(2000);
  const script = `甲：等一下。\n${middle}乙：到站了。`;
  const draft = `甲：请等一下。\n${middle}乙：到站了。`;
  const input = { script, draft, message: '沿用上一版，缩短首尾两句。' };
  const generateReply = (result) => generate({ type: 'script-optimization', input,
    request: async () => ({ choices: [{ message: { content: JSON.stringify({ reply: '已调整台词。', ...result }) } }] }),
  });

  const result = await generateReply({ base: 'draft', edits: [
    { original: '乙：到站了。', replacement: '乙：到了。' },
    { original: '甲：请等一下。', replacement: '甲：等等。' },
  ] });
  assert.equal(result.script, `甲：等等。\n${middle}乙：到了。`);
  await assert.rejects(generateReply({ base: 'script', edits: [{ original: '小镇', replacement: '车站' }] }), /唯一定位/);
  await assert.rejects(generateReply({ base: 'draft', edits: [
    { original: '甲：请等', replacement: '甲：等' },
    { original: '请等一下。', replacement: '稍等。' },
  ] }), /重叠/);
  assert.equal((await generateReply({ script: '完整改稿。' })).script, '完整改稿。');
  assert.equal((await generateReply({ script: null })).script, undefined);
});

test('fal 使用同源异步结果地址且可灵接收首帧字段', async (context) => {
  setEnv(context, 'FAL_KEY', 'test-fal-key');
  const seen = [];
  const target = 'https://queue.fal.run/fal-ai/kling-video/requests/abc';
  const request = async (url, init) => {
    seen.push(url);
    assert.equal(init.headers.Authorization, 'Key test-fal-key');
    if (init.method === 'POST') {
      assert.equal(JSON.parse(init.body).start_image_url, 'https://example.com/first.png');
      return { status_url: `${target}/status`, response_url: target };
    }
    if (url.endsWith('/status')) return { status: 'COMPLETED' };
    return { video: { url: 'https://example.com/kling.mp4' } };
  };
  const input = { imageUrl: 'https://example.com/first.png' };
  const result = await generate({ type: 'video', provider: 'fal', prompt: '列车进站', input, request });
  assert.deepEqual(seen.slice(1), [`${target}/status`, target]);
  assert.equal(result.url, 'https://example.com/kling.mp4');
  await assert.rejects(generate({ type: 'video', provider: 'fal', input,
    request: async () => ({ status_url: 'https://example.com/other-server', response_url: target }),
  }), /未返回有效的队列查询地址/);
});

test('Gemini 使用本地首帧数据并读取视频内容', async (context) => {
  setEnv(context, 'GEMINI_API_KEY', 'test-gemini-key');
  const request = async (url, init) => {
    assert.equal(init.headers['x-goog-api-key'], 'test-gemini-key');
    if (init.method === 'POST') {
      assert.equal(new URL(url).pathname, '/v1beta/interactions');
      const body = JSON.parse(init.body);
      assert.deepEqual(body.input[0], { type: 'image', data: 'aW1hZ2U=', mime_type: 'image/png' });
      return { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: 'dmlkZW8=' }] }] };
    }
    assert.fail(`非预期的模型请求 ${url}`);
  };
  const input = { imageUrl: 'https://example.com/frame.png', imageDataUrl: 'data:image/png;base64,aW1hZ2U=', duration: 6 };
  const result = await generate({ type: 'video', provider: 'gemini', input, prompt: '列车进站', request });
  assert.deepEqual(result, { url: 'data:video/mp4;base64,dmlkZW8=', duration: 6 });
});

test('结果默认每三分钟轮询，短 Retry-After 和临时失败不会恢复高频查询', async () => {
  const { pollTask } = await import('../server/providers.mjs');
  const sleeps = [];
  let queries = 0;
  const output = await pollTask({
    vendor: 'Fixture',
    sleep: async ms => { sleeps.push(ms); },
    get: async () => {
      queries += 1;
      if (queries === 2) throw Object.assign(new Error('限流'), { status: 429, retryAfter: '2' });
      if (queries === 3) throw Object.assign(new Error('临时失败'), { status: 503 });
      return { status: queries < 5 ? 'pending' : 'succeeded', url: 'https://example.com/shot.mp4' };
    },
    state: response => response.status,
    value: response => response.url,
  });
  assert.equal(output, 'https://example.com/shot.mp4');
  assert.deepEqual(sleeps, [180_000, 180_000, 180_000, 180_000]);
});

test('任务轮询逐步拉长间隔，限流时遵守 Retry-After 并退避', async () => {
  const { pollTask } = await import('../server/providers.mjs');
  const sleeps = [];
  let queries = 0;
  const output = await pollTask({
    vendor: 'Fixture',
    interval: 1_000,
    maxInterval: 3_000,
    timeout: 60_000,
    sleep: async (ms) => { sleeps.push(ms); },
    get: async () => {
      queries += 1;
      if (queries === 1) throw Object.assign(new Error('模型服务返回 HTTP 429'), { status: 429, retryAfter: '2' });
      if (queries === 2) return { status: 'queued' };
      if (queries === 3) return { status: 'processing' };
      return { status: 'succeeded', url: 'https://example.com/shot.mp4' };
    },
    state: (response) => response.status,
    value: (response) => ({ url: response.url }),
  });
  assert.deepEqual(output, { url: 'https://example.com/shot.mp4' });
  assert.deepEqual(sleeps, [2_000, 2_000, 3_000]);
});

test('渠道错误分类区分额度、鉴权、限流与临时故障', async () => {
  const { classifyProviderError } = await import('../server/providers.mjs');
  const quota = Object.assign(new Error('模型服务返回 HTTP 403 · 用户额度不足，剩余额度: ￥0.000000'), { status: 403, providerCode: 'insufficient_user_quota' });
  assert.deepEqual(classifyProviderError(quota), { kind: 'quota', retryable: false });
  assert.deepEqual(classifyProviderError(Object.assign(new Error('模型服务返回 HTTP 401 · invalid api key'), { status: 401 })), { kind: 'auth', retryable: false });
  assert.deepEqual(classifyProviderError(Object.assign(new Error('模型服务返回 HTTP 429 · too many requests'), { status: 429 })), { kind: 'rate_limit', retryable: true });
  assert.deepEqual(classifyProviderError(Object.assign(new Error('模型服务返回 HTTP 503 · service unavailable'), { status: 503 })), { kind: 'transient', retryable: true });
  assert.deepEqual(classifyProviderError(Object.assign(new Error('无法生成该内容'), { status: 400, providerCode: 'content_policy_violation' })), { kind: 'content_policy', retryable: false });
  assert.deepEqual(classifyProviderError(Object.assign(new Error('审核拒绝'), { status: 400, providerCode: 'content_policy_violation', retryable: false })), { kind: 'content_policy', retryable: false });
  assert.deepEqual(classifyProviderError(Object.assign(new Error('无效尺寸'), { status: 400, providerCode: 'invalid_size' })), { kind: 'unknown', retryable: false });
  assert.deepEqual(classifyProviderError(new Error('图片任务失败')), { kind: 'unknown', retryable: false });
});


test('各视频渠道的默认模型属于对应渠道', () => {
  const providers = listProviders();
  assert.equal(providers.find(provider => provider.id === 'agnes').defaults.video, 'agnes-video-2.5');
  assert.equal(providers.find(provider => provider.id === 'grsai').defaults.video, 'wan-3.0');
});
