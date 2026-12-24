import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_STANCE, STANDARD_STANCE_MOVE, UNREAL_STANCES, findStance, stanceCopy, stanceEntry, stanceLoop } from '../src/unreal/stances.js';
import { createFighter, customizationOptions, defaultNpcs, loadState, saveState } from '../src/storage.js';
import { findUnrealClip, unrealClipViews } from '../src/unreal/techniqueClips.js';

const source = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
// A stand-in for the published clip list: these clips exist, nothing else does.
const rendered = (...names) => (moveId, performerSide = 'fighter', camera = 'side') =>
  (names.includes(`${moveId}/${performerSide}`) ? { moveId, performerSide, camera } : null);

test('every stance a player can pick has an id, a picture, a line of copy and clip names', () => {
  assert.deepEqual(UNREAL_STANCES.map((stance) => stance.stance), customizationOptions.stances);
  assert.equal(new Set(UNREAL_STANCES.map((stance) => stance.id)).size, UNREAL_STANCES.length);
  for (const stance of UNREAL_STANCES) {
    // A stance id is part of a clip's move name (stance_<id>, enter_<id>): lower-case
    // letters and underscores. The importer would take digits as well.
    assert.match(stance.id, /^[a-z][a-z_]*$/, stance.stance);
    assert.match(stance.label, /^[A-Z][A-Za-z]*( [A-Z][A-Za-z]*)+$/, stance.stance);
    assert.equal(stance.label.toLowerCase(), stance.stance);
    assert.equal(stance.copy, stanceCopy[stance.stance]);
    assert.ok(stance.copy.length > 8, `${stance.stance} says what it is for`);
    assert.match(stance.picture, /^\/assets\/unreal-stances\/[a-z-]+\.webp$/);
    assert.deepEqual([stance.width, stance.height], [480, 600]);
    assert.throws(() => { stance.id = 'changed'; }, TypeError);
  }
  assert.throws(() => { UNREAL_STANCES.push({}); }, TypeError);
  assert.deepEqual(Object.keys(stanceCopy), customizationOptions.stances);
});

test('the wrestling stance is the standard one; every other stance has its own loop and entry clip names', () => {
  assert.equal(DEFAULT_STANCE, 'wrestling stance');
  assert.equal(STANDARD_STANCE_MOVE, 'standing_stance');
  assert.equal(createFighter().stance, DEFAULT_STANCE, 'a new fighter starts in the standard stance');
  for (const npc of defaultNpcs) assert.ok(customizationOptions.stances.includes(npc.stance), npc.name);
  const names = Object.fromEntries(UNREAL_STANCES.map((stance) => [stance.stance, [stance.loopMoveId, stance.entryMoveId]]));
  assert.deepEqual(names, {
    'wrestling stance': ['standing_stance', null],
    'boxer shell': ['stance_boxing', 'enter_boxing'],
    'karate stance': ['stance_karate', 'enter_karate'],
    'muay thai guard': ['stance_muay_thai', 'enter_muay_thai'],
    'sambo crouch': ['stance_sambo', 'enter_sambo'],
  });
});

test('a stance nobody offers is read as the standard one', () => {
  for (const stance of [undefined, null, '', 'sumo base', 'stance_sumo', 'capoeira rhythm', 'stance_capoeira', 'judo base', 'Karate Stance', '__proto__', 42]) {
    assert.equal(findStance(stance).stance, DEFAULT_STANCE, String(stance));
    assert.equal(createFighter({ stance }).stance, DEFAULT_STANCE);
  }
  assert.equal(findStance('karate stance').id, 'karate');
});

test('the standing clip follows the player\'s stance once Unreal has rendered it', () => {
  const nothing = rendered();
  assert.deepEqual(stanceLoop('wrestling stance', 'wrestling stance', nothing), { moveId: 'standing_stance', performerSide: 'fighter', stance: 'wrestling stance', exact: true });
  // Not rendered yet: the standard clip, and the page is told it is not the stance asked for.
  assert.deepEqual(stanceLoop('karate stance', 'sambo crouch', nothing), { moveId: 'standing_stance', performerSide: 'fighter', stance: 'karate stance', exact: false });
  // Rendered: the player's athlete holds it.
  assert.deepEqual(stanceLoop('karate stance', 'wrestling stance', rendered('stance_karate/fighter')), { moveId: 'stance_karate', performerSide: 'fighter', stance: 'karate stance', exact: true });
  // Both named stances can play, including a rival with a dedicated opponent take.
  assert.deepEqual(stanceLoop('karate stance', 'sambo crouch', rendered('stance_karate/fighter', 'stance_sambo/opponent')), {
    moveId: 'stance_karate', performerSide: 'fighter', stance: 'karate stance', exact: true,
    opponentMoveId: 'stance_sambo', opponentPerformerSide: 'opponent',
  });
  assert.deepEqual(stanceLoop('wrestling stance', 'sambo crouch', rendered('stance_sambo/opponent')), { moveId: 'stance_sambo', performerSide: 'opponent', stance: 'wrestling stance', exact: true });
  assert.deepEqual(stanceLoop(DEFAULT_STANCE, 'muay thai guard', rendered('stance_muay_thai/fighter')), {
    moveId: 'stance_muay_thai', performerSide: 'fighter', stance: DEFAULT_STANCE, exact: true, mirrored: true,
  });
  assert.deepEqual(stanceLoop('karate stance', 'sambo crouch', rendered('stance_sambo/opponent')), { moveId: 'stance_sambo', performerSide: 'opponent', stance: 'karate stance', exact: false });
  // Unknown values never pick a clip of their own.
  assert.equal(stanceLoop('__proto__', undefined, rendered('stance___proto__/fighter')).moveId, 'standing_stance');
});

for (const [stance, moveId] of [['sumo base', 'stance_sumo'], ['capoeira rhythm', 'stance_capoeira']]) {
  test(`retired ${stance} falls back on load and save without changing the roster or progress`, () => {
    const key = 'jiuquest:v1';
    const oldWindow = globalThis.window;
    const legacy = {
      selectedFighterId: 'active', selectedOpponentId: 'rival',
      fighters: [
        { id: 'first', stance: 'sambo crouch' },
        { id: 'active', stance, name: 'Contender', matches: 9, wins: 7, progress: { 'guillotine-choke': 14 } },
      ],
      npcs: [
        { id: 'first-rival', stance: 'boxer shell' },
        { id: 'rival', stance, name: 'Rival', belt: 'purple', stripes: 3 },
      ],
    };
    const store = new Map([[key, JSON.stringify(legacy)]]);
    globalThis.window = { localStorage: { getItem: name => store.get(name), setItem: (name, value) => store.set(name, value) } };
    try {
      const restored = loadState();
      assert.deepEqual(restored.fighters.map(fighter => fighter.stance), ['sambo crouch', DEFAULT_STANCE, DEFAULT_STANCE]);
      assert.deepEqual(restored.npcs.map(npc => npc.stance), ['boxer shell', DEFAULT_STANCE]);
      restored.fighters[1].stance = moveId;
      restored.npcs[1].stance = stance;
      assert.equal(saveState(restored).ok, true);
      const saved = JSON.parse(store.get(key));
      assert.deepEqual([saved.selectedFighterId, saved.selectedOpponentId], ['active', 'rival']);
      const player = saved.fighters[1], rival = saved.npcs[1];
      assert.deepEqual([player.stance, player.name, player.matches, player.wins, player.progress['guillotine-choke']],
        [DEFAULT_STANCE, 'Contender', 9, 7, 14]);
      assert.deepEqual([rival.stance, rival.name, rival.belt, rival.stripes], [DEFAULT_STANCE, 'Rival', 'purple', 3]);
      assert.equal(findUnrealClip(moveId), null);
      assert.equal(findUnrealClip(moveId, 'opponent'), null);
      assert.equal(stanceLoop(stance, stance).moveId, STANDARD_STANCE_MOVE);
    } finally {
      if (oldWindow === undefined) delete globalThis.window;
      else globalThis.window = oldWindow;
    }
  });
}

test('all saved stance pairs resolve to published takes for the correct athletes', () => {
  for (const mine of customizationOptions.stances) {
    for (const theirs of customizationOptions.stances) {
      const choice = stanceLoop(mine, theirs);
      assert.ok(findUnrealClip(choice.moveId, choice.performerSide), `${mine} against ${theirs} leads to ${choice.moveId}/${choice.performerSide}`);
      assert.equal(choice.stance, mine);
      assert.equal(choice.exact, true);
      if (mine !== DEFAULT_STANCE) assert.equal(choice.moveId, findStance(mine).loopMoveId);
      if (theirs !== DEFAULT_STANCE && mine === DEFAULT_STANCE) {
        assert.equal(choice.moveId, findStance(theirs).loopMoveId);
        assert.ok(choice.performerSide === 'opponent' || choice.mirrored);
      }
      if (mine !== DEFAULT_STANCE && theirs !== DEFAULT_STANCE) {
        assert.equal(choice.opponentMoveId, findStance(theirs).loopMoveId);
        assert.ok(findUnrealClip(choice.opponentMoveId, choice.opponentPerformerSide));
      }
    }
  }
});

// The loops are not all one length any more (the motion-captured loops of the
// boxer shell and the Muay Thai guard are longer than the others, and not as
// long as each other), so a stance whose views were imported at different
// times could show one take from the side and another from the front.
test('every view of one stance loop shows the same loop: the same frames, the same length, and it loops', () => {
  let stancesWithViews = 0;
  for (const stance of UNREAL_STANCES) {
    for (const performerSide of ['fighter', 'opponent']) {
      const views = unrealClipViews(stance.loopMoveId, performerSide);
      if (!views.length) continue;
      stancesWithViews += 1;
      const [first] = views;
      for (const view of views) {
        const name = `${view.moveId}/${view.performerSide}-${view.camera}`;
        assert.equal(view.loops, true, `${name} loops`);
        assert.deepEqual([view.frames, view.fps, view.durationSeconds], [first.frames, first.fps, first.durationSeconds], `${name} is as long as ${first.moveId}/${first.performerSide}-${first.camera}`);
      }
    }
  }
  assert.ok(stancesWithViews > 0, 'stance loops are published');
});

test('an entry clip is offered only for a stance other than the standard one, and only when it exists', () => {
  const everything = (moveId, performerSide, camera) => ({ moveId, performerSide, camera });
  assert.equal(stanceEntry('wrestling stance', 'side', everything), null);
  assert.deepEqual(stanceEntry('karate stance', 'front', everything), { moveId: 'enter_karate', performerSide: 'fighter', camera: 'front' });
  assert.equal(stanceEntry('karate stance', 'side', rendered()), null);
  for (const stance of customizationOptions.stances) assert.equal(stanceEntry(stance), null, `${stance} has no entry clip published yet`);
});

test('the Arena offers the stance picker only while the stance is what shows', () => {
  const arena = source('src/components/CombatArenaView.jsx');
  assert.match(arena, /const idleStanding = !combat\.result && combat\.position === 'standing';/);
  assert.match(arena, /<GrapplingStage\s+idleStanding=\{idleStanding\}/);
  assert.match(arena, /\{idleStanding && onStanceChange && \(\s*<StancePicker\s+value=\{fighter\.stance\}/);
  // Choosing one changes the fighter's stance, the same field the Profile edits.
  assert.match(source('src/App.jsx'), /onStanceChange=\{\(stance\) => updateFighter\(\{ stance \}\)\}/);
  assert.match(source('src/App.jsx'), /onChange=\{\(stance\) => updateFighter\(\{ stance \}\)\}/);
  // The picker is pictures and radio buttons, with no clip, renderer or storage code of its own.
  const imports = [...source('src/components/StancePicker.jsx').matchAll(/^import (?:[^'"]* from )?['"]([^'"]+)['"];?$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['react', '../unreal/stances.js', '../unreal/standingMedia.js', './StancePicker.css']);
  assert.deepEqual([...source('src/unreal/stances.js').matchAll(/^import (?:[^'"]* from )?['"]([^'"]+)['"];?$/gm)].map((match) => match[1]), ['./stancePictures.data.js', './techniqueClips.js']);
});

test('the importer leaves out a clip its maker marked as a draft', () => {
  const importer = source('tools/import_unreal_clips.mjs');
  assert.match(importer, /if \(entry\.draft\) \{ held\.push\(entry\.file\); continue; \}/);
  assert.match(importer, /draftsLeftOut: held/);
});
