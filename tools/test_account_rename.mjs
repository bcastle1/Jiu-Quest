// Run node tools/test_account_rename.mjs locally, or set JIUQUEST_PREVIEW_URL to a release.
// Both runs use a fresh session and a versioned in-memory account. No writes reach a server.
import assert from 'node:assert/strict';
import { activeFighterId, chooseFighter, fighterNames } from './active_fighter.mjs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { createFighter, playerProgress } from '../src/storage.js';
import { leaderboardStats } from '../settings-service/leaderboard.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-account-rename', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true') },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const toss = allMoves.find(move => move.id === 'hip-toss');
const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: move === toss }]));
const token = randomUUID();
const password = randomUUID();
const custom = 'Custom Ace';
const renamed = 'MatChampion';
const profileName = 'Profile Ace';
const initial = playerProgress({
  selectedFighterId: 'active',
  fighters: [
    createFighter({ id: 'active', name: custom, progress: { [toss.id]: 50 }, watchedTechniques: [toss.id], matches: 12, wins: 8, losses: 4 }),
    createFighter({ id: 'other', name: 'Other Star', progress: { 'hip-toss': 17 } }),
  ],
});
const makeAccount = () => ({
  user: { id: randomUUID(), username: 'OldPlayer', visibility: 'hidden' },
  progress: initial, version: 1, emailPaused: true,
});
let account;
let profileRequests = 0;
const errors = [];
function mockPlayers(route) {
  const request = route.request();
  const reply = (json, status = 200) => route.fulfill({ status, json });
  const body = request.postDataJSON();
  if (body.action === 'presence') return reply(body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 });
  if (body.action === 'leaderboard') {
    const { character } = leaderboardStats(account.progress).fighters[0];
    const row = { place: 1, character, name: account.user.visibility === 'username' ? account.user.username : null,
      score: 40, matches: 12, wins: 8, belt: 'white', stripes: 0 };
    return reply({ leaders: [row], roster: [{ ...row, active: true, fighterId: 'active' }], self: row });
  }
  if (request.headers().authorization !== 'Bearer ' + token) return reply({ message: 'Unknown session' }, 401);
  if (body.action === 'session') return reply(account);
  if (body.action === 'play-event' && body.kind === 'match_start' && body.test) return reply({ ok: true });
  if (body.action === 'profile') {
    profileRequests++;
    if (body.username !== account.user.username && body.currentPassword !== password) {
      return reply({ message: 'Check your current password.' }, 400);
    }
    if (body.username === 'TakenPlayer') return reply({ message: 'That username is taken.' }, 409);
    account.user = { ...account.user, username: body.username, visibility: body.visibility };
    return reply({ user: account.user });
  }
  if (body.action === 'save') {
    if (body.version !== account.version) return reply({}, 409);
    account.progress = body.progress;
    return reply({ version: ++account.version });
  }
  errors.push('Unexpected account action ' + body.action);
  return reply({}, 400);
}

async function run(page, address) {
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/players' && request.method() === 'POST') return mockPlayers(route);
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== address.origin || /\.(mp3|m4a|wav|ogg|aac|opus|jqm|flac)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ token, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    sessionStorage.setItem('jiuquest:session:v1', token);
    localStorage.setItem('jiuquest:announcer', 'off');
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      npcs: [{ id: 'rival', name: 'Rival', belt: 'white', stripes: 0, difficulty: 30 }],
      adminSettings: { algorithm: { npcVariance: 0 }, music: { enabled: false } },
    }));
  }, { token, availability });

  const go = name => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click();
  const button = name => page.getByRole('button', { name, exact: true });
  const form = page.locator('.player-account');
  async function editAccount(username, visibility) {
    await button('Account').click();
    await button('Username & leaderboard').click();
    if (username) {
      await form.locator('[name="username"]').fill(username);
      await form.locator('[name="current"]').fill(password);
    }
    if (visibility) await form.locator('[name="visibility"]').selectOption(visibility);
    await button('Save changes').click();
    const failed = username === 'TakenPlayer';
    await form.getByText(failed ? 'That username is taken.' : 'Account updated.', { exact: true }).waitFor();
    if (!failed) await form.getByText('Progress saved to your account.', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
  }
  async function checkRoster(name) {
    assert.equal(await page.locator('.fighter-select strong').textContent(), name);
    assert.equal(await activeFighterId(page), 'active');
    assert.deepEqual(await fighterNames(page), [name, 'Other Star', 'Gus']);
  }
  const nameInput = page.locator('.athlete-form').getByRole('textbox', { name: 'Name', exact: true });
  async function checkProfile(name) {
    await go('Overview');
    assert.equal(await page.locator('.dashboard-kicker bdi').textContent(), name);
    assert.equal(await page.locator('.fighter-slot.selected strong').textContent(), name);
    await go('Profile');
    assert.equal(await page.locator('.profile-rank h1').textContent(), name);
    assert.equal(await nameInput.inputValue(), name);
  }

  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('.dashboard-kicker bdi').textContent(), 'OldPlayer');
  await checkRoster(custom);
  await editAccount(null, 'username'); // Sharing the existing username alone must preserve a custom name.
  assert.equal(account.user.visibility, 'username');
  await checkRoster(custom);
  await editAccount('TakenPlayer');
  await checkRoster(custom);

  await go('Academy');
  await button('START').click();
  await page.locator('.combat-moves button:enabled[data-move-id="' + toss.id + '"]').click();
  const cards = page.getByRole('list', { name: toss.name + ' step order' }).getByRole('listitem');
  await cards.first().waitFor();
  for (const [to, step] of toss.steps.entries()) {
    const from = (await cards.locator('> p').allTextContents()).indexOf(step);
    assert.ok(from >= to, step);
    for (let i = from; i > to; i--) await cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }).click();
  }
  await button('Submit sequence').click();
  await page.locator('.arena-outcome[data-fighter-move="' + toss.id + '"]').waitFor();
  const history = page.getByRole('log', { name: 'Exchange history' }).locator('p');
  const before = await history.allTextContents();
  assert.ok(before.includes(custom + ' versus Rival. Fight!'));
  assert.ok(before[1].startsWith(custom + ' · ' + toss.name));

  async function checkRename(name) {
    await checkRoster(name);
    assert.equal(await page.locator('.round-core > span').textContent(), 'Exchange 2');
    assert.deepEqual(await page.locator('.arena-top .fighter-card strong').allTextContents(), [name, 'Rival']);
    assert.deepEqual(await history.allTextContents(), before.map(line => line.replaceAll(custom, name)));
    await checkProfile(name);
    // Only the active name, its private fallback and edit timestamp can change.
    const persisted = progress => progress.fighters.map(({ updatedAt, ...fighter }) => fighter);
    const expected = persisted(initial);
    expected[0].name = name;
    expected[0].publicAlias = custom;
    expected[0].arenaStreak = { moveId: toss.id, count: 1 };
    expected[0].opponentStreaks = { rival: { moveId: toss.id, count: 1 } };
    assert.equal(account.user.username, name);
    assert.equal(account.user.visibility, 'username');
    assert.equal(account.progress.selectedFighterId, initial.selectedFighterId);
    assert.deepEqual(persisted(account.progress), expected);
  }
  await editAccount(renamed);
  await checkRename(renamed);

  // Profile must confirm the new login before updating either name.
  const original = structuredClone(account);
  const dialog = page.getByRole('dialog');
  const current = dialog.getByLabel('Current password', { exact: true });
  const submit = dialog.getByRole('button', { name: 'Save changes', exact: true });
  async function proposeName(name, enter) {
    await nameInput.fill(name);
    if (enter) await nameInput.press('Enter');
    else await nameInput.blur();
    await current.waitFor();
    assert.ok(await current.evaluate(input => input.required && input.type === 'password'));
    assert.equal(await current.inputValue(), '');
    assert.equal(await page.locator('.profile-rank h1').textContent(), renamed);
    assert.deepEqual(account, original);
  }
  async function dismissRename() {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await nameInput.inputValue(), renamed);
    await checkRoster(renamed);
    assert.deepEqual(account, original);
  }
  const beforeCancel = profileRequests;
  await nameInput.fill('Two  Spaces');
  assert.equal(await nameInput.getAttribute('aria-invalid'), 'true');
  await nameInput.blur();
  assert.equal(await dialog.count(), 0);
  assert.equal(await nameInput.inputValue(), renamed);
  await proposeName('Cancelled Player', false);
  await dismissRename();
  assert.equal(profileRequests, beforeCancel);
  await proposeName(profileName, true);
  await current.fill('incorrect');
  await submit.click();
  await dialog.getByText('Check your current password.', { exact: true }).waitFor();
  await dismissRename();
  await proposeName('TakenPlayer', true);
  await current.fill(password);
  await submit.click();
  await dialog.getByText('That username is taken.', { exact: true }).waitFor();
  await dismissRename();
  await proposeName(profileName, page.viewportSize().width > 600);
  await current.fill(password);
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await nameInput.inputValue(), profileName);
  await go('Academy');
  await checkRename(profileName);

  async function reloadMatch(name) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('.round-core > span').textContent(), 'Exchange 2');
    assert.deepEqual(await history.allTextContents(), before.map(line => line.replaceAll(custom, name)));
    await go('Overview');
  }
  await reloadMatch(profileName);
  assert.equal(await page.locator('.dashboard-kicker bdi').textContent(), profileName);
  await checkRoster(profileName);
  await button('Account').click();
  assert.equal(await form.locator('.account-address').textContent(), profileName);
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'hidden' });
  const signedInRow = page.locator('tr[data-active="true"] .leaderboard-name');
  assert.equal(await signedInRow.textContent(), profileName);
  await editAccount('TakenPlayer', 'hidden');
  assert.equal(account.user.visibility, 'username');
  assert.equal(leaderboardStats(account.progress).fighters[0].character, profileName);
  await editAccount(null, 'hidden');
  assert.equal(leaderboardStats(account.progress).fighters[0].character, custom);
  assert.equal(await signedInRow.textContent(), profileName);
  await editAccount('Private Player');
  assert.equal(leaderboardStats(account.progress).fighters[0].character, custom);
  await reloadMatch('Private Player');
  assert.equal(await page.locator('.dashboard-kicker bdi').textContent(), 'Private Player');
  await checkRoster('Private Player');
  assert.equal(await signedInRow.textContent(), 'Private Player');
  await go('Profile');
  await nameInput.fill('Hidden Ace');
  await page.locator('.profile-rank h1').click();
  await current.waitFor();
  assert.ok(await dialog.getByText('Hidden Ace', { exact: true }).isVisible());
  await current.fill(password);
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(account.user.visibility, 'hidden');
  assert.equal(account.user.username, 'Hidden Ace');
  assert.equal(leaderboardStats(account.progress).fighters[0].character, custom);
  await checkRoster('Hidden Ace');
  await go('Overview');
  assert.equal(await signedInRow.textContent(), 'Hidden Ace');
  await editAccount(renamed, 'username');
  assert.equal(leaderboardStats(account.progress).fighters[0].character, renamed);
  await checkProfile(renamed);

  // Matching an existing login on another fighter needs only a roster save.
  const beforeMatch = profileRequests;
  await chooseFighter(page, 'other');
  assert.equal(await nameInput.inputValue(), 'Other Star');
  await nameInput.fill(renamed);
  await nameInput.blur();
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.locator('.profile-rank h1').textContent(), renamed);
  await button('Account').click();
  await form.getByText('Progress saved to your account.', { exact: true }).waitFor();
  assert.equal(profileRequests, beforeMatch);
  assert.equal(account.progress.fighters[1].name, renamed);
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('.dashboard-kicker bdi').textContent(), renamed);
  assert.equal(await activeFighterId(page), 'other');
  assert.deepEqual(await fighterNames(page), [renamed, renamed, 'Gus']);
  assert.equal(account.progress.fighters[1].progress['hip-toss'], 17);
  assert.deepEqual(errors, []);
  console.log(page.viewportSize().width, 'Account and Profile rename passed, including cancel, rejection, active match, privacy and reload.');
}

let browser;
try {
  await server?.listen();
  browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  for (const width of [1440, 390]) {
    account = makeAccount();
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await run(page, new URL(target || server.resolvedUrls.local[0]));
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
