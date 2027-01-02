import { useEffect, useRef, useState } from 'react';
import { accountRequest, canUseAccounts } from './playerApi.js';
import { forgetGuest } from './playActivity.js';
import { forgetMatch, sameTimedTurn, splitMatch } from './arena/matchSave.js';
import { loadState, pendingNameFilter, playerProgress, playerState } from './storage.js';
import { playerSync } from './playerSync.js';
import { cloudRoster, renameActiveFighter, restoreRoster } from './accountFighter.js';
import { usernamePattern } from './playerUsername.js';

const sessionKey = 'jiuquest:session:v1';
const fragment = new URLSearchParams(window.location.hash.slice(1));
const invitation = fragment.get('invite');
const signup = fragment.get('signup');
const suggestedName = signup ? fragment.get('username') ?? '' : '';
const signupUsername = usernamePattern.test(suggestedName) ? suggestedName : '';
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

function updatedProfile(session, user, profileTime) {
  // Drop the old standings (including any previously shared name) on a profile change.
  return { ...session, user, profileTime, profileRevision: (session.profileRevision ?? 0) + 1 };
}

export function usePlayerAccount() {
  const [enabled, setEnabled] = useState(false);
  const [emailPaused, setEmailPaused] = useState(true);
  const [emailDelivery, setEmailDelivery] = useState(false);
  const [recovery, setRecovery] = useState(recoveryKey);
  const [session, setSession] = useState(null);
  const [restoring, setRestoring] = useState(() => Boolean(canUseAccounts && !recoveryKey && remembered()));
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

  function enter({ token, user, progress, version, claimedUsername }, importing, retryClock = true) {
    const device = loadState(pendingNameFilter);
    const useGuest = !user.mustChangePassword && !progress && importing && guestEdited(device) &&
      window.confirm('This account has no saved fighters. Copy this browser’s guest roster and progress? Choose Cancel to start with a fresh roster.');
    const { roster, match } = splitMatch(progress);
    const initial = playerState(restoreRoster(roster), device, pendingNameFilter, {
      username: user.username, importGuest: useGuest, claimedUsername,
    });
    const status = user.mustChangePassword ? 'Change your password to play.' : 'Progress saved to your account.';
    const queue = playerSync({
      // JSONB may reorder object keys. Compare the normalized in-game data.
      version, match, saved: progress && cloudRoster(playerProgress(initial), user),
      write: body => accountRequest('save', body, token),
      report(status, error) {
        if (active.current !== queue) return;
        if (error?.status === 401) return leave(error.message);
        setSync({ status, syncError: error?.message });
        // Retry a racing clock tick once on arrival. A new owner or a real
        // edit on either device always requires an explicit Continue here.
        if (retryClock && error?.status === 409 && queue.version === version && sameTimedTurn(match, queue.match)) {
          accountRequest('session', {}, token).then(latest => {
            if (active.current !== queue || queue.rosterChanged || latest.user.id !== user.id ||
                !sameTimedTurn(match, queue.match)) return;
            const remote = splitMatch(latest.progress).match;
            if (remote?.writer === match.writer && sameTimedTurn(match, remote)) {
              enter({ ...latest, token }, false, false);
            }
          }).catch(() => { /* Leave the conflict available for manual recovery. */ });
        }
      },
    });
    forgetGuest();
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
    }).finally(() => { if (!canceled) setRestoring(false); });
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
    let checking = false;
    const resume = async () => {
      if (document.hidden || checking || active.current !== queue) return;
      checking = true;
      try {
        // A quick return can race a previous rename's roster save. Finish
        // that write before comparing this session with another device.
        if (queue.dirty && queue.error?.status !== 409) await queue.flush();
        if (document.hidden || active.current !== queue || queue.dirty) return;
        const latest = await accountRequest('session', {}, token);
        if (document.hidden || active.current !== queue || queue.dirty || latest.user.id !== user.id) return;
        if (latest.version > queue.version) enter({ ...latest, token }, false);
        else if (latest.user.username !== user.username || latest.user.visibility !== user.visibility || latest.user.email !== user.email) {
          // Account details can change on another device without a roster save.
          setSession(current => current === session ? updatedProfile(current, latest.user) : current);
        }
      } catch (error) {
        if (active.current === queue && error.status === 401) leave(error.message);
      } finally {
        checking = false;
      }
    };
    window.addEventListener('beforeunload', beforeLeave);
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('beforeunload', beforeLeave);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [session]);

  async function retry() {
    if (!session) return;
    if (session.queue.error?.status === 409) {
      if (!window.confirm('Load the newer account save and discard unsynced changes on this device?')) return;
      const result = await accountRequest('session', {}, session.token);
      if (active.current === session.queue && result.user.id === session.user.id) enter({ ...result, token: session.token }, false);
    } else await session.queue.flush();
  }

  async function updateIdentity(action, body) {
    const { user } = await accountRequest(action, body, session.token);
    if (user?.id !== session.user.id) throw new Error('Couldn’t verify this account update. Please log in again.');
    const { queue } = session;
    if (active.current !== queue) return;
    const now = Date.now();
    // Queue the accepted name immediately. The account dialog waits for the
    // same versioned save as the game, even if React has not rendered yet.
    if (action === 'profile' && queue.progress) {
      const roster = restoreRoster(queue.progress);
      const renamed = renameActiveFighter(roster, session.user.username, user.username, now);
      queue.update(cloudRoster(playerProgress(renamed), user));
    }
    setSession(current => current?.queue === session.queue
      ? updatedProfile(current, user, now)
      : current);
    if (action === 'profile') await queue.flush();
  }

  return {
    enabled, token: session?.token, user: session?.user, initial: session?.initial, queue: session?.queue, generation: session?.generation,
    restoring,
    canResume: () => !restoring && (session ? remembered() === session.token : !remembered()),
    profileRevision: session?.profileRevision ?? 0, profileTime: session?.profileTime,
    recovery: Boolean(recovery), invitation: Boolean(invitation && recovery), signup: Boolean(signup && recovery),
    signupUsername, emailPaused, emailDelivery, notice, ...sync, retry,
    async login(identifier, password, signupUsername) {
      const identity = identifier.includes('@') ? { email: identifier } : { username: identifier };
      const result = await accountRequest('login', { ...identity, password, signupUsername });
      if (result.needsUsername) return result;
      enter(result, true);
    },
    register: (identifier, password, username) => accountRequest('register', identifier.includes('@')
      ? { email: identifier, username }
      : { username: identifier, password }),
    requestReset: email => accountRequest('forgot', { email }),
    cancelRecovery: () => setRecovery(null),
    async resetPassword(password, username) {
      const action = invitation ? 'accept-invite' : signup ? 'accept-signup' : 'reset';
      const result = await accountRequest(action, { password, tokenHash: recovery,
        ...(action === 'accept-signup' && { username }) });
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
    async updateProfile(profile) {
      const { queue, user } = session;
      const before = queue.progress;
      // Remove any synced username from the always-public character field
      // before confirming a switch to fighter-only or email visibility.
      const protect = user.visibility === 'username' && profile.visibility !== 'username' &&
        before?.fighters.some(fighter => fighter.publicAlias && !fighter.privateName);
      const masked = protect && cloudRoster(before, profile);
      if (protect) queue.update(masked);
      await queue.flush();
      if (active.current !== queue) return;
      if (queue.dirty) throw new Error('Sync your progress before changing your account settings.');
      try {
        await updateIdentity('profile', profile);
      } catch (error) {
        // A rejection can also mean the profile changed on a second device.
        // Restore the public name only if this account still shares it.
        if (protect && (error.status === 400 || error.status === 409)) {
          const latest = await accountRequest('session', {}, session.token).catch(() => null);
          if (active.current === queue && queue.progress === masked && latest?.version === queue.version &&
              latest.user?.visibility === 'username' && latest.user.username === user.username) {
            queue.update(before);
            await queue.flush();
          }
        }
        throw error;
      }
      return { pending: queue.dirty };
    },
    startEmail: (email, currentPassword) => accountRequest('email-start', { email, currentPassword }, session.token),
    confirmEmail: code => updateIdentity('email-confirm', { code }),
    async deleteAccount(currentPassword, confirm) {
      if (!currentPassword || confirm !== 'DELETE') throw new Error('Enter your current password and type DELETE.');
      await session.queue.flush();
      if (active.current !== session.queue) return;
      const result = await accountRequest('delete-account', { currentPassword, confirm }, session.token);
      if (result.deleted !== true) throw new Error('Couldn’t verify account deletion. Please try again.');
      forgetMatch(window, session.user.id);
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
