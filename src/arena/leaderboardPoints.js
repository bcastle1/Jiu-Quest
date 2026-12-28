import { getBeltStatus, promotionChallenge } from '../beltProgress.js';
import { rivalLossCredit, rivalWinCredit } from '../rivalDifficulty.js';
import { withMatchResult } from '../storage.js';

// Both results include the match points. Only wins can earn promotions.
export function arenaLeaderboardPoints(weights, opponent, mode, before, after) {
  const rival = rivalWinCredit(opponent) * weights.rivalDifficulty;
  const modeBonus = mode === 'traditional' || mode === 'legendary' ? weights[mode] : 0;
  const lossMode = mode === 'legendary' ? weights.lossLegendary : mode === 'traditional' ? weights.lossTraditional : 0;
  const rank = after ? (after.promotions - before.promotions) * weights.belt
    + (after.earnedStripes - before.earnedStripes) * weights.stripe : 0;
  return {
    win: weights.match + weights.win + modeBonus + rival + rank,
    loss: weights.match + lossMode + rivalLossCredit(opponent) * weights.lossRival,
    rival, rank,
  };
}

export function previewArenaPoints(weights, fighter, opponent, mode, challenge = promotionChallenge(fighter, opponent)) {
  if (!challenge || challenge.opponentId !== opponent.id) return arenaLeaderboardPoints(weights, opponent, mode);
  // Project the same promotion as a real win, including stripes earned in
  // advance. This creates a new record without touching the saved fighter.
  const won = withMatchResult(fighter, { finished: true, matchPlayerWins: true },
    mode, fighter.updatedAt, challenge, opponent);
  return arenaLeaderboardPoints(weights, opponent, mode, getBeltStatus(fighter), getBeltStatus(won));
}
