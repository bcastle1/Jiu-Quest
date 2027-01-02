import { createHmac, pbkdf2, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  defaultArenaMode, defaultArenaSeconds, storedTournamentSeconds, validArenaMode, validArenaSeconds, validTechniqueSeconds,
} from '../src/arenaModes.js';
import { positionLabels } from '../src/data/curriculum.js';
import { completeLeaderboardWeights, storedFighterLimit, storedLeaderboardWeights, validFighterLimit, validLeaderboardWeights } from '../src/leaderboardWeights.js';
import { createNameFilter, storedBlockedWords, validBlockedWords } from '../src/nameModeration.js';
import { completeOutcome, publicMusic, validMusic, validOutcome } from '../src/platformSettings.js';
import { normalizeRivals } from '../src/rivals.js';

const derive = promisify(pbkdf2);
export const origins = new Set(['https://jiuquest.com', 'https://www.jiuquest.com']);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const sessionDuration = 30 * 60 * 1000;
const failures = new Map();

export function validChanges(availability, catalog) {
  return Boolean(isObject(availability) && Object.entries(availability).every(([id, values]) =>
    Object.hasOwn(catalog, id) && isObject(values) && Object.entries(values).every(([surface, flag]) =>
      catalog[id].includes(surface) && typeof flag === 'boolean')));
}

const validPosition = position => typeof position === 'string' && Object.hasOwn(positionLabels, position);
const validEnd = position => position === 'hold' || validPosition(position);

// A missing move inherits its lesson starts. An empty list explicitly
// disables every start for that move without changing other game settings.
function validArenaStarts(starts, catalog) {
  return Object.entries(starts).every(([id, positions]) =>
    Object.hasOwn(catalog, id) && Array.isArray(positions)
    && positions.every(validPosition)
    && new Set(positions).size === positions.length);
}

// 'hold' keeps the current role. Omitting a move restores its normal outcome.
function validArenaEnds(ends, catalog) {
  return Object.entries(ends).every(([id, position]) =>
    Object.hasOwn(catalog, id) && validEnd(position));
}

// A rule for a start never enables it. The Arena checks availability first.
function validArenaEndsByStart(ends, catalog) {
  return Object.entries(ends).every(([id, rules]) =>
    Object.hasOwn(catalog, id) && isObject(rules)
    && Object.entries(rules).every(([from, to]) => validPosition(from) && validEnd(to)));
}

// Existing saves and older clients may lack some Arena settings.
function storedArenaSeconds(snapshot) {
  return validArenaSeconds(snapshot.arenaSeconds) ? snapshot.arenaSeconds : defaultArenaSeconds;
}

function storedDefaultArenaMode(snapshot) {
  return validArenaMode(snapshot.defaultArenaMode) ? snapshot.defaultArenaMode : defaultArenaMode;
}

function currentSettings(snapshot, admin = false) {
  const settings = {
    ...snapshot,
    arenaSeconds: storedArenaSeconds(snapshot),
    tournamentSeconds: storedTournamentSeconds(snapshot),
    defaultArenaMode: storedDefaultArenaMode(snapshot),
    leaderboardWeights: storedLeaderboardWeights(snapshot),
    maxFightersPerAccount: storedFighterLimit(snapshot),
  };
  if (!admin && snapshot.music) settings.music = publicMusic(snapshot.music);
  // A new name rule takes effect immediately. Publishing unrelated settings
  // must not permanently overwrite the rival's original name.
  if (snapshot.rivals) {
    const filter = createNameFilter(storedBlockedWords(snapshot));
    settings.rivals = snapshot.rivals.map(rival => ({ ...rival, name: filter.safeFighterName(rival.name) }));
  }
  return settings;
}

function signature(expires, secret) {
  return createHmac('sha256', secret).update('jiuquest-moves:' + expires).digest('hex');
}

export function signedIn(auth, secret) {
  const match = /^Bearer (\d{13})\.([a-f0-9]{64})$/.exec(auth);
  return match && Number(match[1]) > Date.now()
    && timingSafeEqual(Buffer.from(signature(match[1], secret)), Buffer.from(match[2]));
}

// Keep repeated bad codes from consuming unbounded work on a warm function instance.
async function login(code, ip, verifier, secret) {
  const now = Date.now();
  for (const [key, item] of failures) if (item.until <= now) failures.delete(key);
  const bucket = failures.get(ip) ?? { count: 0, until: now + 60000 };
  if (bucket.count >= 5 || failures.size >= 2000) return { status: 429 };
  bucket.count++;
  failures.set(ip, bucket);
  if (typeof code !== 'string' || !code || code.length > 256) return { status: 401 };
  const [salt, expected] = verifier.split(':');
  const actual = await derive(code, salt, 600000, 32, 'sha256');
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) return { status: 401 };
  failures.delete(ip);
  const expires = now + sessionDuration;
  return { status: 200, body: { token: expires + '.' + signature(expires, secret) } };
}

// Keep existing edits independent of Pages. Only authenticated saves with
// newer IDs need a copy of the catalog from the published game.
export async function publishedMoveIds(request = fetch) {
  const response = await request('https://jiuquest.com/move-ids.json', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Game catalog unavailable');
  const ids = await response.json();
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string'
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && !Object.hasOwn(Object.prototype, id))) {
    throw new Error('Invalid game catalog');
  }
  return ids;
}

export function settingsHandler({ read, write, notify, catalog, loadMoveIds, env = process.env }) {
  async function commit(updated, etag) {
    if (!(await write(updated, etag))) return false;
    // Storage is authoritative. A notification outage must not turn a
    // successful save into a retry that could overwrite another edit.
    try {
      await notify?.({ version: updated.version, rivalVersion: updated.rivalVersion ?? 0 });
    } catch { /* Reconnecting clients fetch the latest snapshot. */ }
    return true;
  }

  return async function handler(req, res) {
    const reply = (status, body = {}) => res.status(status).json(body);
    const origin = req.headers.origin;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Origin, Authorization');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (origins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (req.method !== 'GET') return reply(403);
    if (req.method === 'OPTIONS') return res.status(204).end();

    try {
      const secret = env.ADMIN_SESSION_KEY;
      const configured = /^[a-f0-9]{64}$/.test(secret);
      if (req.method === 'GET') {
        const admin = req.headers.authorization !== undefined;
        if (admin && (!configured || !signedIn(req.headers.authorization, secret))) return reply(401);
        const { snapshot } = await read();
        return reply(200, currentSettings(snapshot, admin));
      }
      if (!['POST', 'PUT'].includes(req.method)) return reply(405);
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'])) return reply(415);
      // A settings draft may include a stale copy of the roster. Only a
      // dedicated roster request can change it.
      const rosterWrite = req.method === 'PUT' && isObject(req.body) && Object.hasOwn(req.body, 'rivals')
        && !Object.hasOwn(req.body, 'version') && !Object.hasOwn(req.body, 'availability');
      // All 50 techniques with 26 starts and individual endings can exceed 64 KiB.
      const positionWrite = req.method === 'PUT' && (isObject(req.body?.arenaStarts) || isObject(req.body?.arenaEnds));
      const perStartWrite = req.method === 'PUT' && isObject(req.body?.arenaEndsByStart);
      const musicWrite = req.method === 'PUT' && isObject(req.body?.music);
      const maxBytes = rosterWrite || perStartWrite || musicWrite ? 128 * 1024 : positionWrite ? 64 * 1024 : 16 * 1024;
      if (Number(req.headers['content-length']) > maxBytes || Buffer.byteLength(JSON.stringify(req.body ?? {})) > maxBytes) {
        return reply(413);
      }
      const verifier = env.ADMIN_CODE_VERIFIER;
      if (!configured || !/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(verifier)) return reply(503);
      if (req.method === 'POST') {
        const ip = req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress;
        const result = await login(req.body?.code, ip, verifier, secret);
        return reply(result.status, result.body);
      }
      if (!signedIn(req.headers.authorization, secret)) return reply(401);
      if (rosterWrite) {
        const { rivalVersion } = req.body;
        if (Object.keys(req.body).length !== 2 || !Number.isSafeInteger(rivalVersion)
            || rivalVersion < 0 || rivalVersion === Number.MAX_SAFE_INTEGER) return reply(400);
        const current = await read();
        if ((current.snapshot.rivalVersion ?? 0) !== rivalVersion) return reply(409);
        const rivals = normalizeRivals(req.body.rivals, createNameFilter(storedBlockedWords(current.snapshot)));
        if (!rivals) return reply(400);
        const updated = { ...current.snapshot, rivals, rivalVersion: rivalVersion + 1 };
        if (!(await commit(updated, current.etag))) return reply(409);
        return reply(200, currentSettings(updated));
      }
      const {
        availability, arenaStarts, arenaEnds, arenaEndsByStart, arenaSeconds, tournamentSeconds, defaultArenaMode: mode,
        leaderboardWeights, maxFightersPerAccount, version,
      } = req.body ?? {};
      if (!Number.isSafeInteger(version) || version < 0 || version === Number.MAX_SAFE_INTEGER) return reply(400);
      // Each editor publishes only its own draft. In particular a public,
      // redacted copy of the music library must never replace the full one.
      for (const [field, validate] of Object.entries({ blockedWords: validBlockedWords, outcome: validOutcome, music: validMusic })) {
        if (!Object.hasOwn(req.body, field)) continue;
        if (Object.keys(req.body).length !== 2 || !validate(req.body[field])) return reply(400);
        const current = await read();
        if (current.snapshot.version !== version) return reply(409);
        const value = field === 'outcome' ? completeOutcome(req.body.outcome, current.snapshot.outcome) : req.body[field];
        const updated = { ...current.snapshot, [field]: value, version: version + 1 };
        if (!(await commit(updated, current.etag))) return reply(409);
        // Older clients cache each save response. Only the music editor
        // understands the private fields and can exclude them from storage.
        return reply(200, currentSettings(updated, field === 'music'));
      }
      const positionSettings = [arenaStarts, arenaEnds, arenaEndsByStart].filter(field => field !== undefined);
      if (!isObject(availability) || !positionSettings.every(isObject)) return reply(400);
      let allowed = catalog;
      const requestedIds = [availability, ...positionSettings].flatMap(Object.keys);
      if (loadMoveIds && requestedIds.some(id => !Object.hasOwn(catalog, id))) {
        const ids = await loadMoveIds();
        const published = Object.fromEntries(ids.map(id => [id, ['training', 'arena', 'insights']]));
        allowed = { ...published, ...catalog };
      }
      if (!validChanges(availability, allowed) || !validArenaStarts(arenaStarts ?? {}, allowed)
        || !validArenaEnds(arenaEnds ?? {}, allowed) || !validArenaEndsByStart(arenaEndsByStart ?? {}, allowed)) return reply(400);
      if (arenaSeconds !== undefined && !validArenaSeconds(arenaSeconds)) return reply(400);
      if (tournamentSeconds !== undefined && !validTechniqueSeconds(tournamentSeconds)) return reply(400);
      if (mode !== undefined && !validArenaMode(mode)) return reply(400);
      if (leaderboardWeights !== undefined && !validLeaderboardWeights(completeLeaderboardWeights(leaderboardWeights))) return reply(400);
      if (maxFightersPerAccount !== undefined && !validFighterLimit(maxFightersPerAccount)) return reply(400);
      const current = await read();
      if (current.snapshot.version !== version) return reply(409);
      const priorWeights = storedLeaderboardWeights(current.snapshot);
      const updated = {
        ...current.snapshot,
        availability,
        ...(arenaStarts !== undefined && { arenaStarts }),
        ...(arenaEnds !== undefined && { arenaEnds }),
        ...(arenaEndsByStart !== undefined && { arenaEndsByStart }),
        arenaSeconds: arenaSeconds ?? storedArenaSeconds(current.snapshot),
        tournamentSeconds: tournamentSeconds ?? storedTournamentSeconds(current.snapshot),
        defaultArenaMode: mode ?? storedDefaultArenaMode(current.snapshot),
        leaderboardWeights: completeLeaderboardWeights(leaderboardWeights, priorWeights) ?? priorWeights,
        maxFightersPerAccount: maxFightersPerAccount ?? storedFighterLimit(current.snapshot),
        version: version + 1,
      };
      if (!(await commit(updated, current.etag))) return reply(409);
      return reply(200, currentSettings(updated));
    } catch {
      return reply(503);
    }
  };
}
