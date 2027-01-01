import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsBroadcast } from '../settings-service/settingsBroadcast.js';

const env = { SUPABASE_URL: 'https://fixture.supabase.co/', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture' };
const topic = 'realtime:jq-settings-v1';
const reply = (ref, status = 'ok') => ({ topic, event: 'phx_reply', ref, payload: { status } });
const broadcast = payload => ({ topic, event: 'broadcast', payload: { type: 'broadcast', event: 'settings', payload } });

function fixture(options = {}) {
  const sockets = [];
  const calls = [];
  class Socket extends EventTarget {
    sent = [];
    closed = false;
    constructor(url) {
      super();
      this.url = new URL(url);
      sockets.push(this);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    open() { this.dispatchEvent(new Event('open')); }
    receive(frame) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) })); }
    close() {
      this.closed = true;
      this.dispatchEvent(new Event('close'));
    }
  }
  const request = async (url, init) => {
    calls.push({ url, ...init });
    return new Response('', { status: 202 });
  };
  const bus = settingsBroadcast({ env, request, Socket, ...options });
  function listen() {
    const events = [];
    const unsubscribe = bus.subscribe({
      ready: () => events.push('ready'), change: value => events.push(value), close: () => events.push('closed'),
    });
    return { events, unsubscribe };
  }
  return { ...bus, sockets, calls, listen };
}

test('REST broadcast sends only the two revisions with a publishable key and timeout', async () => {
  const { notify, calls, sockets } = fixture({ topic: 'probe' });
  assert.equal(await notify({ version: 12, rivals: ['hidden'], music: { notes: 'private' } }), true);
  assert.equal(sockets.length, 0);
  const [call] = calls;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://fixture.supabase.co/realtime/v1/api/broadcast');
  assert.equal(call.redirect, 'error');
  assert.ok(call.signal instanceof AbortSignal);
  assert.deepEqual(call.headers, { apikey: env.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(call.body), {
    messages: [{ topic: 'probe', event: 'settings', payload: { version: 12, rivalVersion: 0 } }],
  });
  for (const version of [-1, 0.5, '1', undefined, null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(await notify({ version }), false);
  }
  assert.equal(await notify({ version: 2, rivalVersion: -1 }), false);
  assert.equal(calls.length, 1);
  assert.equal(await fixture({ request: async () => new Response('', { status: 503 }) }).notify({ version: 1 }), false);
  assert.equal(await fixture({ request: async () => { throw new Error('Network unavailable'); } }).notify({ version: 1 }), false);
});

test('an unconfigured bridge never substitutes privileged keys or sends requests elsewhere', async () => {
  for (const overrides of [
    { SUPABASE_URL: 'http://fixture.supabase.co' },
    { SUPABASE_URL: 'https://fixture.supabase.co.example.org' },
    { SUPABASE_URL: 'https://fixture.supabase.co/path' },
    { SUPABASE_URL: 'https://user@fixture.supabase.co' },
    { SUPABASE_PUBLISHABLE_KEY: undefined, SUPABASE_SECRET_KEY: 'ignored', SUPABASE_SERVICE_ROLE_KEY: 'ignored' },
    { SUPABASE_PUBLISHABLE_KEY: 'not-a-publishable-key' },
  ]) {
    const { listen, calls, sockets, notify } = fixture({ env: { ...env, ...overrides } });
    const { events, unsubscribe } = listen();
    assert.equal(await notify({ version: 2 }), false);
    assert.deepEqual(events, ['closed']);
    assert.equal(sockets.length + calls.length, 0);
    unsubscribe();
  }
});

test('streams share one socket, join before delivery, and release it after the last unsubscribe', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { listen, sockets } = fixture();
  const a = listen(), b = listen();
  const [socket] = sockets;
  assert.equal(sockets.length, 1);
  assert.equal(socket.url.origin, 'wss://fixture.supabase.co');
  assert.equal(socket.url.pathname, '/realtime/v1/websocket');
  assert.equal(socket.url.searchParams.get('apikey'), env.SUPABASE_PUBLISHABLE_KEY);
  assert.equal(socket.url.searchParams.get('vsn'), '1.0.0');
  socket.open();
  const [join] = socket.sent;
  assert.equal(join.event, 'phx_join');
  assert.equal(join.topic, topic);
  assert.equal(join.ref, join.join_ref);
  assert.equal(join.payload.config.private, false);
  const hint = { version: 0, rivalVersion: 4 };
  socket.receive(broadcast(hint));
  socket.receive(reply('other'));
  assert.deepEqual(a.events, []);
  socket.receive(reply(join.ref));
  const c = listen();
  await Promise.resolve();
  assert.deepEqual(c.events, ['ready']);
  socket.receive({ ...broadcast(hint), topic: 'realtime:unrelated' });
  socket.receive({ ...broadcast(hint), payload: { type: 'broadcast', event: 'other', payload: hint } });
  socket.dispatchEvent(new MessageEvent('message', { data: 'invalid' }));
  for (const invalid of [null, {}, { version: 1 }, { ...hint, version: '1' }, { ...hint, rivalVersion: -1 },
    { ...hint, rivalVersion: 1.5 }, { ...hint, extra: 'private' }]) socket.receive(broadcast(invalid));
  socket.receive(broadcast(hint));
  for (const stream of [a, b, c]) assert.deepEqual(stream.events, ['ready', hint]);
  a.unsubscribe();
  a.unsubscribe();
  b.unsubscribe();
  assert.equal(socket.closed, false);
  socket.receive(broadcast({ version: 1, rivalVersion: 4 }));
  assert.equal(a.events.length, 2);
  assert.equal(c.events.length, 3);
  c.unsubscribe();
  assert.equal(socket.closed, true);
  t.mock.timers.tick(60000);
  assert.equal(socket.sent.length, 1);
  assert.equal(c.events.length, 3);
});

test('heartbeat acknowledges only its own reply and disconnects streams on a missed reply', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { listen, sockets } = fixture();
  const { events } = listen();
  const [socket] = sockets;
  socket.open();
  socket.receive(reply(socket.sent[0].ref));
  t.mock.timers.tick(20000);
  const beat = socket.sent[1];
  assert.equal(beat.topic, 'phoenix');
  assert.equal(beat.event, 'heartbeat');
  socket.receive({ ...reply(beat.ref), topic: 'phoenix' });
  t.mock.timers.tick(20000);
  assert.notEqual(socket.sent[2].ref, beat.ref);
  socket.receive({ ...reply(beat.ref), topic: 'phoenix' });
  t.mock.timers.tick(8000);
  assert.deepEqual(events, ['ready', 'closed']);
  assert.equal(socket.closed, true);
  t.mock.timers.tick(60000);
  assert.equal(socket.sent.length, 3);
});

test('failed joins and socket loss close every affected stream once and allow a fresh connection', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { listen, sockets } = fixture();
  const first = listen();
  t.mock.timers.tick(8000);
  assert.deepEqual(first.events, ['closed']);
  const denied = listen();
  sockets[1].open();
  sockets[1].receive(reply(sockets[1].sent[0].ref, 'error'));
  assert.deepEqual(denied.events, ['closed']);
  const a = listen(), b = listen();
  sockets[2].open();
  sockets[2].receive(reply(sockets[2].sent[0].ref));
  sockets[1].close();
  first.unsubscribe();
  sockets[2].dispatchEvent(new Event('error'));
  sockets[2].close();
  assert.deepEqual(a.events, ['ready', 'closed']);
  assert.deepEqual(b.events, a.events);
});
