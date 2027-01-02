// Run with node tools/check_cross_device_match.mjs. Each device has its own
// login token and empty Academy storage. Only the loopback account is shared.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices, webkit } from 'playwright';
import { allMoves } from '../src/data/curriculum.js';
import { finish, matchDevice, matchFixture, server } from './check_match_resume.mjs';

const fixture = matchFixture();
const fighter = () => fixture.account.progress.fighters.find(row => row.id === fixture.account.progress.selectedFighterId);
const checkpoint = () => fighter().arenaMatch?.combat;

async function saved(description, condition) {
  const deadline = Date.now() + 10000;
  while (!condition() && Date.now() < deadline) await delay(50);
  assert.ok(condition(), 'Missing account save for ' + description);
}

async function check(desktop, phone) {
  await desktop.open();
  const previous = await desktop.playToSubmission();
  const order = await desktop.steps();
  await saved('reordered submission', () => checkpoint()?.phase === 'ordering' &&
    JSON.stringify(checkpoint().order) === JSON.stringify(order));
  const displayed = await desktop.remaining();
  await desktop.close();
  await delay(3300);
  const left = Math.ceil(checkpoint().remainingMs / 1000);
  assert.ok(left > 0 && left < 75 && Math.abs(left - displayed) <= 1, 'Displayed and saved timer ' + displayed + ' -> ' + left);

  // A final clock write can reach the server after login has read the
  // previous version. The untouched phone must recover without a prompt.
  const desktopWriter = fighter().arenaMatch.writer;
  fixture.beforeSave = () => {
    delete fixture.beforeSave;
    checkpoint().remainingMs -= 20;
    fixture.account.version++;
  };
  await phone.open();
  await saved('phone takeover after a racing timer write', () =>
    fighter().arenaMatch && fighter().arenaMatch.writer !== desktopWriter);
  await phone.timer().waitFor();
  const resumed = await phone.remaining();
  assert.ok(resumed <= left && resumed >= left - 1, 'Account timer ' + left + ' -> ' + resumed);
  assert.ok(Math.abs(displayed - resumed) <= 1, 'Desktop and phone timers ' + displayed + ' -> ' + resumed);
  assert.deepEqual(await phone.match(), previous, 'Mode, score, position, rival and history');
  assert.deepEqual(await phone.steps(), order, 'Manually rearranged steps');
  await phone.submit(finish);
  await phone.page.locator('.arena-outcome[data-finished="true"] .arena-earned-points').waitFor();
  await saved('match completion', () => !checkpoint() && fighter().matches === 1);
  await phone.close();

  // The desktop still has the old timed submission. It must not come back.
  await desktop.open();
  await desktop.press('Academy');
  await desktop.page.locator('.combat-grid[data-phase="idle"]').waitFor();
  await desktop.press('START');
  await desktop.choose('hip-toss');
  await desktop.submit(allMoves.find(move => move.id === 'hip-toss'));
  await desktop.page.locator('.combat-grid[data-phase="result"]').waitFor();
  const result = await desktop.match();
  await saved('exchange result', () => checkpoint()?.phase === 'result');
  await desktop.close();
  await phone.open();
  await phone.page.locator('.combat-grid[data-phase="result"]').waitFor();
  assert.deepEqual(await phone.match(), result, 'Result and history should survive the handoff');
  phone.page.once('dialog', dialog => dialog.accept());
  await phone.press('End match');
  await phone.page.locator('.combat-grid[data-phase="idle"]').waitFor();
  await saved('End match', () => !checkpoint());

  // End match does not increment the record. Even with identical match
  // counts, the old result on the desktop must stay discarded.
  await desktop.open();
  await desktop.press('Academy');
  await desktop.page.locator('.combat-grid[data-phase="idle"]').waitFor();

  // Leave both devices signed in. Returning to the phone should pick up
  // the new match. A move on the stale desktop must not replace its result.
  await desktop.press('START');
  await saved('new match', () => checkpoint()?.phase === 'selecting');
  await phone.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await phone.page.locator('.combat-grid[data-phase="selecting"]').waitFor();
  await phone.choose('hip-toss');
  await phone.submit(allMoves.find(move => move.id === 'hip-toss'));
  await phone.page.locator('.combat-grid[data-phase="result"]').waitFor();
  await saved('phone exchange', () => checkpoint()?.phase === 'result');
  const newest = await phone.match();
  await desktop.choose('hip-toss');
  await desktop.page.getByRole('heading', { name: 'Your match is paused' }).waitFor();
  assert.equal(checkpoint().phase, 'result');
  desktop.page.once('dialog', dialog => dialog.accept());
  await desktop.press('Continue here');
  await desktop.page.locator('.combat-grid[data-phase="result"]').waitFor();
  assert.deepEqual(await desktop.match(), newest, 'Desktop should load the newer result');
  assert.deepEqual([fighter().matches, fighter().wins, fighter().losses], [1, 1, 0]);
  assert.deepEqual(fixture.events, ['match_start', 'match_complete', 'match_start', 'match_start']);
  assert.deepEqual(fixture.errors, []);
}

let desktopBrowser, phoneBrowser;
try {
  await server.listen();
  desktopBrowser = await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  phoneBrowser = process.env.JIUQUEST_WEBKIT || existsSync(webkit.executablePath())
    ? await webkit.launch({ executablePath: process.env.JIUQUEST_WEBKIT }) : desktopBrowser;
  const desktop = await matchDevice(desktopBrowser, { viewport: { width: 1280, height: 860 } }, true, fixture);
  const phone = await matchDevice(phoneBrowser, devices['iPhone 13'], true, fixture);
  await check(desktop, phone);
  console.log('Chromium desktop and', phoneBrowser.browserType().name(), 'phone passed timed handoff, result recovery, single credit, End match and conflict recovery.');
} finally {
  if (phoneBrowser !== desktopBrowser) await phoneBrowser?.close();
  await desktopBrowser?.close();
  await server.close();
}
