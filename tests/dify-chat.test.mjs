import test from 'node:test';
import assert from 'node:assert/strict';
import { streamDifyChat } from '../lib/dify-chat.js';

const originalEnv = { DIFY_API_KEY: process.env.DIFY_API_KEY, DIFY_API_URL: process.env.DIFY_API_URL };
const conversationId = '11111111-1111-4111-8111-111111111111';
const todoIds = ['collect_surname', 'collect_generation', 'collect_origin', 'collect_dialect', 'collect_migration', 'collect_relics', 'analyze_location', 'match_intermediaries', 'contact_intermediaries'];
const validAnswer = JSON.stringify({ message: 'hello', user_info: { surname: '', location: '', dialect: '', migration_info: '' }, analysis: 'analysis', intermediaries: [], todos: todoIds.map(id => ({ id, text: id, done: false })) });
test.afterEach(() => { for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
function makeResponse() { const result = { headers: {}, chunks: [], ended: false }; return { result, setHeader(k, v) { result.headers[k] = v; }, write(v) { result.chunks.push(v); }, end() { result.ended = true; } }; }
function upstream(chunks, status = 200) { const encoded = chunks.map(value => new TextEncoder().encode(value)); return { ok: status >= 200 && status < 300, status, body: { getReader() { let i = 0; return { async read() { return i < encoded.length ? { done: false, value: encoded[i++] } : { done: true }; }, async cancel() {} }; } } }; }
function event(eventName, fields = {}) { return `data: ${JSON.stringify({ event: eventName, conversation_id: conversationId, ...fields })}\n\n`; }

test('buffers split message chunks and emits validated structured JSON after message_end', async () => {
  process.env.DIFY_API_KEY = 'server-secret'; process.env.DIFY_API_URL = 'https://dify.example/v1';
  const res = makeResponse(); let call; const full = event('message', { answer: validAnswer }) + event('message_end');
  const split = [full.slice(0, 19), full.slice(19, 47), full.slice(47)];
  await streamDifyChat({ userId: 'verified-user', query: 'find roots', lang: 'zh', archiveContext: { familyInfo: {} }, response: res, fetchImpl: async (url, options) => { call = { url, options }; return upstream(split); } });
  assert.equal(call.url, 'https://dify.example/v1/chat-messages');
  assert.equal(JSON.parse(call.options.body).inputs.archive_context, JSON.stringify({ familyInfo: {} }));
  assert.equal(JSON.parse(call.options.body).query, '[RootLink reply-language instruction: Reply to the user in Chinese. Keep the existing RootLink JSON/workflow output schema exactly; translate only user-facing text fields.]\n\nfind roots');
  assert.equal(JSON.parse(res.result.chunks[0].match(/^data: (.*)\n/)[1]).type, 'answer');
  assert.equal(JSON.parse(res.result.chunks[1].match(/^data: (.*)\n/)[1]).type, 'done');
});

test('does not accept workflow_finished or EOF as successful completion', async () => {
  process.env.DIFY_API_KEY = 'secret'; process.env.DIFY_API_URL = 'https://dify.example';
  for (const chunks of [[event('workflow_finished')], [event('message', { answer: validAnswer })]]) {
    const res = makeResponse();
    await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: res, fetchImpl: async () => upstream(chunks) }), /Incomplete Dify response/);
    assert.equal(JSON.parse(res.result.chunks.at(-1).match(/^data: (.*)\n/)[1]).type, 'error');
  }
});

test('rejects malformed upstream JSON and malformed structured answers', async () => {
  process.env.DIFY_API_KEY = 'secret'; process.env.DIFY_API_URL = 'https://dify.example';
  for (const chunks of [['data: {not-json}\n\n'], [event('message', { answer: '{"message":"missing schema"}' }), event('message_end')]]) {
    const res = makeResponse();
    await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: res, fetchImpl: async () => upstream(chunks) }), /Malformed Dify/);
    assert.doesNotMatch(res.result.chunks.join(''), /missing schema|not-json/);
  }
});

test('normalizes upstream errors, enforces limits, and requires explicit configuration', async () => {
  process.env.DIFY_API_KEY = 'secret'; process.env.DIFY_API_URL = 'https://dify.example';
  const errorRes = makeResponse();
  await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: errorRes, fetchImpl: async () => upstream([event('error', { message: 'private detail' })]) }), /Dify response failed/);
  assert.doesNotMatch(errorRes.result.chunks.join(''), /private detail/);
  const tooLarge = makeResponse();
  await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: tooLarge, maxEventBytes: 20, fetchImpl: async () => upstream([event('message', { answer: validAnswer })]) }), /exceeded limit/);
  delete process.env.DIFY_API_KEY;
  await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: makeResponse(), fetchImpl: async () => { throw new Error('must not call'); } }), /Dify service unavailable/);
});

test('leaves pre-stream response open for the parent to send an HTTP error', async () => {
  process.env.DIFY_API_KEY = 'secret'; process.env.DIFY_API_URL = 'https://dify.example';
  const res = makeResponse();
  await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: res, fetchImpl: async () => { throw new Error('transport detail'); } }), /Dify service unavailable/);
  assert.equal(res.result.ended, false);
  assert.equal(res.result.chunks.length, 0);
});

test('rejects unsafe URLs and oversized archive context', async () => {
  process.env.DIFY_API_KEY = 'secret'; process.env.DIFY_API_URL = 'http://remote.example';
  await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', response: makeResponse(), fetchImpl: async () => { throw new Error('must not call'); } }), /Dify service unavailable/);
  process.env.DIFY_API_URL = 'https://dify.example';
  await assert.rejects(() => streamDifyChat({ userId: 'u', query: 'q', archiveContext: 'x'.repeat(20_001), response: makeResponse(), fetchImpl: async () => { throw new Error('must not call'); } }), /archive_context is too large/);
});
