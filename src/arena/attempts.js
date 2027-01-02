const repeatLimit = 3;

export function savedArenaStreak(streak) {
  if (typeof streak?.moveId !== 'string' || !/^[a-z0-9-]{1,128}$/.test(streak.moveId)
    || !Number.isInteger(streak.count) || streak.count < 1) return null;
  return { moveId: streak.moveId, count: Math.min(streak.count, repeatLimit) };
}

// Keep the most recent opponents, including temporary promotion rivals. The
// published roster holds up to 100, but its members can change over time.
export function savedOpponentStreaks(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = [];
  for (const [id, attempt] of Object.entries(value)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) || Object.hasOwn(Object.prototype, id)) continue;
    const streak = savedArenaStreak(attempt);
    if (streak) entries.push([id, streak]);
  }
  return Object.fromEntries(entries.slice(-128));
}

// The optional three-step Protect Your Position lesson and the immediate
// defense must not let either player alternate buttons to bypass the limit.
export const isPositionHold = id => id === 'arena-defend' || id === 'protect-position';
export function consecutiveAttempts(streak, moveId) {
  if (!streak) return 0;
  return streak.moveId === moveId || (isPositionHold(streak.moveId) && isPositionHold(moveId)) ? streak.count : 0;
}

export function repeatLimitReached(streak, moveId) {
  return consecutiveAttempts(streak, moveId) >= repeatLimit;
}

// Count either side's settled choices, regardless of who won the exchange.
export function nextArenaStreak(streak, moveId) {
  if (repeatLimitReached(streak, moveId)) return streak;
  return { moveId, count: consecutiveAttempts(streak, moveId) + 1 };
}
