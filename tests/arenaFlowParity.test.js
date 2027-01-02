import assert from 'node:assert/strict';
import test from 'node:test';
import { BELTS, allMoves, positionLabels } from '../src/data/curriculum.js';
import { isMoveVisible } from '../src/moveAvailability.js';
import { defaultAdminSettings as settings, isMoveUnlocked } from '../src/storage.js';
import { chooseResponse, settleExchange } from '../src/arena/exchange.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { npcResponses, playerOptions } from '../src/arena/positionActions.js';
import { techniqueMap } from '../src/arena/techniqueMap.js';

const roles = Object.keys(positionLabels);
const byId = id => allMoves.find(move => move.id === id);
const ids = moves => moves.map(move => move.id).sort();
const lessons = moves => moves.filter(move => move.type !== 'position');
const availabilityFor = include => Object.fromEntries(allMoves.map(({ id }) => [id, { arena: include(id) }]));
const only = (...ids) => availabilityFor(id => ids.includes(id));
const configurations = {
  defaults: {},
  full: availabilityFor(() => true),
  // An active match can outlive the publication that enabled its first move.
  disabled: only(),
  counters: only('basic-punch', 'haymaker-defense', 'guillotine-choke', 'guillotine-defense'),
  'missing attacks': only('guillotine-defense', 'haymaker-defense', 'standing-headlock-defense', 'hip-toss'),
  'previews and holds': availabilityFor(id => byId(id).preview || ['protect-position', 'twisting-arm-control'].includes(id)),
};

const currentAt = (position, belt = 'black') => ({
  ...createArenaState(position), active: true, round: 12, phase: 'selecting', log: [],
  npc: { name: 'Rival', belt, difficulty: 42 },
});

function route(graph, role, move) {
  const edge = graph[role].find(edge => edge.move.id === move.id);
  assert.ok(edge?.enabled, `Arena offers ${move.id} from ${role} but the chart has no active route`);
  assert.equal(edge.from, role);
  assert.equal(edge.move.isSubmission, move.isSubmission);
  return edge;
}

// Use the real weighted chooser, finding a draw inside each response's interval.
// No duplicated weights, random trials or replacement of the NPC decision.
function drawFor(current, move, arenaMoves, replies, index) {
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const draw = (low + high) / 2;
    const chosen = chooseResponse(current, move, arenaMoves, settings, draw);
    const actual = replies.indexOf(chosen);
    assert.notEqual(actual, -1, 'the rival must draw from its actual legal replies');
    if (actual === index) return draw;
    if (actual < index) low = draw;
    else high = draw;
  }
  assert.fail('unreachable rival reply ' + replies[index].id);
}

// Change only scoring inputs to exercise each winner beyond the old round cap.
// A counter facing the wrong attack must still lose.
function play(current, move, reply, unlockedMoves, arenaMoves, draw, favorPlayer) {
  const action = move.type === 'position' ? move : null;
  const state = {
    ...current, phase: action ? 'selecting' : 'ordering',
    selectedMoveId: action ? null : move.id, order: move.steps ?? [],
    npc: { ...current.npc, difficulty: favorPlayer ? 1 : 100 },
  };
  const turn = {
    fighter: { name: 'Player' }, belt: 'white', unlockedMoves, arenaMoves, action, draw,
    chanceRoll: favorPlayer ? 0.25 : 0.75,
    variance: 0, timestamp: 1, settings: favorPlayer ? settings : {
      ...settings, algorithm: { ...settings.algorithm, baseTechnique: 0.1, stepAccuracy: 0.1 },
    },
  };
  const after = settleExchange(state, turn);
  const { result, position, topSide, controlSide } = after;
  assert.deepEqual(result.start, createArenaState(current.position));
  assert.deepEqual(result.end, { position, topSide, controlSide });
  assert.equal(result.fighterMoveId, move.id);
  assert.equal(result.opponentMoveId, reply?.id ?? null);
  return after;
}

function checkResult(graph, after, edge, actor, unlocked, arenaMoves) {
  const { result, position, topSide, controlSide } = after;
  const label = `${actor}: ${edge.move.id} from ${edge.from}`;
  assert.equal(result.move?.id, edge.move.id, label);
  assert.equal(result.actorIsPlayer, actor === 'fighter', label);
  assert.equal(result.startedFrom, edge.from, label);
  assert.deepEqual({ position, topSide, controlSide }, createArenaState(edge.position, actor), label);
  assert.equal(getPositionForSide(after, actor), edge.position, label);
  const finish = edge.move.isSubmission;
  assert.equal(result.finished, finish, label);
  assert.equal(after.active, !finish, label);
  assert.equal(after.phase, finish ? 'finished' : 'result', label);
  assert.equal(result.winnerName, finish ? (actor === 'fighter' ? 'Player' : 'Rival') : null, label);
  if (finish) {
    assert.equal(result.winningTechniqueName, edge.move.name, label);
    assert.equal(settleExchange(after, {}), after, 'a finish is terminal');
    return;
  }
  assert.equal(after.round, result.round + 1, label);
  const next = { ...after, phase: 'selecting' };
  const choices = playerOptions(next, unlocked, arenaMoves);
  assert.ok(choices.length, label);
  for (const choice of choices) route(graph, next.position, choice);
  const replies = npcResponses(next, choices[0], arenaMoves);
  assert.ok(replies.length, label);
  for (const reply of replies) route(graph, getPositionForSide(next, 'opponent'), reply);
}

for (const [name, availability] of Object.entries(configurations)) {
  test(`chart and Arena agree for every role, player option and rival response with ${name}`, () => {
    const graph = techniqueMap(availability);
    const arenaMoves = allMoves.filter(move => isMoveVisible(availability, move, 'arena'));
    const novice = { progress: { 'hip-toss': 5 }, watchedTechniques: ['hip-toss'] };
    const limited = arenaMoves.filter(move => isMoveUnlocked(novice, move));
    assert.deepEqual(Object.keys(graph).sort(), [...roles].sort());
    for (const role of roles) {
      const current = currentAt(role);
      const rivalRole = getPositionForSide(current, 'opponent');
      const enabled = graph[role].filter(edge => edge.enabled);
      const trained = playerOptions(current, arenaMoves, arenaMoves);
      assert.deepEqual(ids(trained), ids(enabled.filter(edge => !edge.conditional).map(edge => edge.move)), role);
      // A fighter may know only the opening technique. Conditional basics
      // should fill gaps without granting any extra curriculum unlocks.
      for (const unlocked of [arenaMoves, limited]) {
        const options = playerOptions(current, unlocked, arenaMoves);
        assert.ok(options.length, role);
        for (const move of options) {
          const player = route(graph, role, move);
          if (move.type !== 'position') assert.ok(unlocked.includes(move), move.id);
          const replies = npcResponses(current, move, arenaMoves);
          assert.ok(replies.length, rivalRole);
          if (player.threat) assert.ok(replies.includes(player.threat), 'the counter has a possible attack');
          for (const [index, reply] of replies.entries()) {
            const rival = route(graph, rivalRole, reply);
            assert.ok(!reply.preview, reply.id);
            if (rival.threat) assert.equal(rival.threat.id, move.id);
            const draw = drawFor(current, move, arenaMoves, replies, index);
            const after = play(current, move, reply, unlocked, arenaMoves, draw, true);
            if (move.id === 'arena-defend' && reply.id === 'arena-defend') {
              for (const held of [after, play(current, move, reply, unlocked, arenaMoves, draw, false)]) {
                assert.equal(held.result.outcome, 'tie');
                assert.deepEqual(held.result.start, held.result.end);
                assert.equal(held.round, current.round + 1);
              }
              continue;
            }
            if (player.threat && player.threat.id !== reply.id) {
              assert.equal(after.result.playerScore.total, 0);
              assert.equal(after.result.actorIsPlayer, false);
            } else {
              checkResult(graph, after, player, 'fighter', unlocked, arenaMoves);
            }
            const rivalWin = play(current, move, reply, unlocked, arenaMoves, draw, false);
            checkResult(graph, rivalWin, rival, 'opponent', unlocked, arenaMoves);
          }
        }
      }
    }
  });
}

test('every belt filters chart replies by rank, preview status, exact role and actual attack', () => {
  const graph = techniqueMap(configurations.full);
  for (const belt of BELTS) {
    for (const role of roles) {
      const current = currentAt(role, belt);
      const other = getPositionForSide(current, 'opponent');
      for (const choice of playerOptions(current, allMoves, allMoves)) {
        const replies = npcResponses(current, choice, allMoves);
        const expected = graph[other].filter(edge => edge.enabled && !edge.move.preview
          && BELTS.indexOf(edge.move.belt) <= Math.max(1, BELTS.indexOf(belt) + 1)
          && (!edge.threat || edge.threat.id === choice.id));
        assert.deepEqual(ids(lessons(replies)), ids(lessons(expected.map(edge => edge.move))),
          `${belt} rival in ${other} against ${choice.id}`);
      }
    }
  }
});

test('a hidden attack and a queued position action cannot execute from stale ordering state', () => {
  const current = currentAt('standing');
  const toss = byId('hip-toss');
  const [basic] = playerOptions(current, [], []);
  assert.equal(basic.type, 'position');
  const options = playerOptions(current, [toss], []);
  assert.ok(!options.includes(toss));
  for (const move of [toss, basic]) {
    const ordering = { ...current, phase: 'ordering', selectedMoveId: move.id, order: move.steps ?? [] };
    const next = settleExchange(ordering, {
      fighter: { name: 'Player' }, belt: 'black', settings, unlockedMoves: [toss], arenaMoves: [],
      draw: 0, variance: 0, timestamp: 1,
    });
    assert.equal(next.phase, 'selecting', move.id);
    assert.equal(next.round, current.round);
    assert.equal(next.position, current.position);
    assert.ok(!next.result);
  }
});

test('a resisted opening move records the attempt, no rival technique and no change of control', () => {
  const current = { ...currentAt('back-control'), round: 1 };
  const choke = byId('rear-naked-choke');
  const after = play(current, choke, null, [choke], [choke], 0, false);
  assert.equal(after.result.move, null);
  assert.deepEqual(after.result.start, after.result.end);
  assert.equal(after.result.finished, false);
  assert.equal(after.result.winnerName, null);
});
