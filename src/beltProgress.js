import { BELTS, promotionPaths } from './data/curriculum.js';

export const MAX_STRIPES = 4;

export function clampStripes(value) {
  return Math.min(MAX_STRIPES, Math.max(0, Math.trunc(Number(value) || 0)));
}

// Winning a belt can also reveal stripes earned by practising the next
// curriculum early. The next belt still needs a separate match.
export function promotionAwards(before, after) {
  if (after.rank <= before.rank) return [];
  const awards = BELTS.slice(before.promotions + 1, after.promotions + 1)
    .map(belt => ({ belt, stripes: 0 }));
  if (after.stripes) awards.push({ belt: after.belt, stripes: after.stripes });
  return awards;
}

// Only call this at a save boundary. Pre-challenge saves already displayed
// every contiguous completed path as an earned belt. Never infer a win from
// match totals, which have no information about opponents or timing.
export function migrateEarnedBelt(fighter) {
  if (Object.hasOwn(fighter, 'earnedBelt')) {
    return BELTS.includes(fighter.earnedBelt) ? fighter.earnedBelt : BELTS[0];
  }
  return getBeltStatus({ progress: fighter.progress, earnedBelt: BELTS.at(-1) }).belt;
}

export function getBeltStatus({ progress, earnedBelt = BELTS[0] } = {}) {
  const paths = {};
  for (const [belt, ids] of Object.entries(promotionPaths)) {
    const learned = ids.filter(id => progress?.[id] >= 5).length;
    const total = ids.length;
    // An empty curriculum is locked, even if a fighter trained every preview.
    paths[belt] = { learned, total, complete: total > 0 && learned === total };
  }

  let promotions = 0;
  const earned = BELTS.indexOf(earnedBelt);
  for (const target of BELTS.slice(1)) {
    if (promotions >= earned || !paths[target].complete) break;
    promotions++;
  }
  const belt = BELTS[promotions];
  const target = BELTS[promotions + 1];
  const { learned, total } = paths[target] ?? { learned: 0, total: 0 };
  const stripes = total ? Math.floor(learned * MAX_STRIPES / total) : 0;
  const ready = stripes === MAX_STRIPES;
  const nextThreshold = total && !ready ? Math.ceil((stripes + 1) * total / MAX_STRIPES) : null;
  return {
    belt, stripes, target, paths, nextThreshold, promotions, ready,
    rank: promotions * (MAX_STRIPES + 1) + stripes,
    earnedStripes: promotions * MAX_STRIPES + stripes,
  };
}

export function qualifiesForBelt(opponent, target) {
  return BELTS.indexOf(target) > 0 && BELTS.indexOf(opponent?.belt) >= BELTS.indexOf(target);
}

// A live rival belt can change the challenge. The fighter must already
// have been ready when the match started, even after a visit to Training.
export function promotionChallenge(fighter, opponent, startingRank = getBeltStatus(fighter)) {
  const { ready, target } = startingRank;
  return ready && qualifiesForBelt(opponent, target)
    ? { fighterId: fighter.id, target, opponentId: opponent.id, belt: opponent.belt }
    : null;
}
