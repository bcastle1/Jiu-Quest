import { BELTS, promotionPaths } from './data/curriculum.js';

export const MAX_STRIPES = 3;
const quarters = MAX_STRIPES + 1;

export function clampStripes(value) {
  return Math.min(MAX_STRIPES, Math.max(0, Math.trunc(Number(value) || 0)));
}

// A single rep can complete several paths when later techniques were learned
// early. Present each belt in order while the save keeps the full result.
export function promotionAwards(before, after) {
  if (after.rank <= before.rank) return [];
  const awards = BELTS.slice(before.promotions + 1, after.promotions + 1)
    .map(belt => ({ belt, stripes: 0 }));
  if (after.stripes) awards.push({ belt: after.belt, stripes: after.stripes });
  return awards;
}

// Keep work on later belts visible, but stop at the first incomplete or
// unreleased path. Completing a path earns the belt instead of a fourth stripe.
export function getBeltStatus({ progress } = {}) {
  const paths = {};
  for (const [belt, ids] of Object.entries(promotionPaths)) {
    const learned = ids.filter(id => progress?.[id] >= 5).length;
    const total = ids.length;
    // An empty curriculum is locked, even if a fighter trained every preview.
    paths[belt] = { learned, total, complete: total > 0 && learned === total };
  }

  let promotions = 0;
  for (const target of BELTS.slice(1)) {
    if (!paths[target].complete) break;
    promotions++;
  }
  const belt = BELTS[promotions];
  const target = BELTS[promotions + 1];
  const { learned, total } = paths[target] ?? { learned: 0, total: 0 };
  const stripes = total ? Math.floor(learned * quarters / total) : 0;
  const nextThreshold = total ? Math.ceil((stripes + 1) * total / quarters) : null;
  return {
    belt, stripes, target, paths, nextThreshold, promotions,
    rank: promotions * quarters + stripes,
    earnedStripes: promotions * MAX_STRIPES + stripes,
  };
}
