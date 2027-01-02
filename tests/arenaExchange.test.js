import test from 'node:test';
import assert from 'node:assert/strict';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';
import { createFighter, defaultAdminSettings as settings, withMatchResult } from '../src/storage.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { exchangeCall, moveCall } from '../src/arena/matchCalls.js';
import { matchIntroduction, presentCombat } from '../src/arena/matchText.js';
import { defendPosition, npcResponses, playerOptions } from '../src/arena/positionActions.js';
import { scoreMove, scoreNpc, settleExchange } from '../src/arena/exchange.js';
import { applyArenaSettings } from '../src/arena/liveMatch.js';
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

test('Defend Position works for either athlete in every role without advancing or replacing a fallback', () => {
  for (const position of Object.keys(positionLabels)) {
    const current = { ...start(position), round: 2, strikesLanded: { fighter: 2, opponent: 1 } };
    const choices = playerOptions(current, [], []);
    assert.ok(choices.includes(defendPosition));
    const advance = choices.find(move => move !== defendPosition);
    assert.ok(advance);
    for (const playerWins of [true, false]) {
      const action = playerWins ? defendPosition : advance;
      const after = settleExchange({ ...current, npc: { ...npc, difficulty: playerWins ? 1 : 100 } },
        { ...turn, arenaMoves: [], unlockedMoves: [], action, draw: playerWins ? 0 : 0.999 });
      assert.equal(after.result.playerWins, playerWins, position);
      assert.equal(after.result.move, defendPosition);
      assert.deepEqual(after.result.start, after.result.end);
      assert.equal(after.result.endPose, after.result.openingPose);
      assert.deepEqual(after.strikesLanded, current.strikesLanded);
      assert.equal(after.result.animationSucceeded, false);
      assert.equal(after.round, 3);
      assert.equal(after.phase, 'result');
      assert.match(after.result.headline, /holds position/);
    }
  }
});

test('defense attempts count through misses and role changes, lose on the fourth, and reset with a new move', () => {
  const punch = byId('basic-punch');
  const options = { ...turn, arenaMoves: [punch], unlockedMoves: [punch] };
  const defend = (current, difficulty) => settleExchange({
    ...current, phase: 'selecting', npc: { ...npc, difficulty },
  }, { ...options, action: defendPosition });
  let match = start('standing');
  for (const count of [1, 2, 3]) {
    match = defend(match, count === 2 ? 100 : 1);
    assert.equal(match.result.playerWins, count !== 2);
    assert.deepEqual(match.arenaStreak, { moveId: defendPosition.id, count });
  }
  // Even a fourth punch cannot rescue the defender, or land another strike.
  const fourth = defend(match, 1);
  assert.equal(fourth.result.playerWins, false);
  assert.equal(fourth.result.playerScore.total, 0);
  assert.equal(fourth.result.move, null);
  assert.equal(fourth.npcExchanges, match.npcExchanges + 1);
  assert.deepEqual(fourth.strikesLanded, match.strikesLanded);
  assert.match(fourth.result.line, /lost the exchange/);
  const changed = submit(fourth, punch, options);
  assert.equal(defend(changed, 1).arenaStreak.count, 1);
  const guard = { ...match, ...createArenaState('guard-top') };
  const swept = defend(guard, 1);
  assert.equal(swept.result.playerWins, false);
  assert.equal(swept.position, 'guard-bottom');
  assert.equal(defend(swept, 1).result.playerWins, false);
});

test('a fourth rival defense costs the exchange but cannot make a failed guard break succeed', () => {
  const streak = { moveId: defendPosition.id, count: 3 };
  const current = { ...start('guard-top'), round: 4, opponentStreak: streak };
  const action = playerOptions(current, [], []).find(move => move.id === 'arena-break-guard');
  const options = { ...turn, arenaMoves: [], unlockedMoves: [], draw: 0.999 };
  const after = settleExchange(current, { ...options, action, chanceRoll: 0.9 });
  assert.equal(after.result.opponentMoveId, defendPosition.id);
  assert.equal(after.result.playerWins, true);
  assert.equal(after.result.move, null);
  assert.equal(after.position, current.position);
  assert.match(after.result.line, /Failed.*lost the exchange/);
  const both = settleExchange({ ...current, arenaStreak: streak }, { ...options, action: defendPosition });
  assert.equal(both.result.playerWins, null);
  assert.deepEqual([both.playerExchanges, both.npcExchanges], [0, 0]);
  assert.equal(both.position, current.position);
});

test('the optional Protect Your Position lesson cannot reset immediate defense attempts', () => {
  const lesson = byId('protect-position');
  const options = { ...turn, arenaMoves: [byId('basic-punch'), lesson], unlockedMoves: [lesson] };
  const before = { ...start('standing'), arenaStreak: { moveId: defendPosition.id, count: 2 } };
  const third = submit(before, lesson, options);
  assert.equal(third.arenaStreak.count, 3);
  const fourth = settleExchange({ ...third, phase: 'selecting' }, { ...options, action: defendPosition });
  assert.equal(fourth.result.playerWins, false);
  assert.equal(fourth.result.playerScore.repeatLimit, true);
});

test('the fourth consecutive attempt fails even after a miss, until a different attempt settles', () => {
  const hold = byId('protect-position');
  const punch = byId('basic-punch');
  const options = { arenaMoves: [hold, punch], unlockedMoves: [hold, punch] };
  let match = start('standing');
  for (const count of [1, 2, 3]) {
    match = submit({ ...match, npc: { ...npc, difficulty: count === 2 ? 100 : 0 } }, hold,
      { ...options, arenaMoves: count === 2 ? [punch, hold] : options.arenaMoves });
    assert.equal(match.result.playerWins, count !== 2);
    assert.ok(match.result.playerScore.total > 0);
    assert.deepEqual(match.arenaStreak, { moveId: hold.id, count });
  }
  const timed = { ...match, orderDeadline: 30000, orderDurationMs: 30000 };
  const fourth = submit(timed, hold, { ...options, submittedAt: 0 });
  assert.equal(fourth.result.playerWins, false);
  assert.equal(fourth.result.playerScore.total, 0);
  assert.equal(fourth.result.submission.rate, '0%');
  assert.equal(fourth.playerExchanges, match.playerExchanges);
  assert.match(fourth.result.line, /Repeat limit reached.*0%/);
  assert.match(presentCombat(fourth, fighter.name).log[1], /Repeat limit reached/);
  assert.equal(settleExchange(fourth, turn), fourth, 'duplicate submission is ignored');
  assert.equal(submit(fourth, hold, options).result.playerScore.total, 0);
  const invalid = submit(fourth, byId('hip-toss'), options);
  assert.deepEqual(invalid.arenaStreak, fourth.arenaStreak, 'unavailable selection does not reset the count');
  const different = submit({ ...invalid, npc: { ...npc, difficulty: 100 } }, punch, options);
  assert.equal(different.result.playerWins, false);
  assert.deepEqual(different.arenaStreak, { moveId: punch.id, count: 1 });
  assert.ok(submit(different, hold, options).result.playerScore.total > 0);
});

test('an opponent repeating the same move in a match fails on the fourth and resets only by switching moves', () => {
  const hold = byId('protect-position');
  const punch = byId('basic-punch');
  const options = { arenaMoves: [hold, punch], unlockedMoves: [hold, punch] };
  let match = start('standing');
  for (const count of [1, 2, 3]) {
    match = submit({ ...match, npc: { ...npc, difficulty: count === 2 ? 0 : 100 } }, count === 2 ? punch : hold, options);
    assert.equal(match.result.playerWins, count === 2);
    assert.deepEqual(match.opponentStreak, { moveId: hold.id, count });
    assert.ok(match.result.npcScore.total > 0);
  }
  const fourth = submit(match, punch, options);
  assert.equal(fourth.result.playerWins, true);
  assert.equal(fourth.result.npcScore.total, 0);
  assert.equal(fourth.result.move.id, punch.id);
  assert.equal(fourth.npcExchanges, match.npcExchanges);
  assert.match(fourth.result.line, /Rival · .* 0%. Rival reached the repeat limit/);
  assert.match(presentCombat(fourth, 'Player', { ...npc, name: 'Another' }).log[1], /Another reached the repeat limit/);
  const fifth = submit(fourth, hold, options);
  assert.equal(fifth.result.npcScore.total, 0);
  const changed = submit(fifth, hold, { ...options, arenaMoves: [punch, hold] });
  assert.deepEqual(changed.opponentStreak, { moveId: punch.id, count: 1 });
  assert.ok(submit(changed, hold, options).result.npcScore.total > 0);
});

test('a fourth opponent submission cannot end the match, even across rematches', () => {
  const choke = byId('guillotine-choke');
  const hold = byId('protect-position');
  const options = { arenaMoves: [choke, hold], unlockedMoves: [hold] };
  let opponentStreak;
  for (const count of [1, 2, 3, 4]) {
    const match = submit({ ...start('standing'), opponentStreak, npc: { ...npc, difficulty: 100 } }, hold, options);
    opponentStreak = match.opponentStreak;
    assert.equal(match.result.opponentMoveId, choke.id);
    assert.equal(match.result.finished, count < 4);
    assert.equal(match.result.matchPlayerWins, count < 4 ? false : null);
    if (count === 4) {
      assert.equal(match.result.playerWins, true);
      assert.equal(match.result.npcScore.total, 0);
      assert.equal(match.result.defense, null);
      assert.equal(match.position, 'standing');
    }
  }
});

test('both fourth attempts hold position without a win, animation or knockdown for either side', () => {
  const punch = byId('basic-punch');
  const streak = { moveId: punch.id, count: 3 };
  const before = {
    ...start('standing'), arenaStreak: streak, opponentStreak: streak, strikesLanded: { fighter: 2, opponent: 2 },
  };
  const after = submit(before, punch, { arenaMoves: [punch], unlockedMoves: [punch] });
  assert.deepEqual([after.result.playerScore.total, after.result.npcScore.total], [0, 0]);
  assert.deepEqual([after.playerExchanges, after.npcExchanges], [0, 0]);
  assert.equal(after.result.playerWins, null);
  assert.equal(after.result.move, null);
  assert.equal(after.result.animationSucceeded, false);
  assert.equal(after.result.knockdown, false);
  assert.equal(exchangeCall(after.result), null);
  assert.deepEqual(after.strikesLanded, before.strikesLanded);
  assert.equal(after.position, 'standing');
  assert.equal(after.active, true);
});

test('a missed fixed-odds action cannot award a blocked sweep and passive resistance does not count', () => {
  const sweep = byId('elevator-sweep');
  const current = { ...start('guard-top'), round: 2, opponentStreak: { moveId: sweep.id, count: 3 } };
  const action = playerOptions(current, [], []).find(move => move.id === 'arena-break-guard');
  const after = settleExchange(current, { ...turn, action, chanceRoll: 0.9, arenaMoves: [sweep], unlockedMoves: [] });
  assert.equal(after.result.playerWins, null);
  assert.equal(after.npcExchanges, 0);
  assert.equal(after.position, current.position);
  assert.match(after.result.line, /50% chance · Failed.*0%.*repeat limit/);
  const arm = byId('americana-armlock');
  const resisted = submit({ ...start('mount-top'), opponentStreak: current.opponentStreak }, arm,
    { arenaMoves: [arm], unlockedMoves: [arm] });
  assert.equal(resisted.result.opponentMoveId, null);
  assert.ok(resisted.result.npcScore.total > 0);
  assert.deepEqual(resisted.opponentStreak, current.opponentStreak);
});

test('a submission cannot win a fourth match in a row even with a perfect order and maximum bonuses', () => {
  const choke = byId('guillotine-choke');
  const options = {
    arenaMoves: [choke], unlockedMoves: [choke], submittedAt: 0, belt: 'black',
    fighter: { ...fighter, matches: 1000, progress: { [choke.id]: 50 } },
  };
  let arenaStreak;
  for (const attempt of [1, 2, 3, 4]) {
    const match = submit({
      ...start('standing'), npc: { ...npc, id: 'rival-' + attempt, difficulty: 1 },
      arenaStreak, orderDeadline: 30000, orderDurationMs: 30000,
    }, choke, options);
    arenaStreak = match.arenaStreak;
    if (attempt < 4) {
      assert.equal(match.result.matchPlayerWins, true);
    } else {
      assert.equal(match.result.playerScore.total, 0);
      assert.equal(match.result.playerWins, false);
      assert.equal(match.result.finished, false);
      assert.equal(match.result.winningTechniqueName, null);
      assert.equal(match.result.animationSucceeded, false);
    }
  }
});

test('the repeat limit overrides both defensive tie wins and fixed odds', () => {
  const defense = byId('protect-position');
  const punch = byId('basic-punch');
  const stopped = submit({
    ...start('standing'), npc: { ...npc, difficulty: 0 }, arenaStreak: { moveId: defense.id, count: 3 },
  }, defense, {
    arenaMoves: [punch, defense], unlockedMoves: [defense],
    settings: { ...settings, algorithm: { ...settings.algorithm, scenarioBonus: 0 } },
  });
  assert.equal(stopped.result.npcScore.total, 0);
  assert.equal(stopped.result.playerWins, false);
  assert.equal(stopped.result.move.id, punch.id);
  const guard = { ...start('guard-top'), round: 2, arenaStreak: { moveId: 'arena-break-guard', count: 3 } };
  const action = playerOptions(guard, [], []).find(move => move.id === 'arena-break-guard');
  const blocked = settleExchange(guard, { ...turn, action, chanceRoll: 0, arenaMoves: [], unlockedMoves: [] });
  assert.equal(blocked.result.playerWins, false);
  assert.match(blocked.result.line, /Repeat limit reached.*0% chance · Failed/);
  assert.doesNotMatch(blocked.result.line, /50%/);
});

test('Arena resistance retains its original belt defaults and explicit ratings, independent of leaderboard limits', () => {
  const resistance = rival => scoreNpc({ current: { npc: rival }, settings, variance: 0 }).total;
  for (const [belt, base] of Object.entries({ white: 42, blue: 58, purple: 70, brown: 80, black: 90 })) {
    const guest = { belt, promotionGuest: true };
    assert.equal(resistance(guest), base);
    const record = withMatchResult(createFighter(), { finished: true, matchPlayerWins: true }, 'easy', 1, null, guest);
    assert.equal(record.rivalDifficultyWon, base - 20);
  }
  assert.equal(resistance({}), 44);
  for (const difficulty of [0, 20, 73, 98, 100]) assert.equal(resistance({ belt: 'purple', difficulty }), difficulty);
});

// Use the real chooser and scoring path. A correct order earns exactly 70%
// or exceeds the 100% cap, independent of the technique's category.
function tiedExchange(current, selectedId, replyId, rate) {
  const selected = byId(selectedId);
  const after = submit({ ...current, npc: { ...npc, difficulty: rate } }, selected, {
    fighter: { name: fighter.name }, arenaMoves: [...new Set([byId(replyId), selected])], unlockedMoves: [selected],
    settings: { ...settings, categoryWeights: {}, algorithm: {
      ...settings.algorithm, baseTechnique: 0, scenarioBonus: 0, stepAccuracy: rate === 100 ? 5 : 3.1,
    } },
  });
  assert.equal(after.result.opponentMoveId, replyId);
  assert.equal(after.result.playerScore.total, rate);
  assert.equal(after.result.npcScore.total, rate);
  return after;
}

test('a single defense or escape wins a tied exchange for either side at 70% and 100%', () => {
  for (const rate of [70, 100]) {
    for (const [position, selected, reply, playerWins, end] of [
      ['standing', 'guillotine-defense', 'guillotine-choke', true, 'side-top'],
      ['standing', 'guillotine-choke', 'guillotine-defense', false, 'side-bottom'],
      ['mount-bottom', 'trap-roll-escape', 'americana-armlock', true, 'guard-top'],
      ['mount-top', 'americana-armlock', 'trap-roll-escape', false, 'guard-bottom'],
    ]) {
      const after = tiedExchange(start(position), selected, reply, rate);
      const { result } = after;
      assert.equal(result.playerWins, playerWins);
      assert.equal(result.move.id, playerWins ? selected : reply);
      assert.equal(result.defense.defenderIsPlayer, playerWins);
      assert.deepEqual(result.end, createArenaState(end));
      assert.equal(result.matchPlayerWins, null);
      assert.equal(after.active, true);
      assert.deepEqual([after.playerExchanges, after.npcExchanges], playerWins ? [1, 0] : [0, 1]);
      assert.match(result.line, /Defense wins the tie/);
      assert.ok(exchangeCall(result).text.startsWith(playerWins ? 'Player defends' : 'Rival defends'));
    }
  }
});

test('ties without a unique defense preserve the pose and roles, award nothing and allow another turn', () => {
  for (const rate of [70, 100]) {
    for (const [position, selected, reply] of [
      ['guard-top', 'kimura-guard', 'triangle-choke'],
      ['guard-bottom', 'kimura-guard', 'kimura-guard'],
      ['mount-bottom', 'elbow-escape-mount', 'protect-position'],
      ['back-defending', 'protect-position', 'protect-position'],
      ['standing', 'hip-toss', 'double-leg-takedown'],
      ['standing', 'hip-toss', 'guillotine-choke'],
    ]) {
      const before = { ...start(position), playerExchanges: 2, npcExchanges: 3, round: 6 };
      const after = tiedExchange(before, selected, reply, rate);
      const { result } = after;
      assert.equal(result.outcome, 'tie');
      assert.equal(result.finished, false);
      assert.deepEqual(result.end, createArenaState(position));
      assert.equal(result.openingPose, result.endPose);
      assert.equal(result.animationSucceeded, false);
      for (const key of ['playerWins', 'actorIsPlayer', 'actorName', 'otherName', 'winnerName',
        'matchPlayerWins', 'winningTechniqueName', 'startedFrom', 'move', 'defense']) assert.equal(result[key], null, key);
      assert.equal(exchangeCall(result), null);
      assert.equal(resolveArenaClipPlayback(result), null);
      assert.equal(withMatchResult(fighter, result, 'easy', 1, null, after.npc), fighter);
      assert.deepEqual([after.playerExchanges, after.npcExchanges, after.round], [2, 3, 7]);
      assert.equal(after.phase, 'result');
      assert.equal(after.active, true);
      assert.equal(after.selectedMoveId, null);
      assert.equal(after.orderDeadline, null);
      const renamed = presentCombat(after, 'Alex');
      assert.match(renamed.log[0], /Exchange tied/);
      assert.match(renamed.result.line, /^Alex .* vs\. Rival /);
      assert.equal(renamed.log[1], renamed.result.line);
      const next = submit(after, byId(selected), { unlockedMoves: [byId(selected)], arenaMoves: [byId(selected)] });
      assert.equal(next.result.round, 7);
      assert.deepEqual(next.result.start, result.end);
    }
  }
});

test('the displayed percentages decide ties, while a higher percentage still wins normally', () => {
  const toss = byId('hip-toss'), shot = byId('double-leg-takedown');
  const play = difficulty => submit({ ...start('standing'), npc: { ...npc, difficulty } }, toss, {
    fighter: { ...fighter, progress: {} }, arenaMoves: [shot, toss], unlockedMoves: [toss],
  });
  const tied = play(69).result;
  assert.notEqual(tied.playerScore.total, tied.npcScore.total);
  assert.match(tied.line, /83% vs\. Rival .*83%/);
  assert.equal(tied.playerWins, null);
  assert.equal(play(68).result.move, toss);
  assert.equal(play(70).result.move, shot);
});

test('live mode and timer edits keep the original start and score the current sequence once', () => {
  const toss = byId('hip-toss');
  const timing = { defaultArenaMode: 'traditional', arenaSeconds: { easy: 30, traditional: 20, legendary: 10 } };
  const active = { ...start('standing'), phase: 'ordering', selectedMoveId: toss.id, order: toss.steps,
    arenaMode: 'easy', publishedMode: 'traditional', orderDurationMs: 30000, orderDeadline: 45000, secondsLeft: 25 };
  assert.equal(applyArenaSettings(active, timing, npc, fighter, 20000), active, 'keep a manual mode on unrelated saves');
  const changed = { ...timing, defaultArenaMode: 'legendary' };
  const shorter = applyArenaSettings(active, changed, npc, fighter, 20000);
  assert.equal(shorter.arenaMode, 'legendary');
  assert.equal(shorter.orderDeadline, 25000);
  assert.equal(shorter.secondsLeft, 5);
  const resize = seconds => ({ ...changed, arenaSeconds: { ...timing.arenaSeconds, legendary: seconds } });
  const longer = applyArenaSettings(shorter, resize(40), npc, fighter, 21250);
  assert.equal(longer.orderDeadline, 55000);
  assert.equal(longer.secondsLeft, 34);
  assert.equal(longer.order, active.order);
  const options = { ...turn, arenaMoves: [toss], unlockedMoves: [toss], submittedAt: 25000 };
  assert.equal(settleExchange(longer, options).result.submission.bonus, '+9 percentage points');
  const expired = applyArenaSettings(longer, resize(4), npc, fighter, 25000);
  assert.equal(expired.secondsLeft, 0);
  const result = settleExchange(expired, options);
  assert.match(result.result.submission.timeLabel, /Auto-submitted/);
  assert.equal(result.result.submission.bonus, '+0 percentage points');
  assert.equal(settleExchange(result, options), result);
  const finishing = { ...result, active: false, result: { finished: true } };
  assert.equal(applyArenaSettings(finishing, timing, npc, fighter, 25000), finishing);
  const earned = { ...finishing, earnedBreakdown: { mode: 'legendary', total: 111 } };
  const rematch = applyArenaSettings(earned, timing, npc, fighter, 25000);
  assert.equal(rematch.arenaMode, 'traditional');
  assert.equal(rematch.earnedBreakdown, earned.earnedBreakdown);
});

test('an active rival uses the latest stripes, belt and difficulty with the fighter’s opening eligibility', () => {
  const timing = { defaultArenaMode: 'easy', arenaSeconds: { easy: 30 } };
  const active = { ...start('standing'), npc: { ...npc, id: 'same' }, startingRank: { ready: true, target: 'blue' } };
  const rival = { ...active.npc, difficulty: 61, belt: 'blue', stripes: 4 };
  const edit = (match, row) => applyArenaSettings(match, timing, row, { ...fighter, id: 'player' }, 3000);
  const updated = edit(active, rival);
  assert.equal(scoreNpc({ current: updated, settings, variance: 0 }).total, 69);
  assert.equal(updated.challenge.belt, 'blue');
  assert.equal(edit(updated, active.npc).challenge, null);
  assert.equal(edit({ ...active, startingRank: { ready: false, target: 'blue' } }, rival).challenge, null);
  assert.equal(edit(updated, { ...rival, id: 'another' }), updated);
  assert.equal(edit(updated, null), updated, 'removal keeps the last confirmed rival');
  const guest = { ...active, npc: { ...active.npc, promotionGuest: true } };
  assert.equal(edit(guest, rival), guest);
  const finished = { ...updated, active: false, phase: 'finished' };
  assert.equal(edit(finished, active.npc), finished);
});

test('a correct 10s submission beats the same 30s order in the actual exchange and history', () => {
  const toss = byId('hip-toss'), shot = byId('double-leg-takedown');
  const current = { ...start('standing'), npc: { ...npc, difficulty: 73 },
    orderDeadline: 45000, orderDurationMs: 30000, secondsLeft: 30 };
  const play = submittedAt => submit(current, toss, { submittedAt, arenaMoves: [shot, toss], unlockedMoves: [toss] });
  const fast = play(25000), expired = play(45000);
  assert.equal(fast.result.playerScore.speedBonus, 8);
  assert.equal(fast.result.playerScore.total, expired.result.playerScore.total + 8);
  assert.equal(expired.result.playerScore.speedBonus, 0);
  assert.equal(play(49000).result.playerScore.total, expired.result.playerScore.total);
  assert.deepEqual(fast.result.npcScore, expired.result.npcScore);
  assert.equal(fast.result.playerWins, true);
  assert.equal(expired.result.playerWins, false);
  assert.deepEqual(fast.result.submission, {
    timeLabel: 'Submitted in', time: '10.0s of 30s', bonus: '+8 percentage points', rate: '85% → 93%',
  });
  const renamed = presentCombat(fast, 'Renamed');
  assert.equal(renamed.log[1], renamed.result.line + ' Submitted in 10.0s of 30s · Speed bonus +8 percentage points.');
  assert.deepEqual(expired.result.submission, {
    timeLabel: 'Auto-submitted at', time: '30.0s', bonus: '+0 percentage points', rate: '85%',
  });
  assert.deepEqual(play(49000).result.submission, expired.result.submission);
  assert.match(presentCombat(expired, 'Player').log[1], /Auto-submitted at 30\.0s · Speed bonus \+0 percentage points\./);
  assert.equal(fast.orderDeadline, null);
  assert.equal(fast.orderDurationMs, 0);
});

test('results use the actual capped bonus and keep timing for wrong orders and disabled speed', () => {
  const toss = byId('hip-toss');
  const current = { ...start('standing'), phase: 'ordering', selectedMoveId: toss.id,
    orderDeadline: 26000, orderDurationMs: 20000, secondsLeft: 20 };
  const play = (submittedAt, submissionSpeed = 1, order = toss.steps) => settleExchange({ ...current, order }, {
    ...turn, arenaMoves: [toss], unlockedMoves: [toss], submittedAt,
    settings: { ...settings, algorithm: { ...settings.algorithm, stepAccuracy: 2, submissionSpeed } },
  }).result.submission;
  assert.deepEqual(play(11260), {
    timeLabel: 'Submitted in', time: '5.3s of 20s', bonus: '+6 percentage points', rate: '94% → 100%',
  });
  assert.equal(play(24000).bonus, '+1 percentage point');
  assert.deepEqual(play(11260, 0), {
    timeLabel: 'Submitted in', time: '5.3s of 20s', bonus: '+0 percentage points', rate: '100%',
  });
  const wrong = play(11260, 1, toss.steps.toReversed());
  assert.equal(wrong.time, '5.3s of 20s');
  assert.equal(wrong.bonus, '+0 percentage points');
  assert.equal(play(undefined), null);
});

test('speed scales with the original timer and weight, only for a complete correct sequence', () => {
  const move = byId('basic-punch');
  const score = (elapsed, duration = 30000, submissionSpeed = 1, order = move.steps) => scoreMove({
    move, fighter, belt: 'white', submittedAt: elapsed,
    current: { ...start('standing'), order, orderDeadline: duration, orderDurationMs: duration },
    settings: { ...settings, algorithm: { ...settings.algorithm, submissionSpeed } },
  });
  const baseline = score(30000);
  for (const duration of [1000, 10000, 20000, 30000, 120000]) {
    assert.equal(score(duration / 2, duration).total, baseline.total + 6);
    assert.equal(score(duration / 4, duration).total, baseline.total + 9);
  }
  assert.equal(score(10000, 30000, 2).total, baseline.total + 16);
  assert.equal(score(10000, 30000, 0.5).total, baseline.total + 4);
  assert.equal(score(0, 30000, 0).total, baseline.total);
  assert.equal(score(0, 0).total, baseline.total);
  assert.equal(score(undefined).total, baseline.total);
  assert.equal(score(NaN).total, baseline.total);
  for (const order of [move.steps.toReversed(), move.steps.slice(1), [...move.steps, 'extra']]) {
    const rushed = score(100, 30000, 1, order);
    assert.equal(rushed.speedBonus, 0);
    assert.equal(rushed.total, score(30000, 30000, 1, order).total);
  }
});

test('high accuracy leaves room for speed at the cap and disabling speed restores the original rate', () => {
  const move = byId('hip-toss');
  const play = (submittedAt, submissionSpeed = 1, order = move.steps) => scoreMove({
    move, fighter, submittedAt, belt: 'white',
    current: { ...start('standing'), order, orderDeadline: 30000, orderDurationMs: 30000 },
    settings: { ...settings, algorithm: { ...settings.algorithm, stepAccuracy: 2, submissionSpeed } },
  });
  assert.equal(play(30000, 0).total, 100);
  assert.equal(play(30000).total, 94);
  assert.equal(play(20000).total, 98);
  assert.equal(play(10000).total, 100);
  assert.equal(play(10000).speedBonus, 6);
  assert.ok(play(0, 1, move.steps.slice(0, -1)).total <= play(30000).total);
});

test('an ineligible counter cannot turn a zero score into a defensive win', () => {
  const counter = byId('guillotine-defense'), toss = byId('hip-toss');
  const { result } = submit({ ...start('standing'), npc: { ...npc, difficulty: 0 },
    orderDurationMs: 10000, orderDeadline: 15000 }, counter, {
    submittedAt: 7000,
    arenaMoves: [toss, byId('guillotine-choke'), counter], unlockedMoves: [counter],
    settings: { ...settings, algorithm: { ...settings.algorithm, scenarioBonus: 0 } },
  });
  assert.equal(result.playerScore.eligible, false);
  assert.deepEqual(result.submission, {
    timeLabel: 'Submitted in', time: '2.0s of 10s', bonus: '+0 percentage points', rate: '0%',
  });
  assert.equal(result.playerScore.total, result.npcScore.total);
  assert.equal(result.playerWins, false);
  assert.equal(result.move, toss);
});

test('a fixed chance still uses its roll when the opponent scores the same percentage', () => {
  const current = { ...start('guard-top'), round: 2, npc: { ...npc, difficulty: 50 } };
  const action = playerOptions(current, [], []).find(move => move.id === 'arena-break-guard');
  for (const chanceRoll of [0.25, 0.75]) {
    const { result } = settleExchange(current, {
      ...turn, action, chanceRoll, submittedAt: 4000, arenaMoves: [byId('elevator-sweep')], unlockedMoves: [],
      settings: { ...settings, categoryWeights: {}, algorithm: { ...settings.algorithm, scenarioBonus: 0 } },
    });
    assert.equal(result.playerScore.total, result.npcScore.total);
    assert.equal(result.submission, null);
    assert.equal(result.playerWins, chanceRoll < 0.5);
    assert.equal(result.end.position, chanceRoll < 0.5 ? 'open-guard-top' : 'mount-bottom');
  }
});

test('history distinguishes identical names and keeps both roles through repeated renames', () => {
  const initial = { ...start('guard-top'), round: 2, log: [matchIntroduction, 'Move selected: Guard.'] };
  const match = continueWithBasic(initial, 'arena-break-guard', {
    fighter: { ...fighter, name: npc.name }, arenaMoves: [], unlockedMoves: [], chanceRoll: 0.25,
  });
  const before = structuredClone(match);
  const renamed = presentCombat(match, '  A$&   Cruz  ');
  assert.equal(renamed.result.headline, 'A$& Cruz breaks guard and stands up. Rival stays seated.');
  assert.equal(renamed.log[0], renamed.result.headline + ' · ' + match.result.positionLabel);
  assert.equal(renamed.log[1], match.result.line, 'a fixed chance line has no names to change');
  assert.equal(renamed.log[2], 'A$& Cruz versus Rival. Fight!');
  assert.equal(renamed.log[3], 'Move selected: Guard.');
  assert.equal(presentCombat(match, ' ').log[2], 'Your fighter versus Rival. Fight!');
  assert.equal(presentCombat(match, 'Guard').log[2], 'Guard versus Rival. Fight!');
  assert.deepEqual(match, before);
});

test('renaming the fighter who taps keeps the rival as winner and preserves the record', () => {
  const escape = byId('trap-roll-escape');
  const lock = byId('straight-armlock-mount');
  const match = submit({ ...start('mount-bottom'), npc: { ...npc, difficulty: 100 } }, escape,
    { unlockedMoves: [escape], arenaMoves: [escape, lock] });
  const renamed = presentCombat(match, 'Alex');
  assert.equal(renamed.result.winnerName, npc.name);
  assert.equal(renamed.result.otherName, 'Alex');
  assert.equal(renamed.result.animationSignal, match.result.animationSignal);
  assert.equal(renamed.log[0], match.result.headline + '. Alex taps.');
  assert.equal(renamed.log[1], 'Alex' + match.result.line.slice(fighter.name.length));
  assert.equal(renamed.npcExchanges, 1);
});

test('a published rival edit updates a finished match without rewriting the win or its difficulty', () => {
  const escape = byId('trap-roll-escape');
  const lock = byId('straight-armlock-mount');
  const original = { ...npc, id: 'rival', difficulty: 98 };
  const match = submit({ ...start('mount-bottom'), npc: original, log: [matchIntroduction] }, escape,
    { unlockedMoves: [escape], arenaMoves: [escape, lock] });
  const before = structuredClone(match);
  const edited = { ...original, name: 'Kai', belt: 'purple', giPants: '#b61f2b', difficulty: 20 };
  const view = presentCombat(match, fighter.name, edited);
  assert.equal(view.npc, edited);
  assert.equal(view.matchOpponent, original);
  assert.equal(view.result.winnerName, 'Kai');
  assert.equal(view.result.animationSignal, match.result.animationSignal);
  assert.equal(view.log.at(-1), 'Player versus Kai. Fight!');
  assert.doesNotMatch(view.log.join(' '), /Rival/);
  assert.deepEqual(match, before);
});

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

test('the animated scissors choke ends the match from either setup for either fighter', () => {
  const choke = byId('headlock-escape-2');
  const protect = byId('protect-position');
  for (const position of choke.starts) for (const playerWins of [true, false]) {
    const performerSide = playerWins ? 'fighter' : 'opponent';
    const current = { ...start(position), ...createArenaState(position, performerSide),
      npc: { ...npc, difficulty: playerWins ? 1 : 100 }, round: 2 };
    const choice = playerWins ? choke : protect;
    const options = { arenaMoves: [choke, protect], unlockedMoves: [choice] };
    const finish = submit(current, choice, options);
    assert.equal(finish.active, false);
    assert.equal(finish.phase, 'finished');
    assert.equal(finish.round, current.round);
    assert.equal(finish.position, current.position);
    assert.equal(finish.result.startedFrom, position);
    assert.equal(finish.result.outcome, 'submission');
    assert.equal(finish.result.matchPlayerWins, playerWins);
    assert.equal(finish.result.winnerName, playerWins ? fighter.name : npc.name);
    assert.equal(finish.result.winningTechniqueName, choke.name);
    assert.deepEqual(resolveArenaClipPlayback(finish.result), { clipMoveId: 'headlock_escape_2', performerSide });
    assert.equal(settleExchange(finish, turn), finish);
  }
});

test('a defended scissors choke keeps the match open without a tap or a move to mount', () => {
  const choke = byId('headlock-escape-2');
  const current = { ...start('side-bottom'), npc: { ...npc, difficulty: 1 } };
  const weak = { ...settings, algorithm: { ...settings.algorithm, baseTechnique: 0, stepAccuracy: 0 } };
  const next = submit(current, choke, { settings: weak, arenaMoves: [choke], unlockedMoves: [choke] });
  assert.equal(next.active, true);
  assert.equal(next.position, current.position);
  assert.equal(next.result.finished, false);
  assert.equal(next.result.matchPlayerWins, null);
  assert.equal(next.result.move, null);
  assert.match(next.result.headline, /defends Headlock Escape with Scissors Choke\. No tap/);
});

test('trained standing entries lead to a mounted Lion Killer finish', () => {
  const choke = byId('rear-naked-choke');
  const position = 'standing';
  for (const id of ['rear-takedown', 'standing-headlock-defense']) {
    const entry = byId(id);
    const current = start(position);
    const options = { unlockedMoves: [entry, choke] };
    assert.ok(!playerOptions(current, [choke], published).includes(entry));
    assert.ok(!playerOptions(current, options.unlockedMoves, [choke]).includes(entry));
    assert.ok(playerOptions(current, options.unlockedMoves, published).includes(entry));
    const mounted = submit(current, entry, options);
    assert.equal(mounted.result.startedFrom, position);
    assert.equal(mounted.position, 'mount-top');
    assert.equal(mounted.result.endPose.slug, id);
    assert.deepEqual(resolveArenaClipPlayback(mounted.result), { clipMoveId: id.replaceAll('-', '_'), performerSide: 'fighter' });
    assert.ok(playerOptions(mounted, options.unlockedMoves, published).includes(choke));
    const finish = submit(mounted, choke, options);
    assert.equal(finish.result.startedFrom, 'mount-top');
    assert.equal(finish.result.outcome, 'submission');
    assert.equal(finish.result.winnerName, fighter.name);
    assert.deepEqual(resolveArenaClipPlayback(finish.result), { clipMoveId: 'rear_naked_choke', performerSide: 'fighter' });
  }
});

test('a ground-only unlock still requires a standing exchange to reach the ground', () => {
  const triangle = byId('triangle-choke');
  const options = { unlockedMoves: [triangle], arenaMoves: [triangle] };
  const current = start('standing');
  assert.deepEqual(playerOptions(current, options.unlockedMoves, []), [], 'disabled moves cannot open a match');
  assert.deepEqual(playerOptions({ ...current, active: false }, options.unlockedMoves, options.arenaMoves)
    .map(move => move.id), ['arena-clinch-entry']);
  const [action] = playerOptions(current, options.unlockedMoves, options.arenaMoves);
  const next = settleExchange(current, { ...turn, ...options, action });
  assert.equal(next.result.start.position, 'standing');
  assert.equal(next.round, 2);
  assert.equal(next.position, 'guard-bottom');
  assert.ok(playerOptions(next, options.unlockedMoves, options.arenaMoves).includes(triangle));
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
  const hold = byId('protect-position');
  const controlTurn = {
    unlockedMoves: [control, choke, hold], arenaMoves: [control, choke, escape, hold],
    fighter: { ...fighter, progress: { ...fighter.progress, [hold.id]: 50 } },
  };
  for (let round = 1; round <= 12; round++) {
    current = submit(current, round % 2 ? control : hold, { ...controlTurn, draw: round % 2 ? 0 : 0.99 });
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
    assert.deepEqual(after, { ...current, selectedMoveId: null, order: [], secondsLeft: 0, orderDeadline: null, orderDurationMs: 0, greeting: false });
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
  const renamed = presentCombat(defended, 'Alex');
  assert.equal(renamed.result.defense.attackerName, 'Alex');
  assert.equal(renamed.result.defense.defenderName, npc.name);
  assert.equal(renamed.result.headline, defended.result.headline);
  assert.equal(renamed.result.actorName, 'Alex');
  assert.equal(moveCall(defended.result), null);
  assert.equal(defended.result.matchPlayerWins, null);
});

test('voluntary changes preserve the right roles, cost one exchange and leave fallback options intact', () => {
  const cases = [
    ['standing', 'arena-sit-guard', 'open-guard-bottom', 'arena-sweep'],
    ['open-guard-bottom', 'arena-stand-up', 'standing', 'arena-sit-guard'],
    ['open-guard-top', 'arena-yield-guard', 'guard-top', 'arena-pass'],
    ['mount-top', 'arena-slide-side', 'side-top', 'arena-mount'],
    ['mount-top', 'arena-pull-guard', 'guard-bottom', 'arena-sweep'],
    ['mount-top', 'arena-yield-guard', 'guard-top', 'arena-pass'],
    ['side-top', 'arena-pull-guard', 'guard-bottom', 'arena-sweep'],
    ['side-top', 'arena-yield-guard', 'guard-top', 'arena-pass'],
    ['guard-bottom', 'arena-half-bottom', 'half-guard-bottom', 'arena-recover'],
    ['guard-top', 'arena-break-guard', 'open-guard-top', 'arena-pass'],
    ['guard-top', 'arena-half-top', 'half-guard-top', 'arena-pass'],
  ];
  const options = { ...turn, arenaMoves: [], unlockedMoves: [], chanceRoll: 0.25 };
  for (const position of Object.keys(positionLabels)) {
    const current = { ...start(position), round: 2 };
    const moves = playerOptions(current, [], []);
    const switches = moves.filter(move => move.voluntary);
    const allowed = cases.filter(([from]) => from === position);
    assert.deepEqual(switches.map(m => m.id).sort(), allowed.map(([, id]) => id).sort());
    assert.ok(moves.some(move => !move.voluntary), 'keep a way forward from ' + position);
    assert.ok(!npcResponses(current, null, []).some(move => move.voluntary));
    for (const [, id, to, continuation] of allowed) {
      const action = switches.find(m => m.id === id);
      const after = settleExchange(current, { ...options, action });
      assert.deepEqual(after.result.end, createArenaState(to), id);
      assert.equal(after.phase, 'result');
      assert.equal(after.round, current.round + 1);
      assert.equal(after.result.matchPlayerWins, null);
      assert.equal(after.result.animationSucceeded, false);
      assert.equal(after.result.playerScore.ratio, 0);
      assert.equal(after.result.playerScore.trainingBonus, 0);
      assert.ok(playerOptions(after, [], []).some(m => m.id === continuation), continuation);
      assert.equal(settleExchange(after, { ...options, action }), after, 'a double click cannot play twice');
      assert.equal(settleExchange(current, { ...options, action: { ...action } }), current);
    }
  }
});

test('sitting defends the standing exchange and opens only the sweeps the player knows', () => {
  const current = start('standing');
  const toss = byId('hip-toss'), hook = byId('hook-sweep'), ankles = byId('double-ankle-sweep');
  const arenaMoves = [byId('guillotine-choke'), toss, hook, ankles];
  const options = { ...turn, arenaMoves, unlockedMoves: [toss] };
  const action = playerOptions(current, [toss], arenaMoves).find(move => move.id === 'arena-sit-guard');
  const seated = settleExchange(current, { ...options, action });
  assert.equal(seated.position, 'open-guard-bottom');
  assert.equal(getPositionForSide(seated, 'opponent'), 'open-guard-top');
  assert.equal(seated.result.defense.moveId, 'guillotine-choke');
  assert.equal(seated.result.finished, false);
  assert.ok(seated.result.playerScore.total > 90);
  assert.equal(seated.result.endPose.seated, true);
  const choices = unlocked => playerOptions(seated, unlocked, arenaMoves).map(m => m.id);
  assert.deepEqual(choices([toss]), ['arena-sweep', 'arena-stand-up', 'arena-defend']);
  assert.deepEqual(choices([toss, ankles]), [ankles.id, 'arena-stand-up', 'arena-defend']);
  const unlockedMoves = [toss, hook, ankles];
  assert.deepEqual(choices(unlockedMoves), [hook.id, ankles.id, 'arena-stand-up', 'arena-defend']);
  const sweep = submit(seated, hook, { ...options, unlockedMoves });
  assert.equal(sweep.position, 'open-guard-top');
  assert.deepEqual(playerOptions(sweep, unlockedMoves, arenaMoves).map(m => m.id), ['arena-pass', 'arena-yield-guard', 'arena-defend']);
  assert.deepEqual(sweep.result.openingPose, seated.result.endPose);
  assert.equal(sweep.result.finished, false);
});

test('a standing player can enter or pass seated guard even with a learned pass', () => {
  const current = start('open-guard-top');
  const toss = byId('hip-toss'), drag = byId('black-leg-drag'), hook = byId('hook-sweep');
  const arenaMoves = [toss, drag, hook];
  const unlockedMoves = [toss];
  const [pass, enter] = playerOptions(current, unlockedMoves, arenaMoves);
  assert.equal(pass.id, 'arena-pass');
  assert.equal(enter.id, 'arena-yield-guard');
  assert.deepEqual(playerOptions(current, [drag], arenaMoves), [drag, pass, enter, defendPosition]);
  assert.deepEqual(playerOptions(current, [toss], [hook]), [], 'disabled lessons cannot start a new match');
  const play = (action, difficulty) => settleExchange({ ...current, npc: { ...npc, difficulty } },
    { ...turn, arenaMoves, unlockedMoves, action });
  for (const [action, to] of [[enter, 'guard-top'], [pass, 'side-top']]) {
    const after = play(action, 42);
    assert.deepEqual(after.result.end, createArenaState(to));
    assert.equal(after.result.openingPose.seated, true);
    assert.equal(after.result.openingPose.opponentWins, true);
    assert.equal(after.result.opponentMoveId, hook.id);
    assert.equal(after.result.actorIsPlayer, true);
    assert.equal(after.round, 2);
    assert.equal(after.active, true);
    assert.equal(after.result.finished, false);
    assert.equal(after.result.playerScore.trainingBonus, 0);
  }
  assert.equal(play(enter, 60).position, 'guard-top');
  const countered = play(pass, 60);
  assert.equal(countered.result.move.id, hook.id);
  assert.equal(countered.position, 'open-guard-bottom');
  assert.equal(countered.topSide, 'opponent');
});

test('standing up uses normal transition scoring and reopens standing moves without restarting', () => {
  const options = { ...turn, unlockedMoves: [byId('hip-toss')] };
  const seated = continueWithBasic(start('standing'), 'arena-sit-guard', options);
  const stood = continueWithBasic(seated, 'arena-stand-up', options);
  assert.equal(stood.result.move.weight, 88);
  assert.equal(stood.result.move.category, 'transition');
  assert.equal(stood.result.playerScore.scenario, 10);
  assert.ok(stood.result.playerScore.total < seated.result.playerScore.total);
  const score = scoreMove({ ...options, move: stood.result.move, current: seated, opposingMove: byId('guillotine-choke') });
  assert.equal(score.scenario, 10, 'no defensive bonus');
  assert.deepEqual(stood.result.openingPose, seated.result.endPose);
  assert.equal(stood.result.endPose, null);
  assert.deepEqual(stood.result.end, createArenaState('standing'));
  assert.equal(stood.round, 3);
  assert.equal(stood.playerExchanges, 2);
  assert.equal(stood.greeting, false);
  assert.deepEqual(playerOptions(stood, options.unlockedMoves, published).map(m => m.id), ['hip-toss', 'arena-sit-guard', 'arena-defend']);
});

test('only the rise exposes the legs to enabled shots and a successful counter keeps the opponent on top', () => {
  const seated = { ...start('open-guard-bottom'), round: 2 };
  const hook = byId('hook-sweep');
  const [sweep, action] = playerOptions(seated, [hook], [hook]);
  assert.equal(action.id, 'arena-stand-up');
  const responses = (attempt, moves) => npcResponses(seated, attempt, moves).map(m => m.id);
  assert.deepEqual(responses(action, [byId('hip-toss')]), ['arena-pass', 'arena-defend']);
  for (const [id, end] of [['double-leg-takedown', 'side-bottom'], ['basic-tackle', 'guard-bottom']]) {
    const arenaMoves = [hook, byId(id)];
    assert.deepEqual(responses(sweep, arenaMoves), ['arena-pass', 'arena-defend']);
    assert.deepEqual(responses(null, arenaMoves), ['arena-pass', 'arena-defend']);
    assert.deepEqual(responses(action, arenaMoves), ['arena-pass', id, 'arena-defend']);
    const rise = variance => settleExchange(seated, {
      ...turn, fighter: { name: 'Rookie' }, action, arenaMoves, unlockedMoves: [hook], draw: 0.8, variance,
    });
    assert.equal(rise(0).position, 'standing');
    const caught = rise(0.99);
    assert.equal(caught.result.move.id, id);
    assert.equal(caught.result.startedFrom, 'open-guard-top');
    assert.equal(caught.result.actorIsPlayer, false);
    assert.equal(caught.result.defense, null);
    assert.equal(resolveArenaClipPlayback(caught.result), null);
    assert.deepEqual(caught.result.end, createArenaState(end));
    assert.equal(caught.active, true);
    assert.equal(caught.npcExchanges, 1);
  }
});

test('giving up mount opens guard submissions from the first exchange without granting new techniques', () => {
  const current = start('mount-top');
  const unlockedMoves = [byId('americana-armlock'), byId('triangle-choke')];
  const after = continueWithBasic(current, 'arena-pull-guard', { unlockedMoves });
  assert.equal(after.position, 'guard-bottom');
  const choices = playerOptions(after, unlockedMoves, published);
  assert.deepEqual(choices.filter(move => move.isSubmission), [byId('triangle-choke')]);
  const finish = submit(after, byId('triangle-choke'), { unlockedMoves });
  assert.equal(finish.result.matchPlayerWins, true);
  assert.equal(finish.position, 'guard-bottom');
  const record = createFighter();
  assert.equal(withMatchResult(record, after.result, 'traditional', 1, null, after.npc), record);
  assert.equal(withMatchResult(record, finish.result, 'traditional', 2, null, finish.npc).rivalDifficultyWon, 22);
});

test('guard break has a flat 50% chance and seats the opponent for either follow-up', () => {
  const current = { ...start('guard-top'), round: 2, npc: { ...npc, difficulty: 100 } };
  const action = playerOptions(current, [], []).find(move => move.id === 'arena-break-guard');
  assert.equal(action.successChance, 0.5);
  assert.equal(action.steps, undefined);
  const options = { ...turn, action, arenaMoves: [byId('triangle-choke')], unlockedMoves: [] };
  const play = chanceRoll => settleExchange(current, { ...options, chanceRoll });
  const win = play(0.499999);
  assert.deepEqual(win.result.end, createArenaState('open-guard-top'));
  assert.equal(win.result.endPose.seated, true);
  assert.equal(win.result.endPose.opponentWins, true);
  assert.equal(win.result.animationSucceeded, false);
  assert.equal(resolveArenaClipPlayback(win.result), null);
  assert.equal(win.result.finished, false);
  assert.equal(win.result.playerScore.matchBonus, 0);
  assert.match(win.result.line, /50% chance · Succeeded/);
  assert.deepEqual(playerOptions(win, [], []).map(m => m.id), ['arena-pass', 'arena-yield-guard', 'arena-defend']);
  assert.deepEqual(win, play(0.499999), 'replaying a turn cannot reroll it');
  const miss = play(0.5);
  assert.equal(miss.result.matchPlayerWins, false);
  assert.equal(miss.result.move.id, 'triangle-choke');
  assert.equal(miss.position, 'guard-top');
  assert.match(miss.result.line, /50% chance · Failed/);
  assert.equal(settleExchange(current, options), current, 'no roll cannot resolve the exchange');
});

test('a failed break allows the normal sweep or hold, even for an experienced player', () => {
  const current = { ...start('guard-top'), round: 2, npc: { ...npc, difficulty: 1 } };
  const action = playerOptions(current, [], []).find(move => move.id === 'arena-break-guard');
  const options = { ...turn, action, chanceRoll: 0.9, belt: 'black', unlockedMoves: [], arenaMoves: [byId('elevator-sweep')] };
  const swept = settleExchange(current, options);
  assert.equal(swept.result.move.id, 'elevator-sweep');
  assert.equal(swept.position, 'mount-bottom');
  assert.equal(swept.npcExchanges, 1);
  const held = settleExchange(current, { ...options, arenaMoves: [byId('protect-position')] });
  assert.equal(held.position, 'guard-top');
  assert.equal(held.result.playerWins, false);
  assert.equal(held.round, 3);
  assert.equal(held.active, true);
  assert.deepEqual(held.result.openingPose, held.result.endPose);
});

test('half guard can interrupt a triangle that beats a pass, but stronger resistance still wins', () => {
  const current = { ...start('guard-top'), round: 2, npc: { ...npc, difficulty: 60 } };
  const options = { ...turn, fighter: { ...fighter, matches: 0 }, arenaMoves: [byId('triangle-choke')], unlockedMoves: [] };
  const moves = playerOptions(current, [], options.arenaMoves);
  const pass = moves.find(move => move.id === 'arena-pass');
  const action = moves.find(move => move.id === 'arena-half-top');
  const score = (move, opposingMove) => scoreMove({ ...options, current, move, opposingMove }).total;
  assert.ok(score(action) > score(pass) + 15);
  assert.ok(score(action, byId('triangle-choke')) > score(action, byId('elevator-sweep')));
  assert.equal(settleExchange(current, { ...options, action: pass }).result.matchPlayerWins, false);
  const safe = settleExchange(current, { ...options, action });
  assert.equal(safe.position, 'half-guard-top');
  assert.equal(safe.result.defense.moveId, 'triangle-choke');
  assert.equal(safe.result.defense.defenderIsPlayer, true);
  assert.equal(safe.result.finished, false);
  assert.ok(!npcResponses(safe, null, options.arenaMoves).some(move => move.isSubmission));
  const beaten = settleExchange(current, { ...options, action, variance: .99 });
  assert.equal(beaten.result.matchPlayerWins, false);
  assert.equal(beaten.result.move.id, 'triangle-choke');
  assert.equal(beaten.position, 'guard-top');
});

test('a learned Kimura can finish from either side of closed guard without changing roles', () => {
  const kimura = byId('kimura-guard');
  for (const position of ['guard-top', 'guard-bottom']) {
    const current = start(position);
    assert.ok(playerOptions(current, [kimura], published).includes(kimura));
    assert.ok(!playerOptions(current, [], published).includes(kimura));
    const after = submit(current, kimura, { unlockedMoves: [kimura] });
    assert.equal(after.result.matchPlayerWins, true);
    assert.equal(after.result.winningTechniqueName, kimura.name);
    assert.equal(after.result.startedFrom, position);
    assert.equal(after.position, position);
    assert.equal(resolveArenaClipPlayback(after.result)?.clipMoveId,
      position === 'guard-bottom' ? 'kimura_guard' : undefined);
  }
});

test('opponent pressure favors an elevator sweep, with no change to its required role', () => {
  const sweep = byId('elevator-sweep');
  const current = { ...start('guard-bottom'), round: 2, order: sweep.steps };
  const replies = npcResponses(current, sweep, published);
  assert.ok(replies.includes(byId('kimura-guard')));
  const pass = replies.find(move => move.category === 'pass');
  assert.ok(pass);
  const score = reply => scoreMove({ ...turn, move: sweep, current, opposingMove: reply }).total;
  assert.ok(score(pass) > score(byId('protect-position')));
  const invalid = scoreMove({ ...turn, move: sweep, current: start('guard-top'), opposingMove: pass });
  assert.equal(invalid.total, 0);
});
