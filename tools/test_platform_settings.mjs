// Run with node tools/test_platform_settings.mjs. Independent browser profiles
// share the real settings handler, an in-memory store and a loopback SSE feed.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { settingsHandler } from '../settings-service/handler.js';
import { defaultNpcs } from '../src/storage.js';
import { defaultArenaSeconds } from '../src/arenaModes.js';
import { chooseOpponent, openOpponentList, selectedOpponentId } from './arena_opponent.mjs';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const streams = new Set();
const errors = [];
const events = new EventEmitter();
const within = name => once(events, name, { signal: AbortSignal.timeout(4000) });
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-platform-settings',
  plugins: [{
    name: 'loopback-settings-events',
    configureServer(vite) {
      vite.middlewares.use('/settings-events', (req, res) => {
        if (req.method !== 'GET' || req.headers.authorization || req.url !== '/') errors.push('Unexpected feed request');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        streams.add(res);
        const pulse = setInterval(() => res.write('event: pulse\ndata: {}\n\n'), 15000);
        res.on('close', () => { clearInterval(pulse); streams.delete(res); });
        res.write('event: ready\ndata: {}\n\n');
      });
    },
  }],
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
let browser;
let published = { availability: {}, version: 0 };
let failNextWrite = false;
let loseNextReply = false;
let holdPlayerRead;
let staleReads;
let notifications = 0;
const etag = () => published.version + '-' + (published.rivalVersion ?? 0);
const handler = settingsHandler({
  env: { ADMIN_CODE_VERIFIER: verifier, ADMIN_SESSION_KEY: randomBytes(32).toString('hex') },
  read: async () => ({ snapshot: published, etag: etag() }),
  write: async (next, expected) => {
    if (failNextWrite) {
      failNextWrite = false;
      throw new Error('Simulated storage outage');
    }
    if (expected !== etag()) return false;
    published = next;
    return true;
  },
  notify: async revision => {
    // The handler tolerates broker failures, so collect any mismatch for the final assertion.
    if (Object.keys(revision).length !== 2 || revision.version !== published.version
        || revision.rivalVersion !== (published.rivalVersion ?? 0)) errors.push('Invalid published revision');
    notifications++;
    // In a network interruption the editor may miss both the live event and the PUT reply.
    if (loseNextReply) return;
    for (const stream of streams) stream.write('event: settings\ndata: ' + JSON.stringify(revision) + '\n\n');
  },
});

async function invoke(method, body, authorization) {
  const result = { headers: {} };
  await handler({ method, body, headers: { origin: 'https://jiuquest.com', authorization, 'content-type': 'application/json' } }, {
    setHeader(key, value) { result.headers[key] = value; },
    status(status) { result.status = status; return this; },
    json(json) { result.json = json; },
    end() {},
  });
  return result;
}

async function device(isAdmin) {
  const address = new URL(server.resolvedUrls.local[0]);
  const session = isAdmin && (await invoke('POST', { code })).json.token;
  const context = await browser.newContext({
    viewport: { width: isAdmin ? 1440 : 390, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  if (!isAdmin) {
    // Observe actual EventSource delivery without replacing the browser API.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    cdp.on('Network.eventSourceMessageReceived', ({ eventName, data }) => {
      if (eventName === 'settings') {
        const { version, rivalVersion } = JSON.parse(data);
        events.emit('received-' + version + '-' + rivalVersion);
      }
    });
  }
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== address.origin || request.resourceType() === 'media') return route.abort();
    if (url.pathname === '/move-availability') {
      const auth = request.headers().authorization;
      if (!isAdmin && (auth || request.method() !== 'GET')) errors.push('Unexpected privileged player request');
      const result = await invoke(request.method(), request.postDataJSON(), session && auth === 'Bearer local' ? 'Bearer ' + session : auth);
      if (isAdmin && request.method() === 'PUT' && loseNextReply && result.status === 200) {
        loseNextReply = false;
        return route.abort('connectionreset');
      }
      if (!isAdmin && staleReads?.remaining && result.json.version > staleReads.snapshot.version) {
        staleReads.remaining--;
        return route.fulfill({ json: staleReads.snapshot });
      }
      if (!isAdmin && holdPlayerRead?.version === result.json.version && !result.json.rivalVersion) {
        events.emit('held');
        await holdPlayerRead.release.promise;
      }
      return route.fulfill(result);
    }
    return request.method() === 'GET' ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    window.__jqLiveSettingsForTests = true;
    localStorage.setItem('jiuquest:announcer', 'off');
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test', progress: { 'hip-toss': 10 } }],
      adminSettings: { music: { enabled: false, volume: 0.08 } },
    }));
  });
  address.searchParams.set('engine', 'snapshot');
  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const slider = (page, name) => page.getByRole('slider', { name, exact: true });
const cache = page => page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:published-moves:v1')));

async function openAdmin(page) {
  await page.locator('.corner-admin').click();
  await page.getByLabel('Access code').fill(code);
  await button(page, 'Open Admin').click();
  await button(page, 'Save Academy weights').waitFor();
}

async function save(page, name, field, status = 200) {
  const before = published.version;
  const sent = notifications;
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/move-availability') && res.request().method() === 'PUT'),
    button(page, name).click(),
  ]);
  assert.equal(response.status(), status);
  assert.deepEqual(Object.keys(response.request().postDataJSON()).sort(), [field, 'version']);
  assert.equal(published.version, status === 200 ? before + 1 : before);
  assert.equal(notifications, status === 200 ? sent + 1 : sent, 'Only committed saves should notify other devices');
  const panel = page.locator('.platform-save').filter({ has: button(page, name) });
  await panel.getByRole('status').filter({ hasText: status === 200 ? /saved for all players/ : /couldn’t confirm/i }).waitFor();
  if (status === 200) await waitForVersion(page);
}

async function waitForVersion(page) {
  // No reload, focus, online or visibility events. Allow less than even the Academy polling interval.
  await page.waitForFunction(({ version, rivalVersion }) => {
    const saved = JSON.parse(localStorage.getItem('jiuquest:published-moves:v1'));
    return saved?.version === version && saved.rivalVersion === rivalVersion;
  }, { version: published.version, rivalVersion: published.rivalVersion }, { timeout: 4000 });
}

try {
  await server.listen();
  browser = await chromium.launch({
    args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  const admin = await device(true);
  const player = await device(false);
  await button(player.getByRole('navigation', { name: 'Main' }), 'Insights').click();
  const credit = player.locator('.progress-row').filter({ hasText: 'Hip Toss' }).locator('.training-credit');
  await credit.filter({ hasText: '+4 training pts' }).waitFor();
  await openAdmin(admin);
  assert.equal(streams.size, 2, 'Both browser profiles are listening for live settings');
  await slider(admin, 'trainingBonus').fill('1.5');
  await slider(admin, 'submissionSpeed').fill('0');
  await slider(admin, 'pass').fill('1.17');
  failNextWrite = true;
  await save(admin, 'Save Academy weights', 'outcome', 503);
  assert.equal(await slider(admin, 'trainingBonus').inputValue(), '1.5', 'Failed save retains the draft');
  assert.equal((await cache(admin)).outcome, undefined, 'Failed save never reaches the confirmed cache');
  await save(admin, 'Save Academy weights', 'outcome');
  assert.equal(published.outcome.algorithm.submissionSpeed, 0);
  assert.equal(published.outcome.categoryWeights.pass, 1.17);
  await waitForVersion(player);
  await credit.filter({ hasText: '+6 training pts' }).waitFor();
  assert.deepEqual((await cache(player)).outcome, published.outcome);

  const easy = admin.getByRole('spinbutton', { name: 'Easy seconds', exact: true });
  await easy.fill('47');
  await button(admin, 'Music Generator').click();
  const cards = admin.locator('.track-card');
  const title = card => card.getByRole('textbox', { name: 'Title' });
  const volume = admin.getByRole('slider', { name: /Game Volume/ });
  await volume.fill('0.56');
  await title(cards.first()).fill('Public title');
  await cards.first().getByLabel('Notes').fill('Private notes');
  await cards.first().getByLabel('Source Reference').fill('Private source');
  await button(admin, 'Add Track').click();
  await title(cards.last()).fill('Hidden title');
  await save(admin, 'Save music settings', 'music');
  await waitForVersion(player);
  const track = player.locator('.player-track-trigger');
  await track.filter({ hasText: 'Public title' }).waitFor();
  const snapshot = await cache(player);
  assert.equal(snapshot.music.volume, 0.56);
  assert.deepEqual(snapshot.music.tracks.map(track => track.title), ['Public title']);
  assert.doesNotMatch(JSON.stringify(snapshot), /Private notes|Private source|Hidden title/);
  assert.doesNotMatch(JSON.stringify(await cache(admin)), /Private notes|Private source|Hidden title/);
  assert.equal(await player.locator('.music-toggle').getAttribute('aria-pressed'), 'false', 'Publication preserves mute');
  assert.deepEqual(snapshot.outcome, published.outcome);
  await credit.filter({ hasText: '+6 training pts' }).waitFor();
  assert.equal(published.arenaSeconds, undefined, 'Saving music leaves the timer unpublished');
  await button(admin, 'Admin Console').click();
  assert.equal(await easy.inputValue(), '47', 'An unrelated draft survives the library visit');

  // Reopen only the editor to check persisted private fields. The player stays on the same document.
  await admin.reload({ waitUntil: 'domcontentloaded' });
  await openAdmin(admin);
  assert.equal(await slider(admin, 'trainingBonus').inputValue(), '1.5');
  assert.equal(await slider(admin, 'submissionSpeed').inputValue(), '0');
  assert.equal(await slider(admin, 'pass').inputValue(), '1.17');
  await button(admin, 'Music Generator').click();
  await cards.nth(1).waitFor();
  assert.equal(await title(cards.nth(1)).inputValue(), 'Hidden title');
  assert.equal(await cards.first().getByLabel('Notes').inputValue(), 'Private notes');
  assert.equal(await volume.inputValue(), '0.56');

  // A device without a personal pick follows the default. A player who
  // explicitly chooses a different track keeps that choice across updates.
  await title(cards.nth(1)).fill('New default');
  await cards.nth(1).getByLabel('Show to players').check();
  await admin.getByLabel('Default Track').selectOption({ label: 'New default' });
  await save(admin, 'Save music settings', 'music');
  await waitForVersion(player);
  await track.filter({ hasText: 'New default' }).click();
  await player.locator('.player-track-menu button').filter({ hasText: 'Public title' }).click();
  await track.filter({ hasText: 'Public title' }).waitFor();
  await title(cards.first()).fill('Updated choice');
  await save(admin, 'Save music settings', 'music');
  await waitForVersion(player);
  await track.filter({ hasText: 'Updated choice' }).waitFor();
  await cards.first().getByLabel('Show to players').uncheck();
  await save(admin, 'Save music settings', 'music');
  await waitForVersion(player);
  await track.filter({ hasText: 'New default' }).waitFor();
  assert.equal(await player.locator('.music-toggle').getAttribute('aria-pressed'), 'false');

  // Confirm a bad hosted source is retried after an Admin repair, without playing any sound.
  await player.evaluate(() => {
    window.attempts = [];
    window.Audio = class {
      constructor(url) { this.url = url; }
      pause() {}
      async play() {
        window.attempts.push(this.url);
        if (this.url === '/broken.wav') throw new Error('Simulated audio failure');
      }
    };
  });
  const path = cards.nth(1).getByLabel('Audio URL or Path');
  await path.fill('/broken.wav');
  await save(admin, 'Save music settings', 'music');
  await waitForVersion(player);
  await player.locator('.music-toggle').click();
  await player.waitForFunction(() => window.attempts.includes('/broken.wav'), null, { timeout: 3500 });
  await player.locator('.music-toggle[aria-pressed="false"]').waitFor({ timeout: 3000 });
  await path.fill('/fixed.wav');
  await save(admin, 'Save music settings', 'music');
  await player.waitForFunction(() => window.attempts.includes('/fixed.wav'), null, { timeout: 4000 });
  await player.locator('.music-toggle[aria-pressed="true"]').click();

  // An edit to private notes advances the revision without changing any
  // public fields. An open draft must not overwrite that other admin's work.
  await volume.fill('0.42');
  const other = (await invoke('POST', { code })).json.token;
  const music = structuredClone(published.music);
  music.tracks[0].notes = 'Updated privately';
  assert.equal((await invoke('PUT', { version: published.version, music }, 'Bearer ' + other)).status, 200);
  await waitForVersion(admin);
  await admin.getByRole('status').filter({ hasText: 'Another admin changed' }).waitFor();
  assert.ok(await button(admin, 'Save music settings').isDisabled());
  await button(admin, 'Discard music settings').click();
  assert.equal(await cards.first().getByLabel('Notes').inputValue(), 'Updated privately');
  assert.equal(await volume.inputValue(), '0.56');
  assert.doesNotMatch(JSON.stringify(await cache(admin)), /Updated privately/);
  await waitForVersion(player);
  assert.doesNotMatch(JSON.stringify(await cache(player)), /Updated privately/);

  // Hold the timer read until the browser receives a roster-only update.
  // The older response must not strand the player on the old opponent.
  await button(player.getByRole('navigation', { name: 'Main' }), 'Academy').click();
  const modes = player.getByRole('group', { name: 'Academy mode' });
  await button(modes, 'Easy 30s').waitFor();
  holdPlayerRead = { version: published.version + 1, release: Promise.withResolvers() };
  const held = within('held');
  const timer = { version: published.version, availability: {}, arenaSeconds: { ...defaultArenaSeconds, easy: 43 } };
  assert.equal((await invoke('PUT', timer, 'Bearer ' + other)).status, 200);
  await held;
  const received = within('received-' + published.version + '-1');
  const roster = { rivalVersion: 0, rivals: [{ ...defaultNpcs[0], name: 'Kai Rivera', difficulty: 83 }] };
  assert.equal((await invoke('PUT', roster, 'Bearer ' + other)).status, 200);
  await received;
  holdPlayerRead.release.resolve();
  await waitForVersion(player);
  await button(modes, 'Easy 43s').waitFor({ timeout: 4000 });
  await player.locator('.arena-win-preview').filter({ hasText: 'Difficulty 83' }).waitFor({ timeout: 4000 });
  assert.equal((await cache(player)).rivals[0].name, 'Kai Rivera');
  // No listener can see this save. A reconnect must cover the gap without
  // relying on navigation or the Academy's periodic background refresh.
  for (const stream of streams) stream.end();
  streams.clear();
  const missed = { ...timer, version: published.version, arenaSeconds: { ...defaultArenaSeconds, easy: 51 } };
  assert.equal((await invoke('PUT', missed, 'Bearer ' + other)).status, 200);
  await waitForVersion(player);
  await button(modes, 'Easy 51s').waitFor({ timeout: 4000 });

  // Keep the player's opponent list open throughout creation and explicit saves.
  await waitForVersion(admin);
  const opponents = await openOpponentList(player);
  await button(admin, 'Admin Console').click();
  await easy.fill('49');
  await button(admin, 'Add Rival').click();
  await opponents.filter({ hasText: 'New Rival' }).waitFor({ timeout: 4000 });
  const editor = admin.locator('.npc-editor').last();
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  const saveCharacter = button(editor, 'Save character');
  const saved = editor.getByText('Saved for all players.', { exact: true });
  const writes = [];
  admin.on('request', request => {
    if (request.url().endsWith('/move-availability') && request.method() === 'PUT') writes.push(request.postDataJSON());
  });
  const initialRevision = published.rivalVersion;
  await name.fill('Robin Stone');
  await saveCharacter.click(); // No Enter or separate blur before saving.
  await saved.waitFor({ timeout: 4000 });
  await opponents.filter({ hasText: 'Robin Stone' }).waitFor({ timeout: 4000 });
  assert.equal(published.rivals.at(-1).name, 'Robin Stone');
  assert.equal(published.rivalVersion, initialRevision + 1);

  await admin.setViewportSize({ width: 390, height: 844 });
  await saveCharacter.scrollIntoViewIfNeeded();
  assert.ok(await saveCharacter.evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
  }), 'Save character fits on a phone screen');
  // A second click verifies the existing record without publishing a duplicate.
  await Promise.all([
    admin.waitForResponse(res => res.url().endsWith('/move-availability') && res.request().method() === 'GET', { timeout: 4000 }),
    saveCharacter.click(),
  ]);
  await saved.waitFor({ timeout: 4000 });

  failNextWrite = true;
  await name.fill('Robin Fox');
  await saveCharacter.click();
  await editor.getByText(/couldn’t|could not|retry|try again|failed/i).waitFor({ timeout: 4000 });
  assert.equal(await saved.count(), 0);
  assert.equal(await name.inputValue(), 'Robin Fox');
  assert.equal(published.rivals.at(-1).name, 'Robin Stone');
  assert.equal(await opponents.filter({ hasText: 'Robin Fox' }).count(), 0);
  await saveCharacter.click();
  await saved.waitFor({ timeout: 4000 });
  await opponents.filter({ hasText: 'Robin Fox' }).waitFor({ timeout: 4000 });

  // A committed change with no acknowledgement must be confirmed against the
  // server, not reported as a conflict or submitted a second time.
  loseNextReply = true;
  await name.fill('Robin Reed');
  const [readback] = await Promise.all([
    admin.waitForResponse(res => !loseNextReply && res.request().method() === 'GET' &&
      new URL(res.url()).pathname === '/move-availability', { timeout: 4000 }),
    saveCharacter.click(),
  ]);
  assert.equal((await readback.json()).rivals.at(-1).name, 'Robin Reed');
  await saved.waitFor({ timeout: 4000 });
  assert.equal((await cache(admin)).rivals.at(-1).name, 'Robin Reed');
  await new Promise(resolve => setTimeout(resolve, 500)); // Outlast the 300ms autosave debounce.
  assert.deepEqual(writes.map(body => body.rivals.at(-1).name), ['Robin Stone', 'Robin Fox', 'Robin Fox', 'Robin Reed']);
  assert.equal(published.rivalVersion, initialRevision + 3);
  assert.equal(published.arenaSeconds.easy, 51);
  assert.equal(await easy.inputValue(), '49', 'Saving a character preserves the unrelated timer draft');

  // Keep the selected rival on screen. Check the rendered portrait as well
  // as the name, first on the idle Academy and then during a timed exchange.
  const openedAt = await player.evaluate(() => performance.timeOrigin);
  const rivalId = published.rivals.at(-1).id;
  await chooseOpponent(player, rivalId);
  const card = player.locator('.arena-top .fighter-card.reverse');
  const preview = player.locator('.arena-win-preview');
  async function changeSelectedRival(nextName, color, difficulty) {
    const swatch = button(editor, 'NPC gi jacket ' + color);
    await swatch.click();
    await slider(editor, 'NPC difficulty').fill(String(difficulty));
    await name.fill(nextName);
    await saveCharacter.click();
    await saved.waitFor({ timeout: 4000 });
    await waitForVersion(player);
    await card.getByText(nextName, { exact: true }).waitFor({ timeout: 4000 });
    const jacket = card.locator('.unreal-athlete.is-ready [data-layer="jacket"]');
    assert.equal(await jacket.evaluate(node => node.style.backgroundColor),
      await swatch.evaluate(node => node.style.backgroundColor), 'The opponent portrait reflects the saved gi');
    assert.equal(published.rivals.at(-1).difficulty, difficulty);
  }
  await changeSelectedRival('Robin Frost', '#b61f2b', 62);
  assert.equal(await selectedOpponentId(player), rivalId);
  await preview.filter({ hasText: 'Difficulty 62' }).waitFor();
  await button(player, 'START').click();
  await player.locator('.combat-moves button[data-move-id="basic-punch"]').click();
  const steps = player.locator('.order-stack .order-card');
  await steps.nth(1).getByRole('button', { name: /^Move step 2 up/ }).click();
  const order = await steps.locator('p').allTextContents();
  const points = await preview.textContent();
  assert.match(points, /Difficulty 62/);
  const clock = player.locator('.sequence-actions [role="timer"]');
  await clock.filter({ hasNotText: '51s remaining' }).waitFor({ timeout: 4000 });
  const remaining = Number.parseInt(await clock.textContent(), 10);
  await changeSelectedRival('Robin Lane', '#1d7d68', 92);
  assert.deepEqual(await steps.locator('p').allTextContents(), order, 'The player keeps their current step order');
  const after = Number.parseInt(await clock.textContent(), 10);
  assert.ok(after <= remaining, 'The countdown did not reset');
  await clock.filter({ hasNotText: after + 's remaining' }).waitFor({ timeout: 4000 });
  const heading = player.locator('.arena-page-heading');
  await heading.getByText('Difficulty 92', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(await preview.locator('.arena-win-points').textContent(), '+97');
  assert.equal(await preview.locator('.arena-loss-points').textContent(), '+27');

  // Change only the slider while the same timed move is in progress.
  await slider(editor, 'NPC difficulty').fill('33');
  await saveCharacter.click();
  await saved.waitFor({ timeout: 4000 });
  await heading.getByText('Difficulty 33', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(await preview.locator('.arena-win-points').textContent(), '+38');
  assert.equal(await preview.locator('.arena-loss-points').textContent(), '+21');
  assert.deepEqual(await steps.locator('p').allTextContents(), order);
  assert.ok(Number.parseInt(await clock.textContent(), 10) <= after);

  // Publish from the other browser while this same punch is still on the clock.
  async function publishChanges() {
    await Promise.all([
      within('received-' + (published.version + 1) + '-' + published.rivalVersion),
      button(admin, 'Publish changes').click(),
    ]);
    await waitForVersion(player);
  }
  const traditional = admin.getByRole('spinbutton', { name: 'Traditional seconds', exact: true });
  await admin.getByRole('combobox', { name: 'Default Academy mode' }).selectOption('traditional');
  await traditional.fill('81');
  await admin.getByRole('spinbutton', { name: 'Completed match', exact: true }).fill('30');
  await publishChanges();
  await player.locator('.arena-mode').getByText('Traditional mode', { exact: true }).waitFor({ timeout: 4000 });
  const extended = Number.parseInt(await clock.textContent(), 10);
  assert.ok(extended > after && extended <= after + 30, 'Switching to a longer mode preserves elapsed time');
  assert.equal(await preview.locator('.arena-win-points').textContent(), '+53');
  assert.equal(await preview.locator('.arena-loss-points').textContent(), '+33');
  assert.deepEqual(await steps.locator('p').allTextContents(), order);

  // The first two reads after this event still return the prior publication.
  staleReads = { remaining: 2, snapshot: await cache(player) };
  await slider(admin, 'submissionSpeed').fill('1');
  await save(admin, 'Save Academy weights', 'outcome');
  await player.locator('.sequence-panel').getByText(/Perfect early submissions/).waitFor({ timeout: 4000 });
  assert.equal(staleReads.remaining, 0);
  await traditional.fill('1');
  await publishChanges();
  const log = player.getByRole('log', { name: 'Exchange history' });
  await log.filter({ hasText: 'Auto-submitted at 1.0s' }).waitFor({ state: 'attached', timeout: 4000 });
  assert.equal(await log.getByText(/Auto-submitted/).count(), 1, 'Shortening past elapsed time resolves the punch once');
  assert.equal(await clock.count(), 0);
  assert.equal(await player.evaluate(() => performance.timeOrigin), openedAt, 'No navigation needed');
  assert.deepEqual(errors, []);
  console.log('Live Admin saves passed for Insights, music, private edits and mid-match rivals, scoring, weights, mode and timers, including retries, reconnect and overlapping updates.');
} finally {
  holdPlayerRead?.release.resolve();
  await browser?.close();
  for (const stream of streams) stream.end();
  await server.close();
}
