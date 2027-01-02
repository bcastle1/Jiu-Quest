// Run with node tools/check_release_update.mjs. Successive production bundles are
// served entirely by Playwright. No requests go to the live game or its APIs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, devices, webkit } from 'playwright';
import { build } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { defaultAdminSettings, defaultNpcs } from '../src/storage.js';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';
import { playToMount } from './arena_mount.mjs';

const origin = 'https://jiuquest.com';
const settings = 'https://jiuquest-settings.vercel.app';
const start = origin + '/?engine=snapshot&from=release-test#definitions';

const contentTypes = {
  html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png',
  svg: 'image/svg+xml', webp: 'image/webp', woff2: 'font/woff2',
};

async function bundle(letter, runId) {
  const commit = letter.repeat(40);
  process.env.VITE_JQ_BUILD = commit;
  process.env.GITHUB_RUN_ID = runId;
  const result = await build({
    cacheDir: 'node_modules/.vite-qa-update-' + letter,
    build: { copyPublicDir: false, write: false },
    logLevel: 'error',
  });
  const files = new Map([result].flat().flatMap(({ output }) => output.map(({ fileName, code, source }) => [
    '/' + fileName, {
      body: Buffer.from(code ?? source),
      contentType: contentTypes[fileName.split('.').at(-1)] ?? 'application/octet-stream',
    },
  ])));
  return { files, receipt: { repository: 'bcastle1/Jiu-Quest', commit, runId } };
}

const first = await bundle('a', '101');
const second = await bundle('b', '102');
const third = await bundle('c', '103');

// A single throw, one mounted submission, and no NPC variance give each
// player the same route to a 2–0 lead before the release.
const finish = allMoves.find(move => move.id === 'americana-armlock');
const ids = ['hip-toss', finish.id, 'trap-roll-escape'];
const published = {
  version: 1, availability: Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }])),
  arenaSeconds: { easy: 90, traditional: 75, legendary: 60 },
  rivalVersion: 1, rivals: [defaultNpcs[0]],
  outcome: { algorithm: { ...defaultAdminSettings.algorithm, npcVariance: 0 }, categoryWeights: defaultAdminSettings.categoryWeights },
};
const roster = (id, name) => ({
  selectedFighterId: id, gusStarterApplied: true,
  fighters: [{ id, name, watchedTechniques: ids, progress: { 'hip-toss': 10, [finish.id]: 50 } }],
});

async function checkMatch(page, player, publish, savedRoster, events) {
  const press = name => page.getByRole('button', { name, exact: true }).click();
  const cards = page.locator('.order-stack .order-card');
  const steps = () => cards.locator('> p').allTextContents();
  const timer = page.locator('.sequence-actions [role="timer"]');
  const remaining = async () => parseInt(await timer.textContent(), 10);
  const match = () => page.locator('.arena-top, .arena-roles dd, .arena-mode p, [role="log"] p, .sequence-panel h2').allTextContents();
  const before = events.length;
  await press('Academy');
  await page.getByRole('group', { name: 'Academy mode' }).getByRole('button', { name: /^Traditional / }).click();
  await press('START');
  await playToMount(page, true);
  // Use keyboard activation for controls below the mobile sticky navigation.
  await page.locator('.combat-moves button:enabled[data-move-id="' + finish.id + '"]').press('Enter');
  await cards.first().getByRole('button', { name: /^Move step 1 down/ }).press('Enter');
  await timer.filter({ hasText: /^7[0-3]s/ }).waitFor({ timeout: 5000 });
  const order = await steps();
  const active = await match();
  assert.equal(await page.locator('.round-core > span').textContent(), 'Exchange 3');
  assert.equal(await page.locator('.round-core > strong').textContent(), '2 : 0');
  assert.ok(active.includes('Traditional mode'));
  const left = await remaining();
  await publish(second);
  await timer.waitFor({ timeout: 5000 });
  assert.deepEqual(await match(), active, player + ' match, mode, position, score and history');
  assert.deepEqual(await steps(), order, player + ' partial sequence');
  const midMatch = await savedRoster();
  assert.deepEqual(midMatch.fighters.find(row => row.id === midMatch.selectedFighterId).arenaStreak,
    { moveId: 'arena-mount', count: 1 });
  const resumed = await remaining();
  assert.ok(resumed <= left && resumed >= left - 5, player + ' timer ' + left + ' -> ' + resumed);
  await timer.filter({ hasNotText: resumed + 's' }).waitFor({ timeout: 3000 });

  // Finish the resumed submission, then switch builds once more on the
  // result screen. Neither the record nor the play events can be credited twice.
  for (const [to, step] of finish.steps.entries()) {
    const from = (await steps()).indexOf(step);
    assert.ok(from >= to);
    for (let i = from; i > to; i--) await cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }).press('Enter');
  }
  await page.getByRole('button', { name: 'Submit sequence', exact: true }).press('Enter');
  const result = page.locator('.arena-outcome[data-finished="true"]');
  await result.locator('.arena-earned-points').waitFor();
  const outcome = await result.textContent();
  await publish(third);
  await result.locator('.arena-earned-points').waitFor({ timeout: 5000 });
  assert.equal(await result.textContent(), outcome);
  await page.waitForTimeout(800); // Allow any unintended repeat of the debounced save.
  const saved = await savedRoster();
  const fighter = saved.fighters.find(fighter => fighter.id === saved.selectedFighterId);
  assert.deepEqual([fighter.name, fighter.matches, fighter.wins, fighter.losses], [player, 1, 1, 0]);
  assert.deepEqual(fighter.arenaStreak, { moveId: finish.id, count: 1 });
  assert.deepEqual(events.slice(before), [
    ['match_start', first.receipt.commit], ['match_complete', second.receipt.commit],
  ]);
}

async function check(engine, options, device) {
  const browser = await engine.launch(options);
  try {
    let current = first;
    let staleShell = false;
    let sessions = 0;
    let version = 1;
    let progress = roster('player', 'Casey');
    const events = [];
    const navigations = [];
    const errors = [];
    const context = await browser.newContext({ ...device, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === settings) {
        const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (url.pathname === '/api/players' && request.method() === 'POST') {
          const body = request.postDataJSON();
          if (body.action === 'status') return route.fulfill({ headers, json: { enabled: false } });
          if (body.action === 'presence') return route.fulfill({ headers, json: body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 } });
          if (body.action === 'leaderboard') return route.fulfill({ headers, json: { leaders: [], weights } });
          if (body.action === 'session') {
            sessions++;
            // The guest view can mount before the signed-in player returns.
            await new Promise(resolve => setTimeout(resolve, 450));
            return route.fulfill({ headers, json: {
              user: { id: 'test', username: 'Casey', visibility: 'username' }, version, progress,
            } });
          }
          if (body.action === 'save') {
            if (body.version !== version) errors.push('Wrong save version');
            progress = body.progress;
            return route.fulfill({ headers, json: { version: ++version } });
          }
          if (body.action === 'play-event') {
            events.push([body.kind, body.build]);
            return route.fulfill({ headers, json: { ok: true } });
          }
        }
        if (url.pathname === '/api/move-availability' && request.method() === 'GET') {
          // A restored move must survive the initial empty list of techniques.
          await new Promise(resolve => setTimeout(resolve, 200));
          return route.fulfill({ headers, json: published });
        }
        errors.push('Unexpected API call ' + request.method() + ' ' + url.pathname);
        return route.abort();
      }
      if (url.origin !== origin || !['GET', 'HEAD'].includes(request.method()) || request.resourceType() === 'media') return route.abort();
      if (url.pathname === '/release.json') return route.fulfill({ json: current.receipt });
      if (request.isNavigationRequest()) navigations.push(url);
      if (staleShell && request.isNavigationRequest()) {
        staleShell = false;
        return route.fulfill(first.files.get('/index.html'));
      }
      const file = current.files.get(url.pathname === '/' ? '/index.html' : url.pathname);
      return file ? route.fulfill(file) : route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(guest => {
      // Exercise release checks independently of the optional Admin stream.
      // A finite HTTP fixture cannot keep a real EventSource connection open.
      Object.defineProperty(window, 'EventSource', { value: undefined });
      if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
        ...guest, adminSettings: { music: { enabled: false } },
      }));
    }, roster('test', 'Taylor'));
    const marker = release => page.locator('meta[name="jq-build"][content="' + release.receipt.commit + '"]');
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const checkReceipt = () => page.waitForResponse(response => new URL(response.url()).pathname === '/release.json',
      { timeout: 20000 });

    await page.goto(start, { waitUntil: 'domcontentloaded' });
    await marker(first).waitFor({ state: 'attached' });
    await page.locator('.corner-admin').click();
    const dialog = page.getByRole('dialog', { name: 'Admin Access' });
    const code = dialog.getByLabel('Access code');
    await code.fill('unfinished input');
    await page.waitForTimeout(1800);
    current = second;
    await Promise.all([checkReceipt(), focus()]);
    await page.waitForTimeout(2500); // Outlast a deferred check while the form is still open.
    assert.equal(navigations.length, 1, 'An open dialog must defer the update');
    assert.equal(await code.inputValue(), 'unfinished input');

    await dialog.getByRole('button', { name: 'Close' }).click();
    await marker(second).waitFor({ state: 'attached', timeout: 25000 });
    await page.locator('.corner-admin').waitFor();
    assert.equal(navigations.length, 2);
    assert.ok(navigations[1].searchParams.has('jq-release'), 'The new document bypasses stale cached HTML');
    assert.equal(page.url(), start, 'Only the release parameter is removed from the address');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')));
    assert.equal(saved.fighters.find(fighter => fighter.id === 'test').progress['hip-toss'], 10);
    await page.waitForTimeout(1800);
    await Promise.all([checkReceipt(), focus()]);
    await page.waitForTimeout(1000);
    assert.equal(navigations.length, 2, 'An unchanged release must not trigger another navigation');

    // A suspended tab can open a cached document whose JS has disappeared.
    staleShell = true;
    const stale = start.replace('release-test', 'stale-shell');
    await page.goto(stale, { waitUntil: 'commit' });
    await marker(second).waitFor({ state: 'attached' });
    await page.locator('.corner-admin').waitFor();
    assert.equal(navigations.length, 4, 'A missing entry bundle recovers automatically once');
    assert.equal(page.url(), stale);

    // Let a signed-in player receive a release on the normal timer, without
    // a click, focus event, or user-initiated navigation after publication.
    current = first;
    await page.evaluate(() => sessionStorage.setItem('jiuquest:session:v1', 'fixture'));
    const signedIn = start.replace('release-test', 'session');
    await page.goto(signedIn, { waitUntil: 'domcontentloaded' });
    const account = page.locator('.player-account-trigger[data-state="signed-in"]');
    await account.waitFor();
    await page.getByRole('button', { name: 'Profile', exact: true }).click();
    await page.locator('.view-profile').waitFor();
    current = second;
    await marker(second).waitFor({ state: 'attached', timeout: 25000 });
    await account.waitFor();
    await page.locator('.view-profile').waitFor();
    assert.equal(sessions, 2);
    assert.equal(page.url(), signedIn.split('#')[0]);
    assert.equal(navigations.length, 6);
    for (const signed of [true, false]) {
      if (!signed) await page.evaluate(() => sessionStorage.removeItem('jiuquest:session:v1'));
      current = first;
      const url = start.split('#')[0] + (signed ? '-player' : '-guest');
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      if (signed) await account.waitFor();
      const publish = async release => {
        const initial = navigations.length;
        const retry = !signed && release === second;
        staleShell = retry; // The first document served for this match will have a missing bundle.
        current = release; // No interaction, focus event, or manual reload.
        await marker(release).waitFor({ state: 'attached', timeout: 8000 });
        if (signed) await account.waitFor();
        await page.waitForURL(url);
        assert.equal(navigations.length, initial + (retry ? 2 : 1));
        const initialParams = navigations[initial].searchParams;
        assert.equal(initialParams.get('jq-view'), 'combat');
        assert.ok(initialParams.has('jq-release'));
        if (retry) {
          const recovered = navigations.at(-1).searchParams;
          assert.ok(recovered.has('jq-retry'));
          assert.equal(recovered.get('jq-release'), initialParams.get('jq-release'));
        }
      };
      await checkMatch(page, signed ? 'Casey' : 'Taylor', publish,
        () => signed ? progress : page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1'))), events);
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), 'passed automatic updates, dialog deferral, stale shell recovery, URL, guest progress, signed-in sections, timed Academy matches and exactly-once results.');
  } finally {
    await browser.close();
  }
}

await check(chromium, { args: ['--mute-audio', '--enable-unsafe-swiftshader'] }, { viewport: { width: 1280, height: 860 } });
if (process.env.JIUQUEST_WEBKIT || existsSync(webkit.executablePath())) {
  await check(webkit, { executablePath: process.env.JIUQUEST_WEBKIT }, devices['iPhone 13']);
}
