import { useEffect, useRef, useState } from 'react';
import { accountRequest, canUseAccounts } from './playerApi.js';
import { loadState, playerProgress, playerState } from './storage.js';
import { playerSync } from './playerSync.js';

const sessionKey = 'jiuquest:session:v1';
const fragment = new URLSearchParams(window.location.hash.slice(1));
const invitation = fragment.get('invite');
const signup = fragment.get('signup');
const recoveryKey = invitation || signup || fragment.get('reset');
// Email links carry credentials only in the fragment. Remove it before
// navigation, and never persist a recovery token or a Supabase session.
if (recoveryKey || fragment.has('access_token') || fragment.has('error_code')) {
  history.replaceState(history.state, '', location.pathname + location.search);
}
function remember(token) {
  try {
    if (token) sessionStorage.setItem(sessionKey, token);
    else sessionStorage.removeItem(sessionKey);
  } catch { /* In-memory sign-in still works when storage is blocked. */ }
}
function remembered() {
  try { return sessionStorage.getItem(sessionKey); } catch { return null; }
}

function guestEdited(guest) {
  const original = playerState(null, guest);
  const comparable = state => JSON.stringify(playerProgress(state), (key, value) =>
    key === 'createdAt' || key === 'updatedAt' ? undefined : value);
  return comparable(guest) !== comparable(original);
}

function updatedProfile(session, user) {
  // Drop the old standings (including any previously shared name) on a profile change.
  return { ...session, user, profileRevision: (session.profileRevision ?? 0) + 1 };
}

export function usePlayerAccount() {
  const [enabled, setEnabled] = useState(false);
  const [emailPaused, setEmailPaused] = useState(true);
  const [emailDelivery, setEmailDelivery] = useState(false);
  const [recovery, setRecovery] = useState(recoveryKey);
  const [session, setSession] = useState(null);
  const [sync, setSync] = useState({});
  const [notice, setNotice] = useState('');
  const active = useRef(null);
  const generation = useRef(0);

  function leave(message = '') {
    remember(null);
    active.current = null;
    setSession(null);
    setSync({});
    setNotice(message);
  }

  function enter({ token, user, progress, version }, importing) {
    const device = loadState();
    const useGuest = !user.mustChangePassword && !progress && importing && guestEdited(device) &&
      window.confirm('This account has no saved fighters. Copy this browser’s guest roster to your account? Choose Cancel to start with Gus and Ryon.');
    const initial = playerState(useGuest ? device : progress, device);
    const status = user.mustChangePassword ? 'Change your password to play.' : 'Progress saved to your account.';
    const queue = playerSync({
      // JSONB may reorder object keys. Compare the normalized in-game data.
      version, saved: progress && playerProgress(initial),
      write: body => accountRequest('save', body, token),
      report(status, error) {
        if (active.current !== queue) return;
        if (error?.status === 401) return leave(error.message);
        setSync({ status, syncError: error?.message });
      },
    });
    remember(token);
    active.current = queue;
    setNotice('');
    setSync({ status });
    setSession({ token, user, initial, queue, generation: ++generation.current });
  }

  useEffect(() => {
    if (!canUseAccounts) return;
    let canceled = false;
    const token = recoveryKey ? null : remembered();
    const request = token ? accountRequest('session', {}, token) : accountRequest('status');
    request.then(result => {
      if (canceled) return;
      setEmailPaused(result.emailPaused === true);
      setEmailDelivery(result.emailDelivery === true);
      setEnabled(token ? true : result.enabled === true);
      if (token) enter({ ...result, token }, false);
    }).catch(error => {
      if (canceled) return;
      if (error.status === 401) remember(null);
      if (token || recoveryKey) {
        setEnabled(true);
        setNotice(token ? 'Playing as a guest. Log in again to resume your saved progress.' : error.message);
      }
    });
    return () => { canceled = true; };
  }, []);

  useEffect(() => {
    if (!session) return;
    const { queue, token, user } = session;
    const beforeLeave = event => {
      if (!queue.dirty) return;
      queue.flush();
      event.preventDefault();
      event.returnValue = true;
    };
    const resume = async () => {
      if (document.hidden) { await queue.flush(); return; }
      try {
        const latest = await accountRequest('session', {}, token);
        if (active.current !== queue || queue.dirty || latest.user.id !== user.id) return;
        if (latest.version > queue.version) enter({ ...latest, token }, false);
        else if (latest.user.username !== user.username || latest.user.visibility !== user.visibility ||
          latest.user.reviewVisibility !== user.reviewVisibility || latest.user.email !== user.email) {
          // Account details can change on another device without a roster save.
          setSession(current => current === session ? updatedProfile(current, latest.user) : current);
        }
      } catch (error) {
        if (active.current === queue && error.status === 401) leave(error.message);
      }
    };
    window.addEventListener('beforeunload', beforeLeave);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('beforeunload', beforeLeave);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [session]);

  async function retry() {
    if (!session) return;
    if (session.queue.error?.status === 409) {
      if (!window.confirm('Load the newer account save and discard unsynced changes on this device?')) return;
      const result = await accountRequest('session', {}, session.token);
      enter({ ...result, token: session.token }, false);
    } else await session.queue.flush();
  }

  async function updateIdentity(action, body) {
    const { user } = await accountRequest(action, body, session.token);
    if (user?.id !== session.user.id) throw new Error('Couldn’t verify this account update. Please log in again.');
    setSession(current => current?.queue === session.queue
      ? updatedProfile(current, user)
      : current);
  }

  return {
    enabled, token: session?.token, user: session?.user, initial: session?.initial, queue: session?.queue, generation: session?.generation,
    profileRevision: session?.profileRevision ?? 0,
    recovery: Boolean(recovery), invitation: Boolean(invitation && recovery), signup: Boolean(signup && recovery),
    emailPaused, emailDelivery, notice, ...sync, retry,
    async login(identifier, password) {
      const identity = identifier.includes('@') ? { email: identifier } : { username: identifier };
      enter(await accountRequest('login', { ...identity, password }), true);
    },
    register: (identifier, password) => accountRequest('register', identifier.includes('@')
      ? emailDelivery ? { email: identifier } : { email: identifier, password }
      : { username: identifier, password }),
    requestReset: email => accountRequest('forgot', { email }),
    cancelRecovery: () => setRecovery(null),
    async resetPassword(password) {
      const action = invitation ? 'accept-invite' : signup ? 'accept-signup' : 'reset';
      const result = await accountRequest(action, { password, tokenHash: recovery });
      setRecovery(null);
      leave();
      return result;
    },
    async changePassword(currentPassword, password) {
      await session.queue.flush();
      if (session.queue.dirty) throw new Error('Sync your progress before changing your password.');
      const result = await accountRequest('change', { currentPassword, password }, session.token);
      leave(result.message);
      return result;
    },
    updateProfile: profile => updateIdentity('profile', profile),
    startEmail: (email, currentPassword) => accountRequest('email-start', { email, currentPassword }, session.token),
    confirmEmail: code => updateIdentity('email-confirm', { code }),
    async deleteAccount(currentPassword, confirm) {
      if (!currentPassword || confirm !== 'DELETE') throw new Error('Enter your current password and type DELETE.');
      await session.queue.flush();
      if (active.current !== session.queue) return;
      const result = await accountRequest('delete-account', { currentPassword, confirm }, session.token);
      if (result.deleted !== true) throw new Error('Couldn’t verify account deletion. Please try again.');
      if (active.current === session.queue) leave('Account permanently deleted. You’re playing as a guest.');
    },
    async logout() {
      await session.queue.flush();
      if (session.queue.dirty && !window.confirm('Your last changes have not synced. Log out and discard them?')) {
        throw new Error('You are still logged in.');
      }
      leave();
      await accountRequest('logout', {}, session.token).catch(() => {});
    },
  };
}
