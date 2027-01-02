import test from 'node:test';
import assert from 'node:assert/strict';
import { leaderboardStats, publicFighterProfile, scoreCounts, validRecord } from '../settings-service/leaderboard.js';
import { defaultLeaderboardWeights as weights, tournamentPoints } from '../src/leaderboardWeights.js';
import { formatWinRate, leaderboardRecords, matchRecord } from '../src/matchRecord.js';
import { allMoves, moves } from '../src/data/curriculum.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';
import { promotionChallenge } from '../src/beltProgress.js';
import { previewArenaPoints } from '../src/arena/leaderboardPoints.js';
import {
  clearedProgress, createFighter, customizationOptions, getBeltStatus, loadState, savedAthleteAppearance, withMatchResult,
} from '../src/storage.js';

const rowsFor = (...fighters) => leaderboardStats({ fighters, selectedFighterId: fighters[0].id }).fighters;
const statsFor = fighter => rowsFor(fighter)[0];
const points = stats => Object.entries(weights).reduce((sum, [key, value]) => sum + stats[key] * value, 0);
const blue = moves.filter(move => move.belt === 'blue' && !move.preview && hasRotoEdgeAnimation(move)).map(move => move.id);
const learned = ids => Object.fromEntries(ids.map(id => [id, 5]));
const finish = (fighter, mode, won = true, opponent) => withMatchResult(
  fighter, { finished: true, matchPlayerWins: won }, mode, 1, promotionChallenge(fighter, opponent), opponent,
);
const blueRival = { id: 'blue-rival', belt: 'blue' };
const purpleRival = { id: 'purple-rival', belt: 'purple' };

test('breakdowns reconcile with the published weights, including starters and zero-weight bonuses', () => {
  const [gus] = loadState().fighters;
  const seed = statsFor(gus);
  assert.deepEqual(Object.values(scoreCounts(seed, weights, 0)), Array(13).fill(0));
  const played = statsFor(finish(gus, 'legendary'));
  assert.deepEqual(scoreCounts(played, { ...weights, win: 0 }, 30), {
    belt: 0, stripe: 0, match: 1, win: 1, traditional: 0, legendary: 1, rivalDifficulty: 0,
    lossTraditional: 0, lossLegendary: 0, lossRival: 0, rep: 0, learned: 0, mastered: 0,
  });
  assert.equal(scoreCounts(played, weights, 30), null, 'never display a mismatched total');
  for (const count of [-1, null, undefined, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(scoreCounts({ ...played, win: count }, { ...weights, win: 0 }, 30), null);
  }
});

test('the selected fighter record adds one loss for each penalty without changing Academy saves', () => {
  const fighter = Object.freeze({ id: 'local', matches: 5, wins: 2, losses: 3 });
  const roster = [
    { fighterId: 'other', counts: { tournamentPenalty: 5 } },
    { fighterId: 'local', counts: { match: 8, win: 4, tournament: 2, lossTournament: 1, tournamentPenalty: 2 } },
  ];
  const combined = { matches: 10, wins: 4, losses: 6, tournament: { wins: 2, losses: 3 } };
  assert.deepEqual(matchRecord(fighter, roster), combined);
  assert.deepEqual(matchRecord(fighter, roster), combined);
  assert.deepEqual(matchRecord(fighter), { matches: 5, wins: 2, losses: 3, tournament: { wins: 0, losses: 0 } });
  assert.equal(matchRecord(fighter, [{ fighterId: 'local', counts: { tournamentPenalty: 1 } }]).losses, 4);
});

test('leaderboard records split by mode and count every departure loss exactly once', () => {
  const zero = { wins: 0, losses: 0 };
  const cases = [
    [zero, zero, 0],
    [{ wins: 14, losses: 5 }, zero, 0],
    [zero, { wins: 2, losses: 4 }, 4],
    [zero, { wins: 0, losses: 1 }, 1],
    [{ wins: 9, losses: 6 }, { wins: 4, losses: 3 }, 2],
  ];
  for (const [academy, tournament, penalties] of cases) {
    const wins = academy.wins + tournament.wins;
    const matches = wins + academy.losses + tournament.losses;
    const counts = Object.freeze({ win: wins, match: matches - penalties,
      ...(tournament.wins && { tournament: tournament.wins }),
      ...(tournament.losses > penalties && { lossTournament: tournament.losses - penalties }),
      ...(penalties && { tournamentPenalty: penalties }) });
    assert.deepEqual(leaderboardRecords({ matches, wins, counts }), { academy, tournament });
  }
});

test('Academy and Tournament win rates use only their own decisions, including Tournament exits', () => {
  const { academy, tournament } = leaderboardRecords({
    matches: 42, wins: 22,
    counts: { match: 40, win: 22, tournament: 1, lossTournament: 1, tournamentPenalty: 2 },
  });
  assert.equal(formatWinRate(academy), '55.3%');
  assert.equal(formatWinRate(tournament), '25%');
  assert.equal(formatWinRate({ wins: 2, losses: 1 }), '66.7%');
});

test('a fighter with no decisions has no percentage, distinct from a winless record', () => {
  assert.equal(formatWinRate({ wins: 0, losses: 0 }), '—');
  assert.equal(formatWinRate({ wins: 0, losses: 1 }), '0%');
  assert.equal(formatWinRate({ wins: 5, losses: 0 }), '100%');
});

test('missing or inconsistent breakdowns cannot be shown as zero or negative records', () => {
  for (const counts of [null, {}, { win: 2, match: 3 }, { win: 1, match: 3, tournament: 2 },
    { win: 1, match: 3, lossTournament: 3 }, { win: 1, match: 3, tournamentPenalty: 1 }]) {
    assert.equal(leaderboardRecords({ matches: 3, wins: 1, counts }), null);
  }
});

test('Tournament results earn the published match and win rates once, plus their own bonuses', () => {
  assert.deepEqual(tournamentPoints(weights), { win: 118, loss: 33 });
  const custom = { ...weights, match: 10, win: 3, traditional: 4, legendary: 20, lossLegendary: 9, rivalDifficulty: 2, lossRival: 3 };
  assert.deepEqual(tournamentPoints(custom), { win: 194, loss: 42 });
  const [gus] = loadState().fighters;
  for (const rates of [weights, custom, { ...weights, rivalDifficulty: 0, lossRival: 0 }]) {
    const legendary = previewArenaPoints(rates, gus, { ...blueRival, difficulty: 98 }, 'legendary');
    assert.deepEqual(tournamentPoints(rates), { win: legendary.win + 5, loss: legendary.loss + 2 });
  }
  const baseline = scoreCounts(statsFor(gus), weights, 0);
  const combined = { ...baseline, match: 5, win: 3, traditional: 1, tournament: 2, lossTournament: 1 };
  // One Traditional win and one old loss, then two Tournament wins and a loss.
  assert.deepEqual(scoreCounts(combined, weights, 319), combined);
  assert.deepEqual(scoreCounts(combined, custom, 457), combined);
  assert.equal(scoreCounts(combined, weights, 319 + 3 * weights.match), null);
  assert.deepEqual(scoreCounts({ ...baseline, tournament: 0, lossTournament: 0 }, weights, 0), baseline);
  for (const key of ['tournament', 'lossTournament']) {
    for (const count of [-1, null, '1', 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(scoreCounts({ ...combined, [key]: count }, weights, 319), null);
    }
    const bonus = key === 'tournament' ? 93 : 13;
    assert.equal(scoreCounts({ ...baseline, [key]: 1 }, weights, bonus), null, 'requires a matching result');
  }
  // A local save cannot supply Tournament credits.
  assert.deepEqual(statsFor({ ...gus, tournament: 50, lossTournament: 12 }), statsFor(gus));
});

test('Tournament penalties deduct a full loss at published rates without earning completion points', () => {
  const [gus] = loadState().fighters;
  const baseline = scoreCounts(statsFor(gus), weights, 0);
  const penalty = { ...baseline, tournamentPenalty: 1 };
  const custom = { ...weights, match: 10 };
  assert.deepEqual(scoreCounts(penalty, weights, -33), penalty);
  assert.deepEqual(scoreCounts(penalty, custom, -23), penalty);
  assert.equal(scoreCounts(penalty, custom, 0), null, 'a negative score must stay negative');
  assert.deepEqual(scoreCounts({ ...penalty, tournamentPenalty: 0 }, weights, 0), baseline);
  const offset = { ...penalty, match: 1, lossTournament: 1 };
  assert.deepEqual(scoreCounts(offset, custom, 0), offset);
  const mixed = { ...penalty, match: 1, win: 1, tournament: 1, tournamentPenalty: 2 };
  assert.deepEqual(scoreCounts(mixed, weights, 118 - 2 * 33), mixed);
  for (const count of [-1, null, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(scoreCounts({ ...penalty, tournamentPenalty: count }, weights, -33 * count), null);
  }
  assert.deepEqual(statsFor({ ...gus, tournamentPenalty: 99 }), statsFor(gus));
});

test('new and legacy rosters earn no leaderboard points from starter credits, even after renaming Gus', () => {
  const { fighters } = loadState();
  const [gus] = fighters;
  assert.equal(statsFor(gus).rank, 2, 'the visible rank still matches the game');
  assert.deepEqual(rowsFor(...fighters).map(points), [0, 0]);
  gus.name = 'Renamed';
  for (const f of fighters) {
    delete f.starterCredit;
    delete f.winsByMode;
  }
  assert.deepEqual(rowsFor(...fighters).map(points), [0, 0]);
  gus.matches++;
  gus.wins++;
  assert.deepEqual(rowsFor(...fighters).map(points), [25, 0], 'historical win has no difficulty multiplier');
});

test('finishes pay for participation and add successively larger bonuses for wins', () => {
  const [gus] = loadState().fighters;
  assert.equal(points(statsFor(finish(gus, 'legendary', false))), 24);
  for (const [mode, score] of [['easy', 25], ['traditional', 30], ['legendary', 35]]) {
    const record = finish(gus, mode);
    assert.equal(validRecord(record), true);
    const stats = statsFor(record);
    assert.deepEqual([stats.match, stats.win], [1, 1]);
    assert.equal(points(stats), score);
  }
  const mixed = finish(createFighter({ matches: 7, wins: 4, losses: 3 }), 'legendary');
  assert.equal(points(statsFor(mixed)), 8 * 20 + 5 * 5 + 10, 'only the new win gets a mode bonus');
});

test('rival bonuses increase at every level and reprice just the winning fighter’s recorded levels', () => {
  const [gus, ryon] = loadState().fighters;
  for (let difficulty = 20; difficulty <= 98; difficulty++) {
    const opponent = { ...blueRival, difficulty };
    assert.equal(points(statsFor(finish(gus, 'easy', true, opponent))), 25 + difficulty - 20);
    assert.equal(points(statsFor(finish(gus, 'legendary', false, opponent))), 24 + Math.floor((difficulty - 20) / 10));
  }
  const opponent = { ...blueRival, difficulty: 83 };
  const first = finish(gus, 'legendary', true, opponent);
  opponent.difficulty = 98;
  assert.equal(points(statsFor(first)), 98);
  const [a, b] = rowsFor(finish(first, 'easy', true, opponent), ryon);
  assert.deepEqual([a.rivalDifficulty, b.rivalDifficulty], [141, 0]);
  for (const rate of [0, 1, 3]) {
    const custom = { ...weights, rivalDifficulty: rate };
    assert.equal(scoreCounts(a, custom, 60 + 141 * rate).rivalDifficulty, 141);
    assert.equal(scoreCounts(b, custom, 0).rivalDifficulty, 0);
  }
});

test('loss bonuses reprice each fighter separately and never credit historical or starter losses', () => {
  const [gus, ryon] = loadState().fighters;
  delete gus.lossesByMode;
  delete gus.rivalDifficultyLost;
  gus.matches++;
  gus.losses++;
  assert.equal(points(statsFor(gus)), 20);
  const opponent = { ...blueRival, difficulty: 83 };
  const first = finish(gus, 'traditional', false, opponent);
  const second = finish(first, 'legendary', false, opponent);
  opponent.difficulty = 29;
  const [stats, other] = rowsFor(finish(second, 'easy', false, opponent), ryon);
  assert.deepEqual([stats.match, stats.win, stats.lossTraditional, stats.lossLegendary, stats.lossRival], [4, 0, 1, 1, 12]);
  assert.equal(points(stats), 20 + 28 + 30 + 20);
  assert.equal(points(other), 0);
  for (const [lossTraditional, lossLegendary, lossRival, score] of [[0, 0, 0, 80], [3, 5, 2, 112]]) {
    const custom = { ...weights, lossTraditional, lossLegendary, lossRival };
    assert.equal(scoreCounts(stats, custom, score).lossRival, 12);
    assert.equal(scoreCounts(other, custom, 0).lossRival, 0);
  }
});

test('loss counters must fit within the non-starter record, even when win counters are absent', () => {
  const [gus] = loadState().fighters;
  assert.equal(validRecord({ ...gus, rivalDifficultyLost: 1 }), false);
  const lost = finish(gus, 'traditional', false, { ...blueRival, difficulty: 98 });
  assert.equal(validRecord(lost), true);
  assert.equal(lost.rivalDifficultyLost, 7);
  for (const rivalDifficultyLost of [-1, 8, '1', 0.5, null, Number.MAX_SAFE_INTEGER]) {
    assert.equal(validRecord({ ...lost, winsByMode: undefined, rivalDifficultyLost }), false);
  }
  const { lossesByMode } = lost;
  for (const bad of [null, [], 'easy', {}, { ...lossesByMode, easy: 1 }, { ...lossesByMode, traditional: -1 },
    { ...lossesByMode, traditional: '1' }, { ...lossesByMode, traditional: 0.5 }, { ...lossesByMode, other: 0 }]) {
    assert.equal(validRecord({ ...lost, lossesByMode: bad }), false);
  }
});

test('Academy previews match the change in each fighter’s leaderboard score on a win and on a loss', () => {
  const [gus] = loadState().fighters;
  const ready = createFighter({ earnedBelt: 'white', progress: learned([...blue, 'purple-omoplata']) });
  const rated = { ...blueRival, difficulty: 83 };
  const guest = { ...blueRival, promotionGuest: true };
  const settings = [
    weights,
    { ...weights, match: 40, win: 8, traditional: 12, legendary: 19, rivalDifficulty: 20, belt: 350, stripe: 30,
      lossTraditional: 3, lossLegendary: 7, lossRival: 2 },
    { ...weights, match: 0, win: 0, rivalDifficulty: 0, belt: 0, stripe: 0, lossTraditional: 0, lossLegendary: 0, lossRival: 0 },
  ];
  for (const fighter of [gus, ready]) {
    const original = structuredClone(fighter);
    for (const opponent of [rated, guest, { id: 'white', belt: 'white', difficulty: 98 }]) {
      for (const mode of ['easy', 'traditional', 'legendary']) {
        const before = statsFor(fighter);
        const won = statsFor(finish(fighter, mode, true, opponent));
        const lost = statsFor(finish(fighter, mode, false, opponent));
        for (const rates of settings) {
          const delta = after => Object.entries(rates).reduce((n, [key, value]) => n + (after[key] - before[key]) * value, 0);
          const preview = previewArenaPoints(rates, fighter, opponent, mode);
          assert.equal(preview.win, delta(won));
          assert.equal(preview.loss, delta(lost));
          for (const [outcome, result] of [['win', won], ['loss', lost]]) {
            const breakdown = preview.breakdowns[outcome];
            assert.equal(breakdown.outcome, outcome);
            assert.equal(breakdown.mode, mode);
            assert.equal(breakdown.opponent, opponent.name);
            assert.equal(breakdown.total, delta(result));
            assert.equal(breakdown.lines.reduce((n, row) => n + row.count * row.rate, 0), breakdown.total);
            assert.ok(breakdown.lines.every(row => row.amount === row.count * row.rate));
          }
        }
      }
    }
    assert.deepEqual(fighter, original, 'previewing does not update the roster');
  }
  const { breakdowns, ...totals } = previewArenaPoints(weights, ready, rated, 'legendary');
  assert.deepEqual(totals, { win: 998, loss: 30, rank: 900, rival: 63 });
  const details = outcome => breakdowns[outcome].lines.map(({ key, count, rate }) => [key, count, rate]);
  assert.deepEqual(details('win'), [
    ['match', 1, 20], ['win', 1, 5], ['mode', 1, 10], ['rival', 63, 1], ['belt', 1, 500], ['stripe', 4, 100],
  ]);
  assert.deepEqual(details('loss'), [['match', 1, 20], ['mode', 1, 4], ['rival', 6, 1]]);
  assert.equal(previewArenaPoints(weights, ready, guest, 'easy').rival, 38);
  assert.equal(previewArenaPoints(weights, ready, guest, 'easy').breakdowns.loss.difficulty, 58);
  assert.equal(previewArenaPoints(weights, ready, blueRival, 'easy').breakdowns.win.difficulty, null);
  assert.equal(previewArenaPoints(weights, ready, rated, 'legendary', null).win, 98,
    'training after a match has started cannot add a promotion');
});

test('the breakdown keeps the opponent, mode and individual rates from the result', () => {
  const [gus] = loadState().fighters;
  const rival = { ...blueRival, name: 'Mika', difficulty: 54 };
  const rates = { ...weights, lossRival: 3 };
  const { loss } = previewArenaPoints(rates, gus, rival, 'traditional').breakdowns;
  rival.name = 'Renamed';
  rival.difficulty = 98;
  rates.lossRival = 8;
  assert.deepEqual([loss.opponent, loss.difficulty, loss.mode, loss.total], ['Mika', 54, 'traditional', 31]);
  assert.deepEqual(loss.lines.at(-1), { key: 'rival', count: 3, rate: 3, amount: 9 });
});

test('rival credit is limited by non-starter wins and optional for legacy saves', () => {
  const [gus] = loadState().fighters;
  assert.equal(validRecord({ ...gus, rivalDifficultyWon: 1 }), false);
  const win = finish(gus, 'traditional', true, { ...blueRival, difficulty: 98 });
  assert.equal(validRecord(win), true);
  for (const rivalDifficultyWon of [-1, 79, '1', null, 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.equal(validRecord({ ...win, rivalDifficultyWon }), false);
  }
  delete win.rivalDifficultyWon;
  assert.equal(validRecord(win), true);
  assert.equal(points(statsFor(win)), 30);
});

test('mode counters must be known, nonnegative whole wins within the earned record', () => {
  const [gus] = loadState().fighters;
  const record = finish(gus, 'traditional');
  const { winsByMode } = record;
  for (const invalid of [
    null, [], 'legendary', { easy: 0, traditional: 1 }, { ...winsByMode, extreme: 0 },
    { easy: 0, traditional: 1, hard: 0 }, { ...winsByMode, traditional: -1 },
    { ...winsByMode, traditional: 0.5 }, { ...winsByMode, legendary: '0' },
    { ...winsByMode, legendary: 1 },
  ]) assert.equal(validRecord({ ...record, winsByMode: invalid }), false);
  for (const invalid of [
    { matches: 120 }, { wins: -1 }, { matches: 1000001 }, { losses: 0.5 }, { starterCredit: 'unknown' },
  ]) assert.equal(validRecord({ ...record, ...invalid }), false);
  assert.equal(validRecord({ ...gus, winsByMode }), false, 'starter wins cannot be claimed in a mode');
  assert.equal(validRecord({ ...record, winsByMode: undefined }), true);
  assert.equal(statsFor({ ...record, matches: 500 }).match, 1, 'a match needs a recorded result');
});

test('five fighters keep separate records, even with identical names and overlapping training', () => {
  const first = finish(createFighter({ id: 'one', name: 'Mira', progress: {
    ...learned(blue.slice(0, 9)), [blue[0]]: 30, 'unknown-lesson': 50,
  } }), 'legendary');
  const second = finish(createFighter({ id: 'two', name: 'Mira', progress: {
    ...learned(blue.slice(9, 18)), [blue[0]]: 50,
  } }), 'traditional');
  const third = finish(createFighter({ id: 'three', name: 'Jae' }), 'easy', false);
  const fourth = createFighter({ id: 'four', name: 'Lee', earnedBelt: 'white', progress: learned(blue) });
  const [gus] = loadState().fighters;
  const fighters = [second, gus, third, first, fourth];
  const result = leaderboardStats({ fighters, selectedFighterId: gus.id });
  assert.deepEqual(Object.keys(result), ['fighters'], 'no aggregate account score');
  assert.deepEqual(result.fighters.map(row => row.fighterId), fighters.map(fighter => fighter.id));
  assert.deepEqual(result.fighters.map(row => row.character), ['Mira', 'Gus', 'Jae', 'Mira', 'Lee']);
  assert.deepEqual(result.fighters, fighters.map(statsFor), 'each record matches the fighter scored alone');
  const [traditional, , , legendary] = result.fighters;
  assert.deepEqual([legendary.match, legendary.win, legendary.traditional, legendary.legendary], [1, 1, 0, 1]);
  assert.deepEqual([traditional.match, traditional.win, traditional.traditional, traditional.legendary], [1, 1, 1, 0]);
  assert.deepEqual([legendary.rep, legendary.learned, legendary.mastered], [8 * 5 + 30, 9, 0]);
  assert.deepEqual([traditional.rep, traditional.learned, traditional.mastered], [9 * 5 + 50, 10, 1]);
  assert.deepEqual(result.fighters.map(row => row.rank), [2, 2, 0, 1, 4]);
  assert.deepEqual(result.fighters.map(points), [
    200 + 30 + 95 + 10 * 15 + 30, 0, 20, 100 + 35 + 70 + 9 * 15, 400 + blue.length * 20,
  ]);
});

test('switching the selected fighter leaves each portrait, rank and score unchanged', () => {
  const [gus] = loadState().fighters;
  const champion = finish(createFighter({
    id: 'champion', name: 'Mira', athleteFace: 'tuya', athleteHair: 'braided-updo',
    athleteHairStyled: true, athleteHairColor: 'blond', athleteSkinTone: '#d99b71',
    earnedBelt: 'white', progress: learned(blue),
  }), 'legendary', true, blueRival);
  const fighters = [gus, champion];
  const first = leaderboardStats({ fighters, selectedFighterId: gus.id });
  const second = leaderboardStats({ fighters, selectedFighterId: champion.id });
  assert.deepEqual(first, second);
  const [starter, promoted] = first.fighters;
  assert.deepEqual(starter.portrait, savedAthleteAppearance(gus));
  assert.deepEqual(promoted.portrait, savedAthleteAppearance(champion));
  assert.notDeepEqual(starter.portrait, promoted.portrait);
  assert.deepEqual([starter.character, starter.rank, points(starter)], ['Gus', 2, 0]);
  assert.deepEqual([promoted.character, promoted.rank, points(promoted)], ['Mira', 5, 500 + 400 + blue.length * 20 + 35]);
});

test('public portraits include only normalized head choices, including for classic and malformed saves', () => {
  const url = 'https://example.invalid/untrusted.webp';
  for (const appearance of [
    { look: 'classic', gender: 'girl', hairStyle: 'curly guard', hairColor: '#3b251b', skinTone: '#a86b4d' },
    { look: 'unreal', athleteFace: url, athleteHair: url, athleteHairStyled: url,
      athleteHairColor: url, athleteSkinTone: url, athleteFacialHair: url, athleteBeard: url },
  ]) {
    const fighter = {
      ...createFighter(), ...appearance, portrait: { url }, avatar: url, giTop: url,
      email: 'private@example.invalid', activeRank: 4, stripes: 4, belt: 'blue',
    };
    const stats = statsFor(fighter);
    assert.deepEqual(stats.portrait, savedAthleteAppearance(appearance));
    assert.doesNotMatch(JSON.stringify(stats), /example\.invalid/);
    assert.deepEqual(Object.keys(stats).sort(), ['fighterId', 'character', 'rank', 'portrait', 'profile', ...Object.keys(weights)].sort());
    assert.equal(stats.rank, 0, 'rank comes from earned progress');
  }
});

test('profiles show each fighter’s actual techniques and full reps without counting starter gifts as points', () => {
  const [gus, ryon] = loadState().fighters;
  const [first, second] = rowsFor(gus, ryon);
  assert.deepEqual([points(first), points(second)], [0, 0]);
  assert.equal(first.profile.cleanReps, 300);
  assert.equal(Object.keys(first.profile.techniques).length, 10);
  assert.equal(first.profile.techniques['hip-toss'], 35);
  assert.equal(first.profile.techniques['double-leg-takedown'], 50);
  assert.deepEqual(second.profile.techniques, { 'establish-clinch': 5, 'trap-roll-escape': 5 });
  assert.equal(second.profile.cleanReps, 17, 'the remaining seven partial reps contribute only to the total');
  ryon.progress['take-the-back-mount'] = 5;
  const [trained, reset] = rowsFor(ryon, { ...gus, ...clearedProgress() });
  assert.equal(trained.profile.cleanReps, 18);
  assert.equal(trained.profile.techniques['take-the-back-mount'], 5);
  assert.equal(points(trained), 16, 'only one new rep and the learned bonus count');
  assert.deepEqual(reset.profile, { giTop: gus.giTop, giPants: gus.giPants, emblem: 'lion', cleanReps: 0, techniques: {} });
});

test('profiles accept custom hex colors and only catalog techniques at their actual learned rep counts', () => {
  const fighter = createFighter({
    giTop: '#Af310D', giPants: '#403abC', emblem: 'mountain',
    progress: { 'basic-tackle': 4, 'hip-toss': 5, 'double-leg-takedown': 50, 'unknown-lesson': 50 },
  });
  const profile = statsFor(fighter).profile;
  assert.deepEqual(profile, {
    giTop: '#af310d', giPants: '#403abc', emblem: 'mountain', cleanReps: 59,
    techniques: { 'hip-toss': 5, 'double-leg-takedown': 50 },
  });
  for (const emblem of customizationOptions.emblems) {
    assert.equal(publicFighterProfile({ ...profile, emblem }).emblem, emblem);
  }
  const mastered = Object.fromEntries(allMoves.map(({ id }) => [id, 50]));
  const full = statsFor(createFighter({ progress: mastered })).profile;
  assert.deepEqual(full.techniques, mastered);
  assert.equal(full.cleanReps, allMoves.length * 50);
  assert.deepEqual(publicFighterProfile(full), full);
});

test('cached profiles omit private fields, bogus assets and unlearned or invalid techniques', () => {
  const untrusted = {
    giTop: 'url(https://example.invalid)', giPants: ['#112233'], emblem: 'constructor',
    cleanReps: 9, fighterId: 'private', email: 'private@example.invalid', progress: { 'hip-toss': 50 },
    techniques: {
      'hip-toss': 5, 'basic-punch': 4, 'basic-kick': '9', 'basic-tackle': 50.5,
      'double-leg-takedown': 51, 'rear-naked-choke': -5, 'private-notes': 50,
    },
  };
  const expected = { giTop: '#f8fbff', giPants: '#f8fbff', emblem: 'none', cleanReps: 9, techniques: { 'hip-toss': 5 } };
  assert.deepEqual(publicFighterProfile(untrusted), expected);
  assert.deepEqual(statsFor({ ...createFighter(), ...untrusted, progress: untrusted.techniques }).profile, expected);
  const invalid = [
    null, undefined, {}, { cleanReps: 0 }, { ...expected, techniques: [] },
    ...[-1, 0, 4, 5.1, '9', 5 + (allMoves.length - 1) * 4 + 1].map(cleanReps => ({ ...expected, cleanReps })),
  ];
  for (const value of invalid) assert.equal(publicFighterProfile(value), null);
});

test('four stripes pay for training and the promotion bonus waits for the earned belt', () => {
  for (const [count, rank] of [[4, 0], [5, 1], [9, 1], [10, 2], [14, 2], [15, 3], [18, 3], [19, 4]]) {
    const fighter = createFighter({ earnedBelt: 'white', progress: learned(blue.slice(0, count)) });
    const { belt, stripes } = getBeltStatus(fighter);
    const stats = statsFor(fighter);
    assert.deepEqual([belt, stripes], ['white', rank]);
    assert.deepEqual([stats.rank, stats.belt, stats.stripe], [rank, 0, rank]);
    assert.equal(points(stats), count * (5 + 15) + rank * 100);
  }
  const [gus] = loadState().fighters;
  const extra = blue.filter(id => !gus.progress[id]);
  Object.assign(gus.progress, learned(extra));
  const pending = statsFor(gus);
  assert.deepEqual([pending.rank, pending.belt, pending.stripe], [4, 0, 2], 'starter wins do not promote Gus');
  assert.equal(points(pending), 9 * (5 + 15) + 2 * 100);
  for (const record of [finish(gus, 'easy', true, { id: 'white-rival', belt: 'white' }), finish(gus, 'easy', false, blueRival)]) {
    const unchanged = statsFor(record);
    assert.deepEqual([unchanged.rank, unchanged.belt, unchanged.stripe], [4, 0, 2]);
  }
  const promoted = statsFor(finish(gus, 'easy', true, blueRival));
  assert.deepEqual([promoted.rank, promoted.belt, promoted.stripe], [5, 1, 2]);
  assert.equal(points(promoted), points(pending) + 25 + 500);
});

test('saved advanced training unlocks four stripes only after earning the earlier belt', () => {
  const fighter = createFighter({ earnedBelt: 'white', progress: learned([...blue.slice(0, -1), 'purple-omoplata']) });
  const pending = statsFor(fighter);
  assert.deepEqual([pending.rank, pending.belt, pending.stripe, pending.learned], [3, 0, 3, 19]);
  assert.equal(points(pending), 19 * 20 + 3 * 100);
  fighter.progress[blue.at(-1)] = 5;
  const ready = statsFor(fighter);
  assert.deepEqual([ready.rank, ready.belt, ready.stripe], [4, 0, 4]);
  const firstWin = finish(fighter, 'easy', true, purpleRival);
  const first = statsFor(firstWin);
  assert.deepEqual([first.rank, first.belt, first.stripe], [9, 1, 8]);
  assert.equal(points(first), 20 * 20 + 8 * 100 + 500 + 25);
  const advanced = statsFor(finish(firstWin, 'easy', true, purpleRival));
  assert.deepEqual([advanced.rank, advanced.belt, advanced.stripe, advanced.learned], [10, 2, 8, 20]);
  assert.equal(points(advanced), points(first) + 25 + 500);
  const [gus] = loadState().fighters;
  Object.assign(gus.progress, learned(blue.filter(id => !gus.progress[id])), { 'purple-omoplata': 5 });
  const starter = statsFor(finish(finish(gus, 'easy', true, blueRival), 'easy', true, purpleRival));
  assert.deepEqual([starter.rank, starter.belt, starter.stripe, starter.learned], [10, 2, 6, 10]);
  assert.equal(points(starter), 10 * 20 + 6 * 100 + 2 * 500 + 2 * 25);
});

test('rebuilding pre-match saves preserves previously earned belts and never rewrites the roster', () => {
  for (const [ids, earnedBelt, expectedRank] of [
    [blue.slice(0, -1), 'white', 3], [blue, 'blue', 5], [[...blue, 'purple-omoplata'], 'purple', 10],
  ]) {
    const previous = createFighter({ progress: learned(ids) });
    delete previous.earnedBelt;
    const legacy = statsFor(previous);
    assert.equal(legacy.rank, expectedRank);
    assert.deepEqual(legacy, statsFor({ ...previous, earnedBelt }));
    assert.equal(Object.hasOwn(previous, 'earnedBelt'), false);
  }
});

test('training pays only new reps and thresholds and resetting or removing a fighter affects only that fighter', () => {
  const [gus, ryon] = loadState().fighters;
  gus.progress['hip-toss'] = 50;
  ryon.progress['take-the-back-mount'] = 5;
  const winner = finish(gus, 'legendary');
  const [first, second] = rowsFor(winner, ryon);
  assert.deepEqual([first.rep, first.learned, first.mastered, points(first)], [15, 0, 1, 15 + 30 + 35]);
  assert.deepEqual([second.rep, second.learned, second.mastered, points(second)], [1, 1, 0, 1 + 15]);
  const reset = { ...winner, ...clearedProgress() };
  const [cleared, retained] = rowsFor(reset, ryon);
  assert.equal(points(cleared), 0);
  assert.equal(cleared.fighterId, first.fighterId);
  assert.deepEqual(retained, second);
  assert.deepEqual(rowsFor(winner), [first]);
  assert.deepEqual(rowsFor(ryon), [second]);
  reset.progress['hip-toss'] = 5;
  assert.equal(points(statsFor(finish(reset, 'traditional'))), 5 + 15 + 30);
});

test('character display strips controls and replaces email addresses or empty names', () => {
  for (const [name, expected] of [[' A\u202eB\u0001 ', 'AB'], ['person@example.com', 'Challenger'], ['   ', 'Challenger']]) {
    assert.equal(statsFor(createFighter({ name })).character, expected);
  }
});
