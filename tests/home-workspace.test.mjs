import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const controller = readFileSync(new URL('../public/home-workspace.js', import.meta.url), 'utf8');
const origin = 'https://rootlink.example';

function setup(path = '/') {
  const opened = [];
  const messages = [];
  const frames = [];
  const host = { append(frame) { frames.push(frame); } };
  const notice = { hidden: true };
  const section = { classList: { contains: () => opened.at(-1) === 'workspace' } };
  const handlers = new Map();
  const context = vm.createContext({
    URL, URLSearchParams,
    window: {
      location: new URL(path, origin),
      addEventListener: (name, callback) => handlers.set(name, callback),
    },
    history: { replaceState(_state, _title, url) { context.window.location = url; } },
    document: {
      addEventListener: (name, callback) => handlers.set(name, callback),
      getElementById: id => ({ 'workspace-host': host, 'sec-workspace': section, 'workspace-login-notice': notice }[id]),
      createElement: () => ({
        contentWindow: { postMessage: (data, target) => messages.push({ type: data.type, text: data.text, target }) },
        remove() { this.removed = true; }
      })
    },
    showSection: section => opened.push(section),
  });
  vm.runInContext(controller, context);
  const workspace = vm.runInContext("createHomeWorkspace(showSection, () => 'zh')", context);
  return { workspace, opened, frames, messages, handlers, location: () => context.window.location };
}

const session = id => ({ user: { id } });

test('only an authenticated user mounts the assistant, and draft stays out of URLs', () => {
  const { workspace, opened, frames, handlers, messages, location } = setup();
  workspace.open('我姓陈');
  assert.equal(opened.at(-1), 'profile');
  assert.equal(frames.length, 0);
  assert.equal(workspace.emailRedirectTo(), `${origin}/?workspace=1`);
  workspace.updateSession(session('A'));
  assert.equal(opened.at(-1), 'workspace');
  assert.equal(frames[0].src, '/agent.html?embedded=1');
  assert.equal(location().pathname, '/');
  const ready = { data: { type: 'rootlink:workspace-ready' }, source: frames[0].contentWindow };
  handlers.get('message')({ ...ready, origin: 'https://other.example' });
  handlers.get('message')({ ...ready, origin, source: {} });
  assert.equal(messages.length, 0);
  handlers.get('message')({ ...ready, origin });
  assert.deepEqual(messages, [{ type: 'rootlink:workspace-draft', text: '我姓陈', target: origin }]);
});

test('a mail callback opens the embedded workspace and account changes discard the old frame', () => {
  const { workspace, opened, frames, location } = setup('/?workspace=1');
  workspace.updateSession(null);
  assert.equal(frames.length, 0);
  workspace.updateSession(session('A'));
  assert.equal(location().search, '');
  workspace.updateSession(session('A'));
  assert.equal(frames.length, 1);
  workspace.updateSession(session('B'));
  assert.equal(frames[0].removed, true);
  assert.equal(opened.at(-1), 'profile');
  workspace.open();
  assert.equal(frames.length, 2);
  workspace.updateSession(null);
  assert.equal(frames[1].removed, true);
  assert.equal(opened.at(-1), 'profile');
});
