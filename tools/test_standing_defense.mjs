// Reproduce a low kick losing to a guillotine that does not finish the match.
// Keep the guest, rival and move settings local even for a preview URL.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, promotionPaths } from '../src/data/curriculum.js';

const address = process.env.JIUQUEST_PREVIEW_URL;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-standing-defense', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const kick = allMoves.find(move => move.id === 'basic-kick');
const availability = Object.fromEntries(allMoves.map(({ id }) => [id, { arena: [kick.id, 'guillotine-choke'].includes(id) }]));
const progress = Object.fromEntries([...promotionPaths.blue, ...promotionPaths.purple].map(id => [id, 5]));
const save = {
  selectedFighterId: 'test', gusStarterApplied: true,
  fighters: [{ id: 'test', name: 'Test', earnedBelt: 'purple', matches: 560, progress: { ...progress, [kick.id]: 25 },
    look: 'unreal', athleteFace: 'isaiah', athleteHair: 'coily-fade', athleteHairStyled: true, athleteSkinTone: '#6f432f' }],
  selectedOpponentId: 'rival', npcs: [{ id: 'rival', name: 'Ryu Tanaka', difficulty: 30, belt: 'white', stripes: 0,
    look: 'unreal', athleteFace: 'original', giTop: '#f8fbff', giPants: '#f8fbff' }],
  adminSettings: { music: { enabled: false } },
};
let browser;

async function run(mobile) {
  const url = new URL(address || server.resolvedUrls.local[0]);
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: mobile ? 'reduce' : 'no-preference', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(45000);
  await page.route('**/*', route => {
    const request = route.request(), target = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (target.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (target.origin !== url.origin || /\.(?:mp3|wav|ogg|m4a|jqm)$/i.test(target.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ save, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(save));
    // Also catch a snapshot mounted and removed between two assertions.
    window.sawStandingSnapshot = false;
    const selector = '.grappling-snapshot-stage[data-position="standing"]';
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.matches?.(selector) || node.querySelector?.(selector)) window.sawStandingSnapshot = true;
      }
    }).observe(document, { childList: true, subtree: true });
  }, { save, availability });

  const button = name => page.getByRole('button', { name, exact: true });
  const press = target => mobile ? target.tap() : target.click();
  const lowKick = page.locator('.combat-moves button[data-move-id="basic-kick"]');
  const cards = page.locator('.order-stack .order-card');
  const outcome = page.locator('.arena-outcome');
  const stance = page.locator('.mat-window [data-kind="stance"] canvas[data-ready="true"][data-setting="indoor-dojo"]');
  async function checkStance(phase) {
    await stance.or(page.locator('.mat-window .grappling-snapshot-stage')).first().waitFor();
    assert.equal(await page.evaluate(() => window.sawStandingSnapshot), false, 'Standing snapshot appeared during ' + phase);
    assert.ok(await stance.isVisible(), 'Dojo missing during ' + phase);
  }

  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }));
  await press(button('START'));
  await checkStance('match start');
  const opening = await stance.elementHandle();
  await press(lowKick);
  await cards.first().waitFor();
  // Reversed steps give 47%. Fix only the opponent draw and variance for 51%.
  if (await cards.first().locator('> p').textContent() === kick.steps[0]) {
    await press(cards.nth(1).getByRole('button', { name: /^Move step 2 up/ }));
  }
  assert.deepEqual(await cards.locator('> p').allTextContents(), [...kick.steps].reverse());
  await page.evaluate(() => {
    const original = Math.random, rolls = [0.60, 0.38];
    Math.random = () => {
      if (rolls.length === 1) Math.random = original;
      return rolls.shift();
    };
  });
  await press(button('Submit sequence'));
  await outcome.waitFor();
  assert.match(await outcome.innerText(), /Test defends Guillotine choke\. No tap\./);
  assert.match(await outcome.innerText(), /Low Kick 47% vs\. Ryu Tanaka · Guillotine choke 51%/);
  assert.equal(await outcome.getAttribute('data-end-position'), 'standing');
  await checkStance('no-tap result');
  assert.ok(await stance.evaluate((node, first) => node === first, opening), 'Defense must keep the active stance canvas');
  if (process.env.JIUQUEST_MAP_SCREENSHOTS) {
    await page.locator('.arena-panel').screenshot({ path: 'tmp/standing-defense-' + (mobile ? 'mobile' : 'desktop') + '.png' });
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await outcome.waitFor();
  await checkStance('resumed result');
  await press(button('Prepare Next Action'));
  await lowKick.waitFor();
  await checkStance('move selection');
  await press(lowKick);
  await cards.first().waitFor();
  await checkStance('sequence ordering');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Defended guillotine kept the dojo through result, reload, selection and ordering on ' + (mobile ? 'mobile.' : 'desktop.'));
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  await run(false);
  await run(true);
} finally {
  await browser?.close();
  await server?.close();
}
