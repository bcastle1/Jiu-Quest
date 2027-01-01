const sha = /^[a-f0-9]{40}$/;
const runId = /^[1-9]\d{0,15}$/;
const views = new Set(['dashboard', 'profile', 'combat', 'grappling', 'progress']);
const interval = 15_000;

function marker(doc) {
  const tag = doc.querySelector('meta[name="jq-build"]');
  if (sha.test(tag?.content) && runId.test(tag.dataset.run)) {
    return { commit: tag.content, runId: tag.dataset.run };
  }
}

// Only public sections travel with the navigation. Never serialize credentials,
// game data or an Admin session. Existing deep links still take precedence.
export function readRelease(win) {
  const url = new URL(win.location.href);
  if (!['https://jiuquest.com', 'https://www.jiuquest.com'].includes(url.origin)) return;
  const build = marker(win.document);
  if (!build) return;
  const target = /^([1-9]\d{0,15})\.\d+$/.exec(url.searchParams.get('jq-release'));
  if (target) {
    const view = url.searchParams.get('jq-view');
    if (views.has(view)) build.view = view;
    // If a cache served the old shell despite the check, back off before retrying.
    if (BigInt(target[1]) > BigInt(build.runId)) build.retryAfter = Date.now() + 60_000;
    url.searchParams.delete('jq-release');
    url.searchParams.delete('jq-view');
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
  return views.has(view) && !combat.active && !(view === 'combat' && combat.result?.finished)
    && ready && !saving && !adminOpen && !account.recovery && !account.user?.mustChangePassword
    && !account.queue?.dirty && !account.queue?.error && !account.syncError && account.canResume();
}

export function watchReleases(win, current, getSafeView, onPending) {
  if (!current) return;
  const doc = win.document;
  let request, retry, pending = false, stopped = false, lastCheck = 0, lastInput = 0;
  const visible = () => !stopped && !doc.hidden && win.navigator.onLine !== false;
  const input = () => { lastInput = Date.now(); };
  function safeView() {
    if (!visible() || Date.now() - lastInput < 1500 || doc.fullscreenElement ||
        doc.querySelector('[role="dialog"], dialog[open], [data-hold-update]') ||
        doc.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return;
    return getSafeView();
  }

  // A deferred update may be superseded before a match or an edit ends.
  // Check the live receipt again as soon as the game can safely switch.
  function resume() {
    if (!pending || !visible()) return;
    if (safeView()) check();
    else retry = win.setTimeout(resume, 1000);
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
      const view = pending && safeView();
      if (!view) return;

      // Pages can briefly serve different revisions of the receipt and HTML.
      // Verify the exact destination and its entry bundle before leaving this game.
      const original = win.location.href;
      const url = new URL(original);
      url.searchParams.set('jq-release', receipt.runId + '.' + lastCheck);
      url.searchParams.set('jq-view', view);
      const html = await win.fetch(url, options);
      if (!html.ok) return;
      const next = new win.DOMParser().parseFromString(await html.text(), 'text/html');
      const candidate = marker(next);
      const entry = next.querySelector('script[type="module"][src]')?.getAttribute('src');
      if (candidate?.commit !== receipt.commit || candidate.runId !== receipt.runId ||
          !/^\/assets\/[\w.-]+\.js$/.test(entry)) return;
      const script = await win.fetch(entry, { ...options, method: 'HEAD' });
      if (!script.ok || safeView() !== view || win.location.href !== original) return;
      win.location.replace(url.href);
      stopped = true;
    } catch {
      // A failed or interrupted check leaves the running game intact.
    } finally {
      win.clearTimeout(timeout);
      request = null;
      if (pending && visible() && !safeView()) retry = win.setTimeout(resume, 1000);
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
    win.clearInterval(timer);
    for (const type of inputs) doc.removeEventListener(type, input, true);
    for (const type of wake) win.removeEventListener(type, check);
    doc.removeEventListener('visibilitychange', check);
  };
}
