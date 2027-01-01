import test from 'node:test';
import assert from 'node:assert/strict';
import { canResumeGame, isNewRelease, readRelease, watchReleases } from '../src/releaseUpdate.js';

const current = { commit: 'a'.repeat(40), runId: '99' };
const next = { repository: 'bcastle1/Jiu-Quest', commit: 'b'.repeat(40), runId: '100' };
const tag = build => ({ content: build.commit, dataset: { run: build.runId } });

test('accept only a newer JiuQuest release, including an intentional rebuild of the same checkout', () => {
  assert.ok(isNewRelease(current, next));
  assert.ok(isNewRelease(current, { ...next, commit: current.commit }));
  for (const patch of [{ repository: 'other' }, { commit: 'short' }, { runId: '98' }, { runId: '99' },
    { runId: '1.2' }, { runId: null }, { runId: '100000000000000000000000' }]) {
    assert.equal(isNewRelease(current, { ...next, ...patch }), false);
  }
  assert.equal(isNewRelease(current, null), false);
});

test('a release restores only public views, cleans its address and backs off on stale HTML', () => {
  const clean = 'https://jiuquest.com/?engine=snapshot#definitions';
  const win = {
    document: { querySelector: () => tag(current) },
    history: { replaceState: (_, title, url) => assert.equal(url.href, clean) },
    location: { href: clean.replace('#', '&jq-release=99.12000&jq-view=profile#') },
  };
  assert.deepEqual(readRelease(win), { ...current, view: 'profile' });
  win.location.href = win.location.href.replace('99.', '100.').replace('profile', 'admin');
  const stale = readRelease(win);
  assert.equal(stale.view, undefined);
  assert.ok(stale.retryAfter > Date.now());
  win.location.href = 'http://localhost:5173/';
  assert.equal(readRelease(win), undefined);
  win.location.href = clean;
  win.document.querySelector = () => null;
  assert.equal(readRelease(win), undefined);
});

test('protect a match even off Arena, results, training, admin drafts, account flows and unsaved progress', () => {
  const game = { ready: true, view: 'dashboard', combat: {}, account: { canResume: () => true } };
  for (const view of ['profile', 'grappling', 'progress', 'combat', 'dashboard']) {
    assert.ok(canResumeGame({ ...game, view }));
  }
  for (const patch of [
    { combat: { active: true } }, { view: 'combat', combat: { result: { finished: true } } },
    { view: 'training' }, { view: 'admin' }, { adminOpen: true }, { saving: true }, { ready: false },
  ]) assert.equal(canResumeGame({ ...game, ...patch }), false);
  for (const patch of [
    { queue: { dirty: true } }, { queue: { error: new Error() } }, { syncError: 'Retry' },
    { user: { mustChangePassword: true } }, { recovery: true }, { canResume: () => false },
  ]) assert.equal(canResumeGame({ ...game, account: { ...game.account, ...patch } }), false);
});

// A browser with a controlled network and clock, including the point between
// checking the new entry script and navigating away from the current game.
function browser(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  const win = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { hidden: true, querySelector: () => null }),
    navigator: { onLine: true },
    location: { href: 'https://jiuquest.com/?engine=snapshot', replace: url => win.visits.push(url) },
    visits: [], calls: [], receipt: next, html: next, script: true, view: 'profile',
    setTimeout() {}, clearTimeout() {}, clearInterval() {},
    setInterval(check, ms) { win.check = () => { t.mock.timers.tick(ms); return check(); }; },
    DOMParser: class {
      parseFromString() {
        return { querySelector: selector => selector.startsWith('meta') ? tag(win.html)
          : { getAttribute: () => '/assets/index-test.js' } };
      }
    },
    async fetch(url, options) {
      assert.equal(options.cache, 'no-store');
      const path = new URL(url, win.location.href).pathname;
      win.calls.push(path);
      if (path === '/release.json') return { ok: true, json: () => win.receipt };
      if (path === '/') return { ok: true, text: () => '' };
      if (options.method !== 'HEAD' || path !== '/assets/index-test.js') throw new Error('Unexpected request');
      win.onScript?.();
      return { ok: win.script };
    },
  });
  win.stop = watchReleases(win, current, () => win.view, () => {});
  return win;
}

test('no navigation on a failed check, mixed CDN revisions, missing script, or a draft opened mid-check', async t => {
  const win = browser(t);
  win.document.hidden = false;
  win.receipt = Promise.reject(new Error('offline'));
  await win.check();
  win.receipt = next;
  win.html = current;
  await win.check();
  win.html = next;
  win.script = false;
  await win.check();
  win.script = true;
  win.onScript = () => { win.view = null; };
  await win.check();
  assert.deepEqual(win.visits, []);
  assert.equal(win.calls.filter(path => path.endsWith('.js')).length, 2);
  win.onScript = null;
  win.view = 'progress';
  await win.check();
  await win.check();
  assert.equal(win.visits.length, 1);
  const url = new URL(win.visits[0]);
  assert.equal(url.searchParams.get('jq-view'), 'progress');
  assert.match(url.searchParams.get('jq-release'), /^100\.\d+$/);
  assert.equal(url.searchParams.get('engine'), 'snapshot');
});

test('suspended or offline games do not poll, and unmount cancels an in-flight switch', async t => {
  const win = browser(t);
  await win.check();
  win.navigator.onLine = false;
  win.document.hidden = false;
  await win.check();
  assert.deepEqual(win.calls, []);
  win.navigator.onLine = true;
  win.onScript = win.stop;
  await win.check();
  assert.deepEqual(win.visits, []);
  assert.deepEqual(win.calls, ['/release.json', '/', '/assets/index-test.js']);
});
