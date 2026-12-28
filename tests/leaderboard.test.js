import test from 'node:test';
import assert from 'node:assert/strict';
import { leaderboardStats, validRecord } from '../settings-service/leaderboard.js';
import { defaultLeaderboardWeights as weights } from '../src/leaderboardWeights.js';
import { moves } from '../src/data/curriculum.js';
import {
  clearedProgress, createFighter, getBeltStatus, loadState, savedAthleteAppearance, withMatchResult,
} from '../src/storage.js';

const statsFor = (...fighters) => leaderboardStats({ fighters, selectedFighterId: fighters[0].id });
const points = stats => Object.entries(weights).reduce((sum, [key, value]) => sum + stats[key] * value, 0);
const blue = moves.filter(move => move.belt === 'blue' && !move.preview).map(move => move.id);
const learned = ids => Object.fromEntries(ids.map(id => [id, 5]));
const finish = (fighter, mode, won = true) => withMatchResult(fighter, { finished: true, matchPlayerWins: won }, mode, 1);

test('new and legacy rosters earn no leaderboard points from starter credits, even after renaming Gus', () => {
  const { fighters } = loadState();
  const [gus] = fighters;
  assert.equal(statsFor(...fighters).rank, 1, 'the visible rank still matches the game');
  assert.equal(points(statsFor(...fighters)), 0);
  gus.name = 'Renamed';
  for (const f of fighters) {
    delete f.starterCredit;
    delete f.winsByMode;
  }
  assert.equal(points(statsFor(...fighters, ...loadState().fighters)), 0);
  gus.matches++;
  gus.wins++;
  assert.equal(points(statsFor(...fighters)), 25, 'historical win has no difficulty multiplier');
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

test('roster totals combine match records while counting personal bests and rank only once', () => {
  const first = finish(createFighter({ id: 'one', name: 'First', progress: {
    ...learned(blue.slice(0, 9)), [blue[0]]: 30, 'unknown-lesson': 50,
  } }), 'legendary');
  const second = finish(createFighter({ id: 'two', name: 'Second', progress: {
    ...learned(blue.slice(9, 18)), [blue[0]]: 50,
  } }), 'traditional');
  const stats = statsFor(second, first);
  assert.equal(stats.character, 'Second');
  assert.deepEqual([stats.rank, stats.stripe, stats.belt], [1, 1, 0]);
  assert.deepEqual([stats.match, stats.win, stats.traditional, stats.legendary], [2, 2, 1, 1]);
  assert.deepEqual([stats.rep, stats.learned, stats.mastered], [17 * 5 + 50, 18, 1]);
  assert.equal(points(stats), 100 + 35 + 30 + 135 + 18 * 15 + 30);
});

test('switching fighters updates the portrait and active stripes while preserving account rank and points', () => {
  const [gus] = loadState().fighters;
  const champion = finish(createFighter({
    id: 'champion', name: 'Mira', athleteFace: 'tuya', athleteHair: 'braided-updo',
    athleteHairStyled: true, athleteHairColor: 'blond', athleteSkinTone: '#d99b71',
    progress: learned(blue.slice(0, 36)),
  }), 'legendary');
  const fighters = [gus, champion];
  const first = leaderboardStats({ fighters, selectedFighterId: gus.id });
  const second = leaderboardStats({ fighters, selectedFighterId: champion.id });
  assert.deepEqual(first.portrait, savedAthleteAppearance(gus));
  assert.deepEqual(second.portrait, savedAthleteAppearance(champion));
  assert.notDeepEqual(first.portrait, second.portrait);
  assert.deepEqual([first.character, first.activeRank, first.rank], ['Gus', 1, 4]);
  assert.deepEqual([second.character, second.activeRank, second.rank], ['Mira', 4, 4]);
  assert.equal(points(first), points(second));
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
    assert.doesNotMatch(JSON.stringify(stats.portrait), /example\.invalid/);
    assert.equal(stats.activeRank, 0, 'rank comes from earned progress');
  }
});

test('stripes and belt bonuses track in-game promotion and retain all earned stripes', () => {
  for (const [count, rank] of [[8, 0], [9, 1], [18, 2], [27, 3], [35, 3], [36, 4], [37, 4]]) {
    const fighter = createFighter({ progress: learned(blue.slice(0, count)) });
    const { belt, stripes } = getBeltStatus(fighter);
    const stats = statsFor(fighter);
    assert.equal(stats.rank, rank);
    assert.equal(stats.activeRank, rank);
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

test('training pays only new reps and thresholds, and resetting removes every previous credit', () => {
  const [gus, ryon] = loadState().fighters;
  gus.progress['hip-toss'] = 50;
  ryon.progress['take-the-back-mount'] = 5;
  const stats = statsFor(gus, ryon);
  assert.deepEqual([stats.rep, stats.learned, stats.mastered], [16, 1, 1]);
  assert.equal(points(stats), 16 + 15 + 30);
  const reset = { ...finish(gus, 'legendary'), ...clearedProgress() };
  assert.equal(points(statsFor(reset)), 0);
  reset.progress['hip-toss'] = 5;
  assert.equal(points(statsFor(finish(reset, 'traditional'))), 5 + 15 + 30);
});

test('character display strips controls and replaces email addresses or empty names', () => {
  for (const [name, expected] of [[' A\u202eB\u0001 ', 'AB'], ['person@example.com', 'Challenger'], ['   ', 'Challenger']]) {
    assert.equal(statsFor(createFighter({ name })).character, expected);
  }
});
