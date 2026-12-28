export const leaderboardSize = 25;

export const defaultLeaderboardWeights = Object.freeze({
  belt: 500, stripe: 100, match: 20, win: 5, traditional: 5, legendary: 10,
  rep: 1, learned: 15, mastered: 30,
});

export const leaderboardLabels = Object.freeze({
  belt: 'Belt promotion',
  stripe: 'Stripe earned',
  match: 'Completed match',
  win: 'Win bonus',
  traditional: 'Traditional win extra',
  legendary: 'Legendary win extra',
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

export function storedLeaderboardWeights(snapshot) {
  return validLeaderboardWeights(snapshot?.leaderboardWeights) ? snapshot.leaderboardWeights : defaultLeaderboardWeights;
}
