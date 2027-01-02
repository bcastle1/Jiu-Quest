// Run with Node locally or set JIUQUEST_PREVIEW_URL. Player traffic stays in memory.
import assert from 'node:assert/strict';
import { activeFighterId } from './active_fighter.mjs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { loadState } from '../src/storage.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-account-starter', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true') },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});

async function run(page, address, importGuest = false) {
  const username = 'River Hawk';
  const password = randomUUID();
  const account = { token: randomUUID(), user: { id: randomUUID(), username, visibility: 'username' },
    progress: null, version: 0, emailPaused: true };
  let registered = false;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let imported = false;
  page.on('dialog', async dialog => {
    if (importGuest && !imported && dialog.type() === 'confirm' && dialog.message().includes('guest roster')) {
      imported = true;
      return dialog.accept();
    }
    errors.push(dialog.type());
    await dialog.dismiss();
  });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === '/api/players' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const authorized = request.headers().authorization === 'Bearer ' + account.token;
      const credentials = body.username === account.user.username && body.password === password;
      if (body.action === 'status') return reply({ enabled: true, emailPaused: true });
      if (body.action === 'presence') return reply(body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 });
      if (body.action === 'leaderboard') return reply({ leaders: [], roster: [], self: null });
      if (body.action === 'register' && credentials && !registered) {
        registered = true;
        return reply({ message: 'Account created. Log in with your username and password.' });
      }
      if (body.action === 'login' && credentials && registered) return reply(account);
      if (body.action === 'session' && authorized) return reply(account);
      if (body.action === 'profile' && authorized && body.currentPassword === password) {
        account.user = { ...account.user, username: body.username, visibility: body.visibility };
        return reply({ user: account.user });
      }
      if (body.action === 'logout' && authorized) return reply({});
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
  const button = name => page.getByRole('button', { name, exact: true });
  const form = page.locator('.player-account');
  const field = name => form.locator('[name="' + name + '"]');
  const submit = () => form.locator('[type="submit"]').click();
  const guest = loadState();
  const [starter, ryon] = guest.fighters;
  if (importGuest) starter.progress['hip-toss'] = 49;
  await page.addInitScript(save => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(save));
  }, { ...(importGuest && guest), adminSettings: { music: { enabled: false } } });
  async function checkActive(name, id) {
    await page.locator('.dashboard-kicker bdi').filter({ hasText: account.user.username }).waitFor();
    assert.equal(await activeFighterId(page), id);
    assert.equal(await page.locator('.fighter-select strong').textContent(), name);
    assert.equal(await page.locator('.fighter-slot.selected strong').textContent(), name);
    assert.equal(await page.getByRole('dialog').count(), 0);
  }

  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  await button('Create account').click();
  await field('username').fill(username);
  await field('password').fill(password);
  await field('confirm').fill(password);
  await submit();
  await form.getByText(/Account created/).waitFor();
  await field('password').fill(password);
  const saved = page.waitForResponse(response => {
    const request = response.request();
    return response.url().endsWith('/api/players') && request.method() === 'POST' && request.postDataJSON().action === 'save';
  });
  await submit();
  assert.ok((await saved).ok());
  assert.equal(imported, importGuest);
  await checkActive(username, starter.id);
  assert.equal(account.progress.selectedFighterId, starter.id);
  const find = id => account.progress.fighters.find(fighter => fighter.id === id);
  const record = ({ createdAt, updatedAt, publicAlias, ...fighter }) => fighter;
  assert.deepEqual(record(find(starter.id)), { ...record(starter), name: username });
  assert.deepEqual(record(find(ryon.id)), record(ryon));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await checkActive(username, starter.id);

  // The first fighter follows both rename paths and stays selected.
  const go = name => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click();
  await go('Profile');
  const name = page.locator('.athlete-form').getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Sky Runner');
  await name.press('Enter');
  await field('current').fill(password);
  await submit();
  await form.waitFor({ state: 'hidden' });
  assert.equal(account.user.username, 'Sky Runner');
  assert.equal(await name.inputValue(), 'Sky Runner');
  assert.deepEqual(record(find(starter.id)), { ...record(starter), name: 'Sky Runner' });
  await button('Account').click();
  await button('Username & leaderboard').click();
  await field('username').fill('Summit Fox');
  await field('current').fill(password);
  await submit();
  await form.getByText('Account updated.', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'hidden' });
  assert.equal(account.user.username, 'Summit Fox');
  assert.equal(await name.inputValue(), 'Summit Fox');
  assert.deepEqual(record(find(starter.id)), { ...record(starter), name: 'Summit Fox' });
  await go('Overview');
  await checkActive('Summit Fox', starter.id);
  await button('Account').click();
  await button('Log out').click();
  await button('Login').waitFor();
  assert.equal(await page.locator('.fighter-select strong').textContent(), starter.name);

  // A pre-existing account can have a different active fighter and custom name.
  account.progress.selectedFighterId = ryon.id;
  find(ryon.id).name = 'North Star';
  account.version++;
  await button('Login').click();
  await field('username').fill('Summit Fox');
  await field('password').fill(password);
  await submit();
  await checkActive('North Star', ryon.id);
  assert.deepEqual(errors, []);
  console.log(page.viewportSize().width, importGuest ? 'import' : 'fresh', 'signup, starter record, reload, both rename paths, guest and returning roster passed');
}

let browser;
try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  for (const [width, importGuest] of [[1440, false], [390, false], [390, true]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await run(page, new URL(target || server.resolvedUrls.local[0]), importGuest);
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
