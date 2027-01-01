// Run with node tools/test_arena_positions.mjs. Publisher and admin code are local to this run.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { getArenaPositionLabel } from '../src/arena/outcome.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-arena-positions',
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
const move = id => allMoves.find(item => item.id === id);
const toss = move('hip-toss');

async function checkPositions(browser, mobile) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultNavigationTimeout(120000);
  let published = { availability: {}, version: 0, maxFightersPerAccount: 3 };
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/move-availability') return route.continue();
    if (request.method() === 'PUT') {
      const draft = request.postDataJSON();
      if (draft.version !== published.version) return route.fulfill({ status: 409 });
      published = { ...draft, version: draft.version + 1 };
    }
    return route.fulfill({ json: published });
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test',
        progress: { 'hip-toss': 5, 'rear-takedown': 5, 'rear-naked-choke': 4 } }],
      npcs: [{ id: 'rival', name: 'Rival', difficulty: 1 }],
      adminSettings: { algorithm: { npcVariance: 0 } },
    }));
  });
  const press = target => mobile ? target.tap() : target.click();
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const go = name => press(button(name, page.getByRole('navigation', { name: 'Main' })));
  const publish = page.locator('.availability-publish');
  const dialog = page.getByRole('dialog');
  const action = name => press(button(name, dialog));
  const toggle = id => press(dialog.getByRole('checkbox', { name: getArenaPositionLabel(id), exact: true }));
  const selected = () => dialog.locator('input:checked').evaluateAll(nodes => nodes.map(node => node.value).sort());
  async function admin() {
    await press(page.locator('.corner-admin'));
    await page.getByLabel('Access code').fill(code);
    await press(button('Open Admin'));
    await publish.locator('[data-state="ready"]').waitFor();
  }
  async function save() {
    await press(button('Publish changes', publish));
    await publish.locator('[data-state="published"]').waitFor();
  }
  async function edit(item, starts = item.starts) {
    await press(button('Edit Arena positions for ' + item.name));
    await page.getByRole('dialog', { name: 'Arena positions for ' + item.name, exact: true }).waitFor();
    assert.deepEqual(await selected(), [...starts].sort(), item.name);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1 &&
      document.documentElement.scrollWidth <= innerWidth + 1), 'editor fits the screen');
  }

  await page.goto(origin + '/?engine=snapshot', { waitUntil: 'domcontentloaded' });
  await admin();
  assert.deepEqual(await page.locator('[data-position-editor]').evaluateAll(nodes =>
    nodes.map(node => node.dataset.positionEditor).sort()), allMoves.map(item => item.id).sort());
  for (const id of ['basic-punch', 'rear-takedown', 'standing-headlock-defense', 'headlock-escape-2', 'rear-naked-choke', 'black-leg-drag']) {
    await edit(move(id));
    await action('Cancel');
  }
  await edit(toss);
  await action('Select all');
  assert.deepEqual(await selected(), Object.keys(positionLabels).sort());
  await action('Clear all');
  assert.deepEqual(await selected(), []);
  await action('Restore defaults');
  assert.deepEqual(await selected(), ['standing']);
  await toggle('standing');
  await action('Cancel');
  assert.ok(await button('Publish changes', publish).isDisabled());

  const map = page.locator('details.arena-map');
  const position = map.getByLabel('Map position', { exact: true });
  const branch = map.locator('.map-branches button[data-move-id="hip-toss"][data-enabled="true"]');
  await press(map.locator(':scope > summary'));
  await branch.waitFor();
  async function changeToss() {
    await edit(toss);
    await toggle('standing');
    await toggle('mount-top');
    await action('Apply to draft');
  }
  await changeToss();
  assert.equal(await branch.count(), 0, 'standing chart reflects the draft');
  await position.selectOption('mount-top');
  assert.equal(await branch.getAttribute('data-end-position'), 'side-top');
  await press(button('Discard', publish));
  assert.equal(await branch.count(), 0);
  await position.selectOption('standing');
  await branch.waitFor();
  await changeToss();
  await edit(move('purple-omoplata'));
  await action('Clear all');
  await action('Apply to draft');
  assert.equal(published.version, 0, 'draft stays local');
  await save();
  assert.deepEqual(published.arenaStarts, { 'hip-toss': ['mount-top'], 'purple-omoplata': [] });
  assert.deepEqual(published.availability, {});
  assert.equal(published.maxFightersPerAccount, 3);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await admin();
  await edit(move('purple-omoplata'), []);
  await action('Cancel');
  await edit(toss, ['mount-top']);
  await action('Cancel');
  await go('Training');
  await press(page.locator('.belt-tabs [data-belt="blue"]'));
  await press(page.locator('.move-row').getByText(toss.name, { exact: true }));
  await page.locator('.technique-head').getByText('5/50', { exact: true }).waitFor();
  await page.getByText('Arena unlocked', { exact: true }).waitFor();
  assert.equal(await page.locator('.scenario-box p').textContent(), toss.scenario);

  const choice = id => page.locator('.combat-moves button:enabled[data-move-id="' + id + '"]');
  async function play(item, start) {
    await press(choice(item.id));
    const cards = page.locator('.order-stack .order-card');
    await cards.first().waitFor();
    for (const [target, step] of item.steps.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= target, step);
      for (let i = from; i > target; i--) await press(cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }));
    }
    await press(button('Submit sequence'));
    const outcome = page.locator('.arena-outcome');
    assert.equal(await outcome.getAttribute('data-start-position'), start);
    assert.equal(await outcome.getAttribute('data-end-position'), item.endsIn);
  }
  await go('Arena');
  await press(button('Standing Start'));
  assert.equal(await choice(toss.id).count(), 0);
  await play(move('rear-takedown'), 'standing');
  await press(button('Prepare Next Action'));
  assert.equal(await choice('rear-naked-choke').count(), 0, 'four reps do not unlock a submission');
  await play(toss, 'mount-top');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await admin();
  for (const [item, starts] of [[toss, ['mount-top']], [move('purple-omoplata'), []]]) {
    await edit(item, starts);
    await action('Restore defaults');
    await action('Apply to draft');
  }
  await save();
  assert.deepEqual(published.arenaStarts, {});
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
  await checkPositions(browser, false);
  await checkPositions(browser, true);
  console.log('Arena position editing, publication and play passed in desktop Chromium and phone touch emulation.');
} finally {
  await browser?.close();
  await server.close();
}
