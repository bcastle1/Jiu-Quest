export const minRivalDifficulty = 20;
export const maxRivalDifficulty = 98;
export const rivalLossStep = 10;

const npcBeltBase = { white: 42, blue: 58, purple: 70, brown: 80, black: 90 };

export function npcBaseDifficulty(npc) {
  return npc.difficulty ?? npcBeltBase[npc.belt] ?? 44;
}

// Only promotion guests deliberately use a belt instead of a difficulty.
// Missing historical opponents and malformed ratings earn no extra credit.
export function rivalScoringDifficulty(npc) {
  if (!npc) return null;
  const guest = npc.promotionGuest === true && typeof npc.belt === 'string' && Object.hasOwn(npcBeltBase, npc.belt);
  const difficulty = guest && npc.difficulty === undefined ? npcBaseDifficulty(npc) : npc.difficulty;
  return Number.isInteger(difficulty) && difficulty >= minRivalDifficulty && difficulty <= maxRivalDifficulty
    ? difficulty : null;
}

export function rivalWinCredit(npc) {
  return (rivalScoringDifficulty(npc) ?? minRivalDifficulty) - minRivalDifficulty;
}

// Each loss earns whole steps on its own, with no carry between opponents.
export function rivalLossCredit(npc) {
  return Math.floor(rivalWinCredit(npc) / rivalLossStep);
}
