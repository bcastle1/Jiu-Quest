// These are points in the Arena score before it is scaled to 0–100.
export function trainingPoints(reps, algorithm) {
  return Math.min(20, Math.floor(reps / 5) * 2) * algorithm.trainingBonus;
}

export function matchPoints(matches, algorithm) {
  return Math.min(10, matches / 100) * algorithm.matchBonus;
}

// Speed works in percentage points after the matchup. Reserve room at the
// top so even a high-accuracy fighter can gain by finishing in half the time.
export function submissionSpeedLimits(weight) {
  const maxBonus = Number.isFinite(weight) ? 12 * Math.max(0, Math.min(2, weight)) : 0;
  return { maxBonus, baseCap: 100 - maxBonus / 2 };
}
