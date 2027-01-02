const repeatLimit = 3;

export function savedArenaStreak(streak) {
  if (typeof streak?.moveId !== 'string' || !/^[a-z0-9-]{1,128}$/.test(streak.moveId)
    || !Number.isInteger(streak.count) || streak.count < 1) return null;
  return { moveId: streak.moveId, count: Math.min(streak.count, repeatLimit) };
}

export function repeatLimitReached(streak, moveId) {
  return streak?.count >= repeatLimit && streak.moveId === moveId;
}

// Count the player's settled choices, regardless of who won the exchange.
export function nextArenaStreak(streak, moveId) {
  if (repeatLimitReached(streak, moveId)) return streak;
  return { moveId, count: streak && streak.moveId === moveId ? streak.count + 1 : 1 };
}
