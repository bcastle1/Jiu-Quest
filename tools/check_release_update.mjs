// Run with node tools/check_release_update.mjs. Two production bundles are
// served entirely by Playwright. No requests go to the live game or its APIs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, devices, webkit } from 'playwright';
import { build } from 'vite';

const origin = 'https://jiuquest.com';
const settings = 'https://jiuquest-settings.vercel.app';
const start = origin + '/?engine=snapshot&from=release-test#definitions';

async function bundle(letter, runId) {
  const commit = letter.repeat(40);
  const outDir = 'tmp/qa-update-' + letter;
  process.env.VITE_JQ_BUILD = commit;
  process.env.GITHUB_RUN_ID = runId;
  const result = await build({
    cacheDir: 'node_modules/.vite-qa-update-' + letter,
    build: { copyPublicDir: false, outDir },
    logLevel: 'error',
  });
  const files = new Map([result].flat().flatMap(({ output }) =>
    output.map(({ fileName }) => ['/' + fileName, resolve(outDir, fileName)])));
  return { files, receipt: { repository: 'bcastle1/Jiu-Quest', commit, runId } };
}

const first = await bundle('a', '101');
const second = await bundle('b', '102');

async function check(engine, options, device) {
  const browser = await engine.launch(options);
  try {
    let current = first;
    let staleShell = false;
    let sessions = 0;
    const navigations = [];
    const errors = [];
    const context = await browser.newContext({ ...device, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === settings) {
        const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (url.pathname === '/api/players' && request.method() === 'POST' && request.postDataJSON().action === 'status') {
          return route.fulfill({ headers, json: { enabled: false } });
        }
        if (url.pathname === '/api/players' && request.method() === 'POST' && request.postDataJSON().action === 'session') {
          sessions++;
          return route.fulfill({ headers, json: {
            user: { id: 'test', username: 'Taylor', visibility: 'username' }, version: 1,
            progress: { selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Taylor' }] },
          } });
        }
        if (url.pathname === '/api/move-availability' && request.method() === 'GET') {
          return route.fulfill({ headers, json: { version: 1, availability: {} } });
        }
        if (url.pathname === '/api/settings-events') return route.fulfill({ status: 204, headers });
        errors.push('Unexpected API call ' + request.method() + ' ' + url.pathname);
        return route.abort();
      }
      if (url.origin !== origin || !['GET', 'HEAD'].includes(request.method()) || request.resourceType() === 'media') return route.abort();
      if (url.pathname === '/release.json') return route.fulfill({ json: current.receipt });
      if (request.isNavigationRequest()) navigations.push(url);
      if (staleShell && request.isNavigationRequest()) {
        staleShell = false;
        return route.fulfill({ path: first.files.get('/index.html') });
      }
      const file = current.files.get(url.pathname === '/' ? '/index.html' : url.pathname);
      return file ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
        selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Taylor', progress: { 'hip-toss': 10 } }],
        adminSettings: { music: { enabled: false } },
      }));
    });
    const marker = release => page.locator('meta[name="jq-build"][content="' + release.receipt.commit + '"]');
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const checkReceipt = () => page.waitForResponse(response => new URL(response.url()).pathname === '/release.json',
      { timeout: 20000 });

    await page.goto(start, { waitUntil: 'domcontentloaded' });
    await marker(first).waitFor({ state: 'attached' });
    await page.locator('.corner-admin').click();
    const dialog = page.getByRole('dialog', { name: 'Admin Access' });
    const code = dialog.getByLabel('Access code');
    await code.fill('unfinished input');
    await page.waitForTimeout(1800);
    current = second;
    await Promise.all([checkReceipt(), focus()]);
    await page.waitForTimeout(2500); // Outlast a deferred check while the form is still open.
    assert.equal(navigations.length, 1, 'An open dialog must defer the update');
    assert.equal(await code.inputValue(), 'unfinished input');

    await dialog.getByRole('button', { name: 'Close' }).click();
    await marker(second).waitFor({ state: 'attached', timeout: 25000 });
    await page.locator('.corner-admin').waitFor();
    assert.equal(navigations.length, 2);
    assert.ok(navigations[1].searchParams.has('jq-release'), 'The new document bypasses stale cached HTML');
    assert.equal(page.url(), start, 'Only the release parameter is removed from the address');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')));
    assert.equal(saved.fighters.find(fighter => fighter.id === 'test').progress['hip-toss'], 10);
    await page.waitForTimeout(1800);
    await Promise.all([checkReceipt(), focus()]);
    await page.waitForTimeout(1000);
    assert.equal(navigations.length, 2, 'An unchanged release must not trigger another navigation');

    // A suspended tab can open a cached document whose JS has disappeared.
    staleShell = true;
    const stale = start.replace('release-test', 'stale-shell');
    await page.goto(stale, { waitUntil: 'commit' });
    await marker(second).waitFor({ state: 'attached' });
    await page.locator('.corner-admin').waitFor();
    assert.equal(navigations.length, 4, 'A missing entry bundle recovers automatically once');
    assert.equal(page.url(), stale);

    // Let a signed-in player receive a release on the normal timer, without
    // a click, focus event, or user-initiated navigation after publication.
    current = first;
    await page.evaluate(() => sessionStorage.setItem('jiuquest:session:v1', 'fixture'));
    const signedIn = start.replace('release-test', 'session');
    await page.goto(signedIn, { waitUntil: 'domcontentloaded' });
    const account = page.locator('.player-account-trigger[data-state="signed-in"]');
    await account.waitFor();
    await page.getByRole('button', { name: 'Profile', exact: true }).click();
    await page.locator('.view-profile').waitFor();
    current = second;
    await marker(second).waitFor({ state: 'attached', timeout: 25000 });
    await account.waitFor();
    await page.locator('.view-profile').waitFor();
    assert.equal(sessions, 2);
    assert.equal(page.url(), signedIn.split('#')[0]);
    assert.equal(navigations.length, 6);
    assert.deepEqual(errors, []);
    console.log(engine.name(), 'passed automatic updates, dialog deferral, stale shell recovery, URL, guest progress and signed-in section preservation.');
  } finally {
    await browser.close();
  }
}

await check(chromium, { args: ['--mute-audio', '--enable-unsafe-swiftshader'] }, { viewport: { width: 1280, height: 860 } });
if (process.env.JIUQUEST_WEBKIT || existsSync(webkit.executablePath())) {
  await check(webkit, { executablePath: process.env.JIUQUEST_WEBKIT }, devices['iPhone 13']);
}
