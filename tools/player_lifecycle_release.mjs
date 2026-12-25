// Packaged by settings_release.mjs --player-lifecycle for the settings project.
// Run the backward-compatible migration before serving the new API. Exercise
// only random, non-deliverable test accounts, with no real admin credentials.
import { readFileSync } from 'node:fs';
import { randomBytes, pbkdf2Sync, X509Certificate } from 'node:crypto';
import postgres from 'postgres';
import { playerHandler } from './players.js';
import { settingsHandler } from './handler.js';

const random = () => randomBytes(16).toString('hex');
let stage = 'configuration';
const check = condition => { if (!condition) throw new Error('check'); };
async function upgrade() {
  const { POSTGRES_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY,
    PLAYER_ACCOUNTS_ENABLED, SUPABASE_PROJECT_REF } = process.env;
  check(PLAYER_ACCOUNTS_ENABLED === 'true' && SUPABASE_PROJECT_REF &&
    SUPABASE_URL?.includes('//' + SUPABASE_PROJECT_REF + '.supabase.co'));
  const url = new URL(POSTGRES_URL);
  check(url.username.endsWith('.' + SUPABASE_PROJECT_REF) || url.hostname === 'db.' + SUPABASE_PROJECT_REF + '.supabase.co');
  url.search = '';
  stage = 'database CA';
  const certificate = await fetch('https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt',
    { redirect: 'error', signal: AbortSignal.timeout(12000) });
  const ca = new X509Certificate(await certificate.text());
  check(ca.ca && ca.fingerprint256 === '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA');
  stage = 'connection';
  const sql = postgres(url.href, { max: 1, prepare: false, ssl: { ca: ca.toString(), rejectUnauthorized: true },
    connect_timeout: 12, onnotice: () => {} });
  try {
    const [before] = await sql`select to_regprocedure('public.jq_player(text,jsonb)') is not null as installed,
      exists(select from information_schema.columns where table_schema='jq' and table_name='players'
        and column_name='archived') as upgraded`;
    check(before.installed);
    stage = 'migration';
    if (!before.upgraded) await sql.unsafe(readFileSync('lifecycle.sql', 'utf8')).simple();
    console.log('Player lifecycle migration ready.');
  } finally {
    await sql.end({ timeout: 2 });
  }

  const code = random(), salt = random();
  const env = {
    SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY, PLAYER_ACCOUNTS_ENABLED,
    PLAYER_EMAIL_PAUSED: 'true', ADMIN_SESSION_KEY: random() + random(),
    ADMIN_CODE_VERIFIER: salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex'),
  };
  // Exercise real one-time Auth links without sending anything to an inbox.
  // This transport has no production mail credential and cannot contact Resend.
  const outbox = [];
  const players = playerHandler({ env, request: async (url, options) => {
    if (new URL(url).origin === new URL(SUPABASE_URL).origin) return fetch(url, options);
    check(url === 'https://api.resend.com/emails');
    const message = JSON.parse(options.body);
    check(message.to.length === 1 && message.to[0].endsWith('@tests.jiuquest.invalid'));
    outbox.push(message);
    return Response.json({ id: random() });
  } });
  function delivered(email, kind) {
    const mail = outbox.shift();
    check(mail?.to[0] === email && !outbox.length);
    const link = mail.text.split('\n').find(line => line.startsWith('https://jiuquest.com/#' + kind + '='));
    check(link && mail.html.includes(link));
    return new URLSearchParams(new URL(link).hash.slice(1)).get(kind);
  }
  const testIP = random();
  async function invoke(handler, body, token, expected = 200) {
    let status, result;
    await handler({ method: 'POST', body, headers: {
      origin: 'https://jiuquest.com', 'content-type': 'application/json',
      'x-vercel-forwarded-for': testIP, ...(token && { authorization: 'Bearer ' + token }),
    } }, {
      setHeader() {}, status(value) { status = value; return this; }, json(data) { result = data; },
    });
    if (status !== expected) throw new Error('HTTP-' + status);
    return result;
  }
  stage = 'isolated admin session';
  const admin = (await invoke(settingsHandler({ env }), { code })).token;
  check(admin);
  const call = (action, data, token, expected) => invoke(players, { ...data, action }, token, expected);
  const lookup = async name => (await call('admin-list', { page: 1, search: name }, admin))
    .players.find(p => (p.username || p.email) === name);
  for (const mode of ['register', 'admin-add', 'admin-invite', 'email-signup', 'email-invite']) {
    const username = 'jqtest_' + random().slice(0, 17);
    const email = username + '@tests.jiuquest.invalid';
    const checkEmail = mode.startsWith('email-');
    const name = mode === 'admin-invite' || checkEmail ? email : username;
    const identity = name === email ? { email } : { username };
    let password = random();
    stage = mode + ' preflight';
    check(!await lookup(name));
    try {
      stage = mode;
      let created;
      if (checkEmail) {
        Object.assign(env, { PLAYER_EMAIL_PAUSED: 'false', RESEND_API_KEY: random(), PLAYER_EMAIL_FROM: 'accounts@jiuquest.com' });
        const kind = mode === 'email-signup' ? 'signup' : 'invite';
        if (kind === 'signup') await call('register', { email });
        else check((await call('admin-invite', { email, send: true }, admin)).sent);
        const tokenHash = delivered(email, kind);
        stage = mode + ' activation';
        await call('accept-' + kind, { tokenHash, password });
        await call('accept-' + kind, { tokenHash, password }, null, 400);
        const original = await call('login', { email, password });
        stage = mode + ' reset';
        if (kind === 'signup') await call('forgot', { email });
        else await call('admin-reset', { id: original.user.id }, admin);
        const reset = delivered(email, 'reset');
        password = random();
        await call('reset', { tokenHash: reset, password });
        await call('reset', { tokenHash: reset, password }, null, 400);
        await call('session', {}, original.token, 401);
      } else {
        created = await call(mode, mode === 'register' ? { username, password } : identity,
          mode === 'register' ? null : admin);
      }
      if (mode === 'admin-invite') {
        stage = 'replace invite';
        const replacement = await call(mode, identity, admin);
        check(replacement.inviteUrl !== created.inviteUrl);
        const tokenHash = new URLSearchParams(new URL(replacement.inviteUrl).hash.slice(1)).get('invite');
        const { id } = await lookup(name);
        stage = 'archived invitation';
        await call('admin-archive', { id }, admin);
        await call('accept-invite', { tokenHash, password }, null, 409);
        await call('admin-restore', { id }, admin);
        stage = 'accept invite';
        await call('accept-invite', { tokenHash, password });
        await call('accept-invite', { tokenHash, password }, null, 400);
      }
      if (mode === 'admin-add') {
        stage = 'temporary password';
        const first = await call('login', { username, password: created.temporaryPassword });
        check(first.user.mustChangePassword && !first.progress);
        await call('change', { password, currentPassword: created.temporaryPassword }, first.token);
        await call('session', {}, first.token, 401);
      }
      stage = mode + ' login';
      const player = await call('login', { ...identity, password });
      check(!player.user.mustChangePassword && (player.user.username || player.user.email) === name);
      const id = player.user.id;
      stage = mode + ' lifecycle';
      await call('admin-archive', { id }, admin);
      await call('session', {}, player.token, 401);
      await call('login', { ...identity, password }, null, 401);
      await call('admin-restore', { id }, admin);
      check((await call('login', { ...identity, password })).user.id === id);
    } finally {
      const previous = stage;
      stage = mode + ' cleanup';
      const test = await lookup(name);
      if (test) {
        await call('admin-archive', { id: test.id }, admin);
        await call('admin-delete', { id: test.id, confirm: name }, admin);
        check(!await lookup(name));
      }
      stage = previous;
    }
    console.log('Passed ' + mode + ', login, archive, restore and deletion.');
  }
}

try {
  await upgrade();
} catch (error) {
  const code = String(error.code || error.message);
  console.error('Player release failed at ' + stage, /^[A-Z0-9_-]{3,48}$/.test(code) ? code : 'check failed');
  process.exitCode = 1;
}
