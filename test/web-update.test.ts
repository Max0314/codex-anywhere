import assert from 'node:assert/strict';
import test from 'node:test';
import { claimReload, webBuild } from '../web/src/web-update.js';

test('compare the published app entry and stylesheet, ignoring partial, dev and login pages', () => {
  const html = '<script type="module" crossorigin src="/assets/index-Test_A-2.js"></script>' +
    '<link rel="stylesheet" href="/assets/index-styles_v1.css">';
  assert.equal(webBuild(html), 'Test_A-2.styles_v1');
  assert.notEqual(webBuild(html), webBuild(html.replace('styles_v1', 'styles_v2')));
  assert.equal(webBuild('<script type="module" src="/src/main.tsx"></script>'), '');
  assert.equal(webBuild('<form>Login</form>'), '');
  assert.equal(webBuild(html.replace('/assets/index-', 'https://example.org/assets/index-')), '');
  assert.equal(webBuild(html.split('<link')[0]), '');
});

test('a stale cache or alternating releases cannot cause a reload loop', () => {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
  };
  assert.equal(claimReload('one', storage, 1_000), true);
  assert.equal(claimReload('one', storage, 70_000), false);
  assert.equal(claimReload('two', storage, 20_000), false);
  assert.equal(claimReload('two', storage, 70_000), true);
  assert.equal(claimReload('two', storage, 700_000), true);
});
