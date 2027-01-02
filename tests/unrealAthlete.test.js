import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  UNREAL_ATHLETE,
  unrealAthleteColors,
  usesUnrealAthlete,
} from '../src/unreal/athlete.js';
import { createFighter, customizationOptions, loadState, saveState } from '../src/storage.js';
import { beltColors } from '../src/data/curriculum.js';
import { resolveCombatRenderer } from '../src/unreal/renderer.js';

const repoFile = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)));
const STORAGE_KEY = 'jiuquest:v1';

// A device with the given saved fighters, or a first visit when none are given.
function onDevice(fighters, run) {
  const original = globalThis.window;
  const values = new Map();
  if (fighters) values.set(STORAGE_KEY, JSON.stringify({ selectedFighterId: fighters[0].id, fighters }));
  globalThis.window = { localStorage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } };
  try { return run(values); } finally {
    if (original === undefined) delete globalThis.window; else globalThis.window = original;
  }
}

test('each published layer is the pinned 900 by 1760 opaque WebP', () => {
  assert.deepEqual(Object.keys(UNREAL_ATHLETE.layers), ['base', 'jacket', 'pants', 'belt']);
  assert.deepEqual(Object.keys(UNREAL_ATHLETE.files), Object.keys(UNREAL_ATHLETE.layers));
  for (const [name, url] of Object.entries(UNREAL_ATHLETE.layers)) {
    assert.equal(url, `/assets/unreal-athlete/athlete-01/front-${name}.webp`);
    const bytes = repoFile(`public${url}`);
    assert.equal(bytes.length, UNREAL_ATHLETE.files[name].bytes, `${name} size`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), UNREAL_ATHLETE.files[name].sha256, `${name} was replaced or re-encoded`);
    assert.equal(bytes.toString('latin1', 0, 4), 'RIFF');
    assert.equal(bytes.toString('latin1', 8, 12), 'WEBP');
    // Plain lossy VP8: no alpha chunk, so black adds nothing when layers are summed.
    assert.equal(bytes.toString('latin1', 12, 16), 'VP8 ', `${name} must stay an opaque VP8 image`);
    assert.deepEqual([...bytes.subarray(23, 26)], [0x9d, 0x01, 0x2a], `${name} frame header`);
    assert.equal(bytes.readUInt16LE(26) & 0x3fff, UNREAL_ATHLETE.width, `${name} width`);
    assert.equal(bytes.readUInt16LE(28) & 0x3fff, UNREAL_ATHLETE.height, `${name} height`);
  }
  assert.throws(() => { UNREAL_ATHLETE.files.base.sha256 = 'changed'; }, TypeError);
  assert.throws(() => { UNREAL_ATHLETE.layers.base = '/elsewhere.webp'; }, TypeError);
});

test('the layer tool and the page pin the same three Unreal renders and the same layer size', () => {
  const tool = repoFile('tools/build_unreal_athlete_layers.py').toString('utf8');
  const pinned = Object.fromEntries([...tool.matchAll(/"([a-z-]+\.png)": "([0-9a-f]{64})"/g)].map((match) => [match[1], match[2]]));
  assert.deepEqual(pinned, { ...UNREAL_ATHLETE.sources });
  assert.deepEqual(Object.keys(pinned), ['gi-white.png', 'gi-black.png', 'belt-white.png']);
  const size = tool.match(/^SIZE = \((\d+), (\d+)\)$/m).slice(1).map(Number);
  assert.deepEqual(size, [UNREAL_ATHLETE.width, UNREAL_ATHLETE.height]);
  // The crop taken from the render has the proportions of the published layer.
  const crop = tool.match(/^CROP = \((\d+), (\d+), (\d+), (\d+)\)$/m).slice(1).map(Number);
  assert.ok(Math.abs((crop[2] / crop[3]) / (size[0] / size[1]) - 1) < 0.001);
  // The round portrait square has to sit inside the layer.
  const { left, top, size: square } = UNREAL_ATHLETE.portrait;
  assert.ok(left >= 0 && top >= 0 && left + square <= UNREAL_ATHLETE.width && top + square <= UNREAL_ATHLETE.height);
});

test('the portrait rule in the stylesheet matches the portrait square', () => {
  const css = repoFile('src/components/UnrealAthlete.css').toString('utf8');
  const { left, top, size } = UNREAL_ATHLETE.portrait;
  assert.equal(top, 0, 'keep the crown in frame');
  assert.ok(size >= 300, 'include the chin and collar even with a beard');
  const rule = css.match(/\.mini-portrait \.unreal-athlete \{([^}]+)\}/)[1];
  const percent = (property) => Number(rule.match(new RegExp(`${property}:\\s*(-?[\\d.]+)%`))[1]);
  // The figure is scaled so the square fills the circle; offsets are in circle widths.
  assert.ok(Math.abs(percent('width') - (UNREAL_ATHLETE.width / size) * 100) < 0.01);
  assert.ok(Math.abs(percent('left') + (left / size) * 100) < 0.01);
  assert.ok(Math.abs(percent('top') + (top / size) * 100) < 0.01);
});

test('creation always selects Unreal, including stale and invalid look overrides', () => {
  for (const look of ['unreal', 'classic', undefined, null, '', 'Unreal', 'CLASSIC', 'unity', 3, {}, ['unreal']]) {
    assert.equal(createFighter({ look }).look, 'unreal');
  }
});

test('only six-digit hex colors reach the athlete', () => {
  assert.deepEqual(unrealAthleteColors({ giTop: '#112A58', giPants: '#151922' }, '#2563EB'), { jacket: '#112a58', pants: '#151922', belt: '#2563eb' });
  const white = { jacket: '#f8fbff', pants: '#f8fbff', belt: '#f8fbff' };
  assert.deepEqual(unrealAthleteColors(null, undefined), white);
  assert.deepEqual(unrealAthleteColors({}, ''), white);
  for (const bad of ['red', '#fff', '#12345', '#1234567', 'url(https://invalid.test/x)', '#12345g', 'rgb(1,2,3)', ' #112a58', 7, {}, ['#112a58']]) {
    assert.deepEqual(unrealAthleteColors({ giTop: bad, giPants: bad }, bad), white, String(bad));
  }
  // Every color the game offers is accepted as chosen.
  for (const color of customizationOptions.giColors) assert.equal(unrealAthleteColors({ giTop: color }).jacket, color.toLowerCase());
  for (const [belt, color] of Object.entries(beltColors)) assert.equal(unrealAthleteColors({}, color).belt, color.toLowerCase(), belt);
});

test('the entire first-visit roster uses Unreal athletes', () => {
  onDevice(null, () => {
    const { fighters, npcs } = loadState();
    assert.ok([...fighters, ...npcs].every(usesUnrealAthlete));
    assert.deepEqual(npcs.map(npc => npc.athleteFace), ['original', 'tuya', 'original']);
    assert.equal(npcs[0].athleteSkinTone, null);
  });
});

test('old and Classic saves upgrade to Unreal once without changing rank, gear, records or selection', () => {
  const legacy = {
    id: 'designed', name: 'Designed', gender: 'girl', hairStyle: 'braided top', skinTone: '#a86b4d',
    hairColor: '#3b251b', emblem: 'lion', giTop: '#1d7d68', giPants: '#151922', stance: 'karate stance',
    progress: { 'double-leg-takedown': 7 }, matches: 21, wins: 17, losses: 4,
  };
  const rival = {
    id: 'rival', name: 'Rival', look: 'classic', athleteFace: 'vivian', athleteHair: 'curly-bob',
    gender: 'boy', hairStyle: 'bald', hairColor: '#d7c09a', classicFacialHair: 'goatee', belt: 'purple', stripes: 3,
  };
  onDevice(null, values => {
    values.set(STORAGE_KEY, JSON.stringify({
      selectedFighterId: legacy.id, selectedOpponentId: rival.id, gusStarterApplied: true,
      fighters: [legacy, { ...rival, id: 'classic-player' }],
      npcs: [{ ...legacy, id: 'other' }, rival],
    }));
    const state = loadState();
    assert.ok([...state.fighters, ...state.npcs].every(usesUnrealAthlete));
    assert.deepEqual([state.selectedFighterId, state.selectedOpponentId], [legacy.id, rival.id]);
    for (const athlete of [state.fighters[0], state.npcs[0]]) {
      assert.deepEqual([athlete.athleteFace, athlete.athleteHair, athlete.athleteHairStyled, athlete.athleteHairColor, athlete.athleteSkinTone],
        ['tuya', 'twisted-braids', true, 'brown', '#a86b4d']);
    }
    for (const athlete of [state.fighters[1], state.npcs[1]]) {
      assert.deepEqual([athlete.athleteFace, athlete.athleteHair, athlete.athleteHairColor, athlete.athleteFacialHair],
        ['original', 'shaved', 'blond', 'goatee']);
    }
    assert.deepEqual([state.npcs[1].belt, state.npcs[1].stripes], ['purple', 3]);
    const player = state.fighters[0];
    for (const [key, value] of Object.entries(legacy)) {
      if (key !== 'progress') assert.equal(player[key], value, key);
    }
    assert.equal(player.progress['double-leg-takedown'], 7);
    player.athleteHair = 'braided-updo';
    state.npcs[1].look = 'classic';
    assert.equal(saveState(state).ok, true);
    assert.doesNotMatch(values.get(STORAGE_KEY), /"look":"classic"/);
    const restored = loadState();
    assert.equal(restored.fighters[0].athleteHair, 'braided-updo');
    assert.equal(restored.npcs[1].athleteFacialHair, 'goatee');
    assert.deepEqual(restored.fighters[0].progress, player.progress);
  });
});

test('the athlete is still images only: it imports no renderer, stream or storage code', () => {
  const imports = (path) => [...repoFile(path).toString('utf8').matchAll(/^import (?:[^'"]* from )?['"]([^'"]+)['"];?$/gm)].map((match) => match[1]);
  assert.deepEqual(imports('src/unreal/athlete.js'), []);
  assert.deepEqual(imports('src/components/UnrealAthlete.jsx'), ['react', '../data/curriculum.js', '../beltProgress.js', '../unreal/athlete.js', '../unreal/athleteBody.js', '../unreal/shavedCrown.js', '../unreal/athleteFloor.js', '../unreal/athleteHeads.js', './FrontAppearance.jsx', './ProfileArms.jsx', './UnrealAthlete.css']);
  assert.deepEqual(imports('src/beltProgress.js'), ['./data/curriculum.js']);
  assert.deepEqual(imports('src/components/ProfileArms.jsx'), ['react', '../unreal/portraitSkin.js']);
  assert.deepEqual(imports('src/unreal/portraitSkin.js'), ['./athleteSkin.js']);
  assert.deepEqual(imports('src/unreal/shavedCrown.js'), []);
  // The mat under the athlete is two more still pictures: the module imports only the list that pins them.
  assert.deepEqual(imports('src/unreal/athleteFloor.js'), ['./athleteFloor.data.js']);
  assert.deepEqual(imports('src/unreal/athleteFloor.data.js'), []);
  // The head choices use the same face classification as the fitted body layers.
  assert.deepEqual(imports('src/unreal/athleteHeadOptions.js'), ['./athleteBody.js']);
  assert.deepEqual(imports('src/unreal/athleteHeads.js'), ['./athleteHeads.data.js', './athleteBody.js', './athlete.js', './athleteHeadOptions.js', './standingHairstyles.js', './standingMedia.js']);
  assert.deepEqual(imports('src/unreal/athleteBody.js'), ['./shavedCrown.js']);
  assert.deepEqual(imports('src/unreal/standingHairstyles.js'), []);
  // A fighter's look is not an input to renderer selection.
  assert.equal(resolveCombatRenderer.length, 1);
  assert.equal(resolveCombatRenderer('https://jiuquest.com/?look=unreal'), resolveCombatRenderer('https://jiuquest.com/'));
});
