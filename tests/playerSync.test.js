import test from 'node:test';
import assert from 'node:assert/strict';
import { playerSync } from '../src/playerSync.js';
import { cloudRoster, editFighter, matchFighterToUsername, renameActiveFighter, restoreRoster } from '../src/accountFighter.js';
import { leaderboardStats } from '../settings-service/leaderboard.js';
import { createNameFilter } from '../src/nameModeration.js';
import { createFighter, loadState, playerProgress, playerState, saveDeviceSettings, saveState } from '../src/storage.js';

test('a fresh username account personalizes the selected starter without changing its record or score', () => {
  const device = loadState();
  const user = { username: 'River Hawk', visibility: 'username' };
  const first = playerState(null, device, undefined, user);
  const [starter, ryon, gus] = first.fighters;
  assert.equal(first.selectedFighterId, starter.id);
  assert.equal(starter.id, device.selectedFighterId);
  assert.deepEqual(starter, { ...device.fighters[0], name: user.username, publicAlias: 'Gus',
    updatedAt: starter.updatedAt, createdAt: starter.createdAt });
  assert.equal(ryon.name, 'Ryon Gracie');
  assert.equal(gus.name, 'Gus');
  assert.equal(new Set(first.fighters.map(f => f.id)).size, 3);
  assert.equal(device.fighters[0].name, 'Gus');
  const save = cloudRoster(playerProgress(first), user);
  const baseline = leaderboardStats(playerProgress(device)).fighters[0];
  assert.deepEqual(leaderboardStats(save).fighters[0], { ...baseline, character: user.username });
  const again = playerState(restoreRoster(save), device, undefined, user);
  assert.deepEqual(again.fighters, first.fighters);
  const renamed = renameActiveFighter(again, user.username, 'New Name', 5);
  assert.equal(renamed.fighters[0].name, 'New Name');
  assert.equal(renamed.fighters[0].publicAlias, 'Gus');
});

test('guest imports personalize the active default starter and preserve training and custom names', () => {
  const device = loadState();
  const starter = device.fighters[0];
  starter.progress['hip-toss'] = 49;
  const options = { username: 'River Hawk', importGuest: true };
  const imported = playerState(null, device, undefined, options);
  assert.equal(imported.fighters[0].name, options.username);
  assert.equal(imported.fighters[0].progress['hip-toss'], 49);
  assert.equal(starter.name, 'Gus');
  assert.equal(playerState(null, device, undefined, { username: options.username }).fighters[0].progress['hip-toss'], 35);
  starter.name = 'Guest name';
  assert.equal(playerState(null, device, undefined, options).fighters[0].name, 'Guest name');
  const named = playerState(null, device, undefined, { ...options, claimedUsername: true });
  assert.equal(named.fighters[0].name, options.username);
  assert.equal(named.fighters[0].progress['hip-toss'], 49);
  assert.equal(starter.name, 'Guest name');
  starter.name = 'Gus';
  device.selectedFighterId = device.fighters[1].id;
  assert.deepEqual(playerState(null, device, undefined, options).fighters, device.fighters);
});

test('watched techniques follow their own fighter through guest import, private account sync and reload', async () => {
  const guest = loadState();
  const user = { username: 'Sky River', visibility: 'hidden' };
  guest.fighters[0].watchedTechniques = ['hip-toss'];
  const imported = playerState(null, guest, undefined, { ...user, importGuest: true });
  const save = cloudRoster(playerProgress(imported), user);
  const scores = leaderboardStats(save);
  let uploaded;
  const queue = playerSync({
    version: 1, saved: save, report() {},
    write: async ({ progress, version }) => {
      uploaded = structuredClone(progress);
      return { version: version + 1 };
    },
  });
  const edited = editFighter(imported.fighters[1], { watchedTechniques: ['triangle-choke'] }, 10);
  imported.fighters[1] = edited;
  queue.update(cloudRoster(playerProgress(imported), user));
  await queue.flush();
  assert.equal(queue.version, 2);
  assert.deepEqual(leaderboardStats(uploaded), scores);
  const restored = playerState(restoreRoster(uploaded), loadState(), undefined, user);
  assert.deepEqual(restored.fighters.map(fighter => fighter.watchedTechniques), [['hip-toss'], ['triangle-choke'], []]);
  assert.deepEqual(guest.fighters[1].watchedTechniques, []);
});

test('private starters and existing saves keep their own names and IDs', () => {
  const device = loadState();
  const user = { username: 'Private Player', visibility: 'hidden' };
  const fresh = playerState(null, device, undefined, user);
  const save = cloudRoster(playerProgress(fresh), user);
  assert.ok(!JSON.stringify(leaderboardStats(save)).includes(user.username));
  assert.deepEqual(playerState(restoreRoster(save), device, undefined, user).fighters, fresh.fighters);
  const restored = playerState(playerProgress(device), device, undefined, user);
  assert.equal(restored.selectedFighterId, device.selectedFighterId);
  assert.deepEqual(restored.fighters, device.fighters);
  assert.deepEqual(playerState(null, device, undefined, { username: 'Gus' }).fighters.map(f => f.name), ['Gus', 'Ryon Gracie']);
  assert.equal(playerState(null, device, undefined, { username: 'person@example.invalid' }).fighters[0].name, 'Gus');
});

test('accounts without a username start with Gus, and cloud rosters never replace guest fighters or device settings', t => {
  const guest = { fighters: [createFighter({ name: 'My Guest', wins: 8 })], gusStarterApplied: true };
  guest.selectedFighterId = guest.fighters[0].id;
  const values = new Map([['jiuquest:v1', JSON.stringify(guest)]]);
  const previous = globalThis.window;
  globalThis.window = { localStorage: { getItem: key => values.get(key), setItem: (k, v) => values.set(k,v) } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const device = loadState();
  assert.ok(saveState(device).ok);
  const first = playerState(null, device);
  assert.deepEqual(first.fighters.map(f => f.name), ['Gus','Ryon Gracie']);
  first.fighters[0].name = 'New player';
  first.fighters[0].wins++;
  first.adminSettings.algorithm.beltBonus = 7;
  assert.equal(saveDeviceSettings(first).ok, true);
  assert.deepEqual(loadState().fighters, device.fighters);
  assert.equal(loadState().adminSettings.algorithm.beltBonus, 7);
  const upload = playerProgress(first);
  assert.deepEqual(Object.keys(upload).sort(), ['fighters','gusStarterApplied','selectedFighterId']);
  const restored = playerState({ ...upload, npcs: [{name:'Wrong'}], adminSettings: { algorithm: { beltBonus: 999 } } }, loadState(), undefined, { username: 'New Login' });
  assert.equal(restored.fighters[0].wins, 76);
  assert.equal(restored.adminSettings.algorithm.beltBonus, 7);
  assert.deepEqual(restored.npcs, device.npcs);
  assert.deepEqual(restored.fighters.map(f => f.name), ['New player', 'Ryon Gracie', 'Gus']);
  assert.deepEqual(playerState(null, device).fighters.map(f => f.name), ['Gus','Ryon Gracie']);
});

test('username edits follow the selected ID, including adding a username and changing only its case', () => {
  const start = loadState();
  start.selectedFighterId = start.fighters[1].id;
  assert.equal(renameActiveFighter(start, 'Sky', 'Sky', 1), start);
  assert.equal(renameActiveFighter(start, 'Sky', null, 1), start);
  assert.equal(renameActiveFighter(start, null, 'sky@example.invalid', 1), start);
  const first = renameActiveFighter(start, null, 'Sky', 2);
  const next = renameActiveFighter(first, 'Sky', 'SKY', 3);
  assert.equal(next.fighters[0], start.fighters[0]);
  assert.deepEqual(next.fighters[1], {
    ...start.fighters[1], name: 'SKY', publicAlias: 'Ryon Gracie', updatedAt: 3,
  });
  const edited = editFighter(next.fighters[1], { name: 'Custom' }, 4);
  assert.deepEqual(edited, { ...start.fighters[1], name: 'Custom', updatedAt: 4 });
  assert.equal(editFighter(next.fighters[1], { giTop: '#111111' }, 4).publicAlias, 'Ryon Gracie');
});

test('adopting an existing username changes only the selected fighter and respects its public name', () => {
  const state = loadState();
  const selected = state.fighters[1];
  state.selectedFighterId = selected.id;
  const username = 'River Team';
  const next = matchFighterToUsername(state, username, 100);
  assert.equal(next.fighters[0], state.fighters[0]);
  assert.deepEqual(next.fighters[1], { ...selected, name: username, publicAlias: selected.name, updatedAt: 100 });
  const save = cloudRoster(playerProgress(next), { username, visibility: 'hidden' });
  assert.equal(leaderboardStats(save).fighters[1].character, selected.name);
  assert.equal(restoreRoster(save).fighters[1].name, username);
  assert.equal(matchFighterToUsername(state, 'Double  Space', 100), state);
  assert.equal(matchFighterToUsername(state, 'player@example.invalid', 100), state);
});

test('cloud saves preserve private names without publishing them in leaderboard data', () => {
  const user = { username: 'New Player', visibility: 'username' };
  const initial = loadState();
  const renamed = renameActiveFighter(initial, 'Old Player', user.username, 1);
  const progress = playerProgress(renamed);
  const shared = cloudRoster(progress, user);
  const stats = leaderboardStats(shared).fighters[0];
  assert.equal(stats.character, user.username);
  assert.equal(progress.fighters.length, 3);
  for (const visibility of ['hidden', 'email']) {
    const hidden = cloudRoster(shared, { ...user, visibility });
    const publicStats = leaderboardStats(hidden);
    assert.deepEqual(publicStats.fighters[0], { ...stats, character: 'Gus' });
    assert.ok(!JSON.stringify(publicStats).includes(user.username));
    assert.deepEqual(restoreRoster(JSON.parse(JSON.stringify(hidden))), progress);
    const restored = playerState(restoreRoster(hidden), initial);
    assert.deepEqual(restored.fighters, progress.fighters);
    assert.deepEqual(cloudRoster(playerProgress(restored), user), shared);
  }
  const custom = { ...progress.fighters[0], publicAlias: 'Spark' };
  const masked = cloudRoster({ fighters: [custom] }, { ...user, visibility: 'hidden' }, createNameFilter(['spark']));
  assert.equal(masked.fighters[0].name, 'Challenger');
  const sameName = { ...custom, publicAlias: '  NEW Player ' };
  const privateSave = cloudRoster({ fighters: [sameName] }, { ...user, visibility: 'hidden' });
  assert.equal(privateSave.fighters[0].name, 'Challenger');
});

test('renaming the extra Gus keeps all seven records within the account limit', () => {
  const initial = loadState();
  const six = Array.from({ length: 6 }, (_, index) => createFighter({ id: String(index), name: 'Player ' + index }));
  const full = playerState({ fighters: six, selectedFighterId: 'fighter-gus', gusStarterApplied: true }, initial);
  const renamed = renameActiveFighter(full, 'Old Player', 'New Player', 1);
  const restored = playerState(playerProgress(renamed), initial);
  assert.equal(restored.fighters.length, 7);
  assert.deepEqual(restored.fighters.slice(0, 6), six);
  assert.equal(restored.selectedFighterId, 'fighter-gus');
  assert.deepEqual(restored.fighters[6], renamed.fighters[6]);
});

test('a delayed save never overtakes a newer edit or updates another session', async () => {
  const edits = [];
  const { promise, resolve } = Promise.withResolvers();
  const saved = { count: 1 };
  const queue = playerSync({ version: 3, saved, report() {}, async write(input) {
    edits.push(input);
    if (edits.length === 1) await promise;
    return { version: input.version + 1 };
  } });
  queue.update({ count: 1 });
  await queue.flush();
  assert.equal(edits.length, 0);
  queue.update({ count: 2 });
  const saving = queue.flush();
  queue.update({ count: 3 });
  queue.update({ count: 4 });
  assert.ok(queue.dirty);
  resolve();
  await saving;
  assert.deepEqual(edits, [{ version: 3, progress: { count: 2 } }, { version: 4, progress: { count: 4 } }]);
  assert.equal(queue.version, 5);
  assert.equal(queue.dirty, false);
});

test('failed sync retains the latest edit and retries against the original version', async () => {
  let saved;
  const queue = playerSync({ version: 6, saved: {}, report() {}, async write(input) {
    if (!saved) { saved = input; throw new Error('Offline'); }
    saved = input;
    return { version: input.version + 1 };
  } });
  queue.update({ count: 4 });
  await queue.flush();
  assert.ok(queue.dirty);
  assert.equal(queue.error.message, 'Offline');
  queue.update({ count: 8 });
  await queue.flush();
  assert.deepEqual(saved, { version: 6, progress: { count: 8 } });
  assert.equal(queue.dirty, false);
  assert.equal(queue.error, null);
});
