import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fighterNameError } from "./nameModeration.js";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BadgePlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlay,
  Crosshair,
  Crown,
  Dumbbell,
  Footprints,
  Funnel,
  HandFist,
  HandGrab,
  Headphones,
  Maximize2,
  Minimize2,
  Home,
  Layers,
  Lock,
  MoveDownRight,
  Music,
  Play,
  Plus,
  RotateCcw,
  Save,
  Settings,
  Shield,
  Shuffle,
  Swords,
  Trash2,
  Trophy,
  Undo2,
  Unlink,
  User,
  UsersRound,
  Volume2,
  X,
} from "lucide-react";
import {
  allMoves,
  blueBeltPositionGroups,
  beltColors,
  beltLabels,
  BELTS,
  positionLabels,
} from "./data/curriculum";
import { ArenaWeights, useMusicEditor, usePlatformDraft } from './components/PlatformSettings.jsx';
import { completeOutcome, matchupDefaults, musicLimits } from './platformSettings.js';
import PublishMoves from './components/PublishMoves.jsx';
import BlockedWords from './components/BlockedWords.jsx';
import PlayerAccount from './components/PlayerAccount.jsx';
import Tournament from './components/Tournament.jsx';
import { useTournament } from './useTournament.js';
import PlayerAdmin from './components/PlayerAdmin.jsx';
import { Leaderboard, useStandings } from './components/Leaderboard.jsx';
import { matchRecord } from './matchRecord.js';
import OnlinePlayers from './components/OnlinePlayers.jsx';
import { usePlayerAccount } from './usePlayerAccount.js';
import { recordPlay } from './playActivity.js';
import ActivityPrivacy from './components/ActivityPrivacy.jsx';
import { cloudRoster, editFighter, matchFighterToUsername, renameActiveFighter } from './accountFighter.js';
import { usernameHint, usernamePattern } from './playerUsername.js';
import { hasRotoEdgeAnimation, rotoEdgeFirst } from './data/rotoEdge.js';
import { linkedPage } from './data/definitionDemos.js';
import { configuredArenaMoves, isMoveVisible, preferredTechnique } from './moveAvailability.js';
import { clampStripes, MAX_STRIPES, promotionAwards, promotionChallenge } from './beltProgress.js';
import { adminSession, useMoveAvailability } from './useMoveAvailability.js';
import { useSharedRivals } from './useSharedRivals.js';
import { canResumeGame, readRelease, watchReleases } from './releaseUpdate.js';
import { gameForPlayer, resumeClock, sameSteps, snapshotCombat } from './releaseGame.js';
import { arenaSave } from './arena/matchSave.js';
import { maxRivalNameLength, maxRivals } from './rivals.js';
import { minRivalDifficulty, maxRivalDifficulty } from './rivalDifficulty.js';
import {
  clampProgress,
  arenaOpponents,
  clearedProgress,
  createFighter,
  customizationOptions,
  defaultAdminSettings,
  defaultMusicTracks,
  defaultNpcs,
  getBeltStatus,
  getTrainingTotals,
  guestFighterSaved,
  isMoveUnlocked,
  needsTechniqueVideo,
  isOnlyGus,
  loadState,
  moderatedRoster,
  pendingNameFilter,
  MAX_FIGHTERS,
  playerProgress,
  rosterWithGus,
  saveDeviceSettings,
  saveState,
  getStorageStatus,
  withMatchResult,
  arenaStreaksFor,
  withArenaStreak,
} from "./storage";
import TrainingPositionReference from "./components/TrainingPositionReference.jsx";
import ArenaFaceoff from "./components/ArenaFaceoff.jsx";
import { Celebration, PromotionHeading } from "./components/ArenaVictory.jsx";
import { prefersReducedMotion } from "./unreal/matchMoments.js";
import { introductionCall, promotionCall } from './arena/matchCalls.js';
import { useMatchAnnouncer } from './audio/useMatchAnnouncer.js';
import { matchPoints, trainingPoints } from "./arena/bonuses.js";
import { arenaLeaderboardPoints } from "./arena/leaderboardPoints.js";
import { applyArenaSettings } from './arena/liveMatch.js';
import GrapplingStage from "./components/GrapplingStage.jsx";
import TrainingPlayer from "./components/TrainingPlayer.jsx";
import UnityCombatPreview from "./components/UnityCombatPreview.jsx";
import UnrealCharacterPreview from "./components/UnrealCharacterPreview.jsx";
import UnrealAthlete, { UnrealAthleteStage } from "./components/UnrealAthlete.jsx";
import ProfileOrbit from "./components/ProfileOrbit.jsx";
import { studioUrl } from './unreal/studioTexture.js';
import AthleteHeadPicker from "./components/AthleteHeadPicker.jsx";
import { isUnityEnabled, resolveUnityMove } from "./unity/bridge.js";
import { resolveCombatRenderer } from './unreal/renderer.js';
import IllustratedTechnique from './components/IllustratedTechnique.jsx';
import { STRAIGHT_ARM_LOCK_CLIP_ID, gameplayClipViews, usesIllustrations } from './unreal/gameplayClips.js';
import legHookTakedownTrainingClip from './unreal/legHookTakedownTrainingClip.js';
import { chooseTechniquePicture, techniqueMoves } from './unreal/techniquePicture.js';
import { unrealClipMoveId } from './unreal/techniqueIds.js';
import { resolvePreviewPage } from './unreal/characterPreview.js';
import { emblemAssets, patchEdge } from './unreal/athlete.js';
import { selectedAthleteSkinTone, skinTones } from './unreal/athleteSkin.js';
import { classicFacialHair } from './unreal/facialHair.js';
import { athleteFace } from './unreal/athleteHeadOptions.js';
import unrealStancePictures from './unreal/stancePictures.data.js';
import StanceCard from './components/StanceCard.jsx';
import RosterPicker from './components/RosterPicker.jsx';
import { useStancePortraits } from './components/useStancePortraits.js';
import { standingMediaUrl } from './unreal/standingMedia.js';
import { stanceCopy } from './unreal/stances.js';
import { TechniqueStep, RichText } from './components/TechniqueText.js';
import { selectTrainingSession, updateTrainingOrder, updateTrainingResult } from './trainingSession.js';
import { groupTechniques } from './data/techniqueSteps.js';
import CombatArena from "./components/CombatArenaView";
import GrapplingLab from "./components/GrapplingPositionLab";
import { createArenaState } from "./arena/outcome.js";
import { arenaRoutes, playerOptions } from "./arena/positionActions.js";
import { correctRatio, defendPositionScore, settleExchange } from "./arena/exchange.js";
import { matchIntroduction, presentCombat } from "./arena/matchText.js";
import {
  BJJ_ANIMATION_KEYS,
  bjjAnimationCatalog,
  getBjjAnimationForMove,
} from "./animation/bjjAnimationMap";
import { createMusicEngine, musicTrackKind } from "./audio/musicEngine.js";
import {
  isSelectableMusic,
  licensedDefaultPatch,
  licensedTracksFrom,
  musicTrackKey,
  playerTrackList,
  readLicensedMusicIndex,
  repairedSelection,
  resolveMusic,
  SOUNDTRACK_ID,
  SOUNDTRACK_TITLE,
  soundtrackMusic,
} from "./audio/musicLibrary.js";

// The licensed music this build carries, if any (docs/music.md). Fixed for the life of the page.
const licensedMusicTracks = licensedTracksFrom(readLicensedMusicIndex());

const defaultOutcome = { algorithm: defaultAdminSettings.algorithm, categoryWeights: defaultAdminSettings.categoryWeights };
const defaultLibrary = {
  tracks: defaultMusicTracks,
  volume: defaultAdminSettings.music.volume,
  activeTrackId: licensedMusicTracks.length ? SOUNDTRACK_ID : defaultAdminSettings.music.activeTrackId,
};

const navItems = [
  { id: "dashboard", label: "Overview", icon: Home },
  { id: "profile", label: "Profile", icon: User },
  { id: "training", label: "Training", icon: BookOpen },
  { id: "combat", label: "Academy", icon: Swords },
  { id: "tournament", label: "Tournament", icon: UsersRound },
  { id: "grappling", label: "Lab", icon: Activity },
  { id: "progress", label: "Insights", icon: Trophy },
];

const auraColors = {
  "void violet": "#8a5cff",
  "mat gold": "#f7c852",
  "blue flame": "#4aa3ff",
  "red surge": "#ff4f55",
  "emerald focus": "#3ee0a0",
};

const profileArt = "/assets/characters/profile-realistic-v2.webp";

const fighterArtSources = {
  profile: { image: profileArt, mask: "v2/profile", pose: "profile" },
  wrestling: { image: "/assets/stances/wrestling-stance-realistic-v2.webp", mask: "v2/wrestling", pose: "wrestling" },
  boxing: { image: "/assets/stances/boxing-stance-realistic-v2.webp", mask: "v2/boxing", pose: "boxing" },
  karate: { image: "/assets/stances/karate-stance-realistic-v2.webp", mask: "v2/karate", pose: "karate" },
  "muay-thai": { image: "/assets/stances/muay-thai-stance-realistic-v2.webp", mask: "v2/muay-thai", pose: "muay-thai" },
  sambo: { image: "/assets/stances/sambo-stance-realistic-v2.webp", mask: "v2/sambo", pose: "sambo" },
};

const profileHairstyleArtSources = {
  bald: { image: "/assets/characters/profile-realistic-v2-bald.webp", mask: "v2/profile-bald", pose: "profile" },
  "crew cut": { image: "/assets/characters/profile-realistic-v2-crew-cut.webp", mask: "v2/profile-crew-cut", pose: "profile" },
  "short fade": { image: "/assets/characters/profile-realistic-v2-crew-cut.webp", mask: "v2/profile-crew-cut", pose: "profile" },
  mohawk: { image: "/assets/characters/profile-realistic-v2-mohawk.webp", mask: "v2/profile-mohawk", pose: "profile" },
  "long hair": { image: "/assets/characters/profile-realistic-v2-long-hair.webp", mask: "v2/profile-long-hair", pose: "profile" },
  "braided top": { image: "/assets/characters/profile-realistic-v2-long-hair.webp", mask: "v2/profile-long-hair", pose: "profile" },
  "storm tail": { image: "/assets/characters/profile-realistic-v2-long-hair.webp", mask: "v2/profile-long-hair", pose: "profile" },
  "curly guard": { image: "/assets/characters/profile-realistic-v2-long-hair.webp", mask: "v2/profile-long-hair", pose: "profile" },
  "slicked back": { image: "/assets/characters/profile-realistic-v2-slicked-back.webp", mask: "v2/profile-slicked-back", pose: "profile" },
  "wave cut": { image: "/assets/characters/profile-realistic-v2-slicked-back.webp", mask: "v2/profile-slicked-back", pose: "profile" },
};

function resolveFighterArtSource(pose, hairStyle) {
  const fallbackSource = fighterArtSources[pose] ?? fighterArtSources.profile;
  if (pose !== "profile") return fallbackSource;

  return profileHairstyleArtSources[hairStyle?.trim().toLowerCase()] ?? fallbackSource;
}

function fighterMaskUrl(source, part) {
  return standingMediaUrl(`/assets/characters/masks/${source.mask}-${part}.png`);
}

const stancePose = {
  "wrestling stance": "wrestling",
  "boxer shell": "boxing",
  "karate stance": "karate",
  "muay thai guard": "muay-thai",
  "sambo crouch": "sambo",
};

const unrealStanceArt = Object.fromEntries(unrealStancePictures.map((picture) => [picture.stance, standingMediaUrl(picture.src)]));

const techniqueArtwork = {
  guard: { src: "/assets/techniques/guard-position.png", label: "Guard Position" },
  headlock: { src: "/assets/techniques/headlock-position.png", label: "Headlock Position" },
  mount: { src: "/assets/techniques/mount-position.png", label: "Mount Position" },
  rearChoke: { src: "/assets/techniques/rear-choke-position.png", label: "Rear Choke Position" },
};

const arenaSceneGroups = {
  white: ["studio"],
  blue: ["tournament"],
  purple: ["street"],
  brown: ["octagon"],
  black: ["temple"],
};

const arenaSceneLabels = {
  studio: "Academy Studio",
  tournament: "Tournament Mat",
  street: "Street Challenge",
  octagon: "MMA Lights",
  temple: "Temple Mastery",
};

const sourceReferenceTracks = [
  {
    label: "Ascension Gate",
    source: "C:/Users/Owner/Desktop/01 Believer.mp3",
    instruction: "Use only broad energy, tension, and pacing as reference. Do not copy the melody, lyrics, vocal sound, or beat pattern.",
  },
];

const musicWorkflowSteps = [
  "Use only audio the admin owns or has permission to transform. For commercial songs, treat files as broad reference only unless licensed for remix use.",
  "All JiuQuest game tracks must be instrumental: no singing, no lyrical vocals, no lead vocal lines, and no recognizable vocal hooks.",
  "Extract or analyze the reference audio with FFmpeg when permitted, then save tempo, loudness, and rough section notes in JSON.",
  "If stems are legally permitted, use Demucs to separate vocals, drums, bass, and other stems. Remove vocals from the final game track.",
  "Create a new dark techno, cyberpunk combat, or boss-fight arrangement at 135 to 150 BPM. Default to 145 BPM for Ground Combat.",
  "Replace the source beat with original four-on-the-floor drums, tight claps, fast hats, fills, risers, impacts, sidechain pumping, and distorted bass.",
  "Use only tiny transformed non-vocal textures when legally permitted, such as reversed atmosphere, filtered chords, or abstract rhythmic texture.",
  "Do not make karaoke, a speed-up, or a normal remix with a beat added on top. The result should sound like a new game soundtrack cue.",
  "Export a full version and a loopable version as WAV and MP3 when possible, with clean loudness, no clipping, and game-ready loop points.",
  "Recommended folders: input, extracted, stems, processed, and output. Include README notes, required tools, install steps, and error handling.",
  "If no samples or stem tools are available, generate synthetic drums, bass, synth stabs, drones, and impacts so the workflow still produces a usable instrumental loop.",
];

function shuffle(list) {
  return [...list]
    .map((item) => ({ item, sort: Math.random() }))
    .sort((a, b) => a.sort - b.sort)
    .map(({ item }) => item);
}

function moveItem(list, from, to) {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function formatPercent(value) {
  return `${Math.round(value)}%`;
}

function titleCase(value = "") {
  if (value === "none") return "No Patch";
  return value.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function getFighterPose(fighter, fallback = "profile") {
  return stancePose[fighter?.stance] ?? stancePose["wrestling stance"] ?? fallback;
}

function techniqueArtworkForMove(move) {
  if (!move) return null;
  const text = `${move.id} ${move.name} ${move.startingPosition ?? move.lesson} ${move.category} ${move.phase}`.toLowerCase();
  const positions = [...(move.starts ?? []), ...(move.good ?? []), move.endsIn ?? ""].join(" ").toLowerCase();

  if (text.includes("headlock") || positions.includes("headlock")) {
    return techniqueArtwork.headlock;
  }
  if (move.id === "rear-naked-choke" || text.includes("rear naked choke") || positions.includes("back-control")) {
    return techniqueArtwork.rearChoke;
  }
  if (positions.includes("mount") || text.includes("mount")) {
    return techniqueArtwork.mount;
  }
  if (positions.includes("guard") || text.includes("guard")) {
    return techniqueArtwork.guard;
  }
  return null;
}

function chooseArenaKey(belt = "white") {
  const scenes = arenaSceneGroups[belt] ?? arenaSceneGroups.white;
  return scenes[Math.floor(Math.random() * scenes.length)] ?? "studio";
}

const release = readRelease(window);

function App({ account }) {
  const [savedStore, setStore] = useState(() => {
    const initial = account.initial ?? loadState(pendingNameFilter);
    // Choose the soundtrack before playback can start the fallback track.
    const { adminSettings } = initial;
    const patch = licensedDefaultPatch(adminSettings.music, licensedMusicTracks);
    if (!patch) return initial;
    return { ...initial, adminSettings: { ...adminSettings, music: { ...adminSettings.music, ...patch } } };
  });
  const [matchSave] = useState(() => arenaSave(window, account.user?.id, account.queue));
  const [resumed] = useState(() => {
    const handoff = gameForPlayer(release?.game, account.user, savedStore.selectedFighterId, account.queue);
    if (handoff || account.recovery || account.user?.mustChangePassword) return handoff;
    return matchSave.load(savedStore.fighters.find(row => row.id === savedStore.selectedFighterId));
  });
  const [matchSaveFailed, setMatchSaveFailed] = useState(false);
  const [away, setAway] = useState(() => document.hidden);
  // A later sign-in or roster refresh must never replay this handoff.
  useLayoutEffect(() => {
    if (release?.game && (account.user || release.game.userId === null)) delete release.game;
  }, [account.user]);
  const [switching, setSwitching] = useState(false);
  const [localStatus, setLocalStatus] = useState(getStorageStatus);
  const previousStorageOkRef = useRef(localStatus.ok);
  const saveStatus = account.user
    ? { ok: !account.syncError, message: account.syncError || account.status }
    : localStatus;
  const [notice, setNotice] = useState(null);
  const noticeTimer = useRef(null);
  const notify = useCallback((message, tone = "success") => {
    window.clearTimeout(noticeTimer.current);
    setNotice({ message, tone, id: Date.now() });
    if (tone !== "error") noticeTimer.current = window.setTimeout(() => setNotice(null), 4500);
  }, []);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const [page, setView] = useState(() => linkedPage(window.location.hash) ??
    (resumed?.combat.active && !resumed.ticket ? "combat" : release?.view ?? "dashboard"));
  const fromInsights = page === "insights-training";
  const [section, demoId] = fromInsights ? ["training"] : page.split('/');
  const view = section === "definitions" || section === "lab" ? "grappling" : section;
  const glossaryVisit = useRef(null);
  const insightsVisit = useRef(null);
  const [adminToken, setAdminToken] = useState(null);
  const [adminGateOpen, setAdminGateOpen] = useState(false);
  const [adminExpired, setAdminExpired] = useState(false);
  useEffect(() => {
    const expires = Number(/^(\d{13})\./.exec(adminToken)?.[1]);
    if (!expires) return;
    const timer = window.setTimeout(() => setAdminExpired(true), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [adminToken]);
  const renewAdmin = useCallback(() => {
    setAdminExpired(true);
    setAdminGateOpen(true);
  }, []);
  const shared = useMoveAvailability(adminToken, renewAdmin, view === 'combat' || view === 'tournament');
  const availability = shared.snapshot?.availability;
  const arenaStarts = shared.snapshot?.arenaStarts;
  const arenaEnds = shared.snapshot?.arenaEnds;
  const arenaEndsByStart = shared.snapshot?.arenaEndsByStart;
  const { nameFilter } = shared;
  const store = useMemo(() => moderatedRoster(savedStore, nameFilter), [savedStore, nameFilter]);
  // Old device-only controls must never override a published setting or be
  // uploaded implicitly. Standalone builds without the service retain local fixtures.
  const outcome = shared.snapshot?.outcome ?? (shared.connected ? defaultOutcome : store.adminSettings);
  const library = shared.snapshot?.music ?? (shared.connected ? defaultLibrary : store.adminSettings.music);
  const rivalSync = useSharedRivals(shared, store.npcs);
  const npcs = rivalSync.published;
  const settingsReady = Boolean(shared.snapshot || shared.error);
  const lastSavedStore = useRef(null);
  const previousUsername = useRef(account.user?.username);
  const username = account.user?.username;
  useEffect(() => {
    const previous = previousUsername.current;
    previousUsername.current = username;
    if (!username || previous === username) return;
    const now = account.profileTime ?? Date.now();
    setStore(current => renameActiveFighter(current, previous, username, now));
  }, [username, account.profileTime]);
  const visibleMoves = useMemo(() => {
    const forPage = surface => availability ? allMoves.filter(move => isMoveVisible(availability, move, surface)) : [];
    return {
      training: rotoEdgeFirst(forPage('training')),
      arena: configuredArenaMoves(forPage('arena'), arenaStarts, arenaEnds, arenaEndsByStart),
      insights: rotoEdgeFirst(forPage('insights')),
    };
  }, [availability, arenaStarts, arenaEnds, arenaEndsByStart]);
  const { training: trainingMoves, arena: arenaMoves, insights: insightsMoves } = visibleMoves;
  const [trainingSession, setTrainingSession] = useState(() => {
    const session = resumed?.training;
    const move = session && allMoves.find(item => item.id === session.moveId);
    return move && sameSteps(session.order, move.steps) ? session : null;
  });
  const [promotions, setPromotions] = useState([]);
  const lastMove = allMoves.find(move => move.id === trainingSession?.moveId);
  const trainingLink = view === 'training' && Boolean(demoId);
  const linkedMove = trainingLink && trainingMoves.find(move => move.id === demoId && hasRotoEdgeAnimation(move));
  const selectedMove = preferredTechnique(trainingMoves, linkedMove?.id ?? lastMove?.id ?? 'rear-naked-choke', lastMove?.belt ?? 'blue');
  const selectedBelt = selectedMove?.belt;
  const selectedMoveId = selectedMove?.id;
  const selectedInArena = arenaMoves.some(move => move.id === selectedMoveId);
  const trainingBelts = BELTS.filter(belt => trainingMoves.some(move => move.belt === belt));
  const beltMoves = trainingMoves.filter(move => move.belt === selectedBelt);
  const selectMove = move => {
    if (move) setTrainingSession(current => selectTrainingSession(current, move, shuffle));
  };
  const chooseLesson = move => {
    if (trainingLink && move && move.id !== demoId) setView('training');
    selectMove(move);
  };
  const setSelectedMoveId = id => chooseLesson(trainingMoves.find(move => move.id === id));
  const setSelectedBelt = (belt, matchesFilters) => {
    const lessons = trainingMoves.filter(move => move.belt === belt);
    chooseLesson(lessons.find(matchesFilters) ?? lessons[0]);
  };
  useEffect(() => {
    if (!shared.snapshot) return;
    if (!selectedMove) setTrainingSession(null);
    else if (trainingSession?.moveId !== selectedMove.id) selectMove(selectedMove);
  }, [shared.snapshot, selectedMove, trainingSession?.moveId]);
  const trainingOrder = trainingSession?.order ?? [];
  const trainingResult = trainingSession?.result;
  const setTrainingOrder = (update) => {
    setTrainingSession((current) => updateTrainingOrder(current, selectedMoveId, update));
  };
  const setTrainingResult = (result) => {
    setTrainingSession((current) => updateTrainingResult(current, selectedMoveId, result));
  };
  const adminAuthed = Boolean(adminToken);
  const [adminCode, setAdminCode] = useState("");
  const [adminCheckStatus, setAdminCheckStatus] = useState("idle");
  const adminCheckRef = useRef(null);
  const [failedMusicKey, setFailedMusicKey] = useState(null);
  const [musicWaiting, setMusicWaiting] = useState(false);
  const selectedOpponent = npcs.find(npc => npc.id === store.selectedOpponentId) ?? npcs[0];
  const [combat, setCombat] = useState(() => resumed?.combat ?? createCombatState(selectedOpponent));
  const matchConflict = account.queue?.error?.status === 409 && (combat.active || account.queue.matchChanged);
  const arenaMode = combat.arenaMode ?? shared.defaultArenaMode;

  // Leaving an idle Academy clears the player's mode selection.
  useEffect(() => {
    if (view !== "combat" && !combat.active && combat.arenaMode) {
      setCombat(current => ({ ...current, arenaMode: null }));
    }
  }, [view, combat.active, combat.arenaMode]);
  const musicEngineRef = useRef(null);
  const musicSettingsRef = useRef(null);
  const musicEngine = () => {
    if (!musicEngineRef.current) musicEngineRef.current = createMusicEngine({ onWaitingChange: setMusicWaiting });
    return musicEngineRef.current;
  };
  // A release handoff was already synced. On a cold start, reapply the
  // current streak in case the last exchange closed before its cloud save.
  const recordedCombatSignalRef = useRef(resumed?.ticket ? resumed.combat.result?.animationSignal : null);
  const activeFighterRef = useRef(store.selectedFighterId);
  const [fighterRename, setFighterRename] = useState(null);

  useEffect(() => {
    if (activeFighterRef.current === store.selectedFighterId) return;
    activeFighterRef.current = store.selectedFighterId;
    setFighterRename(null);
    setTrainingSession(current => current && { ...current, result: null });
    setCombat(createCombatState(selectedOpponent));
    notify('Active fighter changed. Your next match will use this fighter and appearance.', 'info');
  }, [store.selectedFighterId, selectedOpponent, notify]);

  const fighter = useMemo(
    () => store.fighters.find((item) => item.id === store.selectedFighterId) ?? store.fighters[0],
    [store.fighters, store.selectedFighterId],
  );
  const rival = npcs.find(row => row.id === combat.npc.id) ?? combat.npc;
  // Never apply placeholder settings or run down a restored clock while
  // waiting for the published rules, opponent and available techniques.
  if (shared.snapshot && !switching && !away && !matchConflict) {
    const now = performance.now();
    const updatedCombat = applyArenaSettings(resumeClock(combat, now), shared, rival, fighter, now);
    if (updatedCombat !== combat) setCombat(updatedCombat);
  }
  // Persist each committed action synchronously. A mobile OS can terminate
  // a background app without ever delivering beforeunload or pagehide.
  useLayoutEffect(() => {
    if (switching || matchConflict || activeFighterRef.current !== fighter.id ||
      (combat.phase === 'finished' && !combat.earnedBreakdown)) return;
    const save = match => {
      const state = matchSave.save(match, fighter);
      setMatchSaveFailed(state === 'error');
      if (state !== 'moved') return true;
      recordedCombatSignalRef.current = match.result?.animationSignal;
      setCombat(createCombatState(selectedOpponent));
      notify("This match continued in another tab.", "info");
      return false;
    };
    if (!save(combat) || !combat.active) {
      setAway(false);
      return;
    }

    const pause = () => {
      const snapshot = snapshotCombat(combat, performance.now());
      if (!save(snapshot)) return;
      setAway(true);
      if (combat.phase === 'ordering') setCombat(snapshot);
    };
    const resume = () => {
      if (save(combat)) setAway(false);
    };
    const visibility = () => document.hidden ? pause() : resume();
    const otherTab = event => {
      if (event.key === matchSave.key || event.key === null) save(combat);
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    window.addEventListener('storage', otherTab);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('storage', otherTab);
    };
  }, [matchSave, combat, fighter, selectedOpponent, switching, matchConflict, notify]);

  const displayCombat = useMemo(() => {
    const name = nameFilter.safeFighterName(rival.name);
    return presentCombat(combat, fighter.name, name === rival.name ? rival : { ...rival, name });
  }, [combat, fighter.name, nameFilter, rival]);
  const announcer = useMatchAnnouncer(view === "combat", displayCombat);
  // Derive the extra choice while typing a new name. Typing "Gus" back
  // before switching fighters must not leave two copies on the roster.
  const roster = useMemo(() => rosterWithGus(store.fighters), [store.fighters]);
  const selectFighter = id => setStore(current => ({
    ...current, fighters: rosterWithGus(current.fighters), selectedFighterId: id,
  }));
  const beltStatus = useMemo(() => getBeltStatus(fighter), [fighter]);
  const opponents = useMemo(() => arenaOpponents(npcs, beltStatus, combat.npc),
    [npcs, beltStatus, combat.npc]);
  const trainingTotals = useMemo(() => getTrainingTotals(fighter), [fighter]);
  const unlockedMoves = useMemo(
    () => arenaMoves.filter((move) => isMoveUnlocked(fighter, move)),
    [fighter, arenaMoves],
  );
  const fittingRoutes = useMemo(
    () => arenaRoutes(combat, 'fighter', arenaMoves, { unlockedMoves }),
    [combat, unlockedMoves, arenaMoves],
  );
  const fittingMoves = useMemo(() => fittingRoutes.map(edge => edge.move), [fittingRoutes]);
  const canStartMatch = playerOptions({ ...createArenaState("standing"), npc: combat.npc }, unlockedMoves, arenaMoves).length > 0;
  useEffect(() => {
    if (!shared.snapshot || switching || away || combat.phase !== 'ordering') return;
    const move = fittingMoves.find(item => item.id === combat.selectedMoveId);
    if (move && sameSteps(combat.order, move.steps)) return;
    setCombat(current => ({ ...current, phase: 'selecting', selectedMoveId: null, order: [], orderDeadline: null, orderDurationMs: 0, secondsLeft: 0 }));
    notify('Academy availability changed. Choose another technique.', 'info');
  }, [shared.snapshot, switching, away, fittingMoves, combat.phase, combat.selectedMoveId, combat.order, notify]);
  const musicTracks = library.tracks;
  const playerMusicTracks = useMemo(
    () => playerTrackList(licensedMusicTracks, musicTracks),
    [musicTracks],
  );
  // What plays where. With licensed songs the game has a soundtrack: a song and an intensity
  // for each screen. A player can pick a song instead, and choose whether it stays on every
  // screen or only until the screen changes (`pageSong`: a pick made for one screen).
  const [pageSong, setPageSong] = useState(null);
  const hasSoundtrack = licensedMusicTracks.length > 0;
  const preferences = store.adminSettings.music;
  const personalTrackId = preferences.activeTrackId;
  // Older saves have no flag distinguishing the initial soundtrack from an
  // explicit choice. Preserve non-default songs and the per-page preference.
  const personalChoice = preferences.choseTrack ?? (personalTrackId !== defaultLibrary.activeTrackId
    || preferences.keepSongAcrossPages === false);
  const selectedMusicId = !shared.connected || (personalChoice &&
    isSelectableMusic(personalTrackId, licensedMusicTracks, playerMusicTracks))
    ? personalTrackId : library.activeTrackId;
  const keepChosenSong = store.adminSettings.music?.keepSongAcrossPages !== false;
  const pageSongId = pageSong?.view === view ? pageSong.id : null;
  const music = useMemo(
    () => resolveMusic({ view, licensedTracks: licensedMusicTracks, playerTracks: playerMusicTracks, selectedId: selectedMusicId, pagePickId: pageSongId }),
    [view, playerMusicTracks, selectedMusicId, pageSongId],
  );
  const activeMusicTrack = music.track;
  // A fixed URL or replacement track can play again without overriding mute.
  const activeMusicTrackKey = musicTrackKey(activeMusicTrack);
  const musicOn = Boolean(activeMusicTrack && settingsReady && preferences.enabled !== false && failedMusicKey !== activeMusicTrackKey);

  useLayoutEffect(() => {
    // Wait for the first list and avoid rewriting player progress just
    // because a later settings refresh masked a name on screen.
    const visibility = account.user?.visibility;
    if (!settingsReady || (lastSavedStore.current?.store === savedStore && lastSavedStore.current.visibility === visibility)) return;
    // A simultaneous visibility and username change has already queued the
    // new name. Wait for the renamed roster before saving from this view.
    if (lastSavedStore.current?.store === savedStore && lastSavedStore.current.username !== username) return;
    lastSavedStore.current = { store: savedStore, visibility, username };
    if (account.queue) {
      if (!account.user.mustChangePassword) {
        account.queue.update(cloudRoster(playerProgress(store), account.user, nameFilter));
      }
      return;
    }
    const status = saveState(store, nameFilter);
    const recoveredStorage = previousStorageOkRef.current === false && status.ok;
    previousStorageOkRef.current = status.ok;
    setLocalStatus(status);
    if (!status.ok || status.recovered) notify(status.message, status.ok ? "info" : "error");
    else if (recoveredStorage) notify(status.message, "success");
  }, [savedStore, store, nameFilter, settingsReady, notify, account.queue, account.user, username]);

  useEffect(() => {
    if (!account.user || !settingsReady) return;
    const status = saveDeviceSettings(savedStore, pendingNameFilter);
    if (!status.ok) notify('Device preferences could not be saved.', 'error');
  }, [account.user, savedStore.adminSettings, savedStore.npcs, savedStore.selectedOpponentId, settingsReady, notify]);

  useEffect(() => {
    if (account.notice) notify(account.notice, 'info');
  }, [account.notice, notify]);

  useEffect(() => {
    const followLink = () => {
      const next = linkedPage(window.location.hash);
      setView(current => next ?? (current === "definitions" || current.includes('/') ? "grappling" : current));
    };
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, []);

  useEffect(() => {
    // Selecting a different tab or lesson leaves the bookmarked demonstration.
    const linked = linkedPage(window.location.hash);
    if (page === 'tournament' && !window.location.hash) {
      window.history.replaceState(window.history.state, "", "#tournament");
    }
    if (linked && linked !== page) {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
    if (!demoId && page !== 'definitions') glossaryVisit.current = null;
    if (!fromInsights) insightsVisit.current = null;
    // Insights positions its own list once the saved filter has rendered.
    if (page !== 'progress') window.scrollTo(0, page === 'definitions' ? glossaryVisit.current?.scrollY ?? 0 : 0);
  }, [page, demoId, fromInsights]);

  // The greeting belongs to the moment a match starts. Leaving the Academy ends
  // it, so coming back to a running match never plays it again.
  useEffect(() => {
    if (view !== "combat") setCombat((current) => (current.greeting ? { ...current, greeting: false } : current));
  }, [view]);

  useEffect(() => {
    // Only idle selection can replace the opponent or switch to a fallback.
    if (combat.active || combat.result?.finished || !shared.snapshot) return;
    const nextNpc = opponents.find(npc => npc.id === store.selectedOpponentId);
    if (!nextNpc) {
      setCombat(current => ({ ...createCombatState(selectedOpponent), arenaMode: current.arenaMode }));
      setStore(current => ({ ...current, selectedOpponentId: selectedOpponent.id }));
      if (view === 'combat') notify("That opponent is no longer available. Another rival is selected.", "info");
      return;
    }
    setCombat(current => current.active || current.npc === nextNpc ? current : { ...current, npc: nextNpc });
  }, [opponents, selectedOpponent, store.selectedOpponentId, combat.active, combat.result?.finished, shared.snapshot, view, notify]);

  // Music keeps playing while the player moves around the app. A change of screen, song or
  // intensity is handed to the engine, which crossfades to it; only the music switch stops it.
  const musicLevel = music.level;
  const musicVolume = library.volume;

  useEffect(() => {
    musicSettingsRef.current = { track: activeMusicTrack, volume: musicVolume, intensity: musicLevel };
  });

  useEffect(() => {
    if (!musicOn) {
      musicEngineRef.current?.stop();
      return;
    }
    const engine = musicEngine();
    engine.setErrorHandler((message) => {
      setFailedMusicKey(activeMusicTrackKey);
      notify(message, "error");
    });
    engine.play(musicSettingsRef.current.track, musicSettingsRef.current);
  }, [musicOn, activeMusicTrackKey, musicLevel, notify]);

  // While the soundtrack is playing, fetch the other screens' songs ahead, so that a change
  // of screen only has to decode its song.
  useEffect(() => {
    if (musicOn && music.mode === "soundtrack") musicEngine().preload(soundtrackMusic(licensedMusicTracks));
  }, [musicOn, music.mode]);

  useEffect(() => {
    musicEngineRef.current?.setVolume(musicVolume);
  }, [musicVolume]);

  // A song picked for one screen is forgotten when the screen changes.
  useEffect(() => {
    setPageSong((current) => (current && current.view !== view ? null : current));
  }, [view]);

  // Try playback on load above. If the browser holds it, use the first
  // qualifying input even when a press or touch never generates a click.
  useEffect(() => {
    if (!musicOn) return undefined;
    const resume = (event) => {
      if (event.target?.closest?.(".music-toggle")) return;
      if (event.type === "pointerdown" && event.pointerType !== "mouse") return;
      if (event.type === "pointerup" && event.pointerType === "mouse") return;
      if (document.visibilityState === "visible") musicEngineRef.current?.resumeIfPaused();
    };
    const inputs = ["pointerdown", "pointerup", "touchend", "keydown", "click"];
    for (const type of inputs) document.addEventListener(type, resume, { capture: true, passive: true });
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", resume);
    return () => {
      for (const type of inputs) document.removeEventListener(type, resume, true);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", resume);
    };
  }, [musicOn]);

  useEffect(() => () => musicEngineRef.current?.dispose(), []);

  // A saved selection this build cannot honour (a track that was removed) is replaced by one
  // it can. A build without licensed songs leaves a saved soundtrack or licensed song alone,
  // so the choice is still there when the music is back.
  useEffect(() => {
    if (!shared.snapshot || !playerMusicTracks.length) return;
    const repaired = repairedSelection(personalTrackId, licensedMusicTracks, playerMusicTracks);
    if (!repaired) return;
    setStore((current) => ({
      ...current,
      adminSettings: {
        ...current.adminSettings,
        music: {
          ...current.adminSettings.music,
          activeTrackId: repaired,
          choseTrack: false,
        },
      },
    }));
  }, [playerMusicTracks, personalTrackId, shared.snapshot]);

  useEffect(() => {
    if (switching || away || matchConflict || !combat.active || combat.phase !== "ordering" || combat.orderDeadline === null) return;
    if (combat.secondsLeft <= 0) {
      resolveCombatTurn();
      return;
    }
    // Recalculate from the current deadline even if the tab was throttled.
    const deadline = combat.orderDeadline;
    let timer;
    const tick = () => {
      const remaining = deadline - performance.now();
      const secondsLeft = Math.max(0, Math.ceil(remaining / 1000));
      if (secondsLeft === combat.secondsLeft) {
        timer = window.setTimeout(tick, Math.ceil(remaining - (secondsLeft - 1) * 1000));
        return;
      }
      setCombat(current => current.phase === "ordering" && current.orderDeadline === deadline
        ? { ...current, secondsLeft } : current);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [switching, away, matchConflict, combat.active, combat.phase, combat.orderDeadline, combat.secondsLeft]);

  const updateFighter = (patch) => {
    setStore((current) => ({
      ...current,
      fighters: current.fighters.map((item) =>
        item.id === fighter.id ? editFighter(item, patch, Date.now()) : item,
      ),
    }));
  };

  const renameFighter = name => {
    if (!account.user) return updateFighter({ name });
    if (name === account.user.username) {
      const now = Date.now();
      setStore(current => matchFighterToUsername(current, name, now));
      return;
    }
    // Hold the draft outside the roster until the login change succeeds.
    setFighterRename(name);
  };

  const createNewFighter = () => {
    if (roster.length >= MAX_FIGHTERS) { notify("Your roster is full. Remove a fighter before creating another.", "error"); return; }
    const next = createFighter({
      name: `Fighter ${roster.length + 1}`,
      giTop: customizationOptions.giColors[roster.length % customizationOptions.giColors.length],
      aura: customizationOptions.auras[roster.length % customizationOptions.auras.length],
    }, nameFilter);
    setStore((current) => ({
      ...current,
      selectedFighterId: next.id,
      fighters: [...rosterWithGus(current.fighters), next],
    }));
    setView("profile");
    notify(`${next.name} created. Customize your fighter below.`);
  };

  const deleteFighter = (fighterId) => {
    const target = roster.find((item) => item.id === fighterId);
    if (!target || isOnlyGus(target, roster)) return;
    const confirmed = window.confirm(`Delete ${target.name} permanently? This fighter's training and combat record will be lost.`);
    if (!confirmed) return;
    setStore((current) => {
      const nextFighters = rosterWithGus(current.fighters).filter((item) => item.id !== fighterId);
      return {
        ...current,
        fighters: nextFighters,
        selectedFighterId: current.selectedFighterId === fighterId ? nextFighters[0].id : current.selectedFighterId,
      };
    });
    notify(`${target.name} removed from your roster.`);
  };

  const completeTrainingVideo = () => {
    if (!needsTechniqueVideo(fighter, selectedMove)) return;
    updateFighter({ watchedTechniques: [...fighter.watchedTechniques, selectedMove.id] });
    if (selectedInArena && fighter.progress[selectedMove.id] >= 5) {
      notify(`${selectedMove.name} unlocked for the Academy.`, "success");
    }
  };

  const runTrainingTest = (event) => {
    if (!selectedMove || selectedMove.id !== trainingSession?.moveId) return;
    const ratio = correctRatio(trainingOrder, selectedMove.steps);
    recordPlay({ kind: 'training_complete', technique: selectedMove.id, result: ratio === 1 ? 'pass' : 'fail' }, account.token);
    if (ratio === 1) {
      const next = clampProgress((fighter.progress?.[selectedMove.id] ?? 0) + 1);
      const progress = { ...fighter.progress, [selectedMove.id]: next };
      updateFighter({ progress });
      // Celebrate only the rep that earned the rank, never a loaded or switched fighter.
      const awards = promotionAwards(beltStatus, getBeltStatus({ ...fighter, progress }));
      if (awards.length) {
        event.currentTarget.focus({ preventScroll: true });
        setPromotions(awards);
      }
      setTrainingResult({
        tone: "success",
        title: next === 5 && selectedInArena && selectedMove.type !== 'basic' && !needsTechniqueVideo(fighter, selectedMove)
          ? "Technique unlocked for combat." : "Clean rep logged.",
        message: `${selectedMove.name} is now ${next}/50.`,
      });
      setTrainingOrder(shuffle(selectedMove.steps));
      return next;
    }
    setTrainingResult({
      tone: "danger",
      title: "Sequence broke under pressure.",
      message: `${formatPercent(ratio * 100)} of steps in the right place. Review the steps and retry.`,
    });
  };

  const openAdmin = (event) => {
    if (adminAuthed && !adminExpired) {
      setView("admin");
      return;
    }
    // Safari does not give a button focus when it is clicked or tapped. Put focus on the
    // pressed button here, so the dialog finds it as its opener and can hand focus back.
    event?.currentTarget?.focus({ preventScroll: true });
    setAdminGateOpen(true);
  };

  const updateAdminCode = (code) => {
    adminCheckRef.current = null;
    setAdminCheckStatus("idle");
    setAdminCode(code);
  };

  const closeAdminGate = () => {
    updateAdminCode("");
    setAdminGateOpen(false);
  };

  const submitAdminCode = async (event) => {
    event.preventDefault();
    if (adminCheckRef.current) return;
    const check = adminSession(adminCode.trim());
    adminCheckRef.current = check;
    setAdminCheckStatus("checking");
    const accepted = await check.catch(err => err.status === 401 ? null : false);
    if (adminCheckRef.current !== check) return;
    if (!accepted) {
      adminCheckRef.current = null;
      setAdminCheckStatus(accepted === null ? "rejected" : "unavailable");
      return;
    }
    setAdminExpired(false);
    setAdminToken(accepted);
    closeAdminGate();
    setView("admin");
    shared.refresh();
  };

  const startCombat = (npc = opponents.find(item => item.id === combat.npc.id) ?? selectedOpponent) => {
    if (!canStartMatch) {
      notify("Unlock a standing technique in Training to start a match.", "info");
      return;
    }
    const intro = introductionCall(fighter.name, npc.name);
    announcer.introduce(intro);
    const mode = view === "combat" ? arenaMode : shared.defaultArenaMode;
    setCombat({
      ...createCombatState(npc),
      active: true,
      ...arenaStreaksFor(store, npc.id),
      startingRank: beltStatus,
      challenge: promotionChallenge(fighter, npc, beltStatus),
      arenaMode: mode,
      publishedMode: shared.defaultArenaMode,
      phase: "selecting",
      greeting: true,
      log: [matchIntroduction, "Match started from Standing. Choose your first action."],
    });
    recordPlay({ kind: 'match_start', mode }, account.token);
  };

  const chooseCombatMove = (move) => {
    if (!combat.active || combat.phase !== "selecting" || !fittingMoves.includes(move)) {
      notify("That technique is unavailable from your current position.", "error");
      return;
    }
    if (move.type === 'position') {
      submitExchange(move);
      return;
    }
    notify(`${move.name} selected. Order the steps, then submit.`, "info");
    const secondsLeft = shared.arenaSeconds[arenaMode];
    const orderDurationMs = secondsLeft * 1000;
    const orderDeadline = performance.now() + orderDurationMs;
    setCombat((current) => ({
      ...current,
      active: true,
      selectedMoveId: move.id,
      order: shuffle(move.steps),
      secondsLeft,
      orderDeadline,
      orderDurationMs,
      phase: "ordering",
      greeting: false,
      log: [
        `${move.name} selected. Put the steps in order before the timer ends.`,
        ...current.log,
      ].slice(0, 8),
    }));
  };

  const resolveCombatTurn = () => submitExchange(null);
  const submitExchange = action => {
    const turn = {
      action, fighter, belt: beltStatus.belt, settings: outcome, arenaMoves, unlockedMoves,
      submittedAt: performance.now(),
      draw: Math.random(), variance: Math.random(), timestamp: Date.now(),
      chanceRoll: action?.successChance != null ? Math.random() : undefined,
    };
    setCombat(current => current.round === combat.round && current.orderDeadline === combat.orderDeadline && current.selectedMoveId === combat.selectedMoveId
      ? settleExchange(current, turn) : current);
  };

  const recordCombatResult = (result) => {
    const timestamp = Date.now();
    const challenge = combat.challenge?.opponentId === combat.npc.id ? combat.challenge : null;
    const record = item => withMatchResult(item, result, combat.arenaMode, timestamp, challenge, combat.npc);
    const after = getBeltStatus(record(fighter));
    const awards = promotionAwards(beltStatus, after);
    const { breakdowns } = arenaLeaderboardPoints(shared.leaderboardWeights, combat.npc, combat.arenaMode, beltStatus, after);
    const earnedBreakdown = result.matchPlayerWins ? breakdowns.win : breakdowns.loss;
    // Only a promotion replaces the normal victory animation and call.
    setCombat(current => current.result?.animationSignal === result.animationSignal
      ? { ...current, awards: awards.length ? awards : null, earnedBreakdown }
      : current);
    setStore((current) => ({
      ...current,
      fighters: current.fighters.map((item) =>
        item.id === fighter.id ? record(item) : item,
      ),
    }));
  };

  useEffect(() => {
    const result = combat.result;
    if (!result?.animationSignal || recordedCombatSignalRef.current === result.animationSignal) return;
    recordedCombatSignalRef.current = result.animationSignal;
    setStore(current => withArenaStreak(current, fighter.id, combat.arenaStreak, combat.npc.id, combat.opponentStreak));
    if (!result.finished || typeof result.matchPlayerWins !== 'boolean') return;
    recordCombatResult(result);
    recordPlay({ kind: 'match_complete', mode: combat.arenaMode, result: result.matchPlayerWins ? 'win' : 'loss' }, account.token);
  }, [combat.result?.animationSignal]);

  const endMatch = () => {
    if (!window.confirm("End this match and discard its saved position? Your record and training will stay the same.")) return;
    setCombat(createCombatState(selectedOpponent));
  };

  const resetProgress = () => {
    const confirmed = window.confirm(`Clear all progress for ${fighter.name}? Customization will stay.`);
    if (!confirmed) return;
    updateFighter(clearedProgress());
    setCombat(createCombatState(combat.npc));
    notify(`Progress cleared for ${fighter.name}. Your appearance is saved.`);
  };

  const saveMusicSettings = (patch) => {
    setStore((current) => ({
      ...current,
      adminSettings: {
        ...current.adminSettings,
        music: {
          ...current.adminSettings.music,
          ...(patch.activeTrackId !== undefined && { choseTrack: true }),
          ...patch,
        },
      },
    }));
  };

  // The soundtrack, or a song. A song is kept on every screen, or only until the screen
  // changes, as the player set it. Without a soundtrack a song is simply the selection.
  const selectMusicTrack = (trackId) => {
    if (trackId === SOUNDTRACK_ID || keepChosenSong || !hasSoundtrack) {
      setPageSong(null);
      saveMusicSettings({ activeTrackId: trackId });
      return;
    }
    setPageSong({ id: trackId, view });
    saveMusicSettings({ activeTrackId: SOUNDTRACK_ID });
  };

  // Switching the option carries the song that is playing over to the new rule: it becomes
  // the song for every screen, or a pick for this screen only.
  const setKeepChosenSong = (keep) => {
    if (keep) {
      saveMusicSettings(pageSongId ? { keepSongAcrossPages: true, activeTrackId: pageSongId } : { keepSongAcrossPages: true });
      setPageSong(null);
      return;
    }
    if (hasSoundtrack && selectedMusicId !== SOUNDTRACK_ID) setPageSong({ id: selectedMusicId, view });
    saveMusicSettings(hasSoundtrack ? { keepSongAcrossPages: false, activeTrackId: SOUNDTRACK_ID } : { keepSongAcrossPages: false });
  };

  const adminButton = <button className="corner-admin" onClick={openAdmin}>Admin</button>;
  const [updatePending, setUpdatePending] = useState(false);
  const safeGame = useRef(null);
  useLayoutEffect(() => {
    // A form can open or a match can begin while a release check is in flight.
    const section = fromInsights ? 'insights-training' : view;
    safeGame.current = () => canResumeGame({
      view: section, combat, account,
      ready: settingsReady && saveStatus.ok && lastSavedStore.current?.store === savedStore &&
        (!combat.result || recordedCombatSignalRef.current === combat.result.animationSignal),
      saving: rivalSync.dirty || shared.isPublishing() || Boolean(document.querySelector('.tournament-match:not([data-phase="finished"])')),
      adminOpen: adminGateOpen || Boolean(adminCheckRef.current),
    }) && !promotions.length && !fighterRename &&
      (account.user || guestFighterSaved(fighter.id)) ? {
      view: section, userId: account.user?.id ?? null, accountVersion: account.queue?.version,
      fighterId: fighter.id, combat, training: trainingSession,
    } : null;
  });
  useEffect(() => watchReleases(window, release, () => safeGame.current(), setUpdatePending, (hold, pausedMs) => {
    // A cancelled navigation must return the same time to the current match.
    if (!hold) setCombat(current => current.phase === 'ordering'
      ? { ...current, orderDeadline: current.orderDeadline + pausedMs } : current);
    setSwitching(hold);
  }), []);
  const updateMessage = view === 'admin' ? 'Update ready. It will load automatically when you leave Admin.'
    : view === 'tournament' ? 'Update ready. It will load after your match.'
    : combat.active ? 'Update ready. Your match will resume automatically.'
    : null;
  return (
    <div className={`app-shell jq-game view-${view}`} inert={switching}>
      <div className="energy-field" aria-hidden="true" />
      {notice && <div className={`app-feedback ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"} aria-live={notice.tone === "error" ? "assertive" : "polite"}>
        <span>{notice.message}</span><button aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={16} /></button>
      </div>}
      <Header
        account={account}
        fighterRename={fighterRename}
        clearRename={() => setFighterRename(null)}
        fighter={fighter}
        fighters={roster}
        selectFighter={selectFighter}
        beltStatus={beltStatus}
        musicOn={musicOn}
        musicWaiting={musicOn && musicWaiting}
        toggleMusic={() => {
          if (musicOn && musicWaiting) {
            musicEngine().resumeIfPaused();
            return;
          }
          if (!musicOn && musicTrackKind(activeMusicTrack) !== "hosted") musicEngine().prime();
          setFailedMusicKey(null);
          saveMusicSettings({ enabled: !musicOn });
        }}
        musicTracks={playerMusicTracks}
        hasSoundtrack={hasSoundtrack}
        selectedTrackId={music.mode === "soundtrack" ? SOUNDTRACK_ID : activeMusicTrack?.id}
        playingTitle={activeMusicTrack?.title}
        selectMusicTrack={selectMusicTrack}
        keepChosenSong={keepChosenSong}
        setKeepChosenSong={setKeepChosenSong}
        openAdmin={openAdmin}
      />

      <BottomNav view={view} setView={setView} />

      <main>
        <div className={`save-status ${saveStatus.ok === false ? "error" : ""}`}>
          {fromInsights && (
            <button type="button" className="training-insights-back" onClick={() => setView("progress")}>
              <ArrowLeft size={16} aria-hidden="true" />Back to Insights
            </button>
          )}
          {account.enabled && <OnlinePlayers account={account} />}
          <ActivityPrivacy Modal={Modal} />
          {view === "combat" && combat.active && !matchConflict && (
            <button type="button" className="save-retry end-match" onClick={endMatch}>End match</button>
          )}
          {view === "combat" && adminButton}
          {matchSaveFailed && <strong role="alert">Match could not be saved on this device.</strong>}
          {updatePending && updateMessage && <span role="status">{updateMessage}</span>}
          {(view !== "admin" || !saveStatus.ok) && <span className="progress-save" role="status" title={saveStatus.message}>{saveStatus.message}</span>}
          {saveStatus.ok === false && (
            <button className="save-retry" type="button" onClick={() => {
              if (account.user) return account.retry().catch(error => notify(error.message, 'error'));
              const status = saveState(store, nameFilter);
              previousStorageOkRef.current = status.ok;
              setLocalStatus(status);
              notify(status.message, status.ok ? "success" : "error");
            }}>
              <RotateCcw size={13} aria-hidden="true" />
              {matchConflict ? 'Continue here' : 'Retry save'}
            </button>
          )}
        </div>
        {view === "dashboard" && (
          <Dashboard
            account={account}
            settingsVersion={shared.snapshot?.version}
            fighter={fighter}
            fighters={roster}
            beltStatus={beltStatus}
            trainingTotals={trainingTotals}
            arenaMoveCount={shared.snapshot ? unlockedMoves.length : "—"}
            trainingMoves={trainingMoves}
            selectFighter={selectFighter}
            createNewFighter={createNewFighter}
            deleteFighter={deleteFighter}
            setView={setView}
            setSelectedMoveId={setSelectedMoveId}
            startCombat={startCombat}
            matchActive={combat.active}
          />
        )}

        {view === "profile" && (
          <ProfileBuilder
            nameFilter={nameFilter}
            signedIn={Boolean(account.user)}
            renameFighter={renameFighter}
            fighter={fighter}
            beltStatus={beltStatus}
            updateFighter={updateFighter}
            createNewFighter={createNewFighter}
            canCreate={roster.length < MAX_FIGHTERS}
            reservedName={!account.user && roster.length > MAX_FIGHTERS && isOnlyGus(fighter, roster)}
            resetProgress={resetProgress}
            saveStatus={saveStatus}
          />
        )}

        {!shared.snapshot && ['training', 'combat', 'progress'].includes(view) && (
          <section className="panel" role="status">
            {shared.error ? <>Move settings are unavailable. <button className="secondary-button" onClick={shared.refresh}>Retry</button></> : 'Loading moves…'}
          </section>
        )}
        {trainingLink && shared.snapshot && !linkedMove ? (
          <section className="panel" role="status">
            <p>This demonstration is no longer available in Training.</p>
            <a className="training-definitions-link" href="#definitions">Back to Definitions</a>
          </section>
        ) : view === "training" && shared.snapshot && !selectedMove && (
          <section className="panel training-sidebar">
            <h1>Skill Development</h1>
            <p>No drills are available right now.</p>
          </section>
        )}
        {view === "training" && (!trainingLink || linkedMove) && selectedMove && trainingSession?.moveId === selectedMove.id && (
          <Training
            key={fighter.id}
            celebrating={promotions.length > 0}
            onTrainingComplete={completeTrainingVideo}
            fromDefinitions={trainingLink}
            fromInsights={fromInsights}
            trainingBelts={trainingBelts}
            arenaEnabled={selectedInArena}
            fighter={fighter}
            opponent={selectedOpponent}
            beltStatus={beltStatus}
            selectedBelt={selectedBelt}
            setSelectedBelt={setSelectedBelt}
            beltMoves={beltMoves}
            selectedMove={selectedMove}
            setSelectedMoveId={setSelectedMoveId}
            trainingOrder={trainingOrder}
            setTrainingOrder={setTrainingOrder}
            runTrainingTest={runTrainingTest}
            trainingResult={trainingResult}
          />
        )}

        {view === "tournament" && (
          <TournamentPage key={account.generation} account={account} fighter={fighter} beltStatus={beltStatus} shared={shared} />
        )}
        {view === "combat" && matchConflict && (
          <section className="panel" role="status">
            <h2>Your match is paused</h2>
            Another device saved newer progress. Choose Continue here to load it on this device.
          </section>
        )}
        {view === "combat" && !matchConflict && shared.snapshot && (
          <CombatArena
            fighter={fighter}
            beltStatus={beltStatus}
            combat={displayCombat}
            setCombat={setCombat}
            announcer={announcer}
            arenaMode={arenaMode}
            arenaSeconds={shared.arenaSeconds}
            speedEnabled={outcome.algorithm.submissionSpeed > 0}
            defenseScore={defendPositionScore(fighter, beltStatus.belt, outcome)}
            takedownVsStrikePercent={outcome.algorithm.takedownVsStrikePercent ?? matchupDefaults.takedownVsStrikePercent}
            leaderboardWeights={shared.leaderboardWeights}
            onModeChange={mode => setCombat(current => ({
              ...current, arenaMode: mode, publishedMode: shared.defaultArenaMode,
            }))}
            npcs={opponents}
            promotion={combat.awards?.length > 0 && (
              <RankCelebration fighter={fighter} rank={combat.awards[0]} announcer={announcer}
                onClose={() => setCombat(current => ({ ...current, awards: current.awards.slice(1) }))} />
            )}
            onOpponentChange={id => setStore(current => ({ ...current, selectedOpponentId: id }))}
            unlockedMoves={unlockedMoves}
            fittingRoutes={fittingRoutes}
            canStartMatch={canStartMatch}
            arenaTrainingMoves={arenaMoves.filter(move => isMoveVisible(availability, move, 'training'))}
            chooseCombatMove={chooseCombatMove}
            resolveCombatTurn={resolveCombatTurn}
            startCombat={startCombat}
            notify={notify}
            onTrain={id => {
              if (id) setSelectedMoveId(id);
              setView("training");
            }}
            onStanceChange={(stance) => updateFighter({ stance })}
          />
        )}

        {view === "grappling" && (
          <GrapplingLab
            showDefinitions={page === "definitions"}
            demoId={demoId}
            onBrowse={() => setView('grappling')}
            trainingMoves={trainingMoves}
            glossaryVisit={glossaryVisit}
            fighter={fighter}
            opponent={displayCombat.npc}
            beltStatus={beltStatus}
          />
        )}

        {view === "progress" && shared.snapshot && (
          <ProgressLab
            token={account.token}
            fighter={fighter}
            beltStatus={beltStatus}
            insightsMoves={insightsMoves}
            trainingMoves={trainingMoves}
            algorithm={outcome.algorithm}
            visit={insightsVisit}
            onTrain={origin => {
              insightsVisit.current = origin;
              setSelectedMoveId(origin.moveId);
              setView("insights-training");
            }}
          />
        )}

        {view === "admin" && adminAuthed && (
          <AdminPanel
            fighter={fighter}
            belt={beltStatus.belt}
            rivalSync={rivalSync}
            expired={adminExpired}
            reopen={openAdmin}
            accountToken={account.enabled ? adminToken : null}
            onExpired={() => setAdminExpired(true)}
            shared={shared}
            setView={setView}
          />
        )}
      </main>

      {view !== "combat" && adminButton}

      {promotions.length > 0 && (
        <RankCelebration fighter={fighter} rank={promotions[0]} announcer={announcer}
          onClose={() => setPromotions(queue => queue.slice(1))} />
      )}

      {adminGateOpen && (
        <Modal title="Admin Access" onClose={closeAdminGate}>
          <form className="gate-form" onSubmit={submitAdminCode}>
            <label htmlFor="admin-code">Access code</label>
            <input
              id="admin-code"
              autoFocus
              value={adminCode}
              onChange={(event) => updateAdminCode(event.target.value)}
              aria-invalid={adminCheckStatus === "rejected"}
              aria-describedby={adminCheckStatus === "rejected" ? "admin-code-error" : undefined}
              placeholder="Enter code"
              type="password"
            />
            <button className="primary-button" type="submit" aria-disabled={adminCheckStatus === "checking"}>
              <Shield size={18} />
              {adminCheckStatus === "checking" ? "Checking…" : "Open Admin"}
            </button>
            {adminCheckStatus === "unavailable" && <p className="form-error" role="alert">Unable to check the code. Please try again shortly.</p>}
            {adminCheckStatus === "rejected" && (
              <p id="admin-code-error" className="form-error" role="alert">Code not accepted.</p>
            )}
          </form>
        </Modal>
      )}
    </div>
  );
}

function Header({
  account,
  fighterRename,
  clearRename,
  fighter,
  fighters,
  selectFighter,
  beltStatus,
  musicOn,
  musicWaiting,
  toggleMusic,
  musicTracks,
  hasSoundtrack,
  selectedTrackId,
  playingTitle,
  selectMusicTrack,
  keepChosenSong,
  setKeepChosenSong,
  openAdmin,
}) {
  const [trackMenuOpen, setTrackMenuOpen] = useState(false);
  const trackSelectRef = useRef(null);
  const trackTriggerRef = useRef(null);

  // Closing the menu takes its buttons off the page. If keyboard focus is on one of them
  // (or on the trigger), put it on the trigger first, so it is not dropped onto the page.
  const closeTrackMenu = useCallback(() => {
    if (trackSelectRef.current?.contains(document.activeElement)) {
      trackTriggerRef.current?.focus({ preventScroll: true });
    }
    setTrackMenuOpen(false);
  }, []);

  // Escape and a press outside close the menu. The listeners exist only while it is open.
  useEffect(() => {
    if (!trackMenuOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") closeTrackMenu();
    };
    // A press on the trigger or inside the menu is left to their own click handlers, so the
    // trigger still closes the menu once instead of closing here and reopening on click.
    // An outside press only closes: focus goes wherever that press puts it.
    const closeOnOutsidePress = (event) => {
      if (trackSelectRef.current?.contains(event.target)) return;
      setTrackMenuOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    // Capture phase, so the press is seen even if something under it stops it from bubbling.
    document.addEventListener("pointerdown", closeOnOutsidePress, true);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOnOutsidePress, true);
    };
  }, [trackMenuOpen, closeTrackMenu]);

  return (
    <header className="topbar">
      <button className="brand-lockup" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} aria-label="JiuQuest, scroll to top">
        <span className="brand-sigil" aria-hidden="true" />
        <span>Jiu<span className="brand-accent">Quest</span></span>
      </button>
      <RosterPicker fighters={fighters} selected={fighter} onChange={selectFighter}>
        <span id="active-fighter-summary">
          <strong>{fighter.name}</strong>
          <small className="active-rank" title={rankLabel(beltStatus)}>
            <span className={beltStatus.stripes ? 'rank-belt-name' : 'rank-text'}>
              {beltLabels[beltStatus.belt]}{beltStatus.stripes > 0 && ' · '}
            </span>
            <span className="rank-belt-mark" aria-hidden="true" style={{ "--belt-color": beltColors[beltStatus.belt] }}>
              {Array.from({ length: beltStatus.stripes }, (_, index) => <i key={index} />)}
            </span>
            <span className="rank-text">{stripeLabel(beltStatus.stripes)}</span>
          </small>
        </span>
      </RosterPicker>
      {account.enabled && <PlayerAccount account={account} Modal={Modal}
        fighterRename={fighterRename} clearRename={clearRename} />}
      <button disabled={!musicTracks.length} className={`music-toggle ${musicOn ? "active" : ""}`} aria-label={musicWaiting ? "Play music" : musicOn ? "Turn music off" : "Turn music on"} aria-pressed={musicOn} onClick={toggleMusic}>
        {musicWaiting ? <Play size={19} /> : <Music size={19} />}
        <span>{musicWaiting ? "Play music" : "Music"}</span>
        {!musicWaiting && <span className="toggle-dot" />}
        <Volume2 size={17} />
      </button>
      {musicTracks.length ? (
        <div ref={trackSelectRef} className={`player-track-select ${trackMenuOpen ? "open" : ""}`}>
          <button ref={trackTriggerRef} type="button" className="player-track-trigger" aria-expanded={trackMenuOpen} aria-haspopup="true" onClick={() => setTrackMenuOpen((open) => !open)}>
            <Headphones size={16} />
            <span>{playingTitle ?? "Select Track"}</span>
            <ChevronDown size={16} />
          </button>
          {trackMenuOpen ? (
            <div className="player-track-menu">
              <small>Player Music Library</small>
              {hasSoundtrack ? (
                <button
                  type="button"
                  className={selectedTrackId === SOUNDTRACK_ID ? "active" : ""}
                  aria-pressed={selectedTrackId === SOUNDTRACK_ID}
                  onClick={() => {
                    selectMusicTrack(SOUNDTRACK_ID);
                    closeTrackMenu();
                  }}
                >
                  <span>{SOUNDTRACK_TITLE}</span>
                  <em>A song for each page</em>
                </button>
              ) : null}
              {musicTracks.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  className={track.id === selectedTrackId ? "active" : ""}
                  aria-pressed={track.id === selectedTrackId}
                  onClick={() => {
                    selectMusicTrack(track.id);
                    closeTrackMenu();
                  }}
                >
                  <span>{track.title}</span>
                  <em>{track.mood}</em>
                </button>
              ))}
              {hasSoundtrack ? (
                <label className="player-track-keep">
                  <input type="checkbox" checked={keepChosenSong} onChange={(event) => setKeepChosenSong(event.target.checked)} />
                  <span>Keep my song on every page</span>
                  <em>{keepChosenSong ? "A song you pick plays everywhere." : "A song you pick plays until you change pages."}</em>
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <button className="ghost-button top-admin" onClick={openAdmin}>
        <Settings size={18} />
        Admin
      </button>
    </header>
  );
}

function Dashboard({
  account,
  settingsVersion,
  fighter,
  fighters,
  beltStatus,
  trainingTotals,
  arenaMoveCount,
  trainingMoves,
  selectFighter,
  createNewFighter,
  deleteFighter,
  setView,
  setSelectedMoveId,
  startCombat,
  matchActive,
}) {
  const [standings, setStandings] = useState([]);
  const record = matchRecord(fighter, standings);
  const featured = ["take-the-back-mount", "rear-naked-choke", "guillotine-choke", "double-leg-takedown"];
  const featuredMoves = featured.map(id => trainingMoves.find(move => move.id === id)).filter(Boolean).slice(0, 3);

  return (
    <section className="dashboard-grid">
      <aside className="fighter-rail panel">
        <h2>Roster</h2>
        <div className="fighter-slots">
          {fighters.map((item) => (
            <div className="fighter-slot-wrap" key={item.id}>
              <button
                type="button"
                className={`fighter-slot ${item.id === fighter.id ? "selected" : ""}`}
                aria-pressed={item.id === fighter.id}
                onClick={() => selectFighter(item.id)}
              >
                <MiniPortrait fighter={item} beltStatus={getBeltStatus(item)} />
                <span>
                  <strong>{item.name}</strong>
                  <RosterRank rank={getBeltStatus(item)} />
                </span>
                {item.id === fighter.id ? <Check size={18} /> : null}
              </button>
              {!isOnlyGus(item, fighters) ? (
                <button type="button" className="slot-delete" aria-label={`Delete ${item.name}`} onClick={() => deleteFighter(item.id)}>
                  <Trash2 size={15} />
                </button>
              ) : null}
            </div>
          ))}
          {fighters.length < MAX_FIGHTERS && (
            <button className="fighter-slot create" onClick={createNewFighter}>
              <span className="plus-box">
                <Plus size={30} />
              </span>
              <span>
                <strong>New Fighter</strong>
                <small>{MAX_FIGHTERS - fighters.length} slot{MAX_FIGHTERS - fighters.length === 1 ? "" : "s"} open</small>
              </span>
            </button>
          )}
        </div>
        <button className="primary-button full" onClick={createNewFighter} disabled={fighters.length >= MAX_FIGHTERS}>
          <BadgePlus size={18} />
          New Fighter
        </button>
        <button className="secondary-button full" onClick={() => setView("profile")}>
          <User size={18} />
          Manage Profile
        </button>
      </aside>

      <section className="dashboard-center">
        <div
          className="hero-stage has-athlete"
          style={{ "--athlete-aura": auraColors[fighter.aura] ?? "#8a5cff" }}
        >
          <div className="dojo-backdrop" />
          <div className="hero-athlete" aria-hidden="true">
            <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} handsOnHips />
          </div>
          <div className="hero-content">
            <span className="dashboard-kicker">
              {account.user?.username ? <bdi>{account.user.username}</bdi> : 'JiuQuest Platform'}
            </span>
            <h1>JIUQUEST <span>JIU-JITSU</span></h1>
            <p>
              Manage fighters, structure skill development, and bring tested techniques into scenario-based rounds.
            </p>
            <div className="hero-metrics">
              <span>
                <small>Clean reps</small>
                <em>{trainingTotals.attempts}</em>
              </span>
              <span>
                <small>Academy moves</small>
                <em>{arenaMoveCount}</em>
              </span>
              <span>
                <small>{stripeLabel(beltStatus.stripes) || "Rank path"}</small>
                <em>{beltLabels[beltStatus.belt]}</em>
              </span>
            </div>
          </div>
        </div>
        {account.enabled && <Leaderboard key={account.profileRevision} token={account.token} fighters={fighters} onRoster={setStandings}
          username={account.user?.username} syncStatus={account.queue?.version} version={settingsVersion} />}
      </section>

      <aside className="quest-rail">
        <div className="rank-card panel">
          <Belt belt={beltStatus.belt} stripes={beltStatus.stripes} />
          <div>
            <h2>{rankLabel(beltStatus)}</h2>
            <RankProgress status={beltStatus} />
          </div>
        </div>

        <div className="panel quest-list">
          <h2>Technique Pipeline</h2>
          {!featuredMoves.length && <p>No featured techniques available.</p>}
          {featuredMoves.map((move) => (
            <button
              type="button"
              className="quest-row"
              data-category={move.category}
              key={move.id}
              onClick={() => {
                setSelectedMoveId(move.id);
                setView("training");
              }}
            >
              <TechniqueThumbnail move={move} fighter={fighter} />
              <span>
                <strong>{move.name}</strong>
                <small>{move.startingPosition ?? move.lesson}</small>
                <span className="sr-only">{move.category}</span>
                <ProgressBar value={((fighter.progress?.[move.id] ?? 0) / 50) * 100} mini />
              </span>
              <span className="xp-chip">XP</span>
            </button>
          ))}
          <button className="secondary-button full" onClick={() => setView("training")}>
            Open Training
            <ChevronRight size={18} />
          </button>
        </div>

        <div className="panel combat-card">
          <h2>Scenario Readiness</h2>
          <ArenaFaceoff />
          <button
            className="danger-button full"
            onClick={() => {
              if (!matchActive) startCombat();
              setView("combat");
            }}
          >
            <Swords size={20} />
            Open Academy
          </button>
        </div>

        <div className="stats-strip">
          <Stat icon={Dumbbell} label="Clean Reps" value={trainingTotals.attempts} className="stat-in-hero" />
          <Stat icon={BookOpen} label="Academy moves" value={arenaMoveCount} className="stat-in-hero" />
          <Stat icon={Trophy} label="Wins" value={record.wins} />
        </div>
      </aside>
    </section>
  );
}

// Keep unfinished text out of the roster, cloud sync and Academy announcements.
function FighterNameInput({ name, onSave, readOnly, maxLength, nameFilter, signedIn = false, rival = false }) {
  const errorId = useId();
  const [draft, setDraft] = useState(null);
  const value = signedIn && draft !== null ? draft.trim() : draft;
  const error = value === null ? (rival && nameFilter.containsProfanity(name) ? fighterNameError : null)
    : nameFilter.containsProfanity(value) ? fighterNameError
    : signedIn && !usernamePattern.test(value) ? usernameHint : null;
  return <>
    <input aria-label="Name" value={draft ?? name} readOnly={readOnly} maxLength={maxLength}
      aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
      autoCapitalize={signedIn ? 'none' : undefined}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') setDraft(null);
        if (event.key === 'Enter' && !error) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        // Invalid rival names stay in the unsaved editor for correction.
        // Roster validation blocks publishing them to the Academy.
        if (value !== null && (!error || rival) && value !== name) onSave(value);
        setDraft(null);
      }} />
    {error && <small className="form-error" role="alert" id={errorId}>{error}</small>}
  </>;
}

function ProfileBuilder({ fighter, nameFilter, signedIn, renameFighter, beltStatus, updateFighter, createNewFighter, canCreate, reservedName, resetProgress, saveStatus }) {
  const face = athleteFace(fighter.athleteFace);
  const giPreview = !face.portrait || face.front;
  return (
    <section className="profile-grid">
      <div className="profile-stage panel">
        <ProfileOrbit key={fighter.id} fighter={fighter} beltStatus={beltStatus} auraColor={auraColors[fighter.aura]} />
        <div className="profile-rank">
          <Belt belt={beltStatus.belt} stripes={beltStatus.stripes} />
          <div>
            <h1>{fighter.name || "Unnamed Fighter"}</h1>
            <p>{fighter.country} - {fighter.stance}</p>
          </div>
          <div className="profile-art-tags">
            <span>{rankLabel(beltStatus)}</span>
          </div>
        </div>
      </div>

      <div className="builder-panel panel">
        <div className="section-heading">
          <span>
            <h1>Fighter Creator</h1>
            <p>Build the avatar that carries your belt, stripes, and unlocked technique loadout.</p>
          </span>
          <button className="secondary-button" onClick={createNewFighter} disabled={!canCreate}>
            <Plus size={18} />
            New Slot
          </button>
        </div>

        <div className="form-grid athlete-form">
          <Field label="Name">
            <FighterNameInput key={fighter.id} nameFilter={nameFilter} name={fighter.name} readOnly={reservedName}
              signedIn={signedIn} maxLength={signedIn ? 24 : 28} onSave={renameFighter} />
            {signedIn && <small>Changing this name also changes your sign-in username. Confirm with your current password.</small>}
            {reservedName && <small>This extra slot is reserved for Gus. Free a roster slot to rename him.</small>}
          </Field>
          <Field label="Country">
            <select value={fighter.country} onChange={(event) => updateFighter({ country: event.target.value })}>
              {customizationOptions.countries.map((country) => (
                <option key={country}>{country}</option>
              ))}
            </select>
          </Field>
        </div>

        <AthleteHeadPicker fighter={fighter} belt={beltStatus.belt} onChange={updateFighter} startCollapsed />
        <AthleteSkinPicker fighter={fighter} onChange={updateFighter} />

        <div className="gi-and-stance">
          <div className={giPreview ? "gi-colors with-athlete" : "gi-colors"}>
            {giPreview && <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} className="gi-colors-athlete" label="Gi color preview" handsOnHips />}
            <Swatches label="Gi Jacket" value={fighter.giTop} options={customizationOptions.giColors} onChange={(giTop) => updateFighter({ giTop })} />
            <Swatches label="Gi Pants" value={fighter.giPants} options={customizationOptions.giColors} onChange={(giPants) => updateFighter({ giPants })} />
          </div>
          <Field label="Fighting Stance">
            <StancePicker value={fighter.stance} rank={beltStatus} fighter={fighter} onChange={(stance) => updateFighter({ stance })} />
          </Field>
        </div>

        <div className="form-grid compact">
          <Field label="Aura">
            <select value={fighter.aura} onChange={(event) => updateFighter({ aura: event.target.value })}>
              {customizationOptions.auras.map((aura) => (
                <option key={aura}>{aura}</option>
              ))}
            </select>
          </Field>
          <Field label="Patch Emblem">
            <ImageSelect
              value={fighter.emblem ?? "lion"}
              options={customizationOptions.emblems}
              onChange={(emblem) => updateFighter({ emblem })}
              getImage={(emblem) => emblemAssets[emblem] ?? emblemAssets.triangle}
              getLabel={titleCase}
              getMeta={(emblem) => (emblem === "none" ? "No patch emblem" : `${titleCase(emblem)} patch`)}
              compact
            />
          </Field>
        </div>

        <div className="button-row">
          <span className={`save-indicator ${saveStatus.ok === false ? 'form-error' : ''}`} role="status">
            <Save size={18} />
            {saveStatus.message}
          </span>
          <button className="secondary-button" onClick={resetProgress}>
            <RotateCcw size={18} />
            Clear Progress
          </button>
        </div>
      </div>
    </section>
  );
}

function TrainingFilter({ icon: Icon, label, count, description, active, onToggle }) {
  const countId = useId();
  return (
    <button type="button" className="training-filter" aria-pressed={active} aria-controls="training-lessons"
      aria-label={label} aria-describedby={countId} title={label} onClick={onToggle}>
      <Icon size={16} aria-hidden="true" />
      <span className="training-filter-label">{label}</span>
      <span id={countId} aria-live="polite" aria-atomic="true">
        <span className="training-filter-count">{count}</span>
        <span className="sr-only"> {description}</span>
      </span>
    </button>
  );
}

function Training({
  celebrating,
  onTrainingComplete,
  fromDefinitions,
  fromInsights,
  trainingBelts,
  arenaEnabled,
  fighter,
  opponent,
  beltStatus,
  selectedBelt,
  setSelectedBelt,
  beltMoves,
  selectedMove,
  setSelectedMoveId,
  trainingOrder,
  setTrainingOrder,
  runTrainingTest,
  trainingResult,
}) {
  const backToDefinitions = useRef(null);
  const lessonHeading = useRef(null);
  const currentLesson = useRef(null);
  const [browsing, setBrowsing] = useState(false);
  const [unwatchedOnly, setUnwatchedOnly] = useState(false);
  const [belowFiveOnly, setBelowFiveOnly] = useState(false);
  const [testFocused, setTestFocused] = useState(false);
  const [reminderFor, setReminderFor] = useState(null);
  const [trainingReplay, setTrainingReplay] = useState(null);
  const [retry, setRetry] = useState(0);
  const stageRef = useRef(null);
  const stepsPanel = useRef(null);

  // Filter the list without interrupting the open lesson when a player finishes a video or rep.
  const isUnwatched = move => needsTechniqueVideo(fighter, move);
  const belowFive = move => (fighter.progress?.[move.id] ?? 0) < 5;
  const matchesFilters = move => (!unwatchedOnly || isUnwatched(move)) && (!belowFiveOnly || belowFive(move));
  const listedMoves = beltMoves.filter(matchesFilters);
  const unwatchedCount = beltMoves.filter(isUnwatched).length;
  const belowFiveCount = beltMoves.filter(belowFive).length;
  useEffect(() => {
    setTestFocused(false);
    setReminderFor(null);
    setTrainingReplay(null);
    if (stepsPanel.current) stepsPanel.current.scrollTop = 0;
    if (fromDefinitions || fromInsights) {
      const target = fromDefinitions ? backToDefinitions : lessonHeading;
      target.current?.focus({ preventScroll: true });
    }
  }, [fromDefinitions, fromInsights, selectedMove.id]);

  useEffect(() => {
    // Center the active lesson inside its list without moving the page.
    const row = currentLesson.current;
    const list = row?.closest('.move-list');
    if (!list) return;
    const observer = new ResizeObserver(() => {
      const item = row.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      list.scrollLeft += item.left - bounds.left - (list.clientWidth - item.width) / 2;
      list.scrollTop += item.top - bounds.top - (list.clientHeight - item.height) / 2;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [selectedMove.id, browsing, unwatchedOnly, belowFiveOnly, listedMoves.length]);

  const selectedProgress = fighter.progress?.[selectedMove.id] ?? 0;
  const needsVideo = needsTechniqueVideo(fighter, selectedMove);
  const watchToUnlock = arenaEnabled && selectedProgress >= 5 && needsVideo;
  const reminderOpen = watchToUnlock && reminderFor === selectedMove.id && !celebrating;
  const repsLeft = `${5 - selectedProgress} rep${selectedProgress === 4 ? '' : 's'}`;
  const lockedFullPath = selectedMove.belt !== "blue" && selectedMove.preview;
  const trainingPosition = createArenaState(selectedMove.starts[0]);
  const techniqueGroups = listedMoves.length ? groupTechniques(listedMoves, blueBeltPositionGroups) : [];
  const [renderer, setRenderer] = useState(() => resolveCombatRenderer(window.location.href, { development: import.meta.env.DEV }));
  const illustrated = usesIllustrations(window.location.search);
  const clipMoveId = unrealClipMoveId(selectedMove.id);
  const trainingClip = !illustrated && clipMoveId === legHookTakedownTrainingClip.moveId ? legHookTakedownTrainingClip : undefined;
  // The clip id whose clip gave way to the stage's own picture because none of
  // its views could play. The heading then follows that picture. Opening
  // another technique forgets it, so coming back tries the clip again.
  const [clipGaveWay, setClipGaveWay] = useState(null);
  useEffect(() => { setClipGaveWay(null); }, [clipMoveId]);
  const progressLabel = !arenaEnabled ? "Training only · Hidden in Academy"
    : isMoveUnlocked(fighter, selectedMove) ? "Academy unlocked"
    : watchToUnlock ? (clipGaveWay === clipMoveId ? "Retry video" : "Watch to unlock")
    : needsVideo ? `${repsLeft} + full video`
    : hasRotoEdgeAnimation(selectedMove) ? `Video ✓ · ${repsLeft} left`
    : `${repsLeft} to unlock`;
  const watchNow = () => {
    setReminderFor(null);
    setTestFocused(false);
    setBrowsing(false);
    if (clipGaveWay === clipMoveId) {
      setClipGaveWay(null);
      setRetry(value => value + 1);
    }
    setTrainingReplay(previous => ({ id: selectedMove.id, count: (previous?.count ?? 0) + 1 }));
    requestAnimationFrame(() => {
      const player = stageRef.current?.querySelector('.training-animation-card');
      player?.scrollIntoView({ block: 'center', behavior: 'instant' });
      player?.querySelector('.unreal-clip-play')?.focus({ preventScroll: true });
    });
  };
  const perform = event => {
    const next = runTrainingTest(event);
    if (next === 5 && arenaEnabled && needsVideo) {
      event.currentTarget.focus({ preventScroll: true });
      setReminderFor(selectedMove.id);
    }
  };
  const movementPreview = illustrated
    ? clipGaveWay !== clipMoveId && gameplayClipViews(clipMoveId).length > 0
    : techniqueMoves({ engine: renderer, moveId: resolveUnityMove(selectedMove.id), clipMoveId: clipGaveWay === clipMoveId ? null : clipMoveId, trainingClip, search: window.location.search, views: gameplayClipViews });
  // The Straight Arm Lock plays its film of the whole technique (src/unreal/gameplayClips.js).
  const showingFilm = movementPreview && clipMoveId === STRAIGHT_ARM_LOCK_CLIP_ID;
  const showingStudy = movementPreview && !showingFilm && gameplayClipViews(clipMoveId)[0]?.kind === 'film'
    && chooseTechniquePicture({ clipMoveId, engine: renderer, search: window.location.search, views: gameplayClipViews }).kind === 'clip';


  return (
    <section className={fromDefinitions || fromInsights ? "training-grid linked-training" : "training-grid"} data-test-focused={testFocused}>
      <div className="panel training-sidebar" data-browsing={browsing}>
        <h1>Skill Development</h1>
        <p>Earn five clean reps and watch the full video once to unlock a move in the Academy. Efficiency increases up to 50 reps.</p>
        <div className="belt-tabs" role="group" aria-label="Belt">
          {trainingBelts.map((belt) => (
            <button key={belt} type="button" className={selectedBelt === belt ? "active" : ""} aria-pressed={selectedBelt === belt} data-belt={belt} onClick={() => selectedBelt !== belt && setSelectedBelt(belt, matchesFilters)}>
              <span style={{ background: beltColors[belt] }} />
              {beltLabels[belt]}
            </button>
          ))}
        </div>
        <div className="training-filters" role="group" aria-label="Technique filters">
          <TrainingFilter icon={Funnel} label="Unwatched only" count={unwatchedCount}
            description={`unwatched ${unwatchedCount === 1 ? 'video' : 'videos'} for ${beltLabels[selectedBelt]}`}
            active={unwatchedOnly} onToggle={() => setUnwatchedOnly(active => !active)} />
          <TrainingFilter icon={Dumbbell} label="Below 5 reps" count={belowFiveCount}
            description={`${belowFiveCount === 1 ? 'technique' : 'techniques'} below five clean reps for ${beltLabels[selectedBelt]}`}
            active={belowFiveOnly} onToggle={() => setBelowFiveOnly(active => !active)} />
        </div>
        <button type="button" className="training-picker" aria-expanded={browsing} aria-controls="training-lessons"
          aria-label={browsing ? 'Close technique list' : 'Browse all techniques'} onClick={() => setBrowsing(open => !open)}>
          <span>{beltLabels[selectedBelt]}</span>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
        <div className="move-list" id="training-lessons">
          {!listedMoves.length && (
            <div className="training-filter-empty">
              <span role="status">{unwatchedOnly && belowFiveOnly
                ? `No ${beltLabels[selectedBelt]} techniques match both filters.`
                : belowFiveOnly ? `Every ${beltLabels[selectedBelt]} technique has at least 5 clean reps.`
                : `No unwatched videos for ${beltLabels[selectedBelt]}.`}</span>
              <button type="button" aria-label="Show all techniques"
                onClick={() => { setUnwatchedOnly(false); setBelowFiveOnly(false); }}>Show all</button>
            </div>
          )}
          {techniqueGroups.map((group) => (
            <section className="technique-group" key={group.id} aria-label={group.label || 'Techniques'}>
              {group.label && <h2>{group.label}{" "}<small>{group.moves.length}</small></h2>}
              {group.moves.map((move) => {
            const count = fighter.progress?.[move.id] ?? 0;
            const learned = count >= 5;
            const watched = fighter.watchedTechniques.includes(move.id);
            return (
              <button
                key={move.id}
                ref={selectedMove.id === move.id ? currentLesson : null}
                type="button"
                className={`move-row ${selectedMove.id === move.id ? "selected" : ""}`}
                aria-pressed={selectedMove.id === move.id}
                data-category={move.category}
                onClick={() => { setBrowsing(false); setSelectedMoveId(move.id); }}
              >
                <TechniqueThumbnail move={move} fighter={fighter} />
                <span>
                  <strong>{move.name}</strong>
                  <small>{move.category} - {move.phase}</small>
                  <ProgressBar value={(count / 50) * 100} mini />
                </span>
                <span className="training-row-status">
                  {watched ? (
                    <span className="training-watch-mark" role="img" aria-label="Animation watched" title="Animation watched">
                      <Check size={14} strokeWidth={3.5} aria-hidden="true" />
                    </span>
                  ) : needsTechniqueVideo(fighter, move) && (
                    <span role="img" aria-label="Animation not watched" title="Watch the full animation">
                      <CirclePlay size={18} aria-hidden="true" />
                    </span>
                  )}
                  {move.preview
                    ? <><Lock size={15} aria-hidden="true" /><span className="sr-only">{learned ? "Learned" : "Locked"}</span></>
                    : <span className="rep-count">{Math.min(count, 5)}/5</span>}
                </span>
              </button>
            );
              })}
            </section>
          ))}
        </div>
      </div>

      <div ref={stageRef} className="panel technique-stage">
        {fromDefinitions && (
          <a ref={backToDefinitions} className="training-definitions-link" href="#definitions">
            <ArrowLeft size={16} aria-hidden="true" />Back to Definitions
          </a>
        )}
        <div className="technique-head">
          <span>
            <small>{selectedMove.startingPosition ?? selectedMove.lesson}</small>
            <h1 ref={lessonHeading} tabIndex={fromInsights ? -1 : undefined}>{selectedMove.name}</h1>
          </span>
          <div className="progress-orb">
            <strong key={selectedProgress}>{selectedProgress}/50</strong>
            <small>clean reps</small>
          </div>
        </div>
        <TrainingPlayer
          title={selectedMove.name}
          heading={showingFilm ? (
            <span>
              <h3>Full technique</h3>
              <p>The whole technique from start to finish, from the mount to the arm lock. Follow the steps below as it plays.</p>
            </span>
          ) : showingStudy ? (
            <span>
              <h3>Full technique</h3>
              <p>Follow {fighter.name || 'your fighter'}. Slow down or drag the timeline to study each step.</p>
            </span>
          ) : (
            <span>
              <h3>{movementPreview ? 'Movement preview' : 'Position reference'}</h3>
              <p>{movementPreview ? 'Review the draft movement where a matching animation is available. Follow the technique steps for the required setup.' : 'Use the picture as a position guide. Follow the steps below for the exact setup and full sequence.'}</p>
            </span>
          )}
        >
          <GrapplingStage onRendererChange={setRenderer} fallbackLabel="Position reference" moveId={resolveUnityMove(selectedMove.id)} clipMoveId={clipMoveId} trainingClip={trainingClip} onClipUnavailable={setClipGaveWay} moveLabel={selectedMove.name} fighter={fighter} opponent={opponent} fighterBelt={beltStatus} compact
            key={retry} onTrainingComplete={needsVideo ? onTrainingComplete : undefined}
            trainingReplay={trainingReplay?.id === selectedMove.id ? trainingReplay.count : 0}
            trainingPaused={reminderOpen || celebrating}
            illustrated={illustrated}
            fallback={illustrated
              ? <IllustratedTechnique move={selectedMove} state={trainingPosition} fighter={fighter} opponent={opponent} fighterBelt={beltStatus} compact />
              : <TrainingPositionReference state={trainingPosition} fighter={fighter} opponent={opponent} fighterBelt={beltStatus} compact />} />
        </TrainingPlayer>
        <details ref={stepsPanel} className="technique-steps">
          <summary>
            <BookOpen size={18} aria-hidden="true" />
            <span className="show-steps">Show steps</span>
            <span className="hide-steps">Hide steps</span>
            <ChevronDown size={20} aria-hidden="true" />
          </summary>
          <div className="training-guide" tabIndex={0} role="region" aria-label="Technique steps">
            {selectedMove.description && <p className="training-description">{selectedMove.description}</p>}
            {selectedMove.scenario && <div className="scenario-box">
              <h3>Starting scenario</h3>
              <p>{selectedMove.scenario}</p>
            </div>}
            <div className="step-scroll">
              {selectedMove.steps.map((step, index) => (
                <div key={`${selectedMove.id}-${index}`} className="step-line">
                  <span>{selectedMove.stepDetails?.[index]?.labelRuns ? <RichText runs={selectedMove.stepDetails[index].labelRuns} /> : index + 1}</span>
                  <p><TechniqueStep move={selectedMove} step={step} /></p>
                </div>
              ))}
            </div>
          </div>
        </details>
        {lockedFullPath && (
          <div className="soon-banner">
            Purple, brown, and black belt full programs are coming soon. You can practice the preview moves here.
          </div>
        )}
      </div>

      <div className="panel test-panel">
        <div className="section-heading">
          <span>
            <h2>Proficiency Test</h2>
            <p>Arrange the steps in order.</p>
          </span>
          <button type="button" className="training-focus" onClick={() => setTestFocused(value => !value)}
            aria-label={testFocused ? 'Show player' : 'Expand test'} title={testFocused ? 'Show player' : 'Expand test'}>
            {testFocused ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
          </button>
        </div>
        <ProgressBar value={(selectedProgress / 5) * 100} label={progressLabel} onLabelClick={watchToUnlock ? watchNow : undefined} />
        <div className="order-stack" key={selectedMove.id} role="list" aria-label={`${selectedMove.name} step order`}>
          {trainingOrder.map((step, index) => (
            <div key={`${step}-${index}`} className="order-card" role="listitem">
              <span>{index + 1}</span>
              <p><TechniqueStep move={selectedMove} step={step} /></p>
              <div>
                <button type="button" disabled={index === 0} onClick={() => setTrainingOrder((list) => moveItem(list, index, index - 1))} aria-label={`Move step ${index + 1} up: ${step}`}>
                  <ArrowUp size={16} />
                </button>
                <button type="button" disabled={index === trainingOrder.length - 1} onClick={() => setTrainingOrder((list) => moveItem(list, index, index + 1))} aria-label={`Move step ${index + 1} down: ${step}`}>
                  <ArrowDown size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
        <button className="primary-button full" onClick={perform} disabled={selectedProgress >= 50}>
          <Activity size={18} />
          Perform Technique
        </button>
        <div className="result-live" role="status" aria-live="polite" aria-atomic="true">
          {trainingResult && (
            <div key={`${trainingResult.tone}-${selectedProgress}`} className={`result-card ${trainingResult.tone}`}>
              <strong>{trainingResult.title}</strong>
              <p>{trainingResult.message}</p>
            </div>
          )}
        </div>
        <div className="belt-mini">
          <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} className="mini-fighter" />
          <Belt belt={beltStatus.belt} stripes={beltStatus.stripes} />
        </div>
      </div>
      {reminderOpen && (
        <Modal title="One more step for the Academy" className="training-reminder" onClose={() => setReminderFor(null)}>
          <p>You earned five clean reps for <strong>{selectedMove.name}</strong>. Your reps are saved.</p>
          <p>Watch the full video once in Training before you can use this technique in the Academy.</p>
          <div className="training-reminder-actions">
            <button type="button" className="primary-button" autoFocus onClick={watchNow}>
              <Play size={16} aria-hidden="true" />Watch now
            </button>
            <button type="button" className="secondary-button" onClick={() => setReminderFor(null)}>Later</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function RankPortrait({ fighter, beltStatus }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <FighterProfileArt fighter={fighter} beltStatus={beltStatus} className="progress-profile-art" handsOnHips />;
  return (
    <div className="progress-profile-art rank-portrait unreal-athlete-stage"
      data-setting="indoor-dojo" style={{ '--studio': `url(${studioUrl})` }}>
      <img className="rank-wall" src={studioUrl} alt="" onError={() => setFailed(true)} />
      <div className="rank-mat" aria-hidden="true" />
      <div className="rank-athlete">
        <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} transparent handsOnHips />
      </div>
    </div>
  );
}

function promotionGoal(target) {
  return `Beat a ${beltLabels[target]} or higher to earn your ${beltLabels[target]}.`;
}

function RankProgress({ status }) {
  const { target, paths, nextThreshold } = status;
  if (!target) return <p>All belt paths complete.</p>;
  const { learned, total } = paths[target];
  if (!total) return <p>{beltLabels[target]} training opens when its first technique is released.</p>;
  let instruction;
  if (status.ready) {
    instruction = promotionGoal(target);
  } else if (total === 1) {
    instruction = `Learn the ${beltLabels[target]} move to earn all four stripes.`;
  } else {
    const remaining = nextThreshold - learned;
    const goal = Math.floor(nextThreshold * MAX_STRIPES / total);
    instruction = `${remaining} more ${remaining === 1 ? 'move' : 'moves'} to earn stripe\u00a0${goal}`;
  }
  return (
    <>
      <p>{instruction}</p>
      <ProgressBar value={100 * learned / total} label={`${learned}/${total} ${beltLabels[target]} Path`} />
    </>
  );
}

function ProgressLab({ token, fighter, beltStatus, insightsMoves, trainingMoves, algorithm, visit, onTrain }) {
  const { board, error } = useStandings({ token, enabled: Boolean(token) });
  const record = matchRecord(fighter, board?.roster);
  const { wins, losses } = record.tournament;
  const [saved] = useState(() => visit.current);
  const [selectedBelt, setSelectedBelt] = useState(saved?.selectedBelt ?? "all");
  const [detailsOpen, setDetailsOpen] = useState(saved?.detailsOpen ?? false);
  const catalog = useRef(null);
  const returnButton = useRef(null);
  useLayoutEffect(() => {
    const button = returnButton.current;
    // Keep the same technique in place even if new progress changed the rows above it.
    const top = button ? window.scrollY + button.getBoundingClientRect().top - saved.top : saved?.scrollY ?? 0;
    window.scrollTo({ top, behavior: "instant" });
    button?.focus({ preventScroll: true });
  }, [saved]);
  function selectBelt(belt) {
    setSelectedBelt(belt);
    // Scroll the new list, including when a single result becomes a full catalog.
    if (window.matchMedia("(max-width: 980px)").matches) {
      requestAnimationFrame(() => catalog.current?.scrollIntoView({ block: "start", behavior: "instant" }));
    }
  }
  const techniques = selectedBelt === "all" ? insightsMoves : insightsMoves.filter(move => move.belt === selectedBelt);
  const trainingIds = new Set(trainingMoves.map(move => move.id));
  const filterLabel = selectedBelt === "all" ? "All belts" : beltLabels[selectedBelt];
  const currentBeltIndex = BELTS.indexOf(beltStatus.belt);
  const progressLabel = (belt, index) => {
    if (index < currentBeltIndex) return "Complete";
    if (index === currentBeltIndex) {
      if (!beltStatus.target) return "Highest belt";
      if (!beltStatus.paths[beltStatus.target].total) return "Current belt";
      return `${beltStatus.stripes}/${MAX_STRIPES} stripes`;
    }
    const { learned, total } = beltStatus.paths[belt];
    if (!total) return "None released yet";
    return belt === beltStatus.target ? `${learned}/${total} learned` : `${learned}/${total} · Earn ${beltLabels[BELTS[index - 1]]} first`;
  };
  return (
    <section className="progress-grid" data-details-open={detailsOpen}>
      <div className="panel progress-hero">
        <RankPortrait fighter={fighter} beltStatus={beltStatus} />
        <div className="rank-details">
          <div className="rank-heading">
            <h1>{fighter.name}'s Rank Path</h1>
            <div className="profile-art-tags">
              <span>{fighter.country}</span>
              <span>{rankLabel(beltStatus)}</span>
            </div>
            <Belt belt={beltStatus.belt} stripes={beltStatus.stripes} />
          </div>
          <RankProgress status={beltStatus} />
          <button
            className="insights-details-toggle"
            type="button"
            aria-expanded={detailsOpen}
            aria-controls="insights-promotion insights-record"
            onClick={() => setDetailsOpen(open => !open)}
          >
            Rank &amp; match details <ChevronDown size={17} aria-hidden="true" />
          </button>
          <p id="insights-promotion">Learn each move with five clean reps. Earn stripes at 25%, 50%, 75% and 100%. After stripe four, beat the next belt or higher in a new Academy match to advance.</p>
        </div>
      </div>
      <div className="panel combat-bonus" id="insights-record">
        <div className="combat-heading">
          <h2>Combat Instinct</h2>
          {record.matches > 0 && <strong>{(record.wins / record.matches * 100).toFixed(1)}% win rate</strong>}
        </div>
        <div className="stats-strip">
          <Stat icon={Swords} label="Matches" value={record.matches} />
          <Stat icon={Trophy} label="Wins" value={record.wins} />
          <Stat icon={X} label="Losses" value={record.losses} />
        </div>
        {token && error && <p role="status">{board ? 'Showing the last available Tournament record.' : 'Tournament record unavailable. Showing Academy only.'}</p>}
        {wins + losses > 0 && <p>Includes Tournament · {wins} {wins === 1 ? 'win' : 'wins'} · {losses} {losses === 1 ? 'loss' : 'losses'}</p>}
        <ProgressBar
          value={fighter.matches / 10}
          label={`${Math.min(fighter.matches, 1000)}/1,000 matches · +${matchPoints(fighter.matches, algorithm).toFixed(2)} match pts`}
        />
        <p>Your first 1,000 Academy matches and every five clean reps add points before the Academy scales your score to 100.</p>
      </div>
      <div className="insights-catalog" ref={catalog}>
        <div className="panel belt-roadmap" role="group" aria-label="Filter techniques by belt">
          <button type="button" data-belt="all" aria-pressed={selectedBelt === "all"} onClick={() => selectBelt("all")}>
            <Layers size={20} aria-hidden="true" />
            <strong>All belts</strong>
          </button>
          {BELTS.map((belt, index) => (
            <button
              key={belt}
              type="button"
              data-belt={belt}
              aria-pressed={selectedBelt === belt}
              aria-current={belt === beltStatus.belt ? "step" : undefined}
              onClick={() => selectBelt(belt)}
            >
              <span style={{ background: beltColors[belt] }} />
              <strong>{beltLabels[belt]}{belt === beltStatus.belt && <em>Your rank</em>}</strong>
              <small>{progressLabel(belt, index)}</small>
            </button>
          ))}
        </div>
        <div className="panel progress-table">
          <div className="efficiency-heading">
            <h2>Technique Efficiency</h2>
            <span role="status">{filterLabel} · {techniques.length} {techniques.length === 1 ? "technique" : "techniques"}</span>
          </div>
          {!techniques.length && <p>{selectedBelt === "all"
            ? "No techniques are currently shown in Insights."
            : `No ${filterLabel} techniques are currently shown in Insights.`}</p>}
          {techniques.map((move) => {
            const count = fighter.progress?.[move.id] ?? 0;
            const bonus = trainingPoints(count, algorithm);
            const canTrain = trainingIds.has(move.id);
            return (
              <div key={move.id} className="progress-row" data-category={move.category} data-belt={move.belt}>
                <span>
                  {canTrain ? (
                    <button type="button" className="insights-train"
                      ref={saved?.moveId === move.id ? returnButton : null}
                      onClick={event => onTrain({
                        moveId: move.id, selectedBelt, detailsOpen, scrollY: window.scrollY,
                        top: event.currentTarget.getBoundingClientRect().top,
                      })}
                      aria-label={`Open ${move.name} in Training`}>
                      <strong>{move.name}</strong>
                      <ChevronRight size={15} aria-hidden="true" />
                    </button>
                  ) : <strong>{move.name}</strong>}
                  <small>
                    {beltLabels[move.belt]} · {move.category}
                    {!canTrain && " · Not in Training"}
                    {bonus > 0 && <span className="training-credit"> · +{Number(bonus.toFixed(2))} training pts</span>}
                  </small>
                </span>
                <ProgressBar value={(count / 50) * 100} label={`${count}/50`} />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function RivalSyncStatus({ sync }) {
  const messages = {
    loading: 'Loading Academy rivals…',
    reloading: 'Reloading the shared roster…',
    local: 'This roster is still on this device. Share it now or make an edit to share it automatically.',
    shared: 'Rivals and difficulty saved for all players.',
    saving: 'Saving rivals and difficulty for everyone…',
    failed: 'Could not confirm the save. Your edits are still here.',
    invalid: 'Could not save this roster. Check each rival’s name and settings. Use a name without symbols such as @, < or >.',
    offline: 'Could not load the latest roster. Reconnect and try again.',
    expired: 'Sign in to Admin again, then retry your changes.',
    conflict: 'Another admin changed the roster. Reload their version before editing again.',
  };
  const { state } = sync;
  const problem = ['failed', 'invalid', 'offline', 'expired', 'conflict'].includes(state);
  return (
    <div className="rival-sync" data-error={problem} role="status">
      <span>{messages[state]}{sync.rows.length >= maxRivals && ' The roster is full.'}</span>
      {state === 'local' && <button className="secondary-button" onClick={sync.share}>Share current roster</button>}
      {state === 'offline' && <button className="secondary-button" onClick={sync.reload}>Reload rivals</button>}
      {['failed', 'expired'].includes(state) && <button className="secondary-button" onClick={sync.retry}>Retry save</button>}
      {['conflict', 'failed', 'invalid', 'expired'].includes(state) &&
        <button className="secondary-button" onClick={sync.reload}>Discard edits and reload</button>}
    </div>
  );
}

function SaveCharacter({ id, sync }) {
  const state = sync.characterId === id ? sync.confirmation : null;
  const message = {
    saving: 'Saving character…', checking: 'Checking saved character…',
    shared: 'Saved for all players.',
    failed: 'Couldn’t confirm the save. Try again.',
    invalid: 'Check the rival names and settings before saving.',
    conflict: 'Another admin saved changes. Reload the roster to review them.',
    changed: 'The roster changed. Review the latest character.',
    offline: 'Reconnect and try again.',
    expired: 'Sign in to Admin again, then retry.',
  }[state];
  return (
    <div className="npc-save">
      <span role="status" data-state={state}>{message}</span>
      <button type="button" className="primary-button" onClick={() => sync.saveCharacter(id)}
        disabled={state === 'checking' || state === 'saving'}>
        <Save size={17} aria-hidden="true" /> Save character
      </button>
    </div>
  );
}

function AdminPanel({ setView, shared, fighter, belt, rivalSync, accountToken, onExpired, expired, reopen }) {
  const [adminMode, setAdminMode] = useState("console");
  const weights = usePlatformDraft(shared, 'outcome', completeOutcome(shared.snapshot?.outcome ?? defaultOutcome));
  const editingMusic = adminMode === "music" && !expired;
  const editor = useMusicEditor(shared, editingMusic, defaultLibrary);
  const music = editor.value ?? defaultLibrary;
  const tracks = music.tracks;

  const updateNpc = (id, patch) => {
    rivalSync.change(rows => rows.map(npc => npc.id === id ? { ...npc, ...patch } : npc));
  };

  const addNpc = () => {
    const npc = {
      ...defaultNpcs[0],
      id: 'npc-' + crypto.randomUUID(),
      name: shared.nameFilter.safeFighterName("New Rival"),
      difficulty: 50,
    };
    rivalSync.change(rows => [...rows, npc]);
  };

  const updateMusic = (patch) => {
    const next = { ...music, ...patch };
    const options = playerTrackList(licensedMusicTracks, next.tracks);
    if (!isSelectableMusic(next.activeTrackId, licensedMusicTracks, options)) {
      next.activeTrackId = licensedMusicTracks.length ? SOUNDTRACK_ID : options[0]?.id ?? "";
    }
    editor.edit(next);
  };

  const updateTrack = (id, patch) => {
    updateMusic({
      tracks: tracks.map((track) => (track.id === id ? { ...track, ...patch } : track)),
    });
  };

  const addTrack = () => {
    const id = `track-${Date.now()}`;
    updateMusic({
      tracks: [
        ...tracks,
        {
          id,
          title: "New Instrumental Combat Track",
          bpm: 145,
          mood: "Dark techno combat",
          source: "Admin generated",
          url: "",
          playerEnabled: false,
          notes: "Instrumental only; no singing, no lyrics, and no lead vocal lines.",
        },
      ],
    });
  };

  const removeTrack = (id) => {
    if (tracks.length > 1) updateMusic({ tracks: tracks.filter(track => track.id !== id) });
  };

  return (
    <>
    {editingMusic && (
      <MusicGeneratorPage
        editor={editor}
        music={music}
        tracks={tracks}
        licensedTracks={licensedMusicTracks}
        updateMusic={updateMusic}
        updateTrack={updateTrack}
        addTrack={addTrack}
        removeTrack={removeTrack}
        setAdminMode={setAdminMode}
        setView={setView}
      />
    )}
    {/* Keep move, timer and scoring drafts mounted while the library is open. */}
    <section className="admin-grid" hidden={editingMusic}>
      <div className="panel admin-hero">
        <div>
          <h1>Admin Console</h1>
          <p>Save each section to update the game for all players. Rivals save automatically. Personal music choices stay on each device.</p>
        </div>
        <div className="admin-actions">
          <BlockedWords shared={shared} />
          <button className="primary-button" onClick={expired ? reopen : () => setAdminMode("music")}>
            <Headphones size={18} />
            Music Generator
          </button>
          <button className="secondary-button" onClick={() => setView("dashboard")}>
            <Home size={18} />
            Back to App
          </button>
        </div>
      </div>

      <PublishMoves shared={shared} />
      <PlayerAdmin token={accountToken} onExpired={onExpired} />

      <ArenaWeights editor={weights} fighter={fighter} belt={belt} />

      <div className="panel npc-admin">
        <div className="section-heading">
          <span>
            <h2>Non-Player Characters</h2>
            <p>Rivals save automatically. Select Save character to save now or confirm your changes. Edits take effect in active matches, including belt, stripes and difficulty.</p>
          </span>
          <button className="primary-button" onClick={addNpc} disabled={rivalSync.disabled || rivalSync.rows.length >= maxRivals}>
            <Plus size={18} />
            Add Rival
          </button>
        </div>
        <RivalSyncStatus sync={rivalSync} />
        <fieldset className="rival-roster" aria-label="Academy rivals" disabled={rivalSync.disabled}>
        {rivalSync.rows.map((npc) => (
          <div className="npc-editor" key={npc.id}>
            <div className="npc-preview-card">
              <UnrealAthlete fighter={npc} belt={npc.belt} />
            </div>
            <div className="npc-admin-fields">
              <label className="npc-field" onFocus={rivalSync.clearConfirmation}>
                <span>Name</span>
                <FighterNameInput rival name={npc.name} nameFilter={shared.nameFilter} maxLength={maxRivalNameLength}
                  onSave={name => updateNpc(npc.id, { name: name.trim() })} />
              </label>
              <label className="npc-field">
                <span>Country</span>
                <select value={npc.country ?? "United States"} onChange={(event) => updateNpc(npc.id, { country: event.target.value })}>
                  {customizationOptions.countries.map((country) => (
                    <option key={country} value={country}>
                      {country}
                    </option>
                  ))}
                </select>
              </label>
              <label className="npc-field">
                <span>Belt</span>
                <select value={npc.belt} onChange={(event) => updateNpc(npc.id, { belt: event.target.value })}>
                  {BELTS.map((belt) => (
                    <option key={belt} value={belt}>
                      {beltLabels[belt]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="npc-field">
                <span>Stripes</span>
                <input
                  type="number"
                  min="0"
                  max={MAX_STRIPES}
                  value={npc.stripes}
                  onChange={(event) => updateNpc(npc.id, { stripes: clampStripes(event.target.value) })}
                  aria-label="NPC stripes"
                />
              </label>
              <RivalStanceField npc={npc} onChange={(stance) => updateNpc(npc.id, { stance })} />
              <label className="npc-field">
                <span>Aura</span>
                <select value={npc.aura ?? "void violet"} onChange={(event) => updateNpc(npc.id, { aura: event.target.value })}>
                  {customizationOptions.auras.map((aura) => (
                    <option key={aura} value={aura}>
                      {aura}
                    </option>
                  ))}
                </select>
              </label>
              <div className="npc-head-picker">
                <AthleteHeadPicker fighter={npc} belt={npc.belt} onChange={(patch) => updateNpc(npc.id, patch)} />
                <AthleteSkinPicker fighter={npc} onChange={(patch) => updateNpc(npc.id, patch)} />
              </div>
              <label className="npc-field">
                <span>Patch</span>
                <select value={npc.emblem ?? "phoenix"} onChange={(event) => updateNpc(npc.id, { emblem: event.target.value })}>
                  {customizationOptions.emblems.map((emblem) => (
                    <option key={emblem} value={emblem}>{titleCase(emblem)}</option>
                  ))}
                </select>
              </label>
              <div className="npc-field npc-swatch-field">
                <span>Gi Jacket</span>
                <SwatchInput options={customizationOptions.giColors} value={npc.giTop} onChange={(giTop) => updateNpc(npc.id, { giTop })} label="NPC gi jacket" />
              </div>
              <div className="npc-field npc-swatch-field">
                <span>Gi Pants</span>
                <SwatchInput options={customizationOptions.giColors} value={npc.giPants} onChange={(giPants) => updateNpc(npc.id, { giPants })} label="NPC gi pants" />
              </div>
              <label className="npc-field npc-field-wide">
                <span className="npc-difficulty-label">
                  Difficulty <strong>{npc.difficulty}</strong>
                </span>
                <input
                  type="range"
                  min={minRivalDifficulty}
                  max={maxRivalDifficulty}
                  value={npc.difficulty}
                  onChange={(event) => updateNpc(npc.id, { difficulty: Number(event.target.value) })}
                  aria-label="NPC difficulty"
                />
              </label>
              <SaveCharacter id={npc.id} sync={rivalSync} />
            </div>
            <button
              className="icon-button npc-delete"
              onClick={() => rivalSync.change(rows => rows.filter(item => item.id !== npc.id))}
              disabled={rivalSync.rows.length <= 1}
              aria-label={`Delete ${npc.name}`}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        </fieldset>
      </div>

      <div className="panel deploy-admin">
        <h2>Domain Launch Checklist</h2>
        <p>The app is configured for GitHub Pages and `jiuquest.com`. DNS still has to be saved in Namecheap and Pages must be enabled in GitHub.</p>
        <code>A @ 185.199.108.153</code>
        <code>A @ 185.199.109.153</code>
        <code>A @ 185.199.110.153</code>
        <code>A @ 185.199.111.153</code>
        <code>AAAA @ 2606:50c0:8000::153</code>
        <code>AAAA @ 2606:50c0:8001::153</code>
        <code>AAAA @ 2606:50c0:8002::153</code>
        <code>AAAA @ 2606:50c0:8003::153</code>
        <code>CNAME www owner.github.io</code>
        <code>TXT @ v=spf1 -all</code>
        <code>TXT _dmarc v=DMARC1; p=reject; adkim=s; aspf=s</code>
      </div>
    </section>
    </>
  );
}

function MusicGeneratorPage({ editor, music, tracks, licensedTracks = [], updateMusic, updateTrack, addTrack, removeTrack, setAdminMode, setView }) {
  const selectableTracks = playerTrackList(licensedTracks, tracks);
  const activeTrackId = music.activeTrackId ?? selectableTracks[0]?.id;

  return (
    <section className="admin-grid music-generator-page">
      <div className="panel admin-hero music-hero">
        <div>
          <h1>Music Generator</h1>
          <p>Create and curate instrumental combat tracks for the JiuQuest background music library.</p>
        </div>
        <div className="admin-actions">
          <button className="secondary-button" onClick={() => setAdminMode("console")}>
            <Settings size={18} />
            Admin Console
          </button>
          <button className="secondary-button" onClick={() => setView("dashboard")}>
            <Home size={18} />
            Back to App
          </button>
        </div>
      </div>

      <div className="panel workflow-panel">
        <div className="section-heading">
          <span>
            <h2>Generation Rules</h2>
            <p>These instructions keep the game music punchy, loopable, original, and safe for a public app.</p>
          </span>
          <Headphones size={28} />
        </div>
        <div className="source-reference-list">
          {sourceReferenceTracks.map((track) => (
            <div key={track.label}>
              <strong>{track.label}</strong>
              <small>{track.source}</small>
              <p>{track.instruction}</p>
            </div>
          ))}
        </div>
        <ol className="workflow-steps">
          {musicWorkflowSteps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <pre className="workflow-prompt">
{`Prompt for an outside music generator:
Create an original instrumental JiuQuest background track for a Brazilian jiu-jitsu combat game. Style: dark techno, cyberpunk boss fight, gaming arena, driving kick, heavy bass, distorted synths, risers, impacts, glitch fills, and sidechain pumping. Target 135-150 BPM, default 145 BPM. No singing. No lyrics. No lead vocals. Do not copy melody, hook, drums, lyrics, vocal sound, or recognizable beat pattern from any reference song. Use reference files only for broad energy and pacing when legally permitted. Export a full version and a seamless loop as WAV and MP3.`}
        </pre>
      </div>

      <div className="panel music-library">
        {editor.controls}
        {editor.value && <fieldset disabled={editor.disabled} className="music-editor">
        <div className="section-heading">
          <span>
            <h2>Admin Music Library</h2>
            <p>The default applies until a player chooses a song. Visible tracks and audio links are public. Hidden tracks, source references and notes stay in Admin.</p>
          </span>
          <button className="primary-button" onClick={addTrack} disabled={tracks.length >= musicLimits.tracks}>
            <Plus size={18} />
            Add Track
          </button>
        </div>

        <div className="music-controls">
          <Field label="Default Track">
            <select value={activeTrackId} disabled={!selectableTracks.length}
              onChange={event => updateMusic({ activeTrackId: event.target.value })}>
              {!selectableTracks.length && <option value="">No visible tracks</option>}
              {licensedTracks.length ? <option value={SOUNDTRACK_ID}>{SOUNDTRACK_TITLE}: a song for each page</option> : null}
              {selectableTracks.map((track) => (
                <option key={track.id} value={track.id}>
                  {track.title}
                </option>
              ))}
            </select>
          </Field>
          <label className="field">
            <span>Game Volume</span>
            <input
              type="range"
              min="0"
              max="0.8"
              step="0.02"
              value={music.volume}
              onChange={(event) => updateMusic({ volume: Number(event.target.value) })}
            />
            <small>{Math.round((music.volume ?? 0) * 100)}%</small>
          </label>
        </div>

        {licensedTracks.length ? (
          <div className="source-reference-list licensed-track-list">
            {licensedTracks.map((track) => (
              <div key={track.id}>
                <strong>{track.title}</strong>
                <small>{[track.credit, track.collection].filter(Boolean).join(", ")}</small>
                <p>Licensed song with three intensity levels. It cannot be edited here.</p>
              </div>
            ))}
          </div>
        ) : null}

        <div className="track-editor-list">
          {tracks.map((track) => (
            <div className="track-card" key={track.id}>
              <div className="track-card-head">
                <label className="track-permission">
                  <input
                    type="checkbox"
                    checked={track.playerEnabled !== false}
                    onChange={(event) => updateTrack(track.id, { playerEnabled: event.target.checked })}
                  />
                  Show to players
                </label>
                <button type="button" className="icon-button" aria-label={`Delete ${track.title}`} onClick={() => removeTrack(track.id)} disabled={tracks.length <= 1}>
                  <Trash2 size={16} />
                </button>
              </div>
              <div className="track-fields">
                <Field label="Title">
                  <input maxLength={musicLimits.title} value={track.title} onChange={(event) => updateTrack(track.id, { title: event.target.value })} />
                </Field>
                <Field label="BPM">
                  <input
                    type="number"
                    min="90"
                    max="180"
                    value={track.bpm}
                    onChange={(event) => updateTrack(track.id, { bpm: Number(event.target.value) })}
                  />
                </Field>
                <Field label="Mood">
                  <input maxLength={musicLimits.mood} value={track.mood} onChange={(event) => updateTrack(track.id, { mood: event.target.value })} />
                </Field>
                <Field label="Audio URL or Path">
                  <input maxLength={musicLimits.url} value={track.url} onChange={(event) => updateTrack(track.id, { url: event.target.value })} />
                </Field>
                <Field label="Source Reference">
                  <input maxLength={musicLimits.source} value={track.source} onChange={(event) => updateTrack(track.id, { source: event.target.value })} />
                </Field>
                <label className="field track-notes">
                  <span>Notes</span>
                  <textarea maxLength={musicLimits.notes} value={track.notes} onChange={(event) => updateTrack(track.id, { notes: event.target.value })} />
                </label>
              </div>
            </div>
          ))}
        </div>
        </fieldset>}
      </div>
    </section>
  );
}

function createCombatState(npc) {
  return {
    npc,
    arenaMode: null,
    arenaKey: chooseArenaKey(npc?.belt),
    active: false,
    phase: "idle",
    ...createArenaState("standing"),
    round: 1,
    selectedMoveId: null,
    order: [],
    secondsLeft: 0,
    orderDeadline: null,
    orderDurationMs: 0,
    strikesLanded: { fighter: 0, opponent: 0 },
    playerExchanges: 0,
    npcExchanges: 0,
    result: null,
    greeting: false,
    // The picture chosen for a finished match that has a match moment clip:
    // the Academy's "Match result" or "Final exchange", for one result. It is
    // kept with the match, so it is still the player's choice after a visit to
    // another screen or an automatic release switch.
    resultView: null,
    log: ["Choose an opponent and press START to begin your match."],
  };
}

function EmblemMark({ emblem, className = "" }) {
  if (!emblem || emblem === "none") return null;
  const src = emblemAssets[emblem] ?? emblemAssets.triangle;
  return <img className={`emblem-mark ${className}`.trim()} src={src} alt={`${titleCase(emblem)} emblem`} />;
}

function FighterProfileArt({ fighter, beltStatus, className = "", handsOnHips = false, children }) {
  return <UnrealAthleteStage fighter={fighter} beltStatus={beltStatus} className={className} auraColor={auraColors[fighter.aura] ?? "#8a5cff"} handsOnHips={handsOnHips}>{children}</UnrealAthleteStage>;
}

function FighterArt({ fighter, beltStatus, pose = "profile", className = "", facing = "front", showAura = true, showPatch = true }) {
  const source = resolveFighterArtSource(pose, fighter.hairStyle);
  const mask = (part) => `url("${fighterMaskUrl(source, part)}")`;
  const poseClass = source.pose ?? "profile";
  const hairStyle = fighter.hairStyle ?? "shadow spikes";
  const hairStyleSlug = hairStyle
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const bodyMask = poseClass === "profile" ? "body-no-belt" : "body-no-hair-no-belt";
  const facialHair = classicFacialHair(fighter);
  const artStyle = {
    "--fighter-src": `url("${source.image}")`,
    "--skin-mask": mask("skin"),
    "--hair-mask": mask("hair"),
    "--jacket-mask": mask("jacket"),
    "--pants-mask": mask("pants"),
    "--belt-mask": mask("belt"),
    "--body-mask": mask(bodyMask),
    "--skin": fighter.skinTone ?? "#d99b71",
    "--hair": fighter.hairColor ?? "#11131c",
    "--gi-top": fighter.giTop ?? "#f8fbff",
    "--gi-pants": fighter.giPants ?? "#f8fbff",
    "--jacket-patch-edge": patchEdge(fighter.giTop),
    "--belt-color": beltColors[beltStatus?.belt ?? fighter.belt ?? "white"],
    "--aura": auraColors[fighter.aura] ?? "#8a5cff",
  };

  return (
    <span
      className={`fighter-art fighter-pose-${poseClass} facing-${facing} hair-style-${hairStyleSlug} ${className}`.trim()}
      data-hair-style={hairStyle}
      style={artStyle}
      aria-label={`${fighter.name} fighter art`}
    >
      {showAura ? <span className="fighter-art-aura" /> : null}
      <span className="fighter-art-layer fighter-art-base" />
      <span className="fighter-art-layer fighter-art-tint fighter-art-skin" />
      <span className="fighter-art-layer fighter-art-tint fighter-art-hair" />
      <span className="fighter-art-layer fighter-art-hair-detail" />
      <span className="fighter-art-layer fighter-art-tint fighter-art-jacket" />
      <span className="fighter-art-layer fighter-art-tint fighter-art-pants" />
      <span className="fighter-art-layer fighter-art-tint fighter-art-belt" />
      <span className="fighter-art-layer fighter-art-detail" />
      {facialHair && facialHair !== 'none' && <span className="fighter-art-layer classic-facial-hair" aria-hidden="true"
        style={{ backgroundImage: `url(/assets/characters/facial-hair/${source.mask.split('/').pop()}/${facialHair}.webp)` }} />}
      <span className="fighter-art-layer fighter-art-belt-detail" />
      {showPatch && (
        <EmblemMark emblem={fighter.emblem ?? "lion"} className={`fighter-art-emblem heart pose-${poseClass}`} />
      )}
      <BeltRankBar stripes={beltStatus?.stripes ?? fighter.stripes} />
    </span>
  );
}

function Avatar({ fighter, beltStatus, size = "profile", facing = "front" }) {
  const aura = auraColors[fighter.aura] ?? "#8a5cff";
  const hairStyleClass = fighter.hairStyle?.replaceAll(" ", "-");
  return (
    <div
      className={`avatar avatar-${size} facing-${facing} stance-${fighter.stance?.replaceAll(" ", "-")}`}
      style={{
        "--skin": fighter.skinTone,
        "--hair": fighter.hairColor,
        "--gi-top": fighter.giTop,
        "--gi-pants": fighter.giPants,
        "--aura": aura,
        "--belt-color": beltColors[beltStatus.belt],
      }}
      aria-label={`${fighter.name} avatar`}
    >
      <span className="avatar-aura" />
      <span className={`hair hair-back hair-${hairStyleClass}`} />
      <span className="head">
        <span className="brow brow-left" />
        <span className="brow brow-right" />
        <span className="eye eye-left" />
        <span className="eye eye-right" />
        <span className="nose" />
        <span className="mouth" />
      </span>
      <span className={`hair hair-front hair-${hairStyleClass}`} />
      <span className="neck" />
      <span className="torso">
        <span className="collar" />
        <span className="lapel left" />
        <span className="lapel right" />
        <span className="gi-fold fold-a" />
        <span className="gi-fold fold-b" />
        <span className="gi-fold fold-c" />
        <span className="patch">
          <EmblemMark emblem={fighter.emblem} />
        </span>
      </span>
      <span className="arm arm-left" />
      <span className="arm arm-right" />
      <span className="hand hand-left" />
      <span className="hand hand-right" />
      <span className="belt">
        <BeltRankBar stripes={beltStatus.stripes} />
      </span>
      <span className="leg leg-left" />
      <span className="leg leg-right" />
      <span className="foot foot-left" />
      <span className="foot foot-right" />
      <span className="avatar-shadow" />
    </div>
  );
}

function MiniPortrait({ fighter, beltStatus }) {
  return (
    <span
      className="mini-portrait"
      style={{ "--portrait-aura": auraColors[fighter.aura] ?? "#8a5cff" }}
      aria-label={`${fighter.name} portrait`}
    >
      <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} label={`${fighter.name} portrait`} />
    </span>
  );
}

function stripeLabel(stripes) {
  return stripes ? `${stripes} ${stripes === 1 ? "stripe" : "stripes"}` : "";
}

function rankLabel({ belt, stripes }) {
  return [beltLabels[belt], stripeLabel(stripes)].filter(Boolean).join(" · ");
}

function RosterRank({ rank }) {
  return <small>{beltLabels[rank.belt]}{rank.stripes > 0 && <span className="roster-stripes">{stripeLabel(rank.stripes)}</span>}</small>;
}

function RankCelebration({ fighter, rank, announcer, onClose }) {
  const { belt, stripes } = rank;
  const challenge = stripes === MAX_STRIPES ? promotionGoal(BELTS[BELTS.indexOf(belt) + 1]) : null;
  const announcement = promotionCall(fighter.name, rank, challenge);
  return (
    <Modal title={announcement.title} className="rank-celebration" hideTitle onClose={onClose}>
      <Celebration key={`${belt}-${stripes}`} athlete={fighter} belt={belt} stripes={stripes} side="fighter"
        announcement={announcement}
        voice={announcer.enabled} onVoiceChange={announcer.setEnabled}
        autoPlay={!prefersReducedMotion()} onContinue={onClose}>
        <PromotionHeading announcement={announcement} />
        <Belt belt={belt} stripes={stripes} />
        {challenge && <div className="rank-challenge">{challenge}</div>}
      </Celebration>
    </Modal>
  );
}

function BeltRankBar({ stripes }) {
  return (
    <span className="belt-rank-bar">
      {Array.from({ length: clampStripes(stripes) }, (_, index) => <b key={index} />)}
    </span>
  );
}

function Belt({ belt, stripes = 0 }) {
  return (
    <span className={`belt-rank belt-${belt}`} role="img" aria-label={`${beltLabels[belt]}, ${stripes} stripe${stripes === 1 ? "" : "s"}`}>
      <span className="belt-wrap" style={{ "--belt-color": beltColors[belt] }}>
        <i />
        <BeltRankBar stripes={stripes} />
      </span>
    </span>
  );
}

const categoryIcons = {
  submission: Crosshair,
  escape: Unlink,
  sweep: Undo2,
  takedown: MoveDownRight,
  control: HandGrab,
  defense: Shield,
  transition: Shuffle,
  pass: Footprints,
  strike: HandFist,
};

function TechniqueThumbnail({ move, fighter }) {
  const Icon = categoryIcons[move.category] ?? Dumbbell;
  return (
    <span className={`tech-thumb ${move.category}`} style={{ "--aura": auraColors[fighter.aura] ?? "#8a5cff" }}>
      <Icon size={18} />
    </span>
  );
}

function TechniqueSnapshot({ move, fighter, opponent, compact = false, fighterBeltStatus, opponentBeltStatus, arenaKey = "studio" }) {
  const rival = opponent ?? {
    name: "Training Rival",
    skinTone: "#a86b4d",
    hairColor: "#11131c",
    giTop: "#112a58",
    giPants: "#112a58",
    aura: "red surge",
    stance: "wrestling stance",
    emblem: "star",
  };
  const attackerStatus = fighterBeltStatus ?? { belt: fighter.belt ?? "white", stripes: fighter.stripes ?? 0 };
  const rivalStatus = opponentBeltStatus ?? { belt: rival.belt ?? "white", stripes: rival.stripes ?? 0 };
  const artwork = techniqueArtworkForMove(move);
  return (
    <div className={`technique-snapshot ${compact ? "compact" : ""} ${move.category} technique-${move.id}`}>
      {artwork ? (
        <TechniqueArtworkScene artwork={artwork} move={move} compact={compact} />
      ) : (
        <GrapplePositionScene
          move={move}
          position={move.endsIn}
          fighter={fighter}
          opponent={rival}
          fighterBeltStatus={attackerStatus}
          opponentBeltStatus={rivalStatus}
          compact={compact}
          arenaKey={arenaKey}
        />
      )}
      <p>{move.isSubmission ? `${move.name} finish: rival is forced to tap.` : `${move.name} changes the position to ${positionLabels[move.endsIn] ?? move.endsIn}.`}</p>
    </div>
  );
}

function TechniqueArtworkScene({ artwork, move, compact = false }) {
  return (
    <div className={`technique-art-scene ${compact ? "compact" : ""}`}>
      <img src={artwork.src} alt={`${move.name} - ${artwork.label}`} />
      <span className="technique-art-badge">
        <strong>{move.category}</strong>
        <small>{artwork.label}</small>
      </span>
    </div>
  );
}

function RearChokeScene({ move, fighter, opponent, fighterBeltStatus, opponentBeltStatus, compact = false, arenaKey = "studio" }) {
  return (
    <div
      className={`rear-choke-scene arena-${arenaKey} ${compact ? "compact" : ""}`}
      style={{ "--attacker-skin": fighter.skinTone ?? "#d99b71" }}
    >
      <FighterArt
        fighter={fighter}
        beltStatus={fighterBeltStatus}
        pose="profile"
        className="rear-choke-fighter rear-choke-attacker"
        showPatch={false}
      />
      <FighterArt
        fighter={opponent}
        beltStatus={opponentBeltStatus}
        pose="profile"
        className="rear-choke-fighter rear-choke-defender"
        showPatch={false}
      />
      <span className="rear-choke-arm choking-arm" />
      <span className="rear-choke-arm support-arm" />
      <div className="impact-ring rear-choke-ring">
        <strong>{move.category}</strong>
        <span>Rear Choke</span>
      </div>
      <span className="tap-out">Tap</span>
    </div>
  );
}

function GrapplePositionScene({ move, position, fighter, opponent, fighterBeltStatus, opponentBeltStatus, compact = false, arenaKey = "studio" }) {
  const positionKey = position ?? move?.endsIn ?? "standing";
  const isStanceScene = positionKey === "standing" || positionKey === "kneeling" || positionKey === "clinch" || positionKey === "scramble";
  const attackerPose = isStanceScene ? getFighterPose(fighter) : "sambo";
  const defenderPose = isStanceScene ? getFighterPose(opponent) : "profile";

  return (
    <div className={`grapple-scene arena-${arenaKey} position-${positionKey} ${compact ? "compact" : ""}`}>
      <FighterArt
        fighter={fighter}
        beltStatus={fighterBeltStatus}
        pose={attackerPose}
        className="grapple-fighter attacker"
        facing="right"
        showPatch={false}
      />
      <div className="impact-ring">
        <strong>{move.category}</strong>
        <span>{positionLabels[positionKey] ?? positionKey}</span>
      </div>
      <FighterArt
        fighter={opponent}
        beltStatus={opponentBeltStatus}
        pose={defenderPose}
        className="grapple-fighter defender"
        facing="left"
        showPatch={false}
      />
      {move.isSubmission ? <span className="tap-out">Tap</span> : null}
    </div>
  );
}

function FighterCard({ fighter, beltStatus, reverse = false }) {
  return (
    <div className={`fighter-card ${reverse ? "reverse" : ""}`}>
      <MiniPortrait fighter={fighter} beltStatus={beltStatus} />
      <span>
        <strong>{fighter.name}</strong>
        <small>
          {rankLabel(beltStatus)}
        </small>
      </span>
    </div>
  );
}

function TournamentPage({ account, fighter, beltStatus, shared }) {
  const tournament = useTournament(account, fighter.id, shared);
  return <Tournament account={account} fighter={fighter} beltStatus={beltStatus} tournament={tournament}
    onLogin={() => document.querySelector('.player-account-trigger[data-state="guest"]')?.click()} />;
}

function BottomNav({ view, setView }) {
  return (
    <nav className="bottom-nav" aria-label="Main">
      {navItems.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          aria-current={view === id ? "page" : undefined}
          aria-label={label}
          className={view === id ? "active" : ""}
          onClick={() => setView(id)}
        >
          <Icon size={20} />
          <span>{label}</span>
          {id === 'tournament' && <span className="nav-pvp" aria-hidden="true">PvP</span>}
        </button>
      ))}
    </nav>
  );
}

function ProgressBar({ value, label, mini = false, onLabelClick }) {
  const percent = Math.max(0, Math.min(100, value));
  return (
    <div className={`progress-bar ${mini ? "mini" : ""}`} aria-hidden={mini ? "true" : undefined}>
      {onLabelClick
        ? <button type="button" className="watch-to-unlock" onClick={onLabelClick}><Play size={13} aria-hidden="true" />{label}</button>
        : label ? <span aria-hidden="true">{label}</span> : null}
      <i
        role={mini ? undefined : "progressbar"}
        aria-valuemin={mini ? undefined : 0}
        aria-valuemax={mini ? undefined : 100}
        aria-valuenow={mini ? undefined : Math.round(percent)}
        aria-label={mini ? undefined : (label ?? "Progress")}
      >
        <b style={{ width: `${percent}%` }} />
      </i>
    </div>
  );
}

function Stat({ icon: Icon, label, value, className = "" }) {
  return (
    <div className={`stat ${className}`.trim()}>
      <Icon size={19} />
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function RivalStanceField({ npc, onChange }) {
  const field = useRef(null);
  const [nearby, setNearby] = useState(() => typeof IntersectionObserver === 'undefined');
  // The roster can contain 100 rivals. Keep only nearby rows' portraits in memory.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setNearby(entry.isIntersecting), { rootMargin: '600px 0px' });
    observer.observe(field.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="npc-field npc-field-wide" ref={field}>
      <span>Fighting Stance</span>
      <StancePicker compact value={npc.stance} rank={npc} fighter={nearby ? npc : null} side="opponent" onChange={onChange} />
    </div>
  );
}

function StancePicker({ value, rank, fighter, side, onChange, compact }) {
  const portraits = useStancePortraits(fighter, rank, side);
  return (
    <ImageSelect
      className="unreal-stances"
      compact={compact}
      value={value ?? customizationOptions.stances[0]}
      options={customizationOptions.stances}
      onChange={onChange}
      getImage={(stance) => unrealStanceArt[stance]}
      renderImage={(src, stance) => <StanceCard stance={stance} src={src} rank={rank} portrait={portraits?.[stance]} />}
      getLabel={titleCase}
      getMeta={(stance) => stanceCopy[stance]}
    />
  );
}

function ImageSelect({ value, options, onChange, getImage, renderImage, getLabel, getMeta, compact = false, className = "" }) {
  const [open, setOpen] = useState(false);
  const previewFor = (option) => renderImage
    ? renderImage(getImage(option), option)
    : <img src={getImage(option)} alt="" decoding="async" />;
  return (
    <span
      className={`image-select ${open ? "open" : ""} ${compact ? "compact" : ""} ${className}`.replace(/\s+/g, " ").trim()}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <button
        type="button"
        className="image-select-trigger"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((current) => !current)}
      >
        {previewFor(value)}
        <span>
          <strong>{getLabel(value)}</strong>
          {getMeta ? <small>{getMeta(value)}</small> : null}
        </span>
        <ChevronDown size={18} />
      </button>
      {open ? (
        <span className="image-select-menu" role="listbox">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              role="option"
              aria-selected={option === value}
              className={option === value ? "active" : ""}
              onClick={() => {
                onChange(option);
                setOpen(false);
              }}
            >
              {previewFor(option)}
              <span>
                <strong>{getLabel(option)}</strong>
                {getMeta ? <small>{getMeta(option)}</small> : null}
              </span>
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

function AthleteSkinPicker({ fighter, onChange }) {
  return <Swatches label="Skin Tone" value={selectedAthleteSkinTone(fighter)} options={customizationOptions.skinTones}
    onChange={(athleteSkinTone) => onChange({ athleteSkinTone })} originalLabel="Original skin tone" />;
}

function Swatches({ label, value, options, onChange, originalLabel }) {
  return (
    <div className="swatch-row" role="group" aria-label={label}>
      <span>{label}</span>
      <div>
        {options.map((option) => {
          const tone = label === "Skin Tone" && skinTones[option];
          return (
            <button
              key={option}
              type="button"
              className={`${value === option ? "active " : ""}swatch-color-${option.replace("#", "")}`.trim()}
              style={{ background: tone?.pigment ?? option }}
              onClick={() => onChange(option)}
              aria-label={`${label}: ${tone?.label ?? option}`}
              title={tone?.label}
              aria-pressed={value === option}
            />
          );
        })}
      </div>
      {originalLabel && <button type="button" className="secondary-button original-skin-tone" aria-pressed={value === null} onClick={() => onChange(null)}>{originalLabel}</button>}
    </div>
  );
}

function SwatchInput({ value, onChange, options = customizationOptions.giColors, label = "Set color" }) {
  return (
    <span className="tiny-swatches">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          className={value === option ? "active" : ""}
          aria-pressed={value === option}
          style={{ background: option }}
          onClick={() => onChange(option)}
          aria-label={`${label} ${option}`}
        />
      ))}
    </span>
  );
}

// The controls Tab can land on inside a dialog, in page order. Read from the page at the
// time of the key press, so it stays right when the dialog's content changes.
function tabStopsIn(container) {
  return Array.from(container.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")).filter(
    (element) =>
      !element.disabled &&
      element.tabIndex >= 0 &&
      element.type !== "hidden" &&
      !element.closest("[inert]") &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden",
  );
}

function Modal({ title, children, onClose, className = "", hideTitle = false }) {
  const dialogRef = useRef(null);
  // The element that had focus when the dialog was asked for: the button that opened it.
  // It is read on the first render because React moves focus to the autoFocus field while
  // it puts the dialog on the page, which is before any effect here runs.
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    const handleKeys = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      // Keep Tab inside the dialog. Focus is moved here on every Tab rather than left to
      // the browser, because Safari's default Tab skips buttons and would carry focus from
      // the field to the page behind the dialog.
      const stops = tabStopsIn(dialog);
      if (!stops.length) {
        event.preventDefault();
        return;
      }
      const first = stops[0];
      const last = stops[stops.length - 1];
      const index = stops.indexOf(document.activeElement);
      const step = event.shiftKey ? -1 : 1;
      // Focus outside the dialog (or on nothing Tab can reach) enters at the matching end.
      const target = index === -1 ? (event.shiftKey ? last : first) : stops[(index + step + stops.length) % stops.length];
      event.preventDefault();
      target.focus();
      // A browser selects a text field's contents when Tab reaches it. Do the same.
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) target.select();
    };
    window.addEventListener("keydown", handleKeys);
    return () => window.removeEventListener("keydown", handleKeys);
  }, [onClose]);

  // When the dialog closes, give focus back to the button that opened it.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      // In development React runs this cleanup once while the dialog stays on screen, so
      // wait until the current page update is finished and only then check that the dialog
      // has really left the page. Without that check focus would be pulled out of the
      // dialog right after it opens.
      queueMicrotask(() => {
        if (dialog?.isConnected) return;
        if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
      });
    };
  }, [opener]);

  // The page can also move focus by itself, without a Tab press: the Academy does it when
  // its sequence timer runs out. While the dialog is open, any focus that lands outside
  // it is sent back to the control inside the dialog that had it last.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    let lastInside = dialog.contains(document.activeElement) ? document.activeElement : null;
    const keepFocusInside = (event) => {
      if (dialog.contains(event.target)) {
        lastInside = event.target;
        return;
      }
      const target = lastInside?.isConnected ? lastInside : tabStopsIn(dialog)[0];
      target?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", keepFocusInside);
    return () => document.removeEventListener("focusin", keepFocusInside);
  }, []);

  return (
    <div className="modal-backdrop" role="presentation">
      <div ref={dialogRef} className={`modal ${className}`.trim()} role="dialog" aria-modal="true" aria-label={title}>
        <button className="icon-button close" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        {!hideTitle && <h2>{title}</h2>}
        {children}
      </div>
    </div>
  );
}

function PlayerGame() {
  const account = usePlayerAccount();
  if (account.restoring) {
    return <main className="app-shell jq-game"><p role="status">Restoring your game…</p></main>;
  }
  // Remount the game when the account changes so no game state crosses users.
  return <App key={account.generation ?? 'guest'} account={account} />;
}

export default function AppEntry() {
  const preview = resolvePreviewPage(window.location.search);
  if (preview === 'unity') return <UnityCombatPreview />;
  if (preview === 'unreal') return <UnrealCharacterPreview />;
  return <PlayerGame />;
}
