import { validArenaMode } from '../src/arenaModes.js';
import { allMoves } from '../src/data/curriculum.js';

const techniques = new Set(allMoves.map(move => move.id));
export const activityActions = new Set(['play-event', 'admin-play-history', 'admin-play-flags', 'admin-play-classify']);
const only = (obj, keys) => Object.keys(obj).every(key => keys.includes(key));
const iso = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : undefined;

function validEvent(input, token, uuid) {
  if (!only(input, ['eventId', 'guestId', 'kind', 'result', 'mode', 'technique', 'build', 'test']) ||
      !uuid(input.eventId) || (token ? input.guestId !== undefined : !uuid(input.guestId)) ||
      typeof input.test !== 'boolean' || !iso(input.build, /^(?:[a-f0-9]{40}|development|unknown)$/)) return false;
  if (input.kind === 'training_complete') {
    return input.mode === undefined && techniques.has(input.technique) && ['pass', 'fail'].includes(input.result);
  }
  if (input.technique !== undefined || !validArenaMode(input.mode)) return false;
  return (input.kind === 'match_start' && input.result === undefined) ||
    (input.kind === 'match_complete' && ['win', 'loss'].includes(input.result));
}

function validReport(input, uuid) {
  const { page = 1, days = 30, identity = 'all', audience = 'players', location = 'all', activity = 'all', userId } = input;
  return only(input, ['page', 'days', 'identity', 'audience', 'userId', 'location', 'activity']) &&
    ['all', 'utah', 'outside-utah', 'unknown'].includes(location) && ['all', 'matches', 'training'].includes(activity) &&
    Number.isSafeInteger(page) && page >= 1 && page <= 1000000 &&
    [1, 7, 30, 90, 365].includes(days) && ['account', 'guest', 'all'].includes(identity) &&
    ['players', 'tests', 'all'].includes(audience) && (userId === undefined || uuid(userId));
}

// playerHandler enforces the same origin, admin signature, method, body and
// no-store rules as account management before dispatching these actions.
export async function playActivity({ action, input, token, headers, env, digest, ip, limited, call, uuid, reply, denied }) {
  let payload = input;
  if (action === 'play-event') {
    if (env.PLAY_ACTIVITY_PAUSED === 'true' || headers['sec-gpc'] === '1' || headers.dnt === '1') {
      return reply(200, { ok: true });
    }
    if (headers.authorization !== undefined && !token) return denied();
    if (!validEvent(input, token, uuid)) return reply(400);
    await limited(action, ip, 180, 60);
    // Geographic hints only from the hosting edge, never from the client body.
    // A relay or a mobile network can be hundreds of miles from the player.
    const code = env.VERCEL === '1' ? iso(headers['x-vercel-ip-country'], /^[A-Z]{2}$/) : undefined;
    const country = code === 'XX' ? undefined : code;
    const region = country && iso(headers['x-vercel-ip-country-region'], /^[A-Z0-9]{1,3}$/);
    const automated = /HeadlessChrome|Playwright|Puppeteer|Selenium|bot\b|spider|crawler|^curl\/|^python-requests\/|^node$/i
      .test(headers['user-agent'] || '');
    payload = { ...input, ...(token && { hash: digest(token) }), country, region,
      test: input.test || automated || input.build === 'development' || env.VERCEL_ENV === 'preview' };
  } else if (action === 'admin-play-history') {
    if (!validReport(input, uuid)) return reply(400);
  } else if (action === 'admin-play-classify') {
    if (!only(input, ['id', 'internal']) || !uuid(input.id) || typeof input.internal !== 'boolean') return reply(400);
  } else if (action === 'admin-play-flags') {
    if (!only(input, ['ids']) || !Array.isArray(input.ids) || input.ids.length > 25 || !input.ids.every(uuid)) return reply(400);
  } else return reply(400);

  const { ok, data } = await call('/rest/v1/rpc/jq_play_activity', { action, payload });
  if (!ok || !data || typeof data !== 'object' || Array.isArray(data)) return reply(503);
  if (data.denied) return action === 'play-event' ? denied() : reply(404);
  if (action === 'play-event') return data.ok === true ? reply(200, { ok: true }) : reply(503);
  return reply(200, data);
}
