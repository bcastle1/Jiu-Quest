// Run locally with node tools/test_arena_strikes.mjs. Use a fresh guest save
// and the default move availability so an invisible starter fails this check.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { getArenaPositionLabel } from '../src/arena/outcome.js';

const punch = allMoves.find(move => move.id === 'basic-punch');
const kick = allMoves.find(move => move.id === 'basic-kick');
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-strikes', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(mobile) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const device = mobile ? 'mobile' : 'desktop';
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(30000);
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== 'GET' || url.origin !== origin || /\.(mp3|ogg|wav|m4a|jqm)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test', progress: {} }],
      selectedOpponentId: 'npc-ryu', adminSettings: { music: { enabled: false } },
    }));
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const press = target => mobile ? target.tap() : target.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const move = id => page.locator('.combat-moves button[data-move-id="' + id + '"]');
  const outcome = page.locator('.arena-outcome');
  const film = page.locator('.mat-window [data-kind="technique"]');
  const cards = page.locator('.order-stack .order-card');
  const prepare = button('Prepare Next Action');
  const standing = page.locator('.stance-picker-options[role="radiogroup"]');

  async function verifyState(position, count) {
    assert.deepEqual(await page.locator('.arena-roles dd').allTextContents(),
      [getArenaPositionLabel(position), getArenaPositionLabel(position, 'opponent')]);
    const counters = await page.locator('.arena-top .fighter-card').evaluateAll(nodes =>
      nodes.map(node => node.dataset.strikesLanded));
    assert.deepEqual(counters, [String(count), '0'], device + ' landed strikes by fighter');
  }

  async function land(hit, strike) {
    await press(move(strike.id));
    await cards.first().waitFor();
    for (const [index, step] of strike.steps.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= index, 'missing step ' + step);
      for (let i = from; i > index; i--) await press(cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }));
    }
    assert.equal(await cards.count(), 2);
    assert.deepEqual(await cards.locator('p strong').allTextContents(), strike === kick
      ? ['Raise your right knee', 'aiming at the lead shin']
      : ['Clench your fist', 'punching through your target']);
    // Pin just this draw and variance to reproduce an ordinary exchange with
    // Ryu under the normal scoring rules, leaving the step shuffle random.
    await page.evaluate(() => {
      const original = Math.random;
      const rolls = [0.05, 0.5];
      Math.random = () => {
        if (rolls.length === 1) Math.random = original;
        return rolls.shift();
      };
    });
    await press(button('Submit sequence'));
    await outcome.waitFor();
    assert.match(await outcome.getAttribute('class'), /\bsuccess\b/, await outcome.innerText());
    assert.equal(await outcome.getAttribute('data-fighter-move'), strike.id);
    assert.equal(await outcome.getAttribute('data-start-position'), 'standing');
    const down = hit === 3;
    const position = down ? 'open-guard-top' : 'standing';
    assert.equal(await outcome.getAttribute('data-end-position'), position);
    assert.equal(await outcome.getAttribute('data-finished'), null);
    await verifyState(position, hit % 3);
    await prepare.waitFor();

    const slug = strike === kick
      ? (down ? 'front-kick-knockdown' : 'front-kick')
      : (down ? 'right-rib-knockdown' : 'right-rib-punch');
    assert.equal(await film.getAttribute('data-performer'), 'fighter');
    assert.ok((await film.locator('video').getAttribute('src')).endsWith(slug + '-fighter.mp4'), 'expected ' + slug);
    const canvas = film.locator('canvas.study-cast-canvas[data-ready="true"][data-setting="indoor-dojo"]');
    await canvas.waitFor();
    assert.equal(await canvas.getAttribute('data-frame'), '0');
    await press(film.getByRole('button', { name: 'Play', exact: true }));
    await page.locator('.mat-window [data-kind="technique"][data-ended="true"]').waitFor();
    assert.ok(Number(await canvas.getAttribute('data-frame')) > 0, slug + ' must animate the selected cast');
    if (process.env.JIUQUEST_MAP_SCREENSHOTS) {
      await canvas.screenshot({ path: 'tmp/arena-strikes-' + device + '-' + hit + '.png' });
    }
    await press(prepare);
    await verifyState(position, hit % 3);
    if (down) {
      assert.equal(await standing.count(), 0);
      assert.equal(await page.locator('.combat-moves [data-move-id="basic-punch"]:enabled').count(), 0);
      assert.equal(await page.locator('.combat-moves [data-move-id="basic-kick"]:enabled').count(), 0);
      assert.ok(await move('arena-pass').isEnabled(), 'the match continues with a guard pass available');
    } else {
      // During a phone match the stance picker is tucked into setup.
      // Check the actual pair returning after the strike on both screens.
      await standing.waitFor({ state: mobile ? 'attached' : 'visible' });
      await page.locator('.mat-window [data-kind="stance"] canvas[data-ready="true"]').waitFor();
      for (const next of [punch, kick]) assert.ok(await move(next.id).isEnabled(), next.name + ' is available');
    }
    console.log(device, hit, slug, position);
  }

  const nav = page.getByRole('navigation', { name: 'Main' });
  await press(nav.getByRole('button', { name: 'Training', exact: true }));
  const belts = page.locator('.belt-tabs [data-belt]');
  await belts.first().waitFor();
  for (const tab of await belts.all()) {
    await press(tab);
    await page.locator('.move-row strong').first().waitFor();
    const lessons = await page.locator('.move-row strong').allTextContents();
    for (const strike of [punch, kick]) assert.ok(!lessons.includes(strike.name));
  }
  await press(nav.getByRole('button', { name: 'Academy', exact: true }));
  await press(button('START'));
  await verifyState('standing', 0);
  // Restart with a nonzero count. A reset checked only after the knockdown
  // could pass even if the previous match's strikes leaked into a new one.
  await land(1, kick);
  page.once('dialog', dialog => dialog.accept());
  await press(button('Restart match'));
  await verifyState('standing', 0);
  const combo = mobile ? [kick, punch, kick] : [punch, kick, punch];
  for (const [index, strike] of combo.entries()) await land(index + 1, strike);
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  await server.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  await run(false);
  await run(true);
} finally {
  await browser?.close();
  await server.close();
}
