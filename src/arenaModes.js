export const defaultArenaSeconds = Object.freeze({ easy: 30, traditional: 20, legendary: 10 });
export const arenaModes = Object.freeze(Object.keys(defaultArenaSeconds));
export const arenaModeLabels = { easy: 'Easy', traditional: 'Traditional', legendary: 'Legendary' };
export const defaultArenaMode = 'easy';
export const defaultTournamentSeconds = 30;
export const maxArenaSeconds = 120;

export function validArenaMode(mode) {
  return arenaModes.includes(mode);
}

export function validTechniqueSeconds(seconds) {
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= maxArenaSeconds;
}

export function storedTournamentSeconds(snapshot) {
  const seconds = snapshot?.tournamentSeconds;
  return validTechniqueSeconds(seconds) ? seconds : defaultTournamentSeconds;
}

export function validArenaSeconds(seconds) {
  return seconds !== null && typeof seconds === 'object' && !Array.isArray(seconds)
    && Object.keys(seconds).length === arenaModes.length
    && arenaModes.every(mode => Object.hasOwn(seconds, mode) && validTechniqueSeconds(seconds[mode]));
}
