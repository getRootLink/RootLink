import test from 'node:test';
import assert from 'node:assert/strict';
import difyRoute from '../lib/dify-route.js';

const envKeys = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'DIFY_API_URL', 'DIFY_API_KEY'];
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
const userId = '22222222-2222-4222-8222-222222222222';
const conversationId = '11111111-1111-4111-8111-111111111111';
const todoIds = ['collect_surname', 'collect_generation', 'collect_origin', 'collect_dialect', 'collect_migration', 'collect_relics', 'analyze_location', 'match_intermediaries', 'contact_intermediaries'];
const answer = JSON.stringify({ message: 'ok', user_info: { surname: '', location: '', dialect: '', migration_info: '' }, analysis: '', intermediaries: [], todos: todoIds.map(id => ({ id, text: id, done: false })) });

test.afterEach(() => { for (const key of envKeys) { if (originalEnv[key] === undefined) delete process.env[key]; else process.env[key] = originalEnv[key]; } });
function makeRes() {
  const result = { headers: {}, statusCode: null, body: undefined, chunks: [], ended: false };
  return { result, writableEnded: false, headersSent: false, setHeader(k, v) { result.headers[k] = v; }, status(code) { result.statusCode = code; return this; }, json(body) { result.body = body; this.headersSent = true; return this; }, write(value) { result.chunks.push(value); this.headersSent = true; }, end() { result.ended = true; this.writableEnded = true; }, once() {}, off() {} };
}
function req(body = {}, token = 'access-token') { return { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body }; }
function setup() { process.env.SUPABASE_URL = 'https://supabase.example'; process.env.SUPABASE_SERVICE_KEY = 'supabase-key'; process.env.DIFY_API_URL = 'https://dify.example'; process.env.DIFY_API_KEY = 'dify-key'; }
function streamResponse() { const lines = [`data: ${JSON.stringify({ event: 'message', conversation_id: conversationId, answer })}\n\n`, `data: ${JSON.stringify({ event: 'message_end', conversation_id: conversationId })}\n\n`]; return { ok: true, body: { getReader() { let i = 0; return { async read() { return i < lines.length ? { done: false, value: new TextEncoder().encode(lines[i++]) } : { done: true }; }, async cancel() {} }; } } }; }

test('requires bearer authentication before contacting Dify', async () => {
  setup(); const calls = []; globalThis.fetch = async (...args) => { calls.push(args); return { ok: true, json: async () => ({}) }; };
  const res = makeRes(); await difyRoute(req({ text: 'q' }, null), res);
  assert.equal(res.result.statusCode, 401); assert.equal(calls.length, 0);
});

test('uses verified UUID as Dify user and forwards bounded archive context', async () => {
  setup(); const calls = [];
  globalThis.fetch = async (url, options = {}) => { calls.push({ url: String(url), options }); if (String(url).endsWith('/auth/v1/user')) return { ok: true, json: async () => ({ id: userId, email: 'user@example.com', email_confirmed_at: '2026-11-27T00:00:00Z' }) }; return streamResponse(); };
  const res = makeRes(); await difyRoute(req({ text: 'q', session_id: 'client-controlled', conversation_id: conversationId, lang: 'zh', archive_context: { user_info: { surname: 'Lin' }, todos: [] } }), res);
  assert.equal(res.result.statusCode, null); const dify = calls.at(-1); const body = JSON.parse(dify.options.body);
  assert.equal(body.user, userId); assert.equal(body.conversation_id, conversationId); assert.equal(body.inputs.lang, 'zh'); assert.equal(body.inputs.archive_context, JSON.stringify({ user_info: { surname: 'Lin' }, todos: [] }));
  assert.match(body.query, /Reply to the user in Chinese/); assert.match(body.query, /\n\nq$/);
});

test('chooses the current turn language while preserving the UI fallback', async () => {
  setup(); const calls = [];
  globalThis.fetch = async (url, options = {}) => { calls.push({ url: String(url), options }); if (String(url).endsWith('/auth/v1/user')) return { ok: true, json: async () => ({ id: userId, email: 'user@example.com', email_confirmed_at: 'yes' }) }; return streamResponse(); };
  for (const [text, uiLang, expected] of [['Please answer in Chinese', 'en', 'zh'], ['请用英文回答', 'zh', 'en'], ['你好，帮我找祖籍', 'en', 'zh'], ['Can you help me?', 'zh', 'en'], ['?', 'zh', 'zh']]) {
    calls.length = 0;
    const res = makeRes(); await difyRoute(req({ text, lang: uiLang }), res);
    const body = JSON.parse(calls.at(-1).options.body);
    assert.equal(body.inputs.lang, expected, text);
    assert.match(body.query, new RegExp(`Reply to the user in ${expected === 'zh' ? 'Chinese' : 'English'}`));
    assert.equal(body.query.endsWith(`\n\n${text}`), true);
  }
});

test('rejects invalid request fields before auth and requires explicit Dify configuration', async () => {
  setup(); let authCalls = 0; globalThis.fetch = async () => { authCalls++; return { ok: true, json: async () => ({}) }; };
  for (const body of [{ text: '' }, { text: 'q', lang: 'fr' }, { text: 'q', conversation_id: 'bad' }, { text: 'q', archive_context: [] }]) {
    const res = makeRes(); await difyRoute(req(body), res); assert.equal(res.result.statusCode, 400);
  }
  assert.equal(authCalls, 0);
  delete process.env.DIFY_API_KEY; const res = makeRes();
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ id: userId, email: 'user@example.com', email_confirmed_at: 'yes' }) });
  await difyRoute(req({ text: 'q' }), res); assert.equal(res.result.statusCode, 503);
});

test('rejects oversized archive context', async () => {
  setup(); const res = makeRes(); let calls = 0; globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({}) }; };
  await difyRoute(req({ text: 'q', archive_context: { user_info: { surname: 'x'.repeat(20_001) } } }), res);
  assert.equal(res.result.statusCode, 400); assert.equal(calls, 0);
});

test('workspace chat resolves only the selected owned project and conversation context', async () => {
  setup(); const calls = [];
  const projectId = '33333333-3333-4333-8333-333333333333';
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return { ok: true, json: async () => ({ id: userId, email: 'user@example.com', email_confirmed_at: 'yes' }) };
    if (String(url).includes('/rest/v1/')) {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get('owner_id'), `eq.${userId}`);
      if (parsed.pathname.endsWith('/ancestry_projects')) {
        assert.equal(parsed.searchParams.get('id'), `eq.${projectId}`);
        return { ok: true, json: async () => [{ family_info: { surname: 'Selected project' }, research_tasks: [] }] };
      }
      assert.equal(parsed.searchParams.get('project_id'), `eq.${projectId}`);
      assert.equal(parsed.searchParams.get('id'), `eq.${conversationId}`);
      return { ok: true, json: async () => [{ dify_conversation_id: '' }] };
    }
    return streamResponse();
  };
  const res = makeRes();
  await difyRoute(req({ text: 'q', workspace_project_id: projectId, workspace_conversation_id: conversationId,
    conversation_id: conversationId, archive_context: { user_info: { surname: 'Other project' } } }), res);
  const payload = JSON.parse(calls.at(-1).options.body);
  assert.equal(payload.conversation_id, '');
  assert.equal(JSON.parse(payload.inputs.archive_context).user_info.surname, 'Selected project');
});

test('missing workspace owner match prevents any Dify call', async () => {
  setup(); let difyCalls = 0;
  globalThis.fetch = async url => {
    if (String(url).endsWith('/auth/v1/user')) return { ok: true, json: async () => ({ id: userId, email: 'user@example.com', email_confirmed_at: 'yes' }) };
    if (String(url).includes('/rest/v1/')) return { ok: true, json: async () => [] };
    difyCalls++; return streamResponse();
  };
  const res = makeRes();
  await difyRoute(req({ text: 'q', workspace_project_id: userId, workspace_conversation_id: conversationId }), res);
  assert.equal(res.result.statusCode, 404);
  assert.equal(difyCalls, 0);
});
