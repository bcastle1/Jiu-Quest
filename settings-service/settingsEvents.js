import { origins } from './handler.js';

// Only forward revision numbers. Browsers always load the actual settings
// through the existing endpoint, including its public music projection.
export function settingsEvents(subscribe, { heartbeatMs = 15000, lifetimeMs = 240000 } = {}) {
  return request => {
    const origin = request.headers.get('origin');
    if (!origins.has(origin)) return new Response(null, { status: 403 });
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const headers = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
    };
    const encoder = new TextEncoder();
    let stop;
    const body = new ReadableStream({
      start(controller) {
        let closed = false;
        let unsubscribe;
        const send = text => {
          if (!closed) controller.enqueue(encoder.encode(text));
        };
        const heartbeat = setInterval(() => send('event: pulse\ndata: {}\n\n'), heartbeatMs);
        // End cleanly before the function limit. Each new connection checks
        // for changes made in the gap before waiting for the next event.
        const lifetime = setTimeout(() => stop(), lifetimeMs);
        stop = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          clearTimeout(lifetime);
          request.signal.removeEventListener('abort', stop);
          unsubscribe?.();
          try { controller.close(); } catch { /* Already cancelled by the browser. */ }
        };
        if (request.signal.aborted) return stop();
        request.signal.addEventListener('abort', stop, { once: true });
        send('retry: 1000\n\n');
        try {
          unsubscribe = subscribe({
            ready: () => send('event: ready\ndata: {}\n\n'),
            change: ({ version, rivalVersion }) => {
              if (![version, rivalVersion].every(n => Number.isSafeInteger(n) && n >= 0)) return;
              send('event: settings\ndata: ' + JSON.stringify({ version, rivalVersion }) + '\n\n');
            },
            close: stop,
          });
          if (closed) unsubscribe?.();
        } catch { stop(); }
      },
      cancel() { stop(); },
    });
    return new Response(body, { headers });
  };
}
