import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { accountRequest } from './playerApi.js';
import { isTestTab, observeActivityPreferences, presenceAllowed } from './playActivity.js';

const refresh = 15000;
const backgroundRefresh = 30000;
const empty = { players: [], guests: 0 };
const sharePresence = () => presenceAllowed() && !isTestTab();
export const presenceUpdated = 'jiuquest:presence-updated';

export function useOnlinePlayers({ token, user, recovery, profileRevision }) {
  const [state, setState] = useState({ ...empty, status: 'loading' });
  const sharing = useSyncExternalStore(observeActivityPreferences, sharePresence);
  const eligible = !recovery && !user?.mustChangePassword;
  const hadPlayers = useRef(false);

  useEffect(() => {
    let tab, timer, pending, suspended = false;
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
      if (suspended) return;
      if (!navigator.onLine) {
        // A departure cannot reach the server offline. Reuse this tab on
        // reconnect so a brief network interruption never adds a guest.
        pending = null;
        setState({ ...empty, status: 'unavailable' });
        return;
      }
      // A background tab still represents the same player. Only a page exit
      // or a change of identity or sharing preference withdraws this tab.
      const participating = sharing && eligible && (!token || session);
      if (document.hidden && !participating) return;
      if (participating && !tab) tab = crypto.randomUUID();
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
          timer = setTimeout(poll, document.hidden ? backgroundRefresh : refresh);
        }
      }
    }

    function suspend() {
      suspended = true;
      clearTimeout(timer);
      withdraw();
    }
    function resume() {
      suspended = false;
      poll();
    }
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', poll);
    window.addEventListener('offline', poll);
    timer = setTimeout(poll, 0);
    return () => {
      suspend();
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', poll);
      window.removeEventListener('offline', poll);
    };
  }, [sharing, token, eligible, profileRevision]);

  return state;
}
