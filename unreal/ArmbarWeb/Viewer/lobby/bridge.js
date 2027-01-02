// This canvas only renders for the same-origin Tournament page. Its parent
// owns movement, pointer capture, accessibility and the fallback renderer.
(() => {
  let host;
  try {
    if (window.parent !== window && window.parent.location.origin === location.origin) host = window.parent.jqLobby;
  } catch { /* A cross-origin frame has no access to the lobby. */ }
  if (!host) {
    document.getElementById('cover-title').textContent = 'Open the interactive lobby from Tournament.';
    return;
  }
  let closed = false;
  window.shutdownLobby = () => {
    if (closed) return;
    closed = true;
    window.stopLoads?.('cancel');
    window.stopGame?.();
    window.stop();
  };
  window.addEventListener('pagehide', window.shutdownLobby, { once: true });
  function fault() {
    if (closed) return;
    window.shutdownLobby();
    host.fail?.('Unreal Engine could not start on this device.');
  }
  if (!window.crossOriginIsolated || !navigator.serviceWorker) return fault();
  window.ueExtraArgs = ['-JQLobby'];
  window.jqHosted = true;
  window.addEventListener('error', event => {
    if (event.target instanceof HTMLScriptElement || event.error) fault();
  }, true);
  const meter = document.getElementById('progressbar');
  let percent = -1;
  const observer = new MutationObserver(() => {
    if (closed) return;
    const state = document.body.dataset.cover;
    if (state === 'failed' || state === 'ended') return fault();
    const value = state === 'lifted' ? 100 : Math.min(99, Number(meter.getAttribute('aria-valuenow')));
    if (value > percent) {
      percent = value;
      host.progress?.(percent);
      if (value === 100) host.ready?.();
    }
  });
  observer.observe(meter, { attributes: true, attributeFilter: ['aria-valuenow'] });
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-cover'] });
})();
