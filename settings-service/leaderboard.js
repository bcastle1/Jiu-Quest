import { allMoves, BELTS } from '../src/data/curriculum.js';
import { starterCreditFor, starterCredits } from '../src/starterCredits.js';
import { getBeltStatus, MAX_STRIPES, migrateEarnedBelt } from '../src/beltProgress.js';
import { arenaModes } from '../src/arenaModes.js';
import { gusAppearance, savedAthleteAppearance } from '../src/athleteAppearance.js';
import { defaultLeaderboardWeights, leaderboardUsernameLimit, tournamentBonuses, tournamentPoints } from '../src/leaderboardWeights.js';
import { maxRivalDifficulty, minRivalDifficulty, rivalLossCredit } from '../src/rivalDifficulty.js';
import { emblemAssets, safeHexColor } from '../src/unreal/athlete.js';
import { defaultNameFilter } from '../src/nameModeration.js';

const factors = Object.keys(defaultLeaderboardWeights);

function scoredRecord(counts, weights) {
  const result = {};
  let total = 0;
  for (const key of factors) {
    const count = counts?.[key];
    if (!Number.isSafeInteger(count) || count < 0) return null;
    result[key] = count;
    total += count * weights[key];
  }
  for (const [key, bonus] of Object.entries(tournamentBonuses(weights))) {
    if (!Object.hasOwn(counts, key)) continue;
    const count = counts[key];
    const limit = key === 'tournament' ? result.win : result.match - result.win;
    if (!Number.isSafeInteger(count) || count < 0 || count > limit) return null;
    if (count) result[key] = count;
    total += count * bonus;
  }
  // A forfeited or disconnected match earns no completion credit. Its
  // penalty can be the fighter's only score and can put them below zero.
  if (Object.hasOwn(counts, 'tournamentPenalty')) {
    const count = counts.tournamentPenalty;
    if (!Number.isSafeInteger(count) || count < 0) return null;
    if (count) result.tournamentPenalty = count;
    total -= count * tournamentPoints(weights).loss;
  }
  return Number.isSafeInteger(total) ? { counts: result, score: total } : null;
}

// Check the breakdown against the total used to rank this response.
export function scoreCounts(counts, weights, score) {
  const record = scoredRecord(counts, weights);
  return record && record.score === score ? record.counts : null;
}

// Lobby losses include penalties. Only completed matches earn base points.
// Use the registered fighter's cached rank, which includes starter progress.
export function lobbySkill({ stats, wins, losses, penalties }, weights) {
  if (!stats || ![stats.rank, stats.match, stats.win, wins, losses, penalties].every(n => Number.isSafeInteger(n) && n >= 0)
      || penalties > losses || stats.win > stats.match) return {};
  const belt = BELTS[Math.floor(stats.rank / (MAX_STRIPES + 1))];
  if (!belt) return {};
  const record = scoredRecord({
    ...stats, match: stats.match + wins + (losses - penalties), win: stats.win + wins,
    tournament: wins, lossTournament: losses - penalties, tournamentPenalty: penalties,
  }, weights);
  return record ? { belt, stripes: stats.rank % (MAX_STRIPES + 1), score: record.score } : {};
}

export function uniform({ giTop, giPants, emblem }) {
  return {
    giTop: safeHexColor(giTop), giPants: safeHexColor(giPants),
    emblem: typeof emblem === 'string' && Object.hasOwn(emblemAssets, emblem) ? emblem : 'none',
  };
}

const validReps = value => Number.isInteger(value) && value >= 0 && value <= 50;

// Rebuild the public fields even for cached rows. Reps below the learning
// threshold contribute to the total without revealing partially learned moves.
export function publicFighterProfile(profile) {
  const { cleanReps, techniques } = profile ?? {};
  if (!Number.isSafeInteger(cleanReps) || !techniques || typeof techniques !== 'object' || Array.isArray(techniques)) return null;
  const learned = {};
  let total = 0;
  for (const { id } of allMoves) {
    const reps = techniques[id];
    if (!validReps(reps) || reps < 5) continue;
    learned[id] = reps;
    total += reps;
  }
  const unlearned = allMoves.length - Object.keys(learned).length;
  if (cleanReps < total || cleanReps > total + 4 * unlearned) return null;
  return { ...uniform(profile), cleanReps, techniques: learned };
}

// Use the same normalized appearance and legacy fallback on both surfaces.
export function publicPortrait(portrait) {
  return savedAthleteAppearance(portrait ?? gusAppearance);
}

// Keep private roster keys and account IDs out of public standings.
export function publicStanding({ place, character, name, score, matches, wins, belt, stripes, portrait, counts, profile, online }, weights, filter = defaultNameFilter) {
  // Keep older accounts accessible while hiding inappropriate public usernames.
  if (name && (!Number.isInteger(place) || place < 1 ||
      (name.includes('@') ? place > 10 : place > leaderboardUsernameLimit || filter.containsProfanity(name)))) name = null;
  return { place, character: filter.safeFighterName(character), name, score, matches, wins, belt, stripes, online: online === true,
    counts: scoreCounts(counts, weights, score),
    profile: publicFighterProfile(profile),
    portrait: publicPortrait(portrait) };
}

function baseline(fighter) {
  return starterCredits[starterCreditFor(fighter)];
}

const maxLossCredit = rivalLossCredit({ difficulty: maxRivalDifficulty });

function validModeCounts(counts, limit) {
  return counts === undefined || (counts !== null && typeof counts === 'object' && !Array.isArray(counts)
    && Object.keys(counts).length === arenaModes.length
    && arenaModes.every(mode => Number.isSafeInteger(counts[mode]) && counts[mode] >= 0)
    && Object.values(counts).reduce((sum, n) => sum + n, 0) <= limit);
}

function validCredit(value, limit) {
  return value === undefined || (Number.isSafeInteger(value) && value >= 0 && value <= limit);
}

export function validRecord(fighter) {
  const { wins, matches, losses, winsByMode, starterCredit, earnedBelt } = fighter;
  if (![wins, losses, matches].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1000000)
      || wins + losses > matches) return false;
  if (starterCredit !== undefined && !['cleared', 'gus', 'ryon'].includes(starterCredit)) return false;
  // Curriculum updates can add lessons to a previously completed path.
  // getBeltStatus limits the scored rank to the still-complete paths.
  if (earnedBelt !== undefined && !BELTS.includes(earnedBelt)) return false;
  const starter = baseline(fighter);
  const earnedWins = Math.max(0, wins - (starter?.wins ?? 0));
  const earnedLosses = Math.max(0, losses - (starter?.losses ?? 0));
  return validModeCounts(winsByMode, earnedWins) && validModeCounts(fighter.lossesByMode, earnedLosses)
    && validCredit(fighter.rivalDifficultyWon, earnedWins * (maxRivalDifficulty - minRivalDifficulty))
    && validCredit(fighter.rivalDifficultyLost, earnedLosses * maxLossCredit);
}

// Cache counts for each fighter. The database applies the current published
// weights at read time. Selecting a fighter only changes the UI highlight.
function fighterStats(fighter, filter) {
  // A pre-promotion-match save can already hold a belt. An explicit white
  // belt, even with every technique learned, is still awaiting its first win.
  const { rank, promotions, earnedStripes } = getBeltStatus({ ...fighter, earnedBelt: migrateEarnedBelt(fighter) });
  const credit = baseline(fighter);
  const starter = getBeltStatus(credit);
  const name = fighter.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  const stats = {
    fighterId: fighter.id,
    character: name && !name.includes('@') ? filter.safeFighterName(name) : 'Challenger',
    portrait: savedAthleteAppearance(fighter),
    profile: { ...uniform(fighter), cleanReps: 0, techniques: {} },
    rank, stripe: Math.max(0, earnedStripes - starter.earnedStripes),
    belt: Math.max(0, promotions - starter.promotions),
    match: 0, win: 0, traditional: 0, legendary: 0, rivalDifficulty: 0,
    lossTraditional: 0, lossLegendary: 0, lossRival: 0, rep: 0, learned: 0, mastered: 0,
  };
  if (validRecord(fighter)) {
    // Count settled results only, and leave starter matches out of every bonus.
    stats.match = Math.max(0, fighter.wins + fighter.losses - (credit?.matches ?? 0));
    stats.win = Math.max(0, fighter.wins - (credit?.wins ?? 0));
    stats.traditional = fighter.winsByMode?.traditional ?? 0;
    stats.legendary = fighter.winsByMode?.legendary ?? 0;
    stats.rivalDifficulty = fighter.rivalDifficultyWon ?? 0;
    stats.lossTraditional = fighter.lossesByMode?.traditional ?? 0;
    stats.lossLegendary = fighter.lossesByMode?.legendary ?? 0;
    stats.lossRival = fighter.rivalDifficultyLost ?? 0;
  }
  for (const { id } of allMoves) {
    const reps = fighter.progress[id];
    if (!validReps(reps) || !reps) continue;
    // The profile shows the fighter's full repertoire, including starter
    // techniques. Only the score subtracts the original training credits.
    stats.profile.cleanReps += reps;
    if (reps >= 5) stats.profile.techniques[id] = reps;
    const start = credit?.progress[id] ?? 0;
    stats.rep += Math.max(0, reps - start);
    if (reps >= 5 && start < 5) stats.learned++;
    if (reps >= 50 && start < 50) stats.mastered++;
  }
  return stats;
}

export function leaderboardStats({ fighters }, filter = defaultNameFilter) {
  return { fighters: fighters.map(fighter => fighterStats(fighter, filter)) };
}
