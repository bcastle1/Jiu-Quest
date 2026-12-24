// Run with node tools/test_arena_map.mjs. All settings requests stay local.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, positionLabels } from '../src/data/curriculum.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-arena-map',
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});

async function checkMap(browser, mobile) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultNavigationTimeout(120000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/move-availability') return route.continue();
    requests.push(route.request().method());
    return route.fulfill({ json: { version: 0, availability: {} } });
  });

  const press = target => mobile ? target.tap() : target.click();
  const map = page.locator('details.arena-map');
  const summary = map.locator('summary').filter({ hasText: /Technique flow chart/i });
  const position = map.getByLabel('Map position', { exact: true });
  const find = map.getByLabel('Find a technique', { exact: true });
  const enabledOnly = map.getByRole('checkbox', { name: 'Arena only' });
  const branch = id => map.locator('button[data-move-id="' + id + '"]');
  const button = name => map.getByRole('button', { name, exact: true });
  const back = button('Back one move');
  const switchRoles = button('Switch roles');
  const publish = page.getByRole('button', { name: 'Publish changes' });
  const screenshot = async state => {
    if (!process.env.JIUQUEST_MAP_SCREENSHOTS) return;
    await page.evaluate(() => document.fonts.ready);
    if (!mobile) await page.mouse.move(0, 0);
    await map.screenshot({ path: `tmp/arena-map-${mobile ? 'phone' : 'desktop'}-${state}.png`, animations: 'disabled' });
  };

  async function at(expected) {
    assert.equal(await position.inputValue(), expected);
    const overflow = await map.evaluate(element => {
      const root = document.documentElement;
      return Math.max(root.scrollWidth - root.clientWidth, element.scrollWidth - element.clientWidth);
    });
    assert.ok(overflow <= 1, `${expected} overflowed by ${overflow}px`);
  }

  async function follow(id, destination) {
    const move = branch(id);
    assert.equal(await move.getAttribute('data-end-position'), destination, id);
    await press(move);
    await at(destination);
  }

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await press(page.locator('.corner-admin'));
  await page.getByLabel('Access code').fill(code);
  await press(page.getByRole('button', { name: 'Open Admin' }));
  await page.locator('.availability-publish [data-state="ready"]').waitFor();
  await press(summary);
  await at('standing');
  await screenshot('standing');
  assert.ok(await back.isDisabled());
  const options = await find.locator('option').evaluateAll(nodes => nodes.map(option => option.value).filter(Boolean));
  assert.deepEqual(options.sort(), allMoves.map(move => move.id).sort(), 'the finder includes every technique');

  await follow('hip-toss', 'side-top');
  const advance = branch('side-mount-to-full-mount');
  assert.match(await advance.innerText(), /Arena off/i);
  await press(enabledOnly);
  assert.equal(await advance.count(), 0);
  assert.equal(await map.locator('.map-branch[data-enabled="false"]').count(), 0);
  assert.equal(await branch('arena-mount').getAttribute('data-end-position'), 'mount-top');
  await press(enabledOnly);
  await follow('side-mount-to-full-mount', 'mount-top');
  await screenshot('mount');
  assert.equal(await branch('hip-toss').count(), 0, 'a mounted fighter cannot throw from standing');
  assert.equal(await branch('americana-armlock').getAttribute('data-end-position'), 'finish');
  await press(switchRoles);
  await at('mount-bottom');
  assert.equal(await branch('americana-armlock').count(), 0);
  await follow('trap-roll-escape', 'guard-top');
  assert.equal(await map.locator('.map-path li').count(), 5);
  await press(back);
  await at('mount-bottom');
  await follow('elbow-escape-fish-hook', 'guard-bottom');

  await position.selectOption('open-guard-bottom');
  await follow('hook-sweep', 'open-guard-top');
  const choke = allMoves.find(move => move.id === 'rear-naked-choke');
  await find.selectOption({ label: choke.name });
  await at('back-control');
  assert.equal(await branch(choke.id).getAttribute('data-highlight'), 'true');
  assert.equal(await branch(choke.id).getAttribute('data-end-position'), 'finish');
  await press(branch(choke.id));
  assert.equal(await map.locator('.map-branch').count(), 0);
  assert.ok((await map.locator('.map-origin').innerText()).includes(choke.name));
  await map.getByText('Match complete', { exact: true }).waitFor();
  await screenshot('finish');
  await press(back);
  await at('back-control');
  await find.selectOption('kimura-guard');
  await at('guard-bottom');
  assert.match(await map.locator('.map-inspection em').textContent(), /top or bottom/);
  await press(map.locator('.map-starts').getByRole('button', { name: 'Top side control' }));
  await at('side-top');
  assert.equal(await branch('kimura-guard').getAttribute('data-end-position'), 'finish');
  await find.selectOption('guillotine-defense');
  await at('clinch');
  await press(map.locator('.map-starts').getByRole('button', { name: 'Standing', exact: true }));
  await at('standing');
  await screenshot('counter');
  assert.match(await branch('guillotine-defense').innerText(), /Counters Guillotine Choke/i);
  assert.equal(await branch('standing-headlock-defense').count(), 0);
  assert.ok(await publish.isDisabled(), 'exploring the map creates no unpublished changes');

  // A table shortcut opens the matching branch even when the chart is collapsed.
  await press(summary);
  await press(page.getByRole('button', { name: 'Show Hip Toss in technique flow chart', exact: true }));
  await branch('hip-toss').waitFor();
  assert.equal(await find.inputValue(), 'hip-toss');
  await at('standing');
  assert.ok(await publish.isDisabled());
  const original = await branch('hip-toss').innerText();
  await press(page.getByRole('switch', { name: 'Hip Toss in Arena', exact: true }));
  assert.ok(await publish.isEnabled());
  const draft = await branch('hip-toss').innerText();
  assert.notEqual(draft, original);
  assert.match(draft, /Arena off/i);
  await press(page.getByRole('button', { name: 'Discard', exact: true }));
  assert.equal(await branch('hip-toss').innerText(), original);

  // Every technique must be traceable from its role, including hidden previews.
  const seen = new Set();
  for (const role of Object.keys(positionLabels)) {
    await position.selectOption(role);
    await at(role);
    const branches = await map.locator('.map-branch').evaluateAll(nodes =>
      nodes.map(node => [node.dataset.moveId, node.dataset.endPosition]));
    assert.ok(branches.length, role + ' has a continuation');
    for (const [id, end] of branches) {
      const move = allMoves.find(item => item.id === id);
      if (!move) {
        assert.ok(id.startsWith('arena-') && (end === 'finish' || Object.hasOwn(positionLabels, end)), id);
        continue;
      }
      assert.ok(move.starts.includes(role), id + ' is valid from ' + role);
      const holds = move.category === 'strike' || !move.endsIn;
      assert.equal(end, move.isSubmission ? 'finish' : holds ? role : move.endsIn, id);
      seen.add(id);
    }
  }
  assert.deepEqual(seen, new Set(options), 'every finder entry appears as a branch');
  assert.ok(requests.length && requests.every(method => method === 'GET'), 'exploring the map and discarding a draft never writes settings');
  assert.deepEqual(errors, []);
  await page.close();
}

let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL,
    executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  await checkMap(browser, false);
  await checkMap(browser, true);
  console.log('Admin technique flow chart passed in desktop Chromium and phone touch emulation.');
} finally {
  await browser?.close();
  await server.close();
}
