import { allMoves } from '../src/data/curriculum.js';
import { BLUE_BELT_REQUIREMENT, starterCreditFor, starterCredits } from '../src/starterCredits.js';
import { arenaModes } from '../src/arenaModes.js';
import { gusAppearance, savedAthleteAppearance } from '../src/athleteAppearance.js';
import { defaultLeaderboardWeights } from '../src/leaderboardWeights.js';
import { emblemAssets, safeHexColor } from '../src/unreal/athlete.js';
import { containsProfanity } from './usernameModeration.js';

const factors = Object.keys(defaultLeaderboardWeights);

// Only return the scoring counters. Check them against the same published
// weights and total used to rank this response, including zero-point rows.
export function scoreCounts(counts, weights, score) {
  const result = {};
  let total = 0;
  for (const key of factors) {
    const count = counts?.[key];
    if (!Number.isSafeInteger(count) || count < 0) return null;
    result[key] = count;
    total += count * weights[key];
  }
  return Number.isSafeInteger(total) && total === score ? result : null;
}

function uniform({ giTop, giPants, emblem }) {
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

// Keep private roster keys and account IDs out of public standings.
export function publicStanding({ place, character, name, score, matches, wins, belt, stripes, portrait, counts, profile }, weights) {
  // Keep older accounts accessible while hiding inappropriate public usernames.
  if (name && !name.includes('@') && containsProfanity(name)) name = null;
  return { place, character, name, score, matches, wins, belt, stripes,
    counts: scoreCounts(counts, weights, score),
    profile: publicFighterProfile(profile),
    portrait: savedAthleteAppearance(portrait ?? gusAppearance) };
}

const promotionMoves = allMoves.filter(move => move.belt === 'blue' && !move.preview);

function steps(progress) {
  const learned = promotionMoves.filter(({ id }) => progress?.[id] >= 5).length;
  return Math.min(4, Math.floor(learned * 4 / BLUE_BELT_REQUIREMENT));
}

function baseline(fighter) {
  return starterCredits[starterCreditFor(fighter)];
}

export function validRecord(fighter) {
  const { wins, matches, losses, winsByMode, starterCredit } = fighter;
  if (![wins, losses, matches].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1000000)
      || wins + losses > matches) return false;
  if (starterCredit !== undefined && !['cleared', 'gus', 'ryon'].includes(starterCredit)) return false;
  if (winsByMode === undefined) return true;
  return winsByMode !== null && typeof winsByMode === 'object' && !Array.isArray(winsByMode)
    && Object.keys(winsByMode).length === arenaModes.length
    && arenaModes.every(mode => Number.isSafeInteger(winsByMode[mode]) && winsByMode[mode] >= 0)
    && Object.values(winsByMode).reduce((sum, n) => sum + n, 0) <= Math.max(0, wins - (baseline(fighter)?.wins ?? 0));
}

// Cache counts for each fighter. The database applies the current published
// weights at read time. Selecting a fighter only changes the UI highlight.
function fighterStats(fighter) {
  const rank = steps(fighter.progress);
  const credit = baseline(fighter);
  const name = fighter.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  const stats = {
    fighterId: fighter.id,
    character: name && !name.includes('@') ? name : 'Challenger',
    portrait: savedAthleteAppearance(fighter),
    profile: { ...uniform(fighter), cleanReps: 0, techniques: {} },
    rank, stripe: Math.max(0, rank - steps(credit?.progress)), belt: rank === 4 ? 1 : 0,
    match: 0, win: 0, traditional: 0, legendary: 0, rep: 0, learned: 0, mastered: 0,
  };
  if (validRecord(fighter)) {
    // Count settled results only, and leave starter matches out of every bonus.
    stats.match = Math.max(0, fighter.wins + fighter.losses - (credit?.matches ?? 0));
    stats.win = Math.max(0, fighter.wins - (credit?.wins ?? 0));
    stats.traditional = fighter.winsByMode?.traditional ?? 0;
    stats.legendary = fighter.winsByMode?.legendary ?? 0;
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

export function leaderboardStats({ fighters }) {
  return { fighters: fighters.map(fighterStats) };
}
