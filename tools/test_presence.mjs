// Two independent browser sessions, a shared in-memory roster and no live writes.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-test-presence', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': '"true"' },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const token = randomBytes(32).toString('hex');
const user = { id: randomUUID(), username: 'Player One', visibility: 'username' };
const tabs = new Map();
const errors = [];
let browser;
try {
  await server?.listen();
  const address = new URL(target || server.resolvedUrls.local[0]);
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  async function open(width, signed) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const joins = [];
    page.setDefaultTimeout(30000);
    page.on('pageerror', err => errors.push(err.message));
    await page.clock.install();
    await page.addInitScript(token => {
      localStorage.setItem('jiuquest:v1', JSON.stringify({ adminSettings: { music: { enabled: false } } }));
      if (token) sessionStorage.setItem('jiuquest:session:v1', token);
    }, signed ? token : null);
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      const respond = json => route.fulfill({ json });
      // Production uses a separate API origin. Intercept it before allowing only local asset reads.
      if (url.pathname !== '/api/players' || req.method() !== 'POST') {
        if (req.method() !== 'GET') return route.abort();
        if (url.pathname.endsWith('/move-availability')) return respond({ version: 1, availability: {} });
        if (url.origin !== address.origin || req.resourceType() === 'media' || /\.(mp3|ogg|wav|m4a|jqm)$/i.test(url.pathname)) return route.abort();
        return route.continue();
      }
      const { action, mode, tab, version } = req.postDataJSON();
      if (action === 'status') return respond({ enabled: true });
      if (action === 'play-event') return respond({ ok: true });
      if (action === 'session') return respond({ user, version: 1, progress: null });
      if (action === 'save') return respond({ version: version + 1 });
      if (action === 'leaderboard') {
        const row = { character: 'Ace', name: null, matches: 1, wins: 0, belt: 'white', stripes: 0 };
        return respond({ leaders: [
          { ...row, place: 1, score: 21, online: [...tabs.values()].includes(true) },
          { ...row, place: 2, score: 20, online: false },
        ], weights });
      }
      if (action !== 'presence') {
        errors.push(action);
        return route.abort();
      }
      const mine = req.headers().authorization === 'Bearer ' + token;
      if (signed !== mine) errors.push('Unexpected session');
      if (mode === 'leave') {
        tabs.delete(tab);
        return respond({ ok: true });
      }
      if (mode === 'join') {
        joins.push(tab);
        tabs.set(tab, mine);
      }
      const entries = [...tabs.values()];
      return respond({ players: entries.includes(true) ? [{ name: user.username, mine }] : [],
        guests: entries.filter(signedIn => !signedIn).length });
    });
    await page.goto(address.href, { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /Online players/ });
    const dialog = page.getByRole('dialog', { name: 'Online players' });
    const count = n => page.locator('.online-players-trigger[data-status="ready"]').filter({ hasText: n + ' online' }).waitFor();
    const visibility = hidden => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    const transition = type => page.evaluate(type => {
      window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
    }, type);
    // Require an actual heartbeat, even when the visible roster does not change.
    async function presence(mode, act) {
      const [response] = await Promise.all([page.waitForResponse(response => {
        const req = response.request();
        if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/players') return false;
        const data = req.postDataJSON();
        return data.action === 'presence' && data.mode === mode;
      }), act()]);
      await response.finished();
      // Let the page consume the response and schedule its next heartbeat.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
      return response.request().postDataJSON().tab;
    }
    const renew = async (ms, id) => assert.equal(await presence('join', () => page.clock.fastForward(ms)), id);
    await trigger.waitFor();
    return { page, trigger, dialog, count, joins, visibility, transition, presence, renew };
  }

  const player = await open(1280, true);
  await player.count(1);
  let playerId = player.joins.at(-1);
  const visitor = await open(390, false);
  // Neither tab has received a click, key press or scroll.
  await visitor.count(2);
  let guestId = visitor.joins.at(-1);
  const bothOnline = () => assert.deepEqual(tabs, new Map([[playerId, true], [guestId, false]]));
  assert.ok(playerId && guestId && playerId !== guestId);
  bothOnline();
  await player.renew(125000, playerId);
  await visitor.renew(125000, guestId);
  bothOnline();
  await player.count(2);
  await visitor.count(2);
  await player.trigger.click();
  await player.dialog.getByText('You', { exact: true }).waitFor();
  await visitor.trigger.click();
  await visitor.dialog.getByText(user.username, { exact: true }).waitFor();
  assert.equal(await visitor.dialog.getByText('Online', { exact: true }).count(), 2);
  assert.equal(await visitor.dialog.getByRole('status').textContent(), '2 players online');
  assert.equal(await visitor.dialog.getByText('You', { exact: true }).count(), 0);
  assert.ok(await visitor.dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await visitor.page.keyboard.press('Escape');
  await visitor.page.getByRole('button', { name: 'Show top 100' }).click();
  const rankings = visitor.page.getByRole('dialog', { name: 'Top 100 fighters' });
  const online = rankings.locator('tr[data-place="1"] .leaderboard-online');
  await online.waitFor();
  assert.equal(await online.getAttribute('aria-label'), 'Player online');
  assert.ok(await online.evaluate(dot => {
    const [red, green, blue] = getComputedStyle(dot).backgroundColor.match(/\d+/g).map(Number);
    return green > red && green > blue;
  }), 'the leaderboard dot is green');
  assert.equal(await rankings.locator('.leaderboard-online').count(), 1);
  await player.dialog.getByText('1 guest', { exact: true }).waitFor();
  await player.page.keyboard.press('Escape');
  await player.page.locator('.activity-privacy').click();
  const privacy = player.page.getByRole('dialog', { name: 'Play history & privacy' });
  const share = privacy.getByRole('checkbox', { name: 'Show me in Online players' });
  assert.equal(await player.presence('leave', () => share.uncheck()), playerId);
  assert.deepEqual(tabs, new Map([[guestId, false]]));
  await player.count(1);
  assert.equal(await privacy.getByRole('checkbox', { name: /Allow play history/ }).isChecked(), true);
  await visitor.renew(16000, guestId);
  await visitor.count(1);
  await online.waitFor({ state: 'detached' });
  assert.equal(await rankings.locator('.leaderboard-online').count(), 0);
  playerId = await player.presence('join', () => share.check());
  bothOnline();
  await player.count(2);
  await privacy.getByRole('button', { name: 'Done' }).click();
  await visitor.renew(125000, guestId);
  await visitor.count(2);
  await online.waitFor();
  assert.equal(await rankings.locator('.leaderboard-online').count(), 1);
  await visitor.page.keyboard.press('Escape');
  await visitor.trigger.click();
  await visitor.dialog.getByText(user.username, { exact: true }).waitFor();
  await visitor.page.keyboard.press('Escape');
  await visitor.count(2);
  assert.equal(await visitor.presence('join', () => visitor.visibility(true)), guestId);
  const hiddenJoins = visitor.joins.length;
  await visitor.page.clock.fastForward(20000);
  assert.equal(visitor.joins.length, hiddenJoins, 'background tabs renew less often');
  await visitor.renew(11000, guestId);
  await visitor.renew(31000, guestId);
  assert.equal(await visitor.presence('join', () => visitor.visibility(false)), guestId);
  bothOnline();
  await visitor.count(2);

  assert.equal(await visitor.presence('leave', () => visitor.transition('pagehide')), guestId);
  const exitedJoins = visitor.joins.length;
  await visitor.visibility(true);
  await visitor.visibility(false);
  await visitor.page.clock.fastForward(125000);
  await player.renew(16000, playerId);
  await player.count(1);
  assert.equal(visitor.joins.length, exitedJoins, 'visibility changes cannot rejoin a departed page');
  assert.deepEqual(tabs, new Map([[playerId, true]]));
  guestId = await visitor.presence('join', () => visitor.transition('pageshow'));
  bothOnline();
  await visitor.count(2);
  await visitor.page.context().setOffline(true);
  await visitor.page.locator('.online-players-trigger[data-status="unavailable"]').waitFor();
  await visitor.page.locator('.leaderboard-online').waitFor({ state: 'detached' });
  assert.equal(await visitor.presence('join', () => visitor.page.context().setOffline(false)), guestId);
  bothOnline();
  await visitor.count(2);
  await visitor.page.locator('.leaderboard-online').waitFor();
  assert.deepEqual(errors, []);
  console.log('Desktop and phone passed open-tab presence, leaderboard dots, privacy, idle and background renewals, page exit, return and reconnect checks.');
} finally {
  await browser?.close();
  await server?.close();
}
