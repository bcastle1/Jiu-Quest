import { snapshotCombat, validCombat } from '../releaseGame.js';
import { savedArenaStreak } from './attempts.js';

const matchKey = userId => 'jiuquest:arena:v1:' + (userId ? 'player:' + userId : 'guest');

export function forgetMatch(win, userId) {
  try { win.localStorage.removeItem(matchKey(userId)); } catch { /* Storage may be disabled. */ }
}

// Match history uses role markers. Rebuild display names from the current
// roster on screen rather than keeping a signed-in player's name on disk.
function withoutNames(match) {
  if (!match.result) return match;
  const { actorName, otherName, winnerName, headline, line, defense, ...result } = match.result;
  if (defense) result.defense = { defenderIsPlayer: defense.defenderIsPlayer, moveId: defense.moveId };
  return { ...match, result };
}

const count = n => Number.isSafeInteger(n) && n >= 0;

function readMatch(saved, fighter) {
  if (!saved || !fighter) return;
  const match = saved?.combat;
  if (saved?.fighterId !== fighter.id || saved.matches !== fighter.matches || !match?.active ||
    (match.phase === 'ordering' && match.orderDeadline !== null) ||
    !validCombat(match, true) || !count(match.playerExchanges) || !count(match.npcExchanges) ||
    match.playerExchanges + match.npcExchanges >= match.round ||
    !count(match.strikesLanded?.fighter) || !count(match.strikesLanded?.opponent) ||
    (match.arenaStreak && !savedArenaStreak(match.arenaStreak)) ||
    (match.opponentStreak && !savedArenaStreak(match.opponentStreak))) return;
  return { combat: match };
}

// Keep the private checkpoint off the playable roster. It travels only with
// the selected fighter, in the same versioned transaction as their record.
export function splitMatch(progress) {
  if (!progress) return { roster: progress };
  let match;
  const fighters = progress.fighters.map(row => {
    const { arenaMatch, ...fighter } = row;
    if (fighter.id === progress.selectedFighterId) match = arenaMatch;
    return fighter;
  });
  return { roster: { ...progress, fighters }, match };
}

export function withMatch(progress, match) {
  if (match === undefined) return progress;
  return { ...progress, fighters: progress.fighters.map(fighter => {
    if (fighter.id !== progress.selectedFighterId) return fighter;
    // An explicit null also retires pre-sync device saves after End match.
    const arenaMatch = match?.fighterId === fighter.id && match.matches === fighter.matches ? match : null;
    return { ...fighter, arenaMatch };
  }) };
}

// A running clock on the old device may save between login and the first
// save here. Only an untouched turn can be reloaded automatically.
export function sameTimedTurn(a, b) {
  const left = a?.combat, right = b?.combat;
  return left?.phase === 'ordering' && right?.phase === 'ordering' &&
    a.fighterId === b.fighterId && a.matches === b.matches &&
    left.npc?.id === right.npc?.id && left.round === right.round &&
    left.position === right.position && left.arenaMode === right.arenaMode &&
    left.selectedMoveId === right.selectedMoveId &&
    JSON.stringify(left.order) === JSON.stringify(right.order);
}

// One unfinished match per player on this device. A second tab can continue
// the game. Its predecessor must never write back or erase the newer save.
export function arenaSave(win, userId, queue) {
  const key = matchKey(userId);
  const writer = queue ? crypto.randomUUID() : win.performance.timeOrigin;
  let previous;
  let writing = false;
  let moved = false;
  const current = () => win.localStorage.getItem(key);
  return {
    key,
    load(fighter) {
      let local;
      try {
        previous = current();
        local = JSON.parse(previous);
      } catch { /* Ignore unavailable, obsolete or damaged data. */ }
      // A local action can be newer than the last acknowledged write, even
      // after a close during a request. Never prefer it over a new owner.
      const remote = queue?.match;
      const useLocal = !queue || local?.version === queue.version ||
        (remote && remote.writer === local?.writer) ||
        (remote === undefined && local?.version === undefined);
      const resumed = (useLocal && readMatch(local, fighter)) || readMatch(remote, fighter);
      writing = Boolean(resumed);
      return resumed;
    },
    save(combat, fighter) {
      if (moved && combat.active) return 'moved';
      moved = false;
      if (!combat.active && !writing) return 'idle';
      try {
        if (writing && current() !== previous) {
          writing = false;
          moved = true;
          return 'moved';
        }
      } catch { /* Still sync to the account if local storage is blocked. */ }
      if (!combat.active) {
        if (queue?.match) queue.updateMatch(null);
        writing = false;
        try {
          win.localStorage.removeItem(key);
          previous = null;
          return 'idle';
        } catch { return 'error'; }
      }
      const match = withoutNames(snapshotCombat(combat, win.performance.now()));
      if (!validCombat(match, true)) return 'error';
      const saved = { writer, fighterId: fighter.id, matches: fighter.matches, combat: match };
      queue?.updateMatch(saved, combat.orderDeadline != null);
      // Even if storage is unavailable, a later End match must clear the
      // account checkpoint. A tab displaced above no longer owns either.
      writing = true;
      try {
        const raw = JSON.stringify({ ...saved, version: queue?.version });
        if (raw !== previous) win.localStorage.setItem(key, raw);
        previous = raw;
        return 'saved';
      } catch {
        return 'error';
      }
    },
  };
}
