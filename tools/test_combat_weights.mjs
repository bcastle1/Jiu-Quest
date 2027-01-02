// Run with node tools/test_combat_weights.mjs. Both browsers use a loopback
// site and the real settings handler backed by a disposable in-memory store.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { settingsHandler } from '../settings-service/handler.js';
import { defaultAdminSettings } from '../src/platformSettings.js';

const algorithm = { ...defaultAdminSettings.algorithm, npcVariance: 0 };
delete algorithm.takedownVsStrikePercent;
delete algorithm.defendPositionPercent;
const categoryWeights = { ...defaultAdminSettings.categoryWeights, defense: 1 };
let published = { availability: {}, version: 0, outcome: { algorithm, categoryWeights } };
const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const handler = settingsHandler({
  env: { ADMIN_CODE_VERIFIER: verifier, ADMIN_SESSION_KEY: randomBytes(32).toString('hex') },
  read: async () => ({ snapshot: published, etag: published.version }),
  write: async (next, version) => {
    if (version !== published.version) return false;
    published = next;
    return true;
  },
});
async function invoke(method, body, authorization) {
  const response = {};
  await handler({ method, body, headers: { origin: 'https://jiuquest.com', authorization, 'content-type': 'application/json' } }, {
    setHeader() {}, status(status) { response.status = status; return this; }, json(json) { response.json = json; },
  });
  return response;
}
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-combat-weights', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const errors = [];
let browser;
async function device(admin) {
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const token = admin && (await invoke('POST', { code })).json.token;
  const page = await browser.newPage({
    viewport: admin ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: !admin, hasTouch: !admin,
  });
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin || req.resourceType() === 'media') return route.abort();
    if (url.pathname !== '/move-availability') return req.method() === 'GET' ? route.continue() : route.abort();
    const auth = token && req.headers().authorization === 'Bearer local' ? 'Bearer ' + token : undefined;
    return route.fulfill(await invoke(req.method(), req.postDataJSON(), auth));
  });
  await page.addInitScript(() => {
    localStorage.setItem('jiuquest:announcer', 'off');
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', gusStarterApplied: true, fighters: [{ id: 'test', name: 'Alex' }],
      selectedOpponentId: 'rival', npcs: [{ id: 'rival', name: 'Rival', difficulty: 20, belt: 'white' }],
      adminSettings: { music: { enabled: false } },
    }));
  });
  await page.goto(origin + '/?engine=snapshot', { waitUntil: 'domcontentloaded' });
  return page;
}

try {
  await server.listen();
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  const admin = await device(true), player = await device(false);
  const slider = name => admin.getByRole('slider', { name, exact: true });
  const bonus = slider('Takedown bonus vs. strikes'), defense = slider('Defend Position strength');
  const save = admin.getByRole('button', { name: 'Save Academy weights', exact: true });
  const hint = player.locator('.combat-moves .arena-help').filter({ hasText: /takedown/i });
  const defend = player.locator('button[data-move-id="arena-defend"]');
  async function openAdmin(strikeValue, defenseValue) {
    await admin.locator('.corner-admin').click();
    await admin.getByLabel('Access code').fill(code);
    await admin.getByRole('button', { name: 'Open Admin' }).click();
    await admin.locator('.platform-outcome [data-state="ready"]').waitFor();
    assert.equal(await bonus.inputValue(), String(strikeValue));
    assert.equal(await defense.inputValue(), String(defenseValue));
    assert.ok(await save.isDisabled());
  }
  async function publish(strikeValue, defenseValue) {
    await save.click();
    await admin.locator('.platform-outcome [data-state="published"]').waitFor();
    assert.deepEqual(published.outcome, { algorithm: { ...algorithm, takedownVsStrikePercent: strikeValue,
      defendPositionPercent: defenseValue }, categoryWeights });
    await player.waitForFunction(version => JSON.parse(localStorage.getItem('jiuquest:published-moves:v1'))?.version === version, published.version);
  }
  await openAdmin(50, 100);
  await player.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }).tap();
  await player.getByRole('button', { name: 'START', exact: true }).tap();
  await hint.filter({ hasText: '50%' }).waitFor();
  assert.match(await defend.innerText(), /63% score/);
  await bonus.fill('25');
  await defense.fill('80');
  assert.match(await admin.locator('#defendPositionPercent-help').innerText(), /Alex scores 51%/);
  assert.match(await admin.locator('#takedownVsStrikePercent-help').innerText(), /40% score becomes 50%/);
  assert.match(await hint.innerText(), /50%/);
  await publish(25, 80);
  await hint.filter({ hasText: '25%' }).waitFor();
  assert.match(await defend.innerText(), /51% score/);
  await player.evaluate(() => { Math.random = () => 0.01; });
  await defend.tap();
  // New white belt, no match bonus, defense weight 1. (88 + 10) / 1.55 × 0.8 rounds to 51.
  assert.match(await player.locator('.arena-outcome').innerText(), /Defend Position 51%/);
  await player.getByRole('button', { name: 'Prepare Next Action' }).tap();
  await admin.reload({ waitUntil: 'domcontentloaded' });
  await openAdmin(25, 80);
  if (process.env.JIUQUEST_MAP_SCREENSHOTS) {
    await admin.locator('.platform-outcome').screenshot({ path: 'tmp/combat-weights-1440.png' });
    await admin.setViewportSize({ width: 390, height: 844 });
    await bonus.evaluate(input => input.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await admin.screenshot({ path: 'tmp/combat-weights-390.png' });
  }
  await bonus.fill('0');
  await publish(0, 80);
  await hint.filter({ hasText: /No takedown bonus against punches or kicks/i }).waitFor();
  assert.match(await defend.innerText(), /51% score/);
  assert.deepEqual(errors, []);
  console.log('Legacy defaults, shared combat weights, reload, live defense scoring and strike bonus off passed.');
} finally {
  await browser?.close();
  await server.close();
}
