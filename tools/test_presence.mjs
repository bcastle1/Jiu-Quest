// Two independent browser sessions, a shared in-memory roster and no live writes.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';

const server = await createServer({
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
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  async function open(width, signed) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: 'reduce' });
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
      if (url.origin !== origin || req.resourceType() === 'media') return route.abort();
      if (url.pathname.endsWith('/move-availability')) return respond({ version: 1, availability: {} });
      if (url.pathname !== '/api/players') return route.continue();
      const { action, mode, tab, version } = req.postDataJSON();
      if (action === 'status') return respond({ enabled: true });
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
      if (mode === 'join') tabs.set(tab, mine);
      const entries = [...tabs.values()];
      return respond({ players: entries.includes(true) ? [{ name: user.username, mine }] : [],
        guests: entries.filter(signedIn => !signedIn).length });
    });
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /Online players/ });
    const dialog = page.getByRole('dialog', { name: 'Online players' });
    const count = n => trigger.filter({ hasText: n + ' online' }).waitFor();
    await trigger.waitFor();
    return { page, trigger, dialog, count };
  }

  const player = await open(1280, true);
  await player.count(1);
  await player.trigger.click();
  await player.dialog.getByText('You', { exact: true }).waitFor();
  const visitor = await open(390, false);
  await visitor.count(1);
  await visitor.trigger.click();
  await visitor.count(2);
  await visitor.dialog.getByText(user.username, { exact: true }).waitFor();
  assert.equal(await visitor.dialog.getByText('Active', { exact: true }).count(), 2);
  assert.equal(await visitor.dialog.getByText('You', { exact: true }).count(), 0);
  assert.ok(await visitor.dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await visitor.page.keyboard.press('Escape');
  await visitor.page.getByRole('button', { name: 'Show top 100' }).click();
  const rankings = visitor.page.getByRole('dialog', { name: 'Top 100 fighters' });
  const online = rankings.locator('tr[data-place="1"] .leaderboard-online');
  await online.waitFor();
  assert.equal(await rankings.locator('.leaderboard-online').count(), 1);
  await player.page.clock.fastForward(16000);
  await player.dialog.getByText('1 guest', { exact: true }).waitFor();
  await player.page.keyboard.press('Escape');
  await player.page.locator('.activity-privacy').click();
  const privacy = player.page.getByRole('dialog', { name: 'Play history & privacy' });
  const share = privacy.getByRole('checkbox', { name: 'Show me in Online players' });
  await share.uncheck();
  await player.count(1);
  assert.equal(await privacy.getByRole('checkbox', { name: /Allow play history/ }).isChecked(), true);
  await visitor.page.clock.fastForward(16000);
  await visitor.count(1);
  await online.waitFor({ state: 'detached' });
  assert.equal(await rankings.locator('.leaderboard-online').count(), 0);
  await share.check();
  await player.count(2);
  await privacy.getByRole('button', { name: 'Done' }).click();
  await visitor.page.clock.fastForward(125000);
  await visitor.count(1);
  await online.waitFor();
  assert.equal(await rankings.locator('.leaderboard-online').count(), 1);
  await visitor.page.keyboard.press('Escape');
  await visitor.trigger.click();
  await visitor.dialog.getByText(user.username, { exact: true }).waitFor();
  await visitor.page.keyboard.press('Escape');
  await visitor.count(2);
  await visitor.page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await visitor.page.locator('.online-players-trigger[data-status="loading"]').waitFor();
  await player.page.clock.fastForward(16000);
  await player.count(1);
  await visitor.page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await visitor.count(2);
  await visitor.page.context().setOffline(true);
  await visitor.page.locator('.online-players-trigger[data-status="unavailable"]').waitFor();
  await visitor.page.locator('.leaderboard-online').waitFor({ state: 'detached' });
  await visitor.page.context().setOffline(false);
  await visitor.count(2);
  await visitor.page.locator('.leaderboard-online').waitFor();
  assert.deepEqual(errors, []);
  console.log('Desktop and phone passed shared roster, leaderboard dots, privacy, idle, return, hide and reconnect checks.');
} finally {
  await browser?.close();
  await server.close();
}
