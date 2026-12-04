import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load() {
  const context = { window: {}, console };
  context.window = context;
  vm.runInNewContext(readFileSync(new URL('../public/institutions.js', import.meta.url), 'utf8'), context);
  return context.rootLinkInstitutions;
}

test('matches regional institutions and keeps national fallback separate', () => {
  const api = load();
  const regional = api.match('福建泉州');
  assert.equal(regional.status, 'regional_match');
  assert.equal(regional.regional_match_count, 2);
  assert.equal(JSON.stringify(regional.institutions.map(item => item.id)), JSON.stringify(['quanzhou_archives', 'fujian_library']));
  const fallback = api.match('未知县');
  assert.equal(fallback.status, 'national_fallback');
  assert.equal(fallback.regional_match_count, 0);
  assert.equal(fallback.institutions[0].id, 'national_library');
});

test('uses English word boundaries and traditional aliases', () => {
  const api = load();
  assert.equal(api.match('Shanghai').institutions[0].id, 'shanghai_library');
  assert.equal(api.match('ShanghaiX').status, 'national_fallback');
  assert.equal(api.match('江門臺山').institutions[0].id, 'jiangmen_archives');
});

test('rejects empty, non-string, and overlong input', () => {
  const api = load();
  for (const value of ['', null, 7, '泉州'.repeat(61)]) {
    assert.equal(api.match(value).status, 'national_fallback');
  }
});

test('renders text safely with fixed HTTPS links', () => {
  const api = load();
  function element(tag) {
    return { tag, children: [], firstChild: null, appendChild(child) { this.children.push(child); this.firstChild ||= child; }, removeChild() {}, set textContent(value) { this.text = String(value); }, get textContent() { return this.text || ''; } };
  }
  const document = { createElement: element };
  const container = element('section'); container.ownerDocument = document;
  const result = api.render('<img src=x onerror=alert(1)>', 'en', container);
  assert.equal(result.status, 'national_fallback');
  const allText = JSON.stringify(container);
  assert.match(allText, /国家图书馆古籍馆/);
  assert.doesNotMatch(allText, /<img|onerror/);
  const links = container.children[2].children[0].children.filter(child => child.tag === 'a');
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.match(link.href, /^https:\/\//);
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
  }
});
