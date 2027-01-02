import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { playerHandler } from '../settings-service/players.js';

const token = randomBytes(32).toString('hex');
const tab = randomUUID();
const join = { mode: 'join', tab };
const roster = { players: [], guests: 1 };

function fixture(response = roster, limited = false) {
  const calls = [];
  const api = playerHandler({
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: randomUUID(), PLAYER_ACCOUNTS_ENABLED: 'true' },
    readSettings: async () => ({ snapshot: { blockedWords: ['blocked'] } }),
    request: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ path: new URL(url).pathname, ...body });
      return Response.json(body.action === 'rate' ? { limited } : response);
    },
  });
  async function post(input, auth, headers = {}) {
    const result = {};
    await api({ method: 'POST', body: { action: 'presence', ...input }, headers: {
      origin: 'https://jiuquest.com', 'content-type': 'application/json', ...(auth && { authorization: 'Bearer ' + auth }), ...headers,
    } }, {
      setHeader(key, value) { result[key] = value; },
      status(status) { result.status = status; return this; },
      json(body) { result.body = body; },
    });
    return result;
  }
  return { post, calls };
}

test('any viewer can read the full roster without joining or receiving private fields', async () => {
  const players = Array.from({ length: 40 }, (_, i) => ({ name: 'Player ' + i, id: randomUUID(), email: 'hidden@test.invalid', mine: true }));
  const { post, calls } = fixture({ players, guests: 3, history: ['private'] });
  const result = await post({ mode: 'list' });
  assert.equal(result.status, 200);
  assert.equal(result['Cache-Control'], 'private, no-store');
  assert.deepEqual(result.body, { players: players.map(({ name }) => ({ name, mine: false })), guests: 3 });
  assert.equal(calls[0].action, 'rate');
  assert.deepEqual(calls[1], { path: '/rest/v1/rpc/jq_presence', action: 'list', payload: {} });
});

test('online identity is server-selected, session-bound, and moderated before display', async () => {
  const players = ['Sam Lee', 'blocked', 'email@test.invalid', 'abc\u202e', '', null].map((name, i) => ({ name, mine: !i }));
  const { post, calls } = fixture({ players, guests: 0 });
  const { body } = await post(join, token);
  assert.deepEqual(body.players[0], { name: 'Sam Lee', mine: true });
  assert.ok(body.players.slice(1).every(p => p.name === 'Challenger' && !p.mine));
  assert.deepEqual(calls.at(-1).payload, { tab, hash: createHash('sha256').update(token).digest('hex') });
  assert.ok(!JSON.stringify(calls).includes(token));
  assert.equal((await fixture({ denied: true }).post(join, token)).status, 401);
});

test('guests send only a tab ID, privacy signals are read-only, and leaving always works', async () => {
  const { post, calls } = fixture();
  assert.deepEqual((await post(join)).body, roster);
  assert.deepEqual(calls.at(-1).payload, { tab });
  for (const headers of [{ dnt: '1' }, { 'sec-gpc': '1' }]) {
    assert.equal((await post(join, null, headers)).status, 200);
    assert.deepEqual(calls.at(-1), { path: '/rest/v1/rpc/jq_presence', action: 'list', payload: {} });
    const exit = fixture({ ok: true, extra: 'not public' });
    assert.deepEqual((await exit.post({ mode: 'leave', tab }, null, headers)).body, { ok: true });
    assert.equal(exit.calls.at(-1).action, 'leave');
  }
});

test('reject invalid authorizations, spoofed data and malformed requests before the database', async () => {
  const { post, calls } = fixture();
  for (const patch of [{ tab: 123 }, { tab: 'abc' }, { mode: 'list' }, { mode: 'admin' },
    { name: 'Sam' }, { userId: randomUUID() }, { hash: token }, { expires: 1 }]) {
    assert.equal((await post({ ...join, ...patch })).status, 400);
  }
  assert.equal((await post(join, 'bad')).status, 401);
  assert.equal((await post(join, null, { origin: 'https://unrelated.invalid' })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await fixture(roster, true).post(join)).status, 429);
  assert.equal((await fixture({ players: [], guests: -1 }).post(join)).status, 503);
});
