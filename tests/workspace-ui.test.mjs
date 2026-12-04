import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadWorkspace(overrides = {}) {
  const elements = new Map();
  const messages = { innerHTML: '', classList: { add() {}, remove() {} }, appendChild(node) { this.lastChild = node; }, scrollHeight: 0 };
  const welcome = { style: {} };
  elements.set('messages', messages);
  elements.set('welcome', welcome);
  const document = {
    addEventListener() {},
    getElementById(id) { return elements.get(id) || null; },
    createElement() { return { className: '', innerHTML: '', children: [], appendChild(node) { this.children.push(node); } }; }
  };
  const context = { window: {}, document, fetch() { throw new Error('unexpected fetch'); }, console, ...overrides };
  context.window = context;
  vm.runInNewContext(readFileSync(new URL('../public/workspace.js', import.meta.url), 'utf8'), context);
  return context;
}

test('workspace view reset clears conversation scoped state', () => {
  const context = loadWorkspace();
  context.familyInfo = { 姓氏: '陈' };
  context.todos = [{ text: '查族谱', done: false }];
  context.difyConversationId = 'dify-1';
  context.conversationStarted = true;
  context.workspacePure.clearWorkspaceView();
  assert.equal(JSON.stringify(context.familyInfo), '{}');
  assert.equal(JSON.stringify(context.todos), '[]');
  assert.equal(context.difyConversationId, '');
  assert.equal(context.conversationStarted, false);
});

test('save target is stable until selection changes', () => {
  const context = loadWorkspace();
  context.rootLinkWorkspace.projectId = 'project-a';
  context.rootLinkWorkspace.conversationId = 'conversation-a';
  assert.equal(JSON.stringify(context.workspacePure.serializeTarget()), JSON.stringify({
    projectId: 'project-a', conversationId: 'conversation-a'
  }));
  context.rootLinkWorkspace.projectId = 'project-b';
  context.rootLinkWorkspace.conversationId = 'conversation-b';
  assert.equal(JSON.stringify(context.workspacePure.serializeTarget()), JSON.stringify({
    projectId: 'project-b', conversationId: 'conversation-b'
  }));
});

test('bootstrap maps camelCase list rows and does not create duplicate conversations', async () => {
  const context = loadWorkspace();
  const calls = [];
  context.currentUser = { id: 'user-1' };
  context.archiveHeaders = async () => ({ Authorization: 'Bearer test' });
  context.getArchivePayload = () => ({ familyInfo: {}, todos: [], conversation: [] });
  context.fetch = async (url, options) => {
    calls.push({ url, body: options?.body && JSON.parse(options.body) });
    if (calls.length === 1 || calls.length === 3) {
      return { ok: true, async json() { return { projects: [{ id: 'p-1', name: 'Roots' }], conversations: [{ id: 'c-1', projectId: 'p-1', title: 'First' }] }; } };
    }
    return { ok: true, async json() { return { data: { familyInfo: {}, todos: [], conversation: [], difyConversationId: '' } }; } };
  };
  await context.loadFromServer();
  assert.equal(context.rootLinkWorkspace.conversationId, 'c-1');
  assert.equal(calls.some(call => call.body?.action === 'create_conversation'), false);
  await context.loadFromServer();
  assert.equal(calls.filter(call => call.body?.action === 'create_conversation').length, 0);
});

test('failed conversation load pauses saves and leaves the view empty', async () => {
  const context = loadWorkspace();
  context.currentUser = { id: 'user-1' };
  context.archiveHeaders = async () => ({ Authorization: 'Bearer test' });
  context.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(options.body);
    if (body?.action === 'list') return { ok: true, async json() { return { projects: [{ id: 'p-1', name: 'Roots' }], conversations: [{ id: 'c-1', projectId: 'p-1', title: 'First' }] }; } };
    return { ok: false, status: 503, async json() { return {}; } };
  };
  await context.loadFromServer();
  assert.equal(context.rootLinkWorkspace.paused, true);
  assert.equal(context.rootLinkWorkspace.ready, false);
});

test('switching Auth identity clears visible data and invalidates the workspace', () => {
  let changed;
  const context = loadWorkspace({ _sb: { auth: { onAuthStateChange: fn => { changed = fn; } } } });
  context.currentUser = { id: 'alice' };
  context.familyInfo = { surname: 'synthetic' };
  context.rootLinkWorkspace.ready = true;
  context.rootLinkWorkspace.projectId = 'alice-project';
  changed('SIGNED_IN', { user: { id: 'bob' } });
  assert.equal(context.currentUser, null);
  assert.equal(context.rootLinkWorkspace.projectId, null);
  assert.equal(context.rootLinkWorkspace.paused, true);
  assert.equal(JSON.stringify(context.familyInfo), '{}');
});

test('import eligibility rejects loading, saving, workspace changes, and account changes', () => {
  const context = loadWorkspace();
  context.currentUser = { id: 'alice' };
  const workspace = context.rootLinkWorkspace;
  workspace.ready = true;
  workspace.projectId = 'project-a';
  workspace.conversationId = 'conversation-a';
  assert.equal(context.workspacePure.canImport('alice', 'project-a', 'conversation-a'), true);
  for (const state of [
    { isLoading: true },
    { saveInFlight: true },
    { saveQueued: true },
    { operationInFlight: true },
    { paused: true }
  ]) {
    Object.assign(context, { isLoading: false, ...('isLoading' in state ? state : {}) });
    Object.assign(workspace, { saveInFlight: false, saveQueued: false, operationInFlight: false, paused: false }, 'isLoading' in state ? {} : state);
    assert.equal(context.workspacePure.canImport('alice', 'project-a', 'conversation-a'), false);
  }
  Object.assign(workspace, { saveInFlight: false, saveQueued: false, operationInFlight: false, paused: false });
  context.isLoading = false;
  assert.equal(context.workspacePure.canImport('bob', 'project-a', 'conversation-a'), false);
  assert.equal(context.workspacePure.canImport('alice', 'project-b', 'conversation-a'), false);
  assert.equal(context.workspacePure.canImport('alice', 'project-a', 'conversation-b'), false);
});

test('workspace renderer sanitizes imported HTML when import clears Dify sessions', () => {
  const context = loadWorkspace();
  context.currentLang = 'en';
  context.workspacePure.renderConversation({
    familyInfo: { surname: 'Lin' },
    todos: [],
    difyConversationId: '',
    conversation: [{ role: 'agent', html: '<img src=x onerror=alert(1)><script>alert(2)</script><p>safe</p>' }]
  });
  assert.equal(context.difyConversationId, '');
  const rendered = context.document.getElementById('messages').lastChild.children[0].innerHTML;
  assert.match(rendered, /safe/);
  assert.doesNotMatch(rendered, /onerror|<script|<img/i);
});
