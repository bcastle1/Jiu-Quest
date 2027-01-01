import studies from '../unreal/techniqueStudies.json' with { type: 'json' };
import mounted from '../unreal/mountedStudy.json' with { type: 'json' };

// The mounted arm lock is packed separately. Every other study has two
// performances on the same frame clock. Use the exact slug for all consumers.
export const pairedStudies = [
  ...studies.map(study => {
    const { fps, frames, width, height } = study;
    const takes = ['fighter', 'opponent'].map(performerSide => ({ performerSide, fps, frames, width, height }));
    return { ...study, takes };
  }),
  { slug: 'straight-armlock-mount', title: 'Straight Arm Lock', takes: mounted },
];

const ids = new Set();
for (const { slug, takes } of pairedStudies) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || ids.has(slug) || Object.hasOwn(Object.prototype, slug)) {
    throw new Error('Invalid or duplicate RotoEdge technique ID: ' + slug);
  }
  if (takes.length !== 2 || !['fighter', 'opponent'].every(side => takes.some(take => take.performerSide === side))
      || !takes.every(take => [take.frames, take.fps, take.width, take.height].every(n => Number.isFinite(n) && n > 0))) {
    throw new Error('Incomplete RotoEdge performance: ' + slug);
  }
  ids.add(slug);
}

export function hasRotoEdgeAnimation(move) {
  return ids.has(move.id);
}

// These films can end somewhere other than the settled position. Custom
// endings also use the selected role instead of the lesson's last frame.
export function needsControlPose(move) {
  return Boolean(move?.arenaEnd) || move?.id === 'hip-toss' || move?.id === 'headlock-escape-2';
}

// Keep the source order and move objects intact for scoring and opponent selection.
export function splitByAnimation(moves) {
  const animated = [];
  const other = [];
  for (const move of moves) {
    (hasRotoEdgeAnimation(move) ? animated : other).push(move);
  }
  return { animated, other };
}

export function rotoEdgeFirst(moves) {
  const { animated, other } = splitByAnimation(moves);
  return [...animated, ...other];
}
