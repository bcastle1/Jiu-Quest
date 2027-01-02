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

export const matchupDefaults = { defendPositionPercent: 100, takedownVsStrikePercent: 50 };

export const defaultAdminSettings = {
  algorithm: {
    baseTechnique: 1,
    stepAccuracy: 1,
    submissionSpeed: 1,
    trainingBonus: 1,
    beltBonus: 1,
    matchBonus: 1,
    scenarioBonus: 1,
    basicMovePenalty: 0.7,
    npcVariance: 18,
    ...matchupDefaults,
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

const exactFields = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const algorithmKeys = Object.keys(defaultAdminSettings.algorithm);
const categoryKeys = Object.keys(defaultAdminSettings.categoryWeights);

// Older snapshots and editors omit these percentages. Preserve published
// values on legacy writes and leave explicit zeros intact.
export function completeOutcome(outcome, previous) {
  const algorithm = { ...outcome.algorithm };
  for (const [key, fallback] of Object.entries(matchupDefaults)) {
    if (!Object.hasOwn(algorithm, key)) algorithm[key] = previous?.algorithm?.[key] ?? fallback;
  }
  return { ...outcome, algorithm };
}

export function validOutcome(outcome) {
  if (!exactFields(outcome, ["algorithm", "categoryWeights"])) return false;
  const { algorithm, categoryWeights } = completeOutcome(outcome);
  return exactFields(algorithm, algorithmKeys) && algorithmKeys.every(key => {
    const value = algorithm[key];
    if (key === "defendPositionPercent") return Number.isInteger(value) && within(value, 0, 200);
    if (key === "takedownVsStrikePercent") return Number.isInteger(value) && within(value, 0, 100);
    if (key === "npcVariance") return Number.isInteger(value) && within(value, 0, 35);
    return within(value, key === "submissionSpeed" ? 0 : 0.1, 2);
  }) && exactFields(categoryWeights, categoryKeys)
    && categoryKeys.every(key => within(categoryWeights[key], 0.4, 1.6));
}

export const musicLimits = { tracks: 32, title: 120, mood: 120, source: 256, notes: 1024, url: 1024 };
const publicFields = ["id", "title", "bpm", "mood", "url", "playerEnabled"];
const adminFields = [...publicFields, "source", "notes"];
const textField = (value, limit) => typeof value === "string" && value.length <= limit
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

function validAudioUrl(value) {
  if (value === "") return true; // A track without a file uses the game's built-in synth.
  if (!textField(value, musicLimits.url) || /[\s\\?#]/.test(value)
    || !/^(?:\/(?!\/)|https:\/\/[a-z0-9.-]+(?::\d+)?\/)/i.test(value)
    || !/\.(wav|mp3|ogg|oga|opus|m4a|aac|flac|webm)$/i.test(value)) return false;
  try {
    const url = new URL(value, "https://jiuquest.com");
    // Published assets cannot include credentials, signed queries or path traversal.
    return !url.username && !url.password && !url.search && !url.hash
      && !/[\\?#\u0000-\u001f\u007f]|\/\.{1,2}\//.test(decodeURIComponent(value));
  } catch {
    return false;
  }
}

function validLibrary(music, publicOnly) {
  if (!exactFields(music, ["volume", "activeTrackId", "tracks"])) return false;
  const { volume, activeTrackId, tracks } = music;
  if (!within(volume, 0, 0.8) || typeof activeTrackId !== "string" || !Array.isArray(tracks)
    || tracks.length > musicLimits.tracks || (!publicOnly && !tracks.length)) return false;
  const ids = new Set();
  for (const track of tracks) {
    if (!exactFields(track, publicOnly ? publicFields : adminFields)) return false;
    const { id, title, bpm, mood, url, playerEnabled, source, notes } = track;
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(id)
      || id === "soundtrack" || id.startsWith("licensed-") || ids.has(id)
      || !textField(title, musicLimits.title) || !title.trim() || !textField(mood, musicLimits.mood)
      || !Number.isInteger(bpm) || !within(bpm, 90, 180) || !validAudioUrl(url)
      || typeof playerEnabled !== "boolean" || (publicOnly && !playerEnabled)) return false;
    if (!publicOnly && (!textField(source, musicLimits.source) || !textField(notes, musicLimits.notes))) return false;
    ids.add(id);
  }
  if (activeTrackId === "soundtrack" || /^licensed-[a-z0-9][a-z0-9-]{0,60}$/.test(activeTrackId)) return true;
  const enabled = tracks.filter(track => track.playerEnabled);
  return enabled.length ? enabled.some(track => track.id === activeTrackId) : activeTrackId === "";
}

export const validMusic = music => validLibrary(music, false);
export const validPublicMusic = music => validLibrary(music, true);

// Use an allowlist so future editorial fields never enter the player response or device cache.
export function publicMusic({ volume, activeTrackId, tracks }) {
  return {
    volume, activeTrackId,
    tracks: tracks.filter(track => track.playerEnabled)
      .map(track => Object.fromEntries(publicFields.map(key => [key, track[key]]))),
  };
}
