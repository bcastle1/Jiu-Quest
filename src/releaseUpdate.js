import { saveReleaseGame, takeReleaseGame } from './releaseGame.js';

const sha = /^[a-f0-9]{40}$/;
const runId = /^[1-9]\d{0,15}$/;
const views = new Set(['dashboard', 'profile', 'combat', 'tournament', 'grappling', 'progress', 'training', 'insights-training']);
const interval = 2_000;

function marker(doc) {
  const tag = doc.querySelector('meta[name="jq-build"]');
  if (sha.test(tag?.content) && runId.test(tag.dataset.run)) {
    return { commit: tag.content, runId: tag.dataset.run };
  }
}

// Only the public section and a one-use handoff ticket go in the URL.
export function readRelease(win) {
  const url = new URL(win.location.href);
  if (!['https://jiuquest.com', 'https://www.jiuquest.com'].includes(url.origin)) return;
  const build = marker(win.document);
  if (!build) return;
  const target = /^([1-9]\d{0,15})\.\d+$/.exec(url.searchParams.get('jq-release'));
  if (target) {
    const game = takeReleaseGame(win, target[0]);
    if (game) build.game = game;
    const view = url.searchParams.get('jq-view');
    if (views.has(view)) build.view = view;
    // If a cache served the old shell despite the check, back off before retrying.
    if (BigInt(target[1]) > BigInt(build.runId)) build.retryAfter = Date.now() + 60_000;
    url.searchParams.delete('jq-release');
    url.searchParams.delete('jq-view');
    url.searchParams.delete('jq-retry');
    win.history.replaceState(win.history.state, '', url);
  }
  return build;
}

export function isNewRelease(current, receipt) {
  return receipt?.repository === 'bcastle1/Jiu-Quest' && typeof receipt.commit === 'string' && sha.test(receipt.commit)
    && typeof receipt.runId === 'string' && runId.test(receipt.runId)
    && BigInt(receipt.runId) > BigInt(current.runId);
}

export function canResumeGame({ view, combat, account, ready, saving, adminOpen }) {
  return views.has(view) && (!combat.result?.finished || Boolean(combat.earnedBreakdown))
    && ready && !saving && !adminOpen && !account.recovery && !account.user?.mustChangePassword
    && !account.queue?.dirty && !account.queue?.error && !account.syncError && account.canResume();
}

export function watchReleases(win, current, getGame, onPending, onSwitch) {
  if (!current) return;
  const doc = win.document;
  let request, retry, navigation, pending = false, stopped = false, lastCheck = 0, lastInput = 0;
  const visible = () => !stopped && !navigation && !doc.hidden && win.navigator.onLine !== false;
  const input = () => { lastInput = Date.now(); };
  function safeGame() {
    if (!visible() || Date.now() - lastInput < 150 ||
        doc.querySelector('[role="dialog"], dialog[open], [data-hold-update]') ||
        doc.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return;
    return getGame();
  }

  // A new release can supersede the pending one during a save or edit.
  function resume() {
    if (!pending || !visible()) return;
    if (safeGame()) check();
    else retry = win.setTimeout(resume, 400);
  }

  async function check() {
    if (!visible() || request || Date.now() < (current.retryAfter ?? 0) || Date.now() - lastCheck < 750) return;
    lastCheck = Date.now();
    win.clearTimeout(retry);
    request = new AbortController();
    const timeout = win.setTimeout(() => request.abort(), 10_000);
    const options = { cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: request.signal };
    try {
      const response = await win.fetch('/release.json?t=' + lastCheck, options);
      if (!response.ok) return;
      const receipt = await response.json();
      if (!visible()) return;
      pending = isNewRelease(current, receipt);
      onPending(pending);
      const view = pending && safeGame()?.view;
      if (!view) return;

      // Pages can briefly serve different revisions of the receipt and HTML.
      // Verify the exact destination and its entry bundle before leaving this game.
      const original = win.location.href;
      const url = new URL(original);
      const ticket = receipt.runId + '.' + lastCheck;
      url.searchParams.set('jq-release', ticket);
      url.searchParams.set('jq-view', view);
      const html = await win.fetch(url, options);
      if (!html.ok) return;
      const next = new win.DOMParser().parseFromString(await html.text(), 'text/html');
      const candidate = marker(next);
      const entry = next.querySelector('script[type="module"][src]')?.getAttribute('src');
      if (candidate?.commit !== receipt.commit || candidate.runId !== receipt.runId ||
          !/^\/assets\/[\w.-]+\.js$/.test(entry)) return;
      const script = await win.fetch(entry, { ...options, method: 'HEAD' });
      // Read again after the last await. A player may have reordered a step,
      // changed screens or finished the match while we verified the bundle.
      const game = safeGame();
      if (!script.ok || game?.view !== view || win.location.href !== original) return;
      if (!saveReleaseGame(win, ticket, game)) return;

      // Hold input and expiry until the new document takes over. If navigation
      // is cancelled, give control back to the existing game.
      const pausedAt = win.performance.now();
      const cancel = () => {
        win.clearTimeout(navigation);
        navigation = null;
        takeReleaseGame(win, ticket);
        onSwitch(false, win.performance.now() - pausedAt);
      };
      navigation = win.setTimeout(() => {
        // A stalled document must not replace the game after input resumes.
        win.stop();
        cancel();
      }, 15_000);
      onSwitch(true);
      try { win.location.replace(url.href); } catch { cancel(); }
    } catch {
      // A failed or interrupted check leaves the running game intact.
    } finally {
      win.clearTimeout(timeout);
      request = null;
      if (pending && visible() && !safeGame()) retry = win.setTimeout(resume, 400);
    }
  }

  const inputs = ['pointerdown', 'pointerup', 'keydown', 'input', 'wheel'];
  const wake = ['online', 'focus', 'pageshow', 'vite:preloadError'];
  for (const type of inputs) doc.addEventListener(type, input, { capture: true, passive: true });
  for (const type of wake) win.addEventListener(type, check);
  doc.addEventListener('visibilitychange', check);
  const timer = win.setInterval(check, interval);
  check();
  return () => {
    stopped = true;
    request?.abort();
    win.clearTimeout(retry);
    win.clearTimeout(navigation);
    win.clearInterval(timer);
    for (const type of inputs) doc.removeEventListener(type, input, true);
    for (const type of wake) win.removeEventListener(type, check);
    doc.removeEventListener('visibilitychange', check);
  };
}
