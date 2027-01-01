// The stream never supplies game data. A notice only invalidates a snapshot
// and the normal settings reader applies validation and revision checks.
export function listenForSettings(url, refresh, onConnection) {
  if (!globalThis.EventSource) return () => {};
  let stream;
  let timer;
  let retry = 500;
  let stopped = false;

  function disconnect() {
    clearTimeout(timer);
    const old = stream;
    stream = null;
    if (old && !stopped) onConnection(false);
    old?.close();
  }

  function reconnect() {
    disconnect();
    if (stopped) return;
    timer = setTimeout(connect, retry);
    retry = Math.min(retry * 2, 15000);
  }

  function connect() {
    disconnect();
    if (stopped) return;
    try {
      const source = new EventSource(url);
      stream = source;
      timer = setTimeout(reconnect, 15000);
      const received = () => {
        clearTimeout(timer);
        timer = setTimeout(reconnect, 45000);
      };
      source.addEventListener('ready', () => {
        if (source !== stream) return;
        received();
        retry = 500;
        onConnection(true);
        refresh(); // Covers a missed update during initial connection or reconnect.
      });
      source.addEventListener('pulse', () => { if (source === stream) received(); });
      source.addEventListener('settings', event => {
        if (source !== stream) return;
        let hint;
        try { hint = JSON.parse(event.data); } catch { return; }
        if (![hint?.version, hint?.rivalVersion].every(n => Number.isSafeInteger(n) && n >= 0)) return;
        received();
        refresh(hint);
      });
      source.onerror = () => { if (source === stream) reconnect(); };
    } catch { reconnect(); }
  }

  const resume = event => {
    if (event.type === 'online' || event.persisted) connect();
  };
  connect();
  window.addEventListener('pagehide', disconnect);
  window.addEventListener('pageshow', resume);
  window.addEventListener('online', resume);
  return () => {
    stopped = true;
    disconnect();
    window.removeEventListener('pagehide', disconnect);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('online', resume);
  };
}
