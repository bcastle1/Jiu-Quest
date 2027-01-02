// Run locally or set JIUQUEST_PREVIEW_URL. No account requests leave the browser.
import assert from 'node:assert/strict';
import { activeFighterId } from './active_fighter.mjs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createFighter, loadState, playerProgress } from '../src/storage.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-existing-email', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true') },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(address, width) {
  const email = 'returning-player@example.invalid';
  const password = randomUUID();
  const username = 'River Hawk';
  const active = createFighter({ name: 'Previous Name', wins: 19, losses: 5, matches: 24,
    progress: { 'hip-toss': 32, 'trap-roll-escape': 9 } });
  const roster = playerProgress(loadState());
  roster.fighters.push(active);
  roster.selectedFighterId = active.id;
  const account = { user: { id: randomUUID(), username: null, email, visibility: 'username' },
    progress: structuredClone(roster), version: 7, emailDelivery: true };
  const notice = 'Choose an available username to finish logging in.';
  const taken = 'That username is taken. Choose another or log in.';
  const errors = [];
  let prompts = 0, conflicts = 0, resumes = 0;
  const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('jiuquest:v1', JSON.stringify({ adminSettings: { music: { enabled: false } } }));
  });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === '/api/players' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const authorized = account.token && request.headers().authorization === 'Bearer ' + account.token;
      if (body.action === 'status') return reply({ enabled: true, emailDelivery: true });
      if (body.action === 'presence') return reply(body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 });
      if (body.action === 'leaderboard') return reply({ leaders: [], roster: [], self: null });
      if (body.action === 'login' && body.email === email && body.password === password) {
        if (!account.user.username) {
          if (body.signupUsername === undefined) {
            prompts++;
            return reply({ needsUsername: true, message: notice, visibility: account.user.visibility });
          }
          if (body.signupUsername === 'Taken Name') {
            conflicts++;
            return reply({ message: taken }, 409);
          }
          if (body.signupUsername !== username) return reply({}, 400);
          account.user.username = username;
          Object.assign(account.progress.fighters.find(f => f.id === active.id),
            { name: username, publicAlias: active.name, updatedAt: Date.now() });
          account.version++;
        } else if (body.signupUsername !== undefined) errors.push('Repeated username claim');
        account.token = randomUUID();
        return reply(account);
      }
      if (body.action === 'session' && authorized) {
        resumes++;
        return reply(account);
      }
      if (body.action === 'logout' && authorized) {
        delete account.token;
        return reply({});
      }
      errors.push('Unexpected account action ' + body.action);
      return reply({}, 400);
    }
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return reply({ version: 0, availability: {} });
    if (url.origin !== address.origin || request.resourceType() === 'media' || url.pathname.endsWith('.jqm')) return route.abort();
    return route.continue();
  });
  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  const bar = page.locator('.topbar');
  const login = bar.getByRole('button', { name: 'Login', exact: true });
  const form = page.locator('.player-account');
  const field = name => form.locator('input[name="' + name + '"]');
  const submit = () => form.locator('button[type="submit"]').click();
  const token = () => page.evaluate(() => sessionStorage.getItem('jiuquest:session:v1'));
  const choice = field('signupUsername');
  async function signIn() {
    await login.click();
    await field('username').fill(email);
    await field('password').fill(password);
    await submit();
  }
  async function checkPrompt() {
    await form.getByText(notice, { exact: true }).waitFor();
    assert.equal(await form.getByRole('button', { name: 'Save and log in', exact: true }).getAttribute('type'), 'submit');
    assert.ok(await choice.evaluate(input => input.required && input.validity.valueMissing));
    assert.equal(await token(), null);
    assert.equal(await page.locator('.fighter-select strong').textContent(), 'Gus');
    assert.deepEqual(account.progress, roster);
  }
  await signIn();
  await checkPrompt();
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'hidden' });
  assert.ok(await login.isVisible());
  assert.equal(await token(), null);
  await signIn();
  await checkPrompt();
  await submit();
  assert.equal(prompts, 2);
  await choice.fill('Taken Name');
  await submit();
  await form.getByText(taken, { exact: true }).waitFor();
  assert.equal(conflicts, 1);
  assert.equal(await token(), null);
  assert.deepEqual(account.progress, roster);
  await choice.fill(username);
  await submit();
  async function checkRoster() {
    await page.locator('.dashboard-kicker bdi').filter({ hasText: username }).waitFor();
    assert.equal(await token(), account.token);
    assert.equal(await form.count(), 0);
    assert.equal(await activeFighterId(page), active.id);
    assert.equal(await page.locator('.fighter-select strong').textContent(), username);
    assert.equal(await page.locator('.fighter-slot.selected strong').textContent(), username);
    assert.deepEqual(await page.locator('.fighter-slot:not(.create) strong').allTextContents(),
      roster.fighters.map(f => f.id === active.id ? username : f.name));
    const stat = label => page.locator('.stats-strip .stat').filter({ hasText: label }).locator('strong').textContent();
    assert.equal(await stat('Wins'), '19');
    assert.equal(await stat('Clean Reps'), '41');
    assert.ok(!(await page.locator('body').innerText()).includes(email.split('@')[0]));
    assert.equal(account.version, 8);
    assert.deepEqual(errors, []);
  }
  await checkRoster();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await checkRoster();
  assert.ok(resumes > 0);
  await bar.getByRole('button', { name: 'Account', exact: true }).click();
  await form.getByRole('button', { name: 'Log out', exact: true }).click();
  await login.waitFor();
  await signIn();
  await checkRoster();
  assert.equal(prompts, 2);
  await page.close();
  console.log(width, 'required username, dismissal, retry, selected fighter, progress, reload and subsequent login passed');
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  for (const width of [1440, 390]) await run(new URL(target || server.resolvedUrls.local[0]), width);
} finally {
  await browser?.close();
  await server?.close();
}
