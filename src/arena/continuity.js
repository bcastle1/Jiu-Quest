import { hasRotoEdgeAnimation, needsControlPose } from '../data/rotoEdge.js';
import { arenaStrikeSlug, isArenaClipStart } from '../unreal/techniqueIds.js';
import { getPositionForSide } from './outcome.js';

// Reuse actual paired Unreal frames when a position decision has no film.
// Each reference specifies the role occupied by the performer in that frame.
// The same sample works for the opposite role by exchanging the two athletes.
const references = [
  ['side-top', 'double-leg-takedown', true],
  ['mount-bottom', 'trap-roll-escape', false],
  ['guard-bottom', 'elevator-sweep', false],
  ['open-guard-bottom', 'double-ankle-sweep', false],
  ['back-control', 'rear-naked-choke', false],
  ['rear-clinch', 'rear-takedown', false],
  ['standing-headlock', 'standing-headlock-defense', false],
  ['headlock', 'headlock-escape-2', false],
  ['clinch', 'guillotine-defense', false],
];

const seatedGuard = opponentWins => ({ slug: 'hook-sweep', seated: true, end: false, opponentWins });

export function positionPose(state) {
  if (getPositionForSide(state) === 'open-guard-top') return seatedGuard(true);
  for (const side of ['fighter', 'opponent']) {
    const role = getPositionForSide(state, side);
    const reference = references.find(([from]) => from === role);
    if (reference) return { slug: reference[1], end: reference[2], opponentWins: side === 'opponent' };
  }
  return null;
}

// Store identifiers, never a canvas or a chain of prior results. A defended
// attack must leave the exact previous sample in place, even across remounts.
export function exchangePoses(previous, { start, end, move, startedFrom, actorIsPlayer, finished, knockdown }) {
  const openingPose = previous?.end?.position === start.position
    ? previous.endPose : positionPose(start);
  if (finished && !move?.arenaEnd) return { openingPose, endPose: null };
  if (!move || start.position === end.position) return { openingPose, endPose: openingPose };
  if (knockdown) {
    const slug = arenaStrikeSlug({ move, startedFrom, knockdown });
    return { openingPose, endPose: { slug, end: true, opponentWins: !actorIsPlayer } };
  }
  // The Hook Sweep setup keeps the opponent standing. Only play the
  // sweep itself if the player selects and wins it on a later exchange.
  if (move.id === 'arena-sit-guard') {
    return { openingPose, endPose: seatedGuard(!actorIsPlayer) };
  }
  // Hip Toss stops before side control. The headlock escape demonstrates a
  // different finish. Settle into the actual pin recorded by the chart.
  const useLast = hasRotoEdgeAnimation(move) && isArenaClipStart(move, startedFrom)
    && !needsControlPose(move);
  const endPose = useLast
    ? { slug: move.id, end: true, opponentWins: !actorIsPlayer }
    : positionPose(end);
  return { openingPose, endPose };
}
