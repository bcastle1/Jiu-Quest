// Run with node tools/test_arena_defend.mjs. Each device uses a fresh local guest.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { getArenaPositionLabel } from '../src/arena/outcome.js';
import { allMoves } from '../src/data/curriculum.js';

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-defend', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(mobile) {
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const device = mobile ? 'mobile' : 'desktop';
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== 'GET' || url.origin !== origin || /\.(mp3|ogg|wav|m4a|jqm)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  const enabled = ['basic-punch', 'triangle-choke', 'elevator-sweep'];
  await page.addInitScript(availability => {
    window.__jqMoveAvailabilityForTests = availability;
    if (localStorage.getItem('jiuquest:v1')) return;
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', gusStarterApplied: true, fighters: [{ id: 'test', name: 'Alex', progress: {} }],
      selectedOpponentId: 'rival', npcs: [{ id: 'rival', name: 'Rival', difficulty: 20, belt: 'blue', stripes: 0 }],
      adminSettings: { music: { enabled: false } },
    }));
  }, Object.fromEntries(allMoves.map(move => [move.id, { arena: enabled.includes(move.id) }])));
  await page.goto(origin + '/?engine=snapshot', { waitUntil: 'domcontentloaded' });
  const press = target => mobile ? target.tap() : target.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const move = id => page.locator('.combat-moves button[data-move-id="' + id + '"]');
  const defend = move('arena-defend');
  const outcome = page.locator('.arena-outcome');
  const score = page.locator('.round-core > strong');
  const next = button('Prepare Next Action');
  const roles = () => page.locator('.arena-roles dd').allTextContents();
  const capture = async label => {
    if (process.env.JIUQUEST_MAP_SCREENSHOTS) {
      await page.screenshot({ path: 'tmp/arena-defend-' + device + '-' + label + '.png' });
    }
  };
  async function play(id, roll = 0.05) {
    // Pick a known legal reply while leaving the real scoring and state updates in place.
    await page.evaluate(value => { window.savedRandom = Math.random; Math.random = () => value; }, roll);
    try {
      await press(move(id));
      await next.waitFor();
    } finally {
      await page.evaluate(() => { Math.random = window.savedRandom; delete window.savedRandom; });
    }
    assert.equal(await outcome.getAttribute('data-fighter-move'), id);
    assert.equal(await outcome.getAttribute('data-finished'), null);
    assert.equal(await page.locator('.order-stack, [role="timer"]').count(), 0);
  }

  await press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }));
  await press(button('START'));
  assert.match(await defend.innerText(), /Defend Position/);
  await play('arena-sit-guard');
  await press(next);
  await play('arena-sweep');
  await press(next);
  const topGuard = [getArenaPositionLabel('guard-top'), getArenaPositionLabel('guard-top', 'opponent')];
  assert.deepEqual(await roles(), topGuard);
  assert.equal(await score.textContent(), '2 : 0');
  for (const attempt of [1, 2, 3]) {
    // Vary the rival's attack so only our fighter reaches the repeat limit.
    await play('arena-defend', attempt === 1 ? 0.05 : 0.65);
    assert.equal(await outcome.getAttribute('data-opponent-move'), attempt === 1 ? 'triangle-choke' : 'elevator-sweep');
    assert.equal(await outcome.getAttribute('data-start-position'), 'guard-top');
    assert.equal(await outcome.getAttribute('data-end-position'), 'guard-top');
    assert.equal(await score.textContent(), (2 + attempt) + ' : 0');
    await press(next);
    assert.deepEqual(await roles(), topGuard);
    assert.ok(await defend.isEnabled());
  }
  const warning = defend.locator('.arena-repeat-warning');
  assert.match(await warning.innerText(), /3\/3/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await warning.waitFor();
  assert.match(await warning.innerText(), /lose/i);
  assert.deepEqual(await roles(), topGuard);
  await defend.scrollIntoViewIfNeeded();
  await capture('warning');
  await play('arena-defend', 0.65);
  assert.equal(await score.textContent(), '5 : 1');
  assert.match(await outcome.innerText(), /lost the exchange/i);
  assert.equal(await outcome.getAttribute('data-end-position'), 'mount-bottom');
  await capture('loss');
  await press(next);
  await play('arena-recover');
  await press(next);
  assert.equal(await warning.count(), 0);
  await play('arena-defend');
  assert.equal(await score.textContent(), '7 : 1');
  assert.equal(await outcome.getAttribute('data-end-position'), 'guard-bottom');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Defend Position held guard, survived reload, lost on attempt four and reset after a different action on ' + device + '.');
}

try {
  await server.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  for (const mobile of [false, true]) await run(mobile);
} finally {
  await browser?.close();
  await server.close();
}
