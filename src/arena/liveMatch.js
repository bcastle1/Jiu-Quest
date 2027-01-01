import { promotionChallenge } from '../beltProgress.js';

// Apply a publication before any click or expiry can resolve the next exchange.
// Keep the player's own mode unless the published default changes.
export function applyArenaSettings(current, { defaultArenaMode, arenaSeconds }, rival, fighter, now) {
  // The result effect must credit the mode of the finishing exchange before
  // a newer default can take over the rematch preview.
  if (current.result?.finished && !current.earnedBreakdown) return current;
  let next = current;
  if (current.arenaMode && current.publishedMode !== defaultArenaMode) {
    next = { ...next, arenaMode: defaultArenaMode, publishedMode: defaultArenaMode };
  }
  if (!current.active) return next;

  // Only the same rival can replace the current one. A removal leaves the
  // last confirmed opponent in play. Temporary promotion guests stay local.
  if (rival && rival !== current.npc && rival.id === current.npc.id && !current.npc.promotionGuest) {
    next = { ...next, npc: rival, challenge: promotionChallenge(fighter, rival, current.startingRank) };
  }

  if (current.phase === 'ordering') {
    const orderDurationMs = arenaSeconds[next.arenaMode] * 1000;
    if (orderDurationMs !== current.orderDurationMs) {
      const startedAt = current.orderDeadline - current.orderDurationMs;
      const orderDeadline = startedAt + orderDurationMs;
      const secondsLeft = Math.max(0, Math.ceil((orderDeadline - now) / 1000));
      next = { ...next, orderDurationMs, orderDeadline, secondsLeft };
    }
  }
  return next;
}
