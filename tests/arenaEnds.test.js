import test from 'node:test';
import assert from 'node:assert/strict';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import {
  configuredArenaMoves, sameEndings, updateArenaEnd, updateArenaEndsByStart, validArenaEnd, validEndingsByStart,
} from '../src/moveAvailability.js';
import { createArenaState, getPositionForSide, resolveArenaOutcome } from '../src/arena/outcome.js';
import { positionPose } from '../src/arena/continuity.js';
import { npcResponses, playerOptions } from '../src/arena/positionActions.js';
import { routeResult, techniqueMap, tracePath } from '../src/arena/techniqueMap.js';
import { settleExchange } from '../src/arena/exchange.js';
import { defaultAdminSettings as settings } from '../src/storage.js';

const lesson = id => allMoves.find(move => move.id === id);
const roles = Object.keys(positionLabels);
const state = (role, difficulty) => ({
  ...createArenaState(role), npc: { name: 'Rival', belt: 'white', difficulty },
  active: true, round: 1, log: [], phase: 'ordering',
});
function play(role, id, overrides, difficulty = 1, rules = settings) {
  const arenaMoves = configuredArenaMoves(Object.keys(overrides).map(lesson), undefined, overrides);
  const move = arenaMoves.find(item => item.id === id);
  return settleExchange({ ...state(role, difficulty), selectedMoveId: id, order: move.steps }, {
    fighter: { name: 'Player' }, settings: rules, belt: 'white', draw: 0, variance: 0, timestamp: 1,
    arenaMoves, unlockedMoves: [move],
  });
}

test('an ending can be edited and reset independently of the starts and Training lesson', () => {
  const move = lesson('rear-takedown');
  const starts = { [move.id]: ['clinch'] };
  const prior = { 'basic-kick': 'hold' };
  const ends = updateArenaEnd(prior, move, 'side-bottom');
  assert.deepEqual(ends, { ...prior, [move.id]: 'side-bottom' });
  const [edited] = configuredArenaMoves([move], starts, ends);
  assert.deepEqual(edited.starts, ['clinch']);
  assert.equal(edited.arenaEnd, 'side-bottom');
  assert.equal(edited.lessonStarts, move.starts);
  assert.equal(edited.steps, move.steps);
  assert.equal(move.endsIn, 'mount-top');
  assert.equal(move.arenaEnd, undefined);
  assert.deepEqual(configuredArenaMoves([move], { [move.id]: [] }, ends), []);
  const reset = updateArenaEnd(ends, move, '');
  assert.deepEqual(reset, prior);
  assert.deepEqual(updateArenaEnd({ [move.id]: 'hold' }, move, ''), {});
  assert.equal(configuredArenaMoves([move], {}, reset)[0], move);
  for (const value of ['side', 'constructor', '__proto__', [], null, 0, '']) {
    assert.equal(validArenaEnd(value), false);
    assert.equal(configuredArenaMoves([move], {}, { [move.id]: value })[0], move);
  }
});

test('every technique can settle into every performer role on either side, including strikes and takedowns', () => {
  const starts = Object.fromEntries(allMoves.map(move => [move.id, ['standing']]));
  for (const end of [...roles, 'hold']) {
    const ends = Object.fromEntries(allMoves.map(move => [move.id, end]));
    const moves = configuredArenaMoves(allMoves, starts, ends);
    assert.equal(moves.length, allMoves.length);
    for (const move of moves) {
      const opposingMove = move.id === 'guillotine-defense' ? lesson('guillotine-choke') : lesson('basic-punch');
      for (const side of ['fighter', 'opponent']) {
        const after = resolveArenaOutcome('standing', move, side, { opposingMove });
        assert.deepEqual(after, createArenaState(end === 'hold' ? 'standing' : end, side), move.id + ' ' + side + ' ' + end);
      }
    }
  }
});

test('an override cannot bypass the starting role, a counter requirement or a failed attempt', () => {
  const moves = configuredArenaMoves(allMoves, undefined, {
    'guillotine-defense': 'back-control', 'rear-takedown': 'side-bottom', 'double-leg-takedown': 'turtle-bottom',
  });
  const defense = moves.find(move => move.id === 'guillotine-defense');
  const shot = moves.find(move => move.id === 'rear-takedown');
  assert.deepEqual(resolveArenaOutcome('standing', defense), createArenaState('standing'));
  assert.deepEqual(resolveArenaOutcome('guard-top', shot), createArenaState('guard-top'));
  assert.deepEqual(resolveArenaOutcome('standing', shot, 'fighter', { successful: false }), createArenaState('standing'));
  const current = state('open-guard-bottom', 30);
  const stand = playerOptions(current, moves, moves).find(move => move.id === 'arena-stand-up');
  const counter = npcResponses(current, stand, moves).find(move => move.id === 'double-leg-takedown');
  assert.equal(counter.arenaEnd, 'turtle-bottom');
  assert.equal(resolveArenaOutcome(current, counter, 'opponent', { opposingMove: stand }).position, 'turtle-top');
});

test('only the winner changes roles, including the follow-up options and the pose held after the film', () => {
  const ends = { 'double-leg-takedown': 'back-control', 'rear-takedown': 'side-bottom' };
  const won = play('standing', 'rear-takedown', ends);
  assert.equal(won.position, 'side-bottom');
  assert.equal(won.result.playerWins, true);
  assert.deepEqual(won.result.endPose, positionPose('side-bottom'));
  assert.ok(playerOptions(won, allMoves, allMoves).includes(lesson('headlock-escape-2')));
  const lost = play('standing', 'rear-takedown', ends, 100);
  assert.equal(lost.result.playerWins, false);
  assert.equal(lost.position, 'back-defending');
  assert.equal(getPositionForSide(lost, 'opponent'), 'back-control');
  assert.deepEqual(lost.result.endPose, positionPose('back-defending'));
  const tied = play('standing', 'rear-takedown', ends, 70, { ...settings, categoryWeights: {},
    algorithm: { ...settings.algorithm, baseTechnique: 0, scenarioBonus: 0, stepAccuracy: 3.1 } });
  assert.equal(tied.result.outcome, 'tie');
  assert.equal(tied.position, 'standing');
  const held = play('side-bottom', 'headlock-escape-2', { 'headlock-escape-2': 'hold' });
  assert.equal(held.result.outcome, 'submission');
  assert.equal(held.active, false);
  assert.equal(held.position, 'side-bottom');
  assert.equal(held.result.endPose, held.result.openingPose);
});

test('a submission records the selected role on a tap, and never moves a successful defender', () => {
  const ends = { 'rear-naked-choke': 'back-control' };
  const finished = play('mount-top', 'rear-naked-choke', ends);
  assert.equal(finished.result.finished, true);
  assert.equal(finished.result.matchPlayerWins, true);
  assert.equal(finished.position, 'back-control');
  assert.deepEqual(finished.result.endPose, positionPose('back-control'));
  const defended = play('mount-top', 'rear-naked-choke', ends, 1, { ...settings,
    algorithm: { ...settings.algorithm, baseTechnique: 0, scenarioBonus: 0, stepAccuracy: 1 } });
  assert.equal(defended.result.playerWins, true);
  assert.equal(defended.result.finished, false);
  assert.equal(defended.result.move, null);
  assert.equal(defended.position, 'mount-top');
});

test('the chart updates an already explored sequence and keeps the submission terminal', () => {
  const graph = techniqueMap({}, undefined, { 'rear-naked-choke': 'back-control' });
  const steps = [{ position: 'standing' }, { move: lesson('rear-takedown') }, { move: lesson('rear-naked-choke') }];
  const path = tracePath(graph, steps);
  assert.deepEqual(path.map(step => step.position), ['standing', 'mount-top', 'back-control']);
  assert.ok(path.at(-1).finish);
  const edge = graph['mount-top'].find(item => item.move.id === 'rear-naked-choke');
  assert.equal(routeResult(edge), 'Submission win · Back control');
  const draft = techniqueMap({}, {}, { 'rear-takedown': 'guard-top' });
  assert.deepEqual(tracePath(draft, path).map(step => step.position), ['standing', 'guard-top']);
  assert.equal(tracePath(draft, [...path.slice(0, 2), {}]).at(-1).position, 'guard-bottom');
});

test('draft edits keep explicit choices even when they match the fallback, and remove unchecked starts', () => {
  const move = lesson('rear-takedown');
  const prior = { 'hip-toss': { standing: 'clinch' } };
  const choices = { standing: 'mount-top', 'rear-clinch': 'hold', kneeling: 'guard-top' };
  const edited = updateArenaEndsByStart(prior, move, move.starts, choices);
  assert.deepEqual(edited[move.id], { standing: 'mount-top', 'rear-clinch': 'hold' });
  assert.ok(sameEndings(edited[move.id], { 'rear-clinch': 'hold', standing: 'mount-top' }));
  assert.ok(!sameEndings(edited[move.id], { standing: 'mount-top' }));
  const reset = updateArenaEndsByStart(edited, move, ['standing'], { standing: '' });
  assert.deepEqual(reset, prior);
  assert.deepEqual(prior, { 'hip-toss': { standing: 'clinch' } });
  for (const invalid of [null, [], { mount: 'standing' }, { standing: [] }, { standing: 'unknown' }]) {
    assert.equal(validEndingsByStart(invalid), false);
  }
});

test('all 26 starts resolve independently for both actors without mutating the shared move', () => {
  const move = lesson('hip-toss');
  const starts = { [move.id]: roles };
  const ends = { [move.id]: 'hold' };
  const rules = { [move.id]: Object.fromEntries(roles.map((from, i) => [from, roles[(i + 1) % roles.length]])) };
  const [custom] = configuredArenaMoves([move], starts, ends, rules);
  const graph = techniqueMap({}, starts, ends, rules);
  for (const from of roles) {
    const to = rules[move.id][from];
    const edges = graph[from].filter(edge => edge.move.id === move.id);
    assert.equal(edges.length, 1);
    assert.equal(edges[0].position, to);
    assert.equal(edges[0].move.arenaEnd, to);
    for (const side of ['fighter', 'opponent']) {
      const current = createArenaState(from, side);
      const next = resolveArenaOutcome(current, custom, side);
      assert.deepEqual(next, createArenaState(to, side));
      assert.deepEqual(resolveArenaOutcome(current, custom, side, { successful: false }), current);
    }
  }
  assert.equal(custom.arenaEnd, 'hold');
  assert.equal(move.arenaEndsByStart, undefined);
  assert.deepEqual(move.starts, ['standing']);
});

test('one exception leaves other starts on the technique ending or the curriculum and grants no new starts', () => {
  const id = 'rear-takedown';
  const endings = { [id]: { standing: 'hold', 'mount-top': 'back-control' } };
  for (const fallback of [undefined, 'clinch', 'guard-bottom']) {
    const [move] = configuredArenaMoves([lesson(id)], {}, { [id]: fallback }, endings);
    assert.equal(resolveArenaOutcome('standing', move).position, 'standing');
    assert.equal(resolveArenaOutcome('rear-clinch', move).position, fallback ?? 'mount-top');
    assert.equal(resolveArenaOutcome('mount-top', move).position, 'mount-top');
    assert.equal(playerOptions(state('mount-top', 1), [move], [move]).includes(move), false);
  }
  const graph = techniqueMap({}, {}, {}, { 'rear-naked-choke': { 'mount-top': 'side-bottom' } });
  const result = from => routeResult(graph[from].find(edge => edge.move.id === 'rear-naked-choke'));
  assert.equal(result('mount-top'), 'Submission win · Under side control');
  assert.equal(result('back-control'), 'Submission win');
});

test('the winning fighter uses their own starting role for the next turn and replay, even on an opponent win', () => {
  const id = 'hip-toss';
  const starts = { [id]: ['mount-top', 'mount-bottom'] };
  const endings = { [id]: { 'mount-top': 'side-bottom', 'mount-bottom': 'back-control' } };
  const [move] = configuredArenaMoves([lesson(id)], starts, { [id]: 'standing' }, endings);
  for (const [difficulty, expected, start, end] of [
    [1, true, 'mount-top', 'side-bottom'], [100, false, 'mount-bottom', 'back-control'],
  ]) {
    const after = settleExchange({ ...state('mount-top', difficulty), selectedMoveId: id, order: move.steps }, {
      fighter: { name: 'Player' }, settings, belt: 'white', draw: 0, variance: 0, timestamp: 1,
      arenaMoves: [move], unlockedMoves: [move],
    });
    assert.equal(after.result.playerWins, expected);
    assert.equal(after.result.startedFrom, start);
    assert.equal(after.result.move.arenaEnd, end);
    assert.deepEqual(after.result.end, createArenaState(end, expected ? 'fighter' : 'opponent'));
    assert.deepEqual(after.result.endPose, positionPose(after.position));
    assert.equal(move.arenaEnd, 'standing');
  }
});

test('a standing strike uses its configured ending until the third hit triggers the knockdown', () => {
  const id = 'basic-punch';
  const [move] = configuredArenaMoves([lesson(id)], {}, {}, { [id]: { standing: 'clinch' } });
  for (const [hits, end] of [[0, 'clinch'], [2, 'open-guard-top']]) {
    const after = settleExchange({
      ...state('standing', 1), selectedMoveId: id, order: move.steps, strikesLanded: { fighter: hits, opponent: 0 },
    }, {
      fighter: { name: 'Player' }, settings, belt: 'white', draw: 0, variance: 0, timestamp: 1,
      arenaMoves: [move], unlockedMoves: [move],
    });
    assert.equal(after.position, end);
    assert.equal(after.result.knockdown, hits === 2);
  }
});
