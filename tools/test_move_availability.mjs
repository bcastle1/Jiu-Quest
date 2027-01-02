// Run with node tools/test_move_availability.mjs. Both devices share only a simulated publisher.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, BELTS } from '../src/data/curriculum.js';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { getArenaPositionLabel, getArenaSnapshot, getPositionForSide } from '../src/arena/outcome.js';
import { techniqueMap } from '../src/arena/techniqueMap.js';
import { playToMount } from './arena_mount.mjs';
import { defaultLeaderboardWeights } from '../src/leaderboardWeights.js';
import { defaultAdminSettings } from '../src/platformSettings.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  // No release asset generators or dependency crawl are needed for these UI checks.
  configFile: false,
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
const choke = allMoves.find(move => move.id === 'rear-naked-choke').name;
const punch = allMoves.find(move => move.id === 'basic-punch').name;
const kick = allMoves.find(move => move.id === 'basic-kick').name;
const playable = new Set(pairedStudies.map(study => study.slug));
const arenaFilms = new Set([...playable, 'basic-punch', 'basic-kick']);
const errors = [];
// Start with a snapshot from before the Academy timers were published.
let published = { availability: {}, version: 0 };
let browser;

const secondsField = (page, mode) => page.getByRole('spinbutton', { name: mode + ' seconds', exact: true });
const defaultModeField = page => page.getByRole('combobox', { name: 'Default Academy mode', exact: true });
const fighterLimitField = page => page.getByRole('spinbutton', { name: 'Maximum fighters per account in the top 100', exact: true });
const modeGroup = page => page.getByRole('group', { name: 'Academy mode', exact: true });
const modeButton = (page, mode, seconds) => modeGroup(page).getByRole('button', { name: mode + ' ' + seconds + 's', exact: true });

async function checkMode(page, mode, seconds) {
  const selected = modeGroup(page).getByRole('button', { pressed: true });
  await selected.and(modeButton(page, mode, seconds)).waitFor({ timeout: 5000 });
  assert.equal(await selected.count(), 1, 'only one Academy mode is selected');
}

async function checkTimer(page, seconds) {
  const expected = new RegExp('\\b' + seconds + 's remaining\\b');
  const timers = page.getByRole('timer');
  await timers.first().filter({ hasText: expected }).waitFor({ timeout: 5000 });
  for (const value of await timers.allTextContents()) assert.match(value, expected);
}

const expectedOrder = (moves, films = playable) => [...moves].sort((a, b) => Number(films.has(b.id)) - Number(films.has(a.id)));

async function checkAnimationBadges(page, moves = allMoves) {
  const ordered = expectedOrder(moves, arenaFilms);
  const training = page.locator('.availability-scroll tbody [role="switch"][aria-label$=" in Training"]');
  assert.deepEqual(await training.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
    ordered.map(move => move.name + ' in Training'), 'animated moves first, in curriculum order within each group');
  const badges = page.locator('.availability-scroll tbody .move-animation:visible');
  assert.deepEqual(await badges.allTextContents(),
    ordered.map(move => playable.has(move.id) ? 'Animated' : arenaFilms.has(move.id) ? 'Academy film' : 'No animation'));
  assert.equal(await page.locator('.availability-heading span').innerText(),
    `${arenaFilms.size} with animation · ${allMoves.length - arenaFilms.size} without`);
  const fits = await badges.evaluateAll(nodes => nodes.every(node =>
    node.getBoundingClientRect().right <= node.closest('th').getBoundingClientRect().right));
  assert.ok(fits, 'badges fit beside the availability switches');
}

async function orderSteps(page, move) {
  const cards = page.getByRole('list', { name: move.name + ' step order' }).getByRole('listitem');
  await cards.first().waitFor();
  const text = cards.locator('> p');
  for (const [target, step] of move.steps.entries()) {
    const from = (await text.allTextContents()).indexOf(step);
    assert.ok(from >= target, 'every ' + move.name + ' step appears on its own card');
    for (let i = from; i > target; i--) {
      await cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }).click();
    }
  }
  assert.deepEqual(await text.allTextContents(), move.steps);
}

async function checkTrainingUnlocks({ page, go }) {
  const toss = allMoves.find(item => item.id === 'hip-toss');
  const chain = allMoves.find(item => item.id === 'purple-omoplata');
  assert.equal(chain.name, 'Omoplata Chain');
  assert.equal(chain.belt, 'purple');
  const arena = move => page.locator('.combat-moves button').filter({ hasText: move.name });
  await go('Training');
  for (const move of [toss, chain]) {
    await page.locator('.belt-tabs [data-belt="' + move.belt + '"]').click();
    const row = page.locator('.move-row').filter({ has: page.getByText(move.name, { exact: true }) });
    await row.click();
    if (move === toss) assert.equal(await page.locator('.training-sidebar a[href*="hip-toss"]').count(), 0);
    await page.getByRole('heading', { name: move.name, exact: true }).waitFor();
    await page.locator('.technique-head').getByText('0/50').waitFor();
    assert.equal(await row.locator('.lucide-lock').count(), 0);
    assert.doesNotMatch(await row.textContent(), /Locked/i);
    assert.equal(await page.locator('.soon-banner').count(), 0);
    const lesson = await page.locator('.technique-head, .scenario-box').allTextContents();
    assert.doesNotMatch(lesson.join(' '), /coming soon|preview/i);
    await page.locator('.training-animation-head').getByText('Full technique').waitFor();
    for (let rep = 1; rep <= 5; rep++) {
      await orderSteps(page, move);
      await page.getByRole('button', { name: 'Perform Technique', exact: true }).click();
      await page.locator('.technique-head').getByText(rep + '/50', { exact: true }).waitFor();
      if (rep === 4) {
        await go('Academy');
        await page.locator('.combat-moves').waitFor();
        assert.equal(await arena(move).count(), 0, 'four reps do not unlock ' + move.name);
        await go('Training');
      }
    }
  }
  await go('Insights');
  for (const move of [toss, chain]) {
    await page.locator('.progress-row').filter({ hasText: move.name }).getByText('5/50').waitFor();
  }
  await go('Academy');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await arena(toss).click();
  await orderSteps(page, toss);
  await page.getByRole('button', { name: 'Execute Technique', exact: true }).click();
  await page.clock.resume();
  await page.locator('.arena-outcome').getByText('Test successfully executes Hip Toss', { exact: true }).waitFor();
  // This fighter has no side-control technique. The old recovery reset the
  // match to standing and made a second Hip Toss immediately available.
  await page.getByRole('button', { name: 'Prepare Next Action' }).click();
  assert.ok(await arena(toss).isDisabled(), 'Hip Toss stays unavailable on the ground');
  const advance = page.locator('.combat-moves button:enabled').filter({ hasText: 'Advance to Mount' });
  const stage = page.locator('.mat-window .grappling-snapshot-stage');
  assert.equal(await stage.getAttribute('data-position'), 'side-control');
  assert.equal(await stage.getAttribute('data-top-side'), 'fighter');
  await go('Overview');
  await page.getByRole('button', { name: 'Open Academy', exact: true }).click();
  assert.equal(await stage.getAttribute('data-position'), 'side-control', 'Overview resumes the existing match');
  assert.ok(await advance.isEnabled());
  await page.locator('button[data-move-id="arena-pull-guard"]').click();
  await page.getByRole('button', { name: 'Prepare Next Action' }).click();
  assert.ok(await arena(chain).isEnabled(), 'Omoplata Chain unlocks from bottom guard');
  await page.locator('button[data-move-id="arena-half-bottom"]').click();
  await page.locator('.arena-outcome').filter({ hasText: 'Switch to Half Guard' }).waitFor();
  assert.equal(await page.locator('.order-stack').count(), 0, 'position decisions add no step sequence');
  assert.ok(['half-guard', 'guard'].includes(await stage.getAttribute('data-position')));
  await page.close();
}

// Each turn leaves one active reply plus Defend Position. Take the first
// reply so the charted sequence stays deterministic.
async function checkArenaChain({ start = 'standing', difficulty, reps = 50, locked = [], turns }) {
  const ids = new Set(turns.flatMap(turn => [turn.fighter, turn.opponent]));
  if (start === 'mount-bottom') ids.add('hip-toss');
  const availability = Object.fromEntries(allMoves.map(({ id }) => [id, { arena: ids.has(id) || locked.includes(id) }]));
  const progress = Object.fromEntries(allMoves.filter(move => ids.has(move.id)).map(move => [move.id, reps]));
  if (start === 'mount-bottom') progress['hip-toss'] = 5;
  const graph = techniqueMap(availability);
  const choices = (role, untrained = []) => {
    const routes = graph[role].filter(edge => edge.enabled && !untrained.includes(edge.move.id));
    const regular = routes.filter(edge => !edge.conditional);
    return regular.some(edge => !edge.move.voluntary && edge.move.id !== 'arena-defend') ? regular : routes;
  };
  const { page, go } = await device(false, { availability, progress, difficulty, search: '?engine=snapshot' });
  await page.evaluate(() => { Math.random = () => 0; });
  const press = label => page.getByRole('button', { name: label, exact: true }).click();
  const outcome = page.locator('.arena-outcome');
  const record = () => page.evaluate(() => {
    const { matches, wins, losses } = JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f => f.id === 'test');
    return [matches, wins, losses];
  });
  await go('Academy');
  await press('START');
  if (start === 'mount-bottom') await playToMount(page, false);

  let role = start;
  for (const { fighter, opponent, winner, next, timeout } of turns) {
    const other = getPositionForSide(role, 'opponent');
    const playerOptions = choices(role, locked);
    const rivalOptions = choices(other).filter(edge => !edge.move.voluntary && (!edge.threat || edge.threat.id === fighter));
    assert.deepEqual(await page.locator('.arena-roles dd').allTextContents(),
      [getArenaPositionLabel(role), getArenaPositionLabel(other)]);
    const buttons = page.locator('.combat-moves button:enabled');
    const menu = await buttons.evaluateAll(nodes => nodes.map(button => [
      button.querySelector('span').textContent, button.querySelector('small').textContent,
    ]));
    assert.deepEqual(menu.map(([name]) => name).sort(), playerOptions.map(edge => edge.move.name).sort(),
      'player choices from ' + role);
    for (const option of playerOptions) {
      const [, hint] = menu.find(([name]) => name === option.move.name);
      const target = option.position === role ? 'Hold position' : getArenaPositionLabel(option.position);
      assert.ok(hint.includes(option.move.isSubmission ? 'Win by tap' : '→ ' + target), option.move.name + ' · ' + hint);
      if (option.threat) assert.ok(hint.includes(option.threat.name), 'the charted counter names its trigger');
    }
    assert.deepEqual(rivalOptions.map(edge => edge.move.id), [opponent, 'arena-defend'], 'rival replies from ' + other);
    const attack = playerOptions.find(edge => edge.move.id === fighter);
    assert.ok(attack, fighter + ' must be reachable from ' + role);
    const [reply] = rivalOptions;
    if (attack.threat) assert.equal(reply.move.id, attack.threat.id, 'the counter meets its actual threat');
    const move = attack.move;
    await buttons.filter({ has: page.getByText(move.name, { exact: true }) }).click();
    if (move.type === 'position') {
      assert.equal(await page.locator('.order-stack').count(), 0, 'position actions resolve immediately');
    } else if (timeout) {
      await orderSteps(page, { ...move, steps: [...move.steps].reverse() });
      await page.clock.fastForward(31000);
    } else {
      await orderSteps(page, move);
      await press('Submit sequence');
    }
    await outcome.waitFor();
    const text = await outcome.textContent();
    assert.ok(text.includes('Rival · ' + reply.move.name), 'the rival used a charted move from ' + other + ': ' + text);
    const playerWins = winner === 'fighter';
    const edge = playerWins ? attack : reply;
    const actor = playerWins ? 'Test' : 'Rival';
    const destination = playerWins ? edge.position : getPositionForSide(edge.position, 'opponent');
    const result = await outcome.evaluate(node => ({ ...node.dataset }));
    assert.deepEqual([result.fighterMove, result.opponentMove], [attack.move.id, reply.move.id]);
    assert.deepEqual([result.startPosition, result.endPosition], [role, destination]);
    assert.equal(edge.move.isSubmission, !next, edge.move.name);
    if (!next) {
      assert.equal(await outcome.getAttribute('data-finished'), 'true');
      assert.ok(text.includes(actor + ' wins by submission with ' + edge.move.name), text);
      break;
    }
    assert.equal(await outcome.getAttribute('data-finished'), null, text);
    assert.ok(text.includes(actor + ' successfully executes ' + edge.move.name), text);
    assert.deepEqual(await record(), [0, 0, 0], 'a non-finishing exchange never changes the record');
    role = result.endPosition;
    assert.equal(role, next, 'the winning route leads to the expected player position');
    await press('Prepare Next Action');
    const stage = page.locator('.mat-window .grappling-snapshot-stage');
    const snapshot = getArenaSnapshot(role);
    assert.equal(await stage.getAttribute('data-position'), snapshot.key);
    assert.equal(await stage.getAttribute('data-top-side'), snapshot.topSide ?? 'neutral');
    assert.equal(await stage.getAttribute('data-control-side'), snapshot.controlSide ?? 'neutral');
  }
  const expected = turns.at(-1).winner === 'fighter' ? [1, 1, 0] : [1, 0, 1];
  await go('Insights');
  assert.deepEqual(await record(), expected);
  await go('Academy');
  await outcome.waitFor();
  assert.deepEqual(await record(), expected, 'reviewing the finish does not count a second match');
  await page.close();
}

async function checkChartParity() {
  const toss = { fighter: 'hip-toss', opponent: 'hip-toss' };
  const chokeFromMount = { fighter: 'rear-naked-choke', opponent: 'trap-roll-escape', winner: 'fighter' };
  for (const move of ['rear-takedown', 'standing-headlock-defense']) {
    await checkArenaChain({ difficulty: 42, reps: 5, turns: [
      { fighter: move, opponent: move, winner: 'fighter', next: 'mount-top' },
      chokeFromMount,
    ] });
  }
  await checkArenaChain({ difficulty: 55, reps: 5, turns: [
    { ...toss, winner: 'opponent', next: 'side-bottom', timeout: true },
    { fighter: 'headlock-escape-2', opponent: 'side-mount-to-full-mount', winner: 'fighter' },
  ] });
  await checkArenaChain({ difficulty: 55, reps: 5, turns: [
    { ...toss, winner: 'fighter', next: 'side-top' },
    { fighter: 'side-mount-to-full-mount', opponent: 'headlock-escape-2', winner: 'opponent', timeout: true },
  ] });
  await checkArenaChain({ difficulty: 42, turns: [
    { ...toss, winner: 'fighter', next: 'side-top' },
    { fighter: 'side-mount-to-full-mount', opponent: 'elbow-escape-side', winner: 'fighter', next: 'mount-top' },
    // Keep ten exchanges without exceeding the three-use limit.
    ...Array(2).fill({ fighter: 'twisting-arm-control', opponent: 'trap-roll-escape', winner: 'fighter', next: 'mount-top' }),
    { fighter: 'take-the-back-mount', opponent: 'trap-roll-escape', winner: 'fighter', next: 'back-control' },
    { fighter: 'arena-back-to-mount', opponent: 'arena-back-escape', winner: 'fighter', next: 'mount-top' },
    { fighter: 'twisting-arm-control', opponent: 'trap-roll-escape', winner: 'fighter', next: 'mount-top' },
    { fighter: 'take-the-back-mount', opponent: 'trap-roll-escape', winner: 'fighter', next: 'back-control' },
    { fighter: 'arena-back-to-mount', opponent: 'arena-back-escape', winner: 'fighter', next: 'mount-top' },
    { fighter: 'americana-armlock', opponent: 'trap-roll-escape', winner: 'fighter' },
  ] });
  await checkArenaChain({ difficulty: 90, reps: 5, turns: [
    { ...toss, winner: 'opponent', next: 'side-bottom' },
    { fighter: 'elbow-escape-side', opponent: 'side-mount-to-full-mount', winner: 'opponent', next: 'mount-bottom' },
    { fighter: 'trap-roll-escape', opponent: 'americana-armlock', winner: 'opponent' },
  ] });
  // A real counter leads into a pin, then back control has a controller
  // but no top fighter. The rival must choose from the defending role.
  await checkArenaChain({ difficulty: 42, turns: [
    { fighter: 'guillotine-defense', opponent: 'guillotine-choke', winner: 'fighter', next: 'side-top' },
    { fighter: 'side-mount-to-full-mount', opponent: 'elbow-escape-side', winner: 'fighter', next: 'mount-top' },
    { fighter: 'take-the-back-mount', opponent: 'trap-roll-escape', winner: 'fighter', next: 'back-control' },
    { fighter: 'rear-naked-choke', opponent: 'arena-back-escape', winner: 'fighter' },
  ] });
  // A reversal succeeds, the rival sweeps back and the same escape fails
  // when time expires on the reversed sequence.
  await checkArenaChain({ start: 'mount-bottom', difficulty: 55, turns: [
    { fighter: 'trap-roll-escape', opponent: 'americana-armlock', winner: 'fighter', next: 'guard-top' },
    { fighter: 'arena-pass', opponent: 'elevator-sweep', winner: 'opponent', next: 'mount-bottom' },
    { fighter: 'trap-roll-escape', opponent: 'americana-armlock', winner: 'opponent', timeout: true },
  ] });
  // Only the throw is trained. The chart's conditional basics should fill
  // the same two gaps without granting the published mount lessons.
  await checkArenaChain({ difficulty: 42, locked: ['side-mount-to-full-mount', 'americana-armlock'], turns: [
    { ...toss, winner: 'fighter', next: 'side-top' },
    { fighter: 'arena-mount', opponent: 'arena-recover', winner: 'fighter', next: 'mount-top' },
    { fighter: 'arena-collar-choke', opponent: 'arena-recover', winner: 'fighter' },
  ] });
}

async function checkTrainingLayout(page, mobile, lesson) {
  await page.locator('.move-row').filter({ hasText: lesson.name }).click();
  const summary = page.locator('.technique-steps > summary');
  const scenario = page.locator('.scenario-box p');
  const steps = page.locator('.step-line > p');
  const order = page.locator('.order-card > p');
  const before = await order.allTextContents();
  await page.evaluate(() => document.fonts.ready);
  const layout = await page.evaluate(phone => {
    const bounds = selector => document.querySelector(selector).getBoundingClientRect();
    const bottom = phone ? bounds('.bottom-nav').top : innerHeight;
    const visible = ['.technique-head', '.training-animation-card', '.technique-steps > summary', '.test-panel .primary-button'];
    return {
      pageFits: scrollY === 0 && document.documentElement.scrollWidth <= innerWidth,
      offScreen: visible.filter(selector => {
        const box = bounds(selector);
        return !box.width || !box.height || box.top < 0 || box.bottom > bottom;
      }),
      rowsFit: [...document.querySelectorAll('.order-card')].every(row => row.scrollHeight <= row.clientHeight + 1),
    };
  }, mobile);
  assert.deepEqual(layout, { pageFits: true, offScreen: [], rowsFit: true }, 'compact Training keeps the lesson and practice controls on screen');
  if (mobile) {
    const picker = page.getByRole('button', { name: 'Browse all techniques' });
    const player = page.locator('.training-animation-card');
    await picker.tap();
    assert.ok(await player.isHidden() && await page.locator('.move-row.selected').isVisible());
    await page.locator('.move-row.selected').tap();
    assert.ok(await player.isVisible());
    await page.getByRole('button', { name: 'Expand test' }).tap();
    assert.ok(await player.isHidden() && await order.first().isVisible());
    assert.ok(await page.locator('.order-stack').evaluate(list => list.scrollHeight <= list.clientHeight + 1));
    await page.getByRole('button', { name: 'Show player', exact: true }).tap();
    assert.ok(await player.isVisible());
    assert.deepEqual(await order.allTextContents(), before);
  }
  assert.equal(await summary.innerText(), 'Show steps');
  assert.ok(await scenario.isHidden() && await steps.first().isHidden());
  if (mobile) await summary.tap();
  else await summary.press('Enter');
  assert.equal(await summary.innerText(), 'Hide steps');
  assert.ok((await page.locator('.technique-steps').boundingBox()).height > 120, 'the guide has room for its instructions');
  assert.ok(await scenario.isVisible() && await steps.first().isVisible());
  assert.equal(await scenario.innerText(), lesson.scenario);
  assert.deepEqual(await steps.allTextContents(), lesson.steps);
  if (mobile) await summary.tap();
  else await summary.press('Space');
  assert.ok(await scenario.isHidden() && await steps.first().isHidden());
  assert.ok(await order.first().isVisible());
  assert.deepEqual(await order.allTextContents(), before);

  const player = page.locator('.training-animation-card');
  const picture = player.locator('.unreal-clip-viewport');
  const button = name => player.getByRole('button', { name, exact: true });
  const press = name => mobile ? button(name).tap() : button(name).click();
  const timeline = player.getByRole('slider', { name: 'Review movement' });
  await press('0.5×');
  await timeline.press('ArrowRight');
  const frame = await timeline.inputValue();
  const compact = await picture.boundingBox();
  await press('Expand');
  const expanded = await picture.boundingBox();
  assert.ok(Math.abs(expanded.width - (await player.boundingBox()).width) < 2);
  assert.ok(compact.width <= expanded.width * (mobile ? 0.8 : 0.51));
  // Exercise the in-page fallback on phones alongside native desktop full screen.
  if (mobile) await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false }));
  await press('Full screen');
  await button('Exit full screen').waitFor();
  const full = await player.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(full.width - viewport.width) < 2 && Math.abs(full.height - viewport.height) < 2);
  const slider = await timeline.boundingBox();
  assert.ok(slider.y >= 0 && slider.y + slider.height <= viewport.height + 1);
  await press('Exit full screen');
  await button('Compact').waitFor();
  assert.equal((await picture.boundingBox()).width, expanded.width);
  await press('Compact');
  assert.equal((await picture.boundingBox()).width, compact.width);
  assert.equal(await timeline.inputValue(), frame);
  assert.equal(await button('0.5×').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await order.allTextContents(), before);
}

async function checkPlayerOrder(mobile) {
  const extras = ['basic-punch', 'elbow-escape-mount', 'establish-clinch', 'purple-darce'];
  const availability = Object.fromEntries(extras.map(id => [id, { training: true, insights: true, arena: true }]));
  availability['basic-punch'].training = false;
  const learned = ['hip-toss', 'trap-roll-escape', 'elbow-escape-mount', 'establish-clinch'];
  const progress = Object.fromEntries(learned.map(id => [id, 5]));
  const { page, go } = await device(mobile, { availability, progress });
  const visible = allMoves.filter(move => playable.has(move.id) || extras.includes(move.id));
  const names = moves => expectedOrder(moves).map(move => move.name);
  const back = page.getByRole('button', { name: 'Back to Insights', exact: true });
  await go('Training');
  await page.locator('.training-grid').waitFor();
  assert.equal(await back.count(), 0, 'ordinary Training visits have no Insights return button');
  for (const belt of ['blue', 'purple']) {
    await page.locator(`.belt-tabs [data-belt="${belt}"]`).click();
    const rows = await page.locator('.move-row strong').allTextContents();
    const moves = visible.filter(move => move.belt === belt);
    assert.deepEqual([...rows].sort(), moves.map(move => move.name).sort());
    const films = new Set(moves.filter(move => playable.has(move.id)).map(move => move.name));
    assert.deepEqual(rows.slice(0, films.size).sort(), [...films].sort(), 'films precede every other position');
    assert.doesNotMatch(await page.locator('.training-grid').innerText(), /rotoedge/i);
    if (belt === 'blue') await checkTrainingLayout(page, mobile, moves.find(move => move.id === 'rear-naked-choke'));
  }
  await go('Insights');
  const roadmap = page.locator('.belt-roadmap');
  const rows = page.locator('.progress-row strong');
  const selected = roadmap.getByRole('button', { pressed: true });
  assert.equal(await selected.getAttribute('data-belt'), 'all');
  assert.deepEqual(await rows.allTextContents(), names(visible));
  const unavailable = page.locator('.progress-row').filter({ hasText: punch });
  assert.equal(await unavailable.locator('button:enabled').count(), 0);
  assert.match(await unavailable.innerText(), /Not in Training/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Insights fits the screen width');
  if (mobile) {
    const details = page.getByRole('button', { name: 'Rank & match details' });
    assert.ok(await page.locator('.combat-bonus').isHidden());
    await details.tap();
    assert.ok(await page.locator('.combat-bonus').isVisible());
  }
  for (const belt of [...BELTS, 'all']) {
    const button = belt === 'all' ? roadmap.getByRole('button', { name: /All belts/i })
      : roadmap.locator(`button[data-belt="${belt}"]`);
    if (mobile) await button.tap();
    else await button.click();
    const matches = visible.filter(move => belt === 'all' || move.belt === belt);
    assert.deepEqual(await rows.allTextContents(), names(matches), belt + ' Insights techniques');
    assert.equal(await selected.getAttribute('data-belt'), belt);
    assert.equal(await roadmap.locator('[aria-current="step"]').getAttribute('data-belt'), 'white');
    if (!matches.length) assert.match(await page.locator('.progress-table').innerText(), /no .*techniques/i);
    if (mobile) {
      assert.ok((await button.boundingBox()).height >= 44, belt + ' filter has a full touch target');
      // The filter brings the catalog to the top on the next frame. Measure all three boxes together.
      await page.waitForFunction(() => Math.abs(document.querySelector('.insights-catalog').getBoundingClientRect().top) < 1);
      const visibleResult = await page.locator(matches.length ? '.progress-row' : '.progress-table > p').first().evaluate(node => {
        const first = node.getBoundingClientRect();
        return first.top >= document.querySelector('.belt-roadmap').getBoundingClientRect().bottom
          && first.bottom <= document.querySelector('.bottom-nav').getBoundingClientRect().top;
      });
      assert.ok(visibleResult,
        belt + ' shows the first result or empty message between filters and phone navigation');
      if (belt === 'blue') {
        await page.evaluate(() => window.scrollBy(0, 300));
        assert.ok((await roadmap.boundingBox()).y >= 0, 'belt filters stay visible while browsing');
      }
    }
    if (belt === 'purple' || belt === 'all') {
      const move = matches.find(item => item.id === (belt === 'purple' ? 'purple-darce' : 'hip-toss'));
      const open = page.getByRole('button', { name: `Open ${move.name} in Training`, exact: true });
      // Make the full list scroll even on a desktop with a compact layout.
      const viewport = page.viewportSize();
      if (!mobile && belt === 'all') await page.setViewportSize({ width: 1120, height: 600 });
      await open.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const scrollY = await page.evaluate(() => window.scrollY);
      if (belt === 'all') assert.ok(scrollY > 0, 'the full list is scrolled before opening Training');
      if (belt === 'all') {
        // Hit the rep meter, outside the label, to exercise the full row.
        const meter = await page.locator('.progress-row').filter({ has: open }).locator('.progress-bar').boundingBox();
        const pointer = mobile ? page.touchscreen : page.mouse;
        const point = [meter.x + meter.width / 2, meter.y + meter.height / 2];
        if (mobile) await pointer.tap(...point);
        else await pointer.click(...point);
      } else if (mobile) await open.tap();
      else await open.press('Enter');
      const head = page.locator('.technique-head');
      await head.getByRole('heading', { name: move.name, exact: true }).waitFor();
      assert.equal(await head.locator('.progress-orb strong').innerText(), `${progress[move.id] ?? 0}/50`);
      assert.equal(await page.locator('.belt-tabs [aria-pressed="true"]').getAttribute('data-belt'), move.belt);
      assert.equal(await page.locator('.move-row[aria-pressed="true"] strong').innerText(), move.name);
      assert.equal(await page.getByText('Back to Definitions', { exact: true }).count(), 0);
      const box = await head.boundingBox();
      const bottom = mobile ? (await page.locator('.bottom-nav').boundingBox()).y : page.viewportSize().height;
      assert.ok(box.y >= 0 && box.y + box.height <= bottom, 'the selected lesson opens on screen');
      if (mobile) await back.tap();
      else await back.click();
      await open.and(page.locator(':focus')).waitFor();
      assert.equal(await selected.getAttribute('data-belt'), belt);
      assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - scrollY) <= 1, 'restored Insights scroll position');
      if (mobile) assert.ok(await page.locator('.combat-bonus').isVisible(), 'rank details stay open');
      if (!mobile && belt === 'all') await page.setViewportSize(viewport);
    }
  }
  await go('Academy');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  const unlocked = allMoves.filter(move => (arenaFilms.has(move.id) || extras.includes(move.id))
    && (move.type === 'basic' || learned.includes(move.id)));
  const standing = move => move.starts.includes('standing');
  assert.deepEqual(await page.locator('.combat-moves > .combat-group:first-child button span').allTextContents(),
    names(unlocked.filter(standing)));
  await page.locator('.unavailable-techniques summary').click();
  assert.deepEqual(await page.locator('.unavailable-techniques button:disabled span').allTextContents(),
    names(unlocked.filter(move => !standing(move))));
  await page.close();
}

async function device(mobile = false, fixture) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  let isolated = fixture && { version: 0, availability: fixture.availability };
  if (fixture?.difficulty) isolated.outcome = {
    algorithm: { ...defaultAdminSettings.algorithm, npcVariance: 0 },
    categoryWeights: defaultAdminSettings.categoryWeights,
  };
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
    if (fixture) {
      if (request.method() === 'PUT') {
        const { version, outcome } = request.postDataJSON();
        if (!outcome || version !== isolated.version) return route.fulfill({ status: 409 });
        isolated = { ...isolated, version: version + 1, outcome };
      }
      return route.fulfill({ json: isolated });
    }
    if (request.method() === 'PUT') {
      const { availability, arenaSeconds = published.arenaSeconds, defaultArenaMode = published.defaultArenaMode,
        tournamentSeconds = published.tournamentSeconds,
        leaderboardWeights = published.leaderboardWeights, maxFightersPerAccount, version } = request.postDataJSON();
      if (version !== published.version) return route.fulfill({ status: 409 });
      published = { availability, arenaSeconds, tournamentSeconds, defaultArenaMode, leaderboardWeights, maxFightersPerAccount, version: version + 1 };
    }
    return route.fulfill({ json: published });
  });
  const progress = fixture?.progress ?? (mobile ? {} : { 'rear-naked-choke': 7, 'hip-toss': 5 });
  const watchedTechniques = fixture?.watchedTechniques ?? Object.keys(progress).filter(id => playable.has(id));
  if (!fixture?.fresh) await page.addInitScript(({ progress, watchedTechniques, difficulty }) => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test', progress, watchedTechniques }],
      npcs: difficulty ? [{ id: 'rival', name: 'Rival', difficulty }] : undefined,
    }));
  }, { progress, watchedTechniques, difficulty: fixture?.difficulty });
  if (!mobile) await page.clock.install();
  await page.goto(origin + (fixture?.search ?? ''), { waitUntil: 'domcontentloaded' });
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

async function endMatch(page) {
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'End match', exact: true }).click();
  await page.getByRole('button', { name: 'START', exact: true }).waitFor();
}

async function checkSubmissionSpeed() {
  const move = allMoves.find(item => item.id === 'basic-punch');
  const availability = Object.fromEntries(allMoves.map(({ id }) => [id, { arena: id === move.id }]));
  const { page, admin, go } = await device(false, { availability, progress: {}, difficulty: 42, search: '?engine=snapshot' });
  const speed = page.getByRole('slider', { name: /submissionSpeed/ });
  const press = name => page.getByRole('button', { name, exact: true }).click();
  await admin();
  assert.equal(await speed.inputValue(), '1');
  assert.equal(await speed.getAttribute('min'), '0');
  assert.equal(await speed.getAttribute('max'), '2');
  assert.match(await page.locator('#submission-speed-help').innerText(), /8 percentage points/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await speed.evaluate(slider => {
    const bounds = slider.closest('label').getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth && slider.clientWidth > 0;
  }), 'the slider and value fit on a phone');
  await page.setViewportSize({ width: 1440, height: 900 });

  async function attempt(seconds, bonus, submitButton = 'Submit sequence') {
    await go('Academy');
    await checkMode(page, 'Easy', 30);
    await press('START');
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.locator('button[data-move-id="basic-punch"]').click();
    await orderSteps(page, move);
    await page.clock.fastForward(seconds * 1000);
    if (seconds < 30) await press(submitButton);
    const line = await page.getByRole('log', { name: 'Exchange history' }).getByText(/Straight Punch \d+% vs\./).innerText();
    await page.clock.resume();
    const rate = Number(line.match(/Straight Punch (\d+)%/)[1]);
    const label = seconds < 30 ? 'Submitted in' : 'Auto-submitted at';
    const time = seconds < 30 ? '10.0s of 30s' : '30.0s';
    const increase = bonus ? '+8 percentage points' : '+0 percentage points';
    assert.ok(line.endsWith(`${label} ${time} · Speed bonus ${increase}.`), line);
    const details = page.locator('.arena-outcome .arena-submission');
    assert.equal(await page.locator('.combat-grid .arena-submission').count(), 1);
    assert.deepEqual(await details.locator('dt').allTextContents(), [label, 'Speed bonus', 'Your success rate']);
    assert.deepEqual(await details.locator('dd').allTextContents(),
      [time, increase, bonus ? `${rate - 8}% → ${rate}%` : `${rate}%`]);
    return rate;
  }

  const fast = await attempt(10, true);
  await page.reload();
  await page.locator('.arena-outcome[data-fighter-move="basic-punch"]').waitFor();
  await endMatch(page);
  assert.equal(await attempt(10, true, 'Execute Technique'), fast);
  // Technique history spans matches. Break the streak before comparing two more punches.
  await press('Prepare Next Action');
  await page.locator('button[data-move-id="arena-sit-guard"]').click();
  await page.locator('.arena-outcome[data-fighter-move="arena-sit-guard"]').waitFor();
  await endMatch(page);
  await page.reload();
  const expired = await attempt(30, false);
  assert.equal(fast, expired + 8);
  await endMatch(page);
  await admin();
  await speed.press('Home');
  await press('Save Academy weights');
  await page.locator('.platform-save [data-state="published"]').waitFor();
  await page.reload();
  await admin();
  assert.equal(await speed.inputValue(), '0');
  assert.equal(await attempt(10, false), expired, 'disabling speed removes the early submission bonus');
  await page.close();
}

async function checkRivalBonus() {
  // A nine-factor save should keep its custom values when the bonuses are introduced.
  const legacy = { ...defaultLeaderboardWeights, belt: 650 };
  for (const key of ['rivalDifficulty', 'lossTraditional', 'lossLegendary', 'lossRival']) delete legacy[key];
  published = { availability: {}, version: 0, leaderboardWeights: legacy };
  const { page, admin, publish } = await device();
  await admin();
  const rate = name => page.getByRole('spinbutton', { name, exact: true });
  const bonus = rate('Rival bonus per level above 20');
  const traditional = rate('Traditional loss extra');
  const legendary = rate('Legendary loss extra');
  const lossRival = rate('Loss bonus per 10 levels above 20');
  const publishButton = page.getByRole('button', { name: 'Publish changes' });
  async function checkPreview(winExtra, losses) {
    for (const [result, totals] of [['win', [25 + winExtra, 30 + winExtra, 35 + winExtra]], ['loss', losses]]) {
      const preview = page.locator('.leaderboard-' + result + '-preview');
      const extra = totals[0] - (result === 'win' ? 25 : 20);
      assert.ok((await preview.locator('strong').textContent()).includes('Difficulty 83 adds ' + extra + ' points'));
      assert.deepEqual(await preview.locator('span').allTextContents(),
        ['Easy ' + totals[0], 'Traditional ' + totals[1], 'Legendary ' + totals[2]]);
    }
  }
  const rates = () => Promise.all([bonus, traditional, legendary, lossRival].map(field => field.inputValue()));
  const limit = fighterLimitField(page);
  assert.equal(await limit.inputValue(), '2', 'older snapshots use the default fighter limit');
  for (const invalid of ['', '0', '-1', '1.5', '26']) {
    await limit.fill(invalid);
    assert.ok(await publishButton.isDisabled(), 'reject fighter limit ' + invalid);
    assert.match(await page.locator('.availability-publish [data-state="invalid"]').innerText(), /1 to 25 for fighters per account/);
  }
  await limit.fill('25');
  assert.ok(await publishButton.isEnabled());
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  assert.equal(await limit.inputValue(), '2');
  await limit.fill('1');
  assert.ok(await publishButton.isEnabled(), 'a limit-only change enables publishing');
  assert.deepEqual(await rates(), ['1', '2', '4', '1']);
  await checkPreview(63, [26, 28, 30]);
  for (const invalid of ['', '-1', '1.5', '10001']) {
    await bonus.fill(invalid);
    assert.ok(await publishButton.isDisabled(), 'Reject invalid rival bonus: ' + invalid);
  }
  await bonus.fill('0');
  assert.ok(await publishButton.isEnabled(), 'Zero can disable the bonus');
  const warning = page.locator('.leaderboard-match-preview').getByRole('status');
  assert.match(await warning.innerText(), /some losses pay more than a win/);
  await traditional.fill('5');
  assert.ok(await publishButton.isDisabled(), 'Legendary losses must pay at least as much as Traditional');
  await traditional.fill('0');
  await legendary.fill('0');
  for (const invalid of ['', '-1', '1.5', '10001']) {
    await lossRival.fill(invalid);
    assert.ok(await publishButton.isDisabled(), 'Reject invalid loss bonus: ' + invalid);
  }
  await lossRival.fill('0');
  assert.ok(await publishButton.isEnabled(), 'All loss bonuses can be disabled');
  assert.equal(await warning.count(), 0);
  await checkPreview(0, [20, 20, 20]);
  await bonus.fill('3');
  await legendary.fill('7');
  await traditional.fill('3');
  await lossRival.fill('2');
  await checkPreview(189, [32, 35, 39]);
  assert.equal(published.version, 0);
  await publish();
  assert.equal(published.maxFightersPerAccount, 1);
  assert.deepEqual(published.leaderboardWeights,
    { ...legacy, rivalDifficulty: 3, lossTraditional: 3, lossLegendary: 7, lossRival: 2 });
  await page.reload();
  await admin();
  assert.equal(await limit.inputValue(), '1');
  assert.deepEqual(await rates(), ['3', '3', '7', '2']);
  await checkPreview(189, [32, 35, 39]);
  await page.getByRole('button', { name: 'Restore scoring defaults' }).click();
  assert.equal(await limit.inputValue(), '1', 'restoring points leaves the roster limit intact');
  assert.deepEqual(await rates(), ['1', '2', '4', '1']);
  await checkPreview(63, [26, 28, 30]);
  await publish();
  assert.deepEqual(published.leaderboardWeights, defaultLeaderboardWeights);
  assert.equal(published.maxFightersPerAccount, 1);
  await limit.fill('25');
  await publish();
  assert.equal(published.maxFightersPerAccount, 25);
  assert.deepEqual(published.leaderboardWeights, defaultLeaderboardWeights);
  await bonus.fill('4');
  published = { ...published, maxFightersPerAccount: 3, version: published.version + 1 };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('.availability-publish [data-state="conflict"]').waitFor();
  assert.ok(await publishButton.isDisabled(), 'a newer limit must not be overwritten by a stale draft');
  await page.getByRole('button', { name: 'Discard and reload' }).click();
  await page.locator('.availability-publish [data-state="ready"]').waitFor();
  assert.equal(await limit.inputValue(), '3');
  assert.equal(await bonus.inputValue(), '1');
  await page.close();
}

async function checkAvailability() {
  await checkSubmissionSpeed();
  await checkChartParity();
  const starter = await device(false, { fresh: true, availability: {} });
  await starter.page.locator('.fighter-select strong').filter({ hasText: /^Gus$/ }).waitFor();
  await starter.page.setViewportSize({ width: 1366, height: 768 });
  await starter.go('Insights');
  await starter.page.locator('.combat-bonus').getByText(/1\.20 match pts/).waitFor();
  assert.deepEqual(await starter.page.locator('.combat-bonus .stat strong').allTextContents(), ['120', '75', '45']);
  assert.equal(await starter.page.locator('.training-credit').count(), 10);
  await starter.page.evaluate(() => document.fonts.ready);
  assert.ok(await starter.page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
    'the starter Insights catalog fits a laptop screen without scrolling');
  await starter.go('Academy');
  await starter.page.getByRole('button', { name: 'START', exact: true }).click();
  assert.equal(await starter.page.locator('.combat-moves button').count(), 4, 'starter reps do not count as watching a film');
  assert.equal(await starter.page.locator('.combat-moves button[data-move-id="hip-toss"]').count(), 0);
  assert.ok(await starter.page.locator('button[data-move-id="basic-punch"]').isEnabled());
  assert.ok(await starter.page.locator('button[data-move-id="basic-kick"]').isEnabled());
  assert.ok(await starter.page.locator('button[data-move-id="arena-sit-guard"]').isEnabled());
  assert.ok(await starter.page.locator('button[data-move-id="arena-defend"]').isEnabled());
  await starter.page.close();
  await checkPlayerOrder(false);
  await checkPlayerOrder(true);
  // This scenario tests the fifth clean rep after both films have been watched.
  await checkTrainingUnlocks(await device(false, {
    availability: {}, progress: {}, watchedTechniques: ['hip-toss', 'purple-omoplata'], difficulty: 1,
  }));
  const { page, go, toggle, admin, publish } = await device();
  const pipeline = page.locator('.quest-row').filter({ hasText: choke });
  const insight = page.locator('.progress-row').filter({ hasText: choke });
  const arena = page.locator('.combat-moves button').filter({ hasText: choke });
  await pipeline.waitFor();
  await admin();
  const publishButton = page.getByRole('button', { name: 'Publish changes' });
  const easy = secondsField(page, 'Easy');
  const tournament = secondsField(page, 'Tournament');
  const defaultMode = defaultModeField(page);
  assert.deepEqual(await defaultMode.locator('option').allTextContents(), ['Easy', 'Traditional', 'Legendary']);
  assert.equal(await tournament.inputValue(), '30');
  assert.match(await page.locator('#tournament-timer-help').innerText(), /player vs\. player.*only to new matches/);
  await tournament.fill('45');
  assert.ok(await publishButton.isEnabled(), 'the Tournament timer can be published on its own');
  await tournament.fill('30');
  assert.ok(await publishButton.isDisabled(), 'restoring the timer clears the draft');
  assert.equal(await defaultMode.inputValue(), 'easy');
  await defaultMode.selectOption('legendary');
  assert.ok(await publishButton.isEnabled(), 'changing only the default mode enables publishing');
  assert.equal(await easy.inputValue(), '30');
  assert.equal(await secondsField(page, 'Traditional').inputValue(), '20');
  assert.equal(await secondsField(page, 'Legendary').inputValue(), '10');
  await toggle(choke, 'Training').click();
  for (const invalid of ['', '0', '1.5', '121']) {
    await easy.fill(invalid);
    assert.ok(await publishButton.isDisabled(), 'reject invalid time even with a move change: ' + invalid);
  }
  await easy.fill('120');
  for (const invalid of ['', '0', '1.5', '121']) {
    await tournament.fill(invalid);
    assert.ok(await publishButton.isDisabled(), 'reject invalid Tournament timer: ' + invalid);
  }
  await tournament.fill('1');
  assert.ok(await publishButton.isEnabled());
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  assert.equal(await defaultMode.inputValue(), 'easy', 'discard restores the published default');
  assert.equal(await tournament.inputValue(), '30');
  assert.equal(await easy.inputValue(), '30');
  assert.ok(await toggle(choke, 'Training').isChecked());
  assert.ok(await publishButton.isDisabled());
  await checkAnimationBadges(page);
  const scissors = page.locator('.availability-scroll tbody tr').filter({ hasText: 'Headlock Escape with Scissors Choke' });
  assert.equal(await scissors.count(), 1);
  assert.equal(await scissors.locator('.move-animation').textContent(), 'Animated');
  assert.equal(await scissors.locator('.edit-positions').getAttribute('data-position-editor'), 'headlock-escape-2');
  assert.deepEqual(allMoves.filter(move => playable.has(move.id)).map(move => move.id).sort(), [...playable].sort());
  assert.equal(new Set(allMoves.map(move => move.id)).size, allMoves.length);
  const defaults = await page.getByRole('switch').evaluateAll(nodes => Object.fromEntries(
    nodes.map(node => [node.getAttribute('aria-label'), node.getAttribute('aria-checked')]),
  ));
  assert.equal(Object.keys(defaults).length, allMoves.length * 3);
  for (const move of allMoves) for (const area of ['Training', 'Academy', 'Insights']) {
    const label = move.name + ' in ' + area;
    assert.equal(defaults[label], String((area === 'Academy' ? arenaFilms : playable).has(move.id)), label);
  }
  assert.deepEqual(await page.locator('.availability-scroll thead th:not(:first-child) small').allTextContents(),
    [playable.size + ' on', arenaFilms.size + ' on', playable.size + ' on']);
  const animation = page.getByRole('combobox', { name: 'Filter moves by animation' });
  await animation.selectOption('animated');
  assert.equal(await page.locator('.availability-scroll tbody tr').count(), arenaFilms.size);
  assert.ok(await toggle(punch, 'Academy').isChecked());
  assert.ok(await toggle(kick, 'Academy').isChecked());
  await animation.selectOption('none');
  assert.equal(await page.locator('.availability-scroll tbody tr').count(), allMoves.length - arenaFilms.size);
  assert.equal(await toggle(punch, 'Academy').count(), 0);
  assert.equal(await toggle(kick, 'Academy').count(), 0);
  await animation.selectOption('');
  const belt = page.getByRole('combobox', { name: 'Filter moves by belt' });
  const search = page.getByRole('searchbox', { name: 'Search moves' });
  await belt.selectOption('blue');
  await search.fill('elbow escape');
  await checkAnimationBadges(page, allMoves.filter(move => move.belt === 'blue' && /elbow escape/i.test(move.name)));
  await search.clear();
  await belt.selectOption('');
  await toggle(choke, 'Training').click();
  assert.equal(published.version, 0, 'editing a draft must not publish');
  await publish();
  await page.reload();
  await page.locator('.quest-list').waitFor();
  await pipeline.waitFor({ state: 'detached' });
  await go('Training');
  const fallback = await page.locator('.technique-head h1').textContent();
  assert.doesNotMatch(fallback, /Rear Naked Choke/i);
  await page.locator('.move-row').getByText('Hip Toss', { exact: true }).waitFor();
  assert.equal(await page.locator('.belt-tabs [data-belt="white"]').count(), 0);
  assert.equal(await page.locator('.training-grid').getByText(choke, { exact: true }).count(), 0);
  await page.getByRole('list', { name: fallback + ' step order' }).waitFor();
  await go('Academy');
  await checkMode(page, 'Easy', 30);
  await page.getByRole('button', { name: 'START', exact: true }).click();
  assert.ok(await arena.isDisabled(), 'a learned ground move is unavailable on the feet');
  const standingMove = page.locator('.combat-moves button[data-move-id="hip-toss"]');
  assert.ok(await standingMove.isEnabled());
  // Freeze time so even a slow frame shows the exact initial limit on both clocks.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  for (const [mode, seconds] of [['Easy', 30], ['Traditional', 20], ['Legendary', 10]]) {
    if (mode !== 'Easy') {
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: 'Restart match', exact: true }).click();
      await modeButton(page, mode, seconds).click();
    }
    await checkMode(page, mode, seconds);
    await standingMove.click();
    await checkTimer(page, seconds);
    assert.equal(await modeGroup(page).getByRole('button', { disabled: false }).count(), 0, 'mode locked while ordering');
  }
  await page.getByRole('button', { name: 'Execute Technique', exact: true }).click();
  await page.clock.resume();
  await page.locator('.arena-outcome').waitFor();
  const outcome = await page.locator('.arena-outcome').innerText();
  assert.match(outcome, /Hip Toss/i);
  assert.doesNotMatch(outcome, /Protect Your Position|undefined|null/);
  await go('Insights');
  await insight.getByText('7/50').waitFor();
  assert.equal(await page.locator('.progress-row').count(), playable.size);

  await admin();
  const custom = { easy: 48, traditional: 24, legendary: 6 };
  const previousMoves = published.availability;
  await easy.fill('48');
  await secondsField(page, 'Traditional').fill('24');
  await secondsField(page, 'Legendary').fill('6');
  await tournament.fill('37');
  await publish();
  assert.equal(published.tournamentSeconds, 37);
  assert.deepEqual(published.arenaSeconds, custom);
  assert.deepEqual(published.availability, previousMoves, 'publishing timers alone preserves moves');
  await defaultMode.selectOption('legendary');
  await publish();
  assert.equal(published.defaultArenaMode, 'legendary');
  assert.deepEqual(published.arenaSeconds, custom, 'publishing the default alone preserves timers');
  assert.deepEqual(published.availability, previousMoves, 'publishing the default alone preserves moves');
  for (const area of ['Training', 'Academy', 'Insights']) await toggle(choke, area).click();
  for (const strike of [punch, kick]) {
    assert.ok(await toggle(strike, 'Academy').isChecked());
    await toggle(strike, 'Academy').click();
  }
  for (const area of ['Training', 'Insights']) {
    assert.equal(await toggle(punch, area).isChecked(), false);
    await toggle(punch, area).click();
  }
  await publish();
  assert.deepEqual(published.availability['basic-punch'], { arena: false, training: true, insights: true });
  assert.deepEqual(published.availability['basic-kick'], { arena: false });
  assert.deepEqual(published.arenaSeconds, custom, 'publishing moves alone preserves timers');
  assert.equal(published.tournamentSeconds, 37);
  assert.equal(published.defaultArenaMode, 'legendary', 'publishing moves alone preserves the default');
  await go('Academy');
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
  assert.deepEqual(await page.locator('.step-line > span').allTextContents(), ['1', '2']);

  const phone = await device(true);
  await phone.go('Academy');
  await phone.page.locator('.move-command').getByText(/5 clean reps/).first().waitFor();
  await modeButton(phone.page, 'Easy', 48).waitFor();
  await modeButton(phone.page, 'Traditional', 24).waitFor();
  await checkMode(phone.page, 'Legendary', 6);
  assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'phone Academy fits the viewport');
  assert.equal(await phone.page.locator('.combat-moves button').count(), 0);
  await phone.go('Insights');
  await phone.page.locator('.progress-row').getByText(punch).waitFor();
  assert.equal(await phone.page.locator('.progress-row').filter({ hasText: choke }).count(), 0);
  await phone.admin();
  // Changing visibility on either device keeps the animation badges intact.
  await checkAnimationBadges(phone.page);
  assert.equal(await fighterLimitField(phone.page).inputValue(), '2');
  await fighterLimitField(phone.page).fill('4');
  assert.equal(await defaultModeField(phone.page).inputValue(), 'legendary');
  await defaultModeField(phone.page).selectOption('traditional');
  assert.equal(await secondsField(phone.page, 'Legendary').inputValue(), '6');
  assert.equal(await secondsField(phone.page, 'Tournament').inputValue(), '37');
  await secondsField(phone.page, 'Tournament').fill('42');
  for (const strike of [punch, kick]) {
    assert.equal(await phone.toggle(strike, 'Academy').isChecked(), false);
    await phone.toggle(strike, 'Academy').tap();
  }
  await secondsField(phone.page, 'Legendary').fill('4');
  await phone.page.getByRole('searchbox', { name: 'Search moves' }).fill('rear naked');
  const restore = phone.toggle(choke, 'Insights');
  assert.equal(await restore.isChecked(), false);
  await restore.tap();
  assert.ok(await restore.isChecked());
  assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'phone console fits the viewport');
  await phone.publish();
  assert.deepEqual(published.availability['basic-punch'], { training: true, insights: true });
  assert.equal(published.availability['basic-kick'], undefined);
  await page.reload();
  await page.locator('.arena-outcome[data-fighter-move="hip-toss"]').waitFor();
  await endMatch(page);
  await go('Insights');
  await insight.getByText('7/50').waitFor();
  assert.equal(published.version, 5);
  assert.equal(published.maxFightersPerAccount, 4);
  assert.equal(published.defaultArenaMode, 'traditional');
  assert.deepEqual(published.arenaSeconds, { ...custom, legendary: 4 });
  assert.equal(published.tournamentSeconds, 42);

  // Leaving an idle Academy ends a manual choice. The next visit takes the current shared default.
  await go('Academy');
  await checkMode(page, 'Traditional', 24);
  await modeButton(page, 'Easy', 48).click();
  await checkMode(page, 'Easy', 48);
  await go('Insights');
  await go('Academy');
  await checkMode(page, 'Traditional', 24);

  // Overview starts the match immediately. The player can still choose a mode before picking a move.
  await go('Overview');
  await page.getByRole('button', { name: 'Open Academy', exact: true }).click();
  await checkMode(page, 'Traditional', 24);
  await modeButton(page, 'Legendary', 4).click();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.locator('.combat-moves button').filter({ hasText: punch }).click();
  await checkTimer(page, 4);
  const steps = page.locator('.order-stack .order-card');
  await steps.nth(1).getByRole('button', { name: /^Move step 2 up:/ }).click();
  const order = await steps.locator('p').allTextContents();
  const openedAt = await page.evaluate(() => performance.timeOrigin);
  // This device has no event stream. Let the normal Academy poll pick up each
  // phone publication without a reload, focus change or simulated reconnect.
  async function publishDuringMatch() {
    await phone.publish();
    const update = page.waitForResponse(async response => response.url().endsWith('/move-availability')
      && (await response.json()).version === published.version, { timeout: 5000 });
    await page.clock.fastForward(2000);
    await update;
  }

  await secondsField(phone.page, 'Legendary').fill('12');
  await publishDuringMatch();
  await checkTimer(page, 10);
  await page.locator('.arena-mode').getByText('Legendary mode', { exact: true }).waitFor();
  assert.deepEqual(await steps.locator('p').allTextContents(), order);
  await defaultModeField(phone.page).selectOption('easy');
  await publishDuringMatch();
  await checkTimer(page, 44);
  await page.locator('.arena-mode').getByText('Easy mode', { exact: true }).waitFor();
  assert.match(await page.locator('.arena-win-preview').textContent(), /Easy/);
  assert.deepEqual(await steps.locator('p').allTextContents(), order);
  assert.equal(await page.evaluate(() => performance.timeOrigin), openedAt);
  await go('Insights');
  await go('Academy');
  await checkTimer(page, 44);
  await secondsField(phone.page, 'Easy').fill('9');
  await publishDuringMatch();
  await checkTimer(page, 3);
  // Eight seconds have elapsed when a four-second limit reaches the player.
  // The old nine-second clock still has time left. The new one must settle now.
  await secondsField(phone.page, 'Easy').fill('4');
  await publishDuringMatch();
  await page.locator('.arena-outcome').waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('timer').count(), 0, 'expiry automatically submits the displayed sequence');
  assert.match(await page.getByRole('log', { name: 'Exchange history' }).textContent(), /Auto-submitted at 4\.0s/);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Restart match', exact: true }).click();
  await checkMode(page, 'Easy', 4);
  await modeButton(page, 'Legendary', 12).click();
  await checkMode(page, 'Legendary', 12);
  await page.locator('.combat-moves button').filter({ hasText: kick }).click();
  assert.deepEqual((await page.locator('.order-stack .order-card p strong').allTextContents()).sort(),
    ['Raise your right knee', 'aiming at the lead shin']);
  await checkTimer(page, 12);
  await fighterLimitField(phone.page).fill('5');
  await publishDuringMatch();
  await checkTimer(page, 10);
  await page.locator('.arena-mode').getByText('Legendary mode', { exact: true }).waitFor();
  await phone.page.getByRole('searchbox', { name: 'Search moves' }).clear();
  await phone.toggle(kick, 'Academy').tap();
  await publishDuringMatch();
  await page.locator('.combat-grid[data-phase="selecting"]').waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('timer').count(), 0);
  assert.equal(await page.locator('.combat-moves button').filter({ hasText: kick }).count(), 0);
  assert.ok(await page.locator('button[data-move-id="basic-punch"]').isEnabled());
  assert.equal(await page.locator('.arena-outcome').count(), 0, 'a disabled move earns no result');
  await page.clock.resume();
  await page.close();
  await phone.page.close();
  assert.deepEqual(errors, []);
  console.log('Academy chains, submissions, move availability, defaults and timers passed using a local publisher, desktop Chromium and touch emulation.');
}

try {
  await server.listen();
  browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL,
    executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  if (!process.argv.includes('--rival-bonus-only')) await checkAvailability();
  await checkRivalBonus();
  assert.deepEqual(errors, []);
  console.log('Rival bonuses, fighter limits, validation, publishing, conflict detection and restore passed using a local publisher.');
} finally {
  await browser?.close();
  await server.close();
}
