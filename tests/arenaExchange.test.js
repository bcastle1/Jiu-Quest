import test from 'node:test';
import assert from 'node:assert/strict';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';
import { defaultAdminSettings as settings } from '../src/storage.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { moveCall } from '../src/arena/matchCalls.js';
import { npcResponses, playerOptions } from '../src/arena/positionActions.js';
import { chooseResponse, scoreMove, settleExchange } from '../src/arena/exchange.js';
import { resolveArenaClipPlayback } from '../src/unreal/techniqueIds.js';

const byId = id => allMoves.find(move => move.id === id);
const published = allMoves.filter(hasRotoEdgeAnimation);
const fighter = { name: 'Player', matches: 120, progress: { 'hip-toss': 5, 'trap-roll-escape': 5 } };
const npc = { name: 'Rival', belt: 'white', difficulty: 42, stripes: 0 };
const turn = { fighter, settings, belt: 'white', draw: 0, variance: 0, timestamp: 1,
  unlockedMoves: published, arenaMoves: published };
const start = position => ({ ...createArenaState(position), npc, active: true, phase: 'selecting', round: 1, log: [] });
const submit = (current, move, options = {}) => settleExchange({
  ...current, phase: 'ordering', selectedMoveId: move.id, order: move.steps,
}, { ...turn, ...options });
const continueWithBasic = (current, id, options) => {
  const action = playerOptions(current, options.unlockedMoves, published).find(move => move.id === id);
  assert.ok(action);
  assert.equal(action.steps, undefined);
  return settleExchange({ ...current, phase: 'selecting' }, { ...turn, ...options, action });
};

test('limited training still allows a continuous positional chain to submission without unlocking anything', () => {
  for (const [opening, id] of [['standing', 'hip-toss'], ['mount-bottom', 'trap-roll-escape']]) {
    const move = byId(id);
    const options = { unlockedMoves: [move] };
    const before = structuredClone(move);
    let state = submit(start(opening), move, options);
    if (id === 'trap-roll-escape') {
      assert.equal(state.position, 'guard-top');
      assert.equal(getPositionForSide(state, 'opponent'), 'guard-bottom');
      state = continueWithBasic(state, 'arena-pass', options);
    }
    assert.equal(state.position, 'side-top');
    assert.equal(getPositionForSide(state, 'opponent'), 'side-bottom');
    assert.equal(state.result.finished, false);
    state = continueWithBasic(state, 'arena-mount', options);
    assert.equal(state.position, 'mount-top');
    assert.equal(state.result.startedFrom, 'side-top');
    assert.equal(moveCall(state.result).text, 'Player advances to mount.');
    assert.equal(resolveArenaClipPlayback(state.result), null);
    assert.equal(state.result.matchPlayerWins, null);
    state = continueWithBasic(state, 'arena-collar-choke', options);
    assert.equal(state.active, false);
    assert.equal(state.result.outcome, 'submission');
    assert.equal(state.result.winnerName, fighter.name);
    assert.equal(moveCall(state.result), null);
    assert.deepEqual(options.unlockedMoves, [before]);
    assert.equal(settleExchange(state, turn), state, 'a second click cannot resolve a finished match');
  }
});

test('every recognized role has a continuation for either athlete even without any matching lessons', () => {
  for (const position of Object.keys(positionLabels)) {
    const current = { ...start(position), round: 2 };
    for (const [side, choices] of [
      ['fighter', playerOptions(current, [], [])],
      ['opponent', npcResponses(current, null, [])],
    ]) {
      assert.ok(choices.length, position);
      for (const move of choices) {
        assert.equal(move.type, 'position');
        assert.ok(move.starts.includes(getPositionForSide(current, side)));
        assert.ok(move.isSubmission || move.endsIn !== getPositionForSide(current, side));
      }
    }
    assert.deepEqual(playerOptions(start(position), [], published), [], 'new matches still require an unlock');
  }
});

test('the first successful submission wins even after losing more than eight exchanges', () => {
  const control = byId('twisting-arm-control');
  const choke = byId('americana-armlock');
  const escape = byId('trap-roll-escape');
  let current = start('mount-top');
  const controlTurn = { unlockedMoves: [control, choke], arenaMoves: [control, choke, escape] };
  for (let round = 1; round <= 12; round++) {
    current = submit(current, control, controlTurn);
    assert.equal(current.position, 'mount-top');
    assert.equal(current.round, round + 1);
    assert.equal(current.active, true);
    assert.equal(current.result.winnerName, null);
  }
  current = submit({ ...current, npc: { ...npc, difficulty: 95 } }, control, controlTurn);
  assert.equal(current.position, 'guard-bottom');
  assert.equal(current.result.startedFrom, 'mount-bottom');
  assert.equal(current.result.actorIsPlayer, false);
  assert.equal(moveCall(current.result).text, 'Rival executes a trap and roll escape.');
  const sweep = byId('elevator-sweep');
  const lock = byId('straight-armlock-mount');
  const options = { unlockedMoves: [sweep, escape], arenaMoves: [sweep, escape, lock] };
  current = submit(current, sweep, options);
  assert.equal(current.position, 'side-bottom', 'rival passes guard');
  current = continueWithBasic(current, 'arena-recover', options);
  assert.equal(current.position, 'mount-bottom', 'rival advances to mount');
  current = submit(current, escape, options);
  assert.equal(current.playerExchanges, 12);
  assert.equal(current.result.matchPlayerWins, false);
  assert.equal(current.result.winnerName, npc.name);
  assert.equal(current.result.winningTechniqueName, lock.name);
  assert.equal(current.phase, 'finished');
});

test('stale or illegal actions do not score, trigger clips or move the fighters', () => {
  const current = { ...start('mount-bottom'), round: 10 };
  for (const move of [byId('hip-toss'), byId('americana-armlock')]) {
    const after = submit(current, move);
    assert.deepEqual(after, { ...current, selectedMoveId: null, order: [], secondsLeft: 0, orderDeadline: null, greeting: false });
  }
  assert.equal(settleExchange(current, { ...turn, action: byId('trap-roll-escape') }), current);
  assert.equal(settleExchange(current, { ...turn, action: { type: 'position', id: 'arena-mount' } }), current);
});

test('resistance without a reply and a defended finish cannot announce a winner', () => {
  const choke = byId('rear-naked-choke');
  const current = start('back-control');
  const resisted = settleExchange({
    ...current, npc: { ...npc, difficulty: 100 }, phase: 'ordering', selectedMoveId: choke.id,
    order: [...choke.steps].reverse(),
  }, turn);
  assert.equal(resisted.result.move, null);
  assert.equal(moveCall(resisted.result), null);
  assert.equal(resisted.result.animationSucceeded, false);
  assert.equal(resisted.result.finished, false);
  assert.equal(resisted.position, 'back-control');
  const weak = { ...settings, algorithm: { ...settings.algorithm, baseTechnique: 0.1, stepAccuracy: 0.1 } };
  const defended = submit({ ...current, npc: { ...npc, difficulty: 1 } }, choke, { settings: weak });
  assert.equal(defended.position, 'back-control');
  assert.equal(defended.active, true);
  assert.equal(defended.result.animationSucceeded, false);
  assert.match(defended.result.headline, /No tap/);
  assert.equal(moveCall(defended.result), null);
  assert.equal(defended.result.matchPlayerWins, null);
});

test('opponent pressure favors an elevator sweep, with no change to its required role', () => {
  const sweep = byId('elevator-sweep');
  const current = { ...start('guard-bottom'), round: 2, order: sweep.steps };
  const pass = chooseResponse(current, sweep, published, settings, 0);
  assert.equal(pass.category, 'pass');
  const score = reply => scoreMove({ ...turn, move: sweep, current, opposingMove: reply }).total;
  assert.ok(score(pass) > score(byId('protect-position')));
  const invalid = scoreMove({ ...turn, move: sweep, current: start('guard-top'), opposingMove: pass });
  assert.equal(invalid.total, 0);
});
