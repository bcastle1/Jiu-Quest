import { allMoves } from '../src/data/curriculum.js';
import { BLUE_BELT_REQUIREMENT, starterCreditFor, starterCredits } from '../src/starterCredits.js';
import { arenaModes } from '../src/arenaModes.js';
import { gusAppearance, savedAthleteAppearance } from '../src/athleteAppearance.js';

// A confirmed player can appear before the first roster sync.
export function withPortrait(row) {
  return { ...row, portrait: savedAthleteAppearance(row.portrait ?? gusAppearance) };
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

// Save the counts, never the weighted score. Publishing weights immediately
// updates every standing, including players who haven't returned to the site.
export function leaderboardStats({ fighters, selectedFighterId }) {
  const stats = { match: 0, win: 0, traditional: 0, legendary: 0, rep: 0, learned: 0, mastered: 0,
    belt: 0, stripe: 0, rank: 0, character: 'Gus' };
  const best = new Map();
  for (const fighter of fighters) {
    const rank = steps(fighter.progress);
    if (fighter.id === selectedFighterId) {
      // A fighter name must never accidentally opt a player into sharing an address.
      const name = fighter.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
      stats.character = name && !name.includes('@') ? name : 'Challenger';
      stats.activeRank = rank;
      // Use the same closed set of appearance options as the roster. Never
      // publish a saved fighter object, arbitrary image URL or account metadata.
      stats.portrait = savedAthleteAppearance(fighter);
    }
    const credit = baseline(fighter);
    stats.rank = Math.max(stats.rank, rank);
    stats.stripe = Math.max(stats.stripe, rank - steps(credit?.progress));
    if (rank === 4) stats.belt = 1;
    if (validRecord(fighter)) {
      // Only settled wins and losses count. Do not reward a stray match counter.
      stats.match += Math.max(0, fighter.wins + fighter.losses - (credit?.matches ?? 0));
      stats.win += Math.max(0, fighter.wins - (credit?.wins ?? 0));
      stats.traditional += fighter.winsByMode?.traditional ?? 0;
      stats.legendary += fighter.winsByMode?.legendary ?? 0;
    }
    for (const { id } of allMoves) {
      const reps = fighter.progress[id] ?? 0;
      const start = credit?.progress[id] ?? 0;
      if (reps <= start) continue;
      const move = best.get(id) ?? { earned: 0, learned: false, mastered: false };
      move.earned = Math.max(move.earned, reps - start);
      move.learned ||= reps >= 5 && start < 5;
      move.mastered ||= reps >= 50 && start < 50;
      best.set(id, move);
    }
  }
  for (const move of best.values()) {
    stats.rep += move.earned;
    if (move.learned) stats.learned++;
    if (move.mastered) stats.mastered++;
  }
  return stats;
}
