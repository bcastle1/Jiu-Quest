// Run locally or set JIUQUEST_PREVIEW_URL. All account traffic stays in memory.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { loadState } from '../src/storage.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-email-starter', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true') },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(address, width) {
  const email = 'private-player@example.invalid';
  const proposal = 'River Hawk';
  const lateConflict = width === 768;
  const username = width === 390 || lateConflict ? 'Summit Fox' : proposal;
  const password = width === 390 ? '08462731' : randomUUID();
  const id = randomUUID();
  const tokenHash = id + '.' + randomBytes(32).toString('hex');
  const account = { token: randomUUID(), user: { id, username, email, visibility: 'username' },
    progress: null, version: 0, emailDelivery: true };
  const errors = [];
  let registered = false, activated = false, conflict = false;
  const taken = 'That username is taken. Choose another or log in.';

  async function open(fragment = '') {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem('jiuquest:v1')) {
        localStorage.setItem('jiuquest:v1', JSON.stringify({ adminSettings: { music: { enabled: false } } }));
      }
    });
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      const reply = (json, status = 200) => route.fulfill({ status, json });
      if (url.pathname === '/api/players' && request.method() === 'POST') {
        const body = request.postDataJSON();
        const authorized = request.headers().authorization === 'Bearer ' + account.token;
        if (body.action === 'status') return reply({ enabled: true, emailDelivery: true });
        if (body.action === 'presence') return reply(body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 });
        if (body.action === 'leaderboard') return reply({ leaders: [], roster: [], self: null });
        if (body.action === 'register' && body.email === email && !('password' in body) && !registered) {
          if (body.username === 'Taken Name') return reply({ message: taken }, 409);
          if (body.username === proposal) {
            registered = true;
            return reply({ message: 'Check your email to confirm your account.' });
          }
        }
        if (body.action === 'accept-signup' && registered && !activated &&
            body.tokenHash === tokenHash && body.password === password) {
          if (lateConflict && body.username === proposal) {
            activated = true;
            return reply({ needsUsername: true, message: 'Log in with your email and choose another username.' });
          }
          if (width === 390 && !conflict && body.username === proposal) {
            conflict = true;
            return reply({ message: taken }, 409);
          }
          if (body.username === username) {
            activated = true;
            return reply({ message: 'Account created. Log in with your username or email.', username });
          }
        }
        if (body.action === 'login' && activated && body.password === password &&
            (lateConflict ? body.email === email && body.signupUsername === username : body.username === username)) return reply(account);
        if (body.action === 'session' && authorized) return reply(account);
        if (body.action === 'save' && authorized && body.version === account.version) {
          account.progress = body.progress;
          return reply({ version: ++account.version });
        }
        errors.push('Unexpected account action ' + body.action);
        return reply({}, 400);
      }
      if (request.method() !== 'GET') return route.abort();
      if (url.pathname.endsWith('/move-availability')) return reply({ version: 0, availability: {} });
      if (url.origin !== address.origin || request.resourceType() === 'media' || url.pathname.endsWith('.jqm')) return route.abort();
      return route.continue();
    });
    await page.goto(address.href + fragment, { waitUntil: 'domcontentloaded' });
    const form = page.locator('.player-account');
    const field = name => form.locator('input[name="' + name + '"]');
    const submit = () => form.locator('button[type="submit"]').click();
    return { page, form, field, submit };
  }

  const signup = await open();
  await signup.page.getByRole('button', { name: 'Create account', exact: true }).click();
  await signup.form.getByRole('button', { name: 'Send confirmation link' }).waitFor();
  assert.equal(await signup.form.getByRole('button', { name: 'Username', exact: true }).count(), 0);
  assert.equal(await signup.form.getByRole('group', { name: 'Register with' }).count(), 0);
  assert.equal(await signup.field('password').count(), 0);
  assert.equal(await signup.field('email').count(), 1, 'Email and username must be separate fields.');
  await signup.field('email').fill(email);
  assert.ok(await signup.field('username').evaluate(input => input.required && !input.validity.valid));
  await signup.submit();
  assert.equal(registered, false);
  await signup.field('username').fill('Taken Name');
  await signup.submit();
  await signup.form.getByText(taken, { exact: true }).waitFor();
  assert.equal(registered, false);
  await signup.field('username').fill(proposal);
  await signup.submit();
  await signup.form.getByText(/Check your email to confirm/).waitFor();
  assert.ok(registered);
  await signup.page.close();

  // A different browser follows the emailed link without any storage from signup.
  const { page, form, field, submit } = await open('#signup=' + tokenHash + '&username=' + encodeURIComponent(proposal));
  await form.getByRole('button', { name: 'Set password' }).waitFor();
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await field('username').inputValue(), proposal);
  assert.ok(await field('username').evaluate(input => input.required && !input.readOnly));
  assert.equal(await field('password').evaluate(input => input.minLength), 8);
  await field('password').fill('1234567');
  await field('confirm').fill('1234567');
  await submit();
  assert.equal(activated, false);
  await field('password').fill(password);
  await field('confirm').fill(password);
  await submit();
  if (width === 390) {
    await form.getByText(taken, { exact: true }).waitFor();
    assert.ok(conflict && !activated);
    await field('username').fill(username);
    await field('password').fill(password);
    await field('confirm').fill(password);
    await submit();
  }
  await form.getByRole('button', { name: lateConflict ? 'Save and log in' : 'Log in', exact: true }).waitFor();
  assert.ok(activated);
  assert.equal(await field('password').inputValue(), '');
  assert.equal(await field('username').inputValue(), lateConflict ? '' : username);
  if (lateConflict) {
    await field('username').fill(email);
    await field('signupUsername').fill(username);
  }
  await field('password').fill(password);
  const saved = page.waitForResponse(response => response.url().endsWith('/api/players') &&
    response.request().method() === 'POST' && response.request().postDataJSON().action === 'save');
  await submit();
  assert.ok((await saved).ok());
  const emailLabel = email.split('@')[0];
  assert.ok(!JSON.stringify(account.progress).includes(emailLabel));
  const active = account.progress.fighters.find(fighter => fighter.id === account.progress.selectedFighterId);
  assert.equal(active.name, username);
  assert.deepEqual(active.progress, loadState().fighters[0].progress);
  async function checkFighter() {
    await page.locator('.dashboard-kicker bdi').filter({ hasText: username }).waitFor();
    assert.equal(await page.locator('.fighter-select strong').textContent(), username);
    assert.equal(await page.locator('.fighter-slot.selected strong').textContent(), username);
    assert.ok(!(await page.locator('body').innerText()).includes(emailLabel));
  }
  await checkFighter();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await checkFighter();
  assert.deepEqual(errors, []);
  await page.close();
  console.log(width, 'email signup, username retry, cross-browser activation, starter and reload passed');
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  for (const width of [1440, 768, 390]) await run(new URL(target || server.resolvedUrls.local[0]), width);
} finally {
  await browser?.close();
  await server?.close();
}
