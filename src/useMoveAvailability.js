import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createNameFilter, storedBlockedWords } from './nameModeration.js';
import { verifyAdminCode } from './adminCode.js';
import { defaultArenaMode, defaultArenaSeconds, validArenaMode, validArenaSeconds } from './arenaModes.js';
import { defaultLeaderboardWeights, storedLeaderboardWeights } from './leaderboardWeights.js';
import { normalizeRivals } from './rivals.js';
import { validArenaEnd, validEndingsByStart } from './moveAvailability.js';

const live = ['jiuquest.com', 'www.jiuquest.com'].includes(window.location.hostname);
const endpoint = live ? 'https://jiuquest-settings.vercel.app/api/move-availability'
  : import.meta.env.DEV && import.meta.env.VITE_ADMIN_CODE_VERIFIER ? '/move-availability' : null;
const cacheKey = 'jiuquest:published-moves:v1';
// Isolated renderer tests opt into their full curriculum on a loopback server.
// The public site always reads settings from the shared endpoint.
const fixture = window.location.hostname === '127.0.0.1' && window.__jqMoveAvailabilityForTests;
const defaults = { version: 0, availability: fixture || {}, arenaSeconds: defaultArenaSeconds, defaultArenaMode,
  leaderboardWeights: defaultLeaderboardWeights };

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
  const pending = useRef(null);
  const latest = useRef(null);
  const accept = useCallback(response => {
    const next = checkedSettings(response);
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
    if (!endpoint) return;
    const check = () => { if (!document.hidden) refresh(); };
    refresh();
    const interval = setInterval(check, inArena ? 10000 : 30000);
    window.addEventListener('online', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', check);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, inArena]);

  const publish = useCallback(async draft => {
    if (!endpoint || !token) throw new Error('Sign in to publish');
    try {
      const saved = await request('PUT', draft, token);
      accept(saved);
      return saved;
    } catch (err) {
      if (err.status === 401) onExpired();
      if (err.status === 409) await refresh();
      throw err;
    }
  }, [accept, onExpired, refresh, token]);

  // Cached snapshots may predate shared Arena settings or leaderboard scoring.
  const arenaSeconds = validArenaSeconds(snapshot?.arenaSeconds) ? snapshot.arenaSeconds : defaultArenaSeconds;
  const mode = validArenaMode(snapshot?.defaultArenaMode) ? snapshot.defaultArenaMode : defaultArenaMode;
  const blockedWords = useMemo(() => storedBlockedWords(snapshot ?? cachedSettings()), [snapshot]);
  const nameFilter = useMemo(() => createNameFilter(blockedWords), [blockedWords]);
  return { snapshot, arenaSeconds, defaultArenaMode: mode, leaderboardWeights: storedLeaderboardWeights(snapshot), blockedWords, nameFilter,
    error, refresh, publish };
}
