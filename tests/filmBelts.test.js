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
