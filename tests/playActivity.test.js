import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { playerHandler } from '../settings-service/players.js';

const build = 'e'.repeat(40);
const guest = () => ({ action: 'play-event', eventId: randomUUID(), guestId: randomUUID(),
  kind: 'match_start', mode: 'easy', test: false, build });
const hex = () => randomBytes(32).toString('hex');

function app(settings = {}, answer = { ok: true }) {
  const calls = [];
  const key = hex();
  const expires = String(Date.now() + 60000);
  const admin = expires + '.' + createHmac('sha256', key).update('jiuquest-moves:' + expires).digest('hex');
  const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: hex(), PLAYER_ACCOUNTS_ENABLED: 'true',
    ADMIN_SESSION_KEY: key, VERCEL: '1', ...settings };
  const api = playerHandler({ env, request: async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ path: new URL(url).pathname, ...body });
    if (body.action === 'rate') return Response.json({ limited: false });
    return Response.json(answer);
  } });
  async function post(body, token, extra = {}) {
    const headers = { 'content-type': 'application/json', origin: 'https://jiuquest.com',
      'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'VA',
      'x-vercel-forwarded-for': '192.0.2.9', 'x-vercel-ip-city': 'Testville',
      ...(token && { authorization: 'Bearer ' + token }), ...extra };
    const result = {};
    await api({ method: 'POST', body, headers }, {
      setHeader(k,v) { result[k] = v; },
      status(n) { result.status = n; return this; },
      json(data) { result.body = data; },
    });
    return result;
  }
  return { calls, post, admin };
}

test('guest event has only coarse edge geography, a bounded rate and a minimal receipt', async () => {
  const { calls, post } = app({}, { ok: true, extra: 'never expose this' });
  const { action, ...event } = guest();
  const response = await post({ action, ...event });
  assert.equal(response.status, 200);
  assert.equal(response['Cache-Control'], 'private, no-store');
  assert.deepEqual(response.body, { ok: true });
  assert.equal(calls[0].action, 'rate');
  assert.deepEqual(calls[1], { path: '/rest/v1/rpc/jq_play_activity', action,
    payload: { ...event, country: 'US', region: 'VA' } });
  assert.doesNotMatch(JSON.stringify(calls), /192\.0\.2\.9|Testville/);
});

test('signed-in matches and training use the existing session, never a submitted account ID', async () => {
  const { calls, post } = app();
  const { guestId, ...event } = guest();
  const token = hex();
  for (const result of ['win', 'loss']) {
    assert.equal((await post({ ...event, kind: 'match_complete', result }, token)).status, 200);
    assert.equal(calls.at(-1).payload.hash, createHash('sha256').update(token).digest('hex'));
    assert.ok(!JSON.stringify(calls).includes(token));
  }
  const { mode, ...training } = event;
  for (const result of ['pass', 'fail']) {
    assert.equal((await post({ ...training, kind: 'training_complete', technique: 'hip-toss', result }, token)).status, 200);
  }
  assert.equal((await post({ ...event, guestId }, token)).status, 400);
  assert.equal((await post(event, 'invalid')).status, 401);
  assert.equal((await app({}, { denied: true }).post(event, token)).status, 401);
});

test('malformed, spoofed, and unrecognized activity fields cannot be written', async () => {
  const { post, calls } = app();
  for (const patch of [{ eventId: 'id' }, { guestId: null }, { kind: 'custom' }, { mode: 'confidential' },
    { result: 'win' }, { kind: 'match_complete' }, { kind: 'training_complete', result: 'pass', technique: 'unknown', mode: undefined },
    { userId: randomUUID() }, { hash: hex() }, { country: 'US' }, { region: 'UT' }, { at: new Date() },
    { email: 'a@example.invalid' }, { build: 'custom' }, { test: 'yes' }]) {
    assert.equal((await post({ ...guest(), ...patch })).status, 400);
  }
  assert.equal((await post(guest(), null, { origin: 'https://example.invalid' })).status, 403);
  assert.equal(calls.length, 0);
});

test('locations are optional, and QA, browser automation and development never become ordinary traffic', async () => {
  const { calls, post } = app({ VERCEL: undefined });
  await post({ ...guest(), test: true });
  assert.equal(calls.at(-1).payload.test, true);
  assert.ok(!('country' in calls.at(-1).payload));
  await post(guest(), null, { 'user-agent': 'Mozilla/5.0 HeadlessChrome/144.0' });
  assert.equal(calls.at(-1).payload.test, true);
  await post({ ...guest(), build: 'development' });
  assert.equal(calls.at(-1).payload.test, true);
  const edge = app();
  await edge.post(guest(), null, { 'x-vercel-ip-country': 'invalid' });
  assert.ok(!('region' in edge.calls.at(-1).payload));
});

test('browser privacy signals and emergency pause suppress recording without blocking play', async () => {
  for (const [config, headers] of [[{}, { 'sec-gpc': '1' }], [{}, { dnt: '1' }], [{ PLAY_ACTIVITY_PAUSED: 'true' }, {}]]) {
    const { calls, post } = app(config);
    assert.equal((await post(guest(), null, headers)).status, 200);
    assert.equal(calls.length, 0);
  }
});

test('only a signed admin can query or classify, including when no events exist', async () => {
  const { post, admin, calls } = app();
  for (const body of [{ action: 'admin-play-history', days: 30, audience: 'players', identity: 'guest', page: 1,
    location: 'outside-utah', activity: 'matches' },
    { action: 'admin-play-classify', internal: false, id: randomUUID() }, { action: 'admin-play-flags', ids: [randomUUID()] }]) {
    assert.equal((await post(body)).status, 401);
    assert.equal((await post(body, hex())).status, 401);
    assert.equal((await post(body, admin)).status, 200);
  }
  assert.equal(calls.length, 3);
  for (const input of [{ days: 1000 }, { page: -1 }, { audience: 'public' }, { userId: 'invalid' }, { identity: 'staff' },
    { location: 'address' }, { activity: 'invalid' }]) {
    assert.equal((await post({ action: 'admin-play-history', ...input }, admin)).status, 400);
  }
  assert.equal((await post({ action: 'admin-play-flags', ids: Array(26).fill(randomUUID()) }, admin)).status, 400);
  assert.equal((await post({ action: 'admin-play-classify', id: randomUUID(), internal: 0 }, admin)).status, 400);
  assert.equal(calls.length, 3);
});
