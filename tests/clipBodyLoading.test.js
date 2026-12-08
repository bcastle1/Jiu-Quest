import test from 'node:test';
import assert from 'node:assert/strict';
import { loadClipBody } from '../src/unreal/clipBody.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

test('a skipped presentation interval keeps the upcoming body and occlusion sheets decoded', async t => {
  const original = globalThis.Image;
  t.after(() => { globalThis.Image = original; });
  const waiting = [];
  const requested = [];
  globalThis.Image = class {
    set src(value) { this.url = value; requested.push(value); }
    decode() { return new Promise(resolve => waiting.push(resolve)); }
  };
  const cells = Array.from({ length: 12 }, () => [0, 0, 20, 20, 5, 5]);
  const sheets = suffix => [0, 12, 24, 36].map(firstFrame => ({
    firstFrame, cells, src: `/body-${suffix}-${firstFrame}.webp`,
  }));
  const body = await loadClipBody({ loadBody: async () => ({ default: {
    white: { sheets: sheets('white'), occlusion: { sheets: sheets('front') } },
  } }) }, ['white'], () => {});
  async function finishDecodes() {
    waiting.splice(0).forEach(resolve => resolve());
    await flush();
  }

  body(0);
  await finishDecodes();
  body(4);
  await finishDecodes();
  assert.ok(body(15).ready, 'the first frame in the browser sample has its decoded patches');
  await finishDecodes();
  // A busy browser may skip intermediate presentation callbacks. At 30 fps,
  // these are the exact source frames in the CI failure (0.5s -> 0.9s).
  const jumped = body(27);
  assert.ok(jumped.ready, 'frame 27 must use its own fitted body instead of retaining frame 15');
  assert.equal(jumped.patches[0].image.url, '/body-white-24.webp');
  assert.equal(jumped.patches[0].foreground.image.url, '/body-front-24.webp');
  assert.equal(requested.filter(url => url === '/body-white-24.webp').length, 1);
  body(15);
  assert.equal(requested.filter(url => url === '/body-white-12.webp').length, 2,
    'leaving a sheet still evicts it instead of retaining every decoded atlas');
});
