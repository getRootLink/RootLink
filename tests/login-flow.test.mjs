import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('// 页面加载时检查登录状态'), html.indexOf('// Quick Start -> Agent'));

function setup(overrides = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', disabled: false, style: {}, textContent: '' });
    return elements.get(id);
  };
  const alerts = [];
  const otpCalls = [];
  const sessions = [];
  let listener;
  const auth = {
    getSession: async () => ({ data: { session: null } }),
    onAuthStateChange: callback => { listener = callback; },
    signInWithOtp: async payload => { otpCalls.push(payload); return { error: null }; },
    signOut: async () => ({ error: null }),
    ...overrides
  };
  const context = vm.createContext({
    currentLang: 'zh', _sb: { auth }, alert: value => alerts.push(value),
    window: { origin: 'https://rootlink.example', rootLinkHomeWorkspace: {
      emailRedirectTo: () => 'https://rootlink.example/?workspace=1',
      updateSession: session => sessions.push(session)
    } },
    document: { getElementById: element, querySelector: element },
    URL
  });
  vm.runInContext(source, context);
  element('email-input').value = 'synthetic@example.com';
  return { context, element, alerts, otpCalls, sessions, notify: session => listener('SIGNED_IN', session) };
}

test('sending without a browser event restores the button and explains link sign-in', async () => {
  const { context, element } = setup();
  await context.sendOtp();
  assert.equal(element('#step-email button').disabled, false);
  assert.equal(element('step-otp').style.display, 'block');
  assert.match(element('otp-hint').textContent, /登录链接/);
  assert.doesNotMatch(element('otp-hint').textContent, /之后登录/);
});

test('send uses the explicit workspace redirect and restores the button', async () => {
  const { context, element, otpCalls } = setup();
  await context.sendOtp();
  assert.equal(element('#step-email button').disabled, false);
  assert.equal(otpCalls[0].options.shouldCreateUser, true);
  assert.equal(otpCalls[0].options.emailRedirectTo, 'https://rootlink.example/?workspace=1');
});

test('send transport error restores the button and does not open the next step', async () => {
  const { context, element, alerts } = setup({ signInWithOtp: async () => { throw Error('network'); } });
  await context.sendOtp();
  assert.equal(element('#step-email button').disabled, false);
  assert.notEqual(element('step-otp').style.display, 'block');
  assert.match(alerts[0], /失败/);
});

test('failed resend is never reported as successful', async () => {
  const { context, alerts } = setup({ signInWithOtp: async () => ({ error: { message: 'rate limited' } }) });
  await context.resendOtp();
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /失败/);
});

test('resend uses the same explicit redirect options as send', async () => {
  const { context, otpCalls } = setup();
  await context.resendOtp();
  assert.equal(otpCalls[0].options.shouldCreateUser, true);
  assert.equal(otpCalls[0].options.emailRedirectTo, 'https://rootlink.example/?workspace=1');
});

test('link-only flow removes code verification UI and handler', () => {
  assert.doesNotMatch(html, /id="otp-input"/);
  assert.doesNotMatch(html, /function verifyOtp\s*\(/);
});

test('auth event synchronizes the profile after email-link sign-in and logout', () => {
  const { notify, element } = setup();
  notify({ user: { email: 'synthetic@example.com' } });
  assert.equal(element('profile-view').style.display, 'block');
  notify(null);
  assert.equal(element('profile-view').style.display, 'none');
  assert.equal(element('login-view').style.display, 'block');
});

test('failed logout keeps the existing profile visible', async () => {
  const { context, notify, element, alerts } = setup({ signOut: async () => ({ error: Error('network') }) });
  notify({ user: { email: 'synthetic@example.com' } });
  await context.doLogout();
  assert.equal(element('profile-view').style.display, 'block');
  assert.match(alerts[0], /退出失败/);
});

test('inline scripts parse', () => {
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!attributes.includes('src=') && !attributes.includes('application/ld+json')) new vm.Script(body);
  }
});
