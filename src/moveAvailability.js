import { hasRotoEdgeAnimation } from './data/rotoEdge.js';
import { positionLabels } from './data/curriculum.js';
export { hasRotoEdgeAnimation };

export const moveSurfaces = ['training', 'arena', 'insights'];

export function samePositions(left, right) {
  return left.length === right.length && left.every(id => right.includes(id));
}

// Only save exceptions. Removing the last exception restores the curriculum,
// while an explicit empty selection removes the technique from the Arena.
export function updateArenaStarts(current, move, selected) {
  const next = { ...current };
  const starts = Object.keys(positionLabels).filter(id => selected.includes(id));
  if (samePositions(starts, move.starts)) delete next[move.id];
  else next[move.id] = starts;
  return next;
}

// The lesson's original starts still determine its film, including when a
// match offers it from an entirely different role. Keep Training unchanged.
export function configuredArenaMoves(moves, arenaStarts) {
  if (!arenaStarts) return moves;
  return moves.flatMap(move => {
    const starts = arenaStarts[move.id];
    if (!starts) return [move];
    return starts.length ? [{ ...move, starts, lessonStarts: move.starts }] : [];
  });
}

export function isMoveVisible(availability, move, surface) {
  const value = availability?.[move.id]?.[surface];
  return typeof value === 'boolean' ? value : hasRotoEdgeAnimation(move);
}

// Publish only differences from the curriculum so new moves retain their defaults.
export function updateAvailability(availability, move, surface, enabled) {
  const next = { ...availability };
  const row = { ...next[move.id] };
  if (enabled === isMoveVisible({}, move, surface)) delete row[surface];
  else row[surface] = enabled;
  if (Object.keys(row).length) next[move.id] = row;
  else delete next[move.id];
  return next;
}

export function preferredTechnique(trainingMoves, id, belt) {
  return trainingMoves.find(move => move.id === id)
    ?? trainingMoves.find(move => move.belt === belt)
    ?? trainingMoves[0];
}

export function visibleBlueProgress(fighter, insightsMoves) {
  const blue = insightsMoves.filter(move => move.belt === 'blue' && !move.preview);
  const learned = blue.filter(move => (fighter.progress?.[move.id] ?? 0) >= 5).length;
  return { learned, total: blue.length, percent: blue.length ? 100 * learned / blue.length : 0 };
}
