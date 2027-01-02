// Exercise the real game against a local player API fixture. No accounts,
// emails or saves leave this browser test.
import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';
import { allMoves } from '../src/data/curriculum.js';
import { starterCredits } from '../src/starterCredits.js';
import { checkBeltTip } from './check_belt_badge.mjs';

const portraits = [
  { athleteFace: 'tuya' },
  { athleteFace: 'dean', athleteHair: 'curly-fade', athleteHairStyled: true, athleteHairColor: 'brown',
    athleteBeard: 'stubble', athleteFacialHair: 'stubble', athleteSkinTone: '#a86b4d' },
  ...['omari', 'bruce', 'vivian', 'aoi', 'mateo', 'celeste', 'orlando', 'trey', 'cameron'].map(athleteFace => ({ athleteFace })),
];
const fighters = ['Mina', 'Gus', 'Leon', 'Marco', 'Rhea', 'Kira', 'Gus', 'Sora', 'Noah', 'Jay', 'Gus',
  ...Array.from({ length: 89 }, (_, index) => 'Challenger ' + (index + 12))];
const zero = Object.fromEntries(Object.keys(weights).map(key => [key, 0]));
const expectedRate = (wins, losses) => wins + losses ? Math.round(1000 * wins / (wins + losses)) / 10 + '%' : '—';
const countsByFighter = [
  // Two wins and three losses (at 83, 90 and 20) have a recorded difficulty.
  { belt: 1, stripe: 3, match: 80, win: 40, traditional: 12, legendary: 8,
    rivalDifficulty: (83 - 20) + (98 - 20), lossTraditional: 2, lossLegendary: 1, lossRival: 6 + 7 + 0,
    rep: 275, learned: 36, mastered: 2 },
  // Gus starts with two displayed stripes, but no points for the starter credit.
  { ...zero, match: 80, win: 40 },
  // Academy 21–17 and Tournament 1–3. Two exits count as losses without completion credit.
  { ...zero, stripe: 3, match: 40, win: 22, tournament: 1, lossTournament: 1, tournamentPenalty: 2, rep: 140, learned: 27 },
  { ...zero, stripe: 3, match: 39, win: 21, rep: 135, learned: 27 },
  ...Array.from({ length: 7 }, (_, index) => ({
    ...zero, stripe: 2, match: 47 - index, win: 24 - index, traditional: 8, legendary: 4, rep: 90, learned: 18,
  })),
  ...Array.from({ length: 14 }, (_, index) => ({ ...zero, match: 65 - index })),
  // Keep positive, distinct scores down to place 100 without changing the first 25.
  ...Array.from({ length: 74 }, (_, index) => ({ ...zero, match: 51 - Math.floor(index / 2), win: 1 - index % 2 })),
  { ...zero, match: 2, win: 1, tournament: 1, lossTournament: 1, tournamentPenalty: 1 },
];

// Match the training counts on each standing. The starter's actual training
// appears in the profile even though those reps do not count toward points.
const moveIds = [...new Set(['double-leg-takedown', 'rear-naked-choke', 'hip-toss',
  ...allMoves.filter(move => move.belt === 'blue' && !move.preview).map(move => move.id)])];
const profiles = countsByFighter.map((counts, index) => {
  const techniques = index === 1 ? starterCredits.gus.progress : Object.fromEntries(
    moveIds.slice(0, counts.learned).map((id, n) => [id, n < counts.mastered ? 50 : 5]));
  const extra = counts.rep - counts.learned * 5 - counts.mastered * 45;
  if (extra) techniques['trap-roll-escape'] += extra;
  return {
    giTop: index % 2 ? '#112a58' : '#f8fbff', giPants: '#151922', emblem: index % 2 ? 'wave' : 'lion',
    cleanReps: Object.values(techniques).reduce((sum, reps) => sum + reps, 0), techniques,
  };
});

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-player-accounts', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true'),
    'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify('settings-fixture') },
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
    const session = { user: { id: randomUUID(), username: 'Player 7', visibility: 'username', createdAt: '2025-03-18T12:00:00Z' }, version: 0,
      progress: null, token: randomBytes(32).toString('hex') };
    const place = width === 390 ? 11 : 7;
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: 'en-US', timezoneId: 'UTC' });
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(120000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('jiuquest:v1',
      JSON.stringify({ adminSettings: { music: { enabled: false } } })));
    let registered = false, accepted = false, mail = false, rankedCount = 100;
    let settings = { version: 1, availability: {}, leaderboardWeights: weights };
    let duplicate = false;
    let penalized = false;
    let pendingEmail;
    let deletionRequests = 0;
    await page.route('**/*', route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (!req.url().startsWith(url) || req.resourceType() === 'media' ||
          /\.(mp3|m4a|ogg|wav|webm|mp4|jqm)$/i.test(path)) return route.abort();
      if (path === '/move-availability') return route.fulfill({ json: settings });
      if (path !== '/api/players') return route.continue();
      const body = req.postDataJSON();
      const respond = json => route.fulfill({ json });
      const signedIn = registered && req.headers().authorization === 'Bearer ' + session.token;
      if (body.action === 'status') return respond({ enabled: true, emailPaused: !mail, emailDelivery: mail });
      if (body.action === 'presence') return respond(body.mode === 'leave' ? { ok: true } : { players: [], guests: 0 });
      if (body.action === 'session' && signedIn) return respond({
        user: session.user, version: session.version, progress: session.progress, emailPaused: !mail, emailDelivery: mail,
      });
      if (body.action === 'leaderboard') {
        const weights = settings.leaderboardWeights;
        const unscored = rankedCount === 0;
        const rows = countsByFighter.map((counts, index) => ({
          place: index + 1, character: fighters[index], online: [0, 6, 10, 24, 99].includes(index),
          // Deliberately over-share in this fixture to test the display limits independently of the API.
          name: index === 10 ? 'private11@example.invalid' : index >= 25 ? 'PrivateAlias' + (index + 1) : 'challenger' + (index + 1),
          portrait: portraits[index % portraits.length], belt: counts.belt ? 'blue' : 'white', stripes: index === 1 ? 2 : counts.stripe - 3 * counts.belt,
          matches: counts.match + (counts.tournamentPenalty ?? 0), wins: counts.win, counts, profile: profiles[index],
          score: Object.keys(weights).reduce((sum, key) => sum + counts[key] * weights[key], 0)
            + (counts.tournament ?? 0) * (weights.legendary + 78 * weights.rivalDifficulty + 5)
            + (counts.lossTournament ?? 0) * (weights.lossLegendary + 7 * weights.lossRival + 2)
            - (counts.tournamentPenalty ?? 0) * (weights.match + weights.lossLegendary + 7 * weights.lossRival + 2),
        }));
        if (duplicate) rows[2] = { ...rows[1] };
        rows.sort((a, b) => b.score - a.score).forEach((row, i) => { row.place = i + 1; });
        // One owned fighter appears on Overview, three more in the dialog.
        // Another player also has a Gus. The unranked recruit stays private.
        const owned = [rows[0], rows[6], rows[10], rows[24], { ...rows[4], character: 'New recruit', place: null }];
        if (registered) for (const row of owned) {
          const limit = session.user.visibility === 'username' ? 25 : 10;
          row.name = row.place && row.place <= limit ? session.user[session.user.visibility] ?? null : null;
        }
        const roster = signedIn ? owned.map((row, index) => ({
          ...row, fighterId: 'private-fighter-' + index, active: row.place === place,
          ...((unscored || !row.place) && { place: null, name: null, score: 0, matches: 0, wins: 0, counts: zero, belt: 'white', stripes: 0,
            profile: { ...row.profile, cleanReps: 0, techniques: {} } }),
        })) : [];
        const current = roster.find(row => row.active);
        if (current && penalized) Object.assign(current, { score: -33, matches: 1, counts: { ...zero, tournamentPenalty: 1 } });
        const self = current && { ...current };
        if (self) { delete self.fighterId; delete self.active; }
        return respond({ leaders: rows.slice(0, rankedCount), self: self ?? null, roster, weights, maxFightersPerAccount: 4 });
      }
      if (body.action === 'profile' && signedIn &&
          (body.username === session.user.username || body.currentPassword === password) &&
          (body.visibility !== 'email' || (session.user.email && body.displayEmail === session.user.email && body.confirmEmail === true))) {
        session.user = { ...session.user, username: body.username, visibility: body.visibility };
        return respond({ user: session.user });
      }
      if (body.action === 'email-start' && signedIn && mail && body.currentPassword === password) {
        // A leading zero must survive entry and submission.
        pendingEmail = { address: body.email, code: '0' + randomInt(1000000, 10000000) };
        return respond({ message: 'Enter the code from your email.' });
      }
      if (body.action === 'email-confirm' && signedIn && pendingEmail) {
        if (body.code !== pendingEmail.code) return route.fulfill({ status: 400, json: { message: 'Invalid confirmation code.' } });
        session.user = { ...session.user, email: pendingEmail.address,
          visibility: session.user.visibility === 'email' ? 'hidden' : session.user.visibility };
        pendingEmail = null;
        return respond({ user: session.user });
      }
      if (body.action === 'delete-account') deletionRequests++;
      if (body.action === 'delete-account' && signedIn && body.confirm === 'DELETE' && body.currentPassword === password) {
        registered = false;
        return respond({ deleted: true });
      }
      if (mail && body.email === email && !('password' in body)) {
        if (body.action === 'register' && body.username === 'Email User') return respond({ message: 'Check your email to confirm your account.' });
        if (body.action === 'forgot') return respond({ message: 'Check your email for a reset link.' });
      }
      if (mail && body.password === password &&
          ((body.action === 'accept-signup' && body.tokenHash === signup && body.username === 'Email User') ||
          (body.action === 'reset' && body.tokenHash === reset))) return respond({ message: 'Password updated.' });
      if (body.action === 'register' && body.username === 'Bad Word') {
        return route.fulfill({ status: 400, json: { message: 'Choose a username without profanity or vulgar language.' } });
      }
      if (body.action === 'register' && body.username === 'Player 7' && !body.email && body.password === password) {
        registered = true;
        return respond({ message: 'Account created. Log in with your username and password.' });
      }
      if (body.action === 'login' && registered && body.username === session.user.username && body.password === password) return respond(session);
      if (body.action === 'save' && signedIn) {
        session.progress = body.progress;
        session.version = body.version + 1;
        return respond({ version: session.version });
      }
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
    const kicker = page.locator('.dashboard-kicker');
    const homeName = kicker.locator('bdi');
    const join = bar.getByRole('button', { name: 'Create account' });
    const form = page.locator('.player-account');
    const field = name => form.locator('input[name="' + name + '"]');
    const submit = () => form.locator('[type="submit"]').click();
    const board = page.locator('section.leaderboard');
    const top = board.locator('.leaderboard-leaders');
    const mine = top.locator('tr[data-mine="true"]');
    const outside = page.locator('.leaderboard-roster');
    const viewAll = board.getByRole('button', { name: 'Show top 100', exact: true });
    const rankings = page.getByRole('dialog', { name: 'Top 100 fighters', exact: true });
    const allRows = rankings.locator('.leaderboard-leaders tr');
    const ownedRows = rankings.locator('tr[data-mine="true"]');
    const ownedFighters = ['Mina', 'Gus', 'Gus', 'Challenger 25'];
    const places = count => Array.from({ length: count }, (_, i) => String(i + 1));
    async function checkOnlineDots(rows, expectedPlaces) {
      const dots = rows.locator('.leaderboard-fighter .leaderboard-online:visible');
      assert.deepEqual(await dots.evaluateAll(nodes => nodes.map(dot => dot.closest('tr').dataset.place)), expectedPlaces);
      assert.ok(await dots.evaluateAll(nodes => nodes.every(dot => {
        const [red, green, blue] = getComputedStyle(dot).backgroundColor.match(/\d+/g).map(Number);
        return green > red && green > blue && dot.getAttribute('aria-label') === 'Player online';
      })), 'Online players have a green dot with an accessible label');
    }
    async function checkMatchRecord(table, place, academy, tournament, matches) {
      const row = table.locator('tr[data-place="' + place + '"]');
      if (width === 1280) {
        assert.deepEqual(await table.locator('thead th:visible').allTextContents(),
          ['#', 'Player / Fighter', 'Current rank', 'Academy', 'Tournament', 'Total matches', 'Score']);
      }
      for (const [mode, [wins, losses]] of [['Academy', academy], ['Tournament', tournament]]) {
        const record = row.locator('[data-mode="' + mode.toLowerCase() + '"]:visible');
        const label = mode + ', ' + wins + (wins === 1 ? ' win' : ' wins') + ', ' + losses + (losses === 1 ? ' loss' : ' losses');
        const rate = expectedRate(wins, losses);
        assert.equal(await record.getAttribute('aria-label'), label + (wins + losses ? ', ' + rate + ' win rate' : ', no matches'));
        assert.equal(await record.locator('.leaderboard-win-rate:visible').innerText(), rate);
        assert.deepEqual(await record.locator('.leaderboard-results > span').allTextContents(),
          [wins + ' W', losses + ' L', rate], label);
      }
      assert.deepEqual((await row.locator('.leaderboard-total:visible').innerText()).match(/\d+/g), [String(matches)]);
    }
    async function checkRankedUsername(username) {
      assert.deepEqual(await ownedRows.locator('.leaderboard-place').allTextContents(), ['1', '7', '11', '25']);
      assert.deepEqual(await ownedRows.locator('.leaderboard-name').allTextContents(), ownedFighters.map(() => username));
      assert.deepEqual(await ownedRows.locator('.leaderboard-player').allTextContents(), ownedFighters);
    }
    async function checkOverviewUsername(username) {
      await homeName.filter({ hasText: username }).waitFor();
      assert.equal(await homeName.innerText(), username);
      await mine.locator('.leaderboard-name').filter({ hasText: username }).waitFor();
      assert.equal(await mine.locator('.leaderboard-name').textContent(), username);
      assert.equal(await mine.locator('.leaderboard-player').textContent(), 'Mina');
      assert.equal(await top.getByText(username, { exact: true }).count(), 1);
      assert.equal(await board.locator('.leaderboard-heading strong:first-of-type bdi').textContent(), username);
      assert.ok(await board.locator('.leaderboard-heading .leaderboard-online').isVisible());
    }
    async function openRankings() {
      await viewAll.click();
      await rankings.waitFor();
      await checkDialogFit(rankings);
      assert.ok(await rankings.locator('.leaderboard-scroll').evaluate(node => node.scrollWidth <= node.clientWidth),
        'Leaderboard fits without horizontal scrolling');
      assert.deepEqual(await allRows.locator('.leaderboard-place').allTextContents(), places(rankedCount));
      assert.equal(await outside.count(), 0);
      assert.equal(await rankings.getByText('New recruit').count(), 0);
    }
    async function closeRankings(escape = false) {
      if (escape) await page.keyboard.press('Escape');
      else await rankings.getByRole('button', { name: 'Close leaderboard' }).click();
      // Escape hides the native dialog before React removes the second table.
      await board.locator('dialog.leaderboard-dialog').waitFor({ state: 'detached' });
      assert.ok(await viewAll.evaluate(button => button === document.activeElement), 'Focus returns to Show top 100');
    }
    async function checkDialogFit(dialog) {
      assert.ok(await dialog.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
          && node.scrollWidth <= node.clientWidth;
      }), 'Dialog fits the viewport at ' + width + 'px');
    }
    async function checkFighterProfile(row, index, target, empty = false) {
      const score = (await row.locator('button.leaderboard-score, button.leaderboard-score-link').innerText()).split(' ')[0];
      await row.locator(target === 'summary' ? 'button.leaderboard-profile-summary'
        : 'button.leaderboard-profile-link .leaderboard-' + target).click();
      const dialog = page.locator('dialog.fighter-profile-dialog[open]');
      const athlete = dialog.locator('.unreal-athlete.is-ready');
      await athlete.waitFor();
      const box = await athlete.boundingBox();
      assert.ok(box.height > box.width * 1.5, 'Full athlete is visible');
      if (width === 390 && target === 'face') {
        await page.setViewportSize({ width: 844, height: 390 });
        const body = await dialog.locator('.fighter-profile-body').boundingBox();
        const figure = await athlete.boundingBox();
        assert.ok(figure.y >= body.y - 1 && figure.y + figure.height <= body.y + body.height + 1,
          'The profile opens with the whole fighter in view in landscape');
        await page.setViewportSize({ width, height: 800 });
      }
      assert.equal((await athlete.getAttribute('data-head')).split('/')[0], portraits[index % portraits.length].athleteFace);
      await dialog.getByText(fighters[index], { exact: true }).waitFor();
      assert.ok((await dialog.locator('.fighter-profile-score').innerText()).includes(score + ' points'));
      await checkDialogFit(dialog);
      const counts = empty ? { ...zero, tournamentPenalty: penalized ? 1 : 0 } : countsByFighter[index];
      const techniques = empty ? {} : profiles[index].techniques;
      const reps = Object.values(techniques);
      const { tournament = 0, lossTournament = 0, tournamentPenalty = 0 } = counts;
      const matches = counts.match + tournamentPenalty;
      const stats = {
        matches, wins: counts.win, losses: matches - counts.win,
        academyWins: counts.win - tournament, academyLosses: counts.match - counts.win - lossTournament,
        tournamentWins: tournament, tournamentLosses: lossTournament + tournamentPenalty,
        cleanReps: empty ? 0 : profiles[index].cleanReps,
        learned: reps.filter(n => n >= 5).length, mastered: reps.filter(n => n >= 50).length,
      };
      const stat = key => dialog.locator('[data-stat="' + key + '"] dd').innerText();
      for (const [key, value] of Object.entries(stats)) assert.equal(await stat(key), String(value), key);
      assert.equal(await stat('academyWinRate'), expectedRate(stats.academyWins, stats.academyLosses));
      assert.equal(await stat('tournamentWinRate'), expectedRate(stats.tournamentWins, stats.tournamentLosses));
      if (matches) assert.ok(Math.abs(parseFloat(await stat('winRate')) - counts.win * 100 / matches) <= .5);
      const shown = await dialog.locator('[data-technique]').evaluateAll(nodes =>
        nodes.map(node => node.dataset.technique + '/' + node.dataset.level).sort());
      const expected = Object.entries(techniques).filter(([, n]) => n >= 5)
        .map(([id, n]) => id + (n >= 50 ? '/mastered' : '/learned')).sort();
      assert.deepEqual(shown, expected, 'Each learned or mastered technique appears exactly once');
      assert.ok(!await dialog.evaluate(node => node.outerHTML.includes('private-fighter-')));
      assert.doesNotMatch(await dialog.innerHTML(), /PrivateAlias|private11@example\.invalid/);
      if (target === 'face') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Close fighter profile' }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
    async function checkBreakdown(row, counts, total, escape = false) {
      const score = row.locator('button.leaderboard-score, button.leaderboard-score-link');
      assert.equal((await score.innerText()).split(' ')[0], total);
      await score.click();
      const dialog = page.locator('dialog.score-breakdown[open]');
      await dialog.waitFor();
      assert.doesNotMatch(await dialog.innerHTML(), /PrivateAlias|private11@example\.invalid/);
      await checkDialogFit(dialog);
      const factors = dialog.locator('[data-factor]');
      const expected = { ...weights, ...(counts.tournament && { tournament: 93 }), ...(counts.lossTournament && { lossTournament: 13 }),
        ...(counts.tournamentPenalty && { tournamentPenalty: -33 }) };
      assert.equal(await factors.count(), Object.keys(expected).length);
      const rivalLabel = dialog.locator('[data-factor="rivalDifficulty"] dt');
      assert.ok(await rivalLabel.isVisible());
      assert.match(await rivalLabel.innerText(), /rival/i);
      const arena = ['match', 'win', 'traditional', 'legendary', 'rivalDifficulty', 'lossTraditional', 'lossLegendary', 'lossRival',
        'tournament', 'lossTournament', 'tournamentPenalty'].reduce((sum, key) => sum + (counts[key] ?? 0) * (expected[key] ?? 0), 0);
      assert.equal(await dialog.locator('.score-group:has([data-factor="match"]) h3 span').textContent(),
        arena.toLocaleString('en-US') + ' points');
      for (const [key, weight] of Object.entries(expected)) {
        const line = dialog.locator('[data-factor="' + key + '"]');
        assert.ok(await line.locator('dt').isVisible(), 'Show score label for ' + key);
        assert.equal(await line.locator('.score-math').innerText(), counts[key] + ' × ' + weight);
        assert.equal(await line.locator('.score-value').innerText(), (counts[key] * weight).toLocaleString('en-US'));
      }
      assert.match(await dialog.locator('.score-total').innerText(), new RegExp('(?:^|[^0-9,])' + total + '(?:$|[^0-9,])'));
      if (escape) await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Close score breakdown' }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
    await board.locator('tbody').waitFor();
    assert.equal(await kicker.textContent(), 'JiuQuest Platform');
    assert.equal(await page.locator('.rank-card .belt-rank').getAttribute('aria-label'), 'White Belt, 2 stripes');
    assert.equal(await page.locator('.rank-card .belt-rank-bar b').count(), 2);
    assert.deepEqual(await board.locator('tbody .leaderboard-place').allTextContents(), places(5));
    await checkOnlineDots(top, ['1']);
    await checkMatchRecord(board, 2, [40, 40], [0, 0], 80);
    await checkMatchRecord(board, 3, [21, 17], [1, 3], 42);
    assert.equal(await outside.count(), 0);
    assert.equal(await mine.count(), 0);
    await page.evaluate(() => document.fonts.ready);
    const first = await top.locator('tr').first().boundingBox();
    const nav = await page.locator('.bottom-nav').boundingBox();
    const visibleBottom = width === 390 ? nav.y : page.viewportSize().height;
    assert.ok(first.y >= 0 && first.y + first.height <= visibleBottom, 'First standing is visible before scrolling');
    assert.equal(await page.locator('.showcase-strip, .showcase-card').count(), 0);
    // Check narrow phones and desktops where the quest panel takes a third column.
    await page.setViewportSize({ width: width === 390 ? 360 : 1440, height: 800 });
    assert.ok(await top.locator('.leaderboard-score').evaluateAll(scores => scores.every(score => {
      const range = document.createRange();
      range.selectNodeContents(score.firstChild);
      return range.getClientRects().length === 1;
    })), 'Each score fits on one line');
    assert.ok(await board.evaluate(node => node.scrollWidth <= node.clientWidth));
    await page.setViewportSize({ width, height: 800 });
    await board.scrollIntoViewIfNeeded();
    const preset = board.locator('tr[data-place="1"] .leaderboard-face > img');
    const custom = board.locator('tr[data-place="2"] .leaderboard-face');
    await preset.evaluate(image => image.decode());
    assert.ok((await preset.boundingBox()).width >= 40);
    await custom.locator('.unreal-athlete.is-ready[data-head^="dean/"] .athlete-front-appearance[data-ready="true"]').waitFor();
    assert.ok((await custom.boundingBox()).width >= 40);
    for (const portrait of [preset, custom.locator('.unreal-athlete')]) {
      assert.ok(await portrait.evaluate(node => {
        const frame = node.parentElement;
        const box = node.getBoundingClientRect();
        const top = frame.getBoundingClientRect().top + frame.clientTop;
        // The full head and collar occupy the first 300 rows of the 1760px studio shot.
        return box.top >= top - 1 && box.top + box.height * 300 / 1760 <= top + frame.clientHeight + 1;
      }), 'Both native and layered leaderboard portraits keep the crown and chin');
    }
    const rank = number => board.locator('tr[data-place="' + number + '"] .leaderboard-rank:visible');
    assert.equal(await rank(1).innerText(), 'Blue Belt · 0 stripes');
    assert.equal(await rank(2).innerText(), 'White Belt · 2 stripes');
    assert.equal(await rank(4).locator('.leaderboard-belt i').count(), 3);
    for (const place of [1, 2, 4]) await checkBeltTip(rank(place).locator('.leaderboard-belt > span'));
    await checkFighterProfile(top.locator('tr[data-place="1"]'), 0, 'face');
    await checkFighterProfile(top.locator('tr[data-place="2"]'), 1, 'name');
    await checkFighterProfile(top.locator('tr[data-place="3"]'), 2, 'name');
    await checkBreakdown(top.locator('tr[data-place="1"]'), countsByFighter[0], '3,777', true);
    await checkBreakdown(top.locator('tr[data-place="2"]'), countsByFighter[1], '1,800');
    const guide = board.getByText('How points work');
    await guide.click();
    assert.ok(await board.getByText(/Up to 4 fighters per account/).isVisible());
    const rules = (await board.locator('.leaderboard-guide').innerText()).replace(/\s+/g, ' ');
    assert.match(rules, /A win adds 5 on Easy, 10 on Traditional or 15 on Legendary/);
    assert.match(rules, /A loss adds 2 points on Traditional or 4 points on Legendary/);
    assert.match(rules, /1 point for every full 10 difficulty levels above 20/);
    assert.match(rules, /a win earns 118 points and a loss earns 33 points/);
    assert.match(rules, /forfeit or disconnect, you lose 33 points and the match counts as a loss/);
    assert.match(rules, /opponent forfeits or disconnects and you stay,\s+you earn all 118 points for the win/);
    assert.match(rules, /more than two minutes counts as a disconnect/);
    assert.match(rules, /Legendary match against a difficulty 98 rival/);
    assert.ok(await board.evaluate(node => node.scrollWidth <= node.clientWidth));
    await guide.click();
    if (process.argv.includes('--rival-bonus-only')) {
      assert.deepEqual(errors, []);
      console.log('Leaderboard totals with and without win and loss bonuses passed at ' + width + 'px');
      await page.close();
      continue;
    }
    await openRankings();
    assert.ok(await rankings.getByText(/Up to 4 fighters per account/).isVisible());
    await checkOnlineDots(allRows, ['1', '7', '11', '25', '100']);
    await checkMatchRecord(rankings, 3, [21, 17], [1, 3], 42);
    await checkMatchRecord(rankings, 12, [0, 65], [0, 0], 65);
    await checkMatchRecord(rankings, 100, [0, 0], [1, 2], 3);
    assert.deepEqual(await allRows.locator('.leaderboard-name').allTextContents(),
      fighters.map((fighter, index) => index < 25 && index !== 10 ? 'challenger' + (index + 1) : fighter));
    assert.doesNotMatch(await rankings.innerHTML(), /PrivateAlias|private11@example\.invalid/);
    if (process.env.JQ_LEADERBOARD_SHOTS) {
      await rankings.screenshot({ path: 'tmp/top100-' + width + '.png', animations: 'disabled' });
    }
    await checkFighterProfile(allRows.nth(24), 24, 'name');
    await checkBreakdown(allRows.nth(24), countsByFighter[24], '1,040', true);
    const last = allRows.last();
    await last.scrollIntoViewIfNeeded();
    assert.equal(await last.getAttribute('data-place'), '100');
    assert.ok(await last.evaluate(row => {
      const pane = row.closest('.leaderboard-scroll');
      const box = row.getBoundingClientRect();
      return pane.scrollTop > 0 && box.top >= pane.getBoundingClientRect().top && box.bottom <= pane.getBoundingClientRect().bottom + 1;
    }), 'Place 100 is visible after scrolling the expanded list');
    await checkFighterProfile(last, 99, 'name');
    await checkBreakdown(last, countsByFighter[99], '118', true);

    // The visible page has no event stream. Leave all three dialogs open
    // while the next settings revision re-ranks the board.
    await allRows.nth(1).locator('button.leaderboard-profile-link').click();
    const liveProfile = page.locator('dialog.fighter-profile-dialog[open]');
    await liveProfile.locator('.fighter-profile-score button').click();
    const liveScore = page.locator('dialog.score-breakdown[open]');
    await liveScore.getByText('1,800 points', { exact: true }).first().waitFor();
    settings = { ...settings, version: 2, leaderboardWeights: { ...weights, match: 10 } };
    await liveScore.locator('.score-total').filter({ hasText: '1,000 points' }).waitFor({ timeout: 5500 });
    assert.match(await liveScore.locator('#score-title').textContent(), /#11challenger2 \(Gus\)/);
    assert.equal(await liveScore.locator('[data-factor="match"] .score-math').textContent(), '80 × 10');
    assert.equal(await liveProfile.locator('.fighter-profile-score button').textContent(), '1,000 points');
    assert.match(await liveProfile.locator('#fighter-profile-title').textContent(), /#11challenger2/);
    // A tie that makes two public records indistinguishable must close
    // the details instead of switching fighters. Keep the Top 100 open.
    duplicate = true;
    settings = { ...settings, version: 3, leaderboardWeights: weights };
    await liveScore.waitFor({ state: 'detached', timeout: 5500 });
    assert.equal(await liveProfile.count(), 0);
    assert.equal(await rankings.isVisible(), true);
    duplicate = false;
    settings = { ...settings, version: 4 };
    await allRows.nth(2).getByText('challenger3', { exact: true }).waitFor({ timeout: 5500 });
    await closeRankings(true);
    assert.deepEqual(await top.locator('.leaderboard-place').allTextContents(), places(5));
    const refresh = board.getByRole('button', { name: 'Refresh leaderboard' });
    rankedCount = 3;
    await refresh.click();
    await top.locator('tr[data-place="4"]').waitFor({ state: 'detached' });
    assert.deepEqual(await top.locator('.leaderboard-place').allTextContents(), places(3));
    await openRankings();
    await closeRankings();
    rankedCount = 100;
    await refresh.click();
    await top.locator('tr[data-place="5"]').waitFor();
    if (process.env.JQ_LEADERBOARD_SHOTS) {
      await page.setViewportSize({ width, height: 1500 });
      await board.locator('.leaderboard-face > img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
      await board.screenshot({ path: 'tmp/leaderboard-' + width + '.png', animations: 'disabled' });
      await page.setViewportSize({ width, height: 800 });
    }
    await join.click();
    await page.keyboard.press('Escape');
    await page.locator('.player-account-trigger[data-state="register"]:focus').waitFor();
    await join.click();
    await form.getByText(/single spaces between words/).waitFor();
    await field('username').fill('Player  7');
    await field('password').fill(password);
    await field('confirm').fill(password + 'a');
    await submit();
    await form.getByRole('alert').waitFor();
    assert.equal(registered, false);
    await field('confirm').fill(password);
    await submit();
    await form.getByRole('alert').filter({ hasText: 'single spaces' }).waitFor();
    assert.equal(registered, false);
    await field('username').fill('Bad Word');
    await submit();
    await form.getByRole('alert').filter({ hasText: 'without profanity' }).waitFor();
    assert.equal(registered, false);
    await field('username').fill('Player 7');
    await submit();
    await form.getByText(/Account created/).waitFor();
    assert.equal(await field('username').inputValue(), 'Player 7');
    assert.equal(await field('password').inputValue(), '');
    await field('password').fill(password);
    await submit();
    await checkOverviewUsername('Player 7');
    assert.deepEqual(await mine.locator('.leaderboard-place').allTextContents(), ['1']);
    assert.deepEqual(await board.locator('tbody .leaderboard-place').allTextContents(), places(5));
    assert.equal(await outside.count(), 0);
    assert.equal(await board.getByText('New recruit').count(), 0);
    assert.ok(!(await board.innerText()).includes('Your fighters outside'));
    await openRankings();
    const active = rankings.locator('tr[data-active="true"]');
    await checkRankedUsername('Player 7');
    assert.equal(await active.getAttribute('data-place'), String(place));
    // The owner's Gus and the Gus at #2 have different faces and records.
    await checkFighterProfile(active, place - 1, 'face');
    await checkBreakdown(active, countsByFighter[place - 1], place === 7 ? '1,650' : '1,550');
    assert.equal(await rankings.locator('tr[data-place="2"]').getAttribute('data-mine'), 'false');
    assert.ok(!await rankings.evaluate(node => node.outerHTML.includes('private-fighter-')));
    await closeRankings();
    assert.ok(!await board.evaluate(node => node.outerHTML.includes('private-fighter-')));
    assert.ok(await board.evaluate(node => node.scrollWidth <= node.clientWidth));
    rankedCount = 0;
    await refresh.click();
    await board.getByText(/No ranked fighters yet/).waitFor();
    assert.equal(await top.count(), 0);
    assert.equal(await outside.count(), 0);
    assert.equal(await viewAll.count(), 0);
    const summary = board.locator('.leaderboard-heading');
    await summary.getByText(/Unranked/).waitFor();
    await checkFighterProfile(summary, place - 1, 'summary', true);
    await checkBreakdown(summary, zero, '0', true);
    assert.ok(!(await board.innerText()).includes('#0'));
    penalized = true;
    await refresh.click();
    await summary.getByText('-33 points', { exact: true }).waitFor();
    assert.deepEqual(await summary.locator('.leaderboard-win-rate:visible').allTextContents(), ['—', '0%']);
    await checkFighterProfile(summary, place - 1, 'summary', true);
    await checkBreakdown(summary, { ...zero, tournamentPenalty: 1 }, '-33', true);
    assert.equal(await top.count(), 0);
    penalized = false;
    rankedCount = 100;
    await refresh.click();
    await top.waitFor();
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    assert.equal(await join.count(), 0);
    await form.getByText('Player 7', { exact: true }).waitFor();
    await form.getByText('Joined March 18, 2025').waitFor();
    assert.equal(await form.getByRole('button', { name: 'Add email' }).isDisabled(), true);
    const profile = form.getByRole('button', { name: 'Username & leaderboard' });
    const visibility = form.locator('select[name="visibility"]');
    await profile.click();
    assert.equal(await visibility.inputValue(), 'username');
    assert.equal(await visibility.locator('option[value="email"]').count(), 0);
    await field('username').fill('Mat Champion 7');
    await field('current').fill(password);
    await submit();
    await form.getByText('Mat Champion 7', { exact: true }).waitFor();
    await checkOverviewUsername('Mat Champion 7');
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
    await mine.locator('.leaderboard-name').click();
    assert.equal(await page.locator('#fighter-profile-title bdi').first().textContent(), 'Mat Champion 7');
    await page.getByRole('button', { name: 'Close fighter profile' }).click();
    await mine.locator('.leaderboard-score').click();
    assert.equal(await page.locator('#score-title bdi').textContent(), 'Mat Champion 7 (Mina)');
    await page.getByRole('button', { name: 'Close score breakdown' }).click();
    await openRankings();
    await checkRankedUsername('Mat Champion 7');
    assert.equal(await rankings.getByText('Player 7', { exact: true }).count(), 0);
    await closeRankings();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await checkOverviewUsername('Mat Champion 7');
    // A name changed on another device does not increment the roster save version.
    for (const username of ['Mat Champion 8', 'Mat Champion 7']) {
      session.user.username = username;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await checkOverviewUsername(username);
    }
    // A migrated account already shares its username when the session resumes.
    // The player can still open Account and opt out at any time.
    session.user = { ...session.user, visibility: 'username' };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await checkOverviewUsername('Mat Champion 7');
    assert.equal(await form.count(), 0);
    await openRankings();
    await checkRankedUsername('Mat Champion 7');
    await closeRankings();
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    await profile.click();
    assert.equal(await visibility.inputValue(), 'username');
    assert.equal(await field('username').inputValue(), 'Mat Champion 7');
    await visibility.selectOption('hidden');
    await submit();
    await form.getByText('Account updated.').waitFor();
    assert.equal(session.user.visibility, 'hidden');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await mine.getByText('Mina', { exact: true }).waitFor();
    assert.equal(await top.getByText('Mat Champion 7').count(), 0);
    assert.equal(await form.count(), 0);
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    await profile.click();
    assert.equal(await visibility.inputValue(), 'hidden');
    await visibility.selectOption('username');
    await submit();
    await checkOverviewUsername('Mat Champion 7');
    await profile.click();
    await visibility.selectOption('hidden');
    assert.equal(await field('current').count(), 0);
    await submit();
    await mine.locator('.leaderboard-player').waitFor({ state: 'detached' });
    await mine.getByText('Mina', { exact: true }).waitFor();
    assert.equal(await homeName.textContent(), 'Mat Champion 7');
    assert.equal(await summary.getByText('Mat Champion 7').count(), 1);
    assert.equal(await top.getByText('Mat Champion 7').count(), 0);
    await form.getByRole('button', { name: 'Log out' }).click();
    await join.waitFor();
    assert.equal(await kicker.textContent(), 'JiuQuest Platform');
    await board.locator('tbody').waitFor();
    assert.equal(await mine.count(), 0);
    assert.equal(await outside.count(), 0);
    assert.equal(await board.getByText('New recruit').count(), 0);
    assert.equal(await board.getByText('Mat Champion 7').count(), 0);
    await openRankings();
    assert.equal(await rankings.getByText('Mat Champion 7', { exact: true }).count(), 0);
    for (const rank of [1, 7, 11, 25]) {
      const row = allRows.nth(rank - 1);
      assert.equal(await row.locator('.leaderboard-name').textContent(), fighters[rank - 1]);
      assert.equal(await row.locator('.leaderboard-player').count(), 0);
    }
    await closeRankings();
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
    await field('email').fill(email);
    await field('username').fill('Email User');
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
      if (kind === 'signup') await field('username').fill('Email User');
      else assert.equal(await field('username').count(), 0);
      await field('password').fill(password);
      await field('confirm').fill(password);
      await submit();
      await form.getByText(/Password updated/).waitFor();
    }
    await page.goto(url + '?test=account', { waitUntil: 'domcontentloaded' });
    await bar.getByRole('button', { name: 'Login', exact: true }).click();
    await field('username').fill('Mat Champion 7');
    await field('password').fill(password);
    await submit();
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    await form.getByText('Joined March 18, 2025').waitFor();
    async function updateEmail(action, address) {
      const previous = session.user.email;
      await form.getByRole('button', { name: action, exact: true }).click();
      await field('email').fill(address);
      await field('current').fill(password);
      await submit();
      await field('code').waitFor();
      assert.equal(pendingEmail.address, address);
      await field('code').fill('99999999');
      await submit();
      await form.getByRole('alert').waitFor();
      assert.equal(session.user.email, previous);
      await field('code').fill(pendingEmail.code);
      await submit();
      await form.getByText('Email updated.').waitFor();
      await form.getByText(address, { exact: true }).waitFor();
      await mine.getByText('Mina', { exact: true }).waitFor();
      await mine.locator('.leaderboard-player').waitFor({ state: 'detached' });
      assert.equal(await board.getByText(/@example\.invalid/).count(), 0);
    }
    const addedEmail = 'champion7@example.invalid';
    await updateEmail('Add email', addedEmail);
    // An existing email-only account has no public label until it adds a
    // username. No part of its email should serve as a fallback.
    session.user = { ...session.user, username: null, visibility: 'username' };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await mine.getByText('Mina', { exact: true }).waitFor();
    assert.equal(await mine.locator('.leaderboard-player').count(), 0);
    assert.equal(await homeName.count(), 0);
    assert.ok(!(await board.innerText()).includes('champion7'));
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    await profile.click();
    assert.equal(await visibility.inputValue(), 'username');
    assert.equal(await field('username').inputValue(), '');
    await field('username').fill('Mat Champion 7');
    await field('current').fill(password);
    await submit();
    await checkOverviewUsername('Mat Champion 7');
    assert.equal(await board.getByText(addedEmail, { exact: true }).count(), 0);
    await profile.click();
    await visibility.selectOption('email');
    assert.equal(await field('confirmEmail').evaluate(input => input.required && !input.checked), true);
    await field('confirmEmail').check();
    await submit();
    await mine.getByText(addedEmail, { exact: true }).waitFor();
    assert.equal(await top.getByText(addedEmail, { exact: true }).count(), 1);
    assert.equal(await homeName.textContent(), 'Mat Champion 7');
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
    await openRankings();
    assert.deepEqual(await ownedRows.locator('.leaderboard-name').allTextContents(), ownedFighters);
    assert.deepEqual(await rankings.getByText(addedEmail, { exact: true }).evaluateAll(emails =>
      emails.map(email => email.closest('tr').dataset.place)), ['1', '7']);
    await closeRankings();
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    await updateEmail('Change email', 'updated7@example.invalid');
    const deleteAccount = form.getByRole('button', { name: 'Delete account', exact: true });
    const keepAccount = form.getByRole('button', { name: 'No, keep my account' });
    const continueDeletion = form.getByRole('button', { name: 'Yes, continue' });
    await deleteAccount.click();
    await form.getByText(/permanently delete.*Mat Champion 7.*cannot be undone/i).waitFor();
    await form.getByText('Are you sure you want to delete your account?').waitFor();
    assert.ok(await keepAccount.evaluate(button => button === document.activeElement));
    assert.equal(await form.locator('input, [type="submit"]').count(), 0);
    await keepAccount.click();
    await deleteAccount.click();
    await page.keyboard.press('Escape');
    await bar.getByRole('button', { name: 'Account', exact: true }).click();
    await deleteAccount.click();
    await continueDeletion.click();
    await field('current').waitFor();
    assert.equal(deletionRequests, 0);
    assert.equal(registered, true);
    await field('current').fill(password);
    await field('confirm').fill('DELET');
    await submit();
    await form.getByRole('alert').waitFor();
    assert.equal(registered, true);
    assert.equal(deletionRequests, 0);
    await field('confirm').fill('DELETE');
    await form.getByRole('button', { name: 'Permanently delete account' }).click();
    await join.waitFor();
    assert.equal(deletionRequests, 1);
    assert.equal(registered, false);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('jiuquest:session:v1')), null);
    await board.locator('tbody').waitFor();
    assert.equal(await mine.count(), 0);
    assert.equal(await outside.count(), 0);
    assert.deepEqual(errors, []);
    console.log('Signup, login, leaderboard, profile, join date, email verification, deletion, logout, invite and reset passed at ' + width + 'px');
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
