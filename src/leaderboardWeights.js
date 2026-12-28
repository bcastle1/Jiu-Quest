import { minRivalDifficulty } from './rivalDifficulty.js';

export const leaderboardSize = 25;

export const defaultLeaderboardWeights = Object.freeze({
  belt: 500, stripe: 100, match: 20, win: 5, traditional: 5, legendary: 10, rivalDifficulty: 1,
  rep: 1, learned: 15, mastered: 30,
});

export const leaderboardLabels = Object.freeze({
  belt: 'Belt promotion',
  stripe: 'Stripe earned',
  match: 'Completed match',
  win: 'Win bonus',
  traditional: 'Traditional win extra',
  legendary: 'Legendary win extra',
  rivalDifficulty: `Rival bonus per level above ${minRivalDifficulty}`,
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
    && weights.traditional > 0 && weights.legendary > weights.traditional;
}

// Nine-field saves predate the rival bonus. Keep all their other custom
// values, and preserve the published rate when an older editor saves.
export function completeLeaderboardWeights(weights, current = defaultLeaderboardWeights) {
  if (weights && typeof weights === 'object' && !Array.isArray(weights) && !Object.hasOwn(weights, 'rivalDifficulty')) {
    return { ...weights, rivalDifficulty: current.rivalDifficulty };
  }
  return weights;
}

export function storedLeaderboardWeights(snapshot) {
  const weights = completeLeaderboardWeights(snapshot?.leaderboardWeights);
  return validLeaderboardWeights(weights) ? weights : defaultLeaderboardWeights;
}
