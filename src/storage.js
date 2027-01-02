import { allMoves, moves } from "./data/curriculum.js";
import { hasRotoEdgeAnimation } from "./data/rotoEdge.js";
import { createNameFilter, defaultNameFilter } from "./nameModeration.js";
import { matchFighterToUsername } from "./accountFighter.js";
import { clampStripes, getBeltStatus, migrateEarnedBelt, qualifiesForBelt } from "./beltProgress.js";
export { getBeltStatus } from "./beltProgress.js";
import { arenaModes, validArenaMode } from "./arenaModes.js";
import { savedArenaStreak, savedOpponentStreaks } from "./arena/attempts.js";
import { maxRivalDifficulty, rivalLossCredit, rivalWinCredit } from "./rivalDifficulty.js";
import { starterCreditFor, starterCredits } from "./starterCredits.js";
import { palette, savedAthleteAppearance, gusAppearance } from "./athleteAppearance.js";
import { customizationOptions } from "./customizationOptions.js";
import { defaultAdminSettings, defaultMusicTracks } from "./platformSettings.js";
export { customizationOptions, defaultAdminSettings, defaultMusicTracks };
export { savedAthleteAppearance } from "./athleteAppearance.js";

// Keep the creation limit. A full roster can also hold the built-in Gus.
export const MAX_FIGHTERS = 6;
const STORAGE_KEY = "jiuquest:v1";
const RECOVERY_KEY = `${STORAGE_KEY}:recovery`;
let unreadableStoredState = null;
let storageStatus = { ok: true, message: "Progress is stored on this device." };
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const fightingStances = customizationOptions.stances;
const defaultFightingStance = fightingStances[0];

const normalizeStance = (stance) => (fightingStances.includes(stance) ? stance : defaultFightingStance);

// Older saves include a copy of the built-in library alongside custom tracks.
const retiredMusicIds = new Set(["power-clash", "paradise-circuit", "dojo-pulse"]);

export const defaultNpcs = [
  {
    id: "npc-ryu",
    name: "Ryu Tanaka",
    country: "Japan",
    belt: "white",
    stripes: 0,
    difficulty: 42,
    skinTone: "#d99b71",
    hairColor: "#11131c",
    hairStyle: "shadow spikes",
    gender: "boy",
    giTop: "#112a58",
    giPants: "#f8fbff",
    stance: "karate stance",
    aura: "blue flame",
    emblem: "triangle",
  },
  {
    id: "npc-luana",
    name: "Luana Rocha",
    country: "Brazil",
    belt: "white",
    stripes: 2,
    difficulty: 54,
    skinTone: "#a86b4d",
    hairColor: "#3b251b",
    hairStyle: "braided top",
    gender: "girl",
    giTop: "#f8fbff",
    giPants: "#151922",
    stance: defaultFightingStance,
    aura: "mat gold",
    emblem: "lion",
  },
  {
    id: "npc-dante",
    name: "Dante Silva",
    country: "United States",
    belt: "blue",
    stripes: 1,
    difficulty: 66,
    skinTone: "#6f432f",
    hairColor: "#11131c",
    hairStyle: "short fade",
    gender: "boy",
    giTop: "#151922",
    giPants: "#151922",
    stance: "wrestling stance",
    aura: "void violet",
    emblem: "mountain",
  },
].map((npc) => ({ ...npc, ...savedAthleteAppearance(npc) }));

// A custom roster or an older device may lack an opponent at the required
// level. Offer a guest in the Arena without editing the player's NPC list.
export function arenaOpponents(npcs, status, current) {
  const choices = current?.promotionGuest ? [...npcs, current] : npcs;
  if (!status.ready || choices.some(npc => qualifiesForBelt(npc, status.target))) return choices;
  const guest = {
    ...defaultNpcs[1], id: 'promotion-' + status.target, name: 'Maya Costa',
    belt: status.target, stripes: 0, difficulty: undefined, promotionGuest: true,
    giTop: '#b61f2b', giPants: '#b61f2b', emblem: 'wave',
  };
  return [...choices, guest];
}

const defaultProgress = () =>
  allMoves.reduce((progress, move) => {
    progress[move.id] = 0;
    return progress;
  }, {});

// Reps and starter credits predate watch tracking and cannot prove a viewing.
function savedWatches(ids) {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter(id => hasRotoEdgeAnimation({ id })))];
}

// Palette defaults for illustrated positions and the Unity bridge.
const stockAppearance = Object.freeze({
  gender: "boy",
  skinTone: palette.skin[1],
  hairColor: palette.hair[0],
  hairStyle: "shadow spikes",
  emblem: "triangle",
});

// The mode or rival may be unknown for older matches. Never infer either
// from the current settings, and exclude the record supplied with a starter.
function modeTotals(counts, earned) {
  const totals = Object.fromEntries(arenaModes.map(mode => [
    mode, Number.isSafeInteger(counts?.[mode]) && counts[mode] > 0 ? counts[mode] : 0,
  ]));
  if (Object.values(totals).reduce((sum, n) => sum + n, 0) > earned) {
    for (const mode of arenaModes) totals[mode] = 0;
  }
  return totals;
}

const maxWinCredit = rivalWinCredit({ difficulty: maxRivalDifficulty });
const maxLossCredit = rivalLossCredit({ difficulty: maxRivalDifficulty });

function savedMatchBonuses(fighter = {}) {
  const starter = starterCredits[starterCreditFor(fighter)];
  const earned = key => Number.isSafeInteger(fighter[key]) ? Math.max(0, fighter[key] - (starter?.[key] ?? 0)) : 0;
  const wins = earned("wins");
  const losses = earned("losses");
  const credit = (value, limit) => Number.isSafeInteger(value) && value > 0 && value <= limit ? value : 0;
  return {
    winsByMode: modeTotals(fighter.winsByMode, wins),
    lossesByMode: modeTotals(fighter.lossesByMode, losses),
    rivalDifficultyWon: credit(fighter.rivalDifficultyWon, wins * maxWinCredit),
    rivalDifficultyLost: credit(fighter.rivalDifficultyLost, losses * maxLossCredit),
  };
}

export function withMatchResult(fighter, result, mode, timestamp, challenge, opponent) {
  if (!result?.finished || typeof result.matchPlayerWins !== "boolean") return fighter;
  const win = result.matchPlayerWins;
  const bonuses = savedMatchBonuses(fighter);
  const byMode = win ? bonuses.winsByMode : bonuses.lossesByMode;
  if (validArenaMode(mode)) byMode[mode]++;
  if (win) bonuses.rivalDifficultyWon += rivalWinCredit(opponent);
  else bonuses.rivalDifficultyLost += rivalLossCredit(opponent);
  const status = getBeltStatus(fighter);
  const promote = win && status.ready && challenge?.fighterId === fighter.id
    && challenge?.target === status.target && qualifiesForBelt(challenge, status.target);
  return {
    ...fighter,
    ...(promote && { earnedBelt: status.target }),
    matches: fighter.matches + 1,
    wins: fighter.wins + (win ? 1 : 0),
    losses: fighter.losses + (win ? 0 : 1),
    ...bonuses,
    updatedAt: timestamp,
  };
}

// Keep the player's streak and each rival's streak together on the last
// fighter used. Only fighter records travel with an account.
export function arenaStreaksFor(state, opponentId) {
  const last = state.fighters.find(item => item.arenaStreak);
  return { arenaStreak: last?.arenaStreak, opponentStreak: last?.opponentStreaks?.[opponentId] };
}

export function withArenaStreak(state, fighterId, streak, opponentId, opponentStreak) {
  const last = state.fighters.find(item => item.arenaStreak);
  let opponentStreaks = last?.opponentStreaks ?? {};
  const previous = opponentStreaks[opponentId];
  if (opponentStreak && (previous?.moveId !== opponentStreak.moveId || previous?.count !== opponentStreak.count)) {
    const others = { ...opponentStreaks };
    delete others[opponentId];
    opponentStreaks = savedOpponentStreaks({ ...others, [opponentId]: opponentStreak });
  } else if (last?.id === fighterId && last.arenaStreak === streak) return state;
  const fighters = state.fighters.map(item => {
    if (item.id === fighterId) return { ...item, arenaStreak: streak, opponentStreaks };
    return item.arenaStreak ? { ...item, arenaStreak: null, opponentStreaks: {} } : item;
  });
  return { ...state, fighters };
}

export function clearedProgress() {
  return {
    arenaStreak: null, opponentStreaks: {},
    progress: defaultProgress(), watchedTechniques: [], earnedBelt: "white", matches: 0, wins: 0, losses: 0,
    ...savedMatchBonuses(), starterCredit: "cleared",
  };
}

export function createFighter(overrides = {}, filter = defaultNameFilter) {
  const now = Date.now();
  const starterCredit = starterCreditFor(overrides);
  return {
    id: overrides.id ?? `fighter-${now}-${Math.random().toString(16).slice(2)}`,
    name: filter.safeFighterName(overrides.name ?? "New Challenger"),
    country: overrides.country ?? "United States",
    gender: overrides.gender ?? stockAppearance.gender,
    ...savedAthleteAppearance(overrides),
    skinTone: overrides.skinTone ?? stockAppearance.skinTone,
    hairColor: overrides.hairColor ?? stockAppearance.hairColor,
    hairStyle: overrides.hairStyle ?? stockAppearance.hairStyle,
    giTop: overrides.giTop ?? palette.gi[0],
    giPants: overrides.giPants ?? palette.gi[0],
    stance: normalizeStance(overrides.stance),
    aura: overrides.aura ?? "void violet",
    emblem: overrides.emblem ?? stockAppearance.emblem,
    // Normalize the retired start preference in local and synced rosters.
    startPose: "standing",
    progress: { ...defaultProgress(), ...(overrides.progress ?? {}) },
    watchedTechniques: savedWatches(overrides.watchedTechniques),
    arenaStreak: savedArenaStreak(overrides.arenaStreak),
    opponentStreaks: savedOpponentStreaks(overrides.opponentStreaks),
    earnedBelt: overrides.earnedBelt ?? "white",
    matches: overrides.matches ?? 0,
    wins: overrides.wins ?? 0,
    losses: overrides.losses ?? 0,
    ...savedMatchBonuses(overrides),
    ...(starterCredit && { starterCredit }),
    createdAt: overrides.createdAt ?? now,
    updatedAt: now,
  };
}

const gus = {
  id: "fighter-gus",
  name: "Gus",
  starterCredit: "gus",
  country: "Brazil",
  ...gusAppearance,
  giTop: "#151922",
  giPants: "#7f8794",
  emblem: "lion",
  ...starterCredits.gus,
};

const createGus = (id = gus.id) => createFighter({ ...gus, id });
const isGus = fighter => typeof fighter.name === "string" && fighter.name.trim().toLowerCase() === "gus";

export function rosterWithGus(fighters) {
  // A username change can rename the seventh, reserved fighter too. Never
  // lose a fighter or send an eighth record to the account service.
  if (fighters.length > MAX_FIGHTERS || fighters.some(isGus)) return fighters;
  // A renamed starter still owns his ID, selection and progress.
  let id = gus.id;
  for (let n = 2; fighters.some(fighter => fighter.id === id); n++) id = `${gus.id}-${n}`;
  return [...fighters, createGus(id)];
}

export function isOnlyGus(fighter, fighters) {
  return isGus(fighter) && !fighters.some(other => other.id !== fighter.id && isGus(other));
}

// Some players already customized the original demo fighter as Gus. Give
// that slot the starter credit once and retain its ID, look and extra reps.
function applyGusStarter(fighters, selectedId) {
  const existing = fighters.find(fighter => fighter.id === gus.id && isGus(fighter))
    ?? fighters.find(fighter => fighter.id === selectedId && isGus(fighter))
    ?? fighters.find(isGus);
  if (!existing || existing.starterCredit === "cleared") return;
  existing.starterCredit = "gus";
  for (const [id, reps] of Object.entries(gus.progress)) {
    existing.progress[id] = Math.max(reps, clampProgress(existing.progress[id]));
  }
  existing.wins = Math.max(gus.wins, Number(existing.wins) || 0);
  existing.losses = Math.max(gus.losses, Number(existing.losses) || 0);
  existing.matches = Math.max(existing.wins + existing.losses, Number(existing.matches) || 0);
  Object.assign(existing, savedMatchBonuses(existing));
}

const seedFighters = () => [
  createGus(),
  createFighter({
    id: "fighter-ryon",
    name: "Ryon Gracie",
    starterCredit: "ryon",
    country: "Brazil",
    gender: "boy",
    giTop: "#f8fbff",
    giPants: "#f8fbff",
    skinTone: "#d99b71",
    hairColor: "#11131c",
    hairStyle: "shadow spikes",
    stance: "wrestling stance",
    aura: "void violet",
    ...starterCredits.ryon,
  }),
];

const defaultState = () => ({
  selectedFighterId: gus.id,
  gusStarterApplied: true,
  selectedOpponentId: defaultNpcs[0].id,
  fighters: seedFighters(),
  npcs: defaultNpcs,
  adminSettings: defaultAdminSettings,
});

// The shared list may allow names blocked by the original defaults. Keep
// them intact on initial load until the game can apply the current list.
export const pendingNameFilter = createNameFilter([]);

export function moderatedRoster(state, filter) {
  function check(roster) {
    let changed = false;
    const result = roster.map(fighter => {
      const name = filter.safeFighterName(fighter.name);
      if (name === fighter.name) return fighter;
      changed = true;
      return { ...fighter, name };
    });
    return changed ? result : roster;
  }
  return { ...state, fighters: check(state.fighters), npcs: check(state.npcs) };
}

function normalizeState(state, filter = defaultNameFilter) {
  const fallback = defaultState();
  const validFighters = Array.isArray(state?.fighters) ? state.fighters.filter(isRecord) : [];
  const fighters = validFighters.length ? validFighters.slice(0, MAX_FIGHTERS + 1) : fallback.fighters;
  const normalizedFighters = fighters.map(fighter => ({
    ...fighter,
    ...createFighter(fighter, filter),
    earnedBelt: migrateEarnedBelt(fighter),
    updatedAt: fighter.updatedAt ?? Date.now(),
  }));
  // Credit a legacy Gus once. Clear Progress must survive every later load.
  if (validFighters.length && state.gusStarterApplied !== true) {
    applyGusStarter(normalizedFighters, state.selectedFighterId);
  }
  const roster = rosterWithGus(normalizedFighters);
  const validNpcs = Array.isArray(state?.npcs) ? state.npcs.filter(isRecord) : [];
  const rawNpcs = validNpcs.length ? validNpcs : fallback.npcs;
  const normalizedNpcs = rawNpcs.map((npc, index) => ({
    ...(fallback.npcs[index % fallback.npcs.length] ?? fallback.npcs[0]),
    ...npc,
    name: filter.safeFighterName(npc.name ?? fallback.npcs[index % fallback.npcs.length].name),
    ...savedAthleteAppearance(npc),
    stripes: clampStripes(npc.stripes ?? fallback.npcs[index % fallback.npcs.length].stripes),
    stance: normalizeStance(npc.stance),
  }));
  const rawMusic = state?.adminSettings?.music ?? {};
  const rawTracks = Array.isArray(rawMusic.tracks) ? rawMusic.tracks.filter((track) => typeof track === "string" || isRecord(track)) : [];
  const baseTracks = [...rawTracks];
  defaultMusicTracks.forEach((track) => {
    const exists = baseTracks.some((item) => (typeof item === "string" ? item === track.title : item.id === track.id));
    if (!exists) baseTracks.push(track);
  });
  const normalizedTracks = baseTracks.map((track, index) => {
    if (typeof track === "string") {
      const fallbackTrack = defaultMusicTracks[index] ?? defaultMusicTracks[0];
      return {
        ...fallbackTrack,
        id: track.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `track-${index + 1}`,
        title: track,
      };
    }
    const fallbackTrack = defaultMusicTracks[index] ?? defaultMusicTracks[0];
    return {
      ...fallbackTrack,
      ...track,
      id: track.id ?? `track-${Date.now()}-${index}`,
      title: track.title ?? fallbackTrack.title,
      bpm: Number(track.bpm ?? fallbackTrack.bpm),
      playerEnabled: track.playerEnabled !== false,
      notes: track.notes ?? fallbackTrack.notes ?? "Instrumental only; no singing or lyrical vocals.",
    };
  });
  const activeTrackId =
    rawMusic.activeTrackId ??
    normalizedTracks.find((track) => track.title === rawMusic.activeTrack)?.id ??
    normalizedTracks[0]?.id ??
    defaultMusicTracks[0].id;

  return {
    gusStarterApplied: true,
    selectedFighterId:
      roster.some((fighter) => fighter.id === state?.selectedFighterId) ? state.selectedFighterId : roster[0].id,
    // A shared rival may arrive after this device's preferences load.
    selectedOpponentId: typeof state?.selectedOpponentId === 'string' && /^[a-z0-9_-]{1,128}$/i.test(state.selectedOpponentId)
      ? state.selectedOpponentId : normalizedNpcs[0].id,
    fighters: roster,
    npcs: normalizedNpcs,
    adminSettings: {
      ...defaultAdminSettings,
      ...(state?.adminSettings ?? {}),
      algorithm: {
        ...defaultAdminSettings.algorithm,
        ...(state?.adminSettings?.algorithm ?? {}),
      },
      categoryWeights: {
        ...defaultAdminSettings.categoryWeights,
        ...(state?.adminSettings?.categoryWeights ?? {}),
      },
      music: {
        ...defaultAdminSettings.music,
        ...rawMusic,
        activeTrackId,
        // Resolve old title-based selections first so repairedSelection can restore the soundtrack.
        tracks: normalizedTracks.filter((track) => !retiredMusicIds.has(track.id)),
      },
    },
  };
}

export function loadState(filter) {
  unreadableStoredState = null;
  storageStatus = { ok: true, message: "Progress is stored on this device." };
  if (typeof window === "undefined") return defaultState();

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    try {
      return normalizeState(JSON.parse(raw), filter);
    } catch {
      unreadableStoredState = raw;
      storageStatus = {
        ok: false,
        error: "invalid-data",
        message: "Saved progress could not be read. A recovery copy will be kept before new progress is saved.",
      };
      return defaultState();
    }
  } catch {
    storageStatus = {
      ok: false,
      error: "unavailable",
      message: "Device storage is unavailable. Changes will last only while this page remains open.",
    };
    return defaultState();
  }
}

// A different tab may have switched fighters since this tab last saved.
// Don't replace the running game if it would reopen on another fighter.
export function guestFighterSaved(id) {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
    return saved?.selectedFighterId === id && saved.fighters.some(fighter => fighter.id === id);
  } catch {
    return false;
  }
}

export function getStorageStatus() {
  return { ...storageStatus };
}

// Only fighter records travel with a player. A downloaded save cannot supply
// device settings, opponents or custom music URLs.
export function playerProgress(state) {
  return {
    fighters: rosterWithGus(state.fighters),
    selectedFighterId: state.selectedFighterId,
    gusStarterApplied: true,
  };
}

function startingRoster(device, { username, importGuest, claimedUsername } = {}) {
  const roster = importGuest ? device : defaultState();
  // Ordinary imports keep custom names. A player explicitly choosing a
  // username during login also names the active fighter they import.
  if (importGuest && !claimedUsername) {
    const active = roster.fighters.find(fighter => fighter.id === roster.selectedFighterId);
    if (active?.name !== gus.name || (active.id !== gus.id && active.starterCredit !== 'gus')) return roster;
  }
  return matchFighterToUsername(roster, username, Date.now());
}

export function playerState(progress, device, filter, options) {
  return normalizeState({
    ...device,
    ...playerProgress(progress ?? startingRoster(device, options)),
  }, filter);
}

export function saveDeviceSettings({ adminSettings, npcs, selectedOpponentId }, filter) {
  const guest = loadState(filter);
  if (!storageStatus.ok) return getStorageStatus();
  return saveState({ ...guest, adminSettings, npcs, selectedOpponentId }, filter);
}

export function saveState(state, filter) {
  if (typeof window === "undefined") {
    storageStatus = { ok: false, error: "unavailable", message: "Device storage is unavailable. Changes have not been saved." };
    return getStorageStatus();
  }
  try {
    const serialized = JSON.stringify(normalizeState(state, filter));
    const recovered = unreadableStoredState !== null;
    // Never overwrite unreadable progress unless an exact recovery copy was saved.
    if (recovered) window.localStorage.setItem(RECOVERY_KEY, unreadableStoredState);
    window.localStorage.setItem(STORAGE_KEY, serialized);
    unreadableStoredState = null;
    storageStatus = {
      ok: true,
      recovered,
      message: recovered ? "New progress saved. Previous unreadable data was preserved in a recovery copy." : "Changes saved on this device.",
    };
  } catch (error) {
    storageStatus = {
      ok: false,
      error: error?.name ?? "storage-error",
      message: error?.name === "QuotaExceededError"
        ? "Device storage is full. Changes are still on this page but have not been saved. Free some browser storage and try again."
        : "Changes could not be saved on this device. Keep this page open and check your browser storage settings.",
    };
  }
  return getStorageStatus();
}

export function getTrainingTotals(fighter) {
  const learned = moves.filter((move) => (fighter.progress?.[move.id] ?? 0) >= 5).length;
  const mastered = moves.filter((move) => (fighter.progress?.[move.id] ?? 0) >= 50).length;
  const attempts = allMoves.reduce((sum, move) => sum + clampProgress(fighter.progress?.[move.id]), 0);
  return { learned, mastered, attempts };
}

export function needsTechniqueVideo(fighter, move) {
  return move.type !== "basic" && hasRotoEdgeAnimation(move)
    && !(Array.isArray(fighter.watchedTechniques) && fighter.watchedTechniques.includes(move.id));
}

export function isMoveUnlocked(fighter, move) {
  return move.type === "basic" || ((fighter.progress?.[move.id] ?? 0) >= 5 && !needsTechniqueVideo(fighter, move));
}

export function clampProgress(value) {
  return Math.max(0, Math.min(50, Number(value) || 0));
}
