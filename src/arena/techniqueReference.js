import { allMoves } from '../data/curriculum.js';
import { createArenaState, getPositionForSide, normalizeArenaState } from './outcome.js';

const curriculum = new Map(allMoves.map(move => [move.id, move]));

// Where a scoring position is broad, use the posture described by the lesson.
// Each position is written from the perspective of the athlete doing the move.
const relatedPositions = new Map([
  // The standing illustration is shared. The holder and the defender trade roles.
  ['guillotine-choke', 'standing-headlock-top'],
  ['guillotine-defense', 'standing-headlock'],
  ['standing-headlock-defense', 'standing-headlock'],
  // In these setups one leg is still between the other athlete's legs.
  ['take-back-guard-final-getup', 'half-guard-bottom'],
  ['brown-knee-cut', 'half-guard-top'],
  // The opponent has rolled to all fours and the performer is riding behind.
  ['take-back-modified-mount', 'turtle-top'],
  ['brown-crucifix', 'turtle-top'],
]);

// Display only. Arena scoring and follow-up moves still use the settled state.
export function techniqueReference(slug, performerSide = 'fighter', fallbackState) {
  const current = normalizeArenaState(fallbackState);
  const move = curriculum.get(slug);
  if (!move || slug === 'protect-position' || !['fighter', 'opponent'].includes(performerSide)) return current;

  const position = getPositionForSide(current, performerSide);
  // A punch or tackle can also start on the knees. A scramble has no stable
  // top/bottom roles, so use the lesson's controlling posture for the reference.
  const start = position !== 'scramble' && position !== move.arenaSetupFrom && move.starts.includes(position)
    ? position : move.starts[0];
  return createArenaState(relatedPositions.get(slug) ?? start, performerSide);
}
