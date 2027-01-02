// Run with node tools/check_match_resume.mjs. All game and account data stays on loopback.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium, devices, webkit } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';
import { defaultAdminSettings, defaultNpcs } from '../src/storage.js';

const main = pathToFileURL(process.argv[1]).href === import.meta.url;
export const server = await createServer({
  configFile: false, cacheDir: main ? 'node_modules/.vite-match-resume' : 'node_modules/.vite-cross-device',
  esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': '"true"', 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': '"fixture"' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
export const finish = allMoves.find(move => move.id === 'americana-armlock');
const ids = ['hip-toss', finish.id, 'trap-roll-escape'];
const settings = {
  version: 1, rivalVersion: 1, rivals: [defaultNpcs[0]],
  availability: Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }])),
  arenaSeconds: { easy: 90, traditional: 75, legendary: 60 },
  outcome: { algorithm: { ...defaultAdminSettings.algorithm, npcVariance: 0 }, categoryWeights: defaultAdminSettings.categoryWeights },
};
// Deliberately give the guest and account the same fighter ID.
const roster = name => ({
  selectedFighterId: 'player', gusStarterApplied: true,
  fighters: [{ id: 'player', name, watchedTechniques: ids, progress: { 'hip-toss': 10, [finish.id]: 50 } }],
});

export function matchFixture() {
  const account = { user: { id: 'account', username: 'Casey', visibility: 'username' }, version: 1, progress: roster('Casey') };
  return { errors: [], events: [], account };
}

export async function matchDevice(browser, device, signed, fixture) {
  const { errors, events, account } = fixture;
  const url = server.resolvedUrls.local[0];
  const token = crypto.randomUUID();
  async function contextFor(storageState) {
    const context = await browser.newContext({ ...device, storageState, reducedMotion: 'reduce', serviceWorkers: 'block' });
    // Record the first painted timer before automation delays can consume another second.
    await context.addInitScript(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('jiuquest:arena:v1:'));
      const ms = key && JSON.parse(localStorage.getItem(key)).combat.remainingMs;
      if (!Number.isFinite(ms)) return;
      const observer = new MutationObserver(() => {
        const timer = document.querySelector('.sequence-actions [role="timer"]');
        if (!timer) return;
        window.restoredTimer = { saved: Math.ceil(ms / 1000), first: parseInt(timer.textContent, 10) };
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    // Serve ordinary Vite modules directly. Only API calls, media and outbound requests need interception.
    await context.route(target => !target.href.startsWith(url) || ['/move-availability', '/api/players'].includes(target.pathname)
      || /\.(mp3|m4a|ogg|wav|webm|mp4|jqm)$/i.test(target.pathname), async route => {
      const request = route.request();
      if (!request.url().startsWith(url)) return route.abort();
      const path = new URL(request.url()).pathname;
      const send = json => route.fulfill({ json });
      if (path === '/move-availability') {
        await new Promise(resolve => setTimeout(resolve, 250));
        return send(settings);
      }
      if (path !== '/api/players') return route.abort();
      const body = request.postDataJSON();
      const authenticated = request.headers().authorization === 'Bearer ' + token;
      if (body.action === 'status') return send({ enabled: true });
      if (body.action === 'presence') return send(body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 });
      if (body.action === 'leaderboard') return send({ leaders: [], weights });
      if (body.action === 'login') return send({ ...account, token });
      if (body.action === 'session' && authenticated) {
        await new Promise(resolve => setTimeout(resolve, 450));
        return send(account);
      }
      if (body.action === 'logout' && authenticated) return send({});
      if (body.action === 'save' && authenticated) {
        fixture.beforeSave?.();
        if (body.version !== account.version) return route.fulfill({ status: 409, json: { message: 'Another device saved newer progress.' } });
        account.progress = body.progress;
        return send({ version: ++account.version });
      }
      if (body.action === 'play-event' && authenticated === signed) {
        events.push(body.kind);
        return send({ ok: true });
      }
      errors.push('Unexpected player call ' + body.action);
      return route.abort();
    });
    return context;
  }

  let context = await contextFor({ cookies: [], origins: [{ origin: new URL(url).origin, localStorage: [
    { name: 'jiuquest:v1', value: JSON.stringify({ ...roster('Taylor'), adminSettings: { music: { enabled: false } } }) },
  ] }] });
  let page;
  const press = name => page.getByRole('button', { name, exact: true }).press('Enter');
  const cards = () => page.locator('.order-stack .order-card');
  const steps = () => cards().locator('> p').allTextContents();
  const timer = () => page.locator('.sequence-actions [role="timer"]');
  const remaining = async () => parseInt(await timer().textContent(), 10);
  const match = () => page.locator('.arena-top, .arena-roles dd, .arena-mode p, [role="log"] p, .sequence-panel h2').allTextContents();

  // During document teardown WebKit reports some cancelled loopback fetches
  // as access-control errors, even for assets from the same origin.
  let leaving = false;
  async function reload() {
    leaving = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    leaving = false;
  }
  async function close(relaunch = false) {
    leaving = true;
    await page.close();
    if (relaunch) {
      // Reconstruct this browser using only durable device data.
      const saved = await context.storageState();
      assert.ok(!JSON.stringify(saved).includes(token), 'Session token leaked into persistent storage');
      await context.close();
      context = await contextFor(saved);
    }
  }
  async function open() {
    leaving = false;
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => {
      if (leaving && browser.browserType() === webkit && error.message.startsWith('/' + new URL(url).host + '/')
          && error.message.endsWith(' due to access control checks.')) return;
      errors.push(error.message);
    });
    await page.goto(url + '?engine=snapshot', { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (!signed) return;
    await page.locator('.player-account-trigger[data-state="guest"]').waitFor();
    assert.equal(await page.locator('.view-combat').count(), 0, 'Account match exposed to guest');
    await press('Login');
    await page.getByLabel('Username or email').fill('Casey');
    await page.getByLabel('Password', { exact: true }).fill('fixture');
    await press('Log in');
    await page.locator('.player-account-trigger[data-state="signed-in"]').waitFor();
  }

  // Keyboard activation avoids the sticky mobile navigation covering a move.
  const choose = id => page.locator('.combat-moves button:enabled[data-move-id="' + id + '"]').press('Enter');
  async function submit(move) {
    for (const [to, step] of move.steps.entries()) {
      const from = (await steps()).indexOf(step);
      assert.ok(from >= to);
      for (let i = from; i > to; i--) await cards().nth(i).getByRole('button', { name: /^Move step \d+ up/ }).press('Enter');
    }
    await press('Submit sequence');
  }

  async function playToSubmission() {
    await press('Academy');
    await page.getByRole('group', { name: 'Academy mode' }).getByRole('button', { name: /^Traditional / }).press('Enter');
    await press('START');
    await choose('hip-toss');
    await submit(allMoves.find(move => move.id === 'hip-toss'));
    await press('Prepare Next Action');
    await choose('arena-mount');
    await press('Prepare Next Action');
    await choose(finish.id);
    await cards().first().getByRole('button', { name: /^Move step 1 down/ }).press('Enter');
    await timer().filter({ hasText: /^7[0-3]s/ }).waitFor({ timeout: 5000 });
    const state = await match();
    assert.equal(await page.locator('.round-core > span').textContent(), 'Exchange 3');
    assert.equal(await page.locator('.round-core > strong').textContent(), '2 : 0');
    assert.ok(state.includes('Traditional mode'));
    return state;
  }
  return { get page() { return page; }, open, close, reload, press, choose, cards, steps, timer, remaining, match,
    playToSubmission, submit, dispose: () => context.close() };
}

async function check(browser, device, signed) {
  const fixture = matchFixture();
  const { errors, events, account } = fixture;
  const game = await matchDevice(browser, device, signed, fixture);
  const { open, close, reload, press, cards, steps, timer, remaining, match, playToSubmission, submit } = game;
  await open();
  const state = await playToSubmission();

  for (const action of ['refresh', 'close', 'relaunch']) {
    // Close immediately after another edit, before the next timer tick.
    if (action === 'close') await cards().first().getByRole('button', { name: /^Move step 1 down/ }).press('Enter');
    const order = await steps();
    const left = await remaining();
    if (action === 'refresh') await reload();
    else {
      await close(action === 'relaunch');
      await new Promise(resolve => setTimeout(resolve, 3300));
      await open();
    }
    await timer().waitFor();
    assert.deepEqual(await match(), state, action + ' score, position and history');
    assert.deepEqual(await steps(), order, action + ' arranged steps');
    const resumed = await remaining();
    const { saved, first } = await game.page.evaluate(() => window.restoredTimer);
    assert.ok(first <= saved && first >= saved - 1, action + ' saved and first visible seconds ' + saved + ' -> ' + first);
    // Navigation can take time before pagehide. Only the persisted timer is
    // frozen, and the pre-navigation reading must never be reset to a full turn.
    assert.ok(first > 0 && first <= left + 1, action + ' remaining seconds ' + left + ' -> ' + first);
    await timer().filter({ hasNotText: resumed + 's' }).waitFor({ timeout: 3000 });
  }

  const { page } = game;
  await submit(finish);
  await page.locator('.arena-outcome[data-finished="true"] .arena-earned-points').waitFor();
  await page.waitForTimeout(800);
  await reload();
  if (signed) await page.locator('.player-account-trigger[data-state="signed-in"]').waitFor();
  await press('Academy');
  await page.locator('.combat-grid[data-phase="idle"]').waitFor();
  // Cancel the prompt once. The new match should still resume after a refresh.
  await press('START');
  page.once('dialog', dialog => dialog.dismiss());
  await press('End match');
  await reload();
  await page.locator('.combat-grid[data-phase="selecting"]').waitFor();
  page.once('dialog', dialog => dialog.accept());
  await press('End match');
  await page.locator('.combat-grid[data-phase="idle"]').waitFor();
  await reload();
  if (signed) await page.locator('.player-account-trigger[data-state="signed-in"]').waitFor();
  await press('Academy');
  await page.locator('.combat-grid[data-phase="idle"]').waitFor();
  const saved = signed ? account.progress : await page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')));
  const fighter = saved.fighters.find(row => row.id === saved.selectedFighterId);
  assert.deepEqual([fighter.name, fighter.matches, fighter.wins, fighter.losses], [signed ? 'Casey' : 'Taylor', 1, 1, 0]);
  assert.deepEqual(events, ['match_start', 'match_complete', 'match_start']);
  assert.deepEqual(errors, []);
  await game.dispose();
  console.log(browser.browserType().name(), signed ? 'signed-in' : 'guest', 'passed refresh, tab close, relaunch, single match credit and End match.');
}

async function run(engine, options, device) {
  const browser = await engine.launch(options);
  try {
    await Promise.all([false, true].map(signed => check(browser, device, signed)));
  } finally {
    await browser.close();
  }
}

if (main) {
  try {
    await server.listen();
    await run(chromium, { args: ['--mute-audio', '--enable-unsafe-swiftshader'] }, { viewport: { width: 1280, height: 860 } });
    if (process.env.JIUQUEST_WEBKIT || existsSync(webkit.executablePath())) {
      await run(webkit, { executablePath: process.env.JIUQUEST_WEBKIT }, devices['iPhone 13']);
    }
  } finally {
    await server.close();
  }
}
