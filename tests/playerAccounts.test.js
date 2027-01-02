import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { settingsHandler } from '../settings-service/handler.js';
import { playerHandler } from '../settings-service/players.js';
import { containsProfanity, fighterNameError } from '../src/nameModeration.js';
import { createPlayer } from '../tools/create_player.mjs';
import { leaderboardStats } from '../settings-service/leaderboard.js';
import { gusAppearance, savedAthleteAppearance } from '../src/athleteAppearance.js';
import { defaultLeaderboardWeights } from '../src/leaderboardWeights.js';
import { promotionPaths } from '../src/data/curriculum.js';

const random = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const origin = 'https://jiuquest.com';
const email = 'player@example.invalid';
const user = { id: randomUUID(), email, mustChangePassword: false };
const password = random();
const credentials = { email: ' Player@EXAMPLE.invalid ', password };
const upstream = { access_token: random(), refresh_token: random(), user: { id: user.id, email, email_confirmed_at: new Date().toISOString() } };
const session = { user, progress: null, version: 0 };
const fighter = { id: 'gus', name: 'Gus', wins: 75, losses: 45, matches: 120, progress: { 'hip-toss': 35 } };
const progress = { fighters: [fighter], selectedFighterId: fighter.id, gusStarterApplied: true };
const loginPath = '/auth/v1/token?grant_type=password';
const redirect = '?redirect_to=' + encodeURIComponent(origin + '/');
const signupPath = '/auth/v1/signup' + redirect;
const recoverPath = '/auth/v1/recover' + redirect;
const updatePath = '/auth/v1/admin/users/' + user.id;
const createPath = '/auth/v1/admin/users';
const invitePath = '/auth/v1/admin/generate_link';
const verifyPath = '/auth/v1/verify';
const claimPath = '/rest/v1/rpc/jq_claim_username';
const directoryPath = '/rest/v1/rpc/jq_player_directory';
const username = 'gus_7-1';
const alias = username + '@players.jiuquest.invalid';
const namedAccount = { ...upstream.user, email: alias };
const mailPaused = { PLAYER_EMAIL_PAUSED: 'true' };
const mailEndpoint = 'https://api.resend.com/emails';
const mailEnabled = {
  PLAYER_EMAIL_PAUSED: 'false', PLAYER_EMAIL_FROM: 'accounts@jiuquest.com', RESEND_API_KEY: 're_' + random(),
};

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
function fixture(responses = {}, configuration = {}, snapshot = {}) {
  const env = {
    SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_' + random(),
    PLAYER_ACCOUNTS_ENABLED: 'true', ADMIN_SESSION_KEY: random(), ...configuration,
  };
  const calls = [];
  const handler = playerHandler({ env, readSettings: async () => ({ snapshot }), async request(url, options) {
    const body = JSON.parse(options.body);
    const path = url.startsWith(env.SUPABASE_URL + '/') ? url.slice(env.SUPABASE_URL.length) : url;
    const rpc = path === '/rest/v1/rpc/jq_account';
    const route = rpc ? body.action : path;
    if (url === mailEndpoint) {
      assert.ok(new Headers(options.headers).get('Authorization') === 'Bearer ' + env.RESEND_API_KEY);
      assert.ok(!JSON.stringify(options).includes(env.SUPABASE_SECRET_KEY));
    }
    calls.push({ route, method: options.method, input: rpc ? body.payload : body });
    const result = responses[route] ?? (route === 'rate' ? { limited: false } :
      route === 'lookup' ? { email: null } : Response.json({}, { status: 500 }));
    return result instanceof Response ? result.clone() : Response.json(result);
  } });
  const send = async (action, input = {}, token, headers, method) => {
    const result = await post(handler, { action, ...input }, token, headers, method);
    for (const secret of [env.SUPABASE_SECRET_KEY, env.ADMIN_SESSION_KEY, env.RESEND_API_KEY, password, upstream.access_token, upstream.refresh_token]) {
      if (secret) assert.ok(!JSON.stringify(result).includes(secret), 'Private credentials must stay server-side');
    }
    return result;
  };
  return { env, calls, send };
}

async function adminToken(env) {
  const code = random();
  const salt = randomBytes(16).toString('hex');
  env.ADMIN_CODE_VERIFIER = salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex');
  const { token } = (await post(settingsHandler({ env }), { code })).body;
  assert.ok(token);
  return token;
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

test('a mail outage pauses email registration and reset requests without blocking existing players', async () => {
  const { send, calls } = fixture({ [loginPath]: upstream, login: { ...session, user: { ...user, username } } }, mailPaused);
  assert.deepEqual((await send('status')).body, { enabled: true, emailPaused: true });
  for (const action of ['register', 'forgot']) {
    const unavailable = await send(action, credentials);
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.body.message, /temporarily unavailable/);
  }
  assert.equal((await send('admin-reset', { id: user.id })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await send('login', credentials)).status, 200);
});

test('public username registration and login work without mail and keep internal aliases private', async () => {
  const stored = { ...session, user: { ...user, email: alias } };
  const responses = { [createPath]: namedAccount, [loginPath]: { ...upstream, user: namedAccount }, login: stored, session: stored };
  const { send, calls } = fixture(responses, mailPaused);
  const input = { username: ' GUS_7-1 ', password, id: randomUUID(), email_confirm: true,
    app_metadata: { admin: true, must_change_password: true }, role: 'service_role' };
  const created = await send('register', input);
  assert.equal(created.status, 200);
  assert.deepEqual(Object.keys(created.body), ['message']);
  assert.ok(!created.body.message.includes(alias));
  assert.deepEqual(calls.map(c => c.route), ['rate', 'lookup', createPath]);
  assert.deepEqual(calls.at(-1).input, { email: alias, password, email_confirm: true,
    app_metadata: { must_change_password: false, username: input.username.trim() } });
  responses.lookup = { email: alias };
  const login = await send('login', input);
  assert.equal(login.status, 200);
  assert.deepEqual(calls.at(-2).input, { email: alias, password });
  const { token, ...account } = login.body;
  assert.deepEqual(calls.at(-1).input, { email: alias, id: user.id, valid: true, hash: digest(token) });
  assert.deepEqual(account, { ...session, user: { id: user.id, username, mustChangePassword: false }, emailPaused: true });
  assert.deepEqual((await send('session', {}, token)).body, account);
  responses.login = { denied: true };
  assert.equal((await send('login', input)).status, 401);
});

test('single spaces survive registration and case-insensitive login without exposing the Auth address', async () => {
  const name = 'The Mat Hero';
  const address = 'the.mat.hero@players.jiuquest.invalid';
  const account = { ...namedAccount, email: address };
  const responses = { [createPath]: account, [loginPath]: { user: account },
    login: { ...session, user: { ...user, username: name, email: address } } };
  const { send, calls } = fixture(responses);
  assert.equal((await send('register', { username: ' ' + name + ' ', password })).status, 200);
  assert.deepEqual(calls.at(-2).input, { username: name });
  assert.deepEqual(calls.at(-1).input, { email: address, password, email_confirm: true,
    app_metadata: { must_change_password: false, username: name } });
  responses.lookup = { email: address };
  const input = { username: 'THE mat Hero', password };
  const login = await send('login', input);
  assert.equal(login.status, 200);
  assert.deepEqual(calls.at(-3).input, { username: input.username });
  assert.deepEqual(calls.at(-2).input, { email: address, password });
  assert.deepEqual(login.body.user, { id: user.id, username: name, mustChangePassword: false });
  assert.equal((await send('register', input)).status, 409);
  assert.equal((await send('login', { email: address, password })).status, 400);
});

test('username moderation checks whole names and embedded words without matching common innocent names', () => {
  for (const name of ['Fuck', 'FUCKtheWorld', 'GoFuCk123', 'Mat S-h_i T7', '123bullsh1t', 'b1tchGuard',
    'BigA55', 'GrappleAsshole', 'Jackass', 'dumbass', 'FuuuuCkk99', 'F7U7C7K', 'A S S', 'DamnGood',
    'ClassShit', 'Classic Bitch', 'TheD1ck', 'ScunthorpeFuck', 'GoP0rnGo', 'BlueN1gger7', 'Xc-u-n-tX']) {
    assert.ok(containsProfanity(name), name);
  }
  for (const name of ['Erik Castle', 'Player 7', 'Mat Champion 7', 'Classic Guard', 'PassMaster', 'Bass',
    'Class Act', 'Compass', 'Scunthorpe', 'Cassie', 'Michelle', 'Mitchell', 'Dickinson', 'Hancock',
    'Scrappy', 'Spicy Guard', 'Hello World', 'Glass', 'BJJ Assassin', 'Guard Pass', 'A B', 'A1_B2-C3']) {
    assert.equal(containsProfanity(name), false, name);
  }
});

test('public and Admin creation and profile edits reject embedded profanity before changing an identity', async () => {
  const { env, calls, send } = fixture({ session, [loginPath]: upstream });
  const admin = await adminToken(env);
  const name = 'TheFuCkMaster';
  for (const action of ['register', 'admin-add', 'profile']) {
    const result = await send(action, { username: name, password, currentPassword: password,
      visibility: 'hidden' }, action === 'admin-add' ? admin : random());
    assert.equal(result.status, 400);
    assert.match(result.body.message, /without profanity/);
    assert.ok(!result.body.message.includes(name));
  }
  assert.deepEqual(calls.map(c => c.route), ['rate', 'session']);
});

test('a published word blocks embedded usernames and fighters even if a player submits an empty list', async () => {
  const { env, calls, send } = fixture({ session, [loginPath]: upstream }, {}, { blockedWords: ['spark'] });
  const admin = await adminToken(env);
  const input = { username: 'Best Sp-ArK7', password, currentPassword: password, visibility: 'hidden', blockedWords: [] };
  for (const action of ['register', 'admin-add', 'profile']) {
    assert.equal((await send(action, input, action === 'admin-add' ? admin : random())).status, 400);
  }
  const roster = { ...progress, fighters: [{ ...fighter, name: 'Super Spárk Hero' }] };
  const result = await send('save', { version: 0, progress: roster, blockedWords: [] }, random());
  assert.equal(result.status, 400);
  assert.equal(result.body.message, fighterNameError);
  assert.deepEqual(calls.map(c => c.route), ['rate', 'session']);
});

test('the same player service applies additions and removals to old saves and cached standings', async () => {
  const snapshot = { blockedWords: ['spark'] };
  const row = { place: 1, name: 'Spark King', character: 'Blue Spark', score: 25, fighterId: fighter.id };
  const stored = { ...session, user: { ...user, username: row.name }, progress: { ...progress, fighters: [{ ...fighter, name: row.character }] } };
  const { send } = fixture({ session: stored, login: stored, [loginPath]: upstream,
    leaderboard: { leaders: [row], self: row, roster: [row] } }, {}, snapshot);
  for (const blocked of [true, false]) {
    if (!blocked) snapshot.blockedWords = [];
    const { body: login } = await send('login', credentials);
    const current = await send('session', {}, login.token);
    const character = blocked ? 'Challenger' : row.character;
    for (const save of [login, current.body]) {
      assert.deepEqual(save.progress.fighters[0], { ...fighter, name: character });
    }
    const { body: board } = await send('leaderboard', {}, login.token);
    for (const entry of [board.leaders[0], board.self, board.roster[0]]) {
      assert.equal(entry.character, character);
      assert.equal(entry.name, blocked ? null : row.name);
      assert.equal(entry.score, row.score);
    }
  }
});

test('removing a default word allows it in registration, progress and saved leaderboard stats', async () => {
  const name = 'DamnGood';
  const account = { ...namedAccount, email: 'damngood@players.jiuquest.invalid' };
  const { send, calls } = fixture({ [createPath]: account, save: { version: 1 } }, {}, { blockedWords: [] });
  assert.ok(containsProfanity(name));
  assert.equal((await send('register', { username: name, password })).status, 200);
  const roster = { ...progress, fighters: [{ ...fighter, name }] };
  assert.equal((await send('save', { version: 0, progress: roster }, random())).status, 200);
  assert.equal(calls.at(-1).input.stats.fighters[0].character, name);
});

test('existing players can still log in, hide or replace blocked names without publishing them', async () => {
  const name = 'badAss9';
  const legacy = { ...session, user: { ...user, username: name, visibility: 'username' } };
  const responses = { login: legacy, lookup: { email }, [loginPath]: upstream, session: legacy,
    profile: { user: { ...legacy.user, visibility: 'hidden' } },
    leaderboard: { leaders: [{ place: 1, name }, { place: 2, name: 'Erik Castle' }] } };
  const { send } = fixture(responses);
  const login = await send('login', { username: name, password });
  assert.equal(login.status, 200);
  const { token } = login.body;
  assert.deepEqual((await send('leaderboard')).body.leaders.map(row => row.name), [null, 'Erik Castle']);
  assert.equal((await send('profile', { username: name, visibility: 'hidden' }, token)).status, 200);
  assert.equal((await send('profile', { username: name, visibility: 'username' }, token)).status, 400);
  responses.profile = { user: { ...legacy.user, username: 'Guard Pass' } };
  assert.equal((await send('profile', { username: 'Guard Pass', visibility: 'username', currentPassword: password }, token)).status, 200);
});

test('new passwords accept eight digits or longer text and reject seven characters before using a link', async () => {
  const { send, calls } = fixture({ [createPath]: namedAccount });
  const digits = '08462731';
  for (const action of ['register', 'accept-signup', 'accept-invite', 'reset', 'change']) {
    const input = { username, password: digits.slice(1), currentPassword: password, tokenHash: random() };
    const result = await send(action, input, random());
    assert.equal(result.status, 400);
    assert.match(result.body.message, /at least 8 characters/);
  }
  assert.equal(calls.length, 0);
  for (const value of [digits, 'abcdefgh', password]) {
    assert.equal((await send('register', { username, password: value })).status, 200);
    assert.equal(calls.at(-1).input.password, value);
  }
});

test('username registration validates input and never overwrites an existing account', async () => {
  const responses = {};
  const { send, calls } = fixture(responses);
  for (const invalid of [null, 123, 'ab', 'a'.repeat(25), '_name', ' ', 'a b' + 'c'.repeat(22),
    'two  spaces', 'a.b', 'a\tb', 'a\nb', 'a\u00a0b', email, alias]) {
    assert.equal((await send('register', { username: invalid, password })).status, 400);
    assert.equal((await send('login', { username: invalid, password })).status, 400);
  }
  for (const input of [{ username, password: 'short' }, { username, password: 'é'.repeat(37) }]) {
    assert.equal((await send('register', input)).status, 400);
  }
  for (const action of ['register', 'login', 'forgot']) {
    assert.equal((await send(action, { email: ' ' + alias.toUpperCase() + ' ', password })).status, 400);
  }
  assert.equal(calls.length, 0);
  for (const error_code of ['email_exists', 'user_already_exists']) {
    responses[createPath] = Response.json({ error_code, message: password }, { status: 422 });
    assert.equal((await send('register', { username, password })).status, 409);
  }
  responses[createPath] = { ...namedAccount, email };
  assert.equal((await send('register', { username, password })).status, 503);
  responses.rate = { limited: true };
  assert.equal((await send('register', { username, password })).status, 429);
  assert.deepEqual(calls.map(c => c.route), [...Array(3).fill(['rate', 'lookup', createPath]).flat(), 'rate']);
});

test('Auth-managed registration requires a username and claims it only on confirmed login', async () => {
  const { send, calls } = fixture({ [signupPath]: upstream });
  for (const input of [credentials, { email: 'broken', username, password }, { email, username, password: 'short' }, { email, username, password: 'é'.repeat(37) }]) {
    assert.equal((await send('register', input)).status, 400);
  }
  assert.equal(calls.length, 0);
  const created = await send('register', { ...credentials, username, app_metadata: { admin: true }, redirect_to: 'https://unrelated.invalid' });
  assert.equal(created.status, 200);
  assert.deepEqual(calls.map(c => c.route), ['rate', 'lookup', signupPath]);
  assert.deepEqual(calls.at(-1).input, { email, password, data: { signup_username: username } });
  const existing = fixture({ [signupPath]: Response.json({ error_code: 'user_already_exists' }, { status: 422 }) });
  assert.deepEqual(await existing.send('register', { ...credentials, username }), created);
  const native = fixture({ [loginPath]: { ...upstream, user: { ...upstream.user, user_metadata: { signup_username: username } } },
    login: session, [claimPath]: { user: { ...user, username, visibility: 'username' }, version: 0 } });
  const result = await native.send('login', credentials);
  assert.equal(result.body.user.username, username);
  assert.equal(native.calls.at(-1).input.payload.hash, digest(result.body.token));
});

function deliveryFixture(type = 'invite', players = []) {
  const link = { id: user.id, email, verification_type: type, hashed_token: random(), action_link: 'https://unrelated.invalid/' };
  const responses = {
    'admin-list': { players, total: players.length, limit: 10 }, 'admin-reset': { email },
    [directoryPath]: { players, total: players.length, limit: 10 },
    [invitePath]: link, [mailEndpoint]: { id: randomUUID() },
    [verifyPath]: upstream, [updatePath]: {}, 'password-reset': { ok: true },
  };
  return { ...fixture(responses, mailEnabled), responses, link };
}

function checkDelivery(calls, link, fragment, name) {
  const messages = calls.filter(c => c.route === mailEndpoint);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].method, 'POST');
  const mail = messages[0].input;
  assert.deepEqual(mail.to, [email]);
  assert.equal(mail.from, 'JiuQuest <accounts@jiuquest.com>');
  assert.ok(mail.subject && !mail.subject.includes(link.hashed_token));
  const url = origin + '/#' + fragment + '=' + (fragment === 'reset' ? '' : user.id + '.') + link.hashed_token +
    (name ? '&username=' + encodeURIComponent(name) : '');
  assert.ok(mail.text.split('\n').includes(url) && mail.html.includes('href="' + url.replaceAll('&', '&amp;') + '"'));
  for (const value of [password, link.action_link, mailEnabled.RESEND_API_KEY]) assert.ok(!JSON.stringify(mail).includes(value));
  assert.deepEqual(calls.find(c => c.route === invitePath).input, { email, type: link.verification_type });
}

test('email signup carries the username across devices and claims it only after email verification', async () => {
  const { send, calls, responses, link } = deliveryFixture();
  const username = 'River Hawk';
  assert.equal((await send('status')).body.emailDelivery, true);
  const created = await send('register', { email: credentials.email, username: ' ' + username + ' ', redirect_to: link.action_link });
  assert.equal(created.status, 200);
  assert.deepEqual(Object.keys(created.body), ['message']);
  assert.ok(!JSON.stringify(created).includes(link.hashed_token));
  checkDelivery(calls, link, 'signup', username);
  assert.ok(!calls.some(c => [updatePath, createPath, 'profile', 'login'].includes(c.route)));
  for (const state of [{ confirmed: true }, { archived: true }]) {
    calls.length = 0;
    responses['admin-list'].players = [{ ...user, ...state }];
    assert.deepEqual(await send('register', { email, username }), created);
    assert.ok(!calls.some(c => c.route === mailEndpoint || c.route === invitePath));
  }
  calls.length = 0;
  const activation = { tokenHash: user.id + '.' + link.hashed_token, password, username, email: 'unrelated@example.invalid' };
  Object.assign(responses, { login: session, profile: { user: { ...user, username, visibility: 'username' } }, logout: { ok: true } });
  const accepted = await send('accept-signup', activation);
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body, { username, message: 'Account created. Log in with your username or email.' });
  assert.deepEqual(calls.find(c => c.route === verifyPath).input, { type: 'invite', token_hash: link.hashed_token });
  assert.deepEqual(calls.slice(-5).map(c => c.route), [updatePath, 'password-reset', 'login', 'profile', 'logout']);
  const { hash } = calls.at(-1).input;
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(calls.at(-3).input, { email, id: user.id, valid: true, hash });
  assert.deepEqual(calls.at(-2).input, { hash, previous: '', username, visibility: 'username', confirmEmail: false });
  responses[verifyPath] = Response.json({ error_code: 'otp_expired' }, { status: 403 });
  assert.equal((await send('accept-signup', activation)).status, 400);
  assert.equal(calls.at(-1).route, verifyPath);
});

test('missing, invalid, blocked and unavailable signup names cannot send mail or consume a confirmation link', async () => {
  const { send, calls, responses, link } = deliveryFixture();
  const tokenHash = user.id + '.' + link.hashed_token;
  for (const name of [undefined, null, ' ', 'ab', 'a'.repeat(25), 'bad  name', email, 'TheFuCkMaster', 'Taken']) {
    if (name === 'Taken') responses.lookup = { email: 'taken@example.invalid' };
    const status = name === 'Taken' ? 409 : 400;
    assert.equal((await send('register', { email, username: name })).status, status);
    assert.equal((await send('accept-signup', { tokenHash, password, username: name })).status, status);
  }
  assert.ok(calls.every(c => ['lookup', 'rate'].includes(c.route)));
  responses.lookup = { email: null };
  responses[verifyPath] = { user: { ...upstream.user, id: randomUUID() } };
  assert.equal((await send('accept-signup', { tokenHash, password, username })).status, 400);
  assert.equal(calls.at(-1).route, verifyPath);
});

test('a last-moment username collision requires a replacement before returning a playable session', async () => {
  const { send, calls, responses, link } = deliveryFixture();
  Object.assign(responses, { login: session, profile: { taken: true }, logout: { ok: true } });
  const accepted = await send('accept-signup', { tokenHash: user.id + '.' + link.hashed_token, password, username });
  assert.ok(accepted.body.needsUsername && !accepted.body.token);
  assert.equal(calls.at(-1).route, 'logout');
  const metadata = calls.find(c => c.route === updatePath).input.app_metadata;
  responses[loginPath] = { ...upstream, user: { ...upstream.user, app_metadata: metadata } };
  const incomplete = await send('login', credentials);
  assert.ok(incomplete.body.needsUsername && !incomplete.body.token);
  assert.equal(calls.at(-1).route, 'logout');
  responses[claimPath] = { user: { ...user, username: 'New Name', visibility: 'username' }, version: 0 };
  const completed = await send('login', { ...credentials, signupUsername: 'New Name' });
  assert.equal(completed.body.user.username, 'New Name');
  assert.ok(completed.body.token);
  responses.login = { ...session, user: { ...user, username: 'Custom Name', visibility: 'hidden' }, progress };
  const returning = await send('login', { ...credentials, signupUsername: 'Unwanted' });
  assert.equal(returning.body.user.username, 'Custom Name');
  assert.equal(returning.body.user.visibility, 'hidden');
});

test('unnamed email players get no session until they choose an available username', async () => {
  const responses = { [loginPath]: upstream, login: { ...session, progress, version: 8 }, logout: { ok: true } };
  const { calls, send } = fixture(responses, mailPaused, { blockedWords: ['spark'] });
  const prompt = await send('login', credentials);
  assert.equal(prompt.status, 200);
  assert.deepEqual(prompt.body, { needsUsername: true, visibility: 'username',
    message: 'Choose an available username to finish logging in.' });
  assert.deepEqual(calls.at(-1).input, { hash: calls.at(-2).input.hash });
  for (const signupUsername of ['', null, 'ab', 'a  b', email, 'BrightSpark']) {
    assert.equal((await send('login', { ...credentials, signupUsername })).status, 400);
    assert.equal(calls.at(-1).route, 'logout');
  }
  responses.lookup = { email: 'taken@example.invalid' };
  const submitted = { ...credentials, signupUsername: 'Taken Name' };
  assert.equal((await send('login', submitted)).status, 409);
  assert.equal(calls.at(-1).route, 'logout');
  assert.ok(!calls.some(c => c.route === claimPath));
  responses.lookup = { email: null };
  for (const outcome of [{ taken: true }, { conflict: true }, { denied: true }]) {
    responses[claimPath] = outcome;
    const result = await send('login', submitted);
    assert.equal(result.status, outcome.denied ? 401 : 409);
    assert.ok(!result.body.token && !result.body.user && !result.body.progress);
    assert.equal(calls.at(-1).route, 'logout');
  }
  responses.login = { ...session, user: { ...user, mustChangePassword: true } };
  assert.equal((await send('login', credentials)).body.user.mustChangePassword, true);
  assert.equal(calls.at(-1).route, 'login');
});

test('the first username renames only the selected fighter and preserves progress and privacy', async () => {
  const username = 'River Fox';
  const active = { ...fighter, id: 'active', name: 'Old Champion', progress: { 'hip-toss': 41 }, wins: 19, matches: 64 };
  const roster = { ...progress, selectedFighterId: active.id, fighters: [fighter, active] };
  for (const visibility of ['username', 'hidden', 'email']) {
    const initial = { user: { ...user, username: null, visibility }, version: 7, progress: roster };
    const claimed = { user: { ...user, username, visibility }, version: 8 };
    const responses = { [loginPath]: { ...upstream, user: { ...upstream.user, user_metadata: { signup_username: 'Stale' } } },
      login: initial, logout: { ok: true }, [claimPath]: claimed };
    const { send, calls } = fixture(responses);
    assert.equal((await send('login', credentials)).body.needsUsername, true);
    const login = await send('login', { ...credentials, signupUsername: ' ' + username + ' ',
      visibility: 'email', id: randomUUID(), progress, version: 99 });
    assert.equal(login.status, 200);
    assert.deepEqual(login.body.user, claimed.user);
    assert.equal(login.body.version, 8);
    const { payload } = calls.at(-1).input;
    assert.equal(calls.at(-1).route, claimPath);
    assert.equal(payload.id, user.id);
    assert.equal(payload.hash, digest(login.body.token));
    assert.equal(payload.version, 7);
    assert.equal(payload.visibility, visibility);
    assert.deepEqual(payload.progress, login.body.progress);
    assert.equal(payload.progress.selectedFighterId, active.id);
    assert.deepEqual(payload.progress.fighters[0], fighter);
    const renamed = payload.progress.fighters[1];
    assert.deepEqual(renamed, { ...active, name: visibility === 'username' ? username : active.name,
      ...(visibility !== 'username' && { privateName: username }), publicAlias: active.name, updatedAt: renamed.updatedAt });
    assert.equal(payload.stats.fighters[1].character, renamed.name);
    assert.ok(!JSON.stringify(payload.stats).includes(email));
    responses.login = { ...claimed, progress: payload.progress };
    const next = await send('login', { ...credentials, signupUsername: 'Ignored' });
    assert.equal(next.body.user.username, username);
    assert.equal(next.body.version, 8);
    assert.equal(calls.at(-1).route, 'login');
  }
});

test('Admin can send a pending invitation directly without receiving the private link', async () => {
  const { send, calls, env, link } = deliveryFixture('invite', [{ ...user, confirmed: false }]);
  const input = { email, send: true, to: ['other@example.invalid'], redirect_to: link.action_link };
  assert.equal((await send('admin-invite', input)).status, 401);
  assert.equal(calls.length, 0);
  const token = await adminToken(env);
  assert.equal((await send('admin-list', { page: 1 }, token)).body.emailDelivery, true);
  const result = await send('admin-invite', input, token);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { sent: true, email });
  checkDelivery(calls, link, 'invite');
  calls.length = 0;
  env.PLAYER_EMAIL_PAUSED = 'true';
  assert.equal((await send('admin-invite', input, token)).status, 503);
  env.PLAYER_EMAIL_PAUSED = 'false';
  delete env.RESEND_API_KEY;
  assert.equal((await send('admin-invite', input, token)).status, 503);
  assert.ok(!calls.some(c => c.route === invitePath || c.route === mailEndpoint));
});

test('public and Admin reset emails target only the active confirmed player', async () => {
  const active = { ...user, confirmed: true, archived: false };
  const { send, calls, env, responses, link } = deliveryFixture('recovery', [active]);
  const sent = await send('forgot', { email });
  assert.equal(sent.status, 200);
  assert.ok(!JSON.stringify(sent).includes(link.hashed_token));
  checkDelivery(calls, link, 'reset');
  for (const players of [[], [{ ...active, email: 'other-' + email }], [{ ...active, archived: true }], [{ ...active, confirmed: false }]]) {
    calls.length = 0;
    responses['admin-list'].players = players;
    assert.deepEqual(await send('forgot', { email }), sent);
    assert.ok(!calls.some(c => c.route === mailEndpoint || c.route === invitePath));
  }
  calls.length = 0;
  responses['admin-list'].players = [active];
  const token = await adminToken(env);
  const reset = await send('admin-reset', { id: user.id, email: 'other@example.invalid' }, token);
  assert.equal(reset.status, 200);
  assert.ok(!JSON.stringify(reset).includes(link.hashed_token));
  checkDelivery(calls, link, 'reset');
});

test('delivery rejects recipient lists and keeps provider errors, credentials and links private', async () => {
  const { send, calls, env, responses, link } = deliveryFixture();
  const token = await adminToken(env);
  for (const address of [alias, email + '\r\nBcc: other@example.invalid', 'person,player@example.invalid', 'Player<' + email + '>']) {
    for (const action of ['register', 'forgot', 'admin-invite']) {
      assert.equal((await send(action, { email: address, send: true }, token)).status, 400);
    }
  }
  assert.ok(!calls.some(c => c.route === mailEndpoint || c.route === invitePath));
  responses[mailEndpoint] = Response.json({ message: [email, password, link.hashed_token, env.RESEND_API_KEY].join(' ') }, { status: 500 });
  const failed = await send('admin-invite', { email, send: true }, token);
  assert.equal(failed.status, 503);
  assert.ok(calls.some(c => c.route === mailEndpoint));
  assert.ok(!JSON.stringify(failed).includes(email));
  assert.ok(!JSON.stringify(failed).includes(link.hashed_token));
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

test('cloud saves reject offensive fighter names in every slot before writing scores or progress', async () => {
  const { send, calls } = fixture({ save: { version: 1 } });
  const token = random();
  const roster = name => ({ ...progress, fighters: [fighter, { ...fighter, id: 'other', name }] });
  for (const name of ['SuperFuCkHero', 'Bad A55', 'F.Ü-C_K', 'Champ Sh!t', 'F\u200bu\u200bc\u200bk',
    'The ＦＵＣＫ King', 'B1tchKing', 'Pí$$ Artist', 'Biiitch']) {
    const result = await send('save', { version: 0, progress: roster(name) }, token);
    assert.equal(result.status, 400, name);
    assert.equal(result.body.message, fighterNameError);
  }
  assert.equal(calls.length, 0);
  const clean = roster("Alex García O'Neill");
  assert.equal((await send('save', { version: 0, progress: clean }, token)).status, 200);
  assert.deepEqual(calls.at(-1).input.progress, clean);
});

test('cached standings and old account saves mask a flagged fighter without dropping its stats', async () => {
  const name = 'Guard Sh1t Pro';
  const stored = { ...session, user: { ...user, username: 'Guard Pass' }, progress: { ...progress, fighters: [{ ...fighter, name }] } };
  const row = { place: 1, name: 'Guard Pass', character: name, score: 25, wins: 1, matches: 1, fighterId: fighter.id };
  const { send } = fixture({ login: stored, session: stored, [loginPath]: upstream,
    leaderboard: { leaders: [row], self: row, roster: [row] } });
  const { body: login } = await send('login', credentials);
  const current = await send('session', {}, login.token);
  for (const save of [login, current.body]) {
    assert.deepEqual(save.progress.fighters[0], { ...fighter, name: 'Challenger' });
  }
  assert.equal(leaderboardStats(stored.progress).fighters[0].character, 'Challenger');
  const { body: board } = await send('leaderboard', {}, login.token);
  for (const entry of [board.leaders[0], board.self, board.roster[0]]) {
    assert.equal(entry.character, 'Challenger');
    assert.equal(entry.name, 'Guard Pass');
    assert.equal(entry.score, 25);
  }
});

test('only the session hash identifies the owner on read, versioned save and logout', async () => {
  const existing = { ...session, user: { ...user, username } };
  const responses = { [loginPath]: upstream, login: existing, session: existing, save: { version: 1 }, logout: { ok: true } };
  const { send, calls } = fixture(responses);
  const loggedIn = await send('login', credentials);
  const { token, ...account } = loggedIn.body;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual(account, existing);
  const hash = digest(token);
  assert.equal(calls.at(-1).input.hash, hash);
  const extra = { id: randomUUID(), email: 'other@example.invalid', hash: random(), token: random() };
  assert.equal((await send('session', extra)).status, 401);
  assert.deepEqual((await send('session', extra, token)).body, existing);
  assert.deepEqual(calls.at(-1).input, { hash });
  const save = { version: 0, progress };
  assert.deepEqual((await send('save', { ...extra, ...save }, token)).body, { version: 1 });
  assert.deepEqual(calls.at(-1).input, { hash, ...save, stats: leaderboardStats(progress) });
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

test('a private Arena match follows the account version without changing or appearing in standings', async () => {
  const arenaMatch = {
    writer: randomUUID(), fighterId: fighter.id, matches: fighter.matches,
    combat: { active: true, phase: 'ordering', round: 2, position: 'standing', selectedMoveId: 'hip-toss',
      order: ['Second', 'First'], remainingMs: 12540, playerExchanges: 1, npcExchanges: 0 },
  };
  const roster = { ...progress, fighters: [{ ...fighter, arenaMatch }] };
  const responses = { save: { version: 5 } };
  const { send, calls } = fixture(responses);
  const saved = await send('save', { version: 4, progress: roster }, random());
  assert.deepEqual(saved.body, { version: 5 });
  const payload = calls.at(-1).input;
  assert.equal(payload.version, 4);
  assert.deepEqual(payload.stats, leaderboardStats(progress));

  // A different authenticated session reads the exact roster sent to storage.
  responses.session = { user, progress: payload.progress, version: saved.body.version };
  const resumed = await send('session', {}, random());
  assert.equal(resumed.body.version, 5);
  assert.deepEqual(resumed.body.progress, roster);

  const row = { place: 1, character: fighter.name, profile: payload.stats.fighters[0].profile };
  responses.leaderboard = { leaders: [row] };
  const baseline = await send('leaderboard');
  responses.leaderboard.leaders = [{ ...row, arenaMatch, profile: { ...row.profile, arenaMatch } }];
  const publicBoard = await send('leaderboard');
  assert.equal(publicBoard.status, 200);
  assert.deepEqual(publicBoard.body, baseline.body);
});

test('saves preserve the earned belt and recompute each four-stripe rank independently of client totals', async () => {
  const { send, calls } = fixture({ save: { version: 5 } });
  const techniques = Object.fromEntries(promotionPaths.blue.map(id => [id, 5]));
  const base = { ...fighter, name: 'Mira', progress: techniques, wins: 0, matches: 0, losses: 0 };
  const complete = { ...techniques, 'purple-omoplata': 5 };
  const roster = { ...progress, fighters: [
    { ...base, earnedBelt: 'white', rank: 10, belt: 'purple', stripes: 4, watchedTechniques: ['hip-toss'] },
    { ...base, id: 'one-win', earnedBelt: 'blue', wins: 1, matches: 1 },
    { ...base, id: 'ready-again', earnedBelt: 'blue', wins: 1, matches: 1, progress: complete },
    { ...base, id: 'two-wins', earnedBelt: 'purple', wins: 2, matches: 2, progress: complete },
    { ...base, id: 'incomplete', earnedBelt: 'blue', progress: { ...techniques, 'hip-toss': 4 } },
  ] };
  const saved = await send('save', { version: 4, progress: roster, stats: { rank: 10 } }, random());
  assert.equal(saved.status, 200);
  const payload = calls.at(-1).input;
  assert.deepEqual(payload.progress, roster);
  assert.equal(Object.hasOwn(payload.stats.fighters[0], 'watchedTechniques'), false);
  assert.deepEqual(payload.stats.fighters.map(row => [row.rank, row.belt, row.stripe]), [
    [4, 0, 4], [5, 1, 4], [9, 1, 8], [10, 2, 8], [3, 0, 3],
  ]);
});

test('the top 100 preserves sharing limits, shows verified online status and rejects oversized results', async () => {
  const leaders = Array.from({ length: 100 }, (_, i) => ({
    place: i + 1, score: 101 - i, name: i < 11 ? 'player@test.invalid' : 'Player',
    online: i === 99 ? true : 'true', active: true, userId: random(), fighterId: 'private',
  }));
  const { send } = fixture({ leaderboard: { leaders } });
  const response = await send('leaderboard');
  assert.equal(response.status, 200);
  assert.equal(response.body.maxFightersPerAccount, 2);
  assert.deepEqual(response.body.leaders.map(row => row.place), leaders.map(row => row.place));
  const entries = response.body.leaders;
  assert.equal(entries[9].name, 'player@test.invalid');
  assert.equal(entries[10].name, null);
  assert.equal(entries[24].name, 'Player');
  assert.ok(entries.slice(25).every(row => row.name === null));
  assert.deepEqual(entries.filter(row => row.online).map(row => row.place), [100]);
  assert.ok(entries.every(row => !('userId' in row || 'fighterId' in row || 'active' in row)));
  leaders.push({ place: 101, score: 1 });
  assert.equal((await send('leaderboard')).status, 503);
});

test('public standings use published weights and only the session can identify the viewer', async () => {
  const weights = { ...defaultLeaderboardWeights, match: 80 };
  const counts = { match: 1, win: 1, traditional: 0, legendary: 0, rivalDifficulty: 0,
    lossTraditional: 0, lossLegendary: 0, lossRival: 0, belt: 0, stripe: 0, rep: 0, learned: 0, mastered: 0 };
  const profile = { giTop: '#112233', giPants: '#abcdef', emblem: 'lion', cleanReps: 39, techniques: { 'hip-toss': 35 } };
  const self = { place: 15, character: 'Gus', score: 85, name: null, matches: 1, wins: 1, belt: 'white', stripes: 1, counts, profile: null, online: true };
  const leader = { ...self, place: 1, score: 333, matches: 3, wins: 2,
    counts: { ...counts, match: 3, win: 2, legendary: 1, rivalDifficulty: 63, lossLegendary: 1, lossRival: 6 }, profile };
  const roster = [{ ...leader, fighterId: 'first', active: false }, { ...self, fighterId: 'other', active: true }];
  const extra = { ...leader.counts, fighterId: 'private', email: 'private@example.invalid' };
  const raw = {
    ...profile, userId: user.id, email, progress, fighterId: 'private',
    techniques: { ...profile.techniques, 'basic-punch': 4, 'private-note': 50 },
  };
  const responses = { leaderboard: {
    leaders: [{ ...roster[0], userId: user.id, counts: extra, profile: raw }],
    self: { ...self, profile: undefined }, roster: [{ ...roster[0], profile: raw }, roster[1]], user,
  } };
  const maxFightersPerAccount = 3;
  const { send, calls } = fixture(responses, {}, { leaderboardWeights: weights, maxFightersPerAccount });
  const token = random();
  const request = { hash: random(), weights: { win: 999, maxFightersPerAccount: 25 }, maxFightersPerAccount: 25, id: user.id };
  const portrait = savedAthleteAppearance(gusAppearance);
  assert.deepEqual((await send('leaderboard', request)).body, {
    leaders: [{ ...leader, portrait }], self: null, roster: [], weights, maxFightersPerAccount,
  });
  assert.deepEqual(calls.at(-1).input, { weights: { ...weights, maxFightersPerAccount } });
  assert.deepEqual((await send('leaderboard', request, token)).body, {
    leaders: [{ ...leader, portrait }], self: { ...self, portrait }, roster: roster.map(row => ({ ...row, portrait })), weights, maxFightersPerAccount,
  });
  assert.deepEqual(calls.at(-1).input, { weights: { ...weights, maxFightersPerAccount }, hash: digest(token) });
  assert.ok(!JSON.stringify(calls).includes(token));
  const { send: save, calls: writes } = fixture({ save: { version: 1 } });
  await save('save', { version: 0, progress, stats: { match: 9999, win: 9999, profile: raw } }, token);
  assert.deepEqual(writes.at(-1).input.stats, leaderboardStats(progress));
  assert.deepEqual(writes.at(-1).input.stats.fighters[0].profile, {
    giTop: '#f8fbff', giPants: '#f8fbff', emblem: 'none', cleanReps: 35, techniques: { 'hip-toss': 35 },
  });
});

test('renaming requires the owner password and permits login by the new username', async () => {
  const token = random();
  const profile = { user: { ...user, username: 'New Name', visibility: 'username' } };
  const input = { username: 'New Name', visibility: 'username', id: randomUUID(), email: 'untrusted@example.invalid' };
  const responses = { session, profile, [loginPath]: upstream, login: { ...session, ...profile } };
  const { send, calls } = fixture(responses);
  assert.equal((await send('profile', input)).status, 401);
  assert.equal((await send('profile', input, token)).status, 400);
  assert.equal((await send('profile', { ...input, username: 'two  spaces', currentPassword: password }, token)).status, 400);
  assert.equal((await send('profile', { ...input, currentPassword: password, visibility: 'other' }, token)).status, 400);
  assert.ok(!calls.some(c => c.route === 'profile'));
  const change = { ...input, currentPassword: password };
  assert.deepEqual((await send('profile', change, token)).body, profile);
  assert.deepEqual(calls.at(-2).input, { email, password });
  assert.deepEqual(calls.at(-1).input, { hash: digest(token), username: 'New Name', previous: '', visibility: 'username', confirmEmail: false });
  responses.profile = { taken: true };
  assert.equal((await send('profile', change, token)).status, 409);
  responses[loginPath] = Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
  assert.equal((await send('profile', change, token)).status, 400);
  assert.deepEqual(calls.at(-1).input, { email, valid: false });
  responses[loginPath] = upstream;
  const login = { username: 'new name', password };
  assert.equal((await send('login', login)).status, 401);
  responses.lookup = { email };
  assert.deepEqual((await send('login', login)).body.user, profile.user);
  assert.deepEqual(calls.at(-2).input, { email, password });
  assert.equal((await send('register', login)).status, 409);
});

test('migrated profiles use username sharing on login and resume without a profile save', async () => {
  const token = random();
  const migrated = { ...session, user: { ...user, username, visibility: 'username' } };
  const responses = { session: migrated, login: migrated, [loginPath]: upstream };
  const { send, calls } = fixture(responses);
  assert.deepEqual((await send('login', credentials)).body.user, migrated.user);
  assert.deepEqual((await send('session', {}, token)).body.user, migrated.user);
  assert.ok(!calls.some(c => c.route === 'profile'));
  assert.equal((await send('profile', { username, visibility: 'review' }, token)).status, 400);
  for (const visibility of ['hidden', 'username']) {
    responses.profile = { user: { ...user, username, visibility } };
    assert.deepEqual((await send('profile', { username, visibility }, token)).body, responses.profile);
  }
});

test('real addresses require explicit opt-in, and private Auth aliases can never be displayed as email', async () => {
  const token = random();
  const responses = { session, profile: { user: { ...user, visibility: 'email' } } };
  const { send, calls } = fixture(responses);
  const input = { username: '', visibility: 'email', displayEmail: email, email: 'ignored@example.invalid' };
  assert.equal((await send('profile', input, token)).status, 400);
  assert.ok(!calls.some(c => c.route === 'profile'));
  const confirm = { ...input, confirmEmail: true };
  assert.equal((await send('profile', { ...confirm, displayEmail: 'old@example.invalid' }, token)).status, 400);
  assert.deepEqual((await send('profile', confirm, token)).body, responses.profile);
  assert.equal(calls.at(-1).input.email, undefined);
  assert.equal(calls.at(-1).input.previousEmail, email);
  responses.session = { ...session, user: { ...user, username, email: alias } };
  assert.equal((await send('profile', { ...confirm, username }, token)).status, 400);
  responses.profile = { user: { ...responses.session.user, visibility: 'hidden' } };
  const result = await send('profile', { username, visibility: 'hidden' }, token);
  assert.equal(result.body.user.username, username);
  assert.ok(!JSON.stringify(result).includes(alias));
});

test('an address change requires a password, sends one code and accepts only the session-bound destination', async () => {
  const token = random();
  const next = 'new@example.invalid';
  const responses = { session, [loginPath]: upstream, 'email-start': { send: true },
    [mailEndpoint]: { id: randomUUID() }, 'email-confirm': { id: user.id, email: next },
    [updatePath]: { ...upstream.user, email: next } };
  const { send, calls } = fixture(responses, mailEnabled);
  const body = { currentPassword: password, email: next, id: randomUUID() };
  assert.equal((await send('email-start', body)).status, 401);
  assert.equal((await send('email-start', { ...body, currentPassword: '' }, token)).status, 400);
  for (const value of [email, alias, 'bad address', 'user@domain.com,other@example.invalid']) {
    assert.equal((await send('email-start', { ...body, email: value }, token)).status, 400);
  }
  assert.ok(!calls.some(c => c.route === mailEndpoint));
  const first = await send('email-start', body, token);
  const message = calls.at(-1).input;
  const code = message.text.split('\n').find(line => /^\d{8}$/.test(line));
  assert.ok(code && message.html.includes(code));
  assert.deepEqual(message.to, [next]);
  assert.ok(!JSON.stringify(first).includes(code));
  const codeHash = digest('change:' + token + ':' + code);
  assert.deepEqual(calls.at(-2).input, { hash: digest(token), id: user.id, email: next, codeHash });
  for (const invalid of ['bad', '1234567', '123456789', 12345678]) {
    assert.equal((await send('email-confirm', { code: invalid }, token)).status, 400);
  }
  responses.session = { ...session, user: { ...user, email: next } };
  const confirmed = await send('email-confirm', { code, id: randomUUID(), email: 'attacker@example.invalid' }, token);
  assert.deepEqual(confirmed.body, { user: responses.session.user });
  assert.deepEqual(calls.at(-3).input, { hash: digest(token), codeHash });
  assert.deepEqual(calls.at(-2), { route: updatePath, method: 'PUT', input: { email: next, email_confirm: true } });
  responses['email-confirm'] = { invalid: true };
  assert.equal((await send('email-confirm', { code }, token)).status, 400);
  assert.equal(calls.filter(c => c.route === updatePath).length, 1);
  responses.session = session;
  responses['email-start'] = { send: false };
  assert.deepEqual(await send('email-start', body, token), first);
  assert.equal(calls.filter(c => c.route === mailEndpoint).length, 1);
});

test('self deletion requires explicit confirmation and the active owner password, ignoring supplied IDs', async () => {
  const token = random();
  const body = { currentPassword: password, confirm: 'DELETE', id: randomUUID() };
  const responses = { session, [loginPath]: upstream, login: { denied: true }, 'delete-account': { deleted: true } };
  const { send, calls } = fixture(responses);
  assert.equal((await send('delete-account', body)).status, 401);
  for (const confirm of ['', null, 'delete', 'DELETE ']) {
    assert.equal((await send('delete-account', { ...body, confirm }, token)).status, 400);
  }
  assert.equal(calls.length, 0);
  responses[loginPath] = Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
  assert.equal((await send('delete-account', body, token)).status, 400);
  assert.deepEqual(calls.at(-1).input, { email, valid: false });
  responses[loginPath] = { user: { id: randomUUID() } };
  assert.equal((await send('delete-account', body, token)).status, 401);
  assert.ok(!calls.some(c => c.route === 'delete-account'));
  responses[loginPath] = upstream;
  assert.deepEqual((await send('delete-account', body, token)).body, { deleted: true });
  assert.deepEqual(calls.at(-1).input, { hash: digest(token), id: user.id, confirm: 'DELETE' });
  responses['delete-account'] = { denied: true };
  assert.equal((await send('delete-account', body, token)).status, 401);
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
    ...[null, 1, {}, ['white'], 'yellow'].map(earnedBelt => [{ ...fighter, earnedBelt }]),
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
  const responses = { [recoverPath]: {}, [verifyPath]: upstream, 'admin-reset': { email }, [updatePath]: {}, 'password-reset': { ok: true } };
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
  assert.deepEqual(calls.slice(-4), [
    { route: verifyPath, method: 'POST', input: { type: 'recovery', token_hash: tokenHash } },
    { route: 'admin-reset', method: 'POST', input: { id: user.id } },
    { route: updatePath, method: 'PUT', input: { password, app_metadata: { must_change_password: false } } },
    { route: 'password-reset', method: 'POST', input: { id: user.id } },
  ]);
  responses['admin-reset'] = { denied: true };
  assert.equal((await send('reset', reset)).status, 409);
  assert.equal(calls.at(-1).route, 'admin-reset');
  for (const status of [400, 403]) {
    responses[verifyPath] = Response.json({ error_code: 'otp_expired' }, { status });
    assert.equal((await send('reset', reset)).status, 400);
    assert.equal(calls.at(-1).route, verifyPath);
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

test('only a signed settings-admin session can manage player accounts', async () => {
  const list = { players: [user], total: 1, limit: 10 };
  const { send, env, calls } = fixture({ [directoryPath]: list, 'admin-limit': { limit: 5 }, 'admin-unlock': { ok: true },
    'admin-reset': { email }, [recoverPath]: {} });
  for (const action of ['admin-list', 'admin-limit', 'admin-unlock', 'admin-reset', 'admin-add', 'admin-invite',
    'admin-archive', 'admin-restore', 'admin-delete']) {
    for (const token of [undefined, 'local', random()]) {
      assert.equal((await send(action, { id: user.id, page: 1, limit: 5, email, username, confirm: email }, token)).status, 401);
    }
  }
  const token = await adminToken(env);
  assert.equal((await send('admin-list', { page: 0 }, token)).status, 400);
  assert.equal((await send('admin-reset', { id: 'invalid' }, token)).status, 400);
  for (const limit of [0, 101, 2.5, '10']) assert.equal((await send('admin-limit', { limit }, token)).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual((await send('admin-list', { page: 1, search: 'player' }, token)).body, list);
  assert.deepEqual(calls.at(-1), { route: directoryPath, method: 'POST', input: { payload: { page: 1, search: 'player' } } });
  assert.equal((await send('admin-limit', { limit: 5 }, token)).status, 200);
  assert.deepEqual(calls.at(-1).input, { limit: 5 });
  assert.equal((await send('admin-unlock', { id: user.id }, token)).status, 200);
  assert.equal((await send('admin-reset', { id: user.id, email: 'other@example.invalid' }, token)).status, 200);
  assert.deepEqual(calls.slice(-3).map(c => c.route), ['admin-reset', 'rate', recoverPath]);
  assert.deepEqual(calls.at(-1).input, { email });
});

test('Admin creates a username with a server-generated temporary password and no email recovery', async () => {
  const player = { id: user.id, email: alias, archived: true };
  const responses = {
    [createPath]: { ...namedAccount, app_metadata: { must_change_password: true } },
    [directoryPath]: { players: [player], total: 1, limit: 10 }, 'admin-reset': { email: alias },
  };
  const { send, calls, env } = fixture(responses, mailPaused);
  const token = await adminToken(env);
  assert.equal((await send('admin-add', { username, email }, token)).status, 400);
  const added = await send('admin-add', { username, password, app_metadata: { must_change_password: false } }, token);
  assert.equal(added.status, 200);
  assert.match(added.headers['Cache-Control'], /no-store/);
  const { temporaryPassword, ...identity } = added.body;
  assert.deepEqual(identity, { username });
  assert.match(temporaryPassword, /^[a-zA-Z0-9_-]{24}$/);
  assert.deepEqual(calls.map(c => c.route), ['rate', 'lookup', createPath]);
  assert.deepEqual(calls.at(-1).input, {
    email: alias, password: temporaryPassword, email_confirm: true, app_metadata: { must_change_password: true, username },
  });
  const list = await send('admin-list', { page: 1 }, token);
  assert.deepEqual(list.body, { players: [{ id: user.id, username, archived: true }], total: 1, limit: 10, emailPaused: true });
  assert.equal((await send('admin-reset', { id: user.id }, token)).status, 503);
  env.PLAYER_EMAIL_PAUSED = 'false';
  assert.equal((await send('admin-reset', { id: user.id, email }, token)).status, 400);
  assert.equal(calls.at(-1).route, 'admin-reset');
  responses[createPath] = namedAccount;
  assert.equal((await send('admin-add', { username }, token)).status, 503);
  responses[createPath] = Response.json({ error_code: 'email_exists' }, { status: 422 });
  assert.equal((await send('admin-add', { username }, token)).status, 409);
  assert.equal(calls.at(-1).route, createPath);
});

test('Admin creates spaced names and confirms deletion with the literal directory name', async () => {
  const address = 'a.b@players.jiuquest.invalid';
  const responses = {
    [createPath]: { ...namedAccount, email: address, app_metadata: { must_change_password: true } },
    'admin-delete': { ok: true },
  };
  const { send, calls, env } = fixture(responses);
  const token = await adminToken(env);
  const added = await send('admin-add', { username: 'A B' }, token);
  assert.equal(added.status, 200);
  assert.equal(added.body.username, 'a b');
  assert.equal(calls.at(-1).input.email, address);
  assert.equal(calls.at(-1).input.app_metadata.username, 'A B');
  assert.equal((await send('admin-delete', { id: user.id, confirm: 'a.b' }, token)).status, 400);
  assert.equal((await send('admin-delete', { id: user.id, confirm: 'a b' }, token)).status, 200);
  assert.deepEqual(calls.at(-1).input, { id: user.id, confirm: 'a b@players.jiuquest.invalid' });
});

test('Admin can create a private invitation link with mail paused, only for new or pending players', async () => {
  const pending = { id: user.id, email, confirmed: false, archived: false };
  const invite = { id: user.id, email, verification_type: 'invite', hashed_token: random(), action_link: 'https://unrelated.invalid/' };
  const responses = { 'admin-list': { players: [] }, [invitePath]: invite };
  const { send, env, calls } = fixture(responses, mailPaused);
  const token = await adminToken(env);
  const request = address => send('admin-invite', { email: address, redirect_to: invite.action_link, type: 'recovery' }, token);
  for (const invalid of ['bad', alias, alias.toUpperCase()]) assert.equal((await request(invalid)).status, 400);
  assert.equal(calls.length, 0);
  const created = await request(credentials.email);
  assert.equal(created.status, 200);
  assert.match(created.headers['Cache-Control'], /no-store/);
  assert.deepEqual(created.body, { email, inviteUrl: origin + '/#invite=' + user.id + '.' + invite.hashed_token });
  assert.deepEqual(calls.map(c => c.route), ['rate', 'admin-list', invitePath]);
  assert.deepEqual(calls[1].input, { page: 1, search: email });
  assert.deepEqual(calls[2].input, { email, type: 'invite' });
  responses['admin-list'].players = [pending];
  assert.equal((await request(email)).status, 200);
  for (const invalid of [{ id: randomUUID() }, { verification_type: 'recovery' }, { email: 'wrong@example.invalid' }, { hashed_token: 'bad' }]) {
    responses[invitePath] = { ...invite, ...invalid };
    assert.equal((await request(email)).status, 503);
  }
  for (const unavailable of [{ confirmed: true }, { archived: true }]) {
    responses['admin-list'].players = [{ ...pending, ...unavailable }];
    assert.equal((await request(email)).status, 409);
    assert.equal(calls.at(-1).route, 'admin-list');
  }
});

test('only the active identity verified by an unexpired invitation can set its password', async () => {
  const responses = { [verifyPath]: upstream, 'admin-reset': { email }, [updatePath]: {}, 'password-reset': { ok: true } };
  const { send, calls } = fixture(responses, mailPaused);
  const hash = random();
  const input = { tokenHash: user.id + '.' + hash, id: randomUUID(), email: 'wrong@example.invalid', password };
  assert.equal((await send('accept-invite', { ...input, password: 'short' })).status, 400);
  assert.equal((await send('accept-invite', { ...input, tokenHash: 'invalid' })).status, 400);
  assert.equal(calls.length, 0);
  const accepted = await send('accept-invite', input);
  assert.equal(accepted.status, 200);
  assert.deepEqual(Object.keys(accepted.body), ['message']);
  assert.deepEqual(calls.map(c => c.route), ['rate', 'admin-reset', verifyPath, updatePath, 'password-reset']);
  assert.deepEqual(calls[1].input, { id: user.id });
  assert.deepEqual(calls[2].input, { type: 'invite', token_hash: hash });
  assert.deepEqual(calls[3].input, { password, app_metadata: { must_change_password: false } });
  for (const target of [{ denied: true }, { missing: true }]) {
    responses['admin-reset'] = target;
    assert.equal((await send('accept-invite', input)).status, 409);
    assert.equal(calls.at(-1).route, 'admin-reset');
  }
  responses['admin-reset'] = { email: input.email };
  assert.equal((await send('accept-invite', input)).status, 409);
  responses['admin-reset'] = { email };
  assert.equal((await send('accept-invite', { ...input, tokenHash: input.id + '.' + hash })).status, 400);
  responses[verifyPath] = Response.json({ error_code: 'otp_expired' }, { status: 403 });
  assert.equal((await send('accept-invite', input)).status, 400);
  assert.equal(calls.at(-1).route, verifyPath);
});

test('Admin archive, restore and delete are scoped by ID and require exact confirmation for deletion', async () => {
  const responses = {};
  const { env, calls, send } = fixture(responses);
  const token = await adminToken(env);
  const id = user.id;
  for (const action of ['admin-archive', 'admin-restore', 'admin-delete']) {
    assert.equal((await send(action, { id: 'invalid', confirm: email }, token)).status, 400);
  }
  for (const confirm of [undefined, null, '', alias, username.toUpperCase(), email.toUpperCase(), ' ' + email, username + ' ']) {
    assert.equal((await send('admin-delete', { id, confirm }, token)).status, 400);
  }
  assert.equal(calls.length, 0);
  for (const action of ['admin-archive', 'admin-restore', 'admin-delete']) {
    const input = { id, confirm: username, email, archived: true, unlock: true };
    responses[action] = { missing: true };
    assert.equal((await send(action, input, token)).status, 404);
    responses[action] = { denied: true };
    assert.equal((await send(action, input, token)).status, 409);
    responses[action] = { ok: true };
    assert.deepEqual((await send(action, input, token)).body, {});
    assert.deepEqual(calls.at(-1), { route: action, method: 'POST', input: action === 'admin-delete' ? { id, confirm: alias } : { id } });
  }
  assert.equal((await send('admin-delete', { id, confirm: email }, token)).status, 200);
  assert.deepEqual(calls.at(-1).input, { id, confirm: email });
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
