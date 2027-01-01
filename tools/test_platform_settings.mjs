// Run with node tools/test_platform_settings.mjs. The two browsers share only
// the real settings handler and its in-memory store. No production requests.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { settingsHandler } from '../settings-service/handler.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
let browser;
const errors = [];
let published = { availability: {}, version: 0 };
let failNextWrite = false;
const handler = settingsHandler({
  env: { ADMIN_CODE_VERIFIER: verifier, ADMIN_SESSION_KEY: randomBytes(32).toString('hex') },
  read: async () => ({ snapshot: published, etag: String(published.version) }),
  write: async (next, etag) => {
    if (failNextWrite) {
      failNextWrite = false;
      throw new Error('Simulated storage outage');
    }
    if (etag !== String(published.version)) return false;
    published = next;
    return true;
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
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== address.origin || request.resourceType() === 'media') return route.abort();
    if (url.pathname === '/move-availability') {
      const auth = request.headers().authorization;
      if (!isAdmin && (auth || request.method() !== 'GET')) errors.push('Unexpected privileged player request');
      const result = await invoke(request.method(), request.postDataJSON(), session && auth === 'Bearer local' ? 'Bearer ' + session : auth);
      return route.fulfill(result);
    }
    return request.method() === 'GET' ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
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
  await button(page, 'Save Arena weights').waitFor();
}

async function save(page, name, field, status = 200) {
  const before = published.version;
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/move-availability') && res.request().method() === 'PUT'),
    button(page, name).click(),
  ]);
  assert.equal(response.status(), status);
  assert.deepEqual(Object.keys(response.request().postDataJSON()).sort(), [field, 'version']);
  assert.equal(published.version, status === 200 ? before + 1 : before);
  const panel = page.locator('.platform-save').filter({ has: button(page, name) });
  await panel.getByRole('status').filter({ hasText: status === 200 ? /saved for all players/ : /couldn’t confirm/i }).waitFor();
  if (status === 200) await waitForVersion(page);
}

async function waitForVersion(page) {
  await page.waitForFunction(version => JSON.parse(localStorage.getItem('jiuquest:published-moves:v1'))?.version === version, published.version);
}

async function refresh(page) {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitForVersion(page);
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
  await slider(admin, 'trainingBonus').fill('1.5');
  await slider(admin, 'submissionSpeed').fill('0');
  await slider(admin, 'pass').fill('1.17');
  failNextWrite = true;
  await save(admin, 'Save Arena weights', 'outcome', 503);
  assert.equal(await slider(admin, 'trainingBonus').inputValue(), '1.5', 'Failed save retains the draft');
  assert.equal((await cache(admin)).outcome, undefined, 'Failed save never reaches the confirmed cache');
  await save(admin, 'Save Arena weights', 'outcome');
  assert.equal(published.outcome.algorithm.submissionSpeed, 0);
  assert.equal(published.outcome.categoryWeights.pass, 1.17);
  await refresh(player);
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
  await refresh(player);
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
  await refresh(player);
  await track.filter({ hasText: 'New default' }).click();
  await player.locator('.player-track-menu button').filter({ hasText: 'Public title' }).click();
  await track.filter({ hasText: 'Public title' }).waitFor();
  await title(cards.first()).fill('Updated choice');
  await save(admin, 'Save music settings', 'music');
  await refresh(player);
  await track.filter({ hasText: 'Updated choice' }).waitFor();
  await cards.first().getByLabel('Show to players').uncheck();
  await save(admin, 'Save music settings', 'music');
  await refresh(player);
  await track.filter({ hasText: 'New default' }).waitFor();
  assert.equal(await player.locator('.music-toggle').getAttribute('aria-pressed'), 'false');

  // An edit to private notes advances the revision without changing any
  // public fields. An open draft must not overwrite that other admin's work.
  await volume.fill('0.42');
  const other = (await invoke('POST', { code })).json.token;
  const music = structuredClone(published.music);
  music.tracks[0].notes = 'Updated privately';
  assert.equal((await invoke('PUT', { version: published.version, music }, 'Bearer ' + other)).status, 200);
  await refresh(admin);
  await admin.getByRole('status').filter({ hasText: 'Another admin changed' }).waitFor();
  assert.ok(await button(admin, 'Save music settings').isDisabled());
  await button(admin, 'Discard music settings').click();
  assert.equal(await cards.first().getByLabel('Notes').inputValue(), 'Updated privately');
  assert.equal(await volume.inputValue(), '0.56');
  assert.doesNotMatch(JSON.stringify(await cache(admin)), /Updated privately/);
  assert.deepEqual(errors, []);
  console.log('Admin retry, shared Arena weights, mobile Insights, music visibility, mute, private fields, conflicts and reload passed.');
} finally {
  await browser?.close();
  await server.close();
}
