// Packaged by settings_release.mjs --player-lifecycle for the settings project.
// Run the backward-compatible migration before serving the new API. Exercise
// only random, non-deliverable test accounts, with no real admin credentials.
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes, randomInt, pbkdf2Sync, X509Certificate } from 'node:crypto';
import postgres from 'postgres';
import { playerHandler } from './players.js';
import { settingsHandler } from './handler.js';
import { leaderboardStats, publicFighterProfile, scoreCounts } from './leaderboard.js';
import { defaultLeaderboardWeights, leaderboardSize, leaderboardUsernameLimit } from './leaderboardWeights.js';

const random = () => randomBytes(16).toString('hex');
let stage = 'configuration';
const check = condition => { if (!condition) throw new Error('check'); };
async function upgrade() {
  const { POSTGRES_URL, SUPABASE_URL, PLAYER_ACCOUNTS_ENABLED, SUPABASE_PROJECT_REF } = process.env;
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
      to_regprocedure('public.jq_account(text,jsonb)') is not null as accounts,
      exists(select from information_schema.columns where table_schema='jq' and table_name='players'
        and column_name='archived') as upgraded`;
    check(before.installed);
    const standings = existsSync('fighter-standings.sql');
    const queryOnly = standings && !existsSync('leaderboard.sql');
    if (!standings || queryOnly) check(before.upgraded && before.accounts);
    stage = 'migration';
    if (!before.upgraded) await sql.unsafe(readFileSync('lifecycle.sql', 'utf8')).simple();
    console.log('Player lifecycle migration ready.');
    if (!before.accounts) {
      stage = 'leaderboard migration';
      await sql.unsafe(readFileSync('leaderboard.sql', 'utf8')).simple();
      stage = 'account settings migration';
      await sql.unsafe(readFileSync('account.sql', 'utf8')).simple();
      await sql.unsafe(readFileSync('portraits.sql', 'utf8')).simple();
    }
    if (existsSync('username-spaces.sql')) {
      stage = 'username spaces';
      await sql.unsafe(readFileSync('username-spaces.sql', 'utf8')).simple();
      console.log('Username spaces migration ready.');
    }
    if (existsSync('username-default.sql')) {
      stage = 'username visibility default';
      await sql.unsafe(readFileSync('username-default.sql', 'utf8')).simple();
      await sql.unsafe(readFileSync('resolve-review.sql', 'utf8')).simple();
      const [defaults] = await sql`select column_default = '''username''::text' as enabled,
        not exists (select from jq.players where visibility = 'review') as resolved,
        exists (select from pg_constraint where conrelid = 'jq.players'::regclass
          and conname = 'players_visibility_choice_check') as choices
        from information_schema.columns where table_schema = 'jq' and table_name = 'players'
          and column_name = 'visibility'`;
      check(defaults?.enabled && defaults.choices && defaults.resolved);
      console.log('Visibility defaults verified. No profiles awaiting confirmation.');
    }
    if (existsSync('claim-username.sql')) {
      stage = 'first username on email login';
      await sql.unsafe(readFileSync('claim-username.sql', 'utf8')).simple();
      const [claim] = await sql`select
        not has_function_privilege('anon', 'public.jq_claim_username(jsonb)', 'execute') and
        not has_function_privilege('authenticated', 'public.jq_claim_username(jsonb)', 'execute') and
        has_function_privilege('service_role', 'public.jq_claim_username(jsonb)', 'execute') as restricted,
        public.jq_claim_username('{}'::jsonb) = '{"denied":true}'::jsonb as guarded`;
      check(claim.restricted && claim.guarded);
      console.log('Email login username claim installed and access verified.');
    }
    if (existsSync('player-directory.sql')) {
      stage = 'private player directory';
      await sql.unsafe(readFileSync('player-directory.sql', 'utf8')).simple();
      const [directory] = await sql`select
        not has_function_privilege('anon','public.jq_player_directory(jsonb)','EXECUTE') and
        not has_function_privilege('authenticated','public.jq_player_directory(jsonb)','EXECUTE') and
        has_function_privilege('service_role','public.jq_player_directory(jsonb)','EXECUTE') and
        jsonb_array_length(public.jq_player_directory('{"page":1}'::jsonb)->'players') <= 25 as ready`;
      check(directory.ready);
      console.log('Private directory query and access controls verified.');
    }
    if (existsSync('play-activity.sql')) {
      stage = 'play activity';
      await sql.unsafe(readFileSync('play-activity.sql', 'utf8')).simple();
      const [checks] = await sql`select
        not has_function_privilege('anon','public.jq_play_activity(text,jsonb)','EXECUTE') and
        not has_function_privilege('authenticated','public.jq_play_activity(text,jsonb)','EXECUTE') and
        has_function_privilege('service_role','public.jq_play_activity(text,jsonb)','EXECUTE') and
        jsonb_typeof(public.jq_play_activity('admin-play-history', '{"days":1}'::jsonb)->'events') = 'array' as ready`;
      check(checks?.ready);
      console.log('Play history and access controls verified.');
    }
    if (existsSync('presence.sql')) {
      stage = 'online players';
      await sql.unsafe(readFileSync('presence.sql', 'utf8')).simple();
      const [checks] = await sql`select
        not has_function_privilege('anon','public.jq_presence(text,jsonb)','EXECUTE') and
        not has_function_privilege('authenticated','public.jq_presence(text,jsonb)','EXECUTE') and
        has_function_privilege('service_role','public.jq_presence(text,jsonb)','EXECUTE') and
        not has_table_privilege('service_role','jq.presence','SELECT') and
        position('150 seconds' in pg_get_functiondef('public.jq_presence(text,jsonb)'::regprocedure)) > 0 and
        jsonb_typeof(public.jq_presence('list','{}'::jsonb)->'players') = 'array' as ready`;
      check(checks?.ready);
      console.log('Online player query, 150-second expiry and access controls verified.');
    }
    if (existsSync('tournament.sql')) {
      stage = 'tournament';
      await sql.unsafe(readFileSync('tournament.sql', 'utf8')).simple();
      const [checks] = await sql`select
        not has_function_privilege('anon','public.jq_tournament(text,jsonb)','EXECUTE') and
        not has_function_privilege('authenticated','public.jq_tournament(text,jsonb)','EXECUTE') and
        has_function_privilege('service_role','public.jq_tournament(text,jsonb)','EXECUTE') and
        not has_function_privilege('service_role','jq.tournament_exit(uuid,boolean,boolean,boolean,timestamptz)','EXECUTE') and
        not has_function_privilege('service_role','jq.expire_tournaments()','EXECUTE') and
        position('2 minutes' in pg_get_functiondef('public.jq_tournament(text,jsonb)'::regprocedure)) > 0 and
        position('exitWin' in pg_get_functiondef('jq.tournament_exit(uuid,boolean,boolean,boolean,timestamptz)'::regprocedure)) > 0 and
        exists (select from information_schema.columns where table_schema='jq' and table_name='tournament_records'
          and column_name='penalties' and is_nullable='NO') and
        not has_table_privilege('service_role','jq.tournament_matches','SELECT') and
        not has_table_privilege('service_role','jq.tournament_records','UPDATE') and
        (public.jq_tournament('status','{}'::jsonb)->>'denied')::boolean as ready`;
      check(checks?.ready);
      console.log('Tournament permissions, two-minute reconnect window, penalties and exit wins verified.');
    }
    if (existsSync('tournament-lobby.sql')) {
      stage = 'tournament lobby records';
      await sql.unsafe(readFileSync('tournament-lobby.sql', 'utf8')).simple();
      const [checks] = await sql`select
        position('''stats''' in pg_get_functiondef('jq.tournament_player(uuid,text,boolean,jsonb)'::regprocedure)) > 0 and
        position('''penalties''' in pg_get_functiondef('jq.tournament_player(uuid,text,boolean,jsonb)'::regprocedure)) > 0 and
        position('''portrait''' in pg_get_functiondef('jq.tournament_player(uuid,text,boolean,jsonb)'::regprocedure)) > 0 and
        not has_function_privilege('anon','jq.tournament_player(uuid,text,boolean,jsonb)','EXECUTE') and
        not has_function_privilege('authenticated','jq.tournament_player(uuid,text,boolean,jsonb)','EXECUTE') and
        not has_function_privilege('service_role','jq.tournament_player(uuid,text,boolean,jsonb)','EXECUTE') and
        not has_table_privilege('service_role','jq.tournament_records','SELECT') and
        (public.jq_tournament('status','{}'::jsonb)->>'denied')::boolean as ready`;
      check(checks?.ready);
      console.log('Tournament lobby records, rank, scoring inputs, portraits and access controls verified.');
    }
    if (!standings) return;
    // Switch the scoring query and derived counts together. The saved
    // fighters, selection, account settings and save versions stay intact.
    await sql.begin(async tx => {
      stage = 'individual fighter standings';
      await tx.unsafe(readFileSync('fighter-standings.sql', 'utf8')).simple();
      const [records] = await tx`select
        position('completed_count + coalesce(tournament_penalties, 0)' in
          pg_get_functiondef('jq.standings(jsonb,text)'::regprocedure)) > 0 and
        not has_function_privilege('service_role','jq.standings(jsonb,text)','EXECUTE') as ready`;
      check(records.ready);
      if (!queryOnly) {
        stage = 'historical fighter scores';
        let cursor = '00000000-0000-0000-0000-000000000000';
        for (;;) {
          const batch = await tx`select user_id, progress from jq.players
            where user_id > ${cursor} and progress is not null order by user_id limit 50 for update`;
          if (!batch.length) break;
          for (const { user_id, progress } of batch) {
            const stats = leaderboardStats(progress);
            await tx`update jq.players set score_stats = ${tx.json(stats)}
              where user_id = ${user_id} and score_stats is distinct from ${tx.json(stats)}`;
            cursor = user_id;
          }
        }
      }
      const [test] = await tx`select public.jq_account('leaderboard',
        ${tx.json({ weights: defaultLeaderboardWeights })}) as board`;
      check(test.board.roster.length === 0 && test.board.self === null && test.board.leaders.length <= leaderboardSize &&
        test.board.leaders.every(row => row.score > 0 && !('fighterId' in row) && !('userId' in row) &&
          typeof row.online === 'boolean' && (row.place <= leaderboardUsernameLimit || !row.name) && (row.place <= 10 || !row.name?.includes('@'))
          && scoreCounts(row.counts, defaultLeaderboardWeights, row.score)
          && row.matches === row.counts.match + (row.counts.tournamentPenalty ?? 0)
          && row.wins === row.counts.win
          && publicFighterProfile(row.profile)));
    });
    stage = 'leaderboard checks';
    const [test] = await sql`select public.jq_account('leaderboard',
      ${sql.json({ weights: defaultLeaderboardWeights })}) as board,
      not has_function_privilege('anon', 'public.jq_account(text,jsonb)', 'execute') and
      not has_function_privilege('authenticated', 'public.jq_account(text,jsonb)', 'execute') and
      has_function_privilege('service_role', 'public.jq_account(text,jsonb)', 'execute') as restricted`;
    check(test.restricted && test.board.self === null && test.board.roster.length === 0 && test.board.leaders.length <= leaderboardSize &&
      test.board.leaders.every((row, i) => row.place === i + 1 && Number.isSafeInteger(row.score) &&
        !row.name?.endsWith('@players.jiuquest.invalid')));
    console.log('Fighter standings, Tournament loss records, score breakdowns and public profiles verified.');
  } finally {
    await sql.end({ timeout: 2 });
  }
}

async function verifyAccounts() {
  const checkBoard = existsSync('starter.json');
  const checkSignup = process.argv.includes('--check-signup');
  if (!existsSync('lifecycle.sql') && !checkBoard && !checkSignup) return;
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY, PLAYER_ACCOUNTS_ENABLED } = process.env;
  const code = random(), salt = random();
  const env = {
    SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY, PLAYER_ACCOUNTS_ENABLED,
    PLAYER_EMAIL_PAUSED: 'true', ADMIN_SESSION_KEY: random() + random(),
    ADMIN_CODE_VERIFIER: salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex'),
  };
  // Exercise real one-time Auth links without sending anything to an inbox.
  // This transport has no production mail credential and cannot contact Resend.
  const outbox = [];
  const players = playerHandler({ env, readSettings: async () => ({ snapshot: {} }), request: async (url, options) => {
    if (new URL(url).origin === new URL(SUPABASE_URL).origin) return fetch(url, options);
    check(url === 'https://api.resend.com/emails');
    const message = JSON.parse(options.body);
    check(message.to.length === 1 && message.to[0].endsWith('@tests.jiuquest.invalid'));
    outbox.push(message);
    return Response.json({ id: random() });
  } });
  function delivered(email, kind, username = null) {
    const mail = outbox.shift();
    check(mail?.to[0] === email && !outbox.length);
    const link = mail.text.split('\n').find(line => line.startsWith('https://jiuquest.com/#' + kind + '='));
    check(link && mail.html.includes('href="' + link.replaceAll('&', '&amp;') + '"'));
    const params = new URLSearchParams(new URL(link).hash.slice(1));
    check(params.get(kind) && params.get('username') === username);
    return params.get(kind);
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
    .players.find(p => name.includes('@') ? p.email === name : p.username === name);
  async function claimUsername(email, password, signupUsername) {
    const prompt = await call('login', { email, password });
    check(prompt.needsUsername === true && prompt.message && prompt.visibility === 'username');
    check(!('user' in prompt) && !('token' in prompt) && !('progress' in prompt));
    const player = await call('login', { email, password, signupUsername });
    check(player.token && player.user.email === email && player.user.username === signupUsername &&
      player.user.visibility === prompt.visibility);
    return player;
  }
  if (checkBoard) {
    for (const byEmail of [false, true]) {
      const original = 'jqtest ' + random().slice(0, 17);
      const username = 'jqtest ' + random().slice(0, 17);
      const email = 'jqtest_' + random() + '@tests.jiuquest.invalid';
      const replacement = 'jqnew_' + random() + '@tests.jiuquest.invalid';
      const identity = byEmail ? { email } : { username: original };
      const password = random();
      const name = byEmail ? email : original;
      stage = 'profile preflight';
      check(!await lookup(name) && !await lookup(username) && !await lookup(replacement));
      if (byEmail) check(!await lookup(original));
      let id;
      try {
        stage = byEmail ? 'email account' : 'username registration';
        if (byEmail) {
          const { inviteUrl } = await call('admin-invite', identity, admin);
          const tokenHash = new URLSearchParams(new URL(inviteUrl).hash.slice(1)).get('invite');
          await call('accept-invite', { tokenHash, password });
        } else await call('register', { ...identity, password });
        const player = byEmail ? await claimUsername(email, password, original) : await call('login', { ...identity, password });
        id = player.user.id;
        check(Number.isFinite(Date.parse(player.user.createdAt)));
        const { token } = player;
        stage = 'starter score';
        const progress = JSON.parse(readFileSync('starter.json', 'utf8'));
        await call('save', { version: 0, progress }, token);
        const self = async () => (await call('leaderboard', {}, token)).self;
        const initial = await call('leaderboard', {}, token);
        const first = initial.self;
        check(initial.roster.length === 2 && initial.roster.every(row => row.place === null && row.score === 0));
        // A zero-point fighter has no public placement, even for its owner.
        check(player.user.username === original && player.user.visibility === 'username');
        check(first.score === 0 && first.character === 'Gus' && first.name === null
          && first.portrait.athleteFace === 'dean' && first.belt === 'white' && first.stripes === 2);
        check(first.profile.emblem === 'lion' && first.profile.techniques['double-leg-takedown'] === 50);
        stage = 'rename and sign in';
        await call('profile', { username, visibility: 'username', currentPassword: password }, token);
        const next = await call('login', { username, password });
        check(next.user.id === id && next.user.username === username && next.version === 1 && (await self()).name === null);
        if (byEmail) {
          check((await call('login', { email, password })).user.id === id);
          await call('profile', { username, visibility: 'email' }, token, 400);
          const shared = await call('profile', { username, visibility: 'email', displayEmail: email, confirmEmail: true }, token);
          check(shared.user.visibility === 'email' && shared.user.email === email && (await self()).name === null);
        } else await call('login', { ...identity, password }, null, 401);
        stage = 'hidden profile and Legendary results';
        await call('profile', { username, visibility: 'hidden' }, token);
        const [gus] = progress.fighters;
        gus.wins++;
        gus.matches++;
        gus.winsByMode.legendary++;
        gus.rivalDifficultyWon = 63;
        gus.matches++;
        gus.losses++;
        gus.lossesByMode.legendary++;
        gus.rivalDifficultyLost = 6;
        await call('save', { version: 1, progress }, token);
        const { self: final, roster } = await call('leaderboard', {}, token);
        check(final.name === null && final.score === 128 && final.counts.rivalDifficulty === 63 &&
          final.counts.lossLegendary === 1 && final.counts.lossRival === 6 && final.matches === 2 && final.wins === 1);
        check(roster.length === 2 && roster[0].active && roster[0].fighterId === gus.id &&
          !roster[1].active && roster[1].score === 0 && roster[1].place === null);
        stage = 'request email change';
        if (byEmail) await call('profile', { username, visibility: 'email', displayEmail: email, confirmEmail: true }, token);
        Object.assign(env, { PLAYER_EMAIL_PAUSED: 'false', RESEND_API_KEY: random(), PLAYER_EMAIL_FROM: 'accounts@jiuquest.com' });
        await call('email-start', { currentPassword: password, email: replacement }, token);
        const message = outbox.shift();
        check(message?.to[0] === replacement && !outbox.length);
        const verification = message.text.split('\n').find(line => /^\d{8}$/.test(line));
        check(verification && message.html.includes(verification));
        stage = 'verify changed address';
        const updated = await call('email-confirm', { code: verification }, token);
        check(updated.user.email === replacement && updated.user.id === id && (await self()).name === null);
        await call('email-confirm', { code: verification }, token, 400);
        await call('session', {}, next.token, 401);
        stage = 'check sign-in after email change';
        check((await call('login', { email: replacement, password })).user.id === id);
        check((await call('login', { username, password })).version === 2);
        if (byEmail) await call('login', { email, password }, null, 401);
        stage = 'change password';
        const fresh = random();
        await call('change', { currentPassword: password, password: fresh }, token);
        await call('session', {}, token, 401);
        const changed = await call('login', { username, password: fresh });
        check(changed.user.id === id && changed.user.createdAt === player.user.createdAt);
        stage = 'owner deletion';
        const confirmation = { currentPassword: fresh, confirm: 'DELETE' };
        await call('delete-account', { ...confirmation, confirm: '' }, changed.token, 400);
        check((await call('delete-account', confirmation, changed.token)).deleted);
        await call('session', {}, changed.token, 401);
        check(!await lookup(replacement) && !await lookup(username));
      } finally {
        const previous = stage;
        stage = 'profile test cleanup';
        const test = await lookup(name) || (!byEmail && await lookup(username)) || await lookup(replacement);
        if (test) {
          check(!id || test.id === id);
          await call('admin-archive', { id: test.id }, admin);
          await call('admin-delete', { id: test.id, confirm: test.email || test.username }, admin);
          check(!await lookup(name) && !await lookup(username) && !await lookup(replacement));
        }
        stage = previous;
      }
      console.log('Verified ' + (byEmail ? 'email' : 'username') + ' profile, score, email, password, owner deletion and cleanup.');
    }
    return;
  }
  const modes = existsSync('lifecycle.sql') ? ['register', 'admin-add', 'admin-invite', 'email-signup', 'email-invite'] : ['email-signup'];
  for (const mode of modes) {
    const signup = mode === 'email-signup';
    const checkEmail = mode.startsWith('email-');
    const byEmail = mode === 'admin-invite' || checkEmail;
    const suffix = random().slice(0, 17);
    const username = (byEmail ? 'jqtest ' : 'jqtest_') + suffix;
    const email = 'jqtest_' + suffix + '@tests.jiuquest.invalid';
    const name = byEmail ? email : username;
    const identity = byEmail ? { email } : { username };
    let password = signup ? String(randomInt(100000000)).padStart(8, '0') : random();
    stage = mode + ' preflight';
    check(!await lookup(name));
    if (identity.email) check(!await lookup(username));
    try {
      stage = mode;
      let created;
      if (checkEmail) {
        Object.assign(env, { PLAYER_EMAIL_PAUSED: 'false', RESEND_API_KEY: random(), PLAYER_EMAIL_FROM: 'accounts@jiuquest.com' });
        const kind = signup ? 'signup' : 'invite';
        if (signup) await call('register', { email, username });
        else check((await call('admin-invite', { email, send: true }, admin)).sent);
        const tokenHash = delivered(email, kind, signup ? username : null);
        const activation = signup ? { tokenHash, password, username } : { tokenHash, password };
        stage = mode + ' activation';
        await call('accept-' + kind, activation);
        await call('accept-' + kind, activation, null, signup ? 409 : 400);
        const original = signup ? await call('login', { email, password }) : await claimUsername(email, password, username);
        check(original.user.email === email && original.user.username === username);
        check((await call('login', { username, password })).user.id === original.user.id);
        stage = mode + ' reset';
        if (signup) await call('forgot', { email });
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
        check((await claimUsername(email, password, username)).user.id === id);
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
      check(!player.user.mustChangePassword && (identity.email ? player.user.email : player.user.username) === name);
      check(player.user.username === username);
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
        if (identity.email) check(!await lookup(username));
      }
      stage = previous;
    }
    console.log('Passed ' + mode + ', login, archive, restore and deletion.');
  }
}

try {
  await upgrade();
  await verifyAccounts();
} catch (error) {
  const code = String(error.code || error.message);
  console.error('Player release failed at ' + stage, /^[A-Z0-9_-]{3,48}$/.test(code) ? code : 'check failed');
  process.exitCode = 1;
}
