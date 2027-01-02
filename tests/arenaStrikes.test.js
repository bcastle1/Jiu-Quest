import test from 'node:test';
import assert from 'node:assert/strict';
import { allMoves } from '../src/data/curriculum.js';
import { defaultAdminSettings, defaultNpcs, isMoveUnlocked } from '../src/storage.js';
import { configuredArenaMoves, isMoveVisible } from '../src/moveAvailability.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { defendPosition, playerOptions } from '../src/arena/positionActions.js';
import { scoreMove, scoreNpc, settleExchange } from '../src/arena/exchange.js';
import { presentCombat } from '../src/arena/matchText.js';

const byId = id => allMoves.find(move => move.id === id);
const punch = byId('basic-punch');
const kick = byId('basic-kick');
const tackle = byId('basic-tackle');
const shot = byId('double-leg-takedown');
const arena = allMoves.filter(move => isMoveVisible({}, move, 'arena'));
const [kneelingPunch] = configuredArenaMoves([punch], { 'basic-punch': ['kneeling'] });
const fighter = { name: 'Player' };
const start = (position = 'standing') => ({
  ...createArenaState(position), active: true, round: 1, log: [],
  npc: { name: 'Rival', belt: 'white' },
});

// Draw zero selects the first legal reply through the actual weighted chooser.
function play(current, move, reply, difficulty, settings = defaultAdminSettings) {
  const after = settleExchange({
    ...current, phase: 'ordering', selectedMoveId: move.id, order: move.steps,
    npc: { ...current.npc, difficulty },
  }, {
    fighter, belt: 'white', settings, draw: 0, variance: 0, timestamp: 1,
    arenaMoves: [...new Set([reply, move])], unlockedMoves: [move],
  });
  assert.equal(after.result.opponentMoveId, reply.id);
  return after;
}

for (const [move, draw] of [[punch, 0.05], [kick, 0.15]]) {
  test(`a new white belt can land ${move.name} against Ryu, who can counter with a takedown`, () => {
    const current = {
      ...start(), npc: defaultNpcs.find(npc => npc.id === 'npc-ryu'),
      phase: 'ordering', selectedMoveId: move.id, order: move.steps,
    };
    const turn = {
      fighter, belt: 'white', settings: defaultAdminSettings, draw, variance: 0.5, timestamp: 1,
      arenaMoves: arena, unlockedMoves: arena.filter(move => isMoveUnlocked(fighter, move)),
    };
    assert.deepEqual(turn.unlockedMoves, [punch, kick]);
    const hit = settleExchange(current, turn);
    assert.equal(hit.result.opponentMoveId, move.id);
    assert.equal(Math.round(hit.result.playerScore.total), 53);
    assert.equal(hit.strikesLanded.fighter, 1);
    const miss = settleExchange({ ...current, order: [...move.steps].reverse() }, turn);
    assert.equal(miss.result.playerWins, false);
    assert.equal(miss.strikesLanded.fighter, 0);
    assert.equal(miss.strikesLanded.opponent, 1);
    const counter = settleExchange(current, { ...turn, draw: 0.3 });
    assert.equal(counter.result.opponentMoveId, shot.id);
    assert.equal(counter.result.npcScore.total, 97.5);
    assert.equal(counter.position, 'side-bottom');
    assert.equal(counter.strikesLanded.fighter, 0);
  });
}

test('starter strikes keep Drag to Guard available to someone who has only learned ground techniques', () => {
  const novice = { progress: { 'triangle-choke': 5 }, watchedTechniques: ['triangle-choke'] };
  const options = () => playerOptions(start(), arena.filter(move => isMoveUnlocked(novice, move)), arena);
  assert.ok(options().includes(punch));
  assert.ok(options().includes(kick));
  assert.ok(options().some(move => move.id === 'arena-clinch-entry'));
  novice.progress[shot.id] = 5;
  assert.ok(options().some(move => move.id === 'arena-clinch-entry'));
  novice.watchedTechniques.push(shot.id);
  assert.ok(!options().some(move => move.id === 'arena-clinch-entry'));
});

for (const [side, finisher, middle] of [
  ['fighter', punch, kick], ['fighter', kick, punch],
  ['opponent', punch, kick], ['opponent', kick, punch],
]) {
  test(`mixed standing hits ending with ${finisher.name} by the ${side} put only the other fighter down`, () => {
    const other = side === 'fighter' ? 'opponent' : 'fighter';
    const win = side === 'fighter' ? 1 : 98;
    const lose = side === 'fighter' ? 98 : 1;
    const first = play(start(), finisher, finisher, win);
    assert.deepEqual(first.strikesLanded, { [side]: 1, [other]: 0 });
    assert.match(first.result.headline, /1\/3/);
    assert.equal(first.position, 'standing');
    const interrupted = play(first, middle, middle, lose);
    assert.deepEqual(interrupted.strikesLanded, { fighter: 1, opponent: 1 });
    const second = play(interrupted, middle, middle, win);
    assert.match(second.result.headline, /2\/3/);
    assert.equal(second.result.knockdown, false);
    assert.equal(second.position, 'standing');
    const third = play(second, finisher, finisher, win);
    assert.equal(third.result.move.id, finisher.id);
    assert.deepEqual(second.strikesLanded, { [side]: 2, [other]: 1 }, 'previous round is immutable');
    assert.deepEqual(third.strikesLanded, { [side]: 0, [other]: 1 });
    assert.equal(third.result.knockdown, true);
    assert.match(third.result.headline, /3\/3.*knocks .* down/);
    assert.deepEqual(third.result.end, createArenaState('open-guard-top', side));
    assert.equal(getPositionForSide(third, other), 'open-guard-bottom');
    assert.equal(third.result.finished, false);
    assert.equal(third.result.matchPlayerWins, null);
    assert.equal(third.active, true);
    assert.equal(third.phase, 'result');
    const followUps = playerOptions(third, [punch, kick], arena).map(move => move.id);
    assert.ok(followUps.includes(side === 'fighter' ? 'arena-pass' : 'arena-stand-up'));
    assert.ok(!followUps.includes(punch.id));
    assert.ok(!followUps.includes(kick.id));
    const display = presentCombat(third, 'Renamed');
    assert.ok(display.log[0].includes(display.result.headline));
    assert.ok(display.result.headline.includes('Renamed'));
  });
}

// Keep the normal comparison and rounding. A correct order gives 40.419...
// so rounding before multiplying would incorrectly show 60% instead of 61%.
const rates = {
  ...defaultAdminSettings, categoryWeights: {},
  algorithm: { ...defaultAdminSettings.algorithm, baseTechnique: 0, scenarioBonus: 0, stepAccuracy: 1.79 },
};

test('ties, blocked punches and strikes away from standing preserve both counts', () => {
  const strikesLanded = { fighter: 2, opponent: 2 };
  const ready = { ...start(), strikesLanded };
  const tied = play(ready, punch, kick, 40, rates);
  assert.equal(tied.result.outcome, 'tie');
  const defended = play(ready, punch, byId('haymaker-defense'), 98);
  assert.equal(defended.result.defense.moveId, punch.id);
  const kneeling = play({ ...start('kneeling'), strikesLanded }, kneelingPunch, kneelingPunch, 1);
  assert.equal(kneeling.position, 'kneeling');
  for (const after of [tied, defended, kneeling]) {
    assert.deepEqual(after.strikesLanded, { fighter: 2, opponent: 2 });
    assert.equal(after.result.knockdown, false);
  }
});

test('the standing takedown rate gains 50% before rounding on either side of the exchange', () => {
  const ready = { ...start(), strikesLanded: { fighter: 2, opponent: 2 } };
  const player = play(ready, shot, kick, 45, rates);
  assert.equal(player.result.playerWins, true);
  assert.equal(player.position, 'side-top');
  assert.match(player.result.line, /61% vs\..*45%.*\+50%/);
  const rival = play(ready, punch, tackle, 30.4, rates);
  assert.equal(rival.result.playerWins, false);
  assert.equal(rival.position, 'guard-bottom');
  assert.match(rival.result.line, /40% vs\..*46%.*\+50%/);
  for (const after of [player, rival]) {
    assert.deepEqual(after.strikesLanded, { fighter: 2, opponent: 2 });
    assert.equal(after.result.knockdown, false);
    assert.equal(after.result.finished, false);
    assert.equal(presentCombat(after, fighter.name).log[1], after.result.line);
  }
});

test('the published takedown bonus applies to either strike and either side, including zero and older settings', () => {
  const legacy = { ...rates, algorithm: { ...rates.algorithm } };
  delete legacy.algorithm.takedownVsStrikePercent;
  const bonus = percent => ({ ...rates, algorithm: { ...rates.algorithm, takedownVsStrikePercent: percent } });
  for (const strike of [punch, kick]) {
    const player = play(start(), shot, strike, 45, bonus(25));
    const rival = play(start(), strike, tackle, 36, bonus(25));
    assert.match(player.result.line, /51% vs\..*45%.*\+25%/);
    assert.match(rival.result.line, /40% vs\..*45%.*\+25%/);
    assert.equal(player.result.playerWins, true);
    assert.equal(rival.result.playerWins, false);
    const disabled = play(start(), shot, strike, 45, bonus(0));
    assert.equal(disabled.result.playerWins, false);
    assert.doesNotMatch(disabled.result.line, /Takedown vs\. strike|\+\d+%/);
    assert.equal(play(start(), strike, tackle, 36, bonus(0)).result.npcScore.total, 36);
    assert.match(play(start(), shot, strike, 45, legacy).result.line, /61% vs\..*45%.*\+50%/);
  }
  assert.equal(play(start(), kick, shot, 60, bonus(100)).result.npcScore.total, 100);
});

test('Defend Position strength scales the full score before capping, without changing other defenses or repeat limits', () => {
  const current = { ...start(), round: 2 };
  current.npc.difficulty = 90;
  const sit = playerOptions(current, [], []).find(move => move.id === 'arena-sit-guard');
  const legacy = { ...defaultAdminSettings, algorithm: { ...defaultAdminSettings.algorithm } };
  delete legacy.algorithm.defendPositionPercent;
  const streak = { moveId: defendPosition.id, count: 3 };
  for (const [score, normal, half] of [[scoreMove, 76, 58], [scoreNpc, 91, 77]]) {
    const rate = (settings, move = defendPosition, match = current) => score({
      move, current: match, fighter: { matches: 1000 }, belt: 'black', variance: 0, settings,
    }).total;
    // Raising the category weight puts both raw scores above 100 before scaling.
    const boosted = percent => ({
      ...legacy, algorithm: { ...legacy.algorithm, defendPositionPercent: percent },
      categoryWeights: { ...legacy.categoryWeights, defense: 1.6 },
    });
    assert.equal(Math.round(rate(legacy)), normal);
    assert.equal(rate(legacy), rate(defaultAdminSettings));
    assert.equal(rate(boosted(100)), 100);
    assert.equal(Math.round(rate(boosted(50))), half);
    assert.equal(rate(boosted(0)), 0);
    assert.equal(rate(boosted(0), sit), rate(boosted(100), sit));
    assert.equal(rate(boosted(200), defendPosition, { ...current, arenaStreak: streak, opponentStreak: streak }), 0);
  }
});

test('boosted rates cap at 100% and a strike can still beat a takedown', () => {
  assert.equal(play(start(), shot, punch, 10).result.playerScore.total, 100);
  assert.equal(play(start(), punch, shot, 85).result.npcScore.total, 100);
  const hit = play(start(), punch, shot, 20, rates);
  assert.equal(hit.result.playerWins, true);
  assert.deepEqual(hit.strikesLanded, { fighter: 1, opponent: 0 });
  const tie = play(start(), shot, kick, 61, rates);
  assert.equal(tie.result.outcome, 'tie');
  assert.deepEqual(tie.strikesLanded, { fighter: 0, opponent: 0 });
});

test('no boost for an illegal strike, another takedown, or a kneeling exchange', () => {
  const illegal = { ...kick, starts: ['clinch'] };
  for (const [position, opposingMove] of [['standing', illegal], ['standing', shot], ['kneeling', kneelingPunch]]) {
    const current = { ...start(position), order: tackle.steps };
    const options = { current, move: tackle, settings: rates, variance: 0, fighter, belt: 'white' };
    for (const score of [scoreMove, scoreNpc]) {
      assert.equal(score({ ...options, opposingMove }).total, score(options).total);
    }
  }
  assert.doesNotMatch(play(start(), shot, tackle, 45, rates).result.line, /\+50%/);
});
