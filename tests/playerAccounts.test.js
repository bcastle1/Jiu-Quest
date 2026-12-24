import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { settingsHandler } from '../settings-service/handler.js';
import { playerHandler } from '../settings-service/players.js';
import { createPlayer } from '../tools/create_player.mjs';

const random = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const origin = 'https://jiuquest.com';
const email = 'player@example.invalid';
const user = { id: randomUUID(), email, mustChangePassword: false };
const password = random();
const credentials = { email: ' Player@EXAMPLE.invalid ', password };
const upstream = { access_token: random(), refresh_token: random(), user: { id: user.id, email_confirmed_at: new Date().toISOString() } };
const session = { user, progress: null, version: 0 };
const fighter = { id: 'gus', name: 'Gus', wins: 75, losses: 45, matches: 120, progress: { 'hip-toss': 35 } };
const progress = { fighters: [fighter], selectedFighterId: fighter.id, gusStarterApplied: true };
const loginPath = '/auth/v1/token?grant_type=password';
const redirect = '?redirect_to=' + encodeURIComponent(origin + '/');
const signupPath = '/auth/v1/signup' + redirect;
const recoverPath = '/auth/v1/recover' + redirect;
const updatePath = '/auth/v1/admin/users/' + user.id;

test('trusted provisioning creates only new players and requires a password change', async () => {
  const env = { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SECRET_KEY: random(), JIUQUEST_TEMPORARY_PASSWORD: random() };
  let created = 0;
  const request = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/admin/users')) {
      assert.equal(body.email, email);
      assert.equal(body.password, env.JIUQUEST_TEMPORARY_PASSWORD);
      assert.deepEqual(body.app_metadata, { must_change_password: true });
      assert.equal(body.email_confirm, true);
      created++;
      return Response.json({ id: user.id, app_metadata: body.app_metadata });
    }
    assert.equal(body.action, 'admin-list');
    return Response.json({ total: created, players: created ? [{ ...user, confirmed: true }] : [] });
  };
  await createPlayer(email, env, request);
  await assert.rejects(createPlayer(email, env, request), /already exists/);
  assert.equal(created, 1);
});

async function post(handler, body, token, headers = {}, method = 'POST') {
  const result = { headers: {} };
  await handler({ method, body, headers: { origin, 'content-type': 'application/json', ...headers,
    ...(token && { authorization: 'Bearer ' + token }) } }, {
    setHeader(key, value) { result.headers[key] = value; },
    status(value) { result.status = value; return this; },
    json(value) { result.body = value; },
    end() {},
  });
  return result;
}

// All upstream requests stay in memory. Name Auth responses by path and RPCs by action.
function fixture(responses = {}, configuration = {}) {
  const env = {
    SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_' + random(),
    PLAYER_ACCOUNTS_ENABLED: 'true', ADMIN_SESSION_KEY: random(), ...configuration,
  };
  const calls = [];
  const handler = playerHandler({ env, async request(url, options) {
    const body = JSON.parse(options.body);
    const path = url.slice(env.SUPABASE_URL.length);
    const rpc = path === '/rest/v1/rpc/jq_player';
    const route = rpc ? body.action : path;
    calls.push({ route, method: options.method, input: rpc ? body.payload : body });
    const result = responses[route] ?? (route === 'rate' ? { limited: false } : Response.json({}, { status: 500 }));
    return result instanceof Response ? result.clone() : Response.json(result);
  } });
  const send = async (action, input = {}, token, headers, method) => {
    const result = await post(handler, { action, ...input }, token, headers, method);
    for (const secret of [env.SUPABASE_SECRET_KEY, env.ADMIN_SESSION_KEY, password, upstream.access_token, upstream.refresh_token]) {
      if (secret) assert.ok(!JSON.stringify(result).includes(secret), 'Private credentials must stay server-side');
    }
    return result;
  };
  return { env, calls, send };
}

test('player API requires an enabled backend, approved origin and bounded JSON request', async () => {
  for (const settings of [{ PLAYER_ACCOUNTS_ENABLED: undefined }, { SUPABASE_URL: 'http://invalid.test' }, { SUPABASE_SECRET_KEY: '' }]) {
    const { send, calls } = fixture({}, settings);
    assert.deepEqual((await send('status')).body, { enabled: false });
    assert.equal((await send('login', credentials)).status, 503);
    assert.equal(calls.length, 0);
  }
  const { send, calls } = fixture();
  const status = await send('status');
  assert.deepEqual(status.body, { enabled: true });
  assert.match(status.headers['Cache-Control'], /no-store/);
  const preflight = await send('status', {}, null, { origin: 'https://www.jiuquest.com' }, 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['Access-Control-Allow-Origin'], 'https://www.jiuquest.com');
  const rejected = await send('status', {}, null, { origin: 'https://unrelated.invalid' });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers['Access-Control-Allow-Origin'], undefined);
  assert.equal((await send('status', {}, null, {}, 'GET')).status, 405);
  assert.equal((await send('status', {}, null, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await send('save', { data: 'x'.repeat(128 * 1024) })).status, 413);
  assert.equal((await send('save', {}, null, { 'content-length': '200000' })).status, 413);
  assert.equal(calls.length, 0);
});

test('a mail outage pauses registration and reset requests without blocking existing players', async () => {
  const { send, calls } = fixture({ [loginPath]: upstream, login: session }, { PLAYER_EMAIL_PAUSED: 'true' });
  for (const action of ['register', 'forgot']) {
    const unavailable = await send(action, credentials);
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.body.message, /temporarily unavailable/);
  }
  assert.equal((await send('admin-reset', { id: user.id })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await send('login', credentials)).status, 200);
});

test('registration validates the password byte limit and does not expose duplicate accounts or Auth credentials', async () => {
  const { send, calls } = fixture({ [signupPath]: upstream });
  for (const input of [{ email: 'broken', password }, { email, password: 'short' }, { email, password: 'é'.repeat(37) }]) {
    assert.equal((await send('register', input)).status, 400);
  }
  assert.equal(calls.length, 0);
  const created = await send('register', { ...credentials, app_metadata: { admin: true }, redirect_to: 'https://unrelated.invalid' });
  assert.equal(created.status, 200);
  assert.deepEqual(calls.map(c => c.route), ['rate', signupPath]);
  assert.deepEqual(calls.at(-1).input, { email, password });
  const existing = fixture({ [signupPath]: Response.json({ error_code: 'user_already_exists' }, { status: 422 }) });
  assert.deepEqual(await existing.send('register', credentials), created);
});

test('locked players are denied even after successful Auth verification, with the same response as a bad password', async () => {
  const { send, calls } = fixture({ [loginPath]: upstream, login: { denied: true } });
  const locked = await send('login', credentials);
  assert.equal(locked.status, 401);
  assert.deepEqual(Object.keys(locked.body), ['message']);
  assert.equal(calls.at(-1).route, 'login');
  const { hash, ...verified } = calls.at(-1).input;
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(verified, { valid: true, email, id: user.id });
  const bad = fixture({ [loginPath]: Response.json({ error_code: 'invalid_credentials' }, { status: 400 }), login: { denied: true } });
  assert.deepEqual(await bad.send('login', { ...credentials, valid: true, id: user.id }), locked);
  assert.deepEqual(bad.calls.at(-1).input, { email, valid: false });
  const mismatch = fixture({ [loginPath]: upstream, login: { user: { ...user, id: randomUUID() } } });
  assert.deepEqual(await mismatch.send('login', credentials), locked);
});

test('only the session hash identifies the owner on read, versioned save and logout', async () => {
  const responses = { [loginPath]: upstream, login: session, session, save: { version: 1 }, logout: { ok: true } };
  const { send, calls } = fixture(responses);
  const loggedIn = await send('login', credentials);
  const { token, ...account } = loggedIn.body;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual(account, session);
  const hash = digest(token);
  assert.equal(calls.at(-1).input.hash, hash);
  const extra = { id: randomUUID(), email: 'other@example.invalid', hash: random(), token: random() };
  assert.equal((await send('session', extra)).status, 401);
  assert.deepEqual((await send('session', extra, token)).body, session);
  assert.deepEqual(calls.at(-1).input, { hash });
  const save = { version: 0, progress };
  assert.deepEqual((await send('save', { ...extra, ...save }, token)).body, { version: 1 });
  assert.deepEqual(calls.at(-1).input, { hash, ...save });
  responses.save = { conflict: true };
  assert.equal((await send('save', save, token)).status, 409);
  responses.save = { denied: true };
  assert.equal((await send('save', save, token)).status, 401);
  assert.equal((await send('logout', extra, token)).status, 200);
  assert.deepEqual(calls.at(-1).input, { hash });
  assert.ok(!JSON.stringify(calls).includes(token));
  responses.session = { denied: true };
  assert.equal((await send('session', {}, token)).status, 401);
});

test('malformed saves never reach the database, but six saved fighters plus Gus fit', async () => {
  const { send, calls } = fixture({ save: { version: 4 } });
  const token = random();
  const fighters = Array.from({ length: 6 }, (_, i) => ({ ...fighter, id: 'player-' + i, name: 'Player ' + i }));
  for (const version of [-1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await send('save', { version, progress }, token)).status, 400);
  }
  const invalidRosters = [
    [], [null], [fighter, fighter], [fighter, ...fighters, { ...fighter, id: 'extra' }],
    [{ ...fighter, wins: -1 }], [{ ...fighter, progress: { move: 51 } }], [{ ...fighter, progress: { move: '50' } }],
  ];
  for (const invalid of [
    null, [], { ...progress, adminSettings: {} }, { ...progress, selectedFighterId: 'missing' },
    ...invalidRosters.map(fighters => ({ ...progress, fighters })),
  ]) {
    assert.equal((await send('save', { version: 3, progress: invalid }, token)).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await send('save', { version: 3, progress: { ...progress, fighters: [...fighters, fighter] } }, token)).status, 200);
});

test('recovery requests conceal account existence, and only the verified recovery identity gets a new password', async () => {
  const tokenHash = random();
  const responses = { [recoverPath]: {}, '/auth/v1/verify': upstream, [updatePath]: {}, 'password-reset': { ok: true } };
  const { send, calls } = fixture(responses);
  const sent = await send('forgot', credentials);
  assert.equal(sent.status, 200);
  assert.deepEqual(calls.map(c => c.route), ['rate', 'rate', recoverPath]);
  assert.deepEqual(calls.at(-1).input, { email });
  for (const status of [400, 429]) {
    responses[recoverPath] = Response.json({}, { status });
    assert.deepEqual(await send('forgot', credentials), sent);
  }
  const reset = { tokenHash, password, id: randomUUID(), email: 'other@example.invalid' };
  assert.equal((await send('reset', { ...reset, tokenHash: 'invalid' })).status, 400);
  assert.equal((await send('reset', reset)).status, 200);
  assert.deepEqual(calls.slice(-3), [
    { route: '/auth/v1/verify', method: 'POST', input: { type: 'recovery', token_hash: tokenHash } },
    { route: updatePath, method: 'PUT', input: { password, app_metadata: { must_change_password: false } } },
    { route: 'password-reset', method: 'POST', input: { id: user.id } },
  ]);
  for (const status of [400, 403]) {
    responses['/auth/v1/verify'] = Response.json({ error_code: 'otp_expired' }, { status });
    assert.equal((await send('reset', reset)).status, 400);
    assert.equal(calls.at(-1).route, '/auth/v1/verify');
  }
});

test('password changes require the current password for the signed-in player and record failed checks', async () => {
  const token = random();
  const input = { currentPassword: random(), password, id: randomUUID(), email: 'other@example.invalid' };
  const responses = { session, [loginPath]: upstream, [updatePath]: {}, 'password-reset': { ok: true }, login: { denied: true } };
  const { send, calls } = fixture(responses);
  assert.equal((await send('change', input, token)).status, 200);
  assert.deepEqual(calls.map(c => c.route), ['session', 'rate', loginPath, updatePath, 'password-reset']);
  assert.deepEqual(calls[2].input, { email, password: input.currentPassword });
  responses[loginPath] = Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
  assert.equal((await send('change', input, token)).status, 400);
  assert.deepEqual(calls.at(-1), { route: 'login', method: 'POST', input: { email, valid: false } });
});

test('only a signed settings-admin session can list players, change lockout, unlock or request a reset', async () => {
  const list = { players: [user], total: 1, limit: 10 };
  const { send, env, calls } = fixture({ 'admin-list': list, 'admin-limit': { limit: 5 }, 'admin-unlock': { ok: true },
    'admin-reset': { email }, [recoverPath]: {} });
  for (const action of ['admin-list', 'admin-limit', 'admin-unlock', 'admin-reset']) {
    for (const token of [undefined, 'local', random()]) {
      assert.equal((await send(action, { id: user.id, page: 1, limit: 5 }, token)).status, 401);
    }
  }
  const code = random();
  const salt = randomBytes(16).toString('hex');
  env.ADMIN_CODE_VERIFIER = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
  const { token } = (await post(settingsHandler({ env }), { code })).body;
  assert.ok(token);
  assert.equal((await send('admin-list', { page: 0 }, token)).status, 400);
  assert.equal((await send('admin-reset', { id: 'invalid' }, token)).status, 400);
  for (const limit of [0, 101, 2.5, '10']) assert.equal((await send('admin-limit', { limit }, token)).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual((await send('admin-list', { page: 1, search: 'player' }, token)).body, list);
  assert.deepEqual(calls.at(-1).input, { page: 1, search: 'player' });
  assert.equal((await send('admin-limit', { limit: 5 }, token)).status, 200);
  assert.deepEqual(calls.at(-1).input, { limit: 5 });
  assert.equal((await send('admin-unlock', { id: user.id }, token)).status, 200);
  assert.equal((await send('admin-reset', { id: user.id, email: 'other@example.invalid' }, token)).status, 200);
  assert.deepEqual(calls.slice(-3).map(c => c.route), ['admin-reset', 'rate', recoverPath]);
  assert.deepEqual(calls.at(-1).input, { email });
});

test('rate limits and upstream errors stop login without reflecting provider details', async () => {
  const responses = { rate: { limited: true } };
  const { send, calls } = fixture(responses);
  assert.equal((await send('login', credentials)).status, 429);
  assert.deepEqual(calls.map(c => c.route), ['rate']);
  assert.match(calls[0].input.key, /^[a-f0-9]{64}$/);
  responses.rate = { limited: false };
  responses[loginPath] = Response.json({ message: password }, { status: 500 });
  assert.equal((await send('login', credentials)).status, 503);
  assert.equal(calls.at(-1).route, loginPath);
});
