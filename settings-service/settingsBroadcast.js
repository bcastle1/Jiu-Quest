// Only revisions cross the public channel. Clients fetch settings from the
// authenticated or public settings endpoint and never apply broadcast data.
const revision = value => Number.isSafeInteger(value) && value >= 0;
const joinRef = '1';

export function settingsBroadcast({
  env = process.env, request = fetch, Socket = globalThis.WebSocket, topic = 'jq-settings-v1',
} = {}) {
  const root = env.SUPABASE_URL?.replace(/\/$/, '');
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(root)
    && /^sb_publishable_[a-zA-Z0-9_-]+$/.test(key);
  const channel = 'realtime:' + topic;
  let current = null;

  async function notify({ version, rivalVersion = 0 } = {}) {
    if (!configured || !revision(version) || !revision(rivalVersion)) return false;
    try {
      const response = await request(root + '/realtime/v1/api/broadcast', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000),
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ topic, event: 'settings', payload: { version, rivalVersion } }] }),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      // A missed hint must not turn an already committed save into an error.
      return false;
    }
  }

  // Each function instance shares one upstream socket across its open streams.
  // On loss, end the streams so EventSource reconnects and checks for missed saves.
  function connect() {
    const socket = new Socket(root.replace(/^https:/, 'wss:') + '/realtime/v1/websocket?apikey=' + key + '&vsn=1.0.0');
    const listeners = new Set();
    let heartbeat;
    let waiting;
    let sequence = 1;
    let deadline = setTimeout(stop, 8000);
    const connection = { listeners, joined: false, stop };

    function stop() {
      if (current !== connection) return;
      current = null;
      clearTimeout(deadline);
      clearInterval(heartbeat);
      socket.close();
      for (const listener of listeners) {
        try { listener.close(); } catch { /* The stream may already be gone. */ }
      }
      listeners.clear();
    }

    function send(frame) {
      try { socket.send(JSON.stringify(frame)); } catch { stop(); }
    }

    socket.addEventListener('error', stop);
    socket.addEventListener('close', stop);
    socket.addEventListener('open', () => {
      if (current !== connection) return;
      send({
        topic: channel, event: 'phx_join', ref: joinRef, join_ref: joinRef,
        payload: { config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, private: false } },
      });
    });
    socket.addEventListener('message', ({ data }) => {
      if (current !== connection || typeof data !== 'string' || data.length > 4096) return;
      let frame;
      try { frame = JSON.parse(data); } catch { return; }
      if (frame?.topic === 'phoenix' && waiting && frame.event === 'phx_reply' && frame.ref === waiting) {
        if (frame.payload?.status !== 'ok') return stop();
        clearTimeout(deadline);
        waiting = null;
        return;
      }
      if (frame?.topic !== channel) return;
      const { event, ref, payload } = frame;
      if (event === 'phx_close' || event === 'phx_error' || (event === 'system' && payload?.status === 'error')) return stop();
      if (!connection.joined) {
        if (event !== 'phx_reply' || ref !== joinRef) return;
        if (payload?.status !== 'ok') return stop();
        clearTimeout(deadline);
        connection.joined = true;
        heartbeat = setInterval(() => {
          waiting = String(++sequence);
          deadline = setTimeout(stop, 8000);
          send({ topic: 'phoenix', event: 'heartbeat', ref: waiting, join_ref: null, payload: {} });
        }, 20000);
        for (const listener of [...listeners]) listener.ready();
        return;
      }
      if (event !== 'broadcast' || payload?.type !== 'broadcast' || payload.event !== 'settings') return;
      const hint = payload.payload;
      if (!revision(hint?.version) || !revision(hint.rivalVersion) || Object.keys(hint).length !== 2) return;
      for (const listener of listeners) listener.change({ version: hint.version, rivalVersion: hint.rivalVersion });
    });
    return connection;
  }

  function subscribe({ ready, change, close }) {
    if (configured && !current) {
      try { current = connect(); } catch { /* Missing or unavailable WebSocket. */ }
    }
    const connection = current;
    if (!connection) {
      let cancelled = false;
      queueMicrotask(() => { if (!cancelled) close(); });
      return () => { cancelled = true; };
    }
    const listener = { ready, change, close };
    const { listeners } = connection;
    listeners.add(listener);
    if (connection.joined) queueMicrotask(() => { if (listeners.has(listener)) ready(); });
    return () => {
      if (listeners.delete(listener) && !listeners.size) connection.stop();
    };
  }

  return { notify, subscribe };
}
