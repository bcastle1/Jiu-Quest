import assert from 'node:assert/strict';
import test from 'node:test';
import { openingDownloadMB } from '../src/animation/openingDownload.js';
import { openingResources, openingTransfers } from '../src/animation/openingTransfers.js';
import { jsonGlb } from '../tools/animation_cast_models.mjs';

test('opening counts streamed wrapper, mesh and texture once, then finalizes the actual size', async t => {
  const url = new URL('https://example.test/player/opening.glb');
  const wrapper = jsonGlb({
    buffers: [{ uri: '../model.glb', byteLength: 8 }, { uri: '/model.glb', byteLength: 8 }],
    images: [{ bufferView: 0 }, { uri: 'beard.png' }, { uri: 'data:image/png;base64,AA==' }],
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async href => {
    const path = new URL(href).pathname;
    requests.push(path);
    if (path === url.pathname) return new Response(wrapper);
    if (path === '/model.glb') {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(3));
          controller.enqueue(new Uint8Array(5));
          controller.close();
        },
      }), { headers: { 'Content-Length': '2', 'Content-Encoding': 'br' } });
    }
    return new Response(new Uint8Array(7), { headers: { 'Content-Length': '7' } });
  });
  const reports = [];
  const tracker = openingTransfers(new AbortController().signal, state => reports.push(state));
  const bytes = await (await tracker.download(url)).arrayBuffer();
  const pending = openingResources(bytes, url, tracker.download);
  tracker.discovered();
  const resources = await pending;
  tracker.complete();
  assert.deepEqual(requests, [url.pathname, '/model.glb', '/player/beard.png']);
  assert.deepEqual(resources.map(([, blob]) => blob.size), [8, 7]);
  assert.deepEqual(reports[0], { loaded: 0, total: openingDownloadMB * 1e6, estimated: true, complete: false });
  const total = wrapper.length + 15;
  assert.ok(reports.some(state => !state.estimated && state.loaded < total && state.total === total));
  assert.ok(reports.some(state => [wrapper.length + 3, wrapper.length + 10].includes(state.loaded)));
  assert.deepEqual(reports.at(-1), { loaded: total, total, estimated: false, complete: true });
  assert.ok(reports.every((state, i) => state.loaded <= state.total && (!i || state.loaded >= reports[i - 1].loaded)));
});

test('an aborted opening cancels stream reads and sends no later progress', async t => {
  const request = new AbortController();
  const reports = [];
  let canceled = false;
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    assert.equal(signal, request.signal);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(4)); },
      cancel() { canceled = true; },
    }));
  });
  const tracker = openingTransfers(request.signal, state => reports.push(state));
  const reader = (await tracker.download('/asset')).body.getReader();
  tracker.discovered();
  await reader.read();
  assert.equal(reports.at(-1).loaded, 4);
  assert.ok(reports.at(-1).estimated);
  const count = reports.length;
  request.abort();
  await assert.rejects(reader.read(), { name: 'AbortError' });
  await assert.rejects(tracker.download('/retry'), { name: 'AbortError' });
  tracker.complete();
  assert.ok(canceled);
  assert.equal(reports.length, count);
});

test('a missing or truncated dependency fails instead of reporting completion', async t => {
  t.mock.method(globalThis, 'fetch', async url => url === '/missing'
    ? new Response('', { status: 404 }) : new Response(new Uint8Array(4)));
  const tracker = openingTransfers(new AbortController().signal);
  await assert.rejects(tracker.download('/missing'), /could not be loaded/);
  await assert.rejects((await tracker.download('/short', 8)).arrayBuffer(), /Incomplete/);
});
