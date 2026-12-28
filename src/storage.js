import { allMoves, beltMoveCount, moves } from "./data/curriculum.js";
import { arenaModes, validArenaMode } from "./arenaModes.js";
import { BLUE_BELT_REQUIREMENT, starterCreditFor, starterCredits } from "./starterCredits.js";
import { athleteHeadFields } from "./unreal/athleteHeadOptions.js";
import { selectedAthleteSkinTone } from "./unreal/athleteSkin.js";
import { FACIAL_HAIR_STYLES, classicFacialHair } from "./unreal/facialHair.js";

// Keep the creation limit. A full roster can also hold the built-in Gus.
export const MAX_FIGHTERS = 6;
const STORAGE_KEY = "jiuquest:v1";
const RECOVERY_KEY = `${STORAGE_KEY}:recovery`;
let unreadableStoredState = null;
let storageStatus = { ok: true, message: "Progress is stored on this device." };
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const palette = {
  skin: ["#f1c6a8", "#d99b71", "#a86b4d", "#6f432f", "#3d241b", "#120805"],
  hair: ["#11131c", "#3b251b", "#8a5b2d", "#d7c09a", "#6b6f86", "#f8f4ea"],
  gi: ["#f8fbff", "#112a58", "#151922", "#7f8794", "#b61f2b", "#7d52ff", "#1d7d68"],
};

const fightingStances = Object.freeze(["wrestling stance", "boxer shell", "karate stance", "muay thai guard", "sambo crouch"]);
const defaultFightingStance = "wrestling stance";

const normalizeStance = (stance) => (fightingStances.includes(stance) ? stance : defaultFightingStance);

// Classic saves specify a silhouette and a haircut. Use the closest 3D groom.
const classicCuts = new Map([
  ['shadow spikes', 'fringe'], ['short fade', 'coily-fade'], ['braided top', 'twisted-braids'],
  ['curly guard', 'afro-fade'], ['wave cut', '360-waves'], ['storm tail', 'braided-updo'],
  ['bald', 'shaved'], ['crew cut', 'skin-fade'], ['mohawk', 'swept-up'],
  ['long hair', 'layered-bob'], ['slicked back', 'swept-up'],
]);

const classicColors = new Map([
  ["#11131c", "black"], ["#3b251b", "brown"], ["#8a5b2d", "brown"],
  ["#d7c09a", "blond"], ["#6b6f86", "grey"], ["#f8f4ea", "grey"],
]);

function upgradeClassicAppearance(fighter) {
  const female = fighter.gender === "girl";
  const hair = classicCuts.get(fighter.hairStyle);
  return {
    athleteFace: female ? "tuya" : "original",
    athleteHair: hair,
    athleteHairStyled: Boolean(hair || fighter.hairColor),
    athleteHairColor: classicColors.get(typeof fighter.hairColor === "string" ? fighter.hairColor.toLowerCase() : null),
    athleteFacialHair: classicFacialHair(fighter),
    // Standard already has the warm light tone. Keep its native lighting.
    athleteSkinTone: !female && fighter.skinTone === palette.skin[1] ? null : fighter.skinTone,
  };
}

export function savedAthleteAppearance(fighter) {
  // Classic records can contain inactive Unreal defaults. Earlier Unreal
  // records without a look flag can already have a custom head.
  const legacy = fighter.look === "classic" || (fighter.look !== "unreal" &&
    !fighter.athleteFace && !fighter.athleteHair && !fighter.athleteHairColor &&
    !fighter.athleteBeard && !fighter.athleteFacialHair && !fighter.athleteSkinTone);
  const appearance = legacy ? upgradeClassicAppearance(fighter) : fighter;
  const facialHair = FACIAL_HAIR_STYLES.find(style => style.id === appearance.athleteFacialHair)?.id ?? null;
  return {
    look: "unreal",
    ...athleteHeadFields(appearance),
    athleteHairStyled: appearance.athleteHairStyled === true,
    athleteSkinTone: selectedAthleteSkinTone(appearance),
    athleteFacialHair: facialHair,
    // Standard and Dean use a native clean or stubble layer beneath the style.
    ...(facialHair && { athleteBeard: facialHair === 'stubble' ? 'stubble' : 'none' }),
  };
}

// Older saves include a copy of the built-in library alongside custom tracks.
const retiredMusicIds = new Set(["power-clash", "paradise-circuit", "dojo-pulse"]);

export const defaultMusicTracks = [
  {
    id: "ascension-gate",
    title: "Ascension Gate",
    bpm: 145,
    mood: "Dark techno combat surge",
    source: "Generated from broad energy reference: 01 Believer.mp3",
    url: "/assets/audio/ascension-gate.wav",
    playerEnabled: true,
    notes: "Original instrumental loop for JiuQuest. No singing, no lyrics, no copied melody, and no recognizable beat pattern from the source file.",
  },
];

export const customizationOptions = {
  skinTones: palette.skin,
  hairColors: palette.hair,
  giColors: palette.gi,
  genders: ["boy", "girl", "non-binary"],
  hairStyles: ["shadow spikes", "short fade", "braided top", "curly guard", "wave cut", "storm tail", "bald", "crew cut", "mohawk", "long hair", "slicked back"],
  countries: ["United States", "Brazil", "Japan", "Mexico", "Canada", "Philippines", "France", "Nigeria", "United Kingdom"],
  stances: fightingStances,
  auras: ["void violet", "mat gold", "blue flame", "red surge", "emerald focus"],
  emblems: ["none", "triangle", "lion", "wave", "star", "phoenix", "mountain"],
};

export const defaultAdminSettings = {
  algorithm: {
    baseTechnique: 1,
    stepAccuracy: 1,
    trainingBonus: 1,
    beltBonus: 1,
    matchBonus: 1,
    scenarioBonus: 1,
    basicMovePenalty: 0.7,
    npcVariance: 18,
  },
  categoryWeights: {
    strike: 0.74,
    takedown: 1,
    control: 0.94,
    transition: 0.98,
    escape: 0.92,
    sweep: 1.02,
    pass: 1.03,
    defense: 0.9,
    submission: 1.14,
  },
  music: {
    enabled: true,
    activeTrackId: "ascension-gate",
    volume: 0.34,
    tracks: defaultMusicTracks,
  },
};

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

const defaultProgress = () =>
  allMoves.reduce((progress, move) => {
    progress[move.id] = 0;
    return progress;
  }, {});

// Palette defaults for illustrated positions and the Unity bridge.
const stockAppearance = Object.freeze({
  gender: "boy",
  skinTone: palette.skin[1],
  hairColor: palette.hair[0],
  hairStyle: "shadow spikes",
  emblem: "triangle",
});

// Older records have a total, but no information about the mode of those wins.
function modeWins(counts) {
  return Object.fromEntries(arenaModes.map(mode => [
    mode, Number.isSafeInteger(counts?.[mode]) && counts[mode] > 0 ? counts[mode] : 0,
  ]));
}

export function withMatchResult(fighter, result, mode, timestamp) {
  if (!result?.finished || typeof result.matchPlayerWins !== "boolean") return fighter;
  const win = result.matchPlayerWins;
  const winsByMode = modeWins(fighter.winsByMode);
  if (win && validArenaMode(mode)) winsByMode[mode]++;
  return {
    ...fighter,
    matches: fighter.matches + 1,
    wins: fighter.wins + (win ? 1 : 0),
    losses: fighter.losses + (win ? 0 : 1),
    winsByMode,
    updatedAt: timestamp,
  };
}

export function clearedProgress() {
  return {
    progress: defaultProgress(), matches: 0, wins: 0, losses: 0,
    winsByMode: modeWins(), starterCredit: "cleared",
  };
}

export function createFighter(overrides = {}) {
  const now = Date.now();
  const starterCredit = starterCreditFor(overrides);
  return {
    id: overrides.id ?? `fighter-${now}-${Math.random().toString(16).slice(2)}`,
    name: overrides.name ?? "New Challenger",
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
    startPose: overrides.startPose ?? "standing",
    progress: { ...defaultProgress(), ...(overrides.progress ?? {}) },
    matches: overrides.matches ?? 0,
    wins: overrides.wins ?? 0,
    losses: overrides.losses ?? 0,
    winsByMode: modeWins(overrides.winsByMode),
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
  look: "unreal",
  athleteFace: "dean",
  athleteHair: "curly-fade",
  athleteHairStyled: true,
  athleteHairColor: "brown",
  athleteFacialHair: "stubble",
  athleteSkinTone: "#a86b4d",
  giTop: "#151922",
  giPants: "#7f8794",
  emblem: "lion",
  ...starterCredits.gus,
};

const createGus = (id = gus.id) => createFighter({ ...gus, id });
const isGus = fighter => typeof fighter.name === "string" && fighter.name.trim().toLowerCase() === "gus";

export function rosterWithGus(fighters) {
  if (fighters.some(isGus)) return fighters;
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

function normalizeState(state) {
  const fallback = defaultState();
  const validFighters = Array.isArray(state?.fighters) ? state.fighters.filter(isRecord) : [];
  const fighters = validFighters.length ? validFighters.slice(0, MAX_FIGHTERS + 1) : fallback.fighters;
  const normalizedFighters = fighters.map((fighter) => ({
    ...createFighter(fighter),
    ...fighter,
    winsByMode: modeWins(fighter.winsByMode),
    ...savedAthleteAppearance(fighter),
    stance: normalizeStance(fighter.stance),
    progress: { ...defaultProgress(), ...(fighter.progress ?? {}) },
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
    ...savedAthleteAppearance(npc),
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
    selectedOpponentId: normalizedNpcs.find(npc => npc.id === state?.selectedOpponentId)?.id ?? normalizedNpcs[0].id,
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

export function loadState() {
  unreadableStoredState = null;
  storageStatus = { ok: true, message: "Progress is stored on this device." };
  if (typeof window === "undefined") return defaultState();

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    try {
      return normalizeState(JSON.parse(raw));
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

export function playerState(progress, device) {
  return normalizeState({
    ...device,
    ...playerProgress(progress ?? defaultState()),
  });
}

export function saveDeviceSettings({ adminSettings, npcs, selectedOpponentId }) {
  const guest = loadState();
  if (!storageStatus.ok) return getStorageStatus();
  return saveState({ ...guest, adminSettings, npcs, selectedOpponentId });
}

export function saveState(state) {
  if (typeof window === "undefined") {
    storageStatus = { ok: false, error: "unavailable", message: "Device storage is unavailable. Changes have not been saved." };
    return getStorageStatus();
  }
  try {
    const serialized = JSON.stringify(normalizeState(state));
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

export function getBeltStatus(fighter) {
  const blueMoves = moves.filter((move) => move.belt === "blue" && !move.preview);
  const learnedBlue = blueMoves.filter((move) => (fighter.progress?.[move.id] ?? 0) >= 5).length;
  const blueTotal = beltMoveCount("blue");
  const blueRatio = blueTotal ? learnedBlue / blueTotal : 0;

  if (learnedBlue >= BLUE_BELT_REQUIREMENT) {
    return {
      belt: "blue",
      stripes: 0,
      next: "Purple Belt path opens soon",
      learnedBlue,
      blueTotal,
      blueRatio,
    };
  }

  const remaining = BLUE_BELT_REQUIREMENT - learnedBlue;
  return {
    belt: "white",
    stripes: Math.floor(learnedBlue * 4 / BLUE_BELT_REQUIREMENT),
    next: `${remaining} more ${remaining === 1 ? 'technique' : 'techniques'} to earn a blue belt`,
    learnedBlue,
    blueTotal,
    blueRatio,
  };
}

export function getTrainingTotals(fighter) {
  const learned = moves.filter((move) => (fighter.progress?.[move.id] ?? 0) >= 5).length;
  const mastered = moves.filter((move) => (fighter.progress?.[move.id] ?? 0) >= 50).length;
  const attempts = allMoves.reduce((sum, move) => sum + clampProgress(fighter.progress?.[move.id]), 0);
  return { learned, mastered, attempts };
}

export function isMoveUnlocked(fighter, move) {
  return move.type === "basic" || (fighter.progress?.[move.id] ?? 0) >= 5;
}

export function clampProgress(value) {
  return Math.max(0, Math.min(50, Number(value) || 0));
}
