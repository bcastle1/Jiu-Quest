// Verifies the Academy's starting-stance picker in the built site in a real
// browser: the five stances are offered as pictures while both athletes are on
// their feet (also while the match greeting plays, which a new stance ends),
// choosing one changes the fighter's stance and is remembered, the clip above
// is the one that stance leads to (with a plain note when Unreal has not
// rendered that stance yet) and offers camera buttons exactly when that clip
// has more than one view, every stance whose loop has a front view (among them
// the motion-captured loops of the boxer shell and the Muay Thai guard) plays
// in both of its views, each starting again at its end, and on a wide stage
// shows its athletes whole in each view (the two motion-captured front views
// are trimmed from the top, so the near foot is whole), the keyboard works, the
// picker leaves once an exchange settles, and the page fits phones. It checks
// the page. It does not run Unreal or any stream.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { DEFAULT_STANCE, UNREAL_STANCES, findStance, stanceLoop } from '../src/unreal/stances.js';
import { findUnrealClip, unrealClipViews } from '../src/unreal/techniqueClips.js';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { runnerNetwork } from './runner_network.mjs';
import { seedRivalStance, waitForMovingStance, watchStandingLoop } from './standing_animation_browser.mjs';
import { findStandingMotion } from '../src/unreal/standingMotion.js';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'stance-picker');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], failedResponses = [], layouts = [];
const runner = runnerNetwork('stance-picker');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'The stance picker in desktop Chromium, with phone viewport emulation. No Unreal runtime, stream or physical device.' };
const LABELS = UNREAL_STANCES.map((stance) => stance.label);
let browser, server, page;

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      response.end(body);
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  runner.serving(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function open(options, rivalStance = DEFAULT_STANCE) {
  const context = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: 'no-preference', ...options });
  await enableFullCurriculum(context);
  await seedRivalStance(context, rivalStance);
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() !== 'error') return; const entry = { text: message.text(), location: message.location() }; if (!runner.take(entry)) consoleErrors.push(entry); });
  page.on('response', (response) => { if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const nav = async (name) => { await page.getByRole('button', { name, exact: true }).click(); };
const picker = () => page.locator('.arena-panel .stance-picker');
const group = () => page.getByRole('radiogroup', { name: 'Starting stance', exact: true });
async function checkStanceFrames() {
  const frames = await group().locator('.stance-card-art').evaluateAll(cards => cards.map(card => {
    const box = card.getBoundingClientRect();
    const label = card.closest('label');
    return box.width <= label.clientWidth + .5 && box.height <= label.clientHeight + .5;
  }));
  assert.equal(frames.length, LABELS.length);
  assert.ok(frames.every(Boolean), 'The entire stance including the feet fits inside every label border');
}
const radio = (label) => group().getByRole('radio', { name: label, exact: true });
const stage = () => page.locator('.mat-window .unreal-clip-stage');
// The stance loop's own stage, and its camera buttons when the loop has more than one view.
const loopStage = () => page.locator('.mat-window .unreal-clip-stage[data-kind="stance"]');
const cameras = () => loopStage().getByRole('group', { name: 'Camera view', exact: true });
const CAMERA_LABELS = { side: 'Side', front: 'Front' };
const box = async (locator) => { const found = await locator.boundingBox(); return { x: found.x, y: found.y, width: found.width, height: found.height, right: found.x + found.width, bottom: found.y + found.height }; };
const chosen = () => group().getByRole('radio', { checked: true }).getAttribute('aria-label');
const notReady = (stance) => `The ${findStance(stance).label} animation is not ready yet, so standing animations start from the standard wrestling stance for now. Your choice is saved.`;

// Measure the full extent of both athletes on the decoded frames of each published camera view.
// The head row is the first pixel with luminance of at least 5 against the black backdrop. The foot
// row includes the shaded toes on the mat. Pin each measurement to the video it came from.
// The wide stage must show at least 10 rows above the head and 6 below the feet.
const MEASURED_ROWS = Object.freeze({
  'standing_stance/fighter-side': { sha256: 'b7d02838021e4ed8c6197c42be5a4a192c69804a4060ff0ca0622b5d81d851e3', head: 183, foot: 627 },
  'standing_stance/fighter-front': { sha256: '2c2c4222d8401aae61cb808f387d5bff222a63f729a22b85e910ee557416d248', head: 168, foot: 683 },
  'stance_boxing/fighter-side': { sha256: 'e7375a1f1b312efea5d0b25486979bedd32237b6f9fdcbfe45a218d4aba2fac0', head: 137, foot: 629 },
  'stance_boxing/fighter-front': { sha256: '0ec46c4ff940d90b042ecaa7f898ad24a2791b7d273f669301ccd36db0e65a1d', head: 106, foot: 711 },
  'stance_muay_thai/fighter-side': { sha256: '75013ee4ed2dd14aa8098f34762018380104f21c1b470369b3a15f1d1558fced', head: 133, foot: 627 },
  'stance_muay_thai/fighter-front': { sha256: '38d452fd16ca4deab3fd2a6bb61e81bbb7f547d60dedfca60e72b1b27f51cd85', head: 100, foot: 711 },
  'stance_sambo/fighter-side': { sha256: '428bd1cf2eac3b624b42320d4579dc8011f91b083af9065c05d10336acb3de78', head: 170, foot: 627 },
  'stance_sambo/fighter-front': { sha256: 'a45b457c96deed70f272e6d4cbec1238a70b8e5bb5907bbeba485720ff2c5f69', head: 179, foot: 629 },
});
// On a wide stage the usual trim shows rows 56 to 696; a view whose feet need more is trimmed from
// the top instead and shows rows 80 to 720.
const USUAL_TRIM = Object.freeze({ position: '50% 70%', lastRow: 696 });
const TOP_TRIM = '50% 100%';

async function capture(name) {
  // Let the highlight finish moving to the new choice before the picture is taken.
  await page.waitForTimeout(400);
  const file = resolve(artifacts, `${name}.png`);
  const data = await page.screenshot({ path: file });
  images.push({ name, path: file, bytes: data.length });
}

// The clip on the stage is the one this stance leads to, it is playing, and the
// note is there exactly when the clip cannot show the stance asked for.
async function shows(stance, label) {
  const choice = stanceLoop(stance, DEFAULT_STANCE);
  const clip = arenaPlaybackClip(findUnrealClip(choice.moveId, choice.performerSide));
  assert.ok(clip, `${stance} leads to a published clip`);
  await waitForMovingStance(page, clip);
  assert.equal(await stage().getAttribute('data-move'), choice.moveId, label);
  const heading = await picker().locator('.stance-picker-heading').innerText();
  assert.ok(heading.includes(findStance(stance).label) && heading.includes(findStance(stance).copy), heading);
  const note = picker().locator('.stance-picker-note');
  if (choice.exact) {
    assert.equal(await note.count(), 0, `${label}: nothing to explain when the clip shows the stance`);
  } else {
    assert.equal(await note.innerText(), notReady(stance));
    assert.equal(await note.getAttribute('role'), null, 'the note is plain text; the change is announced once, by the Academy');
  }
  // Camera buttons are there exactly when the loop has more than one published view, in view order.
  const views = unrealClipViews(choice.moveId, choice.performerSide);
  if (views.length > 1) {
    assert.deepEqual(await cameras().getByRole('button').allInnerTexts(), views.map((view) => CAMERA_LABELS[view.camera]), `${label}: a button for each view of ${choice.moveId}`);
  } else {
    assert.equal(await cameras().count(), 0, `${label}: ${choice.moveId} has one view, so there are no camera buttons`);
  }
  return choice;
}

// Report visible rows in the 720-high native animation frame. A software
// canvas uses the same framing at a lower output resolution.
const shownRows = () => loopStage().locator('.unreal-clip-viewport canvas[data-ready="true"]').evaluate((element) => {
  const style = getComputedStyle(element);
  const { width, height } = element.getBoundingClientRect();
  const scale = Math.max(width / element.width, height / element.height);
  const y = style.objectPosition.split(' ')[1] ?? '';
  const first = (element.height - height / scale) * (parseFloat(y) / 100);
  const tenth = (value) => Math.round(value * 720 / element.height * 10) / 10;
  return { fit: style.objectFit, position: style.objectPosition, percent: y.endsWith('%'), first: tenth(first), last: tenth(first + height / scale) };
});

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  // The default standing view uses the technique skeleton. Keep the fallback
  // media and framing tests below alongside the five live, mixed-rival poses.
  for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
    const phone = viewport.width < 600;
    const live = await open({ viewport, isMobile:phone, hasTouch:phone, reducedMotion:'reduce' }, 'sambo crouch');
    await page.goto(base + '/');
    await nav('Academy');
    await picker().waitFor();
    assert.equal(await page.locator('.mat-window .mat-window-header, .mat-window .mat-view-toggle').count(), 0,
      'standing combat has no view switch or empty header');
    const stage3d = loopStage().and(page.locator('.is-standing-pair'));
    const canvas = stage3d.locator('canvas[data-ready="true"]');
    // Reduced motion holds frame zero even when the room arrives later.
    await stage3d.locator('canvas[data-ready="true"][data-setting="indoor-dojo"]').waitFor();
    const wall = await canvas.evaluate(source => {
      const probe = document.createElement('canvas').getContext('2d');
      probe.drawImage(source, 0, 0, 100, 50);
      const brightness = x => probe.getImageData(x, 3, 1, 1).data[0];
      return { plaster: brightness(20), plaque: brightness(35) };
    });
    assert.ok(wall.plaster > 150 && wall.plaque < wall.plaster - 40,
      'The side view shows the navy studio sign against light plaster');
    assert.deepEqual(await group().getByRole('radio').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))), LABELS);
    assert.equal(await group().getByRole('radio', {name:'Capoeira Rhythm'}).count(), 0);
    assert.equal(await radio('Sumo Base').count(), 0);
    const poses = new Set();
    for (const option of UNREAL_STANCES) {
      await radio(option.label).check();
      const current = canvas.and(page.locator('[data-player-stance="' + option.id + '"][data-opponent-stance="sambo"]'));
      await current.waitFor();
      assert.equal(await current.getAttribute('data-frame'),'0');
      assert.equal(await chosen(),option.label);
      const sample = await current.evaluate(source => {
        const probe = document.createElement('canvas');
        probe.width=96; probe.height=54;
        const ctx=probe.getContext('2d');
        ctx.drawImage(source,0,0,96,54);
        return probe.toDataURL();
      });
      poses.add(sample);
      assert.ok(await fits());
    }
    assert.equal(poses.size,LABELS.length,'Each stance has a different starting silhouette');
    await cameras().getByRole('button',{name:'Front'}).click();
    assert.equal(await stage3d.getAttribute('data-camera'),'front');
    assert.equal(await canvas.getAttribute('data-setting'), 'indoor-dojo');
    const held = await canvas.getAttribute('data-rival-frame');
    await stage3d.getByRole('button',{name:'Play',exact:true}).click();
    await page.waitForFunction(held => {
      const pair=document.querySelector('.is-standing-pair canvas[data-ready="true"]');
      return Number(pair?.dataset.frame)>0 && pair.dataset.rivalFrame!==held;
    },held);
    await stage3d.getByRole('button',{name:'Pause',exact:true}).click();
    await live.close();
  }
  // A rival saved with the retired stance must be able to open a normal match.
  const opener = await open({viewport:{width:1440,height:900}}, 'sumo base');
  await page.goto(base + '/');
  await nav('Academy');
  await page.locator('.is-standing-pair canvas[data-player-stance="wrestling"][data-opponent-stance="wrestling"]').waitFor();
  await page.getByRole('button',{name:'START',exact:true}).click();
  await page.locator('.is-standing-pair canvas[data-player-stance="greeting"]').waitFor();
  await page.locator('.is-standing-pair canvas[data-player-stance="wrestling"]').waitFor();
  await opener.close();
  checks.push('Five skeletal stances share the selected pair, use independent clocks and retain both views. A rival saved with Sumo Base returns to wrestling and the fist bump plays.');

  // ---- Desktop ----
  const desktop = await open({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${base}/?stancePlayer=legacy`);
  await nav('Academy');
  await picker().waitFor();
  assert.deepEqual(await group().getByRole('radio').evaluateAll((inputs) => inputs.map((input) => input.getAttribute('aria-label'))), LABELS);
  assert.deepEqual(LABELS, ['Wrestling Stance', 'Boxer Shell', 'Karate Stance', 'Muay Thai Guard', 'Sambo Crouch']);
  assert.equal(await chosen(), 'Wrestling Stance', 'a new fighter starts in the standard stance');
  await shows('wrestling stance', 'standard stance');
  // The pictures load lazily and nothing above waits for them.
  await page.waitForFunction(() => [...document.querySelectorAll('.stance-picker-options img')].every((image) => image.complete && image.naturalWidth > 0));
  await checkStanceFrames();
  for (const image of await group().locator('img').all()) {
    assert.equal(await image.getAttribute('alt'), '', 'the radio button names the stance; its picture is decoration');
    assert.ok(await image.evaluate((element) => element.complete && element.naturalWidth === 480 && element.naturalHeight === 600), 'each picture loads at its real size');
  }
  // It sits between the stage and the start buttons without pushing them off screen.
  const [stageBox, pickerBox, start] = [await box(stage()), await box(picker()), await box(page.getByRole('button', { name: 'START', exact: true }))];
  assert.ok(pickerBox.y >= stageBox.bottom - 1 && pickerBox.bottom <= start.y + 1, 'the picker is under the stage and above the start buttons');
  assert.ok(start.bottom <= 900, `START is visible without scrolling (${Math.round(start.bottom)})`);
  checks.push('The Academy offers the five stances as pictures under the stage, with the fighter\'s own stance chosen.');

  await radio('Karate Stance').check();
  assert.equal(await chosen(), 'Karate Stance');
  const karate = await shows('karate stance', 'karate chosen');
  // One announcement carries the change, and the note when there is one.
  assert.equal(await page.locator('.combat-grid .sr-only[role="status"]').innerText(), ['Karate Stance selected as your starting stance.', karate.exact ? null : notReady('karate stance')].filter(Boolean).join(' '));
  assert.equal(await page.locator('.app-feedback').count(), 0, 'the change is spoken, with no pop-up message to cover the picker');
  const startWithNote = await box(page.getByRole('button', { name: 'START', exact: true }));
  assert.ok(startWithNote.bottom <= 900, `START stays visible with the note showing (${Math.round(startWithNote.bottom)})`);
  layouts.push({ viewport: page.viewportSize(), stage: stageBox, picker: pickerBox, standingStartBottom: start.bottom, standingStartBottomWithNote: startWithNote.bottom });
  await capture('desktop-karate');
  checks.push(`Choosing the Karate Stance plays ${karate.moveId}${karate.exact ? '' : ' and says plainly that its own animation is not ready'}.`);

  // The same choice is the fighter's stance everywhere, and it is remembered.
  await nav('Profile');
  assert.match(await page.locator('.profile-preview, .profile-card, main').first().innerText(), /karate stance/i);
  await page.reload();
  await nav('Academy');
  await picker().waitFor();
  assert.equal(await chosen(), 'Karate Stance', 'the stance survives a reload');
  checks.push('The choice is the fighter\'s stance: the Profile shows it and a reload keeps it.');

  // Arrow keys move through the stances like any group of radio buttons.
  await radio('Karate Stance').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await chosen(), 'Muay Thai Guard');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await chosen(), 'Boxer Shell');
  await shows('boxer shell', 'boxer chosen by keyboard');
  checks.push('Arrow keys move the choice from stance to stance.');
  assert.equal(await page.getByRole('button', { name: /^(Your fighters|Stance animation)$/ }).count(), 0);
  await radio('Boxer Shell').click();
  await shows('boxer shell','clicking the selected stance keeps the animation playing');

  // Every stance whose loop has a front view, in the picker's order. The boxer shell's and the Muay
  // Thai guard's loops are motion-capture takes, longer than the others; all of them have a side
  // and a front view. For each, the stage offers both cameras, Front plays the front view and Side
  // brings the side view back, and each view is the published file, set to loop, and plays to the
  // end of its loop and on into the next. On this wide stage the picture box is two to one, so 640
  // of the clip's 720 rows show: each view must show its athletes whole, from 10 rows above the
  // highest head to 6 rows below the lowest foot (MEASURED_ROWS), with the usual trim, except a
  // view whose feet reach below that trim, which is trimmed from the top (UnrealClipStage.css).
  const withFront = UNREAL_STANCES.filter((stance) => {
    const loop = stanceLoop(stance.stance, DEFAULT_STANCE);
    return findUnrealClip(loop.moveId, loop.performerSide, 'front');
  });
  assert.deepEqual(withFront.map((stance) => stance.label), ['Wrestling Stance', 'Boxer Shell', 'Muay Thai Guard', 'Sambo Crouch'], 'Karate Stance has the side view only');
  const viewsSeen = [];
  for (const stance of withFront) {
    await radio(stance.label).check();
    const choice = await shows(stance.stance, `${stance.label} chosen`);
    const views = unrealClipViews(choice.moveId, choice.performerSide);
    assert.deepEqual([choice.exact, views.map((view) => view.camera)], [true, ['side', 'front']], `${stance.label}: its own loop, published in the side and front views`);
    for (const [view, step] of [[views[0], 'opens on'], [views[1], 'Front plays'], [views[0], 'Side brings back']]) {
      const playback = arenaPlaybackClip(view);
      const label = `${stance.label}, ${view.camera}`;
      const pressed = cameras().getByRole('button', { name: CAMERA_LABELS[view.camera], exact: true });
      if (step !== 'opens on') await pressed.click();
      await waitForMovingStance(page,view);
      assert.deepEqual([await loopStage().getAttribute('data-move'), await loopStage().getAttribute('data-camera'), await pressed.getAttribute('aria-pressed')], [choice.moveId, view.camera, 'true'], `${stance.label}: ${step} the ${view.camera} view`);
      const name = `${view.moveId}/${view.performerSide}-${view.camera}`;
      const measured = MEASURED_ROWS[name];
      assert.ok(measured, `${name} has no measured rows: measure its highest head row and lowest foot row and add them to MEASURED_ROWS`);
      assert.equal(view.sha256, measured.sha256, `${name}: its rows were measured on another file; a new take has to be measured again`);
      const rows = await shownRows();
      assert.deepEqual([rows.fit, rows.percent], ['cover', true], `${label}: the picture covers the box (${rows.position})`);
      assert.ok(Math.abs(rows.last - rows.first - 640) < 2, `${label}: the wide stage trims the picture to two to one (rows ${rows.first} to ${rows.last})`);
      assert.ok(rows.first <= measured.head - 10 && rows.last >= measured.foot + 6, `${label}: the box shows rows ${rows.first} to ${rows.last}, so the heads (from row ${measured.head}) and the feet (down to row ${measured.foot}) are whole`);
      const position = measured.foot + 6 > USUAL_TRIM.lastRow ? TOP_TRIM : USUAL_TRIM.position;
      assert.equal(rows.position, position, `${label}: ${position === TOP_TRIM ? 'the feet reach below the usual trim, so the whole trim comes off the top' : 'the usual trim'}`);
      const motion = findStandingMotion(view.moveId,view.performerSide,view.camera);
      const through = await watchStandingLoop(page,view,motion);
      const {head,foot} = through.painted;
      assert.ok(rows.first <= head-6 && rows.last >= foot+3,
        `${label}: selected hair through toes occupy rows ${head}–${foot} within visible rows ${rows.first}–${rows.last}`);
      viewsSeen.push({ stance: stance.label, step, video: playback.video, frames: view.frames, measured: { head: measured.head, foot: measured.foot }, rows, ...through });
      if (step === 'Front plays' && ['boxing', 'muay_thai'].includes(stance.id)) await capture(`desktop-${stance.id.replace('_', '-')}-front`);
    }
  }
  layouts.push({ stanceViews: viewsSeen });
  const fromTop = viewsSeen.filter((seen) => seen.rows.position === TOP_TRIM);
  const ranges = (seen) => [...new Set(seen.map(({ rows }) => `${rows.first} to ${rows.last}`))].join(' or ');
  checks.push(`Each stance with a front view (${withFront.map((stance) => { const loop = stanceLoop(stance.stance, DEFAULT_STANCE); return `${stance.label}: ${unrealClipViews(loop.moveId, loop.performerSide).map((view) => `${view.camera} ${view.frames} frames`).join(', ')}`; }).join('; ')}) shows the Side and Front buttons; each view plays to the end of its loop and starts again, and Side brings the side view back. At 1440 by 900 every view shows its measured heads and feet whole: ${[...new Set(fromTop.map((seen) => `${seen.stance} ${seen.video.endsWith('-front.mp4') ? 'front' : 'side'}`))].join(' and ')} rows ${ranges(fromTop)} of 720, trimmed from the top for the near foot, and every other view the usual rows ${ranges(viewsSeen.filter((seen) => seen.rows.position !== TOP_TRIM))}.`);
  await desktop.close();

  // ---- A match: the picker stays through the first sequence, then leaves ----
  const match = await open({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${base}/?engine=snapshot&stancePlayer=legacy`);
  await nav('Academy');
  await picker().waitFor();
  await page.getByRole('button', { name: 'START', exact: true }).click();
  // A match that starts on the feet opens with the match greeting in the stance clip's place
  // (tools/test_match_moments.mjs checks it). The picker stays beside it, and a new stance is
  // what the player asked to see: it ends the greeting and its clip shows.
  const greeting = page.locator('.mat-window .unreal-clip-stage[data-kind="moment"][data-move="match_greeting"]');
  await greeting.waitFor();
  assert.equal(await picker().count(), 1, 'still on their feet with nothing settled: the stance can change');
  await radio('Sambo Crouch').check();
  await shows('sambo crouch', 'sambo chosen during the first exchange');
  assert.equal(await greeting.count(), 0, 'choosing a stance ends the greeting');
  await page.locator('.combat-moves .combat-group').first().locator('button:not([disabled])').first().click();
  await page.locator('.sequence-panel .order-stack').waitFor();
  await page.getByRole('button', { name: 'Submit sequence', exact: true }).click();
  await page.locator('.arena-outcome').waitFor();
  assert.equal(await picker().count(), 0, 'a settled exchange is no longer a stance');
  // Reload keeps the settled exchange. Ending the match restores the stance picker.
  const settled = await page.locator('.arena-outcome').getAttribute('data-end-position');
  await page.reload();
  assert.equal(await page.locator('.arena-outcome').getAttribute('data-end-position'), settled);
  assert.equal(await picker().count(), 0, 'reloading does not reset the position');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'End match', exact: true }).click();
  await picker().waitFor();
  await page.getByRole('button', { name: 'START', exact: true }).click();
  assert.equal(await picker().count(), 1);
  checks.push('The stance picker stays beside the greeting and ends it when a new stance is chosen. It leaves once an exchange settles and returns for a new standing match.');
  await match.close();

  const edited = await open({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }, 'muay thai guard');
  await page.goto(`${base}/?stancePlayer=legacy`);
  await nav('Academy');
  const rivalGuard = loopStage().locator('[data-stance-role="opponent"][data-move="stance_muay_thai"]');
  const boxer = loopStage().locator('[data-stance-role="fighter"][data-move="stance_boxing"]');
  await radio('Boxer Shell').check();
  await boxer.and(page.locator('[data-ready="true"]')).waitFor();
  await rivalGuard.and(page.locator('[data-ready="true"]')).waitFor();
  await page.reload();
  await nav('Academy');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  await boxer.and(page.locator('[data-ready="true"]')).waitFor();
  await rivalGuard.and(page.locator('[data-ready="true"]')).waitFor();
  assert.equal(await rivalGuard.getAttribute('data-frame'), '0');
  await loopStage().getByRole('button', { name: 'Play', exact: true }).click();
  for (const actor of [boxer, rivalGuard]) {
    await actor.and(page.locator(':not([data-frame="0"])')).waitFor();
  }
  await capture('ryu-muay-thai-against-boxer');
  checks.push('Ryu keeps his saved Muay Thai Guard alongside the player’s Boxer Shell after reloading and starting a match. Both animations play.');
  await edited.close();

  // ---- Phones ----
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true });
    await page.goto(`${base}/?stancePlayer=legacy`);
    await nav('Academy');
    await picker().waitFor();
    assert.equal(await fits(), true, `${viewport.width}-pixel Academy must not scroll sideways`);
    const pickerBox = await box(picker());
    await checkStanceFrames();
    assert.ok(pickerBox.x >= 0 && pickerBox.right <= viewport.width + 1, 'the picker stays inside the screen');
    for (const label of await group().locator('label').all()) {
      const target = await label.boundingBox();
      assert.ok(target.width >= 44 && target.height >= 44, `each stance is easy to tap (${Math.round(target.width)} by ${Math.round(target.height)})`);
      assert.ok(target.x >= pickerBox.x - 1 && target.x + target.width <= pickerBox.right + 1, 'no stance is hidden off the side: a row too long for the phone wraps');
    }
    await radio('Karate Stance').scrollIntoViewIfNeeded();
    await group().locator('label', { has: page.getByRole('radio', { name: 'Karate Stance', exact: true }) }).tap();
    assert.equal(await chosen(), 'Karate Stance');
    await shows('karate stance', `${viewport.width}px karate`);
    if (viewport.width === 390) {
      const clip = findUnrealClip('stance_karate','fighter','side');
      const personal = findStandingMotion('stance_karate','fighter','side');
      assert.deepEqual([clip.frames, personal.frames, personal.fps], [54,54,30]);
      await watchStandingLoop(page,clip,personal);
    }
    assert.equal(await fits(), true);
    layouts.push({ viewport, picker: pickerBox });
    await picker().scrollIntoViewIfNeeded();
    await capture(`phone-${viewport.width}`);
    await phone.close();
  }
  checks.push('At 390 and 320 pixels every stance is a full-size tap target and nothing scrolls sideways.');

  // ---- In-between widths: the Academy panel is at its narrowest beside the technique list ----
  for (const viewport of [{ width: 768, height: 1024 }, { width: 1000, height: 800 }]) {
    const tablet = await open({ viewport });
    await page.goto(`${base}/?stancePlayer=legacy`);
    await nav('Academy');
    await picker().waitFor();
    assert.equal(await fits(), true, `${viewport.width}-pixel Academy must not scroll sideways`);
    const [pickerBox, rowBox] = [await box(picker()), await box(group())];
    await checkStanceFrames();
    for (const label of await group().locator('label').all()) {
      const target = await label.boundingBox();
      assert.ok(target.x >= rowBox.x - 1 && target.x + target.width <= rowBox.right + 1, `${viewport.width}px: every stance is inside its row, none cut off at either side`);
    }
    await radio('Wrestling Stance').check();
    await radio('Sambo Crouch').check();
    assert.equal(await chosen(), 'Sambo Crouch');
    layouts.push({ viewport, picker: pickerBox, row: rowBox });
    await capture(`width-${viewport.width}`);
    await tablet.close();
  }
  checks.push('At 768 and 1000 pixels, where the panel is narrowest, all five stances are still in view and can be chosen.');

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every picture and clip must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, images: images.length, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, layouts, images, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
