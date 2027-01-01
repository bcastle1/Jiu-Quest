import test from 'node:test';
import assert from 'node:assert/strict';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { configuredArenaMoves, updateArenaStarts, samePositions } from '../src/moveAvailability.js';
import { defaultAdminSettings as settings, isMoveUnlocked } from '../src/storage.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { npcResponses, playerOptions } from '../src/arena/positionActions.js';
import { settleExchange } from '../src/arena/exchange.js';
import { techniqueMap } from '../src/arena/techniqueMap.js';
import { isArenaClipStart, resolveArenaClipPlayback, unrealClipStart } from '../src/unreal/techniqueIds.js';

const roles = Object.keys(positionLabels);
const byId = id => allMoves.find(move => move.id === id);
const npc = { name: 'Rival', belt: 'black', difficulty: 12 };
const state = position => ({ ...createArenaState(position), npc, active: true, round: 1, phase: 'selecting', log: [] });
const offers = (moves, id) => moves.some(move => move.id === id);

test('a saved exception can clear, restrict and restore a single move without modifying other lessons', () => {
  const choke = byId('rear-naked-choke');
  const previous = { 'hip-toss': ['clinch'] };
  const cleared = updateArenaStarts(previous, choke, []);
  assert.deepEqual(cleared[choke.id], []);
  assert.equal(offers(configuredArenaMoves(allMoves, cleared), choke.id), false);
  const edited = updateArenaStarts(cleared, choke, ['side-top', 'side-top', 'mount-top']);
  assert.ok(samePositions(edited[choke.id], ['mount-top', 'side-top']));
  assert.deepEqual(updateArenaStarts(edited, choke, [...choke.starts].reverse()), previous);
  assert.deepEqual(choke.starts, ['back-control', 'mount-top']);
  assert.deepEqual(previous, { 'hip-toss': ['clinch'] });
  assert.equal(configuredArenaMoves([choke], {})[0], choke);
  assert.equal(configuredArenaMoves(allMoves), allMoves);
});

test('a custom role applies to both sides, rep checks and the chart, without changing the film or the result', () => {
  const move = byId('hip-toss');
  const overrides = { [move.id]: ['mount-top'] };
  const moves = configuredArenaMoves([move], overrides);
  const [custom] = moves;
  const fighter = { name: 'Player', progress: { [move.id]: 5 }, watchedTechniques: [move.id] };
  assert.equal(isMoveUnlocked(fighter, custom), true);
  assert.equal(isMoveUnlocked({ ...fighter, progress: { [move.id]: 4 } }, custom), false);
  assert.equal(isMoveUnlocked({ ...fighter, watchedTechniques: [] }, custom), false);
  assert.equal(offers(playerOptions(state('mount-top'), [], moves), move.id), false);
  const graph = techniqueMap({ [move.id]: { arena: true } }, overrides);
  for (const role of roles) {
    const allowed = role === 'mount-top';
    const rivalRole = getPositionForSide(role, 'opponent');
    assert.equal(offers(playerOptions(state(role), moves, moves), move.id), allowed, role);
    assert.equal(offers(npcResponses(state(rivalRole), null, moves), move.id), allowed, rivalRole);
    assert.equal(graph[role].some(edge => edge.enabled && edge.move.id === move.id), allowed, role);
  }
  const disabled = techniqueMap({ [move.id]: { arena: false } }, overrides);
  assert.equal(disabled['mount-top'].find(edge => edge.move.id === move.id).enabled, false);
  assert.equal(unrealClipStart(custom), 'standing');
  assert.equal(isArenaClipStart(custom, 'standing'), false);
  assert.deepEqual(move.starts, ['standing']);
  const order = { ...state('mount-top'), phase: 'ordering', selectedMoveId: move.id, order: custom.steps };
  const turn = { fighter, settings, belt: 'blue', draw: 0, variance: 0, timestamp: 1, unlockedMoves: moves, arenaMoves: moves };
  const after = settleExchange(order, turn);
  assert.equal(after.position, move.endsIn);
  assert.equal(after.result.startedFrom, 'mount-top');
  assert.deepEqual(resolveArenaClipPlayback(after.result), { clipMoveId: 'hip_toss', performerSide: 'fighter' });
  const stale = settleExchange(order, { ...turn, arenaMoves: [move], unlockedMoves: [move] });
  assert.equal(stale.phase, 'selecting');
  assert.equal(stale.selectedMoveId, null);
  assert.equal(stale.result, undefined);
});

test('counters require an enabled attack from the opposing role even after position changes', () => {
  const counter = byId('guillotine-defense');
  const threat = byId('guillotine-choke');
  const starts = { [counter.id]: ['side-bottom'], [threat.id]: ['side-top'] };
  const moves = configuredArenaMoves([counter, threat], starts);
  const current = state('side-bottom');
  assert.ok(offers(playerOptions(current, moves, moves), counter.id));
  for (const rivalStarts of [[], ['side-bottom']]) {
    const changed = configuredArenaMoves([counter, threat], { ...starts, [threat.id]: rivalStarts });
    assert.equal(offers(playerOptions(current, changed, changed), counter.id), false);
    assert.equal(techniqueMap({}, { ...starts, [threat.id]: rivalStarts })['side-bottom']
      .some(edge => edge.move.id === counter.id), false);
  }
});

test('custom starts replace implicit stand-up counters and never double count the takedown', () => {
  const id = 'double-leg-takedown';
  const current = state('open-guard-bottom');
  const rise = playerOptions(current, allMoves, allMoves).find(move => move.id === 'arena-stand-up');
  assert.ok(rise);
  assert.ok(offers(npcResponses(current, rise, [byId(id)]), id));
  for (const starts of [['standing', 'clinch'], ['standing', 'open-guard-top']]) {
    const moves = configuredArenaMoves([byId(id)], { [id]: starts });
    const count = starts.includes('open-guard-top') ? 1 : 0;
    assert.equal(npcResponses(current, rise, moves).filter(move => move.id === id).length, count);
    assert.equal(techniqueMap({}, { [id]: starts })['open-guard-top'].filter(edge => edge.move.id === id).length, count);
  }
});

test('the full selection has one route per technique and role and clearing everything leaves no lesson routes', () => {
  const available = Object.fromEntries(allMoves.map(move => [move.id, { arena: true }]));
  const graphWith = starts => techniqueMap(available, Object.fromEntries(allMoves.map(move => [move.id, starts])));
  const full = graphWith(roles);
  const empty = graphWith([]);
  for (const role of roles) {
    assert.deepEqual(full[role].filter(edge => edge.move.type !== 'position' && edge.enabled)
      .map(edge => edge.move.id).sort(), allMoves.map(move => move.id).sort(), role);
    assert.ok(empty[role].every(edge => edge.move.type === 'position'));
  }
  assert.deepEqual(playerOptions(state('standing'), [], []), []);
});
