import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArenaState, getArenaPositionLabel } from '../src/arena/outcome.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';
import { allMoves } from '../src/data/curriculum.js';
import { UNITY_PREVIEWS } from '../src/unity/bridge.js';
import * as momentIds from '../src/unreal/matchMomentIds.js';
import * as moments from '../src/unreal/matchMoments.js';
import {
  MATCH_GREETING, MATCH_LOSS, MATCH_MOMENT_CAMERA, MATCH_MOMENT_IDS, MATCH_MOMENT_PERFORMER, MATCH_MOMENT_TITLES, MATCH_WIN,
  findMatchMoment, isMatchMoment, matchResultMoment, prefersReducedMotion,
} from '../src/unreal/matchMoments.js';
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import { UNREAL_CLIPS, UNREAL_CLIP_CAMERAS, findUnrealClip } from '../src/unreal/techniqueClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { STAND_IN_REACT, asModule, clipView, createHookRunner, findElement, loadComponent, repoModule, standInComponent, useGlobals, viewsOf } from './helpers/stageHarness.js';

const source = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
const imports = (path) => [...source(path).matchAll(/^import (?:[^'"]* from )?['"]([^'"]+)['"](?:\s+with\s+\{[^}]*\})?;?\r?$/gm)].map((match) => match[1]);

// A stand-in for the published clip list: the views named `move/performer-camera`
// exist, nothing else does. It records what it was asked for.
const published = (...names) => {
  const asked = [];
  const find = (moveId, performerSide = 'fighter', camera = 'side') => {
    asked.push(`${moveId}/${performerSide}-${camera}`);
    return names.includes(`${moveId}/${performerSide}-${camera}`) ? clipView(moveId, performerSide, camera) : null;
  };
  return Object.assign(find, { asked });
};

test('the three match moments have fixed ids and titles, and nothing else is a moment', () => {
  assert.deepEqual([...MATCH_MOMENT_IDS], ['match_greeting', 'match_win', 'match_loss']);
  assert.deepEqual([MATCH_GREETING, MATCH_WIN, MATCH_LOSS], [...MATCH_MOMENT_IDS]);
  assert.ok(Object.isFrozen(MATCH_MOMENT_IDS));
  assert.throws(() => { MATCH_MOMENT_IDS.push('match_draw'); }, TypeError);
  assert.deepEqual({ ...MATCH_MOMENT_TITLES }, { match_greeting: 'Match greeting', match_win: 'Match won', match_loss: 'Match lost' });
  assert.ok(Object.isFrozen(MATCH_MOMENT_TITLES));
  assert.deepEqual([MATCH_MOMENT_PERFORMER, MATCH_MOMENT_CAMERA], ['fighter', 'side']);
  assert.equal(MATCH_MOMENT_CAMERA, UNREAL_CLIP_CAMERAS[0], 'a moment opens on the view every clip opens on');
  for (const id of MATCH_MOMENT_IDS) {
    assert.equal(isMatchMoment(id), true, id);
    // A name the importer can take a clip folder under.
    assert.match(id, /^[a-z][a-z0-9_]*$/);
  }
  for (const value of ['match', 'match_greet', 'match_draw', 'Match_win', 'match-win', ' match_win', 'match_win ', 'greeting', 'standing_stance', 'double_leg', '', null, undefined, 0, ['match_win'], { id: 'match_win' }]) {
    assert.equal(isMatchMoment(value), false, JSON.stringify(value));
  }
  assert.equal(isMatchMoment(), false);
});

test('a moment is never a technique\'s clip id or a stance clip, so the three kinds of clip never share a name', () => {
  const techniques = new Set([...allMoves.map((move) => unrealClipMoveId(move.id)), ...UNITY_PREVIEWS.map((move) => move.id)]);
  const stanceClips = new Set(UNREAL_STANCES.flatMap((stance) => [stance.loopMoveId, stance.entryMoveId]).filter(Boolean));
  for (const id of MATCH_MOMENT_IDS) {
    assert.ok(!techniques.has(id), `${id} is a technique's clip id`);
    assert.ok(!stanceClips.has(id) && id !== 'standing_stance' && !/^(stance|enter)_/.test(id), `${id} reads as a stance clip`);
  }
  // No technique's clip id could be mistaken for a moment either.
  for (const id of techniques) assert.ok(!id.startsWith('match_'), `${id} reads as a match moment`);
});

test('the finder returns the view asked for when it is published, otherwise the side view, and nothing without the side view', () => {
  for (const id of MATCH_MOMENT_IDS) {
    const both = published(`${id}/fighter-side`, `${id}/fighter-front`);
    assert.deepEqual(findMatchMoment(id, 'side', both), clipView(id, 'fighter', 'side'), id);
    assert.deepEqual(findMatchMoment(id, 'front', both), clipView(id, 'fighter', 'front'), id);
    // No camera named: the side view.
    assert.equal(findMatchMoment(id, undefined, both).camera, 'side', id);
    // A view that does not exist falls back to the side view.
    const sideOnly = published(`${id}/fighter-side`);
    assert.equal(findMatchMoment(id, 'front', sideOnly).camera, 'side', id);
    assert.equal(findMatchMoment(id, 'overhead', sideOnly).camera, 'side', id);
    assert.equal(findMatchMoment(id, null, sideOnly).camera, 'side', id);
    // A moment needs its side view. The front view alone is not shown to anyone,
    // also not to someone who asks for the front: the checks of a newly published
    // moment run on the side view, so a moment never goes live without them.
    const frontOnly = published(`${id}/fighter-front`);
    for (const camera of ['front', 'side', undefined, null, 'overhead']) assert.equal(findMatchMoment(id, camera, frontOnly), null, `${id}, ${camera}`);
    assert.ok(frontOnly.asked.includes(`${id}/fighter-side`), 'it looked for the side view');
    // Nothing published.
    const nothing = published();
    for (const camera of [undefined, 'side', 'front']) assert.equal(findMatchMoment(id, camera, nothing), null, id);
    // It only ever asks for the player's athlete: a rival's take is never borrowed.
    const rivalOnly = published(`${id}/opponent-side`, `${id}/opponent-front`);
    assert.equal(findMatchMoment(id, 'side', rivalOnly), null, id);
    assert.equal(findMatchMoment(id, 'front', rivalOnly), null, id);
    for (const find of [both, sideOnly, frontOnly, nothing, rivalOnly]) {
      assert.ok(find.asked.length > 0 && find.asked.every((name) => name.startsWith(`${id}/fighter-`)), find.asked.join(' '));
    }
    // Another moment's clips, or a stance's, are not this moment's.
    const others = published(...MATCH_MOMENT_IDS.filter((other) => other !== id).flatMap((other) => [`${other}/fighter-side`, `${other}/fighter-front`]), 'standing_stance/fighter-side');
    assert.equal(findMatchMoment(id, 'side', others), null, id);
  }
});

test('the finder knows the three moments only, and never plays a draft', () => {
  // Whatever the clip list holds, an id that is not a moment finds nothing and asks for nothing.
  const everything = Object.assign((moveId, performerSide, camera) => { everything.asked.push(moveId); return clipView(moveId, performerSide, camera); }, { asked: [] });
  for (const id of ['standing_stance', 'double_leg', 'match_draw', 'match', '', null, undefined, '__proto__', 'constructor']) {
    assert.equal(findMatchMoment(id, 'side', everything), null, String(id));
    assert.equal(findMatchMoment(id, 'front', everything), null, String(id));
  }
  assert.deepEqual(everything.asked, []);
  // The importer leaves drafts out of the clip list. One that reached it anyway is not played.
  const drafts = (...names) => (moveId, performerSide, camera) => ({ ...clipView(moveId, performerSide, camera), draft: names.includes(camera) });
  assert.equal(findMatchMoment('match_win', 'side', drafts('side', 'front')), null);
  assert.equal(findMatchMoment('match_win', 'front', drafts('side', 'front')), null);
  assert.equal(findMatchMoment('match_win', 'front', drafts('front')).camera, 'side', 'a draft front view falls back to the side view');
  assert.equal(findMatchMoment('match_win', 'side', drafts('front')).camera, 'side');
  // A draft side view is no side view: the moment is not shown, from the front either.
  assert.equal(findMatchMoment('match_win', 'front', drafts('side')), null);
  assert.equal(findMatchMoment('match_win', 'side', drafts('side')), null);
  assert.equal(findMatchMoment('match_win', 'side', drafts()).draft, false);
});

test('with the real clip list the finder says what the list says', (t) => {
  for (const id of MATCH_MOMENT_IDS) {
    const side = findUnrealClip(id, 'fighter', 'side');
    const front = findUnrealClip(id, 'fighter', 'front');
    assert.equal(findMatchMoment(id), side, id);
    assert.equal(findMatchMoment(id, 'side'), side, id);
    // The front view is shown only beside a published side view.
    assert.equal(findMatchMoment(id, 'front'), side ? front ?? side : null, id);
    // A moment is the player's athlete's: no rival's take is ever published.
    assert.deepEqual(UNREAL_CLIPS.filter((clip) => clip.moveId === id && clip.performerSide !== 'fighter'), [], id);
    const views = [side && 'side', front && 'front'].filter(Boolean).join(' and ');
    t.diagnostic(`${id}: ${side ? views : front ? 'front only, which is not shown until the side view is published' : 'not published, so the game shows what it showed before'}`);
  }
});

test('the browser suite stops as soon as the clip list holds a match moment file other than the greeting\'s side view, shown or not', () => {
  // Its release-build checks are written for the one moment file published: the greeting's
  // side view. A front view on its own is not shown (see the finder above), so the guard
  // looks at the list, not at the finder.
  const suite = source('tools/test_match_moments.mjs');
  assert.match(suite, /const live = UNREAL_CLIPS\.filter\(\(clip\) => isMatchMoment\(clip\.moveId\)\)\.map\(\(clip\) => `\$\{clip\.moveId\}\/\$\{clip\.performerSide\}-\$\{clip\.camera\}`\);\r?\n\s+assert\.deepEqual\(live, \[`\$\{MATCH_GREETING\}\/fighter-side`\], /);
  assert.doesNotMatch(suite, /MATCH_MOMENT_IDS\.filter\(\(id\) => findMatchMoment\(id\)\)/);
  // That is what is published today.
  assert.deepEqual(UNREAL_CLIPS.filter((clip) => isMatchMoment(clip.moveId)).map((clip) => `${clip.moveId}/${clip.performerSide}-${clip.camera}`), ['match_greeting/fighter-side']);
});

test('a finished match ends on the win or the loss, by who won the match', () => {
  assert.equal(matchResultMoment({ finished: true, matchPlayerWins: true }), 'match_win');
  assert.equal(matchResultMoment({ finished: true, matchPlayerWins: false }), 'match_loss');
  // A legacy decision result still selects the recorded winner.
  assert.equal(matchResultMoment({ finished: true, matchPlayerWins: true, actorIsPlayer: false, playerWins: true, outcome: 'decision' }), 'match_win');
  assert.equal(matchResultMoment({ finished: true, matchPlayerWins: false, actorIsPlayer: true, outcome: 'decision' }), 'match_loss');
  // A running match, no result, or a result that does not say who won: no moment.
  for (const result of [null, undefined, {}, { finished: false, matchPlayerWins: null }, { finished: false, matchPlayerWins: true }, { finished: true }, { finished: true, matchPlayerWins: null }, { finished: 'true', matchPlayerWins: true }, { finished: true, matchPlayerWins: 'yes' }]) {
    assert.equal(matchResultMoment(result), null, JSON.stringify(result));
  }
  assert.equal(matchResultMoment(), null);
  assert.match(source('src/arena/exchange.js'), /matchPlayerWins: finished \? playerWins : null, finished,/);
});

test('reduced motion is read from the browser, and is off where there is no browser', (t) => {
  useGlobals(t, { window: undefined });
  assert.equal(prefersReducedMotion(), false, 'no window');
  globalThis.window = {};
  assert.equal(prefersReducedMotion(), false, 'no matchMedia');
  const asked = [];
  for (const [matches, expected] of [[true, true], [false, false], [undefined, false], ['yes', false]]) {
    globalThis.window = { matchMedia: (query) => { asked.push(query); return { matches }; } };
    assert.equal(prefersReducedMotion(), expected, String(matches));
  }
  assert.deepEqual([...new Set(asked)], ['(prefers-reduced-motion: reduce)']);
  globalThis.window = { matchMedia: () => null };
  assert.equal(prefersReducedMotion(), false);
});

test('the moments module reads its ids and the clip list and nothing else: no renderer, stream or storage code', () => {
  assert.deepEqual(imports('src/unreal/matchMoments.js'), ['./matchMomentIds.js', './techniqueClips.js']);
  assert.doesNotMatch(source('src/unreal/matchMoments.js'), /\bimport\s*\(|\brequire\s*\(|localStorage|sessionStorage|\bexport\b[^;]*\bfrom\b/);
  // The ids are in a module of their own with no imports at all, and the moments module hands
  // on exactly those names, so everything that read them from it still does.
  const ids = source('src/unreal/matchMomentIds.js');
  assert.doesNotMatch(ids, /^\s*import\b|\bimport\s*\(|\brequire\s*\(|\bexport\b[^;]*\bfrom\b/m);
  assert.match(source('src/unreal/matchMoments.js'), /^export \{ MATCH_GREETING, MATCH_LOSS, MATCH_MOMENT_IDS, MATCH_MOMENT_PERFORMER, MATCH_WIN, isMatchMoment \};\r?$/m);
  assert.deepEqual(Object.keys(momentIds).sort(), ['MATCH_GREETING', 'MATCH_LOSS', 'MATCH_MOMENT_IDS', 'MATCH_MOMENT_PERFORMER', 'MATCH_WIN', 'isMatchMoment']);
  for (const [name, value] of Object.entries(momentIds)) assert.equal(moments[name], value, `${name} is the same thing from either module`);
});

test('the clip importer never loads the clip list it writes, so it starts when that file is missing or broken', (t) => {
  // Every file the importer loads: its relative imports, and theirs.
  const loaded = new Set();
  const visit = (path) => {
    if (loaded.has(path)) return;
    loaded.add(path);
    const text = source(path);
    assert.doesNotMatch(text, /\bimport\s*\(|\brequire\s*\(/, `${path} loads nothing at run time`);
    const specifiers = [...imports(path), ...[...text.matchAll(/^export [^'"]* from ['"]([^'"]+)['"];?\r?$/gm)].map((match) => match[1])];
    for (const specifier of specifiers.filter((name) => name.startsWith('.'))) visit(posix.join(posix.dirname(path), specifier));
  };
  visit('tools/import_unreal_clips.mjs');
  assert.ok(loaded.has('src/unreal/techniqueStudies.json'), 'the importer sees the scored RotoEdge lessons');
  assert.ok(loaded.has('src/unreal/matchMomentIds.js'), 'it reads the moment ids from the module that has no imports');
  for (const path of ['src/unreal/techniqueClips.data.js', 'src/unreal/techniqueClips.js', 'src/unreal/matchMoments.js']) {
    assert.ok(!loaded.has(path), `the importer loads ${path}, which is, or reads, the list the importer writes`);
  }
  assert.deepEqual(imports('tools/import_unreal_clips.mjs').filter((name) => name.includes('unreal')), ['../src/unreal/matchMomentIds.js', '../src/unreal/techniqueIds.js']);

  // And in fact: a copy of exactly those files, beside a clip list left with merge
  // conflict markers, loads and sorts a pack that holds a stance clip and a moment.
  const copy = mkdtempSync(join(tmpdir(), 'jiuquest-importer-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const path of loaded) {
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    copyFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), join(copy, path));
  }
  writeFileSync(join(copy, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(join(copy, 'src/unreal/techniqueClips.data.js'), '<<<<<<< HEAD\nexport default Object.freeze([]);\n=======\nexport default Object.freeze([\n>>>>>>> other\n');
  const entry = (moveId, extra) => ({ moveId, performerSide: 'fighter', camera: 'side', file: `${moveId}/fighter-side.mp4`, poster: `${moveId}/fighter-side.webp`, bytes: 1000, sha256: 'a'.repeat(64), width: 1280, height: 720, fps: 30, frames: 54, durationSeconds: 1.8, draft: false, ...extra });
  const script = `import { selectEntries } from './tools/import_unreal_clips.mjs';
const result = selectEntries(${JSON.stringify([entry('standing_stance', { loops: true }), entry('match_greeting', { loops: false })])}, []);
console.log(JSON.stringify([result.selected.map((clip) => clip.file), result.notAccepted]));`;
  const run = (cwd) => spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd, encoding: 'utf8' });
  const started = run(copy);
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual(JSON.parse(started.stdout), [['standing_stance/fighter-side.mp4'], ['match_greeting/fighter-side.mp4']]);
  // The same holds with the clip list gone altogether.
  rmSync(join(copy, 'src/unreal/techniqueClips.data.js'));
  assert.equal(run(copy).status, 0);
});

// ---- The match state (src/App.jsx) ----

test('only a new match asks for the greeting, including after an automatic release switch', () => {
  const app = source('src/App.jsx');
  assert.match(app, /const startCombat = [\s\S]*?phase: "selecting",\s+greeting: true,/);
  // A match that is not running asks for none.
  const idle = /function createCombatState\(npc\) \{(?<body>[\s\S]*?)\n\}/.exec(app)?.groups.body;
  assert.ok(idle?.split(/\r?\n/).some((line) => line.trim() === 'greeting: false,'), 'createCombatState starts without the flag');
  // Choosing a technique clears it, and so does every settled exchange (a position change).
  const choose = /const chooseCombatMove = \(move\) => \{(?<body>[\s\S]*?)\n {2}\};/.exec(app)?.groups.body;
  assert.ok(choose?.split(/\r?\n/).some((line) => line.trim() === 'greeting: false,'), 'chooseCombatMove clears the flag');
  assert.match(source('src/arena/exchange.js'), /const cleared = .*greeting: false/);
  assert.match(app, /settleExchange\(current, turn\)/);
  // Leaving the Arena clears it, so coming back to a running match is not a start.
  assert.match(app, /useEffect\(\(\) => \{\r?\n {4}if \(view !== "combat"\) setCombat\(\(current\) => \(current\.greeting \? \{ \.\.\.current, greeting: false \} : current\)\);\r?\n {2}\}, \[view\]\);/);
  // Set in one place and cleared in three places here and once in settleExchange. Nothing else in App.jsx reads it:
  // the only other mention, outside comments, is the test in the leaving effect.
  assert.equal(app.match(/\bgreeting: true\b/g).length, 1);
  assert.equal(app.match(/\bgreeting: false\b/g).length, 3);
  const code = app.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.equal(code.match(/\bgreeting\b/g).length, 5, 'the flag, its three local clearings and the test in the leaving effect');
  // The picture chosen for a finished match is match state too, so it outlives a visit to another
  // screen. App.jsx only declares it, empty (every new match starts from createCombatState); the
  // Arena keeps it, for one result at a time.
  assert.ok(idle?.split(/\r?\n/).some((line) => line.trim() === 'resultView: null,'), 'createCombatState starts with no picture chosen');
  assert.equal(code.match(/\bresultView\b/g).length, 1, 'declared in createCombatState and touched nowhere else in App.jsx');
  assert.match(app, /\n {4}setCombat\(\{\r?\n {6}\.\.\.createCombatState\(npc\),\r?\n {6}active: true,/, 'startCombat starts from createCombatState');
  assert.doesNotMatch(source('src/storage.js'), /resultView/);
  // Release handoffs clear the greeting. The permanent save still contains only the store.
  assert.match(app, /const \[combat, setCombat\] = useState\(\(\) => resumed\?\.combat \?\? createCombatState\(selectedOpponent\)\);/);
  assert.match(source('src/releaseGame.js'), /\.\.\.combat, greeting: false/);
  assert.deepEqual([...new Set([...app.matchAll(/\bsaveState\(([^()]*)\)/g)].map((match) => match[1]))], ['store, nameFilter']);
  assert.doesNotMatch(source('src/storage.js'), /greeting/);
});

// ---- The Arena (src/components/CombatArenaView.jsx) ----

test('the Arena asks the stage for the greeting only at the idle standing start, and clears the flag when it ends or the stance changes', () => {
  const arena = source('src/components/CombatArenaView.jsx');
  assert.match(arena, /import \{ MATCH_GREETING, findMatchMoment, matchResultMoment, prefersReducedMotion \} from "\.\.\/unreal\/matchMoments\.js";/);
  // The flag, and the position the stance loop shows in: both athletes on their feet, nothing settled.
  assert.match(arena, /const greeting = combat\.greeting === true && idleStanding;/);
  assert.match(arena, /const momentId = greeting \? MATCH_GREETING : resultChoice && resultView === "result" \? resultMoment : null;/);
  // The stage gets the moment after the props it always got (tests/unrealTechniquePicture.test.js pins those).
  assert.match(arena, /\s+signal=\{combat\.result\?\.animationSignal\}\r?\n\s+momentId=\{momentId\}\r?\n\s+onMomentDone=\{momentDone\}\r?\n/);
  // Its end, or its failure, clears the flag. So does a new starting stance.
  assert.match(arena, /const endGreeting = \(\) => setCombat\(\(current\) => \(current\.greeting \? \{ \.\.\.current, greeting: false \} : current\)\);/);
  assert.match(arena, /if \(id === MATCH_GREETING\) \{[\s\S]*?endGreeting\(\);\r?\n {4}\}/);
  // Only focus that was on the greeting's own stage (its Skip button) is sent to the technique heading.
  // Focus elsewhere in the mat window, such as the stance loop's controls when no greeting could show, is left alone.
  assert.match(arena, /const greetingStage = matRef\.current\?\.querySelector\('\.unreal-clip-stage\[data-kind="moment"\]'\);\r?\n\s+if \(greetingStage\?\.contains\(document\.activeElement\)\) chooseRef\.current\?\.focus\(\{ preventScroll: true \}\);\r?\n\s+endGreeting\(\);/);
  assert.doesNotMatch(arena, /matRef\.current\?\.contains\(/);
  const stanceChange = /onChange=\{\(stance\) => \{([\s\S]*?)\n\s*\}\}/.exec(arena)?.[1] ?? '';
  assert.match(stanceChange, /\bonStanceChange\(stance\);[\s\S]*?\bendGreeting\(\);/);
  assert.equal(arena.match(/\bendGreeting\(\)/g).length, 2, 'when the greeting is over, and when the stance changes');
  // A new opponent resets the match without it.
  const reset = /const changeOpponent = \(id\) => \{(?<body>[\s\S]*?)\n {2}\};/.exec(arena)?.groups.body;
  assert.ok(reset?.split(/\r?\n/).some((line) => line.trim() === 'greeting: false,'));
  // And without a picture chosen for a finished match.
  assert.ok(reset?.split(/\r?\n/).some((line) => line.trim() === 'resultView: null,'));
  // The greeting never holds a technique back: what can be chosen does not look at it.
  assert.match(arena, /const canChoose = combat\.active && combat\.phase === "selecting";/);
  assert.match(arena, /disabled=\{!available \|\| !canChoose\}/);
  // Focus after a start is decided by the phase, as before.
  assert.match(arena, /if \(combat\.phase === "selecting" && previousPhase !== "selecting"\) \{\r?\n\s+const focused = document\.activeElement;\r?\n\s+if \(!focused \|\| focused === document\.body\) chooseRef\.current\?\.focus\(\{ preventScroll: true \}\);\r?\n\s+\}\r?\n {2}\}, \[combat\.phase\]\);/);
  // One exception, for Restart match while a technique is being chosen, which keeps the phase: when
  // that restart greets, focus the greeting took from the stance loop's own controls (a browser that
  // does not focus a clicked button leaves it there) goes to the technique heading. Restart notes
  // where focus is just before the start, and the greeting's arrival uses the note once.
  assert.match(arena, /\/\/ Whether focus is on the stance loop's own controls, which a greeting would take away\.\r?\n {4}stanceFocusRef\.current = Boolean\(matRef\.current\?\.querySelector\('\.unreal-clip-stage\[data-kind="stance"\]'\)\?\.contains\(document\.activeElement\)\);\r?\n {4}startCombat\(nextOpponent\);/);
  assert.match(arena, /useEffect\(\(\) => \{\r?\n {4}const lost = stanceFocusRef\.current;\r?\n {4}stanceFocusRef\.current = false;\r?\n {4}const focused = document\.activeElement;\r?\n {4}if \(greeting && lost && \(!focused \|\| focused === document\.body\)\) chooseRef\.current\?\.focus\(\{ preventScroll: true \}\);\r?\n {2}\}, \[greeting\]\);/);
  assert.equal(arena.match(/\bstanceFocusRef\b/g).length, 4, 'declared, noted by Restart match, and read and cleared by the greeting\'s arrival: nothing else');
});

test('a finished match offers a personalized celebration or published moment alongside the final exchange', () => {
  const arena = source('src/components/CombatArenaView.jsx');
  // Only a finished match, with a personal victory or published clip, for one result at a time.
  assert.match(arena, /const resultMoment = isFinished \? matchResultMoment\(combat\.result\) : null;/);
  assert.match(arena, /const resultSignal = resultMoment && \(personalVictory \|\| findMatchMoment\(resultMoment\)\) \? combat\.result\.animationSignal \?\? null : null;/);
  // The picture is the one kept with the match for this result; until one is kept, the one the match opens on.
  assert.match(arena, /const openingView = \(personalVictory \? watchFinish : prefersReducedMotion\(\)\) \? "exchange" : "result";\r?\n {2}const resultView = combat\.resultView\?\.signal === resultSignal \? combat\.resultView\.view : openingView;\r?\n {2}const resultChoice = resultSignal !== null && resultView !== "none";/);
  // It is kept through setCombat, for the result on screen, and the opening picture is kept once,
  // when the result first shows. The screen has no state of its own for it: its state is gone
  // when the player leaves the Arena (the last test in this file runs the Arena through such a visit).
  assert.match(arena, /const keepResultView = \(view, opening = false\) => setCombat\(\(current\) => \(\r?\n {4}current\.result\?\.animationSignal === resultSignal && !\(opening && current\.resultView\?\.signal === resultSignal\)\r?\n {6}\? \{ \.\.\.current, resultView: \{ signal: resultSignal, view \} \}\r?\n {6}: current\r?\n {2}\)\);/);
  assert.match(arena, /useEffect\(\(\) => \{\r?\n {4}if \(resultSignal === null \|\| combat.resultView\?\.signal === resultSignal\) return;[\s\S]*?if \(!watchFinish\) keepResultView\(openingView, true\);\r?\n {2}\}, \[resultSignal\]\);/);
  assert.doesNotMatch(arena, /\[(resultView|resultChoice|resultMoment),\s*\w+\]\s*=\s*useState\(/, 'the finished match picture belongs to the match');
  // The toggle: two buttons in one named group, each saying whether it is the one pressed.
  assert.match(arena, /\{resultChoice && \(\r?\n\s+<header className="mat-window-header">\r?\n\s+<div className="segmented mat-view-toggle" role="group" aria-label="Match picture">/);
  assert.match(arena, /\{\[\["result", "Match result"\], \["exchange", "Final exchange"\]\]\.map\(\(\[view, label\]\) => \(\r?\n\s+<button key=\{view\} type="button" className=\{resultView === view \? "active" : undefined\} aria-pressed=\{resultView === view\} onClick=\{\(\) => showResultView\(view\)\}>\{label\}<\/button>/);
  // It sits in the mat window, above the one stage.
  assert.match(arena, /<div ref=\{matRef\} className=\{`mat-window cinematic-mode \$\{combat\.result \? "result-mode" : ""\}`\}>\r?\n\s+\{resultChoice && \(/);
  assert.match(arena, /<\/header>\r?\n\s+\)\}\r?\n\s+\{showVictory \? \(\s+<ArenaVictory[\s\S]+?\) : \(\s+<GrapplingStage\r?\n/);
  // A moment the stage could not show leaves nothing to choose: the toggle goes and the final exchange shows.
  assert.match(arena, /\} else if \(id === resultMoment\) \{[\s\S]*?keepResultView\("none"\);\r?\n {4}\}/);
  // Easy to tap, in the app's own segmented-control look, across the whole mat window
  // (which centers its children on phones), with room around it for the focus ring.
  const css = source('src/game/arena.css');
  assert.match(css, /\.app-shell\.jq-game \.mat-view-toggle button \{[^}]*min-height: 44px;[^}]*\}/);
  assert.match(css, /\.app-shell\.jq-game \.mat-window-header \{[^}]*justify-self: stretch;[^}]*width: 100%;[^}]*padding: 0\.4rem 1rem;[^}]*\}/);
});

// ---- The stage (src/components/UnrealClipStage.jsx), run outside React ----

const LUCIDE = asModule('export const Box = () => null, Pause = () => null, Play = () => null, RotateCcw = () => null, SkipForward = () => null;');
const loadClipStage = () => loadComponent('src/components/UnrealClipStage.jsx', {
  react: STAND_IN_REACT,
  'lucide-react': LUCIDE,
  '../unreal/standingMedia.js': repoModule('src/unreal/standingMedia.js'),
  '../arena/playbackClip.js': repoModule('src/arena/playbackClip.js'),
  '../unreal/techniqueClips.js': asModule(`export { UNREAL_CLIP_LOOK } from ${JSON.stringify(repoModule('src/unreal/techniqueClips.js'))};\nexport const unrealClipViews = (...args) => globalThis.__clipViews(...args);`),
  '../unreal/gameplayClips.js': asModule(`export { STRAIGHT_ARM_LOCK_CLIP_ID } from ${JSON.stringify(repoModule('src/unreal/gameplayClips.js'))}; export const gameplayClipViews = (...args) => globalThis.__clipViews(...args);`),
  './OpeningOrbitDialog.jsx': standInComponent('OpeningOrbitDialog'),
  './DownloadConfirmation.jsx': standInComponent('DownloadConfirmation'),
  './StandingPair.jsx': standInComponent('PersonalizedStance'),
  './TechniqueFaceCanvas.jsx': standInComponent('TechniqueFaceCanvas'),
  '../unreal/athleteBody.js': repoModule('src/unreal/athleteBody.js'),
  '../unreal/athleteSkin.js': repoModule('src/unreal/athleteSkin.js'),
  '../unreal/facialHair.js': repoModule('src/unreal/facialHair.js'),
  '../unreal/clipFace.js': repoModule('src/unreal/clipFace.js'),
  '../unreal/studyCast.js': repoModule('src/unreal/studyCast.js'),
  '../unreal/clipPlayback.js': repoModule('src/unreal/clipPlayback.js'),
  './UnrealClipStage.css': null,
});
const FALLBACK = Object.freeze({ type: 'what shows without the moment', props: {} });
const videoOf = (tree) => findElement(tree, (node) => node.type === 'video');
const text = (node) => (Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.props?.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');
const buttons = (tree) => {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button') found.push(node);
    walk(node.props?.children);
  };
  walk(tree);
  return found;
};
// A browser that asks for reduced motion (or not), and lets a test change its mind.
const motionWindow = (reduce) => {
  const listeners = [];
  const query = { matches: reduce, addEventListener: (type, listener) => listeners.push(listener), removeEventListener() {} };
  return { window: { matchMedia: () => query }, set(value) { query.matches = value; for (const listener of listeners) listener(); } };
};

test('the stance and its greeting forward the saved cast to the personalized player, while techniques and results keep their films', async () => {
  const { default: Clip } = await loadClipStage();
  const look = {fighter:{look:'classic',hairStyle:'mohawk'},opponent:{look:'unreal',athleteHair:'twisted-braids'}};
  for (const [kind,moveId] of [['stance','stance_boxing'],[undefined,'standing_stance'],['moment','match_greeting']]) {
    const node = Clip({kind,moveId,...look});
    assert.equal(node.type.name,'PersonalizedStance');
    assert.deepEqual(node.props,{moveId,...look});
  }
  assert.equal(Clip({kind:'technique',moveId:'double_leg'}).type.name,'TechniqueClip');
  assert.equal(Clip({kind:'moment',moveId:'match_win'}).type.name,'MomentClip');
});

test('the personalized greeting uses native frames once, hands its last real picture to the following loop, and supports skip and reduced motion', async t => {
  const noop = () => {};
  const motion = motionWindow(false), frames = [], callbacks = new Map(), listeners = new Map();
  let handle = 0;
  useGlobals(t,{window:motion.window,document:{hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)},
    __hookRunner:undefined,__standProbe:undefined,
    requestAnimationFrame:callback=>{callbacks.set(++handle,callback);return handle;},
    cancelAnimationFrame:id=>callbacks.delete(id)});
  t.mock.timers.enable({apis:['setTimeout']});
  const cast = {fighter:{name:'Saved left',giTop:'#112a58'},opponent:{name:'Saved right',giPants:'#e0e0e0'}};
  const shot = {moveId:'match_greeting',performerSide:'fighter',camera:'side',background:'dojo',motion:{atlas:'greeting-motion'},frames:99,fps:30};
  const loads = [], copying = [], covered = [], completed = [];
  const canvas = {width:1280,height:720,dataset:{},getContext:()=>({drawImage:image=>covered.push(image)})};
  globalThis.__standProbe = {
    shot,build:(shot,actors)=>{loads.push({shot,actors});return Promise.resolve({});},
    image:async url=>url,
    make:()=>({getContext:()=>({drawImage:source=>copying.push(source)})}),
    install:()=>({draw:frame=>frames.push(frame),destroy:noop}),
  };
  const {default:Stance} = await loadComponent('src/components/PersonalizedStance.jsx',{
    react:STAND_IN_REACT,'lucide-react':LUCIDE,
    '../unreal/standingMotion.js':asModule('export const findStandingMotion=()=>globalThis.__standProbe.shot, standingMotionViews=()=>[globalThis.__standProbe.shot];'),
    '../unreal/stanceCanvas.js':asModule('export const createStanceWardrobe=actors=>shot=>globalThis.__standProbe.build(shot,actors), loadStanceImage=url=>globalThis.__standProbe.image(url), makeCanvas=()=>globalThis.__standProbe.make();'),
    '../unreal/stancePlayer.js':asModule('export const installStancePlayer=(...args)=>globalThis.__standProbe.install(...args);'),
    '../unreal/matchMoments.js':repoModule('src/unreal/matchMoments.js'),
  });
  const runner = globalThis.__hookRunner = createHookRunner(tree=>{
    const host = findElement(tree,node=>node.type==='canvas');
    if (host) host.props.ref.current=canvas;
  });
  const props = {...cast,moveId:shot.moveId,onLastFrame:()=>completed.push('last'),onDone:id=>completed.push(id)};
  const render = ()=>runner.render(Stance,props);
  const tick = time=>{
    for(const [id,callback] of [...callbacks]) {callbacks.delete(id);callback(time);}
  };
  const ready = async()=>{for(let i=0;i<5;i++) await Promise.resolve();};
  let tree=render();await ready();tree=render();
  assert.deepEqual(loads,[{shot:{...shot,startFrame:0,sourceFrame:0,wardrobe:undefined},actors:cast}]);
  assert.deepEqual([tree.props['data-kind'],tree.props['data-camera'],canvas.dataset.ready,canvas.dataset.frame],['moment','side','true','0']);
  assert.deepEqual(covered,[],'the first load has no prior actor image to display');
  assert.deepEqual(buttons(tree).map(text),['Skip']);
  tick(1000);tick(1500);tick(4267);tick(4300);tick(4400);
  assert.deepEqual(frames,[0,15,98]);
  assert.deepEqual(copying,[canvas]);
  assert.deepEqual(completed,['last','match_greeting']);
  assert.equal(callbacks.size,0,'the greeting never wraps');
  runner.unmount();
  completed.length=0;
  const delayed = Promise.withResolvers();
  const opening={startFrame:0,sourceFrame:0,wardrobe:{id:'opening'}};
  const middle={startFrame:10,sourceFrame:10,wardrobe:{id:'middle'}};
  const last={startFrame:60,sourceFrame:60,wardrobe:{id:'finish'}};
  globalThis.__standProbe.shot={...shot,keys:[opening,middle,last]};
  const baked=[];
  globalThis.__standProbe.build=async pose=>{
    baked.push(pose.sourceFrame);
    return pose.sourceFrame===10 ? delayed.promise : pose.wardrobe;
  };
  const installs=[];
  globalThis.__standProbe.install=(canvas,active,art)=>{installs.push(art);return {draw:f=>frames.push(f),destroy:noop};};
  const warm = globalThis.__hookRunner = createHookRunner(tree=>{
    const host=findElement(tree,node=>node.type==='canvas');
    if(host) host.props.ref.current=canvas;
  });
  frames.length=0;
  warm.render(Stance,props);
  assert.equal(covered.length,1,'the warm opening immediately reuses the previous completed frame of the same cast');
  await ready();await ready();warm.render(Stance,props);
  assert.deepEqual(frames,[0],'the normal opening paints before its middle key resolves');
  assert.equal(installs[0].poses[1].surface,null);
  assert.deepEqual(baked,[0,10],'a slow second key does not start decoding later full-size poses at the same time');
  tick(1000);tick(1300);tick(1400);
  assert.deepEqual(frames,[0,9],'a delayed middle pose holds the last personalized pixels');
  assert.equal(installs[0].poses[0].surface,null,'the consumed full-size opening surface has been released');
  assert.equal(callbacks.size,0,'the gesture stops advancing while waiting');
  t.mock.timers.tick(2900);
  document.hidden=true;listeners.get('visibilitychange')();
  document.hidden=false;listeners.get('visibilitychange')();tick(5000);
  delayed.resolve(middle.wardrobe);await ready();await ready();
  t.mock.timers.tick(2300);
  assert.equal(warm.render(Stance,props)?.props['data-kind'],'moment','resuming cancels every stale key timeout');
  tick(6000);tick(6100);
  assert.deepEqual(frames,[0,9,12,15],'the wait does not skip ahead in the gesture');
  tick(8900);tick(9000);
  assert.deepEqual(completed,['last','match_greeting']);
  warm.unmount();

  // A slow animation callback can cross two adjacent photographed poses.
  // Each gesture still appears before the final handoff.
  completed.length=0; frames.length=0;
  const closeKeys = [0,5,6,20].map(frame=>({startFrame:frame,sourceFrame:frame,wardrobe:{frame}}));
  globalThis.__standProbe.shot = {...shot,keys:closeKeys};
  globalThis.__standProbe.build = async pose=>pose.wardrobe;
  const crowded = globalThis.__hookRunner = createHookRunner(tree=>{
    const host=findElement(tree,node=>node.type==='canvas');
    if(host) host.props.ref.current=canvas;
  });
  const changedCast = {...props,fighter:{...cast.fighter,name:'New pair'}};
  crowded.render(Stance,changedCast);await ready();await ready();await ready();
  tick(1000);tick(1900);await ready();tick(2000);await ready();tick(2600);
  const sources=frames.map(frame=>closeKeys.findLast(pose=>pose.startFrame<=frame).sourceFrame);
  assert.deepEqual([...new Set(sources)],[0,5,6,20]);
  crowded.unmount();

  completed.length=0;
  const second = globalThis.__hookRunner = createHookRunner(tree=>{
    const host=findElement(tree,node=>node.type==='canvas');
    if(host) host.props.ref.current=canvas;
  });
  const replay=second.render(Stance,props);
  buttons(replay)[0].props.onClick();
  assert.deepEqual(completed,['match_greeting'],'skip reports completion without transferring an unrelated frame');
  completed.length=0;
  motion.set(true);
  assert.ok(completed.includes('match_greeting'),'switching on reduced motion exits a playing greeting');
});

test('the end of a match plays once and holds its last frame, with Replay and the other view, and waits for Play under reduced motion', async (t) => {
  useGlobals(t, { document: { hidden: false, addEventListener() {}, removeEventListener() {} }, window: undefined, __hookRunner: undefined, __clipViews: undefined });
  const { default: UnrealClipStage } = await loadClipStage();
  const mount = (moveId, moveLabel, props = {}) => {
    const runner = globalThis.__hookRunner = createHookRunner();
    const told = [];
    const element = UnrealClipStage({ kind: 'moment', moveId, moveLabel, holdLastFrame: true, fighter: { name: 'Clipper' }, opponent: { name: 'Ryu Tanaka' }, fallback: FALLBACK, onDone: (...args) => told.push({ args, whileRendering: runner.rendering }), ...props });
    return { runner, told, render: () => runner.render(element.type, element.props) };
  };
  const faces = (tree) => buttons(tree).map((button) => text(button));

  for (const [moveId, title] of [['match_win', 'Match won'], ['match_loss', 'Match lost']]) {
    globalThis.__clipViews = viewsOf({ [moveId]: { fighter: ['side', 'front'] } });
    const { told, render } = mount(moveId, title);
    let tree = render();
    assert.deepEqual([tree.props['aria-label'], tree.props['data-kind'], tree.props['data-move'], tree.props['data-held'], tree.props['data-ended']], [`${title}, Unreal Engine clip`, 'moment', moveId, 'true', 'false']);
    assert.equal(text(findElement(tree, (node) => node.props?.className === 'unreal-clip-heading')), `Unreal Engine${title}`);
    assert.deepEqual([videoOf(tree).props.src, videoOf(tree).props.loop, videoOf(tree).props.muted, videoOf(tree).props.playsInline], [`/assets/unreal-clips/${moveId}/fighter-side.mp4`, false, true, true]);
    // The transport technique clips have, and both views.
    assert.deepEqual(faces(tree), ['Pause', 'Side', 'Front']);
    assert.deepEqual(buttons(tree).slice(1).map((button) => button.props['aria-pressed']), [true, false]);
    assert.equal(findElement(tree, (node) => node.props?.className === 'unreal-clip-note'), null);
    assert.equal(findElement(tree, (node) => node.props?.className === 'unreal-clip-viewport').props.style.backgroundImage, undefined, 'no still behind the picture');

    // It ends and rests there: Replay is offered, and the parent is told nothing.
    videoOf(tree).props.onEnded();
    tree = render();
    assert.deepEqual([tree.props['data-ended'], faces(tree)], ['true', ['Replay', 'Side', 'Front']]);
    assert.ok(videoOf(tree), 'the picture stays');
    assert.deepEqual(told, []);
    // Replay plays it again from the start.
    buttons(tree)[0].props.onClick();
    tree = render();
    assert.deepEqual([tree.props['data-ended'], faces(tree)], ['false', ['Pause', 'Side', 'Front']]);
    // Pause and Play.
    buttons(tree)[0].props.onClick();
    assert.deepEqual(faces(render()), ['Play', 'Side', 'Front']);
    buttons(render())[0].props.onClick();
    assert.deepEqual(faces(render()), ['Pause', 'Side', 'Front']);
    // The other view.
    buttons(render())[2].props.onClick();
    tree = render();
    assert.deepEqual([tree.props['data-camera'], videoOf(tree).props.src], ['front', `/assets/unreal-clips/${moveId}/fighter-front.mp4`]);
    assert.deepEqual(buttons(tree).slice(1).map((button) => button.props['aria-pressed']), [false, true]);

    // A view that cannot play gives way to the other one, and nothing is said.
    videoOf(tree).props.onError();
    tree = render();
    assert.deepEqual([tree.props['data-camera'], videoOf(tree).props.src, faces(tree)], ['side', `/assets/unreal-clips/${moveId}/fighter-side.mp4`, ['Pause']]);
    assert.deepEqual(told, []);
    // When that one cannot play either, the fallback shows and the parent is told, once, from the event.
    videoOf(tree).props.onError();
    assert.deepEqual(told, [{ args: [moveId], whileRendering: false }]);
    assert.equal(render(), FALLBACK);
    assert.equal(render(), FALLBACK);
    assert.equal(told.length, 1);
  }

  // One view only: no camera buttons.
  globalThis.__clipViews = viewsOf({ match_win: { fighter: ['side'] } });
  assert.deepEqual(faces(mount('match_win', 'Match won').render()), ['Pause']);
  // The view asked for, when it exists; the side view when it does not.
  globalThis.__clipViews = viewsOf({ match_win: { fighter: ['side', 'front'] }, match_loss: { fighter: ['side'] } });
  assert.equal(mount('match_win', 'Match won', { camera: 'front' }).render().props['data-camera'], 'front');
  assert.equal(mount('match_loss', 'Match lost', { camera: 'front' }).render().props['data-camera'], 'side');
  // A rival's take is never used.
  globalThis.__clipViews = viewsOf({ match_win: { opponent: ['side', 'front'] } });
  {
    const { told, render } = mount('match_win', 'Match won');
    assert.equal(render(), FALLBACK);
    assert.deepEqual(told, [{ args: ['match_win'], whileRendering: false }]);
  }

  // Reduced motion: it waits on its first frame for Play, and says why. It is not over.
  globalThis.__clipViews = viewsOf({ match_win: { fighter: ['side', 'front'] } });
  globalThis.window = motionWindow(true).window;
  {
    const { runner, told, render } = mount('match_win', 'Match won');
    const calls = [];
    const video = { muted: false, currentTime: 0, pause: () => calls.push('pause'), play: () => { calls.push('play'); return Promise.resolve(); } };
    const useRef = runner.useRef;
    let refs = 0;
    runner.useRef = (current) => { const slot = useRef(current); refs += 1; if (refs === 2) slot.current = video; return slot; };
    let tree = render();
    assert.deepEqual(faces(tree), ['Play', 'Side', 'Front']);
    assert.deepEqual(calls, ['pause'], 'nothing starts by itself');
    const note = findElement(tree, (node) => node.props?.className === 'unreal-clip-note');
    assert.deepEqual([text(note), tree.props['aria-describedby']], ['Reduced motion is on; press Play when ready.', note.props.id]);
    assert.deepEqual(told, []);
    // Play is the person's own request.
    buttons(tree)[0].props.onClick();
    tree = render();
    assert.deepEqual([faces(tree), calls], [['Pause', 'Side', 'Front'], ['pause', 'play']]);
    assert.deepEqual(told, []);
  }
  globalThis.window = undefined;
});

// ---- The stage chooser (src/components/GrapplingStage.jsx), run outside React ----

// The clip list as GrapplingStage and the moments module see it in these tests:
// `globalThis.__published` names the views that exist.
const clipList = asModule(`const has = (moveId, performerSide, camera) => globalThis.__published.includes(moveId + '/' + performerSide + '-' + camera);
const view = (moveId, performerSide, camera) => Object.freeze({ moveId, performerSide, camera, video: '/assets/unreal-clips/' + moveId + '/' + performerSide + '-' + camera + '.mp4', poster: '/assets/unreal-clips/' + moveId + '/' + performerSide + '-' + camera + '.webp' });
export const findUnrealClip = (moveId, performerSide = 'fighter', camera = 'side') => (has(moveId, performerSide, camera) ? view(moveId, performerSide, camera) : null);
export const unrealClipViews = (moveId, performerSide = 'fighter') => ['side', 'front'].filter((camera) => has(moveId, performerSide, camera)).map((camera) => view(moveId, performerSide, camera));`);
// The real moments module, looking in the stand-in clip list.
const momentsInThatList = asModule(`import { findMatchMoment as real } from ${JSON.stringify(repoModule('src/unreal/matchMoments.js'))};
import { findUnrealClip } from ${JSON.stringify(clipList)};
export * from ${JSON.stringify(repoModule('src/unreal/matchMoments.js'))};
export const findMatchMoment = (id, camera) => real(id, camera, findUnrealClip);`);
const loadGrapplingStage = () => loadComponent('src/components/GrapplingStage.jsx', {
  react: STAND_IN_REACT,
  './UnityGrapplingStage.jsx': standInComponent('UnityGrapplingStage'),
  './UnrealClipStage.jsx': standInComponent('UnrealClipStage'),
  './UnrealGrapplingStage.jsx': standInComponent('UnrealGrapplingStage'),
  '../unreal/renderer.js': repoModule('src/unreal/renderer.js'),
  '../arena/playbackClip.js': repoModule('src/arena/playbackClip.js'),
  '../unreal/techniqueClips.js': clipList,
  '../unreal/gameplayClips.js': asModule(`export { unrealClipViews as gameplayClipViews } from ${JSON.stringify(clipList)};`),
  '../unreal/techniquePicture.js': repoModule('src/unreal/techniquePicture.js'),
  '../unreal/stances.js': repoModule('src/unreal/stances.js'),
  '../unreal/matchMoments.js': momentsInThatList,
});
const PICTURE = Object.freeze({ type: 'the position picture', props: {} });
const named = (name) => (node) => (node.type === PICTURE ? false : (node.type?.name ?? node.type) === name);
const ATHLETES = { fighter: { name: 'Clipper', stance: 'wrestling stance' }, fighterBelt: { belt: 'blue' }, opponent: { name: 'Ryu Tanaka', stance: 'wrestling stance' } };
const STANCE_VIEWS = ['standing_stance/fighter-side', 'standing_stance/fighter-front'];
const GREETING_VIEWS = ['match_greeting/fighter-side', 'match_greeting/fighter-front'];
// What the Arena passes while both athletes are on their feet and nothing has settled, and what
// it passes for a finished match the rival won with a double leg (src/components/CombatArenaView.jsx).
const idleProps = (extra = {}) => ({ idleStanding: true, moveId: undefined, performerSide: undefined, clipMoveId: null, clipPerformerSide: undefined, moveLabel: undefined, signal: undefined, ...ATHLETES, unavailableReason: 'The settled position is shown until a supported exchange succeeds.', fallback: PICTURE, ...extra });
const finishedProps = (extra = {}) => ({ idleStanding: false, moveId: 'double_leg', performerSide: 'opponent', clipMoveId: 'double_leg', clipPerformerSide: 'opponent', moveLabel: 'Double Leg Takedown', signal: 'double-leg-takedown-8-1', ...ATHLETES, unavailableReason: 'This exchange has no matching successful Unity animation yet.', fallback: PICTURE, ...extra });
const engineProps = (props) => {
  const { idleStanding, onRendererChange, clipMoveId, clipPerformerSide, onClipUnavailable, momentId, onMomentDone, ...rest } = props;
  return rest;
};
const release = () => {
  globalThis.window = { location: { href: 'https://jiuquest.com/', search: '' }, history: { state: null, replaceState() {} } };
  globalThis.__componentEnv = { DEV: false, VITE_COMBAT_ENGINE: 'unity' };
};

test('GrapplingStage plays the greeting in the stance loop\'s place, on the loop\'s view, and hands back to the loop', async (t) => {
  useGlobals(t, { window: undefined, __hookRunner: undefined, __published: undefined, __componentEnv: undefined });
  const { default: GrapplingStage } = await loadGrapplingStage();
  release();
  globalThis.__published = [...STANCE_VIEWS, ...GREETING_VIEWS];
  const runner = globalThis.__hookRunner = createHookRunner();
  const told = [];
  const onMomentDone = (...args) => told.push({ args, whileRendering: runner.rendering });
  const clips = (tree) => { const found = []; const walk = (node) => { if (Array.isArray(node)) node.forEach(walk); else if (node && typeof node === 'object') { if (named('UnrealClipStage')(node)) found.push(node); walk(node.props?.children); } }; walk(tree); return found; };

  // Before the match starts: the stance loop alone, exactly as before moments.
  let tree = runner.render(GrapplingStage, idleProps({ onMomentDone }));
  let [stance, ...more] = clips(tree);
  assert.deepEqual([stance.props.key, stance.props.kind, stance.props.moveId, stance.props.performerSide, stance.props.moveLabel, stance.props.camera, more.length], ['stance', undefined, 'standing_stance', 'fighter', 'Standing stance', null, 0]);
  assert.deepEqual(told, []);

  // The match starts on the feet: the greeting takes the loop's place.
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  let [moment, ...rest] = clips(tree);
  assert.equal(rest.length, 0, 'one stage is drawn');
  assert.deepEqual([moment.props.key, moment.props.kind, moment.props.moveId, moment.props.moveLabel, moment.props.holdLastFrame, moment.props.camera], ['moment:match_greeting:', 'moment', 'match_greeting', 'Match greeting', false, 'side']);
  assert.deepEqual([moment.props.fighter, moment.props.opponent, moment.props.onDone], [ATHLETES.fighter, ATHLETES.opponent, onMomentDone]);
  assert.equal(moment.props.backdrop, undefined, 'the opening never uses a stock poster');
  // What it hands back to is the stance loop, which hands on to the engine stage as it always did.
  assert.deepEqual([moment.props.fallback.props.key, moment.props.fallback.props.moveId], ['stance', 'standing_stance']);
  assert.equal(moment.props.fallback.props.fallback, PICTURE, 'a failed personal loop restores the saved position picture');
  assert.deepEqual(told, [], 'a moment that shows is not over');

  // It is over (the clip stage says so through onDone; the Arena then stops asking): the loop is back.
  tree = runner.render(GrapplingStage, idleProps({ onMomentDone }));
  [stance, ...more] = clips(tree);
  assert.deepEqual([stance.props.key, stance.props.moveId, more.length], ['stance', 'standing_stance', 0]);
  assert.deepEqual(told, []);

  // The view chosen for the loop is the view the greeting opens on, and the loop comes back on it.
  stance.props.onCameraChange('front');
  tree = runner.render(GrapplingStage, idleProps({ onMomentDone }));
  assert.equal(clips(tree)[0].props.camera, 'front');
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  [moment] = clips(tree);
  assert.deepEqual([moment.props.kind, moment.props.camera, moment.props.fallback.props.camera], ['moment', 'front', 'front']);
  // The still behind it is the loop's in that view: the picture that was on screen.
  assert.equal(moment.props.backdrop, undefined);
  tree = runner.render(GrapplingStage, idleProps({ onMomentDone }));
  assert.deepEqual([clips(tree)[0].props.key, clips(tree)[0].props.camera], ['stance', 'front']);
  // A greeting with a side view only is not shown over the loop's front view: from the front loop
  // to the side and back, the camera would flip twice. The loop stays exactly as it was, and the
  // Arena is told once, so it stops asking.
  globalThis.__published = [...STANCE_VIEWS, 'match_greeting/fighter-side'];
  const onTheFront = clips(runner.render(GrapplingStage, idleProps({ onMomentDone })))[0];
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  [stance, ...more] = clips(tree);
  assert.deepEqual([stance.props.key, stance.props.kind, stance.props.camera, more.length], ['stance', undefined, 'front', 0]);
  assert.deepEqual(stance.props, onTheFront.props, 'the front loop with exactly the props it had');
  assert.deepEqual(told, [{ args: ['match_greeting'], whileRendering: false }]);
  told.length = 0;
  // A loop of the player's own stance is not the loop the greeting was rendered for: into the
  // greeting and out of it the white athlete would snap from his stance into the crouch and back.
  // No greeting over it either, in whatever view it shows (the karate loop has a side view only,
  // so it shows from the side whatever view was chosen for another loop before).
  globalThis.__published = [...STANCE_VIEWS, 'stance_karate/fighter-side', ...GREETING_VIEWS];
  const karate = idleProps({ fighter: { name: 'Clipper', stance: 'karate stance' }, onMomentDone });
  const karateLoop = clips(runner.render(GrapplingStage, karate))[0];
  tree = runner.render(GrapplingStage, { ...karate, momentId: 'match_greeting' });
  [stance, ...more] = clips(tree);
  assert.deepEqual([stance.props.key, stance.props.kind, stance.props.moveId, more.length], ['stance', undefined, 'stance_karate', 0]);
  assert.deepEqual(stance.props, karateLoop.props, 'the karate loop with exactly the props it had');
  assert.deepEqual(told, [{ args: ['match_greeting'], whileRendering: false }]);
  told.length = 0;
  // The choice itself is kept: back on the standard loop, which has a front view, and with a
  // greeting that has one too, the greeting opens on the front again, over the front still.
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  [moment] = clips(tree);
  assert.deepEqual([moment.props.kind, moment.props.fallback.props.moveId, moment.props.camera, moment.props.backdrop], ['moment', 'standing_stance', 'front', undefined]);
  assert.deepEqual(told, []);
  // A greeting published with its front view alone is not shown, also to someone whose loop is on
  // the front view: a moment needs its side view. The loop stays, and the Arena is told once.
  globalThis.__published = [...STANCE_VIEWS, 'match_greeting/fighter-front'];
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  [stance, ...more] = clips(tree);
  assert.deepEqual([stance.props.key, stance.props.kind, stance.props.camera, more.length], ['stance', undefined, 'front', 0]);
  assert.deepEqual(told, [{ args: ['match_greeting'], whileRendering: false }]);
  told.length = 0;
  runner.render(GrapplingStage, idleProps({ onMomentDone }));
  globalThis.__published = [...STANCE_VIEWS, 'match_greeting/fighter-side'];
  // Once another picture has shown, the choice is forgotten, as it always was.
  tree = runner.render(GrapplingStage, finishedProps({ clipMoveId: null, clipPerformerSide: undefined, onMomentDone }));
  assert.equal(clips(tree).length, 0);
  tree = runner.render(GrapplingStage, idleProps({ onMomentDone }));
  assert.deepEqual([clips(tree)[0].props.key, clips(tree)[0].props.camera], ['stance', null]);
  assert.deepEqual(told, []);
});

test('GrapplingStage holds the stance loop\'s Play and Pause beside its view, so a loop the player paused is still paused after the greeting', async (t) => {
  useGlobals(t, { window: undefined, __hookRunner: undefined, __published: undefined, __componentEnv: undefined });
  const { default: GrapplingStage } = await loadGrapplingStage();
  release();
  globalThis.__published = [...STANCE_VIEWS, 'stance_sambo/fighter-side', ...GREETING_VIEWS];
  const runner = globalThis.__hookRunner = createHookRunner();
  const told = [];
  const onMomentDone = (...args) => told.push({ args, whileRendering: runner.rendering });
  const loop = (tree) => findElement(tree, (node) => node.props?.key === 'stance');
  const momentOf = (tree) => findElement(tree, (node) => node.props?.kind === 'moment');

  // The loop is handed what was chosen (nothing yet: it decides for itself) and a way to say what is.
  let stance = loop(runner.render(GrapplingStage, idleProps({ onMomentDone })));
  assert.deepEqual([stance.props.wantsPlay, typeof stance.props.onWantsPlayChange], [null, 'function']);

  // The player pauses the loop, then starts a match on the feet. The greeting plays as for any
  // start on the feet (a pause on the loop is not a request for reduced motion), and the loop it
  // hands back to is the paused one.
  stance.props.onWantsPlayChange(false);
  assert.equal(loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.wantsPlay, false);
  let tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  assert.deepEqual([momentOf(tree)?.props.moveId, momentOf(tree)?.props.fallback.props.key, momentOf(tree)?.props.fallback.props.wantsPlay], ['match_greeting', 'stance', false]);
  // The greeting is over (the Arena stops asking): the loop is back, still paused. Before the
  // pause was kept here, the loop that came back was a new one that played by itself.
  tree = runner.render(GrapplingStage, idleProps({ onMomentDone }));
  stance = loop(tree);
  assert.deepEqual([stance.props.moveId, stance.props.wantsPlay, momentOf(tree)], ['standing_stance', false, null]);
  // A new starting stance is the same loop stage: the pause holds, as it always did.
  const sambo = loop(runner.render(GrapplingStage, idleProps({ fighter: { name: 'Clipper', stance: 'sambo crouch' }, onMomentDone })));
  assert.deepEqual([sambo.props.moveId, sambo.props.wantsPlay], ['stance_sambo', false]);
  // And it holds through the next greeting (Restart match), also one cut short by choosing a technique.
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  assert.equal(momentOf(tree)?.props.fallback.props.wantsPlay, false);
  assert.equal(loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.wantsPlay, false);

  // The player presses Play: the loop that comes back after the next greeting is playing.
  loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.onWantsPlayChange(true);
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  assert.deepEqual([momentOf(tree)?.props.moveId, momentOf(tree)?.props.fallback.props.wantsPlay], ['match_greeting', true]);
  assert.equal(loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.wantsPlay, true);

  // Once another picture has shown, a pause is forgotten with the view, as it always was:
  // the next loop decides for itself again.
  loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.onWantsPlayChange(false);
  assert.equal(loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.wantsPlay, false);
  assert.equal(loop(runner.render(GrapplingStage, finishedProps({ clipMoveId: null, clipPerformerSide: undefined, onMomentDone }))), null);
  tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting', onMomentDone }));
  assert.deepEqual([momentOf(tree)?.props.moveId, momentOf(tree)?.props.fallback.props.wantsPlay], ['match_greeting', null]);
  assert.equal(loop(runner.render(GrapplingStage, idleProps({ onMomentDone }))).props.wantsPlay, null);
  // Every greeting here could be shown, so the Arena was never told that one could not.
  assert.deepEqual(told, []);
});

test('GrapplingStage hands the greeting\'s last frame to the stance loop that follows when the greeting ends on that loop\'s first frame, for one render, and to no other loop', async (t) => {
  useGlobals(t, { window: undefined, __hookRunner: undefined, __published: undefined, __componentEnv: undefined });
  const { default: GrapplingStage } = await loadGrapplingStage();
  release();
  const runner = globalThis.__hookRunner = createHookRunner();
  const told = [];
  const onMomentDone = (...args) => told.push(args);
  const loop = (tree) => findElement(tree, (node) => node.props?.key === 'stance');
  const momentOf = (tree) => findElement(tree, (node) => node.props?.kind === 'moment');
  // Each pass of one render, in order: the first is what React commits, the ones after follow its effects.
  const passes = [];
  const render = (props) => { passes.length = 0; runner.render((given) => { const tree = GrapplingStage(given); passes.push(tree); return tree; }, props); return passes.at(-1); };
  const still = Object.freeze({ what: 'the greeting\'s last frame' });

  // The standard loop, on the side, and a greeting with a side view: the greeting is rendered to
  // end on that loop's first frame, so it is asked for its last frame.
  globalThis.__published = [...STANCE_VIEWS, 'match_greeting/fighter-side'];
  let tree = render(idleProps({ onMomentDone }));
  assert.equal(loop(tree).props.opening, null, 'a loop with nothing to take');
  tree = render(idleProps({ momentId: 'match_greeting', onMomentDone }));
  let moment = momentOf(tree);
  assert.deepEqual([moment.props.camera, typeof moment.props.onLastFrame, moment.props.onDone], ['side', 'function', onMomentDone]);
  assert.equal(moment.props.fallback.props.opening, null, 'the loop under a greeting that has not ended has nothing to take');
  // It plays to its end: it hands its last frame on, then says it is over, and the Arena stops
  // asking for it, all in one step. The loop that mounts in its place is given the still...
  moment.props.onLastFrame(still);
  tree = render(idleProps({ onMomentDone }));
  assert.equal(momentOf(passes[0]), null);
  assert.deepEqual([loop(passes[0]).props.moveId, loop(passes[0]).props.camera, loop(passes[0]).props.opening], ['standing_stance', null, still]);
  // ...for that render alone, so no later loop is: the still is not kept here.
  assert.deepEqual([passes.length, loop(tree).props.opening], [2, null]);
  assert.equal(loop(render(idleProps({ onMomentDone }))).props.opening, null);
  // A greeting that is skipped or gives way early hands nothing on, so the loop after it opens on its poster.
  tree = render(idleProps({ momentId: 'match_greeting', onMomentDone }));
  assert.equal(typeof momentOf(tree).props.onLastFrame, 'function');
  tree = render(idleProps({ onMomentDone }));
  assert.equal(loop(tree).props.opening, null);
  assert.ok(passes.every((pass) => loop(pass).props.opening === null));
  // Front chosen for the loop, and a greeting with a front view as well: the front greeting ends on
  // the front loop's first frame.
  loop(tree).props.onCameraChange('front');
  globalThis.__published = [...STANCE_VIEWS, ...GREETING_VIEWS];
  moment = momentOf(render(idleProps({ momentId: 'match_greeting', onMomentDone })));
  assert.deepEqual([moment.props.camera, typeof moment.props.onLastFrame], ['front', 'function']);
  moment.props.onLastFrame(still);
  render(idleProps({ onMomentDone }));
  assert.deepEqual([loop(passes[0]).props.camera, loop(passes[0]).props.opening], ['front', still]);

  // Over every other loop there is no greeting at all (see the next test), so no other loop is ever
  // handed the greeting's last frame: each stays as it was, and the Arena is told the greeting is over.
  const others = {
    'the loop shows its front view and the greeting has a side view only': { published: [...STANCE_VIEWS, 'match_greeting/fighter-side'], props: {} },
    'the player\'s own stance has a loop of its own': { published: [...STANCE_VIEWS, 'stance_karate/fighter-side', ...GREETING_VIEWS], props: { fighter: { name: 'Clipper', stance: 'karate stance' } } },
    'the rival\'s stance has a loop of its own': { published: [...STANCE_VIEWS, 'stance_sambo/opponent-side', ...GREETING_VIEWS], props: { opponent: { name: 'Luana Rocha', stance: 'sambo crouch' } } },
  };
  for (const [name, { published: list, props }] of Object.entries(others)) {
    globalThis.__published = list;
    render(idleProps({ onMomentDone, ...props }));
    tree = render(idleProps({ momentId: 'match_greeting', onMomentDone, ...props }));
    assert.deepEqual([momentOf(tree), loop(tree)?.props.opening, told], [null, null, [['match_greeting']]], name);
    told.length = 0;
  }
  // The end of a match holds its last frame on its own picture and hands nothing on.
  for (const momentId of ['match_win', 'match_loss']) {
    globalThis.__published = [...STANCE_VIEWS, `${momentId}/fighter-side`];
    moment = momentOf(render(finishedProps({ clipMoveId: null, clipPerformerSide: undefined, momentId, onMomentDone })));
    assert.deepEqual([moment.props.moveId, moment.props.holdLastFrame, moment.props.onLastFrame], [momentId, true, undefined]);
  }
  assert.deepEqual(told, []);
});

test('GrapplingStage shows no greeting where it cannot or should not play, keeps the stance loop mounted, and says so once', async (t) => {
  useGlobals(t, { window: undefined, __hookRunner: undefined, __published: undefined, __componentEnv: undefined });
  const { default: GrapplingStage } = await loadGrapplingStage();
  const cases = {
    'no greeting is published': { published: STANCE_VIEWS, shows: 'stance' },
    'only a rival\'s take is published': { published: [...STANCE_VIEWS, 'match_greeting/opponent-side', 'match_greeting/opponent-front'], shows: 'stance' },
    'another moment is published': { published: [...STANCE_VIEWS, 'match_win/fighter-side', 'match_loss/fighter-side'], shows: 'stance' },
    'the person asks for reduced motion': { published: [...STANCE_VIEWS, ...GREETING_VIEWS], reduce: true, shows: 'stance' },
    'the athletes are not on their feet': { published: [...STANCE_VIEWS, ...GREETING_VIEWS], props: finishedProps({ clipMoveId: null, clipPerformerSide: undefined }), shows: 'UnityGrapplingStage' },
    'the stance loop itself is not published': { published: GREETING_VIEWS, shows: 'UnityGrapplingStage' },
    'the local live preview draws the stance': { published: [...STANCE_VIEWS, ...GREETING_VIEWS], env: { DEV: true }, href: 'http://127.0.0.1:5178/?engine=unreal', shows: 'UnrealGrapplingStage' },
    // The greeting is rendered to rise out of the standard loop and settle back into its first
    // frame, in one view. Over any other loop the cuts into it and out of it would show: an athlete
    // snapping between two stances, or the camera flipping to the side and back.
    'the loop shows its front view and the greeting has a side view only': { published: [...STANCE_VIEWS, 'match_greeting/fighter-side'], camera: 'front', shows: 'stance' },
    'the player\'s own stance has a loop of its own': { published: [...STANCE_VIEWS, 'stance_karate/fighter-side', ...GREETING_VIEWS], props: idleProps({ fighter: { name: 'Clipper', stance: 'karate stance' } }), shows: 'stance' },
    'the player\'s own stance has a loop of its own, seen from the front as the greeting can be': { published: [...STANCE_VIEWS, 'stance_sambo/fighter-side', 'stance_sambo/fighter-front', ...GREETING_VIEWS], props: idleProps({ fighter: { name: 'Clipper', stance: 'sambo crouch' } }), camera: 'front', shows: 'stance' },
    'the rival\'s stance has a loop of its own': { published: [...STANCE_VIEWS, 'stance_sambo/opponent-side', ...GREETING_VIEWS], props: idleProps({ opponent: { name: 'Luana Rocha', stance: 'sambo crouch' } }), shows: 'stance' },
  };
  for (const [name, { published: list, reduce = false, props = idleProps(), camera, env, href, shows }] of Object.entries(cases)) {
    release();
    if (href) { const url = new URL(href); globalThis.window.location = { href: url.href, search: url.search }; }
    if (env) globalThis.__componentEnv = env;
    if (reduce) globalThis.window.matchMedia = motionWindow(true).window.matchMedia;
    globalThis.__published = list;
    const runner = globalThis.__hookRunner = createHookRunner();
    const told = [];
    const onMomentDone = (...args) => told.push({ args, whileRendering: runner.rendering });
    // The view the player chose for the stance loop, where the case has one.
    if (camera) {
      findElement(runner.render(GrapplingStage, { ...props, onMomentDone }), (node) => node.props?.key === 'stance').props.onCameraChange(camera);
      assert.equal(findElement(runner.render(GrapplingStage, { ...props, onMomentDone }), (node) => node.props?.key === 'stance').props.camera, camera, name);
    }
    // Without the greeting asked for, and with it: the same picture.
    const before = runner.render(GrapplingStage, { ...props, onMomentDone });
    assert.deepEqual(told, [], name);
    const tree = runner.render(GrapplingStage, { ...props, momentId: 'match_greeting', onMomentDone });
    assert.equal(findElement(tree, (node) => node.props?.kind === 'moment'), null, `${name}: no moment stage`);
    const shown = (root) => (shows === 'stance' ? findElement(root, (node) => node.props?.key === 'stance') : findElement(root, named(shows)));
    assert.ok(shown(tree), `${name}: ${shows} shows`);
    assert.deepEqual(shown(tree).props, shown(before).props, `${name}: with exactly the props it had`);
    // The Arena is told after the render, once, so it stops asking.
    assert.deepEqual(told, [{ args: ['match_greeting'], whileRendering: false }], name);
    runner.render(GrapplingStage, { ...props, momentId: 'match_greeting', onMomentDone });
    assert.equal(told.length, 1, name);
    // Asking for no moment says nothing.
    runner.render(GrapplingStage, { ...props, onMomentDone });
    assert.equal(told.length, 1, name);
  }
  // A greeting that shows under ?engine=snapshot and ?engine=unity too: they turn technique clips off, not the stance loop.
  for (const search of ['?engine=snapshot', '?engine=unity']) {
    release();
    globalThis.window.location = { href: `https://jiuquest.com/${search}`, search };
    globalThis.__published = [...STANCE_VIEWS, ...GREETING_VIEWS];
    const runner = globalThis.__hookRunner = createHookRunner();
    const tree = runner.render(GrapplingStage, idleProps({ momentId: 'match_greeting' }));
    assert.equal(findElement(tree, (node) => node.props?.kind === 'moment')?.props.moveId, 'match_greeting', search);
  }
});

test('GrapplingStage shows the end of a finished match over the final exchange, holding its last frame, and the final exchange is untouched under it', async (t) => {
  useGlobals(t, { window: undefined, __hookRunner: undefined, __published: undefined, __componentEnv: undefined });
  const { default: GrapplingStage } = await loadGrapplingStage();
  const DOUBLE_LEG = ['double_leg/fighter-side', 'double_leg/fighter-front', 'double_leg/opponent-side', 'double_leg/opponent-front'];
  const visits = {
    'release default': { env: { DEV: false, VITE_COMBAT_ENGINE: 'unity' }, href: 'https://jiuquest.com/', stage: 'UnityGrapplingStage', clips: true, moments: true },
    'no engine configured': { env: { DEV: false }, href: 'https://jiuquest.com/', stage: 'the position picture', clips: true, moments: true },
    'release ?engine=snapshot': { env: { DEV: false, VITE_COMBAT_ENGINE: 'unity' }, href: 'https://jiuquest.com/?engine=snapshot', stage: 'the position picture', clips: false, moments: true },
    'local live preview': { env: { DEV: true }, href: 'http://127.0.0.1:5178/?engine=unreal', stage: 'UnrealGrapplingStage', clips: false, moments: false },
  };
  for (const [visitName, visit] of Object.entries(visits)) {
    for (const [momentId, title] of [['match_win', 'Match won'], ['match_loss', 'Match lost']]) {
      for (const technique of [true, false]) {
        const label = `${visitName}, ${momentId}, ${technique ? 'the final exchange has a technique clip' : 'no technique clip'}`;
        const url = new URL(visit.href);
        globalThis.window = { location: { href: url.href, search: url.search }, history: { state: null, replaceState() {} } };
        globalThis.__componentEnv = visit.env;
        globalThis.__published = [...STANCE_VIEWS, `${momentId}/fighter-side`, `${momentId}/fighter-front`, ...(technique ? DOUBLE_LEG : [])];
        const runner = globalThis.__hookRunner = createHookRunner();
        const told = [];
        const onMomentDone = (...args) => told.push({ args, whileRendering: runner.rendering });
        // "Final exchange": what a finished match shows without a moment.
        const exchange = runner.render(GrapplingStage, finishedProps({ onMomentDone }));
        const usualClip = findElement(exchange, named('UnrealClipStage'));
        assert.equal(usualClip?.props.kind, technique && visit.clips ? 'technique' : undefined, label);
        const stage = (root) => (visit.stage === 'the position picture' ? PICTURE : findElement(root, named(visit.stage)));
        assert.deepEqual(told, [], label);

        // "Match result": the moment, over that same picture.
        const result = runner.render(GrapplingStage, finishedProps({ momentId, onMomentDone }));
        const moment = findElement(result, (node) => node.props?.kind === 'moment');
        if (!visit.moments) {
          assert.equal(moment, null, `${label}: never over the local live preview`);
          assert.deepEqual(stage(result).props, stage(exchange).props, label);
          assert.deepEqual(told, [{ args: [momentId], whileRendering: false }], label);
          continue;
        }
        assert.deepEqual([moment.props.key, moment.props.moveId, moment.props.moveLabel, moment.props.holdLastFrame, moment.props.camera, moment.props.backdrop, moment.props.onDone], [`moment:${momentId}:double-leg-takedown-8-1`, momentId, title, true, undefined, undefined, onMomentDone], label);
        // One stage is drawn, and the final exchange waits under it exactly as it would show.
        assert.equal(findElement(result, (node) => node !== moment && named('UnrealClipStage')(node) && node.props.kind !== 'moment'), null, label);
        const under = moment.props.fallback;
        if (usualClip) {
          assert.deepEqual({ ...under.props, fallback: undefined }, { ...usualClip.props, fallback: undefined }, label);
          if (stage(under.props.fallback) !== PICTURE) assert.deepEqual(stage(under.props.fallback).props, engineProps(finishedProps()), label);
        } else if (visit.stage === 'the position picture') {
          assert.equal(under, PICTURE, label);
        } else {
          assert.deepEqual([under.type.name, under.props], [visit.stage, engineProps(finishedProps())], `${label}: the engine stage gets the props it always got`);
        }
        assert.deepEqual(told, [], label);
        // Back to "Final exchange": the same tree as before the moment was asked for.
        const again = runner.render(GrapplingStage, finishedProps({ onMomentDone }));
        assert.equal(findElement(again, (node) => node.props?.kind === 'moment'), null, label);
        assert.deepEqual(findElement(again, named('UnrealClipStage'))?.props.kind, usualClip?.props.kind, label);
      }
    }
  }
  // An end-of-match moment is not shown over an unsettled standing position, an unpublished one is
  // not shown at all, and an id that is no moment is refused. Each is said once.
  release();
  for (const [name, props, list] of [
    ['asked for while the stance loop shows', idleProps({ momentId: 'match_win' }), [...STANCE_VIEWS, 'match_win/fighter-side']],
    ['not published', finishedProps({ momentId: 'match_loss' }), [...STANCE_VIEWS, 'match_win/fighter-side']],
    ['only its front view is published', finishedProps({ momentId: 'match_win' }), [...STANCE_VIEWS, 'match_win/fighter-front']],
    ['not a moment', finishedProps({ momentId: 'double_leg' }), [...STANCE_VIEWS, 'double_leg/fighter-side', 'double_leg/opponent-side']],
  ]) {
    globalThis.__published = list;
    const runner = globalThis.__hookRunner = createHookRunner();
    const told = [];
    const tree = runner.render(GrapplingStage, { ...props, onMomentDone: (...args) => told.push(args) });
    assert.equal(findElement(tree, (node) => node.props?.kind === 'moment'), null, name);
    assert.deepEqual(told, [[props.momentId]], name);
  }
});

test('GrapplingStage draws a match moment by these lines, and Training asks for none', () => {
  const stage = source('src/components/GrapplingStage.jsx');
  assert.match(stage, /import \{ MATCH_GREETING, MATCH_MOMENT_TITLES, findMatchMoment, isMatchMoment, prefersReducedMotion \} from '\.\.\/unreal\/matchMoments\.js';/);
  // The greeting only where the stance loop would show and motion is allowed; the end of a match
  // only once the athletes have settled. A loop the player paused is greeted like any other.
  assert.match(stage, /const greeting = momentId === MATCH_GREETING;/);
  assert.match(stage, /const momentFits = isMatchMoment\(momentId\) && engine !== 'unreal' && \(greeting \? Boolean\(idleClip\) && !prefersReducedMotion\(\) : !idleStanding\);/);
  // The view the loop is showing is worked out once: the chosen view where this loop has it, else
  // its side view. The greeting opens on that view, and the end of a match on its own.
  assert.match(stage, /const loopView = idleClip \? arenaPlaybackClip\(\(stanceCamera && findUnrealClip\(idle\.moveId, idle\.performerSide, stanceCamera\)\) \|\| idleClip\) : null;/);
  assert.match(stage, /const published = momentFits \? findMatchMoment\(momentId, greeting \? loopView\.camera : undefined\) : null;/);
  assert.equal(stage.match(/\bstanceCamera\b/g).length, 5, 'declared, tested for the reset, read twice for the loop\'s view and handed to the loop: the greeting never reads the choice itself');
  // The greeting shows only where it ends on the first frame of the loop that follows: over the
  // standard loop of the greeting's own athlete, in the greeting's own view. Anywhere else there is
  // no greeting at all (the end of a match is not a greeting, and shows wherever it is published).
  assert.match(stage, /const endsOnLoop = greeting && Boolean\(published\) && idle\.moveId === IDLE_CLIP\.moveId && idle\.performerSide === published\.performerSide && loopView\.camera === published\.camera;\r?\n {2}const moment = greeting && !endsOnLoop \? null : published;\r?\n/);
  // The greeting passes; the end of a match holds its last frame. Only the greeting gets a still
  // behind it: the stance loop's poster, in the view the loop is showing. The greeting, which
  // shows only where it ends on the loop that follows, is asked for its last frame.
  assert.match(stage, /kind="moment" moveId=\{moment\.moveId\} moveLabel=\{MATCH_MOMENT_TITLES\[moment\.moveId\]\} holdLastFrame=\{!greeting\} camera=\{greeting \? moment\.camera : undefined\} onWantsPlayChange=\{greeting \? setStancePlays : undefined\} fighterBelt=\{props\.fighterBelt\} opponentBelt=\{props\.opponentBelt\} fighter=\{props\.fighter\} opponent=\{props\.opponent\} onDone=\{onMomentDone\} onLastFrame=\{endsOnLoop \? setHandover : undefined\} fallback=\{usual\} \/>/);
  // That frame is handed to the loop that mounts in the greeting's place, and held here for that render only.
  assert.match(stage, /const \[handover, setHandover\] = useState\(null\);\r?\n {2}useEffect\(\(\) => \{\r?\n {4}if \(handover !== null\) setHandover\(null\);\r?\n {2}\}, \[handover\]\);/);
  assert.equal(stage.match(/\bhandover\b/g).length, 4, 'declared, forgotten by that effect (read twice there), and handed to the stance loop alone');
  const personal = source('src/components/PersonalizedStance.jsx');
  assert.match(personal, /const cover = firstFrame\.current \|\| \(neutralSide && previousNeutralFrame\?\.key === handoffKey && previousNeutralFrame\.image\)/);
  assert.match(personal, /drawImage\(cover, 0, 0, canvas\.width, canvas\.height\)/);
  assert.doesNotMatch(personal, /<video|\.poster\b/);
  // A moment that cannot be shown is reported after the render.
  assert.match(stage, /const momentMissing = Boolean\(momentId\) && !moment;\r?\n {2}useEffect\(\(\) => \{\r?\n {4}if \(momentMissing\) onMomentDone\?\.\(momentId\);\r?\n {2}\}, \[momentMissing, momentId\]\);/);
  // The stance loop's view, and whether it was paused, are kept only while the loop, or the
  // greeting in its place, shows.
  assert.match(stage, /if \(!idleClip && stanceCamera !== null\) setStanceCamera\(null\);\r?\n {2}if \(!idleClip && stancePlays !== null\) setStancePlays\(null\);/);
  assert.match(stage, /<UnrealClipStage key="stance" [^>]* camera=\{stanceCamera\} onCameraChange=\{setStanceCamera\} wantsPlay=\{stancePlays\} onWantsPlayChange=\{setStancePlays\} opening=\{handover\} [^>]*\/>/);
  // Training shows techniques, not matches.
  const training = source('src/App.jsx').split(/\r?\n/).find((line) => line.includes('<GrapplingStage '));
  assert.doesNotMatch(training, /moment/i);
});

// ---- The Arena (src/components/CombatArenaView.jsx), run outside React ----

const loadArena = () => loadComponent('src/components/CombatArenaView.jsx', {
  react: STAND_IN_REACT,
  '../arenaModes.js': repoModule('src/arenaModes.js'),
  '../arena/leaderboardPoints.js': repoModule('src/arena/leaderboardPoints.js'),
  '../arena/matchText.js': repoModule('src/arena/matchText.js'),
  '../arena/attempts.js': repoModule('src/arena/attempts.js'),
  '../arena/positionActions.js': repoModule('src/arena/positionActions.js'),
  '../unreal/studyCast.js': repoModule('src/unreal/studyCast.js'),
  '../leaderboardWeights.js': repoModule('src/leaderboardWeights.js'),
  '../data/rotoEdge.js': repoModule('src/data/rotoEdge.js'),
  'lucide-react': asModule('export const ArrowDown = () => null, ArrowUp = () => null, BookOpen = () => null, Check = () => null, ChevronRight = () => null, Maximize2 = () => null, Minimize2 = () => null, Play = () => null, RotateCcw = () => null, Shield = () => null, Swords = () => null, Trophy = () => null, Volume2 = () => null, VolumeX = () => null;'),
  './TechniqueText.js': asModule('export const TechniqueStep = () => null;'),
  '../data/curriculum.js': repoModule('src/data/curriculum.js'),
  '../arena/outcome.js': repoModule('src/arena/outcome.js'),
  '../unreal/gameplayClips.js': repoModule('src/unreal/gameplayClips.js'),
  './ArenaVictory.jsx': standInComponent('ArenaVictory'),
  './ArenaPointsDialog.jsx': standInComponent('ArenaPointsDialog'),
  './GrapplingSnapshotStage.jsx': standInComponent('GrapplingSnapshotStage'),
  './GrapplingStage.jsx': standInComponent('GrapplingStage'),
  './StancePicker.jsx': standInComponent('StancePicker'),
  './RosterPicker.jsx': standInComponent('RosterPicker'),
  './UnrealAthlete.jsx': standInComponent('UnrealAthlete'),
  '../unity/bridge.js': repoModule('src/unity/bridge.js'),
  '../unreal/matchMoments.js': momentsInThatList,
  '../unreal/stances.js': repoModule('src/unreal/stances.js'),
  '../unreal/techniqueIds.js': repoModule('src/unreal/techniqueIds.js'),
});
const RIVAL = Object.freeze({ id: 'npc-ryu', name: 'Ryu Tanaka', belt: 'white', stripes: 0, giTop: '#112a58', giPants: '#f8fbff', stance: 'karate stance' });

test('standing holds keep the stance and picker while successful strikes play before returning to the stance', async t => {
  useGlobals(t, { window: motionWindow(false).window, document: { activeElement: null, body: null }, __hookRunner: undefined, __published: [] });
  const { default: Arena } = await loadArena();
  const fighter = { name: 'Clipper', belt: 'blue', stance: 'boxer shell' };
  const beltStatus = { belt: 'blue', stripes: 2 };
  const runner = globalThis.__hookRunner = createHookRunner();
  for (const [position, phase, moveId, visible] of [
    ['standing', 'selecting', null, true],
    ['open-guard-bottom', 'result', 'arena-sit-guard', false],
    ['open-guard-bottom', 'selecting', 'arena-sit-guard', false],
    ['standing', 'result', 'arena-stand-up', true],
    ['standing', 'selecting', 'arena-stand-up', true],
    ['standing', 'ordering', 'arena-stand-up', true],
    ['side-bottom', 'result', 'double-leg-takedown', false],
    ['standing', 'result', 'arena-defend', true],
    ['standing', 'result', 'protect-position', true],
    ['standing', 'result', 'basic-kick', false],
    ['standing', 'selecting', 'basic-kick', true],
    ['standing', 'ordering', 'basic-kick', true],
    ['standing', 'result', 'basic-punch', false],
    ['standing', 'result', 'resisted', true],
    ['standing', 'selecting', 'resisted', true],
    ['standing', 'ordering', 'resisted', true],
  ]) {
    const move = allMoves.find(item => item.id === moveId) ?? (moveId === 'resisted' ? null : { id: moveId, type: 'position' });
    const result = moveId ? {
      move, animationSignal: moveId, finished: false, startedFrom: move?.starts?.[0],
      actorIsPlayer: true, animationSucceeded: Boolean(move && move.type !== 'position'),
    } : null;
    const combat = { ...createArenaState(position), npc: RIVAL, active: true, phase, round: 2, result, order: [], log: [] };
    const tree = runner.render(Arena, { fighter, beltStatus, combat, npcs: [RIVAL], unlockedMoves: [],
      canStartMatch: true, onStanceChange() {} });
    const stage = findElement(tree, named('GrapplingStage')).props;
    const picker = findElement(tree, named('StancePicker'));
    const label = [position, phase, moveId].join(' ');
    assert.equal(stage.idleStanding, visible, label);
    assert.equal(Boolean(picker), visible, label);
    if (visible) {
      assert.equal(picker.props.value, fighter.stance, label);
      assert.equal(picker.props.fighter, fighter, label);
      assert.equal(picker.props.rank, beltStatus, label);
    }
  }
});

test('the next selection and order keep the winning position for either performer', async t => {
  useGlobals(t, { window: motionWindow(false).window, document: { activeElement: null, body: null }, __hookRunner: undefined, __published: [] });
  const { default: Arena } = await loadArena();
  const fighter = { name: 'Clipper', belt: 'blue' };
  for (const side of ['fighter', 'opponent']) {
    for (const id of ['hip-toss', 'double-leg-takedown', 'hook-sweep', 'trap-roll-escape', 'side-mount-to-full-mount']) {
      const move = allMoves.find(item => item.id === id);
      const state = createArenaState(move.endsIn, side);
      const result = { move, techniqueName: move.name, startedFrom: move.starts[0], actorIsPlayer: side === 'fighter',
        round: 1, finished: false, animationSucceeded: true, animationSignal: id + side };
      const runner = globalThis.__hookRunner = createHookRunner();
      for (const phase of ['result', 'selecting', 'ordering']) {
        const combat = { ...state, npc: RIVAL, active: true, phase, round: 2, startPosition: move.starts[0], result, order: [], log: [] };
        const tree = runner.render(Arena, { fighter, beltStatus: fighter, combat, npcs: [RIVAL], unlockedMoves: [], fittingMoves: [], canStartMatch: true });
        const stage = findElement(tree, named('GrapplingStage')).props;
        const pin = phase !== 'result' && id === 'hip-toss';
        assert.equal(stage.signal, result.animationSignal);
        assert.equal(stage.idleStanding, false);
        assert.equal(stage.settledPosition, phase === 'result' ? null : getArenaPositionLabel(state));
        assert.equal(stage.clipMoveId, pin ? null : unrealClipMoveId(id));
        assert.equal(stage.clipPerformerSide, side);
        assert.equal(stage.fallback.type.name, 'GrapplingSnapshotStage');
        assert.equal(stage.fallback.props.state, combat, 'the actual position even when no clip loads');
        assert.equal(stage.fallback.props.state.topSide, state.topSide);
        assert.equal(stage.fallback.props.state.controlSide, state.controlSide);
        if (phase === 'ordering') assert.equal(findElement(tree, node => node.props?.['aria-label'] === 'Settled exchange'), null);
      }
    }
  }
});

test('completed films hold the same final frame and skipped films show the destination', async t => {
  useGlobals(t, { window: undefined, document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    __hookRunner: undefined, __clipViews: viewsOf({ double_leg: { fighter: ['film'], opponent: ['film'] } }) });
  const { default: Clip } = await loadClipStage();
  for (const performerSide of ['fighter', 'opponent']) {
    const { type, props } = Clip({ kind: 'technique', moveId: 'double_leg', performerSide, fallback: FALLBACK });
    const settled = { ...props, settledPosition: getArenaPositionLabel(createArenaState('side-top', performerSide)) };
    const runner = globalThis.__hookRunner = createHookRunner();
    const film = videoOf(runner.render(type, props));
    film.props.onEnded();
    for (const phase of ['selecting', 'ordering']) {
      const tree = runner.render(type, settled);
      assert.equal(tree.props['data-ended'], 'true', phase);
      assert.equal(videoOf(tree).props.ref, film.props.ref);
      assert.equal(videoOf(tree).props['aria-label'], settled.settledPosition);
      assert.deepEqual(buttons(tree), [], 'no replay while choosing the next action');
    }
    const skipped = globalThis.__hookRunner = createHookRunner();
    skipped.render(type, props);
    assert.equal(skipped.render(type, settled), FALLBACK);
    const reopened = globalThis.__hookRunner = createHookRunner();
    assert.equal(reopened.render(type, settled), FALLBACK);
  }
});

// The match state App.jsx holds once a match has finished (createCombatState and resolveCombatTurn).
const finishedMatch = (playerWins, animationSignal) => {
  const move = allMoves.find((item) => item.id === (playerWins ? 'guillotine-choke' : 'protect-position'));
  return {
    npc: RIVAL, active: false, phase: 'finished', ...createArenaState('standing'), round: 1, startPosition: 'standing', selectedMoveId: null, order: [], secondsLeft: 10,
    playerExchanges: playerWins ? 1 : 0, npcExchanges: playerWins ? 0 : 1, playerPoints: 0, npcPoints: 0, bestPlayer: null, bestNpc: null,
    result: {
      round: 1, playerWins, actorIsPlayer: playerWins, matchPlayerWins: playerWins, finished: true, outcome: 'submission', techniqueName: move.name,
      headline: `${playerWins ? 'Clipper' : RIVAL.name} wins by submission with ${move.name}`, line: 'The exchange is settled.', move, startedFrom: 'standing', animationSignal, animationSucceeded: true,
    },
    greeting: false, resultView: null, log: [],
  };
};

test('every submission celebrates the winner and only waits on a matching film', async t => {
  useGlobals(t, { window: undefined, document: { activeElement: null, body: null }, __hookRunner: undefined, __published: [] });
  const { default: Arena } = await loadArena();
  const fighter = { name: 'Clipper', belt: 'blue' };
  for (const move of allMoves.filter(item => item.isSubmission)) {
    for (const start of move.starts) for (const playerWins of [true, false]) {
      const winner = playerWins ? fighter : RIVAL;
      const signal = [move.id, start, playerWins].join('-');
      let combat = finishedMatch(playerWins, signal);
      combat.result = { ...combat.result, move, startedFrom: start, techniqueName: move.name,
        winnerName: winner.name, winningTechniqueName: move.name };
      const setCombat = change => { combat = change(combat); };
      const runner = globalThis.__hookRunner = createHookRunner();
      const render = () => runner.render(Arena, { fighter, beltStatus: fighter, combat, setCombat,
        npcs: [RIVAL], unlockedMoves: [], canStartMatch: true });
      const opening = render();
      const film = findElement(opening, named('GrapplingStage'));
      assert.equal(Boolean(film), hasRotoEdgeAnimation(move) && (start === move.starts[0] || start === move.arenaSetupFrom), signal);
      if (film) {
        assert.equal(findElement(opening, named('ArenaVictory')), null);
        film.props.continuity.onFinish();
      }
      const victory = findElement(render(), named('ArenaVictory')).props;
      assert.equal(victory.athlete, winner);
      assert.equal(victory.side, playerWins ? 'fighter' : 'opponent');
      assert.equal(victory.name, winner.name);
      assert.equal(victory.technique, move.name);
      assert.equal(victory.moveId, move.id);
      assert.equal(victory.autoPlay, true);
      if (film) {
        const next = combat = finishedMatch(!playerWins, 'next-match');
        film.props.continuity.onFinish();
        assert.equal(combat, next, 'a late callback cannot replace a newer result');
      }
    }
  }
});

test('the picture chosen for a finished match is kept with the match: it still shows after the player leaves the Arena and comes back', async (t) => {
  useGlobals(t, { window: undefined, document: { activeElement: null, body: null }, __hookRunner: undefined, __published: undefined });
  const { default: CombatArenaView } = await loadArena();
  globalThis.__published = [...STANCE_VIEWS, 'match_win/fighter-side', 'match_win/fighter-front', 'match_loss/fighter-side'];
  // The match lives outside the Arena screen, in App. A screen is one mounting of the Arena over
  // it: leaving the Arena throws the screen and all its own state away, and coming back makes a new one.
  const match = { combat: finishedMatch(true, 'guillotine-choke-1-1') };
  const setCombat = (update) => { match.combat = typeof update === 'function' ? update(match.combat) : update; };
  const openArena = () => {
    const runner = createHookRunner();
    return () => {
      globalThis.__hookRunner = runner;
      return runner.render(CombatArenaView, {
        fighter: { name: 'Clipper', giTop: '#ffffff', giPants: '#ffffff', stance: 'wrestling stance' }, beltStatus: { belt: 'white', stripes: 0 },
        combat: match.combat, setCombat, npcs: [RIVAL], unlockedMoves: [], fittingMoves: [], canStartMatch: true, chooseCombatMove() {}, resolveCombatTurn() {}, startCombat() {}, notify() {}, onTrain() {}, onStanceChange() {},
      });
    };
  };
  const header = (tree) => findElement(tree, (node) => node.props?.className === 'mat-window-header');
  const pressed = (tree) => (header(tree) ? buttons(header(tree)).map((button) => [text(button), button.props['aria-pressed']]) : null);
  const stageOf = (tree) => findElement(tree, named('GrapplingStage'));
  const asked = (tree) => stageOf(tree).props.momentId;
  const press = (tree, label) => buttons(header(tree)).find((button) => text(button) === label).props.onClick();
  const ON_RESULT = [['Match result', true], ['Final exchange', false]];
  const ON_EXCHANGE = [['Match result', false], ['Final exchange', true]];

  // The result arrives. The toggle is there in that very frame, on the match result, and the
  // picture the match opened on is then kept with the match.
  let draw = openArena();
  let tree = draw();
  assert.deepEqual([pressed(tree), asked(tree)], [ON_RESULT, 'match_win']);
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-1', view: 'result' });
  assert.deepEqual([pressed(draw()), asked(draw())], [ON_RESULT, 'match_win']);

  // The player chooses the final exchange.
  press(draw(), 'Final exchange');
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-1', view: 'exchange' });
  tree = draw();
  assert.deepEqual([pressed(tree), asked(tree)], [ON_EXCHANGE, null]);

  // "Open training", then back to the Arena: a new screen over the same match. The choice
  // stands from its first frame, and the match moment is not asked for, so it does not play again.
  draw = openArena();
  tree = draw();
  assert.deepEqual([pressed(tree), asked(tree)], [ON_EXCHANGE, null]);
  assert.deepEqual([pressed(draw()), asked(draw())], [ON_EXCHANGE, null]);
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-1', view: 'exchange' });

  // Chosen back, it is the match result that stands after the next visit.
  press(draw(), 'Match result');
  draw = openArena();
  tree = draw();
  assert.deepEqual([pressed(tree), asked(tree)], [ON_RESULT, 'match_win']);
  // Pressing the choice that already shows changes nothing.
  const kept = match.combat;
  press(draw(), 'Match result');
  assert.equal(match.combat, kept);

  // The stage says the moment cannot be shown: there is nothing to choose, now and after a visit elsewhere.
  stageOf(draw()).props.onMomentDone('match_win');
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-1', view: 'none' });
  for (const screen of [draw, openArena()]) {
    const drawn = screen();
    assert.deepEqual([header(drawn), asked(drawn)], [null, null]);
  }
  assert.equal(match.combat.resultView.view, 'none');
  // Another moment's end, or a greeting's, is not this result's business.
  match.combat = finishedMatch(true, 'guillotine-choke-1-2');
  draw = openArena();
  draw();
  for (const id of ['match_loss', 'match_greeting', 'double_leg', undefined]) stageOf(draw()).props.onMomentDone(id);
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-2', view: 'result' });

  // The stage may say so before the opening picture has been kept (its effect runs before the
  // Arena's). The opening picture, kept afterwards, does not bring the toggle back.
  match.combat = finishedMatch(true, 'guillotine-choke-1-3');
  const early = stageOf(openArena()()).props.onMomentDone;
  match.combat = { ...match.combat, resultView: null };
  early('match_win');
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-3', view: 'none' });
  draw = openArena();
  draw();
  assert.equal(match.combat.resultView.view, 'none');
  assert.equal(header(draw()), null);

  // Reduced motion: a finished match opens on the final exchange, with the toggle there. That is
  // settled once: turning reduced motion off while the result is on screen, or before coming
  // back to it, does not start the clip.
  const motion = motionWindow(true);
  globalThis.window = motion.window;
  match.combat = finishedMatch(false, 'protect-position-8-4');
  draw = openArena();
  tree = draw();
  assert.deepEqual([pressed(tree), asked(tree)], [ON_EXCHANGE, null]);
  assert.deepEqual(match.combat.resultView, { signal: 'protect-position-8-4', view: 'exchange' });
  motion.set(false);
  assert.deepEqual([pressed(draw()), asked(draw())], [ON_EXCHANGE, null]);
  draw = openArena();
  assert.deepEqual([pressed(draw()), asked(draw())], [ON_EXCHANGE, null]);
  // Asked for, it is the loss that shows.
  press(draw(), 'Match result');
  assert.deepEqual([pressed(draw()), asked(draw())], [ON_RESULT, 'match_loss']);
  globalThis.window = undefined;

  // A choice belongs to one result. Whatever was kept for an earlier one, the next finished
  // match opens on its own opening picture.
  match.combat = { ...finishedMatch(true, 'guillotine-choke-1-5'), resultView: { signal: 'protect-position-8-4', view: 'exchange' } };
  draw = openArena();
  tree = draw();
  assert.deepEqual([pressed(tree), asked(tree)], [ON_RESULT, 'match_win']);
  assert.deepEqual(match.combat.resultView, { signal: 'guillotine-choke-1-5', view: 'result' });

  // A new opponent resets the match, and the chosen picture with it.
  press(draw(), 'Final exchange');
  findElement(draw(), named('RosterPicker')).props.onChange(RIVAL.id);
  assert.deepEqual([match.combat.result, match.combat.resultView, match.combat.phase], [null, null, 'idle']);
  tree = draw();
  assert.equal(header(tree), null, 'switching opponents returns to the stance without a view toggle');
  assert.equal(asked(tree), null);

  // No toggle, and nothing kept, for a match whose moment is not published, for one whose front
  // view alone is, and for a settled exchange of a match that is still running.
  for (const [name, combat, list] of [
    ['the moment is not published', finishedMatch(false, 'protect-position-8-6'), [...STANCE_VIEWS, 'match_win/fighter-side']],
    ['only its front view is published', finishedMatch(true, 'guillotine-choke-1-7'), [...STANCE_VIEWS, 'match_win/fighter-front']],
    ['the match is still running', { ...finishedMatch(true, 'guillotine-choke-1-8'), active: true, phase: 'result', result: { ...finishedMatch(true, 'guillotine-choke-1-8').result, finished: false, matchPlayerWins: null } }, [...STANCE_VIEWS, 'match_win/fighter-side']],
  ]) {
    globalThis.__published = list;
    match.combat = combat;
    draw = openArena();
    tree = draw();
    assert.deepEqual([header(tree), asked(tree), match.combat.resultView], [null, null, null], name);
    assert.equal(match.combat, combat, `${name}: the match is left as it is`);
  }
});

test('a restart that greets sends focus the greeting took from the stance loop\'s own controls to the technique heading, and leaves every other focus where it is', async (t) => {
  useGlobals(t, { window: undefined, document: undefined, __hookRunner: undefined, __published: undefined });
  const { default: CombatArenaView } = await loadArena();
  globalThis.__published = [...STANCE_VIEWS, 'match_greeting/fighter-side'];
  // The page, as far as focus goes: the page itself, the stance loop's Pause button (inside the
  // loop's stage), Restart match (outside the mat window) and the technique heading.
  const body = { name: 'the page' };
  const pause = { name: 'the stance loop\'s Pause button' };
  const restartButton = { name: 'Restart match' };
  const heading = { name: 'the technique heading' };
  // A match on the feet while a technique is being chosen, its greeting over (the flag is cleared).
  const choosing = () => ({
    npc: RIVAL, active: true, phase: 'selecting', ...createArenaState('standing'), round: 1, selectedMoveId: null, order: [], secondsLeft: 10,
    playerExchanges: 0, npcExchanges: 0, playerPoints: 0, npcPoints: 0, bestPlayer: null, bestNpc: null, result: null, greeting: false, resultView: null, log: [],
  });
  // The Arena over that match, with focus on `focus`. Restart match is confirmed, as a player would.
  const open = ({ focus, reduce = false }) => {
    globalThis.window = { confirm: () => true, matchMedia: motionWindow(reduce).window.matchMedia };
    globalThis.document = { body, activeElement: focus };
    const page = { combat: choosing(), focused: [], loopShows: true };
    const props = {
      fighter: { name: 'Clipper', giTop: '#ffffff', giPants: '#ffffff', stance: 'wrestling stance' }, beltStatus: { belt: 'white', stripes: 0 },
      setCombat: (update) => { page.combat = typeof update === 'function' ? update(page.combat) : update; },
      npcs: [RIVAL], unlockedMoves: [], fittingMoves: [], canStartMatch: true, chooseCombatMove() {}, resolveCombatTurn() {}, notify() {}, onTrain() {}, onStanceChange() {},
      // As App's startCombat: a new match, and on the feet it asks for the greeting.
      startCombat: npc => { page.combat = { ...choosing(), npc, greeting: true }; },
    };
    const runner = createHookRunner();
    page.draw = () => { globalThis.__hookRunner = runner; return runner.render(CombatArenaView, { ...props, combat: page.combat }); };
    const tree = page.draw();
    // What the page puts in the refs: the mat window, which holds the stance loop's stage while the
    // loop shows, and the technique heading, which takes focus.
    findElement(tree, (node) => node.type === 'div' && String(node.props?.className).startsWith('mat-window')).props.ref.current = {
      querySelector: (selector) => (selector === '.unreal-clip-stage[data-kind="stance"]' && page.loopShows ? { contains: (element) => element === pause } : null),
    };
    findElement(tree, (node) => node.props?.className === 'section-heading' && node.props.tabIndex === -1).props.ref.current = {
      focus: (options) => { page.focused.push(options); globalThis.document.activeElement = heading; },
    };
    page.restart = () => findElement(page.draw(), (node) => node.type === 'button' && node.props.title === 'Restart match').props.onClick();
    return page;
  };

  // Focus on the loop's Pause button, and a press on Restart match that does not move it (Safari).
  // The restart greets: the greeting takes the loop's place, the button goes with it, and the
  // browser leaves focus on the page. It goes to the technique heading, without scrolling.
  {
    const page = open({ focus: pause });
    page.restart();
    assert.deepEqual([page.combat.phase, page.combat.greeting], ['selecting', true], 'the phase stays, and the restart asks for the greeting');
    page.loopShows = false;
    globalThis.document.activeElement = body;
    page.draw();
    assert.deepEqual([page.focused, globalThis.document.activeElement], [[{ preventScroll: true }], heading]);
    // Once: the next render, and the loop coming back after the greeting, leave focus alone.
    page.draw();
    page.combat = { ...page.combat, greeting: false };
    page.loopShows = true;
    page.draw();
    assert.equal(page.focused.length, 1);
  }
  // A press that moved focus to Restart match (most browsers): focus stays there.
  {
    const page = open({ focus: restartButton });
    page.restart();
    page.loopShows = false;
    page.draw();
    assert.deepEqual([page.focused, globalThis.document.activeElement], [[], restartButton]);
  }
  // Focus that was not on the loop's controls is not the greeting's to move, also on the page itself.
  {
    const page = open({ focus: body });
    page.restart();
    page.loopShows = false;
    page.draw();
    assert.deepEqual([page.focused, globalThis.document.activeElement], [[], body]);
  }
  // Reduced motion: no greeting, so the loop stays, and focus on its button stays with it.
  {
    const page = open({ focus: pause, reduce: true });
    page.restart();
    assert.equal(page.combat.greeting, true, 'the flag is set; the stage shows no greeting and says so');
    page.draw();
    assert.deepEqual([page.focused, globalThis.document.activeElement], [[], pause]);
  }
});
