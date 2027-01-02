import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createNameFilter, storedBlockedWords } from './nameModeration.js';
import { verifyAdminCode } from './adminCode.js';
import {
  defaultArenaMode, defaultArenaSeconds, defaultTournamentSeconds, storedTournamentSeconds, validArenaMode, validArenaSeconds,
} from './arenaModes.js';
import { defaultLeaderboardWeights, storedLeaderboardWeights } from './leaderboardWeights.js';
import { normalizeRivals } from './rivals.js';
import { publicMusic, validMusic, validOutcome, validPublicMusic } from './platformSettings.js';
import { validArenaEnd, validEndingsByStart } from './moveAvailability.js';
import { listenForSettings } from './liveSettings.js';

const live = ['jiuquest.com', 'www.jiuquest.com'].includes(window.location.hostname);
const endpoint = live ? 'https://jiuquest-settings.vercel.app/api/move-availability'
  : import.meta.env.DEV && import.meta.env.VITE_ADMIN_CODE_VERIFIER ? '/move-availability' : null;
const events = live ? 'https://jiuquest-settings.vercel.app/api/settings-events'
  : endpoint && window.location.hostname === '127.0.0.1' && window.__jqLiveSettingsForTests ? '/settings-events' : null;
const cacheKey = 'jiuquest:published-moves:v1';
// Isolated renderer tests opt into their full curriculum on a loopback server.
// The public site always reads settings from the shared endpoint.
const fixture = window.location.hostname === '127.0.0.1' && window.__jqMoveAvailabilityForTests;
const defaults = { version: 0, availability: fixture || {}, arenaSeconds: defaultArenaSeconds, defaultArenaMode,
  tournamentSeconds: defaultTournamentSeconds, leaderboardWeights: defaultLeaderboardWeights };

async function request(method, body, token) {
  const response = await fetch(endpoint, {
    method, cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw Object.assign(new Error('Settings request failed'), { status: response.status });
  return response.json();
}

export async function adminSession(code) {
  if (!live) return await verifyAdminCode(code) ? 'local' : null;
  const { token } = await request('POST', { code });
  return token;
}

function checkedSettings(snapshot) {
  if (!Number.isSafeInteger(snapshot?.version) || snapshot.version < 0 || !snapshot.availability
      || typeof snapshot.availability !== 'object' || Array.isArray(snapshot.availability)) return null;
  if (snapshot.outcome !== undefined && !validOutcome(snapshot.outcome)) return null;
  if (snapshot.music !== undefined && !validPublicMusic(snapshot.music)) return null;
  const starts = snapshot.arenaStarts;
  if (starts !== undefined && (!starts || typeof starts !== 'object' || Array.isArray(starts)
      || !Object.values(starts).every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string')))) return null;
  const ends = snapshot.arenaEnds;
  if (ends !== undefined && (!ends || typeof ends !== 'object' || Array.isArray(ends)
      || !Object.values(ends).every(validArenaEnd))) return null;
  const byStart = snapshot.arenaEndsByStart;
  if (byStart !== undefined && (!byStart || typeof byStart !== 'object' || Array.isArray(byStart)
      || !Object.values(byStart).every(validEndingsByStart))) return null;
  if (snapshot.rivals === undefined && snapshot.rivalVersion === undefined) return snapshot;
  if (!Number.isSafeInteger(snapshot.rivalVersion) || snapshot.rivalVersion < 0) return null;
  const rivals = normalizeRivals(snapshot.rivals, createNameFilter(storedBlockedWords(snapshot)));
  return rivals && { ...snapshot, rivals };
}

function cachedSettings() {
  try {
    return checkedSettings(JSON.parse(localStorage.getItem(cacheKey)));
  } catch { /* Local storage is optional. */ }
  return null;
}

export function useMoveAvailability(token, onExpired, inArena = false) {
  const [snapshot, setSnapshot] = useState(endpoint ? null : defaults);
  const [error, setError] = useState(false);
  const [liveReady, setLiveReady] = useState(false);
  const pending = useRef(null);
  const writes = useRef(0);
  const latest = useRef(null);
  const accept = useCallback((response, authenticated = false) => {
    // Only the editor gets hidden tracks and editorial notes. Even on an
    // admin's device the persistent cache contains just the player view.
    if (authenticated && response.music !== undefined && !validMusic(response.music)) throw new Error('Invalid library');
    const next = checkedSettings(authenticated && response.music
      ? { ...response, music: publicMusic(response.music) } : response);
    if (!next) throw new Error('Invalid game settings');
    // A GET started before a save can arrive after it. Both revisions are
    // monotonic, even when only a rival's difficulty changed.
    const prior = latest.current;
    if (prior && (prior.version > next.version || (prior.rivalVersion ?? 0) > (next.rivalVersion ?? 0))) return prior;
    if (!prior || prior.version !== next.version || prior.rivalVersion !== next.rivalVersion) {
      latest.current = next;
      setSnapshot(next);
      try { localStorage.setItem(cacheKey, JSON.stringify(next)); } catch { /* Keep the live copy. */ }
    }
    setError(false);
    return latest.current;
  }, []);

  const refresh = useCallback(() => {
    if (!endpoint) return;
    if (pending.current) return pending.current;
    pending.current = request('GET').then(accept).catch(() => {
      setError(true);
      setSnapshot(current => current ?? cachedSettings());
    }).finally(() => { pending.current = null; });
    return pending.current;
  }, [accept]);

  useEffect(() => {
    if (!events) return;
    let active = true;
    let retry;
    const received = hint => latest.current && latest.current.version >= hint.version
      && (latest.current.rivalVersion ?? 0) >= hint.rivalVersion;
    async function sync(hint, attempt = 0) {
      // A save can land while a previous read is still in flight. Wait for
      // that read to finish, then fetch again if it missed the announcement.
      if (pending.current) await pending.current;
      if (!active) return;
      if (hint && received(hint)) return;
      await refresh();
      // A read replica can lag the notification. Recheck the announced
      // revision briefly without starting overlapping requests.
      if (active && hint && !received(hint) && attempt < 3) {
        clearTimeout(retry);
        retry = setTimeout(() => sync(hint, attempt + 1), 350 * 2 ** attempt);
      }
    }
    const stop = listenForSettings(events, sync, setLiveReady);
    return () => { active = false; clearTimeout(retry); stop(); };
  }, [refresh]);

  useEffect(() => {
    if (!endpoint) return;
    const check = () => { if (!document.hidden) refresh(); };
    const otherTab = async event => {
      if (event.key !== cacheKey) return;
      // A read started before the other tab saved can still return the old roster.
      if (pending.current) await pending.current;
      check();
    };
    refresh();
    window.addEventListener('online', check);
    window.addEventListener('focus', check);
    window.addEventListener('storage', otherTab);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('online', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('storage', otherTab);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, inArena]);

  useEffect(() => {
    if (!endpoint) return;
    // Every visible screen needs the same fallback when streams are blocked.
    // Keep a slower safety check for a missed event on a healthy stream.
    const delay = !liveReady || error ? 2000 : inArena ? 10000 : 30000;
    const interval = setInterval(() => {
      if (!document.hidden && navigator.onLine !== false) refresh();
    }, delay);
    return () => clearInterval(interval);
  }, [refresh, inArena, liveReady, error]);

  const publish = useCallback(async draft => {
    if (!endpoint || !token) throw new Error('Sign in to publish');
    writes.current++;
    try {
      const saved = await request('PUT', draft, token);
      if (draft.version !== undefined && saved.version !== draft.version + 1) throw new Error('Unconfirmed settings');
      if (draft.tournamentSeconds !== undefined && draft.tournamentSeconds !== storedTournamentSeconds(saved)) {
        throw new Error('Unconfirmed tournament timer');
      }
      accept(saved, draft.music !== undefined);
      return saved;
    } catch (err) {
      if (err.status === 401) onExpired();
      // A dropped response can hide a committed roster edit. Confirm it with
      // a read started after the write. Never resubmit or assume a 409 is ours.
      if (draft.rivals && (!err.status || err.status >= 500 || err.status === 409)) {
        if (pending.current) await pending.current;
        const saved = await refresh();
        if (saved?.rivalVersion === draft.rivalVersion + 1 &&
            JSON.stringify(saved.rivals) === JSON.stringify(draft.rivals)) return saved;
      } else if (err.status === 409) await refresh();
      throw err;
    } finally {
      writes.current--;
    }
  }, [accept, onExpired, refresh, token]);

  const loadMusic = useCallback(async () => {
    if (!endpoint || !token) throw new Error('Sign in to edit the library');
    try {
      const response = await request('GET', null, token);
      accept(response, true);
      return { version: response.version, music: response.music };
    } catch (err) {
      if (err.status === 401) onExpired();
      throw err;
    }
  }, [accept, onExpired, token]);

  // Cached snapshots may predate shared Arena settings or leaderboard scoring.
  const arenaSeconds = validArenaSeconds(snapshot?.arenaSeconds) ? snapshot.arenaSeconds : defaultArenaSeconds;
  const mode = validArenaMode(snapshot?.defaultArenaMode) ? snapshot.defaultArenaMode : defaultArenaMode;
  const blockedWords = useMemo(() => storedBlockedWords(snapshot ?? cachedSettings()), [snapshot]);
  const nameFilter = useMemo(() => createNameFilter(blockedWords), [blockedWords]);
  return { snapshot, arenaSeconds, tournamentSeconds: storedTournamentSeconds(snapshot), defaultArenaMode: mode,
    leaderboardWeights: storedLeaderboardWeights(snapshot), blockedWords, nameFilter,
    connected: Boolean(endpoint), error, refresh, publish, loadMusic, isPublishing: () => writes.current > 0 };
}
