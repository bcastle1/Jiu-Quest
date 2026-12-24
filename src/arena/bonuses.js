// These are points in the Arena score before it is scaled to 0–100.
export function trainingPoints(reps, algorithm) {
  return Math.min(20, Math.floor(reps / 5) * 2) * algorithm.trainingBonus;
}

export function matchPoints(matches, algorithm) {
  return Math.min(10, matches / 100) * algorithm.matchBonus;
}
