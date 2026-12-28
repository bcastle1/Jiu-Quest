// Exercise the real game against a local player API fixture. No accounts,
// emails or saves leave this browser test.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';

const server = await createServer({
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true') },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  for (const width of [390, 1280]) {
    const password = randomBytes(16).toString('hex');
    const invite = randomUUID() + '.' + randomBytes(32).toString('hex');
    const email = 'player7@example.invalid';
    const signup = randomUUID() + '.' + randomBytes(32).toString('hex');
    const reset = randomBytes(32).toString('hex');
    const session = { user: { id: randomUUID(), username: 'player7', visibility: 'username' }, version: 0,
      progress: null, token: randomBytes(32).toString('hex') };
    const place = width === 390 ? 11 : 7;
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(120000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('jiuquest:v1',
      JSON.stringify({ adminSettings: { music: { enabled: false } } })));
    let registered = false, accepted = false, mail = false;
    await page.route('**/*', route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (!req.url().startsWith(url) || req.resourceType() === 'media' ||
          /\.(mp3|m4a|ogg|wav|webm|mp4|jqm)$/i.test(path)) return route.abort();
      if (path !== '/api/players') return route.continue();
      const body = req.postDataJSON();
      const respond = json => route.fulfill({ json });
      const signedIn = req.headers().authorization === 'Bearer ' + session.token;
      if (body.action === 'status') return respond({ enabled: true, emailPaused: !mail, emailDelivery: mail });
      if (body.action === 'leaderboard') {
        const rows = Array.from({ length: 11 }, (_, index) => ({
          place: index + 1, character: 'Gus', name: 'challenger' + index,
          belt: 'white', stripes: 1, matches: 80 - index, wins: 40 - index, score: 1800 - index * 25,
        }));
        const self = rows[place - 1];
        if (registered) self.name = session.user[session.user.visibility] ?? null;
        return respond({ leaders: rows.slice(0, 10), self: signedIn ? self : null, weights });
      }
      if (body.action === 'profile' && signedIn &&
          (body.username === session.user.username || body.currentPassword === password)) {
        session.user = { ...session.user, username: body.username, visibility: body.visibility };
        return respond({ user: session.user });
      }
      if (mail && body.email === email && !('password' in body)) {
        if (body.action === 'register') return respond({ message: 'Check your email to confirm your account.' });
        if (body.action === 'forgot') return respond({ message: 'Check your email for a reset link.' });
      }
      if (mail && body.password === password &&
          ((body.action === 'accept-signup' && body.tokenHash === signup) ||
          (body.action === 'reset' && body.tokenHash === reset))) return respond({ message: 'Password updated.' });
      if (body.action === 'register' && body.username === 'player7' && !body.email && body.password === password) {
        registered = true;
        return respond({ message: 'Account created. Log in with your username and password.' });
      }
      if (body.action === 'login' && registered && body.username === session.user.username && body.password === password) return respond(session);
      if (body.action === 'save') return respond({ version: body.version + 1 });
      if (body.action === 'logout') return respond({});
      if (body.action === 'accept-invite' && body.tokenHash === invite && body.password === password) {
        accepted = true;
        return respond({ message: 'Password updated. Log in with your new password.' });
      }
      errors.push('Unexpected player request for ' + body.action);
      return route.fulfill({ status: 400, json: {} });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const bar = page.locator('.topbar');
    const join = bar.getByRole('button', { name: 'Create account' });
    const form = page.locator('.player-account');
    const field = name => form.locator('input[name="' + name + '"]');
    const submit = () => form.locator('[type="submit"]').click();
    const board = page.locator('.leaderboard');
    const mine = board.locator('tr[data-mine="true"]');
    await board.locator('tbody').waitFor();
    assert.equal(await board.locator('tbody tr').count(), 10);
    assert.equal(await mine.count(), 0);
    await board.getByText('How points work').click();
    await board.getByText(/on Legendary/).waitFor();
    assert.ok(await board.evaluate(node => node.scrollWidth <= node.clientWidth));
    await join.click();
    await page.keyboard.press('Escape');
    await page.locator('.player-account-trigger[data-state="register"]:focus').waitFor();
    await join.click();
    await field('username').fill('player7');
    await field('password').fill(password);
    await field('confirm').fill(password + 'a');
    await submit();
    await form.getByRole('alert').waitFor();
    assert.equal(registered, false);
    await field('confirm').fill(password);
    await submit();
    await form.getByText(/Account created/).waitFor();
    assert.equal(await field('username').inputValue(), 'player7');
    assert.equal(await field('password').inputValue(), '');
    await field('password').fill(password);
    await submit();
    await mine.getByText('player7', { exact: true }).waitFor();
    assert.equal(await mine.count(), 1);
    assert.equal(await mine.getAttribute('data-place'), String(place));
    assert.equal(await board.locator('tfoot tr').count(), place > 10 ? 1 : 0);
    assert.equal(await mine.locator('.leaderboard-score').innerText(), place === 7 ? '1,650' : '1,550');
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    assert.equal(await join.count(), 0);
    await form.getByText('player7', { exact: true }).waitFor();
    const profile = form.getByRole('button', { name: 'Username & leaderboard' });
    const visibility = form.locator('select[name="visibility"]');
    await profile.click();
    assert.equal(await visibility.locator('option[value="email"]').count(), 0);
    await field('username').fill('champion7');
    await field('current').fill(password);
    await submit();
    await form.getByText('champion7', { exact: true }).waitFor();
    await mine.getByText('champion7', { exact: true }).waitFor();
    await profile.click();
    await visibility.selectOption('hidden');
    assert.equal(await field('current').count(), 0);
    await submit();
    await mine.locator('.leaderboard-player').waitFor({ state: 'detached' });
    await mine.getByText('Gus', { exact: true }).waitFor();
    await form.getByRole('button', { name: 'Log out' }).click();
    await join.waitFor();
    await board.locator('tbody').waitFor();
    assert.equal(await mine.count(), 0);
    assert.equal(await board.getByText('champion7').count(), 0);
    await page.goto(url + '?test=invitation#invite=' + invite, { waitUntil: 'domcontentloaded' });
    await form.getByRole('button', { name: 'Set password' }).waitFor();
    assert.ok(!page.url().includes('#'));
    await field('password').fill(password);
    await field('confirm').fill(password);
    await submit();
    await form.getByText(/Password updated/).waitFor();
    assert.ok(accepted);
    mail = true;
    await page.goto(url + '?test=email', { waitUntil: 'domcontentloaded' });
    await join.click();
    await form.getByRole('button', { name: 'Send confirmation link' }).waitFor();
    assert.equal(await field('password').count(), 0);
    await field('username').fill(email);
    await submit();
    await form.getByText(/Check your email to confirm/).waitFor();
    await form.getByRole('button', { name: 'Forgot password?' }).click();
    await field('username').fill(email);
    await submit();
    await form.getByText(/Check your email for a reset/).waitFor();
    for (const [kind, value] of [['signup', signup], ['reset', reset]]) {
      await page.goto(url + '?test=' + kind + '#' + kind + '=' + value, { waitUntil: 'domcontentloaded' });
      await field('confirm').waitFor();
      assert.ok(!page.url().includes('#'));
      await field('password').fill(password);
      await field('confirm').fill(password);
      await submit();
      await form.getByText(/Password updated/).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log('Signup, login, leaderboard, username, visibility, logout, invite and reset passed at ' + width + 'px');
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
