import test from 'node:test';
import assert from 'node:assert/strict';
import workspaceHandler from '../api/workspace.js';

const originalFetch = globalThis.fetch;
const originalEnv = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY };
const ids = {
  project: '11111111-1111-4111-8111-111111111111',
  otherProject: '22222222-2222-4222-8222-222222222222',
  conversation: '33333333-3333-4333-8333-333333333333'
};

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}
function makeRes() {
  const result = { headers: {}, statusCode: null, body: undefined };
  return { result, setHeader(k, v) { result.headers[k] = v; }, status(c) { result.statusCode = c; return this; }, json(b) { result.body = b; return this; } };
}
function req(body = {}, token = 'alice') { return { method: 'POST', headers: { authorization: `Bearer ${token}` }, body }; }
function configure() { process.env.SUPABASE_URL = 'https://project.supabase.co'; process.env.SUPABASE_SERVICE_KEY = 'service'; }

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
});

test('workspace validates method, action, UUIDs, and object data before database writes', async () => {
  configure();
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return response({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'a@example.com', email_confirmed_at: '2026-01-01' }); };
  const methodRes = makeRes();
  await workspaceHandler({ method: 'GET', headers: {}, body: {} }, methodRes);
  assert.equal(methodRes.result.statusCode, 405);
  const badAction = makeRes();
  await workspaceHandler(req({}), badAction);
  assert.equal(badAction.result.statusCode, 400);
  const badId = makeRes();
  await workspaceHandler(req({ action: 'load', project_id: 'victim', conversation_id: ids.conversation }), badId);
  assert.equal(badId.result.statusCode, 400);
  assert.equal(calls.length, 2);
});

test('every list and mutation query is scoped to verified user owner', async () => {
  configure();
  const calls = [];
  const user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'alice@example.com', email_confirmed_at: '2026-01-01' };
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return response(user);
    if (options.method === 'POST') return response([{ id: ids.project, owner_id: user.id, name: 'P', family_info: {}, research_tasks: [], created_at: '', updated_at: '' }], 201);
    return response([]);
  };
  const list = makeRes();
  await workspaceHandler(req({ action: 'list' }), list);
  assert.equal(list.result.statusCode, 200);
  const listUrls = calls.slice(1).map((call) => new URL(call.url));
  assert.ok(listUrls.every((url) => url.searchParams.get('owner_id') === `eq.${user.id}`));
  const create = makeRes();
  await workspaceHandler(req({ action: 'create_project', name: 'Mine', owner_id: 'victim' }), create);
  assert.equal(create.result.statusCode, 201);
  assert.equal(JSON.parse(calls.at(-1).options.body).owner_id, user.id);
  assert.equal(calls.at(-1).options.headers.Prefer, 'return=representation');
});

test('cross-user project and conversation reads fail without successful empty data', async () => {
  configure();
  const user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'alice@example.com', email_confirmed_at: '2026-01-01' };
  globalThis.fetch = async (url) => String(url).endsWith('/auth/v1/user') ? response(user) : response([]);
  const res = makeRes();
  await workspaceHandler(req({ action: 'load', project_id: ids.otherProject, conversation_id: ids.conversation }), res);
  assert.equal(res.result.statusCode, 404);
  assert.deepEqual(res.result.body, { error: 'Workspace item not found' });
  assert.notDeepEqual(res.result.body, { data: {} });
});

test('rejects malformed verified owner IDs, Dify IDs, and oversized JSON before save RPC', async () => {
  configure();
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/auth/v1/user')) return response({ id: 'not-a-uuid', email: 'alice@example.com', email_confirmed_at: '2026-01-01' });
    return response([]);
  };
  const ownerRes = makeRes();
  await workspaceHandler(req({ action: 'list' }), ownerRes);
  assert.equal(ownerRes.result.statusCode, 502);
  assert.equal(calls.length, 1);

  const user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'alice@example.com', email_confirmed_at: '2026-01-01' };
  globalThis.fetch = async (url) => String(url).endsWith('/auth/v1/user') ? response(user) : response([{ id: ids.project, owner_id: user.id, family_info: {}, research_tasks: [] }]);
  const difyRes = makeRes();
  await workspaceHandler(req({ action: 'save', project_id: ids.project, conversation_id: ids.conversation, data: { difyConversationId: 'arbitrary-text' } }), difyRes);
  assert.equal(difyRes.result.statusCode, 400);
  const largeRes = makeRes();
  await workspaceHandler(req({ action: 'save', project_id: ids.project, conversation_id: ids.conversation, data: { blob: 'x'.repeat(1024 * 1024) } }), largeRes);
  assert.equal(largeRes.result.statusCode, 400);
});

test('save keeps project assignment server-controlled and writes split fields', async () => {
  configure();
  const user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'alice@example.com', email_confirmed_at: '2026-01-01' };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return response(user);
    if (String(url).includes('/ancestry_projects')) return response([{ id: ids.project, owner_id: user.id, name: 'P', family_info: {}, research_tasks: [], created_at: '', updated_at: '' }]);
    if (String(url).includes('/rpc/save_workspace_snapshot')) return response({ ok: true });
    return response([{ id: ids.conversation, owner_id: user.id, project_id: ids.project, title: 'C', dify_conversation_id: '', data: {} }]);
  };
  const res = makeRes();
  await workspaceHandler(req({ action: 'save', project_id: ids.project, conversation_id: ids.conversation, data: { familyInfo: { name: 'A' }, todos: ['task'], difyConversationId: '44444444-4444-4444-8444-444444444444', project_id: 'forged', answer: 3 } }), res);
  assert.equal(res.result.statusCode, 200);
  const rpc = calls.find((call) => String(call.url).includes('/rpc/save_workspace_snapshot'));
  const saved = JSON.parse(rpc.options.body);
  assert.equal(saved.p_data.project_id, 'forged');
  assert.equal(saved.p_owner_id, user.id);
  assert.equal(saved.p_project_id, ids.project);
  assert.equal(rpc.options.headers.Prefer, 'return=representation');
});

test('initialize reads latest verified legacy archive then calls atomic initializer', async () => {
  configure();
  const user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'a"lice@example.com', email_confirmed_at: '2026-01-01' };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return response(user);
    if (String(url).includes('/archives')) return response([{ data: { familyInfo: { name: 'A' }, todos: ['x'], difyConversationId: 'bad-id', messages: [{ role: 'user' }] } }]);
    if (String(url).includes('/rpc/initialize_workspace')) return response({ existed: false, project: { id: ids.project }, conversation: { id: ids.conversation } });
    return response([]);
  };
  const res = makeRes();
  await workspaceHandler(req({ action: 'initialize' }), res);
  assert.equal(res.result.statusCode, 200);
  const archive = new URL(calls[1].url);
  assert.equal(archive.searchParams.get('user_id'), `eq.${user.email}`);
  const rpc = calls.find((call) => call.url.includes('/rpc/initialize_workspace'));
  const body = JSON.parse(rpc.options.body);
  assert.equal(body.p_owner_id, user.id);
  assert.equal(body.p_legacy_data.difyConversationId, undefined);
  assert.deepEqual(body.p_legacy_data.messages, [{ role: 'user' }]);
  assert.equal(rpc.options.headers.Prefer, 'return=representation');
});

test('initialize does not call RPC when legacy archive read fails', async () => {
  configure();
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/auth/v1/user')) return response({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'a@example.com', email_confirmed_at: '2026-01-01' });
    return response({ error: 'upstream' }, 500);
  };
  const res = makeRes();
  await workspaceHandler(req({ action: 'initialize' }), res);
  assert.equal(res.result.statusCode, 502);
  assert.equal(calls.filter((url) => url.includes('/rpc/')).length, 0);
});

test('foreign project and conversation IDs cannot reach destructive mutations', async () => {
  configure();
  const user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'alice@example.com', email_confirmed_at: '2026-01-01' };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return response(user);
    return response([]);
  };
  const cases = [
    { action: 'create_conversation', project_id: ids.otherProject, title: 'forged' },
    { action: 'rename_project', project_id: ids.otherProject, name: 'forged' },
    { action: 'delete_project', project_id: ids.otherProject },
    { action: 'rename_conversation', conversation_id: ids.conversation, title: 'forged' },
    { action: 'delete_conversation', conversation_id: ids.conversation },
    { action: 'save', project_id: ids.otherProject, conversation_id: ids.conversation, data: { conversation: [] } }
  ];
  for (const body of cases) {
    const res = makeRes();
    await workspaceHandler(req(body), res);
    assert.equal(res.result.statusCode, 404, body.action);
  }
  assert.equal(calls.filter(({ options }) => ['POST', 'PATCH', 'DELETE'].includes(options.method)).length, 0);
});

test('save validates conversation array and Dify ID type before workspace lookup', async () => {
  configure();
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/auth/v1/user')) return response({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'a@example.com', email_confirmed_at: '2026-01-01' });
    return response([]);
  };
  for (const data of [{ conversation: {} }, { difyConversationId: 42 }]) {
    const res = makeRes();
    await workspaceHandler(req({ action: 'save', project_id: ids.project, conversation_id: ids.conversation, data }), res);
    assert.equal(res.result.statusCode, 400);
  }
  assert.equal(calls.filter((url) => url.includes('/rest/v1/')).length, 0);
});
