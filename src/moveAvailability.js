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

export function validArenaEnd(value) {
  return typeof value === 'string' && (value === 'hold' || Object.hasOwn(positionLabels, value));
}

export function validEndingsByStart(ends) {
  return Boolean(ends) && typeof ends === 'object' && !Array.isArray(ends)
    && Object.entries(ends).every(([from, end]) => Object.hasOwn(positionLabels, from) && validArenaEnd(end));
}

export function sameEndings(left = {}, right = {}) {
  return Object.keys(left).length === Object.keys(right).length
    && Object.entries(left).every(([from, end]) => right[from] === end);
}

// Keep only explicit choices. Inherited roles must continue to follow future
// changes to the technique's ending, even when both values coincide today.
export function updateArenaEndsByStart(current, move, starts, endings) {
  const next = { ...current };
  const selected = Object.fromEntries(Object.keys(positionLabels)
    .filter(from => starts.includes(from) && validArenaEnd(endings[from]))
    .map(from => [from, endings[from]]));
  if (Object.keys(selected).length) next[move.id] = selected;
  else delete next[move.id];
  return next;
}

// A blank selection follows the lesson's outcome rules. Holding position is
// an explicit choice even for lessons which would otherwise advance.
export function updateArenaEnd(current, move, end) {
  const next = { ...current };
  if (end === '') delete next[move.id];
  else if (validArenaEnd(end)) next[move.id] = end;
  return next;
}

// The lesson's original starts still determine its film, including when a
// match offers it from an entirely different role. Keep Training unchanged.
export function configuredArenaMoves(moves, arenaStarts, arenaEnds, arenaEndsByStart) {
  if (!arenaStarts && !arenaEnds && !arenaEndsByStart) return moves;
  return moves.flatMap(move => {
    const starts = arenaStarts?.[move.id];
    if (starts?.length === 0) return [];
    const end = arenaEnds?.[move.id];
    const byStart = arenaEndsByStart?.[move.id];
    const customEnd = validArenaEnd(end);
    const customByStart = validEndingsByStart(byStart) && Object.keys(byStart).length > 0;
    if (!starts && !customEnd && !customByStart) return [move];
    return [{
      ...move,
      ...(starts && { starts, lessonStarts: move.starts }),
      ...(customEnd && { arenaEnd: end }),
      ...(customByStart && { arenaEndsByStart: byStart }),
    }];
  });
}

// The standing strikes have Arena animations but no paired Training lessons.
export function hasArenaAnimation(move) {
  return move.id === 'basic-punch' || move.id === 'basic-kick' || hasRotoEdgeAnimation(move);
}

export function isMoveVisible(availability, move, surface) {
  const value = availability?.[move.id]?.[surface];
  if (typeof value === 'boolean') return value;
  return surface === 'arena' ? hasArenaAnimation(move) : hasRotoEdgeAnimation(move);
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
