import { BELTS, promotionPaths } from './data/curriculum.js';

export const MAX_STRIPES = 3;
const quarters = MAX_STRIPES + 1;

export function clampStripes(value) {
  return Math.min(MAX_STRIPES, Math.max(0, Math.trunc(Number(value) || 0)));
}

// Keep work on later belts visible, but stop at the first incomplete or
// unreleased path. Completing a path earns the belt instead of a fourth stripe.
export function getBeltStatus({ progress } = {}) {
  const paths = {};
  for (const [belt, ids] of Object.entries(promotionPaths)) {
    const learned = ids.filter(id => progress?.[id] >= 5).length;
    paths[belt] = { learned, total: ids.length };
  }

  let promotions = 0;
  for (const target of BELTS.slice(1)) {
    const { learned, total } = paths[target];
    if (!total || learned < total) break;
    promotions++;
  }
  const belt = BELTS[promotions];
  const target = BELTS[promotions + 1];
  const { learned, total } = paths[target] ?? { learned: 0, total: 0 };
  const stripes = total ? Math.floor(learned * quarters / total) : 0;
  const nextThreshold = Math.ceil((stripes + 1) * total / quarters);
  return {
    belt, stripes, target, paths, nextThreshold, promotions,
    rank: promotions * quarters + stripes,
    earnedStripes: promotions * MAX_STRIPES + stripes,
  };
}
