// Run node tools/test_blocked_words.mjs locally or set JIUQUEST_PREVIEW_URL to the release.
// Both devices use the real settings handler against a private, in-memory snapshot.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { settingsHandler } from '../settings-service/handler.js';
import { defaultBlockedWords } from '../src/nameModeration.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-blocked-words', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const availability = { 'hip-toss': { training: false } };
let snapshot = { version: 0, availability };
const handler = settingsHandler({
  env: { ADMIN_CODE_VERIFIER: verifier, ADMIN_SESSION_KEY: randomBytes(32).toString('hex') },
  read: async () => ({ snapshot, etag: String(snapshot.version) }),
  write: async (next, etag) => {
    if (String(snapshot.version) !== etag) return false;
    snapshot = next;
    return true;
  },
});
async function request(method, body, authorization, origin = 'https://jiuquest.com') {
  const result = { headers: {} };
  await handler({ method, body, headers: { origin, authorization, 'content-type': 'application/json' } }, {
    setHeader(name, value) { result.headers[name] = value; },
    status(status) { result.status = status; return this; },
    json(json) { result.json = json; },
    end() {},
  });
  return result;
}

const errors = [];
let browser;
async function device(mobile) {
  const address = new URL(target || server.resolvedUrls.local[0]);
  // Dev builds verify the code in the browser and identify their session as "local".
  const session = server && (await request('POST', { code })).json.token;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(120000);
  page.on('pageerror', error => errors.push(error.message));
  await page.context().route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith('/move-availability')) {
      const auth = req.headers().authorization;
      const result = await request(req.method(), req.postDataJSON(),
        session && auth === 'Bearer local' ? 'Bearer ' + session : auth, server ? undefined : address.origin);
      return route.fulfill(result);
    }
    // No writes, account requests or third-party traffic leave this isolated browser.
    if (req.method() !== 'GET' || url.origin !== address.origin || req.resourceType() === 'media'
      || /\.(mp3|m4a|ogg|wav|webm|mp4|jqm)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Alex' }],
      adminSettings: { music: { enabled: false } },
    }));
  });
  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  const press = target => mobile ? target.tap() : target.click();
  const trigger = page.locator('.admin-actions').getByRole('button', { name: 'Blocked words', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Blocked words', exact: true });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const entry = dialog.getByRole('textbox', { name: 'Word to block' });
  const search = dialog.getByRole('searchbox', { name: 'Search blocked words' });
  const rows = dialog.getByRole('list', { name: 'Blocked words list' }).getByRole('button');
  const click = name => press(button(name));
  await press(page.locator('.corner-admin'));
  await page.getByLabel('Access code').fill(code);
  await press(page.getByRole('button', { name: 'Open Admin' }));
  await press(trigger);
  await rows.first().waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= innerWidth),
    'the word editor fits the viewport');
  async function add(word) {
    await entry.fill(word);
    await click('Add word');
  }
  async function save() {
    await click('Save changes');
    await dialog.getByRole('status').filter({ hasText: 'Changes saved for all players.' }).waitFor();
    assert.ok(await button('Save changes').isDisabled());
    assert.deepEqual(snapshot.availability, availability);
  }
  return { page, press, trigger, dialog, button, entry, search, rows, click, add, save };
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  const desktop = await device(false);
  const { page, trigger, dialog, entry, search, rows, click, add } = desktop;
  assert.equal(await rows.count(), defaultBlockedWords.length);
  await add('.*');
  assert.equal(await entry.getAttribute('aria-invalid'), 'true');
  await add('Mín-ty');
  await desktop.button('Remove minty').waitFor();
  await add('MINTY');
  await dialog.getByRole('alert').filter({ hasText: /already/ }).waitFor();
  assert.equal(await rows.count(), defaultBlockedWords.length + 1);
  await click('Cancel');
  await click('Discard changes');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  assert.equal(snapshot.version, 0);
  await trigger.click();
  assert.equal(await rows.count(), defaultBlockedWords.length);
  await click('Close');
  const timer = page.getByRole('spinbutton', { name: 'Easy seconds', exact: true });
  await timer.fill('42');
  await trigger.click();
  await search.fill('TURD');
  assert.equal(await rows.count(), 1);
  await click('Remove turd');
  await add('Minty');
  await desktop.save();
  assert.deepEqual([...snapshot.blockedWords].sort(), [...defaultBlockedWords.filter(word => word !== 'turd'), 'minty'].sort());
  await click('Close');
  assert.equal(await timer.inputValue(), '42');
  assert.ok(await page.getByRole('button', { name: 'Publish changes', exact: true }).isEnabled());
  assert.equal(snapshot.arenaSeconds, undefined, 'saving words leaves the timer draft unpublished');
  await page.getByRole('button', { name: 'Discard', exact: true }).click();

  const profile = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Profile', exact: true });
  const name = page.locator('.athlete-form').getByRole('textbox', { name: 'Name', exact: true });
  await profile.click();
  await name.fill('AlexMi-NTy7');
  assert.equal(await name.getAttribute('aria-invalid'), 'true');
  await name.blur();
  assert.equal(await name.inputValue(), 'Alex');
  await name.fill('AlexTurd7');
  await name.blur();
  assert.equal(await name.inputValue(), 'AlexTurd7', 'removed default words stay removed');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await profile.click();
  assert.equal(await name.inputValue(), 'AlexTurd7', 'reloading respects the saved list');

  const phone = await device(true);
  await phone.search.fill('minty');
  await phone.click('Remove minty');
  // A second edit lands after the phone has opened its draft.
  snapshot = { ...snapshot, version: snapshot.version + 1, blockedWords: [...snapshot.blockedWords, 'raven'] };
  await phone.click('Save changes');
  await phone.click('Discard and reload');
  await phone.search.fill('raven');
  await phone.button('Remove raven').waitFor();
  await phone.search.fill('minty');
  await phone.click('Remove minty');
  await phone.save();
  assert.ok(snapshot.blockedWords.includes('raven') && !snapshot.blockedWords.includes('minty'));

  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(version => JSON.parse(localStorage.getItem('jiuquest:published-moves:v1'))?.version === version,
    snapshot.version);
  await name.fill('AlexRaven7');
  assert.equal(await name.getAttribute('aria-invalid'), 'true');
  await name.fill('AlexMi-NTy7');
  await name.blur();
  assert.equal(await name.inputValue(), 'AlexMi-NTy7', 'other devices pick up additions and removals');
  assert.deepEqual(errors, []);
  console.log('Blocked words passed on desktop and phone with isolated settings, including discard, conflicts, reload and fighter renames.');
} finally {
  await browser?.close();
  await server?.close();
}
