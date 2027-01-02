// Exercise the real settings handler with isolated storage and browser
// sessions. No write or account request can reach the published site.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultNpcs, loadState, playerProgress } from '../src/storage.js';
import { defaultArenaSeconds } from '../src/arenaModes.js';
import { defaultLeaderboardWeights } from '../src/leaderboardWeights.js';
import { defaultBlockedWords } from '../src/nameModeration.js';
import { settingsHandler } from '../settings-service/handler.js';
import { chooseOpponent, openOpponentList, opponentChooser, selectedOpponentId } from './arena_opponent.mjs';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: {
    'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier),
    'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true'),
  },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
let browser;
const settings = {
  version: 7, availability: { 'hip-toss': { training: false } },
  arenaSeconds: defaultArenaSeconds, defaultArenaMode: 'traditional',
  leaderboardWeights: defaultLeaderboardWeights, blockedWords: defaultBlockedWords,
};
let published = { ...settings };
const errors = [];
const writes = [];
const handler = settingsHandler({
  env: { ADMIN_CODE_VERIFIER: verifier, ADMIN_SESSION_KEY: randomBytes(32).toString('hex') },
  read: async () => ({ snapshot: published, etag: String(published.rivalVersion ?? 0) }),
  write: async (next, etag) => {
    if (etag !== String(published.rivalVersion ?? 0)) return false;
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

async function device(label, width, fresh = false) {
  const address = new URL(target || server.resolvedUrls.local[0]);
  const session = server && (await invoke('POST', { code })).json.token;
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  const progress = playerProgress(loadState());
  progress.fighters[0].name = 'Private Player';
  page.setDefaultNavigationTimeout(120000);
  page.on('pageerror', error => errors.push(label + ': ' + error.message));
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/move-availability')) {
      const auth = request.headers().authorization;
      const body = request.postDataJSON();
      if (request.method() === 'PUT') {
        if (label !== 'Admin') errors.push('Unexpected roster write from ' + label);
        writes.push(body);
      }
      return route.fulfill(await invoke(request.method(), body, session && auth === 'Bearer local' ? 'Bearer ' + session : auth));
    }
    if (url.pathname.endsWith('/api/players')) {
      const { action, mode } = request.postDataJSON();
      if (action === 'presence') return route.fulfill({ json: mode === 'leave' ? { ok: true } : { players: [], guests: 0 } });
      if (action === 'session' && label === 'Player') return route.fulfill({
        json: { version: 1, user: { id: 'test-player', username: 'member' }, progress },
      });
      if (action === 'leaderboard') return route.fulfill({ json: { leaders: [], roster: [] } });
      return route.fulfill({ json: { enabled: false } });
    }
    if (request.method() !== 'GET' || url.origin !== address.origin || request.resourceType() === 'media') return route.abort();
    return route.continue();
  });
  if (!fresh) await page.addInitScript(label => {
    if (label === 'Player') sessionStorage.setItem('jiuquest:session:v1', 'test-player');
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'local', fighters: [{ id: 'local', name: 'Local ' + label, progress: { 'hip-toss': 9 } }],
      adminSettings: { music: { enabled: false, volume: 0.13 }, algorithm: { npcVariance: 11 } },
    }));
  }, label);
  address.searchParams.set('engine', 'snapshot');
  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  const name = fresh ? 'Gus' : label === 'Player' ? 'Private Player' : 'Local Admin';
  await page.locator('.fighter-select strong').filter({ hasText: name }).waitFor({ state: 'attached' });
  return page;
}

const rivalCard = page => page.locator('.arena-top .fighter-card.reverse');
async function arena(page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }).click();
  await opponentChooser(page).waitFor();
}
async function openAdmin(page) {
  await page.locator('.corner-admin').click();
  await page.getByLabel('Access code').fill(code);
  await page.getByRole('button', { name: 'Open Admin' }).click();
  await page.getByRole('button', { name: 'Add Rival' }).waitFor();
}

async function stancePixels(card) {
  const layer = card.locator('.stance-card-portrait');
  await layer.waitFor();
  return layer.evaluate(async node => {
    const image = new Image();
    image.src = node.style.backgroundImage.slice(4, -1).replace(/^["']|["']$/g, '');
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 60;
    canvas.getContext('2d').drawImage(image, 0, 0, 48, 60);
    return canvas.toDataURL();
  });
}

async function rivalPreview(editor) {
  const picker = editor.locator('.unreal-stances');
  const trigger = picker.locator('.image-select-trigger');
  await trigger.scrollIntoViewIfNeeded();
  const layer = '.stance-card-portrait[style*="blob:"]';
  await trigger.locator(layer).waitFor();
  await trigger.click();
  const options = picker.getByRole('option');
  const pictures = options.locator(layer);
  assert.equal(await pictures.count(), 5);
  assert.equal(new Set(await pictures.evaluateAll(items => items.map(item => item.style.backgroundImage))).size, 5);
  assert.equal(await options.and(picker.locator('[aria-selected="true"]')).locator(layer).getAttribute('style'),
    await trigger.locator(layer).getAttribute('style'), 'The selected pose matches this rival’s preview');
  const first = await stancePixels(options.first());
  const selected = await stancePixels(trigger);
  await trigger.press('Escape');
  return { first, selected };
}

// No explicit Publish action. Wait for the write caused by the edit itself.
async function edit(admin, action) {
  const before = published.rivalVersion ?? 0;
  const [response] = await Promise.all([
    admin.waitForResponse(res => res.url().endsWith('/move-availability') && res.request().method() === 'PUT'),
    action(),
  ]);
  assert.equal(response.status(), 200);
  const body = response.request().postDataJSON();
  assert.deepEqual(Object.keys(body).sort(), ['rivalVersion', 'rivals']);
  assert.equal(body.rivalVersion, before);
  assert.equal((await response.json()).rivalVersion, before + 1);
  assert.doesNotMatch(JSON.stringify(body.rivals), /Private |Local Admin|"fighters"|"adminSettings"|"music"|"algorithm"|"selectedOpponentId"|"progress"/);
}

async function refresh(page, event) {
  await page.bringToFront();
  if (event === 'online') await page.evaluate(() => window.dispatchEvent(new Event('online')));
  else await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

try {
  await server?.listen();
  browser = await chromium.launch({
    args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  const admin = await device('Admin', 1440);
  const player = await device('Player', 390);
  await arena(player);
  const playerOptions = await openOpponentList(player);
  assert.equal(await playerOptions.count(), defaultNpcs.length);
  const playerPictures = await Promise.all([0, 1].map(i => stancePixels(playerOptions.nth(i))));
  assert.ok(await stancePixels(opponentChooser(player)) === playerPictures[0], 'Closed picker shows the chosen rival');
  await player.keyboard.press('Escape');
  await openAdmin(admin);
  await admin.bringToFront();
  const rivals = admin.locator('.npc-editor');
  const firstPose = await rivalPreview(rivals.nth(0));
  const secondPose = await rivalPreview(rivals.nth(1));
  assert.ok(firstPose.first !== secondPose.first, 'The same stance shows different opponents in their respective menus');
  assert.ok(firstPose.selected === playerPictures[0] && secondPose.selected === playerPictures[1],
    'Academy pictures match the two opponents’ selected poses in Admin');
  const timer = admin.getByRole('spinbutton', { name: 'Easy seconds' });
  await timer.fill('41');
  assert.equal(writes.length, 0);
  await edit(admin, () => admin.getByRole('button', { name: 'Add Rival' }).click());
  assert.equal(published.rivals.length, defaultNpcs.length + 1);
  const added = published.rivals.at(-1);
  assert.equal(added.name, 'New Rival');
  const editor = admin.locator('.npc-editor').last();
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Kai Rivera');
  await edit(admin, () => name.press('Enter'));
  assert.equal(published.rivals.at(-1).id, added.id);
  const kai = options => options.filter({ hasText: 'Kai Rivera' });
  await refresh(player, 'online');
  await openOpponentList(player);
  await kai(playerOptions).waitFor();
  await chooseOpponent(player, added.id);
  await rivalCard(player).getByText('Kai Rivera', { exact: true }).waitFor({ state: 'attached' });

  const difficulty = card => card.getByRole('slider', { name: 'NPC difficulty' });
  // This fixture has no EventSource. Even without the stream an open Academy
  // must receive edits without a focus, visibility, or navigation event.
  await player.bringToFront();
  const openedAt = await player.evaluate(() => performance.timeOrigin);
  await edit(admin, () => difficulty(editor).fill('83'));
  assert.equal(published.rivals.find(npc => npc.id === added.id).difficulty, 83);
  await player.locator('.arena-win-preview').filter({ hasText: 'Difficulty 83' })
    .waitFor({ state: 'attached', timeout: 4500 });
  assert.equal(await player.evaluate(() => performance.timeOrigin), openedAt);

  const fresh = await device('Visitor', 1280, true);
  await arena(fresh);
  const freshOptions = await openOpponentList(fresh);
  await kai(freshOptions).waitFor();
  assert.equal(await kai(freshOptions).count(), 1);
  await fresh.keyboard.press('Escape');
  assert.notEqual(await selectedOpponentId(fresh), added.id, 'Opponent selection stays local');
  await openAdmin(fresh);
  const saved = fresh.locator('.npc-editor').filter({ has: fresh.getByRole('button', { name: 'Delete Kai Rivera' }) });
  assert.equal(await difficulty(saved).inputValue(), '83', 'A new Admin session sees the published difficulty');
  await arena(fresh);
  await edit(admin, () => editor.getByRole('combobox', { name: 'Belt' }).selectOption('blue'));
  assert.equal(published.rivals.find(npc => npc.id === added.id).difficulty, 83);
  await refresh(player, 'visibilitychange');
  await openOpponentList(player);
  await kai(playerOptions).filter({ hasText: 'Blue Belt' }).waitFor();
  await player.keyboard.press('Escape');
  assert.equal(await selectedOpponentId(player), added.id);
  await rivalCard(player).getByText(/Blue Belt/).waitFor({ state: 'attached' });
  await edit(admin, () => editor.getByRole('button', { name: 'Delete Kai Rivera' }).click());
  for (const page of [player, fresh]) {
    await refresh(page, 'online');
    const options = await openOpponentList(page);
    await kai(options).waitFor({ state: 'detached' });
    assert.equal(await options.count(), defaultNpcs.length);
    await page.keyboard.press('Escape');
    assert.notEqual(await selectedOpponentId(page), added.id);
  }
  await rivalCard(player).getByText(defaultNpcs[0].name, { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await timer.inputValue(), '41', 'An unrelated Admin draft survives automatic rival updates');
  assert.ok(await admin.getByRole('button', { name: 'Publish changes' }).isEnabled());
  assert.deepEqual(writes.map(body => body.rivalVersion), [0, 1, 2, 3, 4]);
  assert.deepEqual(errors, []);
  console.log('Automatic rival creation, renaming, difficulty, belt, removal and device isolation passed across three browser profiles.');
} finally {
  await browser?.close();
  await server?.close();
}
