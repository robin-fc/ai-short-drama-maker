import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_MODELS, generate, listProviders } from '../server/providers.mjs';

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
  const storyboard = JSON.stringify({ episodes: [{ title: '第一集', scenes: [{ title: '到站', description: '列车开进站台', duration: 6 }] }] });
  const seen = [];
  const request = async (url, init) => {
    const address = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    seen.push(address.pathname);
    assert.equal(init.headers.Authorization, 'Bearer test-agnes-key');
    switch (address.pathname) {
      case '/v1/chat/completions':
        assert.equal(body.model, DEFAULT_MODELS.plan.model);
        assert.match(body.messages[1].content, /雨夜列车/);
        return { choices: [{ message: { content: `\`\`\`json\n${storyboard}\n\`\`\`` } }] };
      case '/v1/images/generations':
        assert.equal(body.model, DEFAULT_MODELS.image.model);
        assert.equal(body.ratio, '9:16');
        assert.deepEqual(body.extra_body, { response_format: 'url' });
        assert.equal(body.response_format, undefined);
        return { data: [{ url: imageUrl }] };
      case '/v1/videos':
        assert.equal(body.model, DEFAULT_MODELS.video.model);
        assert.equal(body.mode, 'keyframe');
        assert.equal(body.first_frame, imageUrl);
        assert.equal(body.seconds, '6');
        return { id: 'task_1', video_id: 'video_2', status: 'queued' };
      case '/agnesapi':
        assert.equal(address.searchParams.get('video_id'), 'video_2');
        assert.equal(address.searchParams.get('model_name'), DEFAULT_MODELS.video.model);
        return { url: videoUrl, status: 'completed', seconds: '6' };
      default:
        assert.fail(`非预期的模型路径 ${address.pathname}`);
    }
  };

  const plan = await generate({ type: 'plan', input: { script: '雨夜列车' }, request });
  const shot = plan.episodes[0].scenes[0];
  const image = await generate({ type: 'image', prompt: shot.imagePrompt, input: { aspect: '9:16' }, request });
  const video = await generate({ type: 'video', prompt: shot.videoPrompt, input: { imageUrl: image.url, duration: shot.duration }, request });

  assert.deepEqual(video, { url: videoUrl, duration: 6 });
  assert.deepEqual(seen, ['/v1/chat/completions', '/v1/images/generations', '/v1/videos', '/agnesapi']);
  assert.equal(listProviders().find(provider => provider.id === 'agnes').configured, true);
});

test('Agnes 轮询失败时保留服务返回的原因', async (context) => {
  setEnv(context, 'AGNES_API_KEY', 'test-agnes-key');
  const request = async (_url, init) => init.method === 'POST'
    ? { video_id: 'video_3', status: 'queued' }
    : { status: 'failed', error: { message: '首帧文件已经过期' } };
  await assert.rejects(generate({ type: 'video', input: { imageUrl: 'https://example.com/old.png' }, request }), /首帧文件已经过期/);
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
