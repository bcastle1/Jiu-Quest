import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  arenaOpponents, arenaStreaksFor, clearedProgress, createFighter, getBeltStatus, getStorageStatus, getTrainingTotals, guestFighterSaved, isMoveUnlocked,
  loadState, MAX_FIGHTERS, moderatedRoster, needsTechniqueVideo, pendingNameFilter, playerProgress, playerState, saveState, withArenaStreak, withMatchResult,
} from "../src/storage.js";
import { createNameFilter, defaultBlockedWords, normalizeBlockedWord } from "../src/nameModeration.js";
import { starterCreditFor, starterCredits } from "../src/starterCredits.js";
import { allMoves, promotionPaths, trainingStartPositions } from "../src/data/curriculum.js";
import { promotionAwards, promotionChallenge } from "../src/beltProgress.js";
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

test("a guest match can only switch builds on the same saved fighter", () => {
  const saved = loadState();
  assert.ok(saveState(saved).ok);
  assert.equal(guestFighterSaved(saved.selectedFighterId), true);
  const other = { ...saved, selectedFighterId: saved.fighters[1].id };
  assert.ok(saveState(other).ok);
  assert.equal(guestFighterSaved(saved.selectedFighterId), false);
  assert.equal(loadState().selectedFighterId, other.selectedFighterId);
  values.set("jiuquest:v1", "{");
  assert.equal(guestFighterSaved(saved.selectedFighterId), false);
});

test("one Arena streak follows the player through guest and account saves and fighter switches", () => {
  const state = loadState();
  const [first, second] = state.fighters;
  const streak = { moveId: "basic-kick", count: 3 };
  const saved = withArenaStreak(state, first.id, streak);
  assert.ok(saveState({ ...saved, selectedFighterId: second.id }).ok);
  const guest = loadState();
  const signedIn = playerState(playerProgress(guest), state);
  for (const roster of [guest, signedIn]) {
    assert.equal(roster.selectedFighterId, second.id);
    assert.deepEqual(roster.fighters.find(item => item.arenaStreak).arenaStreak, streak);
    const next = withArenaStreak(roster, second.id, { moveId: "hip-toss", count: 1 });
    assert.equal(next.fighters[0].arenaStreak, null);
    assert.equal(next.fighters[1].arenaStreak.count, 1);
    assert.deepEqual(next.fighters[1].progress, second.progress);
  }
  assert.ok(playerState(null, guest).fighters.every(item => !item.arenaStreak), "fresh account is independent");
  assert.equal(clearedProgress().arenaStreak, null);
  assert.equal(createFighter({ arenaStreak: { ...streak, count: -1 } }).arenaStreak, null);
  assert.equal(createFighter({ arenaStreak: { ...streak, count: 900 } }).arenaStreak.count, 3);
});

test("each opponent keeps a separate streak across fighter switches and guest and account saves", () => {
  const state = loadState();
  const [first, second] = state.fighters;
  const player = { moveId: "hip-toss", count: 3 };
  const punch = { moveId: "basic-punch", count: 3 };
  const kick = { moveId: "basic-kick", count: 1 };
  const ready = withArenaStreak(state, first.id, player, "rival-a", punch);
  assert.equal(withArenaStreak(ready, first.id, player, "rival-a", punch), ready);
  assert.equal(arenaStreaksFor(ready, "rival-b").opponentStreak, undefined);
  const switched = withArenaStreak(ready, second.id, player, "rival-b", kick);
  assert.ok(saveState(switched).ok);
  for (const roster of [loadState(), playerState(playerProgress(switched), state)]) {
    assert.deepEqual(arenaStreaksFor(roster, "rival-a"), { arenaStreak: player, opponentStreak: punch });
    assert.deepEqual(arenaStreaksFor(roster, "rival-b").opponentStreak, kick);
    const next = withArenaStreak(roster, second.id, roster.fighters[1].arenaStreak, "rival-a", kick);
    assert.deepEqual(arenaStreaksFor(next, "rival-a").opponentStreak, kick, "a capped player streak still saves a new reply");
    assert.deepEqual(arenaStreaksFor(roster, "rival-a").opponentStreak, punch);
  }
  assert.equal(arenaStreaksFor(playerState(null, loadState()), "rival-a").opponentStreak, undefined);
  assert.deepEqual(clearedProgress().opponentStreaks, {});
  const invalid = createFighter({ opponentStreaks: { "bad id": punch, constructor: punch, bad: { count: -1 } } });
  assert.deepEqual(invalid.opponentStreaks, {});
});

test("legacy fighter and rival names are moderated without changing selections, records or accepted spellings", () => {
  const state = loadState();
  const first = { ...state.fighters[0], name: "Star F.u-C_k!" };
  const second = { ...state.fighters[1], name: "Alex García" };
  const rival = { ...state.npcs[0], name: "B!tch King" };
  const legacy = { ...state, fighters: [first, second], npcs: [rival] };
  values.set("jiuquest:v1", JSON.stringify(legacy));
  for (const restored of [loadState(), playerState(legacy, legacy)]) {
    const [safe, clean] = restored.fighters;
    assert.equal(safe.name, "Challenger");
    assert.equal(restored.selectedFighterId, first.id);
    assert.equal(restored.npcs[0].name, "Challenger");
    assert.equal(restored.npcs[0].id, rival.id);
    assert.equal(clean.name, second.name);
    assert.deepEqual(safe.progress, first.progress);
    assert.equal(safe.wins, first.wins);
    assert.equal(safe.earnedBelt, first.earnedBelt);
  }
  assert.ok(saveState(legacy).ok);
  const saved = JSON.parse(values.get("jiuquest:v1"));
  assert.equal(saved.fighters[0].name, "Challenger");
  assert.equal(saved.npcs[0].name, "Challenger");
  assert.equal(createFighter({ name: "Sh!t Box" }).name, "Challenger");
});

test("shared word edits survive a guest reload and a player import, including removed defaults", () => {
  const allowed = createNameFilter(defaultBlockedWords.filter(word => word !== 'damn'));
  const guest = loadState();
  guest.fighters[1].name = 'Damn Good';
  guest.npcs = [{ ...guest.npcs[0], name: 'Damn Fast' }];
  assert.ok(saveState(guest, allowed).ok);
  const device = loadState(pendingNameFilter);
  const player = playerState(playerProgress(device), device, pendingNameFilter);
  for (const state of [device, player]) {
    const restored = moderatedRoster(state, allowed);
    assert.equal(restored.fighters[1].name, 'Damn Good');
    assert.equal(restored.npcs[0].name, 'Damn Fast');
    const blocked = moderatedRoster(state, createNameFilter(['damn']));
    assert.equal(blocked.fighters[1].name, 'Challenger');
    assert.equal(blocked.npcs[0].name, 'Challenger');
    assert.equal(state.fighters[1].name, 'Damn Good');
  }
});

test("blocked words are literal, and broad rules cannot duplicate the required starter", () => {
  assert.equal(normalizeBlockedWord('  Míx-eD_ 42  '), 'mixed42');
  assert.equal(normalizeBlockedWord('.*'), '');
  assert.throws(() => createNameFilter(['.*']));
  const filter = createNameFilter(['g']);
  assert.ok(filter.containsProfanity('Gus'));
  const first = moderatedRoster(loadState(), filter);
  assert.ok(saveState(first, filter).ok);
  const saved = loadState(filter);
  assert.deepEqual(saved.fighters.map(f => f.name), ['Gus', 'Challenger']);
  assert.equal(playerProgress(saved).fighters.length, 2);
});

test("local and synced profiles ignore retired match starts without changing stance or progress", () => {
  const legacy = loadState();
  const fighter = legacy.fighters[0];
  fighter.stance = "karate stance";
  for (const position of ["kneeling", "mount-top", "guard-bottom"]) {
    fighter.startPose = position;
    values.set("jiuquest:v1", JSON.stringify(legacy));
    for (const restored of [loadState(), playerState(legacy, legacy)]) {
      assert.deepEqual(restored.fighters[0], { ...fighter, startPose: "standing" });
    }
  }
});

test("older outcome weights gain submission speed without changing accuracy or losing a saved zero", () => {
  values.set("jiuquest:v1", JSON.stringify({ adminSettings: { algorithm: { stepAccuracy: 2 } } }));
  const state = loadState();
  assert.equal(state.adminSettings.algorithm.stepAccuracy, 2);
  assert.equal(state.adminSettings.algorithm.submissionSpeed, 1);
  state.adminSettings.algorithm.submissionSpeed = 0;
  assert.ok(saveState(state).ok);
  assert.equal(loadState().adminSettings.algorithm.submissionSpeed, 0);
});

test("Gus keeps ten learned techniques and his record but needs to watch each film before combat", () => {
  const { fighters, selectedFighterId, adminSettings: { algorithm } } = loadState();
  const gus = fighters.find(fighter => fighter.id === selectedFighterId);
  assert.equal(gus.name, "Gus");
  assert.equal(fighters.find(fighter => fighter.id === "fighter-ryon").matches, 0);
  assert.deepEqual([gus.wins, gus.losses, gus.matches], [75, 45, 120]);
  assert.deepEqual(getTrainingTotals(gus), { attempts: 300, learned: 10, mastered: 1 });
  assert.deepEqual(getTrainingTotals(createFighter({ name: "Gus" })), { attempts: 0, learned: 0, mastered: 0 });
  const rank = getBeltStatus(gus);
  assert.deepEqual([rank.belt, rank.stripes, rank.paths.blue.learned, rank.paths.blue.total], ["white", 2, 10, 19]);
  const arena = allMoves.filter(move => isMoveVisible({}, move, "arena"));
  assert.deepEqual(arena.filter(move => isMoveUnlocked(gus, move)).map(move => move.id), ["basic-punch", "basic-kick"]);
  const learned = arena.filter(move => move.type !== "basic" && gus.progress[move.id] >= 5);
  assert.equal(learned.length, 10);
  assert.ok(learned.some(move => move.starts.includes(gus.startPose)));
  for (const move of learned) {
    assert.ok(needsTechniqueVideo(gus, move), move.id);
    assert.ok(isMoveUnlocked({ ...gus, watchedTechniques: [move.id] }, move), move.id);
    assert.ok(moveSurfaces.every(surface => isMoveVisible({}, move, surface)), move.id);
    assert.ok(move.starts.some(position => trainingStartPositions.includes(position)), move.id);
  }
  const visible = allMoves.filter(move => isMoveVisible({}, move, "insights"));
  assert.equal(visibleBlueProgress(gus, visible).learned, 10);
  assert.equal(matchPoints(gus.matches, algorithm), 1.2);
  assert.equal(trainingPoints(gus.progress["double-leg-takedown"], algorithm), 20);
  assert.equal(trainingPoints(gus.progress["double-ankle-sweep"], algorithm), 6);
});

test("the Training film and five reps can be completed in either order, independently for each move", () => {
  const toss = allMoves.find(move => move.id === "hip-toss");
  const shot = allMoves.find(move => move.id === "double-leg-takedown");
  const punch = allMoves.find(move => move.id === "basic-punch");
  const preview = allMoves.find(move => move.preview);
  const fighter = createFighter({ watchedTechniques: [toss.id], progress: { [shot.id]: 50, [toss.id]: 4 } });
  assert.equal(needsTechniqueVideo(fighter, toss), false);
  assert.equal(isMoveUnlocked(fighter, toss), false);
  fighter.progress[toss.id]++;
  assert.equal(isMoveUnlocked(fighter, toss), true);
  assert.equal(needsTechniqueVideo(fighter, shot), true);
  assert.equal(isMoveUnlocked(fighter, shot), false);
  fighter.watchedTechniques.push(shot.id);
  assert.equal(isMoveUnlocked(fighter, shot), true);
  assert.equal(needsTechniqueVideo(fighter, punch), false);
  assert.equal(isMoveUnlocked(fighter, punch), true);
  assert.equal(needsTechniqueVideo(fighter, preview), false);
  assert.equal(isMoveUnlocked(fighter, preview), false);
  fighter.progress[preview.id] = 5;
  assert.equal(isMoveUnlocked(fighter, preview), true);
});

test("old rosters retain reps and rank, and only valid completed lessons survive a save or reset", () => {
  const old = loadState();
  const [gus, ryon] = old.fighters;
  const toss = allMoves.find(move => move.id === "hip-toss");
  delete gus.watchedTechniques;
  ryon.watchedTechniques = "hip-toss";
  values.set("jiuquest:v1", JSON.stringify(old));
  const local = loadState();
  for (const restored of [local, playerState(playerProgress(old), loadState())]) {
    assert.deepEqual(restored.fighters.map(fighter => fighter.watchedTechniques), [[], []]);
    assert.deepEqual(restored.fighters[0].progress, gus.progress);
    assert.deepEqual(getBeltStatus(restored.fighters[0]), getBeltStatus(gus));
    assert.equal(isMoveUnlocked(restored.fighters[0], toss), false);
  }
  local.fighters[0].watchedTechniques = [null, 7, "basic-punch", toss.id, "unknown", toss.id, { id: toss.id }];
  local.fighters[1].watchedTechniques = ["double-leg-takedown"];
  assert.ok(saveState(local).ok);
  const reloaded = loadState();
  assert.deepEqual(reloaded.fighters[0].watchedTechniques, [toss.id]);
  assert.ok(isMoveUnlocked(reloaded.fighters[0], toss));
  Object.assign(reloaded.fighters[0], clearedProgress());
  assert.ok(saveState(reloaded).ok);
  assert.deepEqual(loadState().fighters.map(fighter => fighter.watchedTechniques), [[], ["double-leg-takedown"]]);
});

const completed = (...paths) => Object.fromEntries(paths.flatMap(path => promotionPaths[path]).map(id => [id, 5]));
const won = { finished: true, matchPlayerWins: true };
const lostMatch = { finished: true, matchPlayerWins: false };
const blueRival = { id: "rival-blue", belt: "blue" };
const purpleRival = { id: "rival-purple", belt: "purple" };
const winAgainst = (fighter, opponent) =>
  withMatchResult(fighter, won, "easy", 1, promotionChallenge(fighter, opponent), opponent);

test("the final rep earns the fourth stripe and only a later match win earns the belt", () => {
  const fighter = createFighter({ progress: { ...completed("blue"), "hip-toss": 4 } });
  const before = getBeltStatus(fighter);
  assert.deepEqual([before.belt, before.stripes, before.ready], ["white", 3, false]);
  const earlyMatch = promotionChallenge(fighter, purpleRival);
  assert.equal(earlyMatch, null);
  const earlyWin = winAgainst(fighter, purpleRival);
  assert.equal(earlyWin.wins, 1);
  earlyWin.progress["hip-toss"]++;
  const ready = getBeltStatus(earlyWin);
  assert.deepEqual([ready.belt, ready.stripes, ready.ready, ready.nextThreshold], ["white", 4, true, null]);
  assert.deepEqual(promotionAwards(before, ready), [{ belt: "white", stripes: 4 }]);
  const challenge = promotionChallenge(earlyWin, blueRival);
  assert.ok(challenge);
  assert.equal(withMatchResult(earlyWin, won, "easy", 2, earlyMatch).earnedBelt, "white",
    "training during a suspended match cannot turn it into a promotion match");
  assert.equal(withMatchResult(earlyWin, { ...won, finished: false }, "easy", 2, challenge), earlyWin);
  const loss = withMatchResult(earlyWin, { finished: true, matchPlayerWins: false }, "easy", 2, challenge);
  assert.deepEqual([loss.earnedBelt, loss.losses, getBeltStatus(loss).stripes], ["white", 1, 4]);
  const winner = winAgainst(loss, blueRival);
  const promoted = getBeltStatus(winner);
  assert.deepEqual([promoted.belt, promoted.stripes, promoted.ready], ["blue", 0, false]);
  assert.deepEqual(promotionAwards(ready, promoted), [{ belt: "blue", stripes: 0 }]);
  assert.deepEqual(promotionAwards(promoted, promoted), []);
  assert.deepEqual(promotionAwards(promoted, ready), []);
});

test("a challenge requires the right fighter, target and opponent, and each belt needs its own win", () => {
  const fighter = createFighter({ progress: completed("blue", "purple") });
  const white = getBeltStatus(fighter);
  const lower = { id: "rival-white", belt: "white", stripes: 4 };
  for (const rival of [lower, {}, null, { belt: "unknown" }]) {
    assert.equal(promotionChallenge(fighter, rival), null);
  }
  assert.equal(winAgainst(fighter, lower).earnedBelt, "white");
  const challenge = promotionChallenge(fighter, purpleRival);
  assert.ok(challenge);
  const other = createFighter({ progress: fighter.progress });
  assert.equal(withMatchResult(other, won, "easy", 1, challenge).earnedBelt, "white");
  assert.equal(withMatchResult(fighter, won, "easy", 1, { ...challenge, belt: "white" }).earnedBelt, "white");
  const first = withMatchResult(fighter, won, "easy", 1, challenge);
  const blue = getBeltStatus(first);
  assert.deepEqual([blue.belt, blue.stripes, blue.target, blue.ready], ["blue", 4, "purple", true]);
  assert.deepEqual(promotionAwards(white, blue), [{ belt: "blue", stripes: 0 }, { belt: "blue", stripes: 4 }]);
  assert.equal(withMatchResult(first, won, "easy", 1, challenge).earnedBelt, "blue", "a stale challenge cannot award the next belt");
  assert.equal(winAgainst(first, blueRival).earnedBelt, "blue");
  const second = winAgainst(first, purpleRival);
  const purple = getBeltStatus(second);
  assert.deepEqual([purple.belt, purple.stripes, second.wins], ["purple", 0, 2]);
  assert.deepEqual(promotionAwards(blue, purple), [{ belt: "purple", stripes: 0 }]);
});

test("guest rivals cover missing ranks without changing saved opponents or replacing the winner's opponent", () => {
  const { npcs } = loadState();
  const fighter = createFighter({ progress: completed("blue", "purple") });
  assert.deepEqual(arenaOpponents(npcs, getBeltStatus(fighter)), npcs, "Dante already qualifies for Blue");
  const custom = [npcs[0]];
  const choices = arenaOpponents(custom, getBeltStatus(fighter));
  assert.equal(choices.at(-1).belt, "blue");
  assert.equal(custom.length, 1);
  const guest = choices.at(-1);
  const lost = withMatchResult(fighter, lostMatch, "traditional", 1, promotionChallenge(fighter, guest), guest);
  assert.equal(lost.rivalDifficultyLost, 3, "a Blue promotion guest fights at 58");
  assert.equal(lost.earnedBelt, "white");
  const promoted = winAgainst(fighter, choices.at(-1));
  assert.equal(promoted.rivalDifficultyWon, 58 - 20);
  const purple = arenaOpponents(npcs, getBeltStatus(promoted)).at(-1);
  assert.equal(purple.belt, "purple");
  assert.equal(purple.promotionGuest, true);
  const final = winAgainst(promoted, purple);
  assert.equal(final.earnedBelt, "purple");
  assert.equal(final.rivalDifficultyWon, (58 - 20) + (70 - 20));
  assert.ok(arenaOpponents(npcs, getBeltStatus(final), purple).some(npc => npc.id === purple.id));
  assert.deepEqual(arenaOpponents(npcs, getBeltStatus(final)), npcs);
  assert.ok(npcs.every(npc => !npc.promotionGuest));
});

test("old saves keep completed belts while new, pending and reset fighters remain independent across reloads", () => {
  const oldBlue = createFighter({ id: "old-blue", progress: completed("blue") });
  const oldPurple = createFighter({ id: "old-purple", progress: completed("blue", "purple") });
  const oldWhite = createFighter({ id: "old-white", wins: 20, matches: 20, progress: completed("purple") });
  for (const previous of [oldBlue, oldPurple, oldWhite]) delete previous.earnedBelt;
  const pending = createFighter({ id: "pending", progress: completed("blue", "purple") });
  const saved = { fighters: [oldBlue, oldPurple, oldWhite, pending], selectedFighterId: pending.id, gusStarterApplied: true };
  values.set("jiuquest:v1", JSON.stringify(saved));
  const device = loadState();
  const cloud = playerState(saved, device);
  for (const state of [device, cloud]) {
    assert.deepEqual(state.fighters.slice(0, 4).map(f => f.earnedBelt), ["blue", "purple", "white", "white"]);
    assert.deepEqual(state.fighters.slice(0, 4).map(f => getBeltStatus(f).rank), [5, 10, 0, 4]);
  }
  device.fighters[3] = winAgainst(device.fighters[3], purpleRival);
  device.fighters[1] = { ...device.fighters[1], ...clearedProgress() };
  Object.assign(device.fighters[2].progress, completed("blue"));
  assert.ok(saveState(device).ok);
  for (const state of [loadState(), playerState(playerProgress(device), device)]) {
    assert.equal(state.selectedFighterId, pending.id);
    assert.deepEqual(state.fighters.slice(0, 4).map(f => f.earnedBelt), ["blue", "white", "white", "blue"]);
    assert.deepEqual(state.fighters.slice(0, 4).map(f => getBeltStatus(f).rank), [5, 0, 4, 9]);
  }
});

test("empty paths and previews stay locked even after a win over a higher belt", (t) => {
  t.mock.property(promotionPaths, "brown", []);
  t.mock.property(promotionPaths, "black", []);
  const fighter = createFighter({ earnedBelt: "purple", progress: completed("blue", "purple") });
  const purple = getBeltStatus(fighter);
  assert.deepEqual([purple.target, purple.ready, purple.nextThreshold], ["brown", false, null]);
  fighter.progress["brown-pressure-pass"] = fighter.progress["black-leg-drag"] = 50;
  const rival = { id: "black-rival", belt: "black" };
  assert.deepEqual(getBeltStatus(winAgainst(fighter, rival)), purple);
  promotionPaths.black.push("black-leg-drag");
  assert.equal(getBeltStatus({ ...fighter, earnedBelt: "black" }).belt, "purple", "an empty Brown path blocks Black");
  promotionPaths.brown.push("brown-pressure-pass");
  fighter.progress["brown-pressure-pass"] = 4;
  assert.equal(getBeltStatus(fighter).nextThreshold, 1);
  assert.equal(winAgainst(fighter, rival).earnedBelt, "purple");
  fighter.progress["brown-pressure-pass"]++;
  const brown = winAgainst(fighter, rival);
  assert.equal(brown.earnedBelt, "brown");
  assert.equal(winAgainst(brown, rival).earnedBelt, "black");
});

test("every path awards four quarters before promotion and stops after the final belt", (t) => {
  for (const belt of ["blue", "purple", "brown", "black"]) {
    t.mock.property(promotionPaths, belt, Array.from({ length: 4 }, (_, i) => belt + i));
  }
  let fighter = createFighter({ progress: { black0: 5 } });
  for (const [current, target] of [["white", "blue"], ["blue", "purple"], ["purple", "brown"], ["brown", "black"]]) {
    for (let i = target === "black" ? 1 : 0; i < 4; i++) {
      const status = getBeltStatus(fighter);
      assert.deepEqual([status.belt, status.stripes, status.target, status.nextThreshold], [current, i, target, i + 1]);
      fighter.progress[target + i] = 5;
      assert.deepEqual(promotionAwards(status, getBeltStatus(fighter)), [{ belt: current, stripes: i + 1 }]);
    }
    const ready = getBeltStatus(fighter);
    fighter = winAgainst(fighter, { id: target, belt: target });
    const awards = promotionAwards(ready, getBeltStatus(fighter));
    if (target === "brown") assert.deepEqual(awards, [{ belt: "brown", stripes: 0 }, { belt: "brown", stripes: 1 }]);
    else assert.deepEqual(awards, [{ belt: target, stripes: 0 }]);
  }
  const final = getBeltStatus(fighter);
  assert.deepEqual([final.belt, final.stripes, final.promotions, final.earnedStripes, final.rank], ["black", 0, 4, 16, 20]);
  assert.ok(!final.target && !final.ready);
});

test("saved rival stripes are whole numbers capped at four", () => {
  const state = loadState();
  state.npcs.forEach((npc, i) => { npc.stripes = [5, -1, 2.6][i]; });
  assert.ok(saveState(state).ok);
  assert.deepEqual(loadState().npcs.map(npc => npc.stripes), [4, 0, 2]);
});

test("Arena credit follows the configured weights, five-rep tiers and existing caps", () => {
  const weights = { trainingBonus: 1.5, matchBonus: 0.5 };
  assert.deepEqual([4, 5, 9, 10, 50, 51].map(n => trainingPoints(n, weights)), [0, 3, 3, 6, 30, 30]);
  assert.deepEqual([0, 120, 1000, 1001].map(n => matchPoints(n, weights)), [0, 0.6, 5, 5]);
});

test("finished matches count once per result, assigning modes only to known results", () => {
  const start = createFighter({ wins: 2, losses: 1, matches: 3 });
  const win = { finished: true, matchPlayerWins: true };
  const loss = { finished: true, matchPlayerWins: false };
  assert.equal(withMatchResult(start, { finished: false, matchPlayerWins: true }, "legendary", 1), start);
  assert.equal(withMatchResult(start, { finished: true, matchPlayerWins: null }, "easy", 2), start);
  const easy = withMatchResult(start, win, "easy", 3);
  assert.deepEqual(withMatchResult(start, win, "easy", 3), easy, "replaying the React updater is pure");
  assert.deepEqual(start.winsByMode, { easy: 0, traditional: 0, legendary: 0 });
  const lost = withMatchResult(easy, loss, "legendary", 4);
  const medium = withMatchResult(lost, win, "traditional", 5);
  const hard = withMatchResult(medium, win, "legendary", 6);
  const final = withMatchResult(hard, win, "legendary", 7);
  assert.deepEqual([final.matches, final.wins, final.losses], [8, 6, 2]);
  assert.deepEqual(final.winsByMode, { easy: 1, traditional: 1, legendary: 2 });
  assert.deepEqual(final.lossesByMode, { easy: 0, traditional: 0, legendary: 1 });
  assert.equal(final.rivalDifficultyWon, 0, "historical wins without opponent ratings earn no rival bonus");
  assert.equal(final.rivalDifficultyLost, 0, "losses without opponent ratings earn no rival bonus");
  const upload = playerProgress({ fighters: [final], selectedFighterId: final.id });
  assert.deepEqual(playerState(upload, loadState()).fighters[0], final);
});

test("rival wins preserve the difficulty fought independently of Arena mode and later Admin changes", () => {
  const state = loadState();
  assert.deepEqual(state.fighters.map(fighter => fighter.rivalDifficultyWon), [0, 0]);
  const start = state.fighters[0];
  const rival = { ...state.npcs[0], difficulty: 97 };
  const easy = withMatchResult(start, won, "easy", 1, null, rival);
  assert.equal(easy.rivalDifficultyWon, 77);
  assert.deepEqual(withMatchResult(start, won, "easy", 1, null, rival), easy, "React can replay the same updater");
  rival.difficulty = 20;
  const traditional = withMatchResult(easy, won, "traditional", 2, null, rival);
  assert.equal(traditional.rivalDifficultyWon, 77);
  rival.difficulty = 98;
  const legendary = withMatchResult(traditional, won, "legendary", 3, null, rival);
  assert.equal(legendary.rivalDifficultyWon, 155);
  assert.deepEqual(legendary.winsByMode, { easy: 1, traditional: 1, legendary: 1 });
  const lost = withMatchResult(legendary, { ...won, matchPlayerWins: false }, "legendary", 4, null, rival);
  assert.equal(lost.rivalDifficultyWon, 155);
  for (const result of [{ ...won, finished: false }, { ...won, matchPlayerWins: null }]) {
    assert.equal(withMatchResult(lost, result, "legendary", 5, null, rival), lost);
  }
  state.fighters[0] = lost;
  assert.ok(saveState(state).ok);
  for (const restored of [loadState(), playerState(playerProgress(state), loadState())]) {
    assert.deepEqual(restored.fighters.map(fighter => fighter.rivalDifficultyWon), [155, 0]);
  }
});

test("each loss earns whole difficulty steps for the actual opponent, separately from the mode", () => {
  const state = loadState();
  const [start] = state.fighters;
  const none = { easy: 0, traditional: 0, legendary: 0 };
  assert.deepEqual(start.lossesByMode, none);
  assert.equal(start.rivalDifficultyLost, 0);
  const rival = { ...state.npcs[0], difficulty: 29 };
  const lose = (fighter, mode) => withMatchResult(fighter, lostMatch, mode, 1, null, rival);
  const easy = lose(start, "easy");
  assert.deepEqual(lose(start, "easy"), easy, "replaying the React updater is pure");
  assert.deepEqual(start.lossesByMode, none);
  const twice = lose(easy, "traditional");
  assert.equal(twice.rivalDifficultyLost, 0, "partial steps never combine across matches");
  rival.difficulty = 30;
  const firstStep = lose(twice, "legendary");
  assert.equal(firstStep.rivalDifficultyLost, 1);
  rival.difficulty = 98;
  for (const result of [{ ...lostMatch, finished: false }, { ...lostMatch, matchPlayerWins: null }]) {
    assert.equal(withMatchResult(firstStep, result, "legendary", 1, null, rival), firstStep);
  }
  const max = lose(firstStep, "easy");
  assert.equal(max.rivalDifficultyLost, 8);
  rival.difficulty = 20;
  const min = lose(max, "traditional");
  assert.equal(min.rivalDifficultyLost, 8);
  rival.difficulty = 59;
  const other = lose(min, "unknown");
  assert.equal(other.rivalDifficultyLost, 11);
  const final = withMatchResult(other, won, "legendary", 2, null, rival);
  assert.equal(final.losses, start.losses + 6);
  assert.equal(final.rivalDifficultyWon, 39);
  assert.deepEqual(final.winsByMode, { easy: 0, traditional: 0, legendary: 1 });
  state.fighters[0] = final;
  assert.ok(saveState(state).ok);
  const upload = JSON.parse(JSON.stringify(playerProgress(state)));
  for (const restored of [loadState(), playerState(upload, loadState())]) {
    assert.deepEqual(restored.fighters.map(f => f.rivalDifficultyLost), [11, 0]);
    assert.deepEqual(restored.fighters.map(f => f.lossesByMode), [{ easy: 2, traditional: 2, legendary: 1 }, none]);
  }
});

test("missing or invalid rival difficulties never become bonus credit", () => {
  const fighter = createFighter({ wins: 8, matches: 8 });
  for (const opponent of [
    undefined, null, {}, { belt: "black" }, { promotionGuest: true, belt: "unknown" },
    ...[0, 19, 99, 98.1, 64.5, "74", true, null, NaN].map(difficulty => ({ belt: "blue", difficulty })),
  ]) {
    const after = withMatchResult(fighter, won, "traditional", 1, null, opponent);
    assert.equal(after.rivalDifficultyWon, 0);
    assert.equal(after.winsByMode.traditional, 1);
    const lost = withMatchResult(fighter, lostMatch, "traditional", 1, null, opponent);
    assert.equal(lost.rivalDifficultyLost, 0);
    assert.equal(lost.lossesByMode.traditional, 1);
  }
  const device = loadState();
  for (const invalid of [-1, 1.2, "10", null, undefined, 79]) {
    const roster = playerProgress(device);
    const first = { ...roster.fighters[0], wins: 76, matches: 121, rivalDifficultyWon: invalid };
    const restored = playerState({ ...roster, fighters: [first] }, device);
    assert.equal(restored.fighters[0].rivalDifficultyWon, 0, "starter wins cannot support a rival bonus");
  }
});

test("restored loss bonuses cannot exceed the losses earned beyond the starter record", () => {
  const device = loadState();
  const roster = playerProgress(device);
  const restore = (patch) => playerState({
    ...roster, fighters: [{ ...roster.fighters[0], losses: 46, matches: 121, ...patch }],
  }, device).fighters[0];
  const none = { easy: 0, traditional: 0, legendary: 0 };
  for (const invalid of [-1, 1.2, "1", null, undefined, 8]) {
    const fighter = restore({ lossesByMode: { traditional: invalid }, rivalDifficultyLost: invalid });
    assert.deepEqual(fighter.lossesByMode, none);
    assert.equal(fighter.rivalDifficultyLost, 0);
  }
  assert.deepEqual(restore({ lossesByMode: { easy: 1, legendary: 1 } }).lossesByMode, none);
  const starter = restore({ losses: 45, matches: 120, lossesByMode: { legendary: 1 }, rivalDifficultyLost: 1 });
  assert.deepEqual(starter.lossesByMode, none);
  assert.equal(starter.rivalDifficultyLost, 0);
  const earned = restore({ lossesByMode: { legendary: 1 }, rivalDifficultyLost: 7 });
  assert.deepEqual(earned.lossesByMode, { ...none, legendary: 1 });
  assert.equal(earned.rivalDifficultyLost, 7);
});

test("legacy starters retain customization and historical results without guessing mode or rating", () => {
  const roster = playerProgress(loadState());
  const [gus, ryon] = roster.fighters;
  for (const f of roster.fighters) {
    delete f.starterCredit;
    delete f.winsByMode;
    delete f.rivalDifficultyWon;
    delete f.lossesByMode;
    delete f.rivalDifficultyLost;
  }
  Object.assign(gus, { id: "legacy", name: "Renamed", matches: 122, wins: 76, losses: 46 });
  ryon.name = "Custom";
  roster.selectedFighterId = gus.id;
  const state = playerState(roster, loadState());
  assert.deepEqual(state.fighters.map(f => f.starterCredit), ["gus", "ryon", "gus"]);
  assert.equal(state.fighters[0].name, "Renamed");
  assert.equal(state.fighters[0].wins, 76);
  assert.equal(state.fighters[0].losses, 46);
  assert.deepEqual(state.fighters[0].winsByMode, { easy: 0, traditional: 0, legendary: 0 });
  assert.deepEqual(state.fighters[0].lossesByMode, { easy: 0, traditional: 0, legendary: 0 });
  assert.deepEqual(state.fighters.map(fighter => fighter.rivalDifficultyWon), [0, 0, 0]);
  assert.deepEqual(state.fighters.map(fighter => fighter.rivalDifficultyLost), [0, 0, 0]);
  assert.equal(starterCreditFor({ ...gus, matches: 0 }), undefined);
  assert.equal(starterCreditFor({ ...ryon, id: "other" }), undefined);
  assert.equal(starterCreditFor({ ...gus, progress: Object.fromEntries(allMoves.map(({ id }) => [id, 50])) }), undefined);
  assert.equal(starterCreditFor({ ...createFighter(), ...starterCredits.gus }), undefined);
});

test("clearing progress removes starter credit and mode bonuses through reload and subsequent play", () => {
  const state = loadState();
  const win = { finished: true, matchPlayerWins: true };
  const gus = withMatchResult(state.fighters[0], win, "legendary", 1, null, state.npcs[0]);
  assert.equal(gus.winsByMode.legendary, 1);
  assert.equal(gus.rivalDifficultyWon, 22);
  const lost = withMatchResult(gus, lostMatch, "legendary", 2, null, state.npcs[0]);
  assert.equal(lost.rivalDifficultyLost, 2);
  assert.equal(lost.lossesByMode.legendary, 1);
  state.fighters[0] = { ...lost, ...clearedProgress() };
  assert.ok(saveState(state).ok);
  const [cleared] = loadState().fighters;
  assert.equal(cleared.starterCredit, "cleared");
  assert.equal(getBeltStatus(cleared).rank, 0);
  assert.equal(getTrainingTotals(cleared).attempts, 0);
  assert.equal(cleared.matches, 0);
  assert.equal(cleared.rivalDifficultyWon, 0);
  assert.equal(cleared.rivalDifficultyLost, 0);
  assert.deepEqual(cleared.lossesByMode, { easy: 0, traditional: 0, legendary: 0 });
  const first = withMatchResult(cleared, win, "traditional", 3, null, { difficulty: 52 });
  assert.equal(first.rivalDifficultyWon, 32);
  assert.deepEqual(first.winsByMode, { easy: 0, traditional: 1, legendary: 0 });
  assert.equal(first.wins, 1);
  assert.equal(starterCreditFor({ ...first, ...starterCredits.gus }), "cleared");
  const next = withMatchResult(first, lostMatch, "easy", 4, null, { difficulty: 52 });
  assert.equal(next.rivalDifficultyLost, 3);
  assert.deepEqual(next.lossesByMode, { easy: 1, traditional: 0, legendary: 0 });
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
