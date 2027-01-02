import { maxRivalDifficulty, minRivalDifficulty, rivalLossCredit, rivalLossStep, rivalWinCredit } from './rivalDifficulty.js';

export const leaderboardSize = 100;
// The size of the standings is independent of existing sharing choices and roster settings.
export const leaderboardUsernameLimit = 25;
export const maxFighterLimit = 25;
export const defaultFighterLimit = 2;

// This controls eligibility for the board, separate from point values.
export function validFighterLimit(value) {
  return Number.isInteger(value) && value >= 1 && value <= maxFighterLimit;
}

export function storedFighterLimit(snapshot) {
  const limit = snapshot?.maxFightersPerAccount;
  return validFighterLimit(limit) ? limit : defaultFighterLimit;
}

export const defaultLeaderboardWeights = Object.freeze({
  belt: 500, stripe: 100, match: 20, win: 5, traditional: 5, legendary: 10, rivalDifficulty: 1,
  lossTraditional: 2, lossLegendary: 4, lossRival: 1,
  rep: 1, learned: 15, mastered: 30,
});

// Tournament results already count toward completed matches and all wins.
// Beat the highest Legendary opponent bonus on each result, even when an
// admin adjusts the value of a difficulty level.
const strongestRival = { difficulty: maxRivalDifficulty };
export function tournamentBonuses(weights) {
  return {
    tournament: weights.legendary + rivalWinCredit(strongestRival) * weights.rivalDifficulty + 5,
    lossTournament: weights.lossLegendary + rivalLossCredit(strongestRival) * weights.lossRival + 2,
  };
}

export function tournamentPoints(weights = defaultLeaderboardWeights) {
  const { tournament, lossTournament } = tournamentBonuses(weights);
  return { win: weights.match + weights.win + tournament, loss: weights.match + lossTournament };
}

export const leaderboardLabels = Object.freeze({
  belt: 'Belt promotion',
  stripe: 'Stripe earned',
  match: 'Completed match',
  win: 'Win bonus',
  traditional: 'Traditional win extra',
  legendary: 'Legendary win extra',
  rivalDifficulty: `Rival bonus per level above ${minRivalDifficulty}`,
  lossTraditional: 'Traditional loss extra',
  lossLegendary: 'Legendary loss extra',
  lossRival: `Loss bonus per ${rivalLossStep} levels above ${minRivalDifficulty}`,
  rep: 'Clean rep',
  learned: 'Technique learned',
  mastered: 'Technique mastered',
});

export const maxLeaderboardWeight = 10000;
const keys = Object.keys(defaultLeaderboardWeights);

export function validLeaderboardWeights(weights) {
  return weights !== null && typeof weights === 'object' && !Array.isArray(weights)
    && Object.keys(weights).length === keys.length
    && keys.every(key => Object.hasOwn(weights, key) && Number.isInteger(weights[key])
      && weights[key] >= 0 && weights[key] <= maxLeaderboardWeight)
    && weights.traditional > 0 && weights.legendary > weights.traditional
    && weights.lossLegendary >= weights.lossTraditional;
}

// Keep custom rates from older saves and preserve new rates when an older
// editor publishes. A partially supplied set of loss rates is invalid.
export function completeLeaderboardWeights(weights, current = defaultLeaderboardWeights) {
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) return weights;
  const missingWinRate = !Object.hasOwn(weights, 'rivalDifficulty');
  const missingLossRates = ['lossTraditional', 'lossLegendary', 'lossRival'].every(key => !Object.hasOwn(weights, key));
  if (missingWinRate || missingLossRates) {
    const { rivalDifficulty, lossTraditional, lossLegendary, lossRival } = current;
    return {
      ...weights,
      ...(missingWinRate && { rivalDifficulty }),
      ...(missingLossRates && { lossTraditional, lossLegendary, lossRival }),
    };
  }
  return weights;
}

export function storedLeaderboardWeights(snapshot) {
  const weights = completeLeaderboardWeights(snapshot?.leaderboardWeights);
  return validLeaderboardWeights(weights) ? weights : defaultLeaderboardWeights;
}
