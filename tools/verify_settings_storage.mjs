// Run inside the settings build using a disposable, private file. Use enough
// JSON to exercise the compression threshold that affected real rosters.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { del } from '@vercel/blob';
import { readSettings, writeSettings } from './settingsStore.js';

const file = 'diagnostics/settings-' + randomUUID() + '.json';
const initial = {
  availability: {}, version: 0, rivalVersion: 1,
  rivals: Array.from({ length: 50 }, (_, id) => ({ id: 'test-' + id, difficulty: 50, giPants: '#151922' })),
};
const read = () => readSettings(file);
const write = (snapshot, etag) => writeSettings(snapshot, etag, file);
assert.ok(await write(initial));
try {
  const first = await read();
  assert.deepEqual(first.snapshot, initial);
  const edited = structuredClone(initial);
  edited.rivals[2].giPants = '#a52a2a';
  edited.rivalVersion++;
  assert.ok(await write(edited, first.etag), 'Conditional roster edit failed');
  const second = await read();
  assert.deepEqual(second.snapshot, edited);
  assert.equal(await write(initial, first.etag), false, 'An outdated save was accepted');
  const settings = { ...edited, version: 1, arenaSeconds: 20 };
  assert.ok(await write(settings, second.etag), 'Conditional settings edit failed');
  assert.deepEqual((await read()).snapshot, settings);
  console.log('Verified consecutive character and settings saves and stale edit rejection.');
} finally {
  await del(file);
}
