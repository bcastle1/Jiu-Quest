import { getBeltStatus, promotionChallenge } from '../beltProgress.js';
import { rivalScoringDifficulty, rivalLossCredit, rivalWinCredit } from '../rivalDifficulty.js';
import { withMatchResult } from '../storage.js';

function factor(key, count, rate) {
  return { key, count, rate, amount: count * rate };
}

// Each displayed total is summed from the same rows shown on click. Keep
// the match details with the rows so a later settings refresh cannot mix rates.
export function arenaLeaderboardPoints(weights, opponent, mode, before, after) {
  const match = factor('match', 1, weights.match);
  const rival = factor('rival', rivalWinCredit(opponent), weights.rivalDifficulty);
  const modeBonus = mode === 'traditional' || mode === 'legendary' ? weights[mode] : 0;
  const lossMode = mode === 'legendary' ? weights.lossLegendary : mode === 'traditional' ? weights.lossTraditional : 0;
  const belt = factor('belt', after ? after.promotions - before.promotions : 0, weights.belt);
  const stripes = factor('stripe', after ? after.earnedStripes - before.earnedStripes : 0, weights.stripe);
  function breakdown(outcome, lines) {
    return {
      outcome, mode, opponent: opponent?.name, difficulty: rivalScoringDifficulty(opponent),
      lines, total: lines.reduce((sum, line) => sum + line.amount, 0),
    };
  }
  const breakdowns = {
    win: breakdown('win', [
      match, factor('win', 1, weights.win), factor('mode', 1, modeBonus), rival,
      ...[belt, stripes].filter(line => line.count > 0),
    ]),
    loss: breakdown('loss', [
      match, factor('mode', 1, lossMode), factor('rival', rivalLossCredit(opponent), weights.lossRival),
    ]),
  };
  return {
    win: breakdowns.win.total, loss: breakdowns.loss.total, rival: rival.amount,
    rank: belt.amount + stripes.amount, breakdowns,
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
