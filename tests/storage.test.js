import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createFighter, getBeltStatus, getStorageStatus, getTrainingTotals, isMoveUnlocked, loadState, MAX_FIGHTERS, saveState } from "../src/storage.js";
import { allMoves, trainingStartPositions } from "../src/data/curriculum.js";
import { isMoveVisible, moveSurfaces, visibleBlueProgress } from "../src/moveAvailability.js";
import { matchPoints, trainingPoints } from "../src/arena/bonuses.js";

const originalWindow = globalThis.window;
let values;
beforeEach(() => {
  values = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  };
  loadState();
});
afterEach(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test("Gus is selected on first visit with ten playable techniques and a credited record", () => {
  const { fighters, selectedFighterId, adminSettings: { algorithm } } = loadState();
  const gus = fighters.find(fighter => fighter.id === selectedFighterId);
  assert.equal(gus.name, "Gus");
  assert.equal(fighters.find(fighter => fighter.id === "fighter-ryon").matches, 0);
  assert.deepEqual([gus.wins, gus.losses, gus.matches], [75, 45, 120]);
  assert.deepEqual(getTrainingTotals(gus), { attempts: 300, learned: 10, mastered: 1 });
  assert.deepEqual(getTrainingTotals(createFighter({ name: "Gus" })), { attempts: 0, learned: 0, mastered: 0 });
  assert.equal(getBeltStatus(gus).stripes, 1);
  const learned = allMoves.filter(move => isMoveVisible({}, move, "arena") && isMoveUnlocked(gus, move));
  assert.equal(learned.length, 10);
  assert.ok(learned.some(move => move.starts.includes(gus.startPose)));
  for (const move of learned) {
    assert.ok(moveSurfaces.every(surface => isMoveVisible({}, move, surface)), move.id);
    assert.ok(move.starts.some(position => trainingStartPositions.includes(position)), move.id);
  }
  const visible = allMoves.filter(move => isMoveVisible({}, move, "insights"));
  assert.equal(visibleBlueProgress(gus, visible).learned, 10);
  assert.equal(matchPoints(gus.matches, algorithm), 1.2);
  assert.equal(trainingPoints(gus.progress["double-leg-takedown"], algorithm), 20);
  assert.equal(trainingPoints(gus.progress["double-ankle-sweep"], algorithm), 6);
});

test("Arena credit follows the configured weights, five-rep tiers and existing caps", () => {
  const weights = { trainingBonus: 1.5, matchBonus: 0.5 };
  assert.deepEqual([4, 5, 9, 10, 50, 51].map(n => trainingPoints(n, weights)), [0, 3, 3, 6, 30, 30]);
  assert.deepEqual([0, 120, 1000, 1001].map(n => matchPoints(n, weights)), [0, 0.6, 5, 5]);
});

test("a full old roster keeps every fighter and selection and gains Gus only once", () => {
  const fighters = Array.from({ length: 5 }, (_, i) => createFighter({ id: "old-" + i, wins: i }));
  values.set("jiuquest:v1", JSON.stringify({ fighters, selectedFighterId: "old-4" }));
  const state = loadState();
  assert.equal(state.fighters.length, MAX_FIGHTERS);
  assert.equal(state.fighters.at(-1).name, "Gus");
  assert.ok(saveState(state).ok);
  const reloaded = loadState();
  assert.equal(reloaded.selectedFighterId, "old-4");
  assert.deepEqual(reloaded.fighters.slice(0, 5), fighters);
  assert.equal(reloaded.fighters.length, 6);
  reloaded.fighters.pop();
  assert.ok(saveState(reloaded).ok);
  const restored = loadState();
  assert.deepEqual(restored.fighters.slice(0, 5), fighters);
  assert.equal(restored.fighters.at(-1).name, "Gus", "the default is available after an earlier deletion");
  assert.equal(restored.selectedFighterId, "old-4");
});

test("a returning player with six saved fighters can select Gus without replacing any of them", () => {
  const fighters = Array.from({ length: MAX_FIGHTERS }, (_, i) => createFighter({
    id: i === 0 ? "fighter-gus" : "saved-" + i, name: "Player " + i, wins: i, progress: { "hip-toss": i },
  }));
  values.set("jiuquest:v1", JSON.stringify({ fighters, selectedFighterId: fighters[0].id, gusStarterApplied: true }));
  const state = loadState();
  assert.equal(state.selectedFighterId, fighters[0].id);
  const gus = state.fighters.at(-1);
  assert.equal(gus.name, "Gus");
  assert.equal(new Set(state.fighters.map(f => f.id)).size, MAX_FIGHTERS + 1);
  assert.equal(getTrainingTotals(gus).attempts, 300);
  state.selectedFighterId = gus.id;
  gus.progress["hip-toss"]++;
  assert.ok(saveState(state).ok);
  const restored = loadState();
  assert.equal(restored.selectedFighterId, gus.id);
  assert.deepEqual(restored.fighters.slice(0, MAX_FIGHTERS), fighters);
  assert.deepEqual(restored.fighters.slice(MAX_FIGHTERS), [gus]);
});

test("an existing Gus receives credit in place without losing customization, better results or later edits", () => {
  const saved = createFighter({ id: "fighter-ryon", name: "Gus", athleteFace: "dean", giTop: "#151922",
    progress: { "trap-roll-escape": 49, "straight-armlock-mount": 1, "establish-clinch": 5 },
    wins: 80, losses: 3, matches: 83 });
  values.set("jiuquest:v1", JSON.stringify({ fighters: [saved], selectedFighterId: saved.id }));
  const state = loadState();
  assert.equal(state.fighters.length, 1);
  const [gus] = state.fighters;
  assert.deepEqual([gus.id, gus.giTop, gus.athleteFace], [saved.id, saved.giTop, saved.athleteFace]);
  assert.deepEqual([gus.wins, gus.losses, gus.matches], [80, 45, 125]);
  assert.deepEqual([gus.progress["trap-roll-escape"], gus.progress["straight-armlock-mount"], gus.progress["establish-clinch"]], [49, 30, 5]);
  Object.assign(gus, { matches: 0, wins: 0, losses: 0, progress: {} });
  assert.ok(saveState(state).ok);
  const reset = loadState();
  assert.equal(reset.fighters[0].matches, 0);
  assert.equal(getTrainingTotals(reset.fighters[0]).attempts, 0);
  reset.fighters[0].name = "Renamed";
  assert.ok(saveState(reset).ok);
  const restored = loadState();
  assert.deepEqual(restored.fighters.map(f => f.name), ["Renamed", "Gus"]);
  assert.equal(restored.selectedFighterId, saved.id);
  assert.deepEqual(restored.fighters[0], reset.fighters[0]);
});

test("saved customization and training survive a reload", () => {
  const state = loadState();
  state.fighters[0].giTop = "#7d52ff";
  state.fighters[0].progress["double-leg-takedown"] = 11;
  assert.equal(saveState(state).ok, true);
  const reloaded = loadState();
  assert.equal(reloaded.fighters[0].giTop, "#7d52ff");
  assert.equal(reloaded.fighters[0].progress["double-leg-takedown"], 11);
});

test("quota errors return useful failure feedback without deleting stored progress", () => {
  const state = loadState();
  saveState(state);
  const before = values.get("jiuquest:v1");
  window.localStorage.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  const result = saveState(state);
  assert.equal(result.ok, false);
  assert.match(result.message, /storage is full/i);
  assert.equal(values.get("jiuquest:v1"), before);
});

test("blocked storage reads and writes produce recoverable status rather than throwing", () => {
  Object.defineProperty(window, "localStorage", { get: () => { throw new DOMException("Denied", "SecurityError"); } });
  const state = loadState();
  assert.equal(state.fighters.find(f => f.id === state.selectedFighterId).name, "Gus");
  assert.equal(getStorageStatus().ok, false);
  assert.equal(saveState(state).ok, false);
});

test("unreadable saved JSON is preserved exactly before new progress replaces it", () => {
  const damaged = '{"fighters": [broken-json';
  values.set("jiuquest:v1", damaged);
  const state = loadState();
  assert.equal(getStorageStatus().error, "invalid-data");
  const saved = saveState(state);
  assert.equal(saved.ok, true);
  assert.equal(saved.recovered, true);
  assert.equal(values.get("jiuquest:v1:recovery"), damaged);
  assert.doesNotThrow(() => JSON.parse(values.get("jiuquest:v1")));
});

test("failed recovery backup never overwrites the original unreadable data", () => {
  const damaged = '{"original":';
  values.set("jiuquest:v1", damaged);
  const state = loadState();
  window.localStorage.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  assert.equal(saveState(state).ok, false);
  assert.equal(values.get("jiuquest:v1"), damaged);
});

test("music defaults on for new and older saves and remembers an explicit opt-out", () => {
  assert.equal(loadState().adminSettings.music.enabled, true);
  values.set("jiuquest:v1", JSON.stringify({ adminSettings: { music: { volume: 0.2 } } }));
  const state = loadState();
  assert.equal(state.adminSettings.music.enabled, true);
  state.adminSettings.music.enabled = false;
  assert.equal(saveState(state).ok, true);
  assert.equal(loadState().adminSettings.music.enabled, false);
});

test("older music libraries drop retired tracks and preserve custom tracks and preferences", () => {
  const custom = { id: "track-123", title: "My Loop", url: "/loop.wav" };
  const titles = ["Power Clash", "Paradise Circuit", "Dojo Pulse"];
  const records = ["power-clash", "paradise-circuit", "dojo-pulse"].map((id, i) => ({ id, title: titles[i] }));
  for (const previous of [titles, records]) {
    const music = { tracks: [...previous, custom], activeTrackId: custom.id, keepSongAcrossPages: true, volume: 0.2 };
    values.set("jiuquest:v1", JSON.stringify({ adminSettings: { music } }));
    const state = loadState();
    assert.equal(saveState(state).ok, true);
    const saved = loadState().adminSettings.music;
    assert.deepEqual(saved.tracks.map((track) => track.id), [custom.id, "ascension-gate"]);
    assert.equal(saved.tracks[0].url, custom.url);
    assert.equal(saved.activeTrackId, custom.id);
    assert.equal(saved.keepSongAcrossPages, true);
    assert.equal(saved.volume, 0.2);
  }
});

test("malformed collection entries do not discard the valid fighter or progress", () => {
  values.set("jiuquest:v1", JSON.stringify({
    selectedFighterId: "existing",
    fighters: [null, { id: "existing", name: "Existing fighter", progress: { "basic-tackle": 9 } }],
    npcs: [null],
    adminSettings: { music: { tracks: [null, "Custom track"] } },
  }));
  const state = loadState();
  assert.equal(state.fighters[0].id, "existing");
  assert.equal(state.fighters[0].progress["basic-tackle"], 9);
  assert.ok(state.npcs.length);
  assert.ok(state.adminSettings.music.tracks.some((track) => track.title === "Custom track"));
  assert.equal(saveState(state).ok, true);
});
