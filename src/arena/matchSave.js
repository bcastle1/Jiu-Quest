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

function readMatch(raw, fighter) {
  if (!raw || !fighter) return;
  const saved = JSON.parse(raw);
  const match = saved?.combat;
  if (saved?.fighterId !== fighter.id || saved.matches !== fighter.matches || !match?.active ||
    !validCombat(match, true) || !count(match.playerExchanges) || !count(match.npcExchanges) ||
    match.playerExchanges + match.npcExchanges >= match.round ||
    !count(match.strikesLanded?.fighter) || !count(match.strikesLanded?.opponent) ||
    (match.arenaStreak && !savedArenaStreak(match.arenaStreak)) ||
    (match.opponentStreak && !savedArenaStreak(match.opponentStreak))) return;
  return { combat: match };
}

// One unfinished match per player on this device. A second tab can continue
// the game. Its predecessor must never write back or erase the newer save.
export function arenaSave(win, userId) {
  const key = matchKey(userId);
  const writer = win.performance.timeOrigin;
  let previous;
  let writing = false;
  let moved = false;
  const current = () => win.localStorage.getItem(key);
  return {
    key,
    load(fighter) {
      try {
        previous = current();
        const resumed = readMatch(previous, fighter);
        writing = Boolean(resumed);
        return resumed;
      } catch { /* Ignore unavailable, obsolete or damaged data. */ }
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
        if (!combat.active) {
          win.localStorage.removeItem(key);
          previous = null;
          writing = false;
          return 'idle';
        }
        const match = withoutNames(snapshotCombat(combat, win.performance.now()));
        if (!validCombat(match, true)) return 'error';
        const raw = JSON.stringify({ writer, fighterId: fighter.id, matches: fighter.matches, combat: match });
        if (raw !== previous) win.localStorage.setItem(key, raw);
        previous = raw;
        writing = true;
        return 'saved';
      } catch {
        return 'error';
      }
    },
  };
}
