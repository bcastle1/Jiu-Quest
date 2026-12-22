// Run with node tools/test_move_availability.mjs. Both devices share only a simulated publisher.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import studies from '../src/unreal/techniqueStudies.json' with { type: 'json' };

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  // No release asset generators or dependency crawl are needed for these UI checks.
  configFile: false,
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
const choke = allMoves.find(move => move.id === 'rear-naked-choke').name;
const punch = allMoves.find(move => move.id === 'basic-punch').name;
const errors = [];
let published = { availability: {}, version: 0 };
let browser;

async function device(mobile = false) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  page.setDefaultNavigationTimeout(120000); // Cold Vite dependency scans can exceed 30 seconds.
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/move-availability') return route.continue();
    if (request.method() === 'PUT') {
      const { availability, version } = request.postDataJSON();
      if (version !== published.version) return route.fulfill({ status: 409 });
      published = { availability, version: version + 1 };
    }
    return route.fulfill({ json: published });
  });
  await page.addInitScript(fresh => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test', progress: fresh ? {} : { 'rear-naked-choke': 7 } }],
    }));
  }, mobile);
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const press = target => mobile ? target.tap() : target.click();
  const go = name => press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }));
  const toggle = (move, area) => page.getByRole('switch', { name: move + ' in ' + area, exact: true });
  async function admin() {
    await press(page.locator('.corner-admin'));
    await page.getByLabel('Access code').fill(code);
    await press(page.getByRole('button', { name: 'Open Admin' }));
    await toggle(choke, 'Training').waitFor();
  }
  async function publish() {
    await press(page.getByRole('button', { name: 'Publish changes' }));
    await page.locator('.availability-publish [data-state="published"]').waitFor();
  }
  return { page, go, toggle, admin, publish };
}

try {
  await server.listen();
  browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL,
    executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  const { page, go, toggle, admin, publish } = await device();
  const pipeline = page.locator('.quest-row').filter({ hasText: choke });
  const insight = page.locator('.progress-row').filter({ hasText: choke });
  const arena = page.locator('.combat-moves button').filter({ hasText: choke });
  await pipeline.waitFor();
  await admin();
  // The mounted arm lock has its own film index. Hip Toss has no scored lesson.
  const playable = new Set([...studies.map(study => study.slug), 'straight-armlock-mount']);
  playable.delete('hip-toss');
  assert.equal(playable.size, 17);
  const defaults = await page.getByRole('switch').evaluateAll(nodes => Object.fromEntries(
    nodes.map(node => [node.getAttribute('aria-label'), node.getAttribute('aria-checked')]),
  ));
  assert.equal(Object.keys(defaults).length, allMoves.length * 3 + 1);
  assert.equal(defaults['Hip Toss in Training'], 'true');
  for (const move of allMoves) for (const area of ['Training', 'Arena', 'Insights']) {
    const label = move.name + ' in ' + area;
    assert.equal(defaults[label], String(playable.has(move.id)), label);
  }
  assert.deepEqual(await page.locator('.availability-scroll thead th:not(:first-child) small').allTextContents(),
    ['18 on', '17 on', '17 on']);
  const animation = page.getByRole('combobox', { name: 'Filter moves by animation' });
  await animation.selectOption('rotoedge');
  assert.equal(await page.locator('.availability-scroll tbody tr').count(), 18);
  await animation.selectOption('none');
  assert.equal(await page.locator('.availability-scroll tbody tr').count(), 32);
  await animation.selectOption('');
  await toggle(choke, 'Training').click();
  assert.equal(published.version, 0, 'editing a draft must not publish');
  await publish();
  await page.reload();
  await page.locator('.quest-list').waitFor();
  await pipeline.waitFor({ state: 'detached' });
  await go('Training');
  const fallback = await page.locator('.technique-head h1').textContent();
  assert.doesNotMatch(fallback, /Rear Naked Choke/i);
  await page.getByRole('link', { name: /Hip Toss/ }).waitFor();
  assert.equal(await page.locator('.belt-tabs [data-belt="white"]').count(), 0);
  assert.equal(await page.locator('.training-grid').getByText(choke, { exact: true }).count(), 0);
  await page.getByRole('list', { name: fallback + ' step order' }).waitFor();
  await go('Arena');
  await page.getByLabel('Your starting position').selectOption('back-control');
  await page.getByRole('button', { name: 'Position Start', exact: true }).click();
  await arena.waitFor();
  assert.ok(await arena.isEnabled());
  assert.equal(await page.locator('.combat-moves button').count(), 1);
  await arena.click();
  await page.getByRole('button', { name: 'Execute Technique', exact: true }).click();
  await page.locator('.arena-outcome').waitFor();
  const outcome = await page.locator('.arena-outcome').innerText();
  assert.match(outcome, /resistance/i);
  assert.doesNotMatch(outcome, /Protect Your Position|undefined|null/);
  await go('Insights');
  await insight.getByText('7/50').waitFor();
  assert.equal(await page.locator('.progress-row').count(), 17);

  await admin();
  for (const area of ['Training', 'Arena', 'Insights']) await toggle(choke, area).click();
  for (const area of ['Training', 'Insights']) {
    assert.equal(await toggle(punch, area).isChecked(), false);
    await toggle(punch, area).click();
  }
  await publish();
  await go('Arena');
  await page.locator('.combat-moves').waitFor();
  assert.equal(await arena.count(), 0);
  await go('Insights');
  await page.locator('.progress-row').getByText(punch).waitFor();
  assert.equal(await insight.count(), 0);
  await go('Overview');
  await pipeline.click();
  await page.locator('.technique-head').getByText('7/50').waitFor();
  await page.locator('.belt-tabs [data-belt="white"]').click();
  await page.locator('.move-row').getByText(punch).click();
  await page.locator('.technique-head').getByText(punch).waitFor();

  const phone = await device(true);
  await phone.go('Arena');
  await phone.page.locator('.move-command').getByText(/5 clean reps/).first().waitFor();
  assert.equal(await phone.page.locator('.combat-moves button').count(), 0);
  await phone.go('Insights');
  await phone.page.locator('.progress-row').getByText(punch).waitFor();
  assert.equal(await phone.page.locator('.progress-row').filter({ hasText: choke }).count(), 0);
  await phone.admin();
  await phone.page.getByRole('searchbox', { name: 'Search moves' }).fill('rear naked');
  const restore = phone.toggle(choke, 'Insights');
  assert.equal(await restore.isChecked(), false);
  await restore.tap();
  assert.ok(await restore.isChecked());
  assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'phone console fits the viewport');
  await phone.publish();
  await page.reload();
  await go('Insights');
  await insight.getByText('7/50').waitFor();
  assert.equal(published.version, 3);
  assert.deepEqual(errors, []);
  console.log('Move availability passed using a local publisher, desktop Chromium and touch emulation.');
} finally {
  await browser?.close();
  await server.close();
}
