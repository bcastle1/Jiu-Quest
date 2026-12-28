// Run with node tools/test_arena_win_preview.mjs. A JIUQUEST_PREVIEW_URL
// uses the deployed UI with the same isolated settings and guest session.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultArenaSeconds } from '../src/arenaModes.js';
import { defaultLeaderboardWeights as defaults } from '../src/leaderboardWeights.js';
import { defaultNpcs } from '../src/storage.js';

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
      const action = request.postDataJSON()?.action;
      if (action === 'leaderboard') return route.fulfill({ json: { leaders: [], roster: [], weights: settings.leaderboardWeights } });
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
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Arena', exact: true }).click();
  const opponent = page.getByRole('combobox', { name: 'Choose opponent' });
  const mode = name => page.getByRole('group', { name: 'Arena mode' })
    .getByRole('button', { name: new RegExp('^' + name + ' ') }).click();
  const preview = page.locator('.arena-win-preview');
  async function check(difficulty, modeName, win, loss) {
    await preview.filter({ hasText: new RegExp('Difficulty\\s+' + difficulty + '\\b', 'i') }).waitFor();
    assert.match(await preview.innerText(), new RegExp('\\b' + modeName + '\\b', 'i'));
    for (const [outcome, amount] of [['win', win], ['loss', loss]]) {
      const value = preview.locator('.arena-' + outcome + '-points');
      const formatted = amount.toLocaleString('en-US');
      await value.filter({ hasText: new RegExp('(?:^|[^\\d,])' + formatted + '(?![\\d,])') }).waitFor({ timeout: 5000 });
      assert.equal((await value.textContent()).match(/-?[\d,]+/)?.[0], formatted,
        width + 'px ' + modeName + ' vs difficulty ' + difficulty + ' on a ' + outcome);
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

  await opponent.selectOption(rivals[1].id);
  await check(83, 'Easy', 88, 26);
  await mode('Traditional');
  await check(83, 'Traditional', 93, 28);
  await mode('Legendary');
  await check(83, 'Legendary', 98, 30);
  await opponent.selectOption(rivals[0].id);
  await check(20, 'Legendary', 35, 24);
  await opponent.selectOption(rivals[1].id);
  await check(83, 'Legendary', 98, 30);

  const custom = { ...defaults, match: 40, win: 8, traditional: 12, legendary: 19, rivalDifficulty: 20,
    lossTraditional: 3, lossLegendary: 7, lossRival: 2 };
  const disabledLoss = { lossTraditional: 0, lossLegendary: 0, lossRival: 0 };
  await publish({ version: 2, leaderboardWeights: custom });
  await check(83, 'Legendary', 1327, 59);
  await mode('Traditional');
  await check(83, 'Traditional', 1320, 55);
  await publish({ version: 3, leaderboardWeights: { ...custom, ...disabledLoss } });
  await check(83, 'Traditional', 1320, 40);
  await publish({ version: 4, leaderboardWeights: { ...custom, ...disabledLoss, match: 0, rivalDifficulty: 0 } });
  await check(83, 'Traditional', 20, 0);
  await mode('Easy');
  await check(83, 'Easy', 8, 0);
  await publish({ version: 5, leaderboardWeights: { ...defaults, ...disabledLoss, match: 0, win: 0, rivalDifficulty: 0 } });
  await check(83, 'Easy', 0, 0);
  await publish({ version: 6, leaderboardWeights: defaults });
  await check(83, 'Easy', 88, 26);

  await page.getByRole('button', { name: 'Standing Start', exact: true }).click();
  await page.locator('.arena-roles').waitFor();
  await publish({ rivalVersion: 2, rivals: [rivals[0], { ...rivals[1], difficulty: 98 }] });
  await check(83, 'Easy', 88, 26);
  await mode('Traditional');
  await check(83, 'Traditional', 93, 28);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Restart match', exact: true }).click();
  await check(98, 'Traditional', 108, 29);
  assert.deepEqual(errors, []);
  await context.close();
  console.log('Arena win and loss points, live weights, opponent changes and match restart passed at ' + width + 'px.');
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
