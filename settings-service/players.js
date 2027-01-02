import { createHash, randomBytes, randomInt } from 'node:crypto';
import { origins, signedIn } from './handler.js';
import { activityActions, playActivity } from './playActivity.js';
import { tournament } from './tournament.js';
import { hasPlayerMailer, sendAddressCode, sendPlayerMail } from './playerMail.js';
import { leaderboardStats, validRecord, publicStanding } from './leaderboard.js';
import { leaderboardSize, storedFighterLimit, storedLeaderboardWeights } from '../src/leaderboardWeights.js';
import { usernameHint, usernamePattern } from '../src/playerUsername.js';
import { passwordError } from '../src/playerPassword.js';
import { cloudRoster, matchFighterToUsername } from '../src/accountFighter.js';
import { createNameFilter, fighterNameError, storedBlockedWords } from '../src/nameModeration.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
// Supabase Auth keys password accounts by email. Only the server constructs
// these non-deliverable identifiers. No real address is auto-confirmed.
const playerSuffix = '@players.jiuquest.invalid';
const emailAddress = value => typeof value === 'string' && value.length <= 254 &&
  !value.trim().toLowerCase().endsWith(playerSuffix) && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value.trim())
  ? value.trim().toLowerCase() : null;
function playerIdentity(player) {
  const { email, ...other } = player;
  if (!email?.endsWith(playerSuffix)) return player;
  return { ...other, username: other.username || email.slice(0, -playerSuffix.length).replaceAll('.', ' ') };
}
const maxBytes = 128 * 1024;
const site = 'https://jiuquest.com/';
const badLogin = 'Unable to log in. Check your username or email and password. If your account is locked, contact the game admin.';
const emailMessage = 'If this account can be recovered, a reset link will arrive by email.';
const signupMessage = 'Check your email to confirm your account. If you already registered, log in or request a password reset.';

function validProgress(value) {
  if (!isObject(value) || Object.keys(value).some(k => !['fighters','selectedFighterId','gusStarterApplied','selectedOpponentId'].includes(k))) return false;
  const { fighters, selectedFighterId } = value;
  if (!Array.isArray(fighters) || !fighters.length || fighters.length > 7 ||
      new Set(fighters.map(f => f?.id)).size !== fighters.length || !fighters.some(f => f?.id === selectedFighterId)) return false;
  return fighters.every(f => isObject(f) && typeof f.id === 'string' && f.id.length <= 128 &&
    typeof f.name === 'string' && f.name.length <= 100 && isObject(f.progress) &&
    Object.values(f.progress).every(n => Number.isInteger(n) && n >= 0 && n <= 50) &&
    validRecord(f));
}

// Auth verifies passwords and issues one-time links. Only this service can access the
// private player data. Supabase tokens and admin keys never reach the game.
export function playerHandler({ env = process.env, request = fetch, readSettings } = {}) {
  return async function handler(req, res) {
    const origin = req.headers.origin;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (status, body = {}) => res.status(status).json(body);
    const error = (status, message) => reply(status, { message });
    if (!origins.has(origin)) return reply(403);
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'POST') return reply(405);
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'])) return reply(415);
    if (Number(req.headers['content-length']) > maxBytes || Buffer.byteLength(JSON.stringify(req.body ?? {})) > maxBytes) return reply(413);
    const { action, ...input } = req.body ?? {};
    if (typeof action !== 'string') return reply(400);
    const admin = action.startsWith('admin-');
    if (admin && (!/^[a-f0-9]{64}$/.test(env.ADMIN_SESSION_KEY) || !signedIn(req.headers.authorization, env.ADMIN_SESSION_KEY))) return reply(401);
    const root = env.SUPABASE_URL?.replace(/\/$/, '');
    const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
    const enabled = Boolean(/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(root) && key && env.PLAYER_ACCOUNTS_ENABLED === 'true');
    const mail = env.PLAYER_EMAIL_PAUSED === 'true' ? { emailPaused: true } :
      hasPlayerMailer(env) ? { emailDelivery: true } : {};
    if (action === 'status') return reply(200, { enabled, ...mail });
    if (!enabled) return reply(503);
    if (mail.emailPaused && (action === 'forgot' || action === 'admin-reset' ||
        (action === 'register' && input.email !== undefined))) {
      return error(503, 'Registration and password reset emails are temporarily unavailable. Please try again later.');
    }

    async function call(path, body, method = 'POST') {
      const result = await request(root + path, {
        method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
        headers: { apikey: key, 'Content-Type': 'application/json',
          ...(key.startsWith('eyJ') ? { Authorization: 'Bearer ' + key } : {}) },
        body: JSON.stringify(body),
      });
      const data = await result.json().catch(() => ({}));
      if (result.status === 429) throw new Error('rate');
      if (result.status >= 500 || result.status === 401 || (result.status === 403 && data.error_code !== 'otp_expired')) throw new Error('unavailable');
      return { ok: result.ok, data };
    }
    async function rpc(action, payload) {
      const { ok, data } = await call('/rest/v1/rpc/jq_account', { action, payload });
      if (!ok || !isObject(data)) throw new Error('unavailable');
      return data;
    }
    const limited = async (scope, value, max, seconds) => {
      const result = await rpc('rate', { key: digest(scope + ':' + value), max, seconds });
      if (result.limited) throw new Error('rate');
    };
    const ip = req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
    const denied = () => error(401, 'Your session ended. Log in again.');
    const taken = () => error(409, 'That username is taken. Choose another or log in.');
    const inappropriate = () => error(400, 'Choose a username without profanity, vulgar language or blocked words.');
    let requestFilter;
    async function nameFilter() {
      if (requestFilter) return requestFilter;
      const { snapshot } = await readSettings();
      requestFilter = createNameFilter(storedBlockedWords(snapshot));
      return requestFilter;
    }
    async function checkSignupName(name) {
      if (!usernamePattern.test(name)) return () => error(400, usernameHint);
      if ((await nameFilter()).containsProfanity(name)) return inappropriate;
      if ((await rpc('lookup', { username: name })).email) return taken;
      return null;
    }
    async function assignSignupName(session, hash, username) {
      if (!session.user || session.user.username || session.progress || session.user.mustChangePassword) throw new Error('unavailable');
      const result = await rpc('profile', { hash, previous: '', username, visibility: 'username', confirmEmail: false });
      if (result.taken) return null;
      if (result.user?.id !== session.user.id || result.user.username !== username) throw new Error('unavailable');
      return result.user;
    }
    async function finishEmailLogin(session, token, name, supplied) {
      const hash = digest(token);
      const { user, progress, version } = session;
      const visibility = user.visibility ?? 'username';
      let complete = false;
      try {
        const failure = await checkSignupName(name);
        if (failure) {
          if (supplied) return failure();
          return reply(200, { needsUsername: true, visibility,
            message: 'Choose an available username to finish logging in.' });
        }

        // Build the rename only from the authenticated save. Preserve every
        // other fighter verbatim, including any owner-only names.
        const payload = { hash, id: user.id, version, username: name, visibility };
        if (progress) {
          const active = progress.fighters.find(f => f.id === progress.selectedFighterId);
          if (!active) throw new Error('unavailable');
          const filter = await nameFilter();
          const fighter = { ...active };
          delete fighter.privateName;
          const renamed = matchFighterToUsername({ fighters: [fighter], selectedFighterId: active.id }, name, Date.now());
          const [saved] = cloudRoster(renamed, { username: name, visibility }, filter).fighters;
          payload.progress = { ...progress, fighters: progress.fighters.map(f => f === active ? saved : f) };
          payload.stats = leaderboardStats(payload.progress, filter);
        }
        // The claim and versioned save must either both commit or both roll back.
        const { ok, data } = await call('/rest/v1/rpc/jq_claim_username', { payload });
        if (!ok) throw new Error('unavailable');
        if (data.taken) return taken();
        if (data.conflict) return error(409, 'Your account changed on another device. Log in again.');
        if (data.denied) return denied();
        if (data.user?.id !== user.id || data.user.username !== name || data.user.visibility !== visibility ||
            data.version !== version + (progress ? 1 : 0)) throw new Error('unavailable');
        const response = await accountResponse({ token, user: data.user, version: data.version, progress: payload.progress ?? null,
          ...(!progress && supplied && { claimedUsername: true }) });
        complete = true;
        return response;
      } finally {
        if (!complete) await rpc('logout', { hash });
      }
    }
    async function accountResponse(result) {
      // Older rosters can still be played and renamed without losing progress.
      const roster = result.progress?.fighters;
      const filter = Array.isArray(roster) && await nameFilter();
      const progress = Array.isArray(roster) ? {
        ...result.progress, fighters: roster.map(f => ({ ...f, name: filter.safeFighterName(f.name) })),
      } : result.progress;
      return reply(200, { ...result, progress, user: playerIdentity(result.user), ...mail });
    }
    const inactive = () => error(409, 'This player is unavailable. Refresh the player list and try again.');
    async function verifyPassword(user, password) {
      if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 256) {
        return () => error(400, 'Enter your current password.');
      }
      await limited('login', ip, 60, 300);
      const { ok, data } = await call('/auth/v1/token?grant_type=password', { email: user.email, password });
      if (!ok && data.error_code === 'invalid_credentials') {
        await rpc('login', { email: user.email, valid: false });
        return () => error(400, 'Check your current password.');
      }
      if (!ok || data.user?.id !== user.id) return denied;
      return null;
    }
    async function findPlayer(email) {
      const { players } = await rpc('admin-list', { page: 1, search: email });
      return players.find(player => player.email === email);
    }
    async function privateLink(email, kind, existing) {
      const type = kind === 'reset' ? 'recovery' : 'invite';
      const { ok, data } = await call('/auth/v1/admin/generate_link', { type, email });
      if (!ok || !uuid(data.id) || (existing && data.id !== existing.id) || data.email !== email ||
          data.verification_type !== type || !/^[a-zA-Z0-9_-]{32,256}$/.test(data.hashed_token)) throw new Error('unavailable');
      return site + '#' + kind + '=' + (type === 'invite' ? data.id + '.' : '') + data.hashed_token;
    }
    async function resetLink(email) {
      if (!mail.emailDelivery) return call('/auth/v1/recover?redirect_to=' + encodeURIComponent(site), { email });
      const player = await findPlayer(email);
      if (!player?.confirmed || player.archived) return { ok: false };
      await sendPlayerMail(env, request, email, 'reset', await privateLink(email, 'reset', player));
      return { ok: true };
    }
    const change = async (id, password, signup) => {
      const result = await call('/auth/v1/admin/users/' + id, { password, app_metadata: { must_change_password: false } }, 'PUT');
      if (!result.ok) return error(400, 'Choose a different, stronger password. Request a fresh link if necessary.');
      if ((await rpc('password-reset', { id })).denied) return inactive();
      if (signup) {
        // The one-use link verified this identity. Scope the profile write to
        // that player and never give the browser a session from the link.
        const hash = randomBytes(32).toString('hex');
        try {
          const session = await rpc('login', { id, email: signup.email, valid: true, hash });
          if (session.user?.id !== id) return inactive();
          const assigned = await assignSignupName(session, hash, signup.username);
          if (!assigned) return reply(200, { needsUsername: true,
            message: 'That username was just taken. Log in with your email and choose another username.' });
          return reply(200, { username: assigned.username, message: 'Account created. Log in with your username or email.' });
        } finally {
          await rpc('logout', { hash });
        }
      }
      return reply(200, { message: 'Password updated. Log in with your new password.' });
    };

    try {
      const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization)?.[1];
      if (action === 'tournament') {
        if (!token) return denied();
        await limited(action, token, 160, 60);
        return await tournament({ input, hash: digest(token), uuid, call, reply, denied, readSettings });
      }
      if (action === 'presence') {
        const { mode, tab } = input;
        if (req.headers.authorization && !token) return denied();
        if (!['join', 'leave', 'list'].includes(mode) ||
            (mode === 'list' ? Object.hasOwn(input, 'tab') : !uuid(tab)) ||
            Object.keys(input).some(key => key !== 'mode' && key !== 'tab')) return reply(400);
        await limited(action, ip, 200, 60);
        // Privacy signals still permit reading the public list and withdrawing a tab.
        const privateView = req.headers['sec-gpc'] === '1' || req.headers.dnt === '1';
        const operation = privateView && mode === 'join' ? 'list' : mode;
        const { ok, data } = await call('/rest/v1/rpc/jq_presence', {
          action: operation, payload: {
            ...(operation !== 'list' && { tab }), ...(token && { hash: digest(token) }),
          },
        });
        if (!ok || !isObject(data)) return reply(503);
        if (data.denied) return denied();
        if (operation === 'leave') return data.ok === true ? reply(200, { ok: true }) : reply(503);
        if (!Array.isArray(data.players) || !Number.isSafeInteger(data.guests) || data.guests < 0) return reply(503);
        const filter = data.players.length && await nameFilter();
        const players = data.players.map(row => {
          const label = typeof row.name === 'string' ? row.name.trim() : '';
          const name = label && label.length <= 100 && !/[@\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(label)
            ? filter.safeFighterName(label) : 'Challenger';
          return { name, mine: Boolean(token && row.mine === true) };
        });
        return reply(200, { players, guests: data.guests });
      }
      if (activityActions.has(action)) {
        return await playActivity({ action, input, token, headers: req.headers,
          env, digest, ip, limited, call, uuid, reply, denied });
      }
      if (action === 'leaderboard') {
        await limited(action, ip, 120, 60);
        const { snapshot } = await readSettings();
        const weights = storedLeaderboardWeights(snapshot);
        const maxFightersPerAccount = storedFighterLimit(snapshot);
        // Only the standings query needs the cap. Keep score breakdowns limited to point factors.
        const { leaders, self, roster = [] } = await rpc(action, {
          weights: { ...weights, maxFightersPerAccount }, ...(token && { hash: digest(token) }),
        });
        if (!Array.isArray(leaders) || leaders.length > leaderboardSize || !Array.isArray(roster) || roster.length > 7) return reply(503);
        const filter = createNameFilter(storedBlockedWords(snapshot));
        const standing = row => publicStanding(row, weights, filter);
        return reply(200, {
          leaders: leaders.map(standing), weights, maxFightersPerAccount,
          self: token && self ? standing(self) : null,
          roster: token ? roster.map(row => ({
            ...standing(row), fighterId: row.fighterId, active: row.active === true,
          })) : [],
        });
      }
      const username = typeof input.username === 'string' ? input.username.trim() : '';
      if (action === 'admin-add' || (action === 'register' && input.email === undefined)) {
        if (!usernamePattern.test(username) || input.email !== undefined) return error(400, usernameHint);
        if ((await nameFilter()).containsProfanity(username)) return inappropriate();
        // Dots are reserved for spaces in the private Auth address. Existing aliases stay unchanged.
        const email = username.toLowerCase().replaceAll(' ', '.') + playerSuffix;
        const password = admin ? randomBytes(18).toString('base64url') : input.password;
        const problem = passwordError(password);
        if (problem) return error(400, problem);
        await limited(action, ip, admin ? 50 : 10, 900);
        if ((await rpc('lookup', { username })).email) return taken();
        const { ok, data } = await call('/auth/v1/admin/users', {
          email, password, email_confirm: true, app_metadata: { must_change_password: admin, username },
        });
        if (!ok && ['email_exists', 'user_already_exists'].includes(data.error_code)) {
          return taken();
        }
        if (!ok) return error(400, 'Couldn’t create the account. Try another username or a stronger password.');
        if (!uuid(data.id) || data.email !== email || !data.email_confirmed_at ||
            (admin && !data.app_metadata?.must_change_password)) return reply(503);
        return reply(200, admin ? { username: playerIdentity(data).username, temporaryPassword: password }
          : { message: 'Account created. Log in with your username and password.' });
      }
      if (admin) {
        if (action === 'admin-list') {
          const { page, search = '' } = input;
          if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || typeof search !== 'string' || search.length > 254) return reply(400);
          // Keep exact email lookups for signup and recovery on jq_account.
          const { ok, data: list } = await call('/rest/v1/rpc/jq_player_directory', { payload: { page, search } });
          if (!ok || !Array.isArray(list?.players)) return reply(503);
          return reply(200, { ...list, players: list.players.map(playerIdentity), ...mail });
        }
        if (action === 'admin-invite') {
          const email = emailAddress(input.email);
          if (!email) return error(400, 'Enter a valid email address.');
          if (input.send === true && !mail.emailDelivery) return error(503, 'Email delivery is unavailable. Create a private link instead.');
          await limited(action, ip, 50, 900);
          const existing = await findPlayer(email);
          if (existing?.archived || existing?.confirmed) return error(409, 'This player already has an account.');
          if (input.send === true) await limited('invite-email', email, 5, 3600);
          const inviteUrl = await privateLink(email, 'invite', existing);
          if (input.send !== true) return reply(200, { email, inviteUrl });
          await sendPlayerMail(env, request, email, 'invite', inviteUrl);
          return reply(200, { email, sent: true });
        }
        if (action === 'admin-limit') {
          if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) return reply(400);
          return reply(200, await rpc(action, { limit: input.limit }));
        }
        if (!uuid(input.id) || !['admin-unlock','admin-reset','admin-archive','admin-restore','admin-delete'].includes(action)) return reply(400);
        const payload = { id: input.id };
        if (action === 'admin-delete') {
          // The directory compares the current username literally, even after a rename.
          const byName = typeof input.confirm === 'string' && usernamePattern.test(input.confirm);
          payload.confirm = byName ? input.confirm.toLowerCase() + playerSuffix : emailAddress(input.confirm);
          if (!payload.confirm || payload.confirm !== (byName ? input.confirm + playerSuffix : input.confirm)) {
            return error(400, 'Type the exact username or email to delete this player.');
          }
        }
        const result = await rpc(action, payload);
        if (result.missing) return reply(404);
        if (result.denied) return action === 'admin-delete'
          ? error(409, 'Archive this player and enter the exact username or email first.') : inactive();
        if (action === 'admin-reset') {
          if (!emailAddress(result.email)) return error(400, 'This player has no recovery email.');
          await limited('reset', result.email, 3, 3600);
          if (!(await resetLink(result.email)).ok) return reply(503);
        }
        return reply(200);
      }
      const { password } = input;
      if (['login', 'register', 'forgot'].includes(action)) {
        const byName = action === 'login' && input.username !== undefined;
        let email = byName ? null : emailAddress(input.email);
        if (byName && !usernamePattern.test(username)) return error(400, usernameHint);
        if (!byName && !email) return error(400, 'Enter a valid email address.');
        if (action === 'forgot') {
          await limited('mail', ip, 10, 900);
          try {
            await limited('reset', email, 3, 3600);
            await resetLink(email);
          } catch (err) {
            if (err.message !== 'rate') throw err;
          }
          return reply(200, { message: emailMessage });
        }
        if (action === 'register') {
          if (!usernamePattern.test(username)) return error(400, usernameHint);
          const problem = !mail.emailDelivery && passwordError(password);
          if (problem) return error(400, problem);
          await limited('register', ip, 10, 900);
          const failure = await checkSignupName(username);
          if (failure) return failure();
          if (mail.emailDelivery) {
            await limited('signup-email', email, 3, 3600);
            const existing = await findPlayer(email);
            if (!existing?.confirmed && !existing?.archived) {
              const link = await privateLink(email, 'signup', existing);
              await sendPlayerMail(env, request, email, 'signup', link, username);
            }
            return reply(200, { message: signupMessage });
          }
          // With Auth-managed delivery the name is claimed after confirmed login.
          const { ok, data } = await call('/auth/v1/signup?redirect_to=' + encodeURIComponent(site),
            { email, password, data: { signup_username: username } });
          if (!ok && !['user_already_exists','email_exists'].includes(data.error_code)) {
            return error(400, 'Registration failed. Check your email address and choose a stronger password.');
          }
          return reply(200, { message: signupMessage });
        }
        if (!password || typeof password !== 'string' || Buffer.byteLength(password) > 256) return error(401, badLogin);
        await limited('login', ip, 60, 300);
        if (byName) {
          // The Auth address is private and does not change when a player renames.
          const identity = await rpc('lookup', { username });
          if (!identity.email) return error(401, badLogin);
          email = identity.email;
        }
        const { ok, data } = await call('/auth/v1/token?grant_type=password', { email, password });
        if (!ok && !['invalid_credentials', 'email_not_confirmed', 'user_banned'].includes(data.error_code)) return reply(503);
        const valid = ok && uuid(data.user?.id) && !!data.user.email_confirmed_at;
        const token = randomBytes(32).toString('hex');
        const session = await rpc('login', { email, valid, ...(valid && { id: data.user.id, hash: digest(token) }) });
        if (!valid || session.denied || session.user?.id !== data.user.id) return error(401, badLogin);
        if (!session.user.username && !session.user.mustChangePassword && emailAddress(session.user.email)) {
          // Only a fresh, Auth-managed signup can already have a proposed
          // name. Never infer one from an existing roster or email address.
          const proposed = !session.progress && data.user.user_metadata?.signup_username;
          const supplied = input.signupUsername !== undefined;
          const name = supplied ? input.signupUsername : proposed;
          return await finishEmailLogin(session, token, typeof name === 'string' ? name.trim() : '', supplied);
        }
        return await accountResponse({ ...session, token });
      }
      if (action === 'reset' || action === 'accept-invite' || action === 'accept-signup') {
        const type = action === 'reset' ? 'recovery' : 'invite';
        const problem = passwordError(password);
        if (problem) return error(400, problem);
        if (typeof input.tokenHash !== 'string') return reply(400);
        const [inviteId, hash, extra] = type === 'invite' ? input.tokenHash.split('.') : [null, input.tokenHash];
        if (extra !== undefined || (type === 'invite' && !uuid(inviteId)) || !/^[a-zA-Z0-9_-]{32,256}$/.test(hash)) return reply(400);
        await limited('recovery', ip, 20, 900);
        if (action === 'accept-signup') {
          // A taken or blocked name must not consume the one-use email link.
          const failure = await checkSignupName(username);
          if (failure) return failure();
        }
        // Do not consume a pending invitation during an archive. Only the
        // identity returned by Auth may be used for the password change.
        const invited = inviteId ? await rpc('admin-reset', { id: inviteId }) : null;
        if (invited && !invited.email) return error(409, 'This invitation is inactive. Contact the game admin.');
        const { ok, data } = await call('/auth/v1/verify', { type, token_hash: hash });
        if (!ok || !uuid(data.user?.id) || (inviteId && data.user.id !== inviteId)) {
          return error(400, 'This link expired or was already used. Request a new link.');
        }
        const target = invited || await rpc('admin-reset', { id: data.user.id });
        if (!target.email || target.email !== data.user.email || !emailAddress(target.email)) return inactive();
        return await change(data.user.id, password, action === 'accept-signup' ? { email: target.email, username } : null);
      }

      if (!token) return denied();
      const hash = digest(token);
      if (action === 'email-start' || action === 'delete-account') {
        const deleting = action === 'delete-account';
        const email = emailAddress(input.email);
        if (deleting && input.confirm !== 'DELETE') return error(400, 'Type DELETE to confirm permanent deletion.');
        if (!deleting && !mail.emailDelivery) return error(503, 'Email changes are temporarily unavailable.');
        if (!deleting && !email) return error(400, 'Enter a valid email address.');
        const { user } = await rpc('session', { hash });
        if (!user || user.mustChangePassword) return denied();
        if (!deleting && email === user.email) return error(400, 'Enter a different email address.');
        const failure = await verifyPassword(user, input.currentPassword);
        if (failure) return failure();
        if (deleting) {
          const result = await rpc(action, { hash, id: user.id, confirm: input.confirm });
          if (!result.deleted) return denied();
          return reply(200, { deleted: true });
        }
        await limited(action, ip, 15, 900);
        await limited('email-owner', user.id, 5, 900);
        await limited('email-target', email, 3, 900);
        const code = String(randomInt(100000000)).padStart(8, '0');
        const result = await rpc(action, { hash, id: user.id, email, codeHash: digest('change:' + token + ':' + code) });
        if (result.denied) return denied();
        if (result.send === true) await sendAddressCode(env, request, email, code);
        return reply(200, { message: 'If this address is available, a confirmation code will arrive by email. It expires in 10 minutes.' });
      }
      if (action === 'email-confirm') {
        const invalid = () => error(400, 'Invalid or expired code. Check the code or request a new one.');
        if (typeof input.code !== 'string' || !/^\d{8}$/.test(input.code)) return invalid();
        await limited(action, ip, 60, 300);
        // Only the address from the single-use, session-bound challenge can
        // become the verified login. Ignore all client-supplied IDs and addresses.
        const target = await rpc(action, { hash, codeHash: digest('change:' + token + ':' + input.code) });
        if (target.denied) return denied();
        if (!uuid(target.id) || !emailAddress(target.email)) return invalid();
        const { ok, data } = await call('/auth/v1/admin/users/' + target.id, {
          email: target.email, email_confirm: true,
        }, 'PUT');
        if (!ok || data.id !== target.id || data.email !== target.email || !data.email_confirmed_at) {
          return error(409, 'Couldn’t confirm this address. Please check your account and request a new code.');
        }
        const { user } = await rpc('session', { hash });
        if (user?.id !== target.id || user.email !== target.email) return denied();
        return reply(200, { user: playerIdentity(user) });
      }
      if (action === 'profile') {
        const { visibility, currentPassword } = input;
        if (typeof input.username !== 'string' || !['hidden', 'email', 'username'].includes(visibility)) return reply(400);
        if (username && !usernamePattern.test(username)) return error(400, usernameHint);
        await limited('profile', ip, 30, 300);
        const { user } = await rpc('session', { hash });
        if (!user || user.mustChangePassword) return denied();
        if (!username && (user.username || visibility === 'username')) return error(400, usernameHint);
        if ((username !== user.username || visibility === 'username') && (await nameFilter()).containsProfanity(username)) return inappropriate();
        if (visibility === 'email' && (!emailAddress(user.email) || input.displayEmail !== user.email ||
            (user.visibility !== 'email' && input.confirmEmail !== true))) {
          return error(400, 'Confirm that you want your email shown publicly.');
        }
        if (username !== (user.username ?? '')) {
          const failure = await verifyPassword(user, currentPassword);
          if (failure) return failure();
        }
        const result = await rpc(action, { hash, username, visibility, previous: user.username ?? '',
          ...(visibility === 'email' && { previousEmail: user.email }), confirmEmail: input.confirmEmail === true });
        if (result.taken) return taken();
        if (result.conflict) return error(409, 'Account changed on another device. Log in again.');
        if (!result.user || result.user.id !== user.id) return denied();
        return reply(200, { user: playerIdentity(result.user) });
      }
      if (action === 'change') {
        const problem = passwordError(password);
        if (problem) return error(400, problem);
        if (!input.currentPassword || typeof input.currentPassword !== 'string' ||
          Buffer.byteLength(input.currentPassword) > 256 || password === input.currentPassword) return error(400, 'Choose a different password.');
        const { user } = await rpc('session', { hash });
        if (!user) return denied();
        const failure = await verifyPassword(user, input.currentPassword);
        if (failure) return failure();
        return await change(user.id, password);
      }
      if (!['save','session','logout'].includes(action)) return reply(400);
      const payload = { hash };
      if (action === 'save') {
        if (!Number.isSafeInteger(input.version) || input.version < 0 || !validProgress(input.progress)) return reply(400);
        const filter = await nameFilter();
        if (input.progress.fighters.some(fighter => filter.safeFighterName(fighter.name) !== fighter.name)) return error(400, fighterNameError);
        Object.assign(payload, { version: input.version, progress: input.progress, stats: leaderboardStats(input.progress, filter) });
      }
      const result = await rpc(action, payload);
      if (result.denied) return denied();
      if (result.conflict) return error(409, 'Another device saved newer progress. Reload to use that save.');
      if (action === 'session') return await accountResponse(result);
      return reply(200, result);
    } catch (err) {
      if (err.message === 'mail') return error(503, 'Couldn’t send the email. Please try again later.');
      if (err.message === 'rate') return error(429, 'Too many requests. Please try again later.');
      return reply(503);
    }
  };
}
