// Local player requests stay in memory. To exercise a published release, set
// JIUQUEST_VERIFY_ACTIVITY_COMMIT to its exact revision. Only explicitly
// tagged anonymous test events may be sent to the production player service.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';

const live = process.env.JIUQUEST_VERIFY_ACTIVITY_COMMIT;
if (live) assert.match(live, /^[0-9a-f]{40}$/);
const revision = live || 'e'.repeat(40);
const server = live ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-test-activity', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime',
    'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': '"true"', 'import.meta.env.VITE_JQ_BUILD': JSON.stringify(revision) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const hip = allMoves.find(move => move.id === 'hip-toss');
const finish = allMoves.find(move => move.id === 'guillotine-choke');
const fighter = { id: 'activity-fixture', name: 'Casey', look: 'unreal', athleteFace: 'dean',
  watchedTechniques: [finish.id], progress: { [finish.id]: 50 } };
const save = { selectedFighterId: fighter.id, fighters: [fighter], gusStarterApplied: true,
  adminSettings: { music: { enabled: false }, algorithm: { npcVariance: 0 } } };
let browser;
try {
  await server?.listen();
  const origin = live ? 'https://jiuquest.com' : new URL(server.resolvedUrls.local[0]).origin;
  const api = (live ? 'https://jiuquest-settings.vercel.app' : origin) + '/api/players';
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  for (const account of (live ? [false] : [false, true])) {
    const errors = [], events = [], receipts = [];
    const token = account ? randomBytes(32).toString('hex') : null;
    const user = { id: randomUUID(), username: 'Casey', visibility: 'username' };
    const page = await browser.newPage({ viewport: { width: account ? 1280 : 390, height: 850 },
      serviceWorkers: 'block', reducedMotion: 'reduce' });
    page.setDefaultTimeout(40000);
    page.setDefaultNavigationTimeout(180000);
    page.on('pageerror', err => errors.push(err.message));
    await page.addInitScript(({ save, token }) => {
      localStorage.setItem('jiuquest:v1', JSON.stringify(save));
      localStorage.setItem('jiuquest:announcer', 'off');
      if (token) sessionStorage.setItem('jiuquest:session:v1', token);
      else sessionStorage.setItem('jiuquest:qa-tab:v1', '1');
    }, { save, token });
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.href === api && req.method() === 'POST') {
        const data = req.postDataJSON();
        if (data.action === 'presence') return route.fulfill({ json: data.mode === 'leave' ? { ok: true } : { players: [], guests: 0 } });
        if (data.action === 'play-event') {
          events.push(data);
          if (data.test !== true || data.build !== revision || (account
            ? req.headers().authorization !== 'Bearer ' + token || data.guestId
            : !data.guestId || req.headers().authorization)) {
            errors.push('Unexpected event identity or build');
            return route.abort();
          }
          if (live) return route.continue();
          if (account && events.length === 1) return route.fulfill({ status: 503, json: {} });
          return route.fulfill({ json: { ok: true } });
        }
        if (live && ['status', 'leaderboard'].includes(data.action)) return route.continue();
        if (data.action === 'status') return route.fulfill({ json: { enabled: true } });
        if (data.action === 'leaderboard') return route.fulfill({ json: { leaders: [], weights } });
        if (account && data.action === 'session') return route.fulfill({ json: { user, progress: save, version: 1 } });
        if (account && data.action === 'save') return route.fulfill({ json: { version: data.version + 1 } });
        errors.push('Unexpected action ' + data.action);
        return route.abort();
      }
      if (req.method() !== 'GET') return route.abort();
      if (url.pathname.endsWith('/move-availability')) return live ? route.continue() : route.fulfill({ json: { version: 0, availability: {} } });
      if (url.origin !== origin || /\.(?:mp3|wav|ogg|m4a|jqm|flac|opus|aac|oga)$/i.test(url.pathname)) return route.abort();
      return route.continue();
    });
    page.on('response', res => {
      const r = res.request();
      if (r.url() === api && r.method() === 'POST' && r.postDataJSON().action === 'play-event') receipts.push(res.status());
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const go = name => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click();
    const privacy = page.locator('.activity-privacy');
    const toggle = async () => {
      await privacy.click();
      const popup = page.getByRole('dialog', { name: 'Play history & privacy' });
      await popup.waitFor();
      assert.ok(await popup.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await popup.getByRole('checkbox', { name: 'Allow play history on this browser', exact: true }).click();
      await popup.getByRole('button', { name: 'Done' }).click();
    };
    const order = async move => {
      const cards = page.getByRole('list', { name: move.name + ' step order' }).getByRole('listitem');
      await cards.first().waitFor();
      for (const [to, step] of move.steps.entries()) {
        const from = (await cards.locator('> p').allTextContents()).indexOf(step);
        assert.ok(from >= to);
        for (let i = from; i > to; i--) await cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }).click();
      }
    };
    const waitForEvent = kind => page.waitForResponse(r => r.url() === api && r.request().method() === 'POST' &&
      r.request().postDataJSON().kind === kind && r.status() === 200, { timeout: 20000 });
    await page.goto(origin + '/?activity-check=' + revision.slice(0, 8), { waitUntil: 'domcontentloaded' });
    await button(account ? 'Account' : 'Login').waitFor();
    await go('Training');
    await page.locator('.move-row').filter({ has: page.getByText(hip.name, { exact: true }) }).click();
    assert.equal(events.length, 0, 'opening a page and restoring progress never count as play');
    await toggle();
    await button('Perform Technique').click();
    await page.waitForTimeout(200);
    assert.equal(events.length, 0, 'opt-out stops collection');
    await toggle();
    await order(hip);
    const training = waitForEvent('training_complete');
    await button('Perform Technique').click();
    await training;
    if (account) assert.deepEqual(events[0], events[1], 'transient retry keeps the original event identity');
    assert.equal(events.at(-1).result, 'pass');
    assert.equal(events.at(-1).technique, hip.id);
    await go('Academy');
    const start = waitForEvent('match_start');
    await button('START').click();
    await start;
    await page.locator('.combat-moves button:enabled[data-move-id="guillotine-choke"]').click();
    await order(finish);
    const completed = waitForEvent('match_complete');
    await button('Submit sequence').click();
    await completed;
    await page.locator('.arena-outcome[data-finished="true"]').waitFor();
    assert.equal(events.at(-1).result, 'win');
    assert.equal(events.at(-1).mode, events.at(-2).mode);
    assert.equal(new Set(events.map(e => e.eventId)).size, 3);
    assert.equal(new Set(events.map(e => e.guestId)).size, 1);
    assert.deepEqual(receipts, account ? [503, 200, 200, 200] : [200, 200, 200]);
    assert.deepEqual(errors, []);
    console.log(live ? 'Production' : 'Local', account ? 'account' : 'guest', 'passed privacy control, training, match start and win. HTTP responses', receipts);
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
