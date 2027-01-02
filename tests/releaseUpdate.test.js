import test from 'node:test';
import assert from 'node:assert/strict';
import { canResumeGame, isNewRelease, readRelease, watchReleases } from '../src/releaseUpdate.js';

import { gameForPlayer, resumeClock, sameSteps, saveReleaseGame, takeReleaseGame } from '../src/releaseGame.js';
import { applyArenaSettings } from '../src/arena/liveMatch.js';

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

test('allow live games and credited results while protecting pending saves, drafts and account flows', () => {
  const game = { ready: true, view: 'dashboard', combat: {}, account: { canResume: () => true } };
  for (const view of ['profile', 'grappling', 'progress', 'combat', 'dashboard', 'training', 'insights-training']) {
    assert.ok(canResumeGame({ ...game, view }));
  }
  assert.ok(canResumeGame({ ...game, combat: { active: true } }));
  assert.ok(canResumeGame({ ...game, combat: { result: { finished: true }, earnedBreakdown: {} } }));
  for (const patch of [
    { view: 'combat', combat: { result: { finished: true } } },
    { view: 'admin' }, { adminOpen: true }, { saving: true }, { ready: false },
  ]) assert.equal(canResumeGame({ ...game, ...patch }), false);
  for (const patch of [
    { queue: { dirty: true } }, { queue: { error: new Error() } }, { syncError: 'Retry' },
    { user: { mustChangePassword: true } }, { recovery: true }, { canResume: () => false },
  ]) assert.equal(canResumeGame({ ...game, account: { ...game.account, ...patch } }), false);
});

const match = {
  npc: { id: 'test-rival', name: 'Rival' }, round: 4, arenaKey: 'studio', active: true,
  position: 'mount-top', topSide: 'fighter', controlSide: 'fighter', arenaMode: 'easy', publishedMode: 'traditional',
  phase: 'ordering', selectedMoveId: 'americana', order: ['B', 'A'], orderDeadline: 30000, orderDurationMs: 30000,
  playerExchanges: 2, npcExchanges: 1, strikesLanded: { fighter: 1, opponent: 0 },
  log: [[{ side: 'fighter' }, ' lands a punch.']], greeting: false,
};
const training = { moveId: 'elbow-escape', order: ['B', 'C', 'A'], result: null };
function tab() {
  const storage = new Map();
  return {
    performance: { now: () => 8700.75 },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  };
}

// A browser with a controlled network and clock, including the point between
// checking the new entry script and navigating away from the current game.
function browser(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  const win = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { hidden: true, querySelector: () => null }),
    navigator: { onLine: true }, ...tab(), combat: match,
    location: { href: 'https://jiuquest.com/?engine=snapshot', replace: url => win.visits.push(url) },
    visits: [], calls: [], receipt: next, html: next, script: true, view: 'profile',
    setTimeout(fn, ms) { if (ms === 15000) win.stall = fn; return 1; }, clearTimeout() {}, clearInterval() {},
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
  win.stop = watchReleases(win, current, () => win.view && ({
    view: win.view, fighterId: 'fighter', userId: null, combat: win.combat, training,
  }), () => {}, (value, delay) => { win.switching = value; win.paused = delay; });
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

test('the last step edit wins, even when made during the bundle check, with exact time left after loading', async t => {
  const win = browser(t);
  win.document.hidden = false;
  win.view = 'combat';
  win.onScript = () => { win.combat = { ...match, order: ['A', 'B'] }; };
  await win.check();
  assert.ok(win.switching);
  const url = new URL(win.visits[0]);
  assert.deepEqual([...url.searchParams.keys()], ['engine', 'jq-release', 'jq-view']);
  assert.equal(takeReleaseGame(win, 'other'), undefined);
  t.mock.timers.tick(25000);
  win.document.querySelector = () => tag(next);
  win.history = { replaceState() {} };
  win.location.href = url.href;
  const { game } = readRelease(win);
  assert.equal(readRelease(win).game, undefined);
  assert.deepEqual(game.training, training);
  assert.equal(gameForPlayer(game, { id: 'player' }, 'fighter'), undefined);
  const restored = gameForPlayer(game, null, 'fighter').combat;
  assert.equal(restored.orderDeadline, null);
  const started = resumeClock(restored, 4000);
  assert.deepEqual(started, { ...win.combat, orderDeadline: 25299.25, secondsLeft: 22 });
  assert.equal(resumeClock(started, 6000), started);
  const rules = { defaultArenaMode: 'traditional', arenaSeconds: { easy: 20 } };
  const adjusted = applyArenaSettings(started, rules, started.npc, {}, 4000);
  assert.equal(adjusted.arenaMode, 'easy');
  assert.equal(adjusted.orderDeadline, 15299.25);
  assert.equal(adjusted.secondsLeft, 12);
  assert.deepEqual(adjusted.order, ['A', 'B']);
});

test('a stalled navigation is stopped before controls resume and the paused time is returned', async t => {
  const win = browser(t);
  win.document.hidden = false;
  await win.check();
  const ticket = new URL(win.visits[0]).searchParams.get('jq-release');
  assert.equal(win.switching, true);
  let stopped;
  win.stop = () => { stopped = win.switching; };
  win.performance.now = () => 23700.75;
  win.stall();
  assert.equal(stopped, true);
  assert.equal(win.switching, false);
  assert.equal(win.paused, 15000);
  assert.equal(takeReleaseGame(win, ticket), undefined);
});

test('no navigation if the checkpoint fails or a move is due to settle', async t => {
  const win = browser(t);
  win.document.hidden = false;
  win.combat = { ...match, orderDeadline: win.performance.now() };
  await win.check();
  win.combat = match;
  win.sessionStorage.setItem = () => {};
  await win.check();
  win.sessionStorage.setItem = () => { throw new Error('quota'); };
  await win.check();
  assert.equal(win.calls.filter(path => path.endsWith('.js')).length, 3);
  assert.deepEqual(win.visits, []);
  assert.ok(!win.switching);
});

test('only a matching account and fighter can resume a signed-in match, with no tokens or roster stored', () => {
  const win = tab();
  const ticket = '123.400';
  const source = { combat: match, training, userId: 'player', fighterId: 'fighter', accountVersion: 4, token: 'fixture', fighters: [] };
  assert.ok(saveReleaseGame(win, ticket, source));
  const game = takeReleaseGame(win, ticket);
  assert.equal(game.token, undefined);
  assert.equal(game.fighters, undefined);
  assert.equal(gameForPlayer(game, null, 'fighter'), undefined);
  assert.equal(gameForPlayer(game, { id: 'other' }, 'fighter'), undefined);
  assert.equal(gameForPlayer(game, { id: 'player' }, 'another'), undefined);
  assert.equal(gameForPlayer(game, { id: 'player' }, 'fighter'), game);
  assert.equal(gameForPlayer(game, { id: 'player' }, 'fighter', { version: 4 }), game);
  assert.equal(gameForPlayer(game, { id: 'player' }, 'fighter', { version: 5 }), undefined);
  assert.equal(takeReleaseGame(tab(), ticket), undefined);
});

test('obsolete or corrupt state is ignored, and changed step lists cannot grade old answers', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  const win = tab();
  const game = { combat: match, training, userId: null, fighterId: 'fighter' };
  assert.ok(saveReleaseGame(win, 'ticket', game));
  t.mock.timers.tick(11 * 60_000);
  assert.equal(takeReleaseGame(win, 'ticket'), undefined);
  win.sessionStorage.getItem = () => '{';
  assert.equal(takeReleaseGame(win, 'ticket'), undefined);
  win.sessionStorage.getItem = () => JSON.stringify({ ...game, ticket: 'ticket', savedAt: Date.now(), combat: {} });
  assert.equal(takeReleaseGame(win, 'ticket'), undefined);
  assert.ok(sameSteps(['B', 'A'], ['A', 'B']));
  assert.ok(!sameSteps(['B', 'A'], ['A', 'A']));
  assert.ok(!sameSteps(['B', 'A'], ['A', 'B', 'C']));
});
