import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createNameFilter, storedBlockedWords } from './nameModeration.js';
import { verifyAdminCode } from './adminCode.js';
import { defaultArenaMode, defaultArenaSeconds, validArenaMode, validArenaSeconds } from './arenaModes.js';
import { defaultLeaderboardWeights, storedLeaderboardWeights } from './leaderboardWeights.js';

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

function valid(snapshot) {
  return Number.isSafeInteger(snapshot?.version) && snapshot.version >= 0
    && snapshot.availability && typeof snapshot.availability === 'object' && !Array.isArray(snapshot.availability);
}

function cachedSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    if (valid(saved)) return saved;
  } catch { /* Local storage is optional. */ }
  return null;
}

export function useMoveAvailability(token, onExpired) {
  const [snapshot, setSnapshot] = useState(endpoint ? null : defaults);
  const [error, setError] = useState(false);
  const pending = useRef(null);
  const latest = useRef(null);
  const accept = useCallback(next => {
    if (!valid(next)) throw new Error('Invalid move settings');
    if (latest.current && latest.current.version > next.version) return;
    if (latest.current?.version !== next.version) {
      latest.current = next;
      setSnapshot(next);
      try { localStorage.setItem(cacheKey, JSON.stringify(next)); } catch { /* Keep the live copy. */ }
    }
    setError(false);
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
    const interval = setInterval(check, 30000);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh]);

  async function publish(draft) {
    if (!endpoint || !token) throw new Error('Sign in to publish');
    try {
      accept(await request('PUT', draft, token));
    } catch (err) {
      if (err.status === 401) onExpired();
      if (err.status === 409) await refresh();
      throw err;
    }
  }

  // Cached snapshots may predate shared Arena settings or leaderboard scoring.
  const arenaSeconds = validArenaSeconds(snapshot?.arenaSeconds) ? snapshot.arenaSeconds : defaultArenaSeconds;
  const mode = validArenaMode(snapshot?.defaultArenaMode) ? snapshot.defaultArenaMode : defaultArenaMode;
  const blockedWords = useMemo(() => storedBlockedWords(snapshot ?? cachedSettings()), [snapshot]);
  const nameFilter = useMemo(() => createNameFilter(blockedWords), [blockedWords]);
  return { snapshot, arenaSeconds, defaultArenaMode: mode, leaderboardWeights: storedLeaderboardWeights(snapshot), blockedWords, nameFilter,
    error, refresh, publish };
}
