import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BELTS, allMoves, blueBeltPositionGroups, moves, positionLabels, starterMoves } from '../src/data/curriculum.js';
import { groupTechniques } from '../src/data/techniqueSteps.js';
import { createArenaState, getPositionForSide, isArenaCounterApplicable, resolveArenaOutcome } from '../src/arena/outcome.js';
import { FIGHTER_ONLY_CLIP_IDS, TECHNIQUE_PERFORMERS, fighterOnlyClipIds, techniqueClipPerformers } from '../src/unreal/techniquePicture.js';
import { createTechniquePictureRule } from '../src/unreal/techniquePictureRule.js';
import { resolveArenaClipPlayback, unrealClipMoveId, unrealClipStart } from '../src/unreal/techniqueIds.js';
import { npcResponses, playerOptions } from '../src/arena/positionActions.js';

// Which performers' clips of a technique can the game ever show? Training plays
// only the fighter's clip: the player's athlete performs. The Arena plays a
// clip only after an exchange the technique won from its clip start, performed
// by whoever won it (resolveArenaClipPlayback). So an opponent clip shows only
// after the rival wins with the technique from its clip start.
//
// This file walks every Arena state the game can reach with the game's own
// outcome code (src/arena/outcome.js), its curriculum (src/data) and its rival
// rule (npcResponses, imported directly from the game), and works
// FIGHTER_ONLY_CLIP_IDS (src/unreal/techniquePicture.js) out again. The search
// allows more than the game does: it ignores scores, the
// player may use any curriculum technique, a rival may have any belt, and
// either side may win any exchange its counter rule allows. So a clip the search
// never asks for is never shown.

const source = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
const app = source('src/App.jsx');
const arenaView = source('src/components/CombatArenaView.jsx');
const appLines = app.split(/\r?\n/);
const clipIdOf = (move) => unrealClipMoveId(move.id);
const ALL_CLIP_IDS = Object.freeze(allMoves.map(clipIdOf));

// Run the actual rival rules from the rival's side rather than parsing app source.
function rivalChoices(npc, position, opposingMove, arenaMoves = allMoves) {
  const current = { ...createArenaState(position, 'opponent'), npc, round: 1 };
  return npcResponses(current, opposingMove, arenaMoves);
}

// Every belt a rival can have. A belt BELTS does not name, or none, ranks like
// white: BELTS.indexOf gives -1.
const RIVAL_BELTS = Object.freeze([...BELTS, undefined]);

// Every Arena state reachable from START, and what happens in
// each. The player chooses any curriculum technique the Arena offers from the
// player's position. The rival answers with any technique npcResponses can
// return, for any rival belt. Either side may win, the player only when the
// player's counter applies (resolveCombatTurn). Each win is recorded as the
// Arena records it, and leads on to the state resolveArenaOutcome gives.
function searchArena() {
  const key = (state) => `${state.position}|${state.topSide}|${state.controlSide}`;
  const states = new Map();
  const queue = [];
  const reach = (state) => {
    if (states.has(key(state))) return;
    states.set(key(state), state);
    queue.push(state);
  };
  reach(createArenaState('standing'));
  const rivalPositions = new Set();
  const playerPositions = new Set();
  // For each clip id, the positions the rival was offered that technique in.
  const rivalOffers = new Map();
  // The clips resolveArenaClipPlayback asks for after a win, by performer.
  const asked = Object.fromEntries(TECHNIQUE_PERFORMERS.map((side) => [side, new Set()]));
  const choices = new Map();
  while (queue.length) {
    const state = queue.shift();
    const playerAt = getPositionForSide(state, 'fighter');
    const rivalAt = getPositionForSide(state, 'opponent');
    playerPositions.add(playerAt);
    rivalPositions.add(rivalAt);
    for (const playerMove of playerOptions({ ...state, active: true, round: 2, npc: { belt: 'black' } }, allMoves, allMoves)) {
      for (const belt of RIVAL_BELTS) {
        const choiceKey = `${belt}|${rivalAt}|${playerMove.id}`;
        if (!choices.has(choiceKey)) choices.set(choiceKey, rivalChoices({ belt }, rivalAt, playerMove));
        for (const rivalMove of choices.get(choiceKey)) {
          if (!rivalOffers.has(clipIdOf(rivalMove))) rivalOffers.set(clipIdOf(rivalMove), new Set());
          rivalOffers.get(clipIdOf(rivalMove)).add(rivalAt);
          const playerCounterApplies = isArenaCounterApplicable(playerMove, state, rivalMove, 'fighter');
          for (const exchangePlayerWins of playerCounterApplies ? [true, false] : [false]) {
            const winnerMove = exchangePlayerWins ? playerMove : rivalMove;
            const losingMove = exchangePlayerWins ? rivalMove : playerMove;
            const result = { move: winnerMove, actorIsPlayer: exchangePlayerWins, animationSucceeded: winnerMove.type !== 'position', startedFrom: getPositionForSide(state, exchangePlayerWins ? 'fighter' : 'opponent') };
            const clip = resolveArenaClipPlayback(result);
            if (clip) asked[clip.performerSide].add(clip.clipMoveId);
            reach(resolveArenaOutcome(state, winnerMove, exchangePlayerWins ? 'fighter' : 'opponent', { opposingMove: losingMove }));
          }
        }
      }
    }
  }
  return { states, playerPositions, rivalPositions, rivalOffers, asked };
}
let searched = null;
const arena = () => (searched ??= searchArena());

// The clip ids whose opponent clip the Arena never asks for, in curriculum
// order: what FIGHTER_ONLY_CLIP_IDS has to be.
const neverAskedOfRival = () => ALL_CLIP_IDS.filter((id) => !arena().asked.opponent.has(id));

test('the rival uses trained positions and belt restrictions for the full curriculum', () => {
  // The code as run here: what a rival can choose.
  const ids = (list) => list.map((move) => move.id).sort();
  const doubleLeg = allMoves.find((move) => move.id === 'double-leg-takedown');
  // A white belt knows the white and blue techniques; every rival knows Protect Your Position.
  const white = ids(rivalChoices({ belt: 'white' }, 'standing', doubleLeg));
  assert.ok(white.includes('double-leg-takedown') && white.includes('protect-position') && white.includes('basic-kick'), white.join(' '));
  assert.deepEqual(white, ids(allMoves.filter((move) => (move.belt === 'white' || move.belt === 'blue') && move.starts.includes('standing') && isArenaCounterApplicable(move, { position: 'standing' }, doubleLeg))));
  // A rival with no belt the game knows chooses as a white belt does.
  assert.deepEqual(ids(rivalChoices({ belt: undefined }, 'standing', doubleLeg)), white);
  assert.deepEqual(ids(rivalChoices({ belt: 'red' }, 'standing', doubleLeg)), white);
  // No rival ever chooses a preview technique, whatever its belt.
  for (const belt of RIVAL_BELTS) {
    for (const move of allMoves.filter((item) => item.preview)) {
      for (const position of move.starts) {
        assert.ok(!rivalChoices({ belt }, position, doubleLeg).includes(move), `${belt} rival, ${move.id}`);
      }
    }
  }
});

test('Arena restrictions apply to the rival and its last-resort defense, independently of player progress', () => {
  const npc = { belt: 'black' };
  const punch = allMoves.find((move) => move.id === 'basic-punch');
  const toss = allMoves.find((move) => move.id === 'double-leg-takedown');
  const protect = allMoves.find((move) => move.id === 'protect-position');
  assert.deepEqual(rivalChoices(npc, 'standing', punch, [toss]), [toss]);
  assert.deepEqual(rivalChoices(npc, 'standing', punch, []), []);
  assert.deepEqual(rivalChoices(npc, 'mount-bottom', toss, [punch, toss]), []);
  assert.deepEqual(rivalChoices(npc, 'mount-bottom', toss, [punch, toss, protect]), [protect]);
  assert.deepEqual(rivalChoices(npc, 'guard-top', toss, [punch, toss]), []);
});

test('Training, Academy and Tournament request clips using the actual performer', () => {
  // The player always performs in Training. Both match views follow the
  // winner of the exchange from the viewing player's perspective.
  const stages = Object.fromEntries(readdirSync(fileURLToPath(new URL('../src/components/', import.meta.url))).filter((name) => /\.jsx?$/.test(name)).map((name) => [`src/components/${name}`, source(`src/components/${name}`)]));
  stages['src/App.jsx'] = app;
  const using = Object.entries(stages).filter(([, text]) => /<GrapplingStage\b/.test(text)).map(([path, text]) => [path, text.match(/<GrapplingStage\b/g).length]).sort();
  assert.deepEqual(using, [['src/App.jsx', 1], ['src/components/CombatArenaView.jsx', 1], ['src/components/Tournament.jsx', 1]]);
  const tournament = stages['src/components/Tournament.jsx'];
  assert.match(tournament, /actorIsPlayer: result\.win/);
  assert.match(tournament, /resolveArenaClipPlayback\(scene\)/);
  assert.match(tournament, /clipPerformerSide=\{clip\?\.performerSide\}/);
  assert.deepEqual(Object.entries(stages).filter(([, text]) => /kind="technique"/.test(text) && /<UnrealClipStage\b/.test(text)).map(([path]) => path), ['src/components/GrapplingStage.jsx']);
  const training = appLines.find((line) => line.includes('<GrapplingStage '));
  assert.match(training, /clipMoveId=\{clipMoveId\}/);
  assert.doesNotMatch(training, /[pP]erformerSide/, 'Training names no performer, so the fighter performs');
  assert.match(arenaView, /clipPerformerSide=\{clipPlayback\?\.performerSide\}/);
  assert.match(arenaView, /const clipPlayback = resolveArenaClipPlayback\(combat\.result\);/);
});

test('START, Restart match and Open Arena all start on the feet', () => {
  assert.match(arenaView, /onClick=\{begin\}><Play size=\{15\} \/>START<\/button>/);
  assert.doesNotMatch(arenaView, /Kneeling Start|Position Start|Your starting position|startPosition/);
  assert.doesNotMatch(app, /startPose|startPosition|label="Start Position"/);
  // New starts use the latest rival shown in the preview. A running match keeps its opponent.
  assert.match(arenaView, /const nextOpponent = npcs\.find\(npc => npc\.id === opponent\.id\) \?\? npcs\[0\];/);
  assert.match(arenaView, /const scoringOpponent = canStart \? nextOpponent : combat\.matchOpponent \?\? opponent;/);
  assert.match(arenaView, /const preview = previewArenaPoints\(leaderboardWeights, fighter, scoringOpponent, arenaMode,/);
  assert.match(arenaView, /<PointsPreview preview=\{preview\}/);
  assert.deepEqual([...arenaView.matchAll(/\bstartCombat\(([^()]*)\)/g)].map(match => match[1]), ['nextOpponent', 'nextOpponent']);
  assert.match(app, /if \(!matchActive\) startCombat\(\);/);
  assert.match(app, /const startCombat = \(npc = opponents\.find\(item => item\.id === combat\.npc\.id\) \?\? selectedOpponent\) => \{/);
  assert.match(app, /setCombat\(\{\s+\.\.\.createCombatState\(npc\),\s+active: true,/);
  assert.match(app, /function createCombatState\(npc\) \{[^}]*\.\.\.createArenaState\("standing"\)/);
});

test('new positions and promoted lessons update which performers are required without a list edit', () => {
  const protect = starterMoves.find(move => move.id === 'protect-position');
  const preview = { id: 'new-preview', belt: 'brown', starts: ['standing'], category: 'control', preview: true };
  const sweep = { id: 'new-sweep', belt: 'blue', starts: ['open-guard-bottom'], category: 'sweep', endsIn: 'mount-top' };
  const moves = [protect, preview, sweep];
  const initial = fighterOnlyClipIds(moves, ['open-guard-bottom']);
  assert.deepEqual(initial, ['new_preview', 'new_sweep']);
  const promoted = [protect, { ...preview, preview: false }, sweep];
  assert.deepEqual(fighterOnlyClipIds(promoted, ['open-guard-bottom']), ['new_sweep']);
  const expanded = fighterOnlyClipIds(promoted, ['open-guard-bottom', 'open-guard-top']);
  assert.deepEqual(expanded, []);
  const entry = { id: 'new-entry', belt: 'blue', starts: ['standing'], category: 'transition', endsIn: 'open-guard-top' };
  assert.deepEqual(fighterOnlyClipIds([...promoted, entry], ['open-guard-bottom']), expanded, 'a transition also unlocks the rival role');
  const oneView = (id, performer) => performer === 'fighter' ? [{ moveId: id, performerSide: performer, camera: 'side' }] : [];
  for (const id of initial) {
    assert.equal(createTechniquePictureRule(initial).techniqueClipReady(id, oneView), true);
    assert.equal(createTechniquePictureRule(expanded).techniqueClipReady(id, oneView), false);
  }
});

test('FIGHTER_ONLY_CLIP_IDS is exactly the techniques the rival never performs from their clip start, in curriculum order', (t) => {
  const { states, playerPositions, rivalPositions, rivalOffers, asked } = arena();
  const never = neverAskedOfRival();
  const listed = [...FIGHTER_ONLY_CLIP_IDS];
  assert.deepEqual(listed, never, [
    'FIGHTER_ONLY_CLIP_IDS in src/unreal/techniquePicture.js is stale.',
    `Add: ${never.filter((id) => !listed.includes(id)).join(', ') || 'none'}.`,
    `Remove: ${listed.filter((id) => !never.includes(id)).join(', ') || 'none'}.`,
    `It should be, in curriculum order: ${never.join(', ')}.`,
  ].join(' '));
  // A rival can play a film from the exact hold or its broader Arena setup.
  const performedByRival = ALL_CLIP_IDS.filter((id, index) => {
    const move = allMoves[index];
    const starts = rivalOffers.get(id);
    return starts?.has(unrealClipStart(move)) || starts?.has(move.arenaSetupFrom);
  });
  assert.deepEqual(performedByRival, ALL_CLIP_IDS.filter((id) => asked.opponent.has(id)));
  assert.deepEqual(ALL_CLIP_IDS.filter((id) => !performedByRival.includes(id)), listed);
  // Nothing outside the curriculum is asked for.
  for (const side of TECHNIQUE_PERFORMERS) for (const id of asked[side]) assert.ok(ALL_CLIP_IDS.includes(id), id);
  t.diagnostic(`Arena states the game can reach: ${states.size}. The player's positions: ${[...playerPositions].sort().join(', ')}.`);
  t.diagnostic(`The rival's positions: ${[...rivalPositions].sort().join(', ')}.`);
  t.diagnostic(`Opponent clips the Arena can ask for: ${asked.opponent.size} of ${ALL_CLIP_IDS.length}. Fighter only: ${listed.length} (${listed.join(', ')}).`);
});

test('each fighter-only technique is a preview, which the rival never uses, or starts its clip where the rival never is', (t) => {
  const { rivalPositions, rivalOffers } = arena();
  const reasons = { preview: [], position: [] };
  for (const id of FIGHTER_ONLY_CLIP_IDS) {
    const move = allMoves[ALL_CLIP_IDS.indexOf(id)];
    assert.ok(move, `${id} is a curriculum technique's clip id`);
    const start = unrealClipStart(move);
    if (move.preview) {
      // npcResponses leaves out every preview technique, for every rival belt.
      assert.equal(rivalOffers.has(id), false, `the rival is never offered the preview ${id}, anywhere`);
      reasons.preview.push(id);
      t.diagnostic(`${id}: The rival never uses preview techniques.`);
    } else {
      assert.equal(rivalPositions.has(start), false, `${id}: the rival is never in ${start}`);
      reasons.position.push(id);
      t.diagnostic(`${id}: The rival is never in ${positionLabels[start]} (${start}) in the game.`);
    }
  }
  // Every preview technique is fighter only.
  assert.deepEqual(allMoves.filter((move) => move.preview).map(clipIdOf), reasons.preview);
  assert.equal(reasons.preview.length + reasons.position.length, FIGHTER_ONLY_CLIP_IDS.length);
  // For every unreachable rival start, the player's inverse must also be unreachable.
  for (const id of reasons.position) {
    const start = unrealClipStart(allMoves[ALL_CLIP_IDS.indexOf(id)]);
    const inverse = getPositionForSide(start, 'opponent');
    assert.equal(arena().playerPositions.has(inverse), false, id);
  }
});

test('techniqueClipPerformers asks for the fighter alone for exactly those techniques, and for both performers for every other one', () => {
  const never = new Set(neverAskedOfRival());
  for (const id of ALL_CLIP_IDS) {
    const performers = techniqueClipPerformers(id);
    assert.ok(Object.isFrozen(performers), id);
    if (never.has(id)) assert.deepEqual([...performers], ['fighter'], id);
    else assert.equal(performers, TECHNIQUE_PERFORMERS, id);
    // Only performers the game can show are asked for: the fighter always, the rival where it performs the technique.
    for (const side of performers) assert.ok(side === 'fighter' || arena().asked.opponent.has(id), `${id}: ${side}`);
  }
});

test('every technique\'s fighter clip can be seen: Training lists it, or the player wins with it from its clip start in the Arena', (t) => {
  // Training lists the techniques of the belt tab chosen, blue to black belt,
  // grouped by starting position, and plays the one opened.
  assert.match(app, /const beltMoves = trainingMoves\.filter\(move => move\.belt === selectedBelt\);/);
  assert.match(app, /const trainingBelts = BELTS\.filter\(belt => trainingMoves\.some\(move => move\.belt === belt\)\);/);
  assert.match(app, /\{trainingBelts\.map\(\(belt\) => \(/);
  assert.match(app, /const \[unwatchedOnly, setUnwatchedOnly\] = useState\(false\);/);
  assert.match(app, /const \[belowFiveOnly, setBelowFiveOnly\] = useState\(false\);/);
  assert.match(app, /const listedMoves = beltMoves\.filter\(matchesFilters\);/);
  assert.match(app, /groupTechniques\(listedMoves, blueBeltPositionGroups\)/);
  assert.match(app, /\{group\.moves\.map\(\(move\) => \{/);
  const moveClick = app.match(/\bmove-row\b[^>]*onClick=\{\(\)\s*=>\s*\{([^}]*)\}/)?.[1];
  assert.ok(moveClick, 'Training technique rows have a click handler');
  assert.match(moveClick, /setBrowsing\(false\)/, 'choosing a technique closes the list');
  assert.match(moveClick, /setSelectedMoveId\(move\.id\)/, 'the clicked row selects its own technique');
  assert.match(app, /const selectedMove = preferredTechnique\(trainingMoves,/);
  assert.match(app, /const clipMoveId = unrealClipMoveId\(selectedMove\.id\);/);
  const listed = new Set(BELTS.slice(1).flatMap((belt) => groupTechniques(moves.filter((move) => move.belt === belt), blueBeltPositionGroups).flatMap((group) => group.moves)).map(clipIdOf));
  const wonByPlayer = arena().asked.fighter;
  const unseen = ALL_CLIP_IDS.filter((id) => !listed.has(id) && !wonByPlayer.has(id));
  assert.deepEqual(unseen, [], `fighter clips no player can ever see: ${unseen.join(', ')}`);
  // The white-belt starters are not listed in Training: their fighter clips play only in the Arena.
  const arenaOnly = ALL_CLIP_IDS.filter((id) => !listed.has(id));
  assert.deepEqual(arenaOnly, starterMoves.map(clipIdOf));
  t.diagnostic(`Training lists ${listed.size} of ${ALL_CLIP_IDS.length} techniques. The player's Arena wins from the clip start can show ${wonByPlayer.size}. Only in the Arena: ${arenaOnly.join(', ')}.`);
  const notInArena = ALL_CLIP_IDS.filter((id) => !wonByPlayer.has(id));
  if (notInArena.length) t.diagnostic(`Fighter clips shown only in Training (the player never wins with them from their clip start in the Arena): ${notInArena.join(', ')}.`);
});
