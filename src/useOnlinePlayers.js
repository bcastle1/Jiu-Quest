import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { accountRequest } from './playerApi.js';
import { isTestTab, observeActivityPreferences, presenceAllowed } from './playActivity.js';

const refresh = 15000;
const idleAfter = 120000;
const empty = { players: [], guests: 0 };
const sharePresence = () => presenceAllowed() && !isTestTab();
export const presenceUpdated = 'jiuquest:presence-updated';

export function useOnlinePlayers({ token, user, recovery, profileRevision }) {
  const [state, setState] = useState({ ...empty, status: 'loading' });
  const sharing = useSyncExternalStore(observeActivityPreferences, sharePresence);
  const eligible = !recovery && !user?.mustChangePassword;
  // A restored player is online on entry. Guests must interact first so
  // visitors who only load the landing page don't inflate the count.
  const lastInput = useRef(token ? Date.now() : 0);
  const hadPlayers = useRef(false);

  useEffect(() => {
    let tab, timer, pending, disposed = false;
    let session = eligible ? token : undefined;
    const leave = id => accountRequest('presence', { mode: 'leave', tab: id }, session).then(() => {
      if (session && !document.hidden) window.dispatchEvent(new Event(presenceUpdated));
    }).catch(() => {});
    function withdraw() {
      pending = null;
      if (tab) leave(tab);
      tab = null;
    }

    async function poll() {
      clearTimeout(timer);
      if (disposed || document.hidden) {
        withdraw();
        if (!disposed) setState({ ...empty, status: 'loading' });
        return;
      }
      if (!navigator.onLine) {
        // A departure cannot reach the server offline. Reuse this tab on
        // reconnect so a brief network interruption never adds a guest.
        pending = null;
        setState({ ...empty, status: 'unavailable' });
        return;
      }
      const active = sharing && eligible && (!token || session) && Date.now() - lastInput.current < idleAfter;
      if (!active && tab) withdraw();
      if (active && !tab) tab = crypto.randomUUID();
      // Only one request for this tab at a time. A visible tab gets a fresh
      // ID on return, so a late departure cannot remove its new heartbeat.
      if (pending && pending.tab === tab) return;
      const request = tab ? { mode: 'join', tab } : { mode: 'list' };
      pending = request;
      try {
        const result = await accountRequest('presence', request, session);
        if (pending !== request) {
          if (request.tab && request.tab !== tab) leave(request.tab);
          return;
        }
        if (!Array.isArray(result.players) || !Number.isSafeInteger(result.guests)) throw new Error();
        setState({ players: result.players, guests: result.guests, status: 'ready' });
        // Only signal a refresh. The standings service resolves ownership,
        // even when two players share the same public name.
        const hasPlayers = result.players.length > 0;
        if (hasPlayers || hadPlayers.current) window.dispatchEvent(new Event(presenceUpdated));
        hadPlayers.current = hasPlayers;
      } catch (error) {
        if (pending !== request) return;
        // Keep the public list available after a session expires. Signing
        // out and synchronizing progress belong to the account controller.
        if (error.status === 401 && session) {
          session = undefined;
          tab = null;
          pending = null;
          return poll();
        }
        setState({ ...empty, status: 'unavailable' });
      } finally {
        if (pending === request) {
          pending = null;
          timer = setTimeout(poll, refresh);
        }
      }
    }

    function interact() {
      const wasIdle = Date.now() - lastInput.current >= idleAfter;
      lastInput.current = Date.now();
      if (wasIdle && sharing && eligible) poll();
    }
    function suspend() {
      clearTimeout(timer);
      withdraw();
    }
    const inputs = ['pointerdown', 'keydown', 'wheel'];
    inputs.forEach(type => window.addEventListener(type, interact, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', poll);
    window.addEventListener('online', poll);
    window.addEventListener('offline', poll);
    timer = setTimeout(poll, 0);
    return () => {
      disposed = true;
      suspend();
      inputs.forEach(type => window.removeEventListener(type, interact, true));
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', poll);
      window.removeEventListener('online', poll);
      window.removeEventListener('offline', poll);
    };
  }, [sharing, token, eligible, profileRevision]);

  return state;
}
