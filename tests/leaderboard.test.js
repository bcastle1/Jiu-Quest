import test from 'node:test';
import assert from 'node:assert/strict';
import { leaderboardStats, scoreCounts, validRecord } from '../settings-service/leaderboard.js';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';
import { moves } from '../src/data/curriculum.js';
import {
  clearedProgress, createFighter, getBeltStatus, loadState, savedAthleteAppearance, withMatchResult,
} from '../src/storage.js';

const rowsFor = (...fighters) => leaderboardStats({ fighters, selectedFighterId: fighters[0].id }).fighters;
const statsFor = fighter => rowsFor(fighter)[0];
const points = stats => Object.entries(weights).reduce((sum, [key, value]) => sum + stats[key] * value, 0);
const blue = moves.filter(move => move.belt === 'blue' && !move.preview).map(move => move.id);
const learned = ids => Object.fromEntries(ids.map(id => [id, 5]));
const finish = (fighter, mode, won = true) => withMatchResult(fighter, { finished: true, matchPlayerWins: won }, mode, 1);

test('breakdowns reconcile with the published weights, including starters and zero-weight bonuses', () => {
  const [gus] = loadState().fighters;
  const seed = statsFor(gus);
  assert.deepEqual(Object.values(scoreCounts(seed, weights, 0)), Array(9).fill(0));
  const played = statsFor(finish(gus, 'legendary'));
  assert.deepEqual(scoreCounts(played, { ...weights, win: 0 }, 30), {
    belt: 0, stripe: 0, match: 1, win: 1, traditional: 0, legendary: 1, rep: 0, learned: 0, mastered: 0,
  });
  assert.equal(scoreCounts(played, weights, 30), null, 'never display a mismatched total');
  for (const count of [-1, null, undefined, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(scoreCounts({ ...played, win: count }, { ...weights, win: 0 }, 30), null);
  }
});

test('new and legacy rosters earn no leaderboard points from starter credits, even after renaming Gus', () => {
  const { fighters } = loadState();
  const [gus] = fighters;
  assert.equal(statsFor(gus).rank, 1, 'the visible rank still matches the game');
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
  assert.equal(points(statsFor(finish(gus, 'legendary', false))), 20);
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
  const fourth = createFighter({ id: 'four', name: 'Lee', progress: learned(blue.slice(0, 36)) });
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
  assert.deepEqual(result.fighters.map(row => row.rank), [1, 1, 0, 1, 4]);
  assert.deepEqual(result.fighters.map(points), [
    100 + 30 + 95 + 10 * 15 + 30, 0, 20, 100 + 35 + 70 + 9 * 15, 500 + 400 + 36 * 20,
  ]);
});

test('switching the selected fighter leaves each portrait, rank and score unchanged', () => {
  const [gus] = loadState().fighters;
  const champion = finish(createFighter({
    id: 'champion', name: 'Mira', athleteFace: 'tuya', athleteHair: 'braided-updo',
    athleteHairStyled: true, athleteHairColor: 'blond', athleteSkinTone: '#d99b71',
    progress: learned(blue.slice(0, 36)),
  }), 'legendary');
  const fighters = [gus, champion];
  const first = leaderboardStats({ fighters, selectedFighterId: gus.id });
  const second = leaderboardStats({ fighters, selectedFighterId: champion.id });
  assert.deepEqual(first, second);
  const [starter, promoted] = first.fighters;
  assert.deepEqual(starter.portrait, savedAthleteAppearance(gus));
  assert.deepEqual(promoted.portrait, savedAthleteAppearance(champion));
  assert.notDeepEqual(starter.portrait, promoted.portrait);
  assert.deepEqual([starter.character, starter.rank, points(starter)], ['Gus', 1, 0]);
  assert.deepEqual([promoted.character, promoted.rank, points(promoted)], ['Mira', 4, 500 + 400 + 36 * 20 + 35]);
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
    assert.deepEqual(Object.keys(stats).sort(), ['fighterId', 'character', 'rank', 'portrait', ...Object.keys(weights)].sort());
    assert.equal(stats.rank, 0, 'rank comes from earned progress');
  }
});

test('stripes and belt bonuses track in-game promotion and retain all earned stripes', () => {
  for (const [count, rank] of [[8, 0], [9, 1], [18, 2], [27, 3], [35, 3], [36, 4], [37, 4]]) {
    const fighter = createFighter({ progress: learned(blue.slice(0, count)) });
    const { belt, stripes } = getBeltStatus(fighter);
    const stats = statsFor(fighter);
    assert.equal(stats.rank, rank);
    assert.equal(stats.rank, belt === 'blue' ? 4 : stripes);
    assert.equal(points(stats), count * (5 + 15) + rank * 100 + (rank === 4 ? 500 : 0));
  }
  const [gus] = loadState().fighters;
  const extra = blue.filter(id => !gus.progress[id]).slice(0, 26);
  Object.assign(gus.progress, learned(extra));
  const promoted = statsFor(gus);
  assert.deepEqual([promoted.belt, promoted.rank, promoted.stripe], [1, 4, 3]);
  assert.equal(points(promoted), 26 * (5 + 15) + 3 * 100 + 500);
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
