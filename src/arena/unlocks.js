import { hasRotoEdgeAnimation } from '../data/rotoEdge.js';

export function needsTechniqueVideo(fighter, move) {
  return move.type !== "basic" && hasRotoEdgeAnimation(move)
    && !(Array.isArray(fighter.watchedTechniques) && fighter.watchedTechniques.includes(move.id));
}

export function isMoveUnlocked(fighter, move) {
  return move.type === "basic" || ((fighter.progress?.[move.id] ?? 0) >= 5 && !needsTechniqueVideo(fighter, move));
}
