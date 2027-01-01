import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsEvents } from '../settings-service/settingsEvents.js';

const endpoint = 'https://jiuquest-settings.vercel.app/api/settings-events';
const origin = 'https://jiuquest.com';

test('the live stream authenticates no players and exposes only revision numbers to the game origins', async () => {
  let listener;
  let releases = 0;
  const handle = settingsEvents(sub => {
    listener = sub;
    return () => { releases++; };
  });
  assert.equal(handle(new Request(endpoint)).status, 403);
  assert.equal(handle(new Request(endpoint, { headers: { origin: 'https://example.invalid' } })).status, 403);
  assert.equal(handle(new Request(endpoint, { method: 'POST', headers: { origin } })).status, 405);
  assert.equal(listener, undefined);
  const abort = new AbortController();
  const response = handle(new Request(endpoint, { headers: { origin }, signal: abort.signal }));
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const reader = response.body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await read(), /^retry:/);
  listener.ready();
  assert.equal(await read(), 'event: ready\ndata: {}\n\n');
  listener.change({ version: -1, rivalVersion: 0 });
  listener.change({ version: 8, rivalVersion: 2, music: { notes: 'private' } });
  assert.equal(await read(), 'event: settings\ndata: {"version":8,"rivalVersion":2}\n\n');
  abort.abort();
  listener.change({ version: 9, rivalVersion: 3 });
  listener.close();
  assert.equal((await reader.read()).done, true);
  assert.equal(releases, 1);
});

test('normal rotation, disconnect and broker loss all release the subscription', async () => {
  for (const reason of ['rotate', 'cancel', 'lost']) {
    let released = 0;
    const handle = settingsEvents(sub => {
      if (reason === 'lost') sub.close();
      return () => { released++; };
    }, { heartbeatMs: 10, lifetimeMs: 50 });
    const response = handle(new Request(endpoint, { headers: { origin } }));
    if (reason === 'cancel') await response.body.cancel();
    else {
      const data = await response.text();
      if (reason === 'rotate') assert.match(data, /event: pulse/);
    }
    assert.equal(released, 1);
  }
});
