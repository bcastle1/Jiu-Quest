import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { clearedProgress, getBeltStatus, loadState } from '../src/storage.js';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { skinTones } from '../src/unreal/athleteSkin.js';
import { studyLook } from '../src/unreal/studyCast.js';
import { viewerProfiles } from '../src/unreal/viewerProfiles.js';
import { loadShavedHead } from '../src/unreal/studyPlayer.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import native from '../src/unreal/animationSkinColors.json' with { type: 'json' };
import files from '../src/unreal/studyAssets.json' with { type: 'json' };

const shaved = { look: 'unreal', athleteHair: 'shaved', athleteHairStyled: true };

test('Gus wears two stripes on load and keeps his appearance when roles swap', () => {
  const [gus] = loadState().fighters;
  assert.equal(gus.name, 'Gus');
  assert.equal(getBeltStatus(gus).paths.blue.learned, 10);
  assert.deepEqual(studyLook(gus).split('.').slice(4, 6), ['f8fbff', '2']);
  assert.equal(studyLook({ ...gus, ...clearedProgress() }).split('.')[5], '0');
  const player = { ...gus, ...shaved, athleteFace: 'victor', athleteSkinTone: '#120805' };
  const rival = { ...shaved, athleteFace: 'omari', athleteSkinTone: '#f1c6a8', stripes: 3 };
  for (const { slug } of pairedStudies) for (const side of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews(unrealClipMoveId(slug), side);
    const { pair, fragment } = clip.appearance(player, rival);
    assert.deepEqual(pair.map(look => {
      const [face, hair, , , , stripes, skin] = look.split('.');
      return [face, hair, stripes, skin];
    }), [['victor', 'shaved', '2', '543326'], ['omari', 'shaved', '3', 'f0c3ad']], slug);
    assert.equal(new URLSearchParams(fragment.slice(1)).get('cast'), pair.join('~'));
    assert.deepEqual(viewerProfiles(pair, fragment).map(p => [p.athleteFace, p.athleteHair, p.athleteSkinTone]),
      [['victor', 'shaved', '#120805'], ['omari', 'shaved', '#f1c6a8']]);
  }
});

// Intersect the actual triangles with a horizontal plane. Comparing just
// vertex bounds would give different widths for the lower-resolution heads.
function widthAt({ attributes: { position }, index }, depth) {
  const y = .188 - .174 * depth;
  let left = 0, right = 0;
  for (let e = 0; e < index.count; e++) {
    const a = index.array[e], b = index.array[e % 3 === 2 ? e - 2 : e + 1];
    const start = position.getY(a), end = position.getY(b);
    if ((y > start) === (y > end)) continue;
    const x = position.getX(a) + (position.getX(b) - position.getX(a)) * (y - start) / (end - start);
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  return (right - left) / .174;
}

test('every animated shaved mesh follows the reference, retaining eye colour, jaw and normals', async t => {
  const file = path => readFileSync(new URL('../public' + path, import.meta.url));
  t.mock.method(globalThis, 'fetch', async path => new Response(file(path)));
  const spans = [.36, .52, .63, .73, .82, .89, .93, .96];
  for (const athleteFace of Object.keys(native)) {
    const actor = { ...shaved, athleteFace };
    const head = await loadShavedHead(studyLook(actor));
    spans.forEach((expected, i) => {
      const width = widthAt(head, (i + 1) * .05);
      assert.ok(Math.abs(width - expected) < .025, athleteFace + ' row ' + i + ' width ' + width);
    });
    const { position, normal, color } = head.attributes;
    const raw = gunzipSync(file('/assets/study-cast/' + files['face-' + athleteFace]));
    const eyes = [];
    let crown = 0;
    for (let i = 0; i < position.count; i++) {
      const offset = 8 + i * 52;
      if (raw[offset + 27] === 254) eyes.push(i);
      if (position.getY(i) > position.getY(crown)) crown = i;
      if (position.getY(i) < .092) {
        assert.ok(Math.abs(position.getX(i) - raw.readFloatLE(offset) / 100) < 1e-6, athleteFace);
      } else {
        const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
        assert.ok(Math.abs(length - 1) < .0001, athleteFace);
      }
    }
    assert.ok(eyes.length > 0);
    let last = 1;
    for (const athleteSkinTone of Object.keys(skinTones)) {
      const next = await loadShavedHead(studyLook({ ...actor, athleteSkinTone }));
      assert.deepEqual(next.attributes.position.array, position.array, 'cached mesh must not be repeatedly tapered');
      const tint = next.attributes.color;
      for (const i of eyes) for (const k of [0, 1, 2]) {
        assert.equal(tint.array[3 * i + k], color.array[3 * i + k], athleteFace);
      }
      assert.ok(tint.getX(crown) < last, athleteFace + ' ' + athleteSkinTone);
      last = tint.getX(crown);
      next.dispose();
    }
    head.dispose();
  }
});
