// Store the two competitors by role in history. Literal text (including move
// names) must survive a rename even if it happens to contain the old name.
export const fighterSlot = { side: 'fighter' };
export const opponentSlot = { side: 'opponent' };
export const matchIntroduction = [fighterSlot, ' versus ', opponentSlot, '. Fight!'];

export const cleanName = name => typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';

export function matchNames(fighter, opponent) {
  return {
    fighter: cleanName(fighter) || 'Your fighter',
    opponent: cleanName(opponent) || 'Your opponent',
  };
}

export function renderMatchLine(line, names) {
  if (typeof line === 'string') return line;
  return line.map(part => typeof part === 'string' ? part : names[part.side]).join('');
}

export function describeSubmission({ timing, speedBonus, total }) {
  if (!timing) return null;
  const { durationMs, remainingMs } = timing;
  const elapsed = ((durationMs - remainingMs) / 1000).toFixed(1);
  const rate = Math.round(total);
  return {
    timeLabel: remainingMs ? 'Submitted in' : 'Auto-submitted at',
    time: remainingMs ? `${elapsed}s of ${durationMs / 1000}s` : `${elapsed}s`,
    bonus: `+${speedBonus} percentage point${speedBonus === 1 ? '' : 's'}`,
    rate: speedBonus ? `${rate - speedBonus}% → ${rate}%` : `${rate}%`,
  };
}

export function namedResult(result, names) {
  const tied = result.actorIsPlayer === null;
  const actorName = tied ? null : result.actorIsPlayer ? names.fighter : names.opponent;
  const otherName = tied ? null : result.actorIsPlayer ? names.opponent : names.fighter;
  if (!tied && result.actorName === actorName && result.otherName === otherName) return result;
  const { defense } = result;
  return {
    ...result, actorName, otherName,
    winnerName: result.finished ? actorName : null,
    defense: defense && {
      ...defense,
      defenderName: defense.defenderIsPlayer ? names.fighter : names.opponent,
      attackerName: defense.defenderIsPlayer ? names.opponent : names.fighter,
    },
    headline: renderMatchLine(result.headlineParts, names),
    line: renderMatchLine(result.lineParts, names),
  };
}

// Keep the stored log reusable across successive renames. Scores, move
// choices, and animation signals belong to the original exchange.
export function presentCombat(combat, fighterName, opponent = combat.npc) {
  const names = matchNames(fighterName, opponent?.name);
  return {
    ...combat,
    npc: opponent,
    matchOpponent: combat.npc,
    log: combat.log.map(line => renderMatchLine(line, names)),
    result: combat.result && namedResult(combat.result, names),
  };
}
