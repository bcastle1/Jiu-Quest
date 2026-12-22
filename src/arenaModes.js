export const defaultArenaSeconds = Object.freeze({ easy: 30, traditional: 20, legendary: 10 });
export const arenaModes = Object.freeze(Object.keys(defaultArenaSeconds));
export const arenaModeLabels = { easy: 'Easy', traditional: 'Traditional', legendary: 'Legendary' };
export const defaultArenaMode = 'easy';
export const maxArenaSeconds = 120;

export function validArenaMode(mode) {
  return arenaModes.includes(mode);
}

export function validArenaSeconds(seconds) {
  return seconds !== null && typeof seconds === 'object' && !Array.isArray(seconds)
    && Object.keys(seconds).length === arenaModes.length
    && arenaModes.every(mode => Object.hasOwn(seconds, mode) && Number.isInteger(seconds[mode])
      && seconds[mode] >= 1 && seconds[mode] <= maxArenaSeconds);
}
