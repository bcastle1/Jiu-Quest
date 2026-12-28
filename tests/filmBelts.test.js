import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { promotionPaths } from '../src/data/curriculum.js';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { filmBeltPainter, filmBeltUrl } from '../src/unreal/filmBelts.js';
import { studyRank } from '../src/unreal/studyCast.js';
import films from '../src/unreal/filmBelts.json' with { type: 'json' };
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

test('a promotion challenge retains four stripes until a win, and explicit zero is respected', () => {
  const progress = Object.fromEntries(promotionPaths.blue.map(id => [id, 5]));
  const fighter = { progress, earnedBelt: 'white' };
  assert.deepEqual(studyRank(fighter), { belt: 'white', stripes: 4 });
  assert.deepEqual(studyRank({ ...fighter, earnedBelt:'blue' }), { belt: 'blue', stripes: 0 });
  const award = { belt:'blue', stripes:0 };
  assert.deepEqual(studyRank(fighter, 'fighter', award), award);
  assert.deepEqual(studyRank({ belt:'brown', stripes:3 }, 'opponent'), { belt:'brown', stripes:3 });
});

test('each tape position uses its own wearer, including over previously recorded stripes', () => {
  // One scanline of cloth and four full-coverage stripe positions per person.
  const bytes = Uint8Array.from([8,0,0,0, 24,0,0,0, 0,0,0,0,10,0,
    75,115,119,123,127, 203,243,247,251,255]);
  for (let stripes = 0; stripes <= 4; stripes++) {
    const paint = filmBeltPainter(bytes, 1, { belt:'blue', stripes }, { belt:'brown', stripes:4-stripes });
    const data = new Uint8ClampedArray(40).fill(255);
    paint({ canvas:{width:10,height:1}, getImageData:() => ({data,width:10}), putImageData() {} }, 0);
    assert.ok(data[2] > data[0] && data[20] > data[22]);
    for (let j = 1; j <= 4; j++) {
      assert.equal(data[4*j], j <= stripes ? 248 : 16);
      assert.equal(data[20+4*j], j <= 4-stripes ? 248 : 16);
    }
  }
  assert.throws(() => filmBeltPainter(bytes, 2, {}, {}), /frames/);
});

// The sample colours are from the top and bottom edges of the original
// navy athlete's wrap in the Double Leg Takedown poster.
function renderEdge(belt, { recorded = [60,14,125], gi = [0,4,44], role = 1 } = {}) {
  const width = 19, height = 5;
  const data = new Uint8ClampedArray(width * height * 4);
  const at = (x, y = 2) => 4 * (y * width + x);
  const read = (x, y) => [...data.slice(at(x,y), at(x,y) + 3)];
  for (let p = 0; p < data.length; p += 4) data.set([...gi,255], p);
  for (const x of [7, 8, 9, 10]) data.set(recorded, at(x));
  for (const x of [2, 3, 6]) data.set([27,0,91], at(x));
  data.set([183,122,81], at(11,1)); // hand crossing the end
  data.set([16,18,22], at(11));
  const samples = [1,75,75,1,115,127].map(byte => byte | (role << 7));
  const bytes = Uint8Array.from([8,0,0,0, 20,0,0,0, 7,0,2,0,6,0, ...samples]);
  const rank = { belt, stripes:1 }, other = { belt:'black', stripes:0 };
  const paint = filmBeltPainter(bytes, 1, role ? other : rank, role ? rank : other);
  paint({
    canvas:{width,height},
    getImageData(x,y,w,h) {
      assert.deepEqual([x,y,w,h], [0,0,width,height]);
      return {data,width,height};
    },
    putImageData() {},
  }, 0);
  return read;
}

test('recorded dye is removed from partial coverage and adjacent chroma without expanding the belt', () => {
  const read = renderEdge('brown');
  const brightness = ([r,g,b]) => (r*77 + g*150 + b*29) / 256;
  for (const x of [3,6]) {
    const [r,g,b] = read(x);
    assert.ok(b > g && g >= r, 'navy jacket remains navy');
    assert.ok(Math.abs(brightness(read(x)) - brightness([27,0,91])) < 1);
  }
  assert.deepEqual(read(2), [27,0,91], 'outside the four-pixel boundary');
  assert.deepEqual(read(7,1), [0,4,44]);
  assert.deepEqual(read(11,1), [183,122,81]);
  assert.deepEqual(read(11), [248,244,233]);
  assert.deepEqual(read(12), [16,18,22]);
  for (const x of [7,10]) {
    const [r,g,b] = read(x);
    assert.ok(Math.min(r,b) - g < 5 && r > 20, 'the edge stays blended without a violet outline');
  }
  const purple = renderEdge('purple');
  for (const x of [7,8,9,10]) {
    const [r,g,b] = purple(x);
    assert.ok(b > r && r > g, 'an earned purple belt retains its dye to the edge');
  }
});

test('replacing a filmed black wrap blends once against light fabric', () => {
  const read = renderEdge('white', { recorded:[8,9,12], gi:[200,200,200], role:0 });
  const cloth = read(8);
  assert.deepEqual(read(7), Array.from(new Uint8ClampedArray(cloth.map(c => (200+c)/2))));
});

test('every film uses registered fabric inside its own frames and camera bounds', () => {
  const views = pairedStudies.flatMap(({ slug, takes }) => takes.map(clip => {
    const name = slug + '-' + clip.performerSide;
    assert.equal(films[name].take, assets['take-' + slug]);
    return [name, { ...clip, skinTrack:{ name:'study-' + name } }];
  }));
  for (const name of ['film-fighter', 'film-opponent', 'double-leg']) {
    const clip = JSON.parse(readFileSync(new URL('../src/unreal/clipFaceTracks/' + name + '.json', import.meta.url)));
    assert.equal(filmBeltUrl({ ...clip, sha256:'other' }, name), null);
    views.push([name, clip]);
  }
  assert.equal(readdirSync(new URL('../public/assets/film-belts/', import.meta.url)).length, views.length);
  for (const [name, clip] of views) {
    const url = filmBeltUrl(clip, name);
    const file = readFileSync(new URL('../public' + url, import.meta.url));
    const digest = createHash('sha256').update(file).digest('hex').slice(0,12);
    assert.equal(url, '/assets/film-belts/' + name + '-' + digest + '.gz.bin');
    const bytes = gunzipSync(file);
    const actors = [0,0], tapes = [0,0];
    let i = (clip.frames + 1)*4;
    for (let frame = 0; frame < clip.frames; frame++) {
      assert.equal(bytes.readUInt32LE(frame*4), i, name);
      const end = bytes.readUInt32LE((frame+1)*4);
      while (i < end) {
        const x = bytes.readUInt16LE(i), y = bytes.readUInt16LE(i+2), count = bytes.readUInt16LE(i+4);
        assert.ok(count > 0 && x+count <= clip.width && y < clip.height, name);
        i += 6;
        for (let j = 0; j < count; j++) {
          const byte = bytes[i++], actor = byte >> 7, code = byte >> 2 & 31;
          actors[actor]++;
          if (code >= 28) tapes[actor] |= 1 << (code-28);
        }
      }
      assert.equal(i, end, name);
    }
    assert.equal(i, bytes.length, name);
    assert.ok(actors.every(n => n > 0), name);
    // The panel may be hidden for an entire performance.
    if (name === 'double-leg' || name.startsWith('double-leg-takedown-')) assert.deepEqual(tapes, [15,15], name);
  }
});
