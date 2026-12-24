import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { introductionCall } from '../src/arena/matchCalls.js';
import { loadState } from '../src/storage.js';

test('the announcer names the player first, names the selected rival, then calls Fight', () => {
  assert.deepEqual(introductionCall('Gus', 'Ryu Tanaka'), {
    text: 'Gus versus Ryu Tanaka. Fight!',
    src: '/assets/arena/intro/gus-vs-ryu-tanaka.mp3',
    useDevice: false,
  });
  const reversed = introductionCall('  RYU   TANAKA ', 'Gus');
  assert.equal(reversed.src, '/assets/arena/intro/ryu-tanaka-vs-gus.mp3');
  assert.equal(reversed.text, 'RYU TANAKA versus Gus. Fight!');
});

test('every built-in pairing has an introduction, including both default new profile names', () => {
  const { fighters, npcs } = loadState();
  const names = [...fighters, ...npcs].map(person => person.name).concat('New Challenger', 'New Rival');
  const key = name => name.toLowerCase().replaceAll(' ', '-');
  for (const left of names) for (const right of names) {
    const call = introductionCall(left, right);
    assert.equal(call.useDevice, false);
    assert.equal(call.src, '/assets/arena/intro/' + key(left) + '-vs-' + key(right) + '.mp3');
    assert.ok(readFileSync(new URL('../public' + call.src, import.meta.url)).length > 12000, call.src);
  }
});

test('custom names use one local speech request with a fixed recorded fallback', () => {
  for (const [left, right] of [['Alex Cruz', 'Ryu Tanaka'], ['Gus', 'Jordan Lee'], ['Álex', 'Jo Smith']]) {
    const call = introductionCall(left, right);
    assert.equal(call.text, left + ' versus ' + right + '. Fight!');
    assert.equal(call.useDevice, true);
    assert.equal(call.src, '/assets/arena/intro/fight.mp3');
    assert.ok(readFileSync(new URL('../public' + call.src, import.meta.url)).length > 3000);
  }
  assert.equal(introductionCall('', ' ').text, 'Your fighter versus Your opponent. Fight!');
});
