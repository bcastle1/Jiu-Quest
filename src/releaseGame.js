import { maxArenaSeconds, validArenaMode } from './arenaModes.js';
import { normalizeArenaState } from './arena/outcome.js';

const key = 'jiuquest:release-game:v1';
const validOrder = order => Array.isArray(order) && order.every(step => typeof step === 'string');
const validLine = line => typeof line === 'string' || (Array.isArray(line) &&
  line.every(part => typeof part === 'string' || ['fighter', 'opponent'].includes(part?.side)));

export function validCombat(combat, allowExpired = false) {
  const { phase, active, npc, result, log, orderDurationMs, remainingMs } = combat;
  if (!['idle', 'selecting', 'ordering', 'result', 'finished'].includes(phase) ||
      active !== (phase !== 'idle' && phase !== 'finished') ||
      !Number.isSafeInteger(combat.round) || combat.round < 1 ||
      typeof npc?.id !== 'string' || typeof npc.name !== 'string' ||
      normalizeArenaState(combat).position !== combat.position ||
      !Array.isArray(log) || !log.every(validLine) || !validOrder(combat.order) ||
      (active && !validArenaMode(combat.arenaMode))) return false;

  // A prior exchange also stays on screen during the next selection.
  if ((phase === 'result' || phase === 'finished') && !result) return false;
  if (result && (typeof result.animationSignal !== 'string' || !validLine(result.headlineParts)
      || !validLine(result.lineParts) || result.finished !== (phase === 'finished'))) return false;
  if (phase === 'finished' && !combat.earnedBreakdown) return false;
  return phase !== 'ordering' || (typeof combat.selectedMoveId === 'string' &&
    orderDurationMs > 0 && orderDurationMs <= maxArenaSeconds * 1000 &&
    Number.isFinite(remainingMs) && (allowExpired ? remainingMs >= 0 : remainingMs > 0) && remainingMs <= orderDurationMs);
}

// performance.now() has a new origin in the next document. Keep the
// precise time left for the clock and the submission speed calculation.
export function snapshotCombat(combat, now) {
  const match = { ...combat, greeting: false };
  if (combat.phase === 'ordering' && combat.orderDeadline !== null) {
    match.remainingMs = Math.max(0, combat.orderDeadline - now);
    match.orderDeadline = null;
  }
  return match;
}

// Only the transient game travels between documents, never account credentials,
// the roster or Admin data. The normal save must already have succeeded.
export function saveReleaseGame(win, ticket, { userId, fighterId, combat, training, accountVersion }) {
  try {
    // Let a due exchange settle before switching builds.
    const match = snapshotCombat(combat, win.performance.now());
    const game = { ticket, savedAt: Date.now(), userId, fighterId, combat: match, training, accountVersion };
    const encoded = JSON.stringify(game);
    if (!validGame(JSON.parse(encoded))) return false;
    win.sessionStorage.setItem(key, encoded);
    return win.sessionStorage.getItem(key) === encoded;
  } catch {
    return false;
  }
}

function validGame({ userId, fighterId, combat, training }) {
  return (userId === null || typeof userId === 'string') && typeof fighterId === 'string'
    && combat && validCombat(combat)
    && (!training || (typeof training.moveId === 'string' && validOrder(training.order)
      && (!training.result || (typeof training.result.title === 'string' && typeof training.result.message === 'string'))));
}

// Read once at document startup, outside React's double-invoked initializers.
export function takeReleaseGame(win, ticket) {
  try {
    const game = JSON.parse(win.sessionStorage.getItem(key));
    if (!game || game.ticket !== ticket) return;
    win.sessionStorage.removeItem(key);
    const age = Date.now() - game.savedAt;
    if (age >= 0 && age <= 10 * 60_000 && validGame(game)) return game;
  } catch { /* Ignore an unreadable or obsolete handoff. */ }
}

export function gameForPlayer(game, user, fighterId, queue) {
  // Another device can finish or replace the match during a release.
  if (game && queue && game.accountVersion !== queue.version &&
      (game.accountVersion !== undefined || queue.match !== undefined)) return;
  if (game && game.userId === (user?.id ?? null) && game.fighterId === fighterId) return game;
}

// Start the clock once the player and published settings are ready. The
// existing live timer rules can then apply any changes made during the switch.
export function resumeClock(combat, now) {
  if (combat.phase !== 'ordering' || combat.remainingMs === undefined) return combat;
  const { remainingMs, ...match } = combat;
  return { ...match, orderDeadline: now + remainingMs, secondsLeft: Math.ceil(remainingMs / 1000) };
}

export function sameSteps(order, steps) {
  if (!Array.isArray(steps) || order.length !== steps.length) return false;
  const expected = [...steps].sort();
  return [...order].sort().every((step, index) => step === expected[index]);
}
