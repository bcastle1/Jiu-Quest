import { accountRequest, canUseAccounts } from './playerApi.js';

const testKey = 'jiuquest:qa-tab:v1';
const guestKey = 'jiuquest:play-guest:v1';
const privacyKey = 'jiuquest:play-privacy:v1';
const presenceKey = 'jiuquest:show-online:v1';
const idleLimit = 30 * 60 * 1000;
const build = import.meta.env.VITE_JQ_BUILD || (import.meta.env.DEV ? 'development' : 'unknown');
const changes = 'jiuquest:activity-preferences';
let sessionGuest;
let testTab;
let localPreference;
let onlinePreference;

function load(scope, key) {
  try { return window[scope].getItem(key); } catch { return null; }
}

function save(scope, key, value) {
  try {
    if (value === null) window[scope].removeItem(key);
    else window[scope].setItem(key, value);
  } catch { /* Private browsing still permits in-memory choices. */ }
}

export function isTestTab() {
  return testTab ?? (load('sessionStorage', testKey) === '1');
}

export function forgetGuest() {
  sessionGuest = null;
  save('sessionStorage', guestKey, null);
}

export function setTestTab(enabled) {
  testTab = Boolean(enabled);
  save('sessionStorage', testKey, testTab ? '1' : null);
  forgetGuest();
  window.dispatchEvent(new Event(changes));
  return testTab;
}

export function privacySignal() {
  return navigator.globalPrivacyControl === true || navigator.doNotTrack === '1';
}

export function activityAllowed() {
  return !privacySignal() && (localPreference ?? load('localStorage', privacyKey)) !== 'off';
}

export function presenceAllowed() {
  // Respect an earlier opt-out until the player makes a separate choice.
  const choice = onlinePreference ?? load('localStorage', presenceKey);
  return !privacySignal() && (choice == null ? activityAllowed() : choice === 'on');
}

export function allowPresence(allowed) {
  onlinePreference = allowed ? 'on' : 'off';
  save('localStorage', presenceKey, onlinePreference);
  window.dispatchEvent(new Event(changes));
}

export function allowActivity(allowed) {
  if (onlinePreference == null && load('localStorage', presenceKey) == null) allowPresence(presenceAllowed());
  localPreference = allowed ? 'on' : 'off';
  save('localStorage', privacyKey, localPreference);
  if (!allowed) forgetGuest();
  window.dispatchEvent(new Event(changes));
}

export function observeActivityPreferences(listener) {
  function storage(event) {
    if (event.key && event.key !== privacyKey && event.key !== presenceKey) return;
    localPreference = undefined;
    onlinePreference = undefined;
    if (!activityAllowed()) forgetGuest();
    listener();
  }
  window.addEventListener(changes, listener);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(changes, listener);
    window.removeEventListener('storage', storage);
  };
}

function guestId() {
  const now = Date.now();
  if (sessionGuest === undefined) {
    try { sessionGuest = JSON.parse(load('sessionStorage', guestKey)); } catch { sessionGuest = null; }
  }
  const age = now - sessionGuest?.last;
  if (!sessionGuest || !Number.isFinite(age) || age < 0 || age >= idleLimit ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionGuest.id)) {
    sessionGuest = { id: crypto.randomUUID() };
  }
  sessionGuest.last = now;
  save('sessionStorage', guestKey, JSON.stringify(sessionGuest));
  return sessionGuest.id;
}

// Gameplay never waits on analytics. Only retry a transient failure once,
// using the identical event and identity. No offline queue, token or history
// is written to the browser by this recorder.
export async function recordPlay(event, token) {
  try {
    if (!canUseAccounts || !activityAllowed()) return;
    if (token) forgetGuest();
    const body = {
      ...event, eventId: crypto.randomUUID(), build,
      test: isTestTab() || navigator.webdriver === true,
      ...(!token && { guestId: guestId() }),
    };
    try {
      await accountRequest('play-event', body, token);
    } catch (error) {
      if (error.status && error.status < 500) return;
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (activityAllowed()) await accountRequest('play-event', body, token);
    }
  } catch { /* A blocked request or disabled API must never interrupt play or saving. */ }
}
