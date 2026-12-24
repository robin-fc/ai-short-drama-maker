import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport } from '../server/transport.mjs';
import { classifyProviderError } from '../server/providers.mjs';

test('内容审核拒绝保留渠道错误码、参数、请求 ID 和原始响应，不泄露凭据', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: {
    code: 'content_policy_violation', type: 'invalid_request_error', param: 'prompt',
    message: '无法生成该内容，请修改提示词后重试 (request id: upstream-request)',
  } }, { status: 400, headers: { 'x-request-id': 'gateway-request' } }));
  const logs = [];
  const request = createTransport({ type: 'image' }, async log => logs.push(structuredClone(log)));
  await assert.rejects(request('https://model.invalid/images/generations', {
    method: 'POST', headers: { authorization: 'Bearer private-fixture-key' }, body: JSON.stringify({ prompt: '镜头内容' }),
  }), error => {
    assert.equal(error.status, 400);
    assert.equal(error.providerCode, 'content_policy_violation');
    assert.equal(error.providerParam, 'prompt');
    assert.equal(error.requestId, 'gateway-request');
    assert.match(error.message, /upstream-request/);
    assert.deepEqual(classifyProviderError(error), { kind: 'content_policy', retryable: false });
    return true;
  });
  const log = logs.at(-1);
  assert.equal(log.status, 'error');
  assert.equal(log.response.error.code, 'content_policy_violation');
  assert.equal(log.requestId, 'gateway-request');
  assert.doesNotMatch(JSON.stringify(logs), /private-fixture-key/);
});
