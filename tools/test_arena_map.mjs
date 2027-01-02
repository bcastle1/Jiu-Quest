// Run with node tools/test_arena_map.mjs. All settings requests stay local.
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, positionLabels } from '../src/data/curriculum.js';

const code = randomBytes(18).toString('hex');
const salt = randomBytes(16).toString('hex');
const verifier = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-arena-map',
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify(verifier) },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});

async function checkMap(browser, mobile) {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultNavigationTimeout(120000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/move-availability') return route.continue();
    requests.push(route.request().method());
    return route.fulfill({ json: { version: 0, availability: {} } });
  });

  const press = target => mobile ? target.tap() : target.click();
  const map = page.locator('details.arena-map');
  const summary = map.locator(':scope > summary').filter({ hasText: /Technique flow chart/i });
  const controls = map.locator('.map-controls');
  const position = controls.getByLabel('Map position', { exact: true });
  const find = controls.getByLabel('Find a technique', { exact: true });
  const enabledOnly = controls.getByRole('checkbox', { name: 'Academy only', exact: true });
  const branches = map.locator('.map-branches');
  const branch = id => branches.locator('button[data-move-id="' + id + '"]');
  const navigation = map.locator('.map-navigation');
  const back = navigation.getByRole('button', { name: 'Back one move', exact: true });
  const switchRoles = map.locator('.map-origin').getByRole('button', { name: 'Switch roles', exact: true });
  const flow = map.locator('.arena-flow');
  const flowOnly = flow.getByRole('checkbox', { name: 'Academy only', exact: true });
  const allTransitions = flow.getByRole('checkbox', { name: 'Full chart', exact: true });
  const flowMove = id => flow.locator('button[data-flow-move="' + id + '"]').first();
  const flowPosition = role => flow.locator('button[data-flow-position="' + role + '"]').first();
  const publish = page.locator('.availability-publish').getByRole('button', { name: 'Publish changes' });
  const screenshot = async (state, target = map) => {
    if (!process.env.JIUQUEST_MAP_SCREENSHOTS) return;
    await page.evaluate(() => document.fonts.ready);
    if (!mobile) await page.mouse.move(0, 0);
    await target.screenshot({ path: `tmp/arena-map-${mobile ? 'phone' : 'desktop'}-${state}.png`, animations: 'disabled' });
  };

  async function at(expected) {
    assert.equal(await position.inputValue(), expected);
    const overflow = await map.evaluate(element => {
      const root = document.documentElement;
      return Math.max(root.scrollWidth - root.clientWidth, element.scrollWidth - element.clientWidth);
    });
    assert.ok(overflow <= 1, `${expected} overflowed by ${overflow}px`);
  }

  async function follow(id, destination) {
    const move = branch(id);
    assert.equal(await move.getAttribute('data-end-position'), destination, id);
    await press(move);
    await at(destination);
  }

  async function checkPoster() {
    await flow.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const phases = flow.locator('.flow-phase');
    const headings = await phases.evaluateAll(nodes => nodes.map(node => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return { text: node.innerText.toLowerCase().replace(/\s+/g, ' '), left, top, right, bottom };
    }));
    const labels = ['starting position', 'make your move', 'gain control', 'follow up or finish'];
    assert.equal(headings.length, labels.length);
    for (const [index, heading] of headings.entries()) {
      assert.ok(heading.text.includes(labels[index]), heading.text);
      const columns = mobile ? 2 : 4;
      if (index % columns) {
        assert.ok(Math.abs(heading.top - headings[index - 1].top) < 1, 'phase headings align within a row');
        assert.ok(heading.left >= headings[index - 1].right - 1, 'phase headings do not overlap');
      }
      if (index >= columns) assert.ok(heading.top >= headings[index - columns].bottom - 1, 'phone legend wraps to two rows');
    }
    const clipped = await flow.evaluate(element => {
      const { left, right } = element.getBoundingClientRect();
      return [...element.querySelectorAll('button')].filter(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.left < left - 1 || bounds.right > right + 1;
      }).map(button => button.innerText);
    });
    assert.deepEqual(clipped, [], 'poster controls fit inside the chart');
    assert.equal(await flowPosition('standing').getAttribute('aria-pressed'), 'true');
    assert.equal(await flowMove('hip-toss').getAttribute('data-enabled'), 'true');
    assert.equal(await flowMove('side-mount-to-full-mount').getAttribute('data-enabled'), 'false');
    await screenshot('poster', flow);
    const initialCount = await flow.locator('[data-flow-move]').count();
    assert.equal(await flowMove('hook-sweep').count(), 0);
    await press(allTransitions);
    assert.ok(await flow.locator('[data-flow-move]').count() > initialCount);
    assert.match(await flowMove('hook-sweep').innerText(), /hook sweep/i);
    const chartMoves = await flow.locator('[data-flow-move]').evaluateAll(nodes => nodes.map(node => node.dataset.flowMove));
    for (const move of allMoves) assert.ok(chartMoves.includes(move.id), move.name + ' appears in the full chart');
    await at('standing');
    await screenshot('full', flow);
    await press(flowMove('standing-armlock'));
    assert.equal(await find.inputValue(), 'standing-armlock');
    await press(map.locator('.map-follow'));
    assert.match(await map.locator('.map-origin').innerText(), /Submission win/i);
    await press(back);
    await press(flowOnly);
    assert.ok(await enabledOnly.isChecked());
    assert.equal(await flowMove('side-mount-to-full-mount').count(), 0);
    await press(flowOnly);
    assert.ok(!await enabledOnly.isChecked());
    await press(allTransitions);
    assert.equal(await flow.locator('[data-flow-move]').count(), initialCount);

    // A role node should drive the same explorer as a manual position change.
    await press(flowPosition('mount-bottom'));
    await at('mount-bottom');
    assert.equal(await flowPosition('mount-bottom').getAttribute('aria-pressed'), 'true');
    assert.equal(await find.inputValue(), '');
    assert.equal(await branch('trap-roll-escape').getAttribute('data-end-position'), 'guard-top');
    assert.equal(await branch('hip-toss').count(), 0);
    await press(map.locator('.map-explorer').getByRole('button', { name: 'Back to chart', exact: true }));
    assert.ok(await summary.evaluate(node => node === document.activeElement));

    // Selecting a move inspects the setup. Following the branch advances it.
    const toss = allMoves.find(move => move.id === 'hip-toss');
    await press(flowMove(toss.id));
    await at('standing');
    assert.equal(await find.inputValue(), toss.id);
    assert.equal(await flowMove(toss.id).getAttribute('data-highlight'), 'true');
    for (const role of ['standing', 'side-top']) {
      assert.equal(await flowPosition(role).getAttribute('data-highlight'), 'true', role);
    }
    assert.equal(await map.locator('.map-inspection em').textContent(), toss.scenario);
    assert.equal(await branch(toss.id).getAttribute('data-highlight'), 'true');
    assert.equal(await branch(toss.id).getAttribute('data-end-position'), 'side-top');
    await screenshot('hip-toss', flow);
    await press(map.locator('.map-inspection').getByRole('button', { name: 'Top side control', exact: true }));
    await at('side-top');
    await press(back);
    await at('standing');
  }

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await press(page.locator('.corner-admin'));
  await page.getByLabel('Access code').fill(code);
  await press(page.getByRole('button', { name: 'Open Admin' }));
  await page.locator('.availability-publish [data-state="ready"]').waitFor();
  await press(summary);
  await at('standing');
  await screenshot('standing');
  assert.ok(await back.isDisabled());
  const options = await find.locator('option').evaluateAll(nodes => nodes.map(option => option.value).filter(Boolean));
  assert.deepEqual(options.sort(), allMoves.map(move => move.id).sort(), 'the finder includes every technique');

  await checkPoster();
  await follow('hip-toss', 'side-top');
  const advance = branch('side-mount-to-full-mount');
  assert.match(await advance.innerText(), /Academy off/i);
  await press(enabledOnly);
  assert.ok(await flowOnly.isChecked());
  assert.equal(await advance.count(), 0);
  assert.equal(await branches.locator('.map-branch[data-enabled="false"]').count(), 0);
  assert.equal(await flow.locator('button[data-flow-move][data-enabled="false"]').count(), 0);
  assert.equal(await flowMove('side-mount-to-full-mount').count(), 0);
  assert.equal(await flowMove('arena-mount').getAttribute('data-enabled'), 'true');
  assert.equal(await branch('arena-mount').getAttribute('data-end-position'), 'mount-top');
  await screenshot('enabled', flow);
  await press(enabledOnly);
  assert.ok(!await flowOnly.isChecked());
  assert.equal(await flowMove('side-mount-to-full-mount').getAttribute('data-enabled'), 'false');
  await follow('side-mount-to-full-mount', 'mount-top');
  await screenshot('mount');
  assert.equal(await branch('hip-toss').count(), 0, 'a mounted fighter cannot throw from standing');
  assert.equal(await branch('americana-armlock').getAttribute('data-end-position'), 'finish');
  await press(switchRoles);
  await at('mount-bottom');
  assert.equal(await branch('americana-armlock').count(), 0);
  await follow('trap-roll-escape', 'guard-top');
  assert.equal(await map.locator('.map-path li').count(), 5);
  await press(back);
  await at('mount-bottom');
  await follow('elbow-escape-fish-hook', 'guard-bottom');

  await position.selectOption('open-guard-bottom');
  await follow('hook-sweep', 'open-guard-top');
  const choke = allMoves.find(move => move.id === 'rear-naked-choke');
  await find.selectOption({ label: choke.name });
  await at('back-control');
  assert.equal(await branch(choke.id).getAttribute('data-highlight'), 'true');
  assert.equal(await branch(choke.id).getAttribute('data-end-position'), 'finish');
  await press(branch(choke.id));
  assert.equal(await branches.count(), 0);
  assert.ok((await map.locator('.map-origin').innerText()).includes(choke.name));
  await navigation.getByText('Match complete', { exact: true }).waitFor();
  await screenshot('finish');
  await press(back);
  await at('back-control');
  await find.selectOption('kimura-guard');
  await at('guard-bottom');
  assert.match(await map.locator('.map-inspection em').textContent(), /top or bottom/);
  assert.equal(await branch('kimura-guard').getAttribute('data-end-position'), 'finish');
  await press(map.locator('.map-starts').getByRole('button', { name: 'Top in guard' }));
  await at('guard-top');
  assert.equal(await branch('kimura-guard').getAttribute('data-end-position'), 'finish');
  await press(map.locator('.map-starts').getByRole('button', { name: 'Top side control' }));
  await at('side-top');
  assert.equal(await branch('kimura-guard').getAttribute('data-end-position'), 'finish');
  await find.selectOption('guillotine-defense');
  await at('clinch');
  await press(map.locator('.map-starts').getByRole('button', { name: 'Standing', exact: true }));
  await at('standing');
  await screenshot('counter');
  assert.match(await branch('guillotine-defense').innerText(), /Counters Guillotine Choke/i);
  assert.equal(await branch('standing-headlock-defense').getAttribute('data-end-position'), 'mount-top');
  await follow('rear-takedown', 'mount-top');
  assert.equal(await branch('rear-naked-choke').getAttribute('data-end-position'), 'finish');
  for (const start of ['headlock', 'side-bottom']) {
    await position.selectOption(start);
    const scissors = branch('headlock-escape-2');
    assert.equal(await scissors.getAttribute('data-end-position'), 'finish');
    assert.equal(await scissors.locator('.map-destination').textContent(), 'Submission win');
    await press(scissors);
    await navigation.getByText('Match complete', { exact: true }).waitFor();
    assert.equal(await branches.count(), 0);
    await press(back);
    await at(start);
  }
  assert.ok(await publish.isDisabled(), 'exploring the map creates no unpublished changes');

  // A table shortcut opens the matching branch even when the chart is collapsed.
  await press(summary);
  const table = page.getByRole('table', { name: 'Move availability', exact: true });
  await press(table.getByRole('button', { name: 'Show Hip Toss in technique flow chart', exact: true }));
  await branch('hip-toss').waitFor();
  assert.equal(await find.inputValue(), 'hip-toss');
  await at('standing');
  assert.ok(await publish.isDisabled());
  const original = await branch('hip-toss').innerText();
  await press(table.getByRole('switch', { name: 'Hip Toss in Academy', exact: true }));
  assert.ok(await publish.isEnabled());
  const draft = await branch('hip-toss').innerText();
  assert.notEqual(draft, original);
  assert.match(draft, /Academy off/i);
  assert.equal(await flowMove('hip-toss').getAttribute('data-enabled'), 'false');
  await press(page.locator('.availability-publish').getByRole('button', { name: 'Discard', exact: true }));
  assert.equal(await branch('hip-toss').innerText(), original);
  assert.equal(await flowMove('hip-toss').getAttribute('data-enabled'), 'true');

  // Every technique must be traceable from its role, including hidden previews.
  const seen = new Set();
  for (const role of Object.keys(positionLabels)) {
    await position.selectOption(role);
    await at(role);
    const entries = await branches.locator('.map-branch').evaluateAll(nodes =>
      nodes.map(node => [node.dataset.moveId, node.dataset.endPosition]));
    assert.ok(entries.length, role + ' has a continuation');
    for (const [id, end] of entries) {
      const move = allMoves.find(item => item.id === id);
      if (!move) {
        assert.ok(id.startsWith('arena-') && (end === 'finish' || Object.hasOwn(positionLabels, end)), id);
        continue;
      }
      if (role === 'open-guard-top' && ['double-leg-takedown', 'basic-tackle'].includes(id)) {
        assert.match(await branch(id).innerText(), /Counters Stand Back Up/i);
      } else {
        assert.ok(move.starts.includes(role), id + ' is valid from ' + role);
      }
      const holds = move.category === 'strike' || !move.endsIn;
      assert.equal(end, move.isSubmission ? 'finish' : holds ? role : move.endsIn, id);
      seen.add(id);
    }
  }
  assert.deepEqual(seen, new Set(options), 'every finder entry appears as a branch');
  assert.ok(requests.length && requests.every(method => method === 'GET'), 'exploring the map and discarding a draft never writes settings');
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
  await checkMap(browser, false);
  await checkMap(browser, true);
  console.log('Admin technique flow chart passed in desktop Chromium and phone touch emulation.');
} finally {
  await browser?.close();
  await server.close();
}
