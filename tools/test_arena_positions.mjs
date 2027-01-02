// Run with node tools/test_arena_positions.mjs. Publisher and admin code are local to this run.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { getArenaPositionLabel } from '../src/arena/outcome.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-arena-positions',
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
const move = id => allMoves.find(item => item.id === id);
const toss = move('hip-toss');
const escape = move('headlock-escape-2');
const tossStarts = ['mount-top', 'guard-top', 'guard-bottom', 'side-bottom'];
const tossEnds = { 'mount-top': 'side-bottom', 'guard-bottom': 'hold', 'side-bottom': 'guard-top' };
const escapeEnds = { headlock: 'side-top' };

async function checkPositions(browser, mobile) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultNavigationTimeout(120000);
  let published = { availability: {}, version: 0, maxFightersPerAccount: 3 };
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/move-availability') return route.continue();
    if (request.method() === 'PUT') {
      const draft = request.postDataJSON();
      if (draft.version !== published.version) return route.fulfill({ status: 409 });
      published = { ...draft, version: draft.version + 1 };
    }
    return route.fulfill({ json: published });
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test',
        watchedTechniques: ['hip-toss', 'headlock-escape-2', 'rear-takedown'],
        progress: { 'hip-toss': 5, 'headlock-escape-2': 5, 'rear-takedown': 5, 'rear-naked-choke': 4 } }],
      npcs: [{ id: 'rival', name: 'Rival', difficulty: 1 }],
      adminSettings: { algorithm: { npcVariance: 0 } },
    }));
  });
  const press = target => mobile ? target.tap() : target.click();
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const go = name => press(button(name, page.getByRole('navigation', { name: 'Main' })));
  const publish = page.locator('.availability-publish');
  const dialog = page.getByRole('dialog');
  const ending = dialog.getByRole('combobox', { name: 'Ending position', exact: true });
  const endingFrom = id => dialog.getByRole('combobox', { name: 'Ending from ' + getArenaPositionLabel(id), exact: true });
  const endings = () => dialog.locator('select[data-ending-from]').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(node => [node.dataset.endingFrom, node.value])));
  const action = name => press(button(name, dialog));
  const toggle = id => press(dialog.getByRole('checkbox', { name: getArenaPositionLabel(id), exact: true }));
  const selected = () => dialog.locator('input:checked').evaluateAll(nodes => nodes.map(node => node.value).sort());
  async function admin() {
    await press(page.locator('.corner-admin'));
    await page.getByLabel('Access code').fill(code);
    await press(button('Open Admin'));
    await publish.locator('[data-state="ready"]').waitFor();
  }
  async function save() {
    await press(button('Publish changes', publish));
    await publish.locator('[data-state="published"]').waitFor();
  }
  async function edit(item, starts = item.starts, end = '', byStart = {}) {
    await press(page.locator(`[data-position-editor="${item.id}"]`));
    await page.getByRole('dialog', { name: 'Academy positions for ' + item.name, exact: true }).waitFor();
    assert.deepEqual(await selected(), [...starts].sort(), item.name);
    assert.equal(await ending.inputValue(), end, item.name + ' ending position');
    assert.deepEqual(await endings(), Object.fromEntries(starts.map(id => [id, byStart[id] ?? ''])), item.name + ' endings by start');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1 &&
      document.documentElement.scrollWidth <= innerWidth + 1), 'editor fits the screen');
  }

  await page.goto(origin + '/?engine=snapshot', { waitUntil: 'domcontentloaded' });
  await admin();
  assert.deepEqual(await page.locator('[data-position-editor]').evaluateAll(nodes =>
    nodes.map(node => node.dataset.positionEditor).sort()), allMoves.map(item => item.id).sort());
  for (const id of ['basic-punch', 'rear-takedown', 'standing-headlock-defense', 'headlock-escape-2', 'rear-naked-choke', 'black-leg-drag']) {
    await edit(move(id));
    await action('Cancel');
  }
  await edit(toss);
  assert.deepEqual(await ending.locator('option').evaluateAll(options => options.map(o => o.value).sort()),
    ['', 'hold', ...Object.keys(positionLabels)].sort());
  await ending.selectOption('side-bottom');
  await action('Select all');
  assert.deepEqual(await selected(), Object.keys(positionLabels).sort());
  assert.deepEqual(Object.keys(await endings()).sort(), Object.keys(positionLabels).sort());
  assert.deepEqual(await endingFrom('standing').locator('option').evaluateAll(options => options.map(o => o.value).sort()),
    ['', 'hold', ...Object.keys(positionLabels)].sort());
  await endingFrom('standing').selectOption('clinch');
  await action('Clear all');
  assert.deepEqual(await selected(), []);
  assert.deepEqual(await endings(), {});
  assert.equal(await ending.inputValue(), 'side-bottom', 'clearing starts preserves the ending');
  await action('Restore defaults');
  assert.deepEqual(await selected(), ['standing']);
  assert.equal(await ending.inputValue(), '');
  assert.deepEqual(await endings(), { standing: '' });
  await endingFrom('standing').selectOption('back-control');
  await action('Apply to draft');
  assert.ok(await button('Publish changes', publish).isEnabled(), 'a per-start edit alone creates a draft');
  await edit(toss, toss.starts, '', { standing: 'back-control' });
  await endingFrom('standing').selectOption('');
  await action('Apply to draft');
  assert.ok(await button('Publish changes', publish).isDisabled(), 'inheriting again clears the only draft change');
  await edit(toss);
  await ending.selectOption('clinch');
  await toggle('standing');
  await action('Cancel');
  assert.ok(await button('Publish changes', publish).isDisabled());

  const map = page.locator('details.arena-map');
  const position = map.getByLabel('Map position', { exact: true });
  const branch = map.locator('.map-branches button[data-move-id="hip-toss"][data-enabled="true"]');
  await press(map.locator(':scope > summary'));
  await branch.waitFor();
  assert.equal(await branch.getAttribute('data-end-position'), toss.endsIn);
  async function changeToss() {
    await edit(toss);
    await toggle('standing');
    for (const start of tossStarts) await toggle(start);
    for (const [start, end] of Object.entries(tossEnds)) await endingFrom(start).selectOption(end);
    await ending.selectOption('clinch');
    assert.deepEqual(await endings(), { ...tossEnds, 'guard-top': '' }, 'changing the fallback keeps specific endings');
    assert.ok((await endingFrom('guard-top').locator('option:checked').textContent()).includes(getArenaPositionLabel('clinch')));
    await toggle('mount-top');
    await toggle('mount-top');
    assert.equal(await endingFrom('mount-top').inputValue(), 'side-bottom', 'unchecked starts keep their selection until applied');
    await action('Apply to draft');
  }
  await changeToss();
  assert.equal(await branch.count(), 0, 'standing chart reflects the draft');
  for (const [from, to] of [['guard-top', 'clinch'], ['guard-bottom', 'guard-bottom'], ['side-bottom', 'guard-top']]) {
    await position.selectOption(from);
    assert.equal(await branch.getAttribute('data-end-position'), to, 'chart from ' + from);
  }
  await position.selectOption('mount-top');
  assert.equal(await branch.getAttribute('data-end-position'), 'side-bottom');
  assert.equal(await branch.locator('.map-destination').innerText(), getArenaPositionLabel('side-bottom'));
  const choke = move('rear-naked-choke');
  await edit(choke);
  await endingFrom('mount-top').selectOption('side-top');
  await action('Apply to draft');
  const finish = map.locator('.map-branches button[data-move-id="rear-naked-choke"]');
  assert.equal(await finish.getAttribute('data-end-position'), 'finish');
  assert.equal(await finish.locator('.map-destination').textContent(), 'Submission win · ' + getArenaPositionLabel('side-top'));
  await press(finish);
  assert.ok((await map.locator('.map-origin').textContent()).includes(choke.name + ' · ' + getArenaPositionLabel('side-top')));
  assert.equal(await map.locator('.map-branches').count(), 0, 'a custom ending still completes the submission');
  await press(button('Back one move', map));
  await press(button('Discard', publish));
  assert.equal(await branch.count(), 0);
  assert.equal(await finish.locator('.map-destination').textContent(), 'Submission win');
  await position.selectOption('standing');
  await branch.waitFor();
  assert.equal(await branch.getAttribute('data-end-position'), toss.endsIn);
  await edit(escape);
  await ending.selectOption('hold');
  await endingFrom('headlock').selectOption(escapeEnds.headlock);
  assert.ok((await endingFrom('side-bottom').locator('option:checked').textContent()).includes(getArenaPositionLabel('side-bottom')));
  await action('Apply to draft');
  assert.ok(await button('Publish changes', publish).isEnabled(), 'ending edits alone produce a draft');
  await position.selectOption('side-bottom');
  const held = map.locator('.map-branches button[data-move-id="headlock-escape-2"]');
  assert.equal(await held.getAttribute('data-end-position'), 'finish');
  assert.equal(await held.locator('.map-destination').textContent(), 'Submission win · ' + getArenaPositionLabel('side-bottom'));
  await changeToss();
  await edit(move('purple-omoplata'));
  await action('Clear all');
  await action('Apply to draft');
  assert.equal(published.version, 0, 'draft stays local');
  await save();
  assert.deepEqual(published.arenaStarts, { 'hip-toss': tossStarts, 'purple-omoplata': [] });
  assert.deepEqual(published.arenaEnds, { 'hip-toss': 'clinch', 'headlock-escape-2': 'hold' });
  assert.deepEqual(published.arenaEndsByStart, { 'hip-toss': tossEnds, 'headlock-escape-2': escapeEnds });
  assert.deepEqual(published.availability, {});
  assert.equal(published.maxFightersPerAccount, 3);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await admin();
  await edit(move('purple-omoplata'), []);
  await action('Cancel');
  await edit(toss, tossStarts, 'clinch', tossEnds);
  await endingFrom('mount-top').selectOption('back-control');
  await action('Cancel');
  assert.ok(await button('Publish changes', publish).isDisabled());
  await edit(escape, escape.starts, 'hold', escapeEnds);
  await action('Cancel');
  await go('Training');
  await press(page.locator('.belt-tabs [data-belt="blue"]'));
  await press(page.locator('.move-row').getByText(toss.name, { exact: true }));
  await page.locator('.technique-head').getByText('5/50', { exact: true }).waitFor();
  await page.getByText('Academy unlocked', { exact: true }).waitFor();
  assert.equal(await page.locator('.scenario-box p').textContent(), toss.scenario);

  const choice = id => page.locator('.combat-moves button:enabled[data-move-id="' + id + '"]');
  async function play(item, start, end = item.endsIn) {
    const hint = await choice(item.id).locator('small').textContent();
    assert.ok(hint.includes(item.isSubmission ? 'Win by tap' : start === end ? 'Hold position' : getArenaPositionLabel(end)), hint);
    await press(choice(item.id));
    const cards = page.locator('.order-stack .order-card');
    await cards.first().waitFor();
    for (const [target, step] of item.steps.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= target, step);
      for (let i = from; i > target; i--) await press(cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }));
    }
    await press(button('Submit sequence'));
    const outcome = page.locator('.arena-outcome');
    assert.ok(await outcome.evaluate(node => node.classList.contains('success')), await outcome.innerText());
    assert.equal(await outcome.getAttribute('data-fighter-move'), item.id);
    assert.equal(await outcome.getAttribute('data-start-position'), start);
    assert.equal(await outcome.getAttribute('data-end-position'), end);
    assert.equal(await outcome.getAttribute('data-finished'), item.isSubmission ? 'true' : null);
  }
  async function startUnderSideControl() {
    await press(button('START'));
    assert.equal(await choice(toss.id).count(), 0);
    await play(move('rear-takedown'), 'standing');
    await press(button('Prepare Next Action'));
    assert.equal(await choice('rear-naked-choke').count(), 0, 'four reps do not unlock a submission');
    await play(toss, 'mount-top', 'side-bottom');
    await press(button('Prepare Next Action'));
    assert.deepEqual(await page.locator('.arena-roles dd').allTextContents(),
      [getArenaPositionLabel('side-bottom'), getArenaPositionLabel('side-top')]);
  }
  await go('Academy');
  await startUnderSideControl();
  await play(escape, 'side-bottom', 'side-bottom');
  assert.equal(await button('Prepare Next Action').count(), 0, 'holding the final position still ends the match');
  await startUnderSideControl();
  await play(toss, 'side-bottom', 'guard-top');
  await press(button('Prepare Next Action'));
  assert.deepEqual(await page.locator('.arena-roles dd').allTextContents(),
    [getArenaPositionLabel('guard-top'), getArenaPositionLabel('guard-bottom')]);
  await play(toss, 'guard-top', 'clinch');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await admin();
  await edit(toss, tossStarts, 'clinch', tossEnds);
  await toggle('mount-top');
  await action('Apply to draft');
  await edit(toss, tossStarts.filter(id => id !== 'mount-top'), 'clinch', tossEnds);
  await toggle('mount-top');
  assert.equal(await endingFrom('mount-top').inputValue(), '', 'applying a removed start clears its former ending');
  await action('Cancel');
  await press(button('Discard', publish));
  for (const [item, starts, end, byStart] of [
    [toss, tossStarts, 'clinch', tossEnds], [escape, escape.starts, 'hold', escapeEnds], [move('purple-omoplata'), [], ''],
  ]) {
    await edit(item, starts, end, byStart);
    await action('Restore defaults');
    assert.deepEqual(await selected(), [...item.starts].sort());
    assert.equal(await ending.inputValue(), '');
    assert.deepEqual(await endings(), Object.fromEntries(item.starts.map(start => [start, ''])));
    await action('Apply to draft');
  }
  await save();
  assert.deepEqual(published.arenaStarts, {});
  assert.deepEqual(published.arenaEnds, {});
  assert.deepEqual(published.arenaEndsByStart, {});
  assert.deepEqual(errors, []);
  await page.close();
}

let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL,
    executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  await checkPositions(browser, false);
  await checkPositions(browser, true);
  console.log('Academy position editing, publication and play passed in desktop Chromium and phone touch emulation.');
} finally {
  await browser?.close();
  await server.close();
}
