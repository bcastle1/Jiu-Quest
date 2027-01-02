// Run with node tools/test_arena_win_preview.mjs. A JIUQUEST_PREVIEW_URL
// uses the deployed UI with the same isolated settings and guest session.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultArenaSeconds } from '../src/arenaModes.js';
import { defaultLeaderboardWeights as defaults } from '../src/leaderboardWeights.js';
import { defaultNpcs } from '../src/storage.js';
import { chooseOpponent } from './arena_opponent.mjs';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: {
    'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify('settings-fixture'),
    'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true'),
  },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
let browser;

async function checkArena(width) {
  const address = new URL(target || server.resolvedUrls.local[0]);
  address.searchParams.set('engine', 'snapshot');
  const rivals = [{ ...defaultNpcs[0], difficulty: 20 }, { ...defaultNpcs[1], difficulty: 83 }];
  let settings = {
    version: 1, availability: {}, arenaSeconds: defaultArenaSeconds, defaultArenaMode: 'easy',
    leaderboardWeights: defaults, rivalVersion: 1, rivals,
  };
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultNavigationTimeout(120000);
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/move-availability')) {
      if (request.method() !== 'GET') errors.push('Unexpected settings write');
      return route.fulfill({ json: settings });
    }
    if (url.pathname.endsWith('/api/players')) {
      const { action, mode, kind, test, guestId } = request.postDataJSON();
      if (action === 'presence') return route.fulfill({ json: mode === 'leave' ? { ok: true } : { players: [], guests: 0 } });
      // START and Restart each record a test match in this isolated session.
      if (action === 'leaderboard') return route.fulfill({ json: { leaders: [], roster: [], weights: settings.leaderboardWeights } });
      if (action === 'play-event' && kind === 'match_start' && test === true) {
        if (!guestId || request.headers().authorization) errors.push('Expected anonymous guest play event');
        return route.fulfill({ json: { ok: true } });
      }
      if (action !== 'status') errors.push('Unexpected account action ' + action);
      return route.fulfill({ json: { enabled: false } });
    }
    if (request.method() !== 'GET' || url.origin !== address.origin || request.resourceType() === 'media') return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => localStorage.setItem('jiuquest:v1', JSON.stringify({
    adminSettings: { music: { enabled: false } },
  })));
  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }).click();
  const mode = name => page.getByRole('group', { name: 'Academy mode' })
    .getByRole('button', { name: new RegExp('^' + name + ' ') }).click();
  const preview = page.locator('.arena-win-preview');
  const signed = number => '+' + number.toLocaleString('en-US');
  async function breakdown(trigger, outcome, difficulty, modeName, total) {
    const won = outcome === 'win';
    const weights = settings.leaderboardWeights;
    const units = won ? difficulty - 20 : Math.floor((difficulty - 20) / 10);
    const rate = won ? weights.rivalDifficulty : weights.lossRival;
    const expected = {
      match: weights.match, ...(won && { win: weights.win }),
      mode: modeName === 'Easy' ? 0 : weights[won ? modeName.toLowerCase() : 'loss' + modeName],
      rival: units * rate,
    };
    assert.ok(await trigger.evaluate(node => Boolean(node.closest('button'))));
    await trigger.click();
    const name = won ? 'Win breakdown' : 'Loss breakdown';
    const dialog = page.locator('dialog.arena-points-dialog[open]').and(page.getByRole('dialog', { name, exact: true }));
    await dialog.waitFor();
    const text = (await dialog.innerText()).replace(/\s+/g, ' ');
    assert.ok(text.includes(difficulty === 20 ? rivals[0].name : rivals[1].name), text);
    assert.ok(text.includes('Difficulty ' + difficulty) && text.includes(modeName), text);
    const rows = await dialog.locator('[data-factor]').evaluateAll(nodes => nodes.map(node => ({
      key: node.dataset.factor, amount: node.querySelector('.score-value').textContent.trim(),
      math: node.querySelector('.score-math').textContent.trim(),
    })));
    assert.deepEqual(rows.map(row => row.key).sort(), Object.keys(expected).sort());
    for (const { key, amount, math } of rows) {
      assert.equal(amount, signed(expected[key]), name + ' ' + key);
      assert.equal(math, key === 'rival' ? units + ' × ' + rate : '1 × ' + expected[key]);
    }
    const explanation = await dialog.locator('.arena-rival-math').textContent();
    assert.ok(explanation.includes(difficulty + ' − 20 = ' + (difficulty - 20)), explanation);
    if (!won) assert.ok(explanation.includes('full groups of 10'), explanation);
    assert.equal(Object.values(expected).reduce((a, b) => a + b, 0), total);
    assert.match(await dialog.locator('.score-total').textContent(), /Projected total/);
    assert.equal((await dialog.locator('.score-total strong').textContent()).match(/\+[\d,]+/)?.[0], signed(total));
    assert.ok(await dialog.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
        && node.scrollWidth <= node.clientWidth;
    }), name + ' fits at ' + width + 'px');
    if (won) await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close points breakdown' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  async function check(difficulty, modeName, win, loss, openDetails = false) {
    await preview.filter({ hasText: new RegExp('Difficulty\\s+' + difficulty + '\\b', 'i') }).waitFor();
    assert.match(await preview.innerText(), new RegExp('\\b' + modeName + '\\b', 'i'));
    for (const [outcome, amount] of [['win', win], ['loss', loss]]) {
      const value = preview.locator('.arena-' + outcome + '-points');
      const formatted = amount.toLocaleString('en-US');
      await value.filter({ hasText: new RegExp('(?:^|[^\\d,])' + formatted + '(?![\\d,])') }).waitFor({ timeout: 5000 });
      assert.equal((await value.textContent()).match(/-?[\d,]+/)?.[0], formatted,
        width + 'px ' + modeName + ' vs difficulty ' + difficulty + ' on a ' + outcome);
      if (openDetails) await breakdown(value, outcome, difficulty, modeName, amount);
    }
    assert.ok(await preview.evaluate(node => {
      const root = document.documentElement;
      const rect = node.getBoundingClientRect();
      return root.scrollWidth <= root.clientWidth && node.scrollWidth <= node.clientWidth &&
        rect.left >= 0 && rect.right <= root.clientWidth && [...node.querySelectorAll('strong')].every(value => {
          const box = value.getBoundingClientRect();
          return box.left >= rect.left && box.right <= rect.right;
        });
    }), 'Win and loss preview fits at ' + width + 'px');
  }
  // Wait for this settings revision even when the running match should show no change.
  async function publish(changes) {
    settings = { ...settings, ...changes };
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(({ version, rivalVersion }) => {
      const saved = JSON.parse(localStorage.getItem('jiuquest:published-moves:v1'));
      return saved?.version === version && saved.rivalVersion === rivalVersion;
    }, { version: settings.version, rivalVersion: settings.rivalVersion });
  }

  await chooseOpponent(page, rivals[1].id);
  await check(83, 'Easy', 88, 26, true);
  await mode('Traditional');
  await check(83, 'Traditional', 93, 28, true);
  await mode('Legendary');
  await check(83, 'Legendary', 98, 30, true);
  await chooseOpponent(page, rivals[0].id);
  await check(20, 'Legendary', 35, 24, true);
  await chooseOpponent(page, rivals[1].id);
  await check(83, 'Legendary', 98, 30);

  const custom = { ...defaults, match: 40, win: 8, traditional: 12, legendary: 19, rivalDifficulty: 20,
    lossTraditional: 3, lossLegendary: 7, lossRival: 2 };
  const disabledLoss = { lossTraditional: 0, lossLegendary: 0, lossRival: 0 };
  await publish({ version: 2, leaderboardWeights: custom });
  await check(83, 'Legendary', 1327, 59, true);
  await mode('Traditional');
  await check(83, 'Traditional', 1320, 55);
  await publish({ version: 3, leaderboardWeights: { ...custom, ...disabledLoss } });
  await check(83, 'Traditional', 1320, 40, true);
  await publish({ version: 4, leaderboardWeights: { ...custom, ...disabledLoss, match: 0, rivalDifficulty: 0 } });
  await check(83, 'Traditional', 20, 0);
  await mode('Easy');
  await check(83, 'Easy', 8, 0);
  await publish({ version: 5, leaderboardWeights: { ...defaults, ...disabledLoss, match: 0, win: 0, rivalDifficulty: 0 } });
  await check(83, 'Easy', 0, 0, true);
  await publish({ version: 6, leaderboardWeights: defaults });
  await check(83, 'Easy', 88, 26);

  await page.getByRole('button', { name: 'START', exact: true }).click();
  await page.locator('.arena-roles').waitFor();
  if (width <= 760) await page.getByRole('button', { name: 'Match setup' }).click();
  await preview.locator('.arena-win-points').click();
  const dialog = page.getByRole('dialog', { name: 'Win breakdown' });
  await dialog.filter({ hasText: 'Difficulty 83' }).waitFor();
  await publish({ rivalVersion: 2, rivals: [rivals[0], { ...rivals[1], difficulty: 98 }] });
  await dialog.filter({ hasText: 'Difficulty 98' }).waitFor({ timeout: 4000 });
  assert.match(await dialog.locator('.score-total').textContent(), /\+103 points/);
  await page.keyboard.press('Escape');
  await check(98, 'Easy', 103, 27, true);
  await mode('Traditional');
  await check(98, 'Traditional', 108, 29);
  // Removing this rival must not change the rating of the match in progress.
  await publish({ rivalVersion: 3, rivals: [rivals[0]] });
  await check(98, 'Traditional', 108, 29);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Restart match', exact: true }).click();
  await check(20, 'Traditional', 30, 22, true);
  assert.deepEqual(errors, []);
  await context.close();
  console.log('Academy win and loss breakdowns, live weights, opponent changes and match restart passed at ' + width + 'px.');
}

try {
  await server?.listen();
  browser = await chromium.launch({
    args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  for (const width of [390, 1440]) await checkArena(width);
} finally {
  await browser?.close();
  await server?.close();
}
