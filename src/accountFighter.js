import { usernamePattern } from './playerUsername.js';

// Compare the label as it will appear on the leaderboard, ignoring case.
function publicLabel(alias, ...privateNames) {
  const label = typeof alias === 'string'
    ? alias.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim() : '';
  if (!label || privateNames.some(name => name?.toLowerCase() === label.toLowerCase())) return 'Challenger';
  return label;
}

// Account settings only initiate a rename when the username changes.
export function renameActiveFighter(state, previous, username, now) {
  if (username === previous) return state;
  return matchFighterToUsername(state, username, now, previous);
}

// Profile can also adopt an existing username without changing the login.
// Retain the fighter's public label when account names are private.
export function matchFighterToUsername(state, username, now, previous) {
  if (!username || !usernamePattern.test(username)) return state;
  const fighters = state.fighters.map(fighter => {
    if (fighter.id !== state.selectedFighterId) return fighter;
    const alias = fighter.publicAlias ?? fighter.name;
    const publicAlias = publicLabel(alias, username, previous);
    return { ...fighter, name: username, publicAlias, updatedAt: now };
  });
  return { ...state, fighters };
}

export function editFighter(fighter, patch, now) {
  const next = { ...fighter, ...patch, updatedAt: now };
  if (Object.hasOwn(patch, 'name')) delete next.publicAlias;
  return next;
}

// Standings always publish fighter.name, even for private accounts. Keep a
// private rename in the owner's progress and send a separate public label.
export function cloudRoster(progress, user, filter) {
  const fighters = progress.fighters.map(fighter => {
    if (typeof fighter.publicAlias !== 'string' || fighter.privateName) return fighter;
    if (user.visibility === 'username' && user.username === fighter.name) return fighter;
    const alias = filter ? filter.safeFighterName(fighter.publicAlias) : fighter.publicAlias;
    const name = publicLabel(alias, user.username, fighter.name);
    return { ...fighter, name, privateName: fighter.name };
  });
  return { ...progress, fighters };
}

export function restoreRoster(progress) {
  if (!progress) return progress;
  return { ...progress, fighters: progress.fighters.map(fighter => {
    const { privateName, ...rest } = fighter;
    return typeof fighter.publicAlias === 'string' && typeof privateName === 'string' && usernamePattern.test(privateName)
      ? { ...rest, name: privateName } : rest;
  }) };
}
