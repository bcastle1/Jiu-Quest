import test from 'node:test';
import assert from 'node:assert/strict';
import { playerSync } from '../src/playerSync.js';
import { createFighter, loadState, playerProgress, playerState, saveDeviceSettings, saveState } from '../src/storage.js';

test('a new account starts with Gus, and cloud rosters never replace guest fighters or device settings', t => {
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
  const restored = playerState({ ...upload, npcs: [{name:'Wrong'}], adminSettings: { algorithm: { beltBonus: 999 } } }, loadState());
  assert.equal(restored.fighters[0].wins, 76);
  assert.equal(restored.adminSettings.algorithm.beltBonus, 7);
  assert.deepEqual(restored.npcs, device.npcs);
  assert.deepEqual(restored.fighters.map(f => f.name), ['New player', 'Ryon Gracie', 'Gus']);
  assert.deepEqual(playerState(null, device).fighters.map(f => f.name), ['Gus','Ryon Gracie']);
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
