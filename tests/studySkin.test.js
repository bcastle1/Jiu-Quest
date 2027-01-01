import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync, inflateSync } from 'node:zlib';
import { PerspectiveCamera, Vector3 } from 'three';
import { customizationOptions } from '../src/storage.js';
import { arenaStrikeClip, gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { resolveArenaClipPlayback, unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { allMoves } from '../src/data/curriculum.js';
import { readStudy, studyFrame } from '../src/unreal/studyHandoff.js';
import { studyLook } from '../src/unreal/studyCast.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import native from '../src/unreal/animationSkinColors.json' with { type: 'json' };
import { pairedStudies } from '../src/data/rotoEdge.js';

const tones = ['#f0c3ad', '#dca486', '#c18a66', '#9e694b', '#774a36', '#543326'];
const swatches = customizationOptions.skinTones;
const rgb = hex => [...Buffer.from(hex.slice(1), 'hex')];

const strikes = {
  'right-rib-punch': ['basic-punch', false],
  'right-rib-knockdown': ['basic-punch', true],
  'front-kick': ['basic-kick', false],
  'front-kick-knockdown': ['basic-kick', true],
};

function fittedClip(slug, side) {
  if (!Object.hasOwn(strikes, slug)) return gameplayClipViews(unrealClipMoveId(slug), side)[0];
  const [id, knockdown] = strikes[slug];
  const result = {
    move: allMoves.find(move => move.id === id), knockdown, actorIsPlayer: side === 'fighter',
    startedFrom: 'standing', animationSucceeded: true,
  };
  return arenaStrikeClip(result, resolveArenaClipPlayback(result));
}

test('all fitted techniques keep the selected complexion with the fighter in either role', () => {
  const slugs = [...pairedStudies.map(study => study.slug), ...Object.keys(strikes)];
  const packed = Object.keys(assets).filter(id => id.startsWith('take-'));
  assert.deepEqual(slugs.map(slug => 'take-' + slug).sort(), packed.sort(), 'each packed motion has exactly one study');
  assert.equal(swatches.length, tones.length);
  for (const slug of slugs) for (const side of ['fighter', 'opponent']) {
    const clip = fittedClip(slug, side);
    assert.equal(clip.slug, slug);
    assert.equal(clip.performerSide, side);
    assert.equal(clip.appearance().recolor, false);
    for (const [i, chip] of swatches.entries()) {
      const j = swatches.length - i - 1;
      const classic = { look: 'classic', skinTone: chip.toUpperCase(), athleteSkinTone: swatches[j] };
      const custom = { look: 'unreal', athleteFace: 'omari', athleteSkinTone: swatches[j], skinTone: chip };
      const cast = clip.appearance(classic, custom);
      assert.equal(cast.recolor, true);
      // The old male default migrates to Original, while a swatch deliberately
      // selected on an Unreal face always supplies its new pigment.
      const legacy = chip === '#d99b71' ? native.original : tones[i];
      assert.deepEqual([cast.fighter.skin, cast.opponent.skin], [legacy, tones[j]], slug);
      assert.deepEqual(cast.pair.map(s => '#' + s.split('.')[6]), [legacy, tones[j]]);
      assert.equal(studyLook({ skinTone: chip }).split('.')[6], legacy.slice(1));
      assert.equal(clip.appearance(custom, classic).fighter.skin, tones[j]);
      assert.equal(clip.appearance({ ...custom, athleteSkinTone: null }).fighter.skin, native.omari);
    }
    const track = clip.skinTrack;
    assert.ok(track, slug);
    const mask = readFileSync(new URL('../public/assets/clip-face-tracks/skin-' + track.name + '.png', import.meta.url));
    assert.equal(track.name, 'study-' + slug + '-' + side);
    assert.equal(mask.readUInt32BE(16), 8 * clip.width / 4);
    assert.equal(mask.readUInt32BE(20), Math.ceil(clip.frames / 8) * clip.height / 4);
  }
});

test('Arena fallback masks follow both faces through the strike and fall, including a rival win', () => {
  for (const slug of Object.keys(strikes)) {
    const bytes = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets['take-' + slug], import.meta.url)));
    const take = readStudy(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    for (const side of ['fighter', 'opponent']) {
      const clip = fittedClip(slug, side);
      assert.equal(take.count, clip.frames);
      assert.equal(take.fps, clip.fps);
      const mask = readFileSync(new URL('../public/assets/clip-face-tracks/skin-' + clip.skinTrack.name + '.png', import.meta.url));
      // render_arena_strike_skin writes a single IDAT of 2-bit grayscale
      // scanlines. Labels are roster-relative even when motion roles swap.
      assert.equal(mask.readUInt16BE(24), 0x0200);
      assert.equal(mask.toString('ascii', 37, 41), 'IDAT');
      const pixels = inflateSync(mask.subarray(41, 41 + mask.readUInt32BE(33)));
      const w = clip.width / 4, h = clip.height / 4, stride = 1 + 8 * w / 4;
      assert.equal(pixels.length, stride * h * Math.ceil(take.count / 8));
      const camera = new PerspectiveCamera(37, w / h, 3, 5000);
      camera.up.set(0, 0, 1);
      for (let f = 0; f < take.count; f++) {
        const { pose, camera: [x, y, z, size, yaw, pitch] } = studyFrame(take, f);
        const target = new Vector3(x, -y, z);
        camera.position.set(Math.cos(pitch)*Math.cos(yaw), -Math.cos(pitch)*Math.sin(yaw), Math.sin(pitch))
          .multiplyScalar(.92 * size / Math.tan(18.5 * Math.PI / 180)).add(target);
        camera.lookAt(target);
        camera.updateMatrixWorld();
        function verifySkin(actor, joint, [bx, by, bz], radius, part) {
          const j = (65 * actor + joint) * 12;
          const sample = k => pose[k] * bx + pose[k + 1] * by + pose[k + 2] * bz + pose[k + 3];
          const p = new Vector3(sample(j), -sample(j+4), sample(j+8)).project(camera);
          const u = Math.floor(w * (p.x + 1) / 2), v = Math.floor(h * (1 - p.y) / 2);
          const role = 1 + (actor ^ Number(side === 'opponent'));
          let visible = 0;
          for (let row = v - radius; row <= v + radius; row++) for (let col = u - radius; col <= u + radius; col++) {
            if (col < 0 || col >= w || row < 0 || row >= h) continue;
            const offset = (Math.floor(f / 8) * h + row) * stride + 1 + (f % 8 * w + col >> 2);
            if ((pixels[offset] >> (6 - 2 * (col % 4)) & 3) === role) visible++;
          }
          assert.ok(visible > 4, clip.skinTrack.name + ' frame ' + f + ', missing ' + part + ' for role ' + role);
        }
        for (const actor of [0, 1]) verifySkin(actor, 54, [0, -34.44, 156.977], 10, 'face');
        // In either cast order the sole stays the kicker's color, even as
        // the foot meets the other athlete's lead shin at impact.
        if (strikes[slug][0] === 'basic-kick' && f >= 27 && f <= 35) {
          verifySkin(0, 63, [-11.4305, -27.23, -1.4832], 6, 'right forefoot');
        }
      }
    }
  }
});

// Read the same packed vertices as the two animation players. The joint
// palette moves them each frame, but RGB and tint membership stay fixed.
function readSkin(id) {
  const data = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[id], import.meta.url)));
  const skin = [];
  for (let i = 0; i < data.readUInt32LE(0); i++) {
    const p = 8 + i * 52, joint = data.readUInt16LE(p + 28);
    const eye = joint === 65 || joint === 66;
    assert.equal(data[p + 27], eye ? 254 : 255, id + ' tint mask');
    if (!eye) skin.push({
      joint, x: data.readFloatLE(p), y: data.readFloatLE(p + 4), z: data.readFloatLE(p + 8),
      normal: [12, 16, 20].map(offset => data.readFloatLE(p + offset)),
      color: data.subarray(p + 24, p + 27),
    });
  }
  return skin;
}

function median(vertices) {
  assert.ok(vertices.length > 25);
  return [0, 1, 2].map(k => {
    const values = vertices.map(v => v.color[k]).sort((a, b) => a - b);
    assert.ok(values.at(-1) - values[0] >= 4, 'keep local texture');
    return values[Math.floor(values.length / 2)];
  });
}

test('both hands and feet retain the cheek midtone for every face and swatch', () => {
  const body = readSkin('body');
  const limbs = [[8, 28], [32, 52], [57, 58], [62, 63]].map(([first, last]) =>
    median(body.filter(v => v.joint >= first && v.joint <= last)));
  for (const [face, base] of Object.entries(native)) {
    // Project the rest pose into head space (cm) and sample below the eyes.
    const cheek = median(readSkin('face-' + face).filter(({ x, y, z }) => {
      const up = .99958 * (z - 156.977) + .028966 * (y + 34.44);
      const forward = .99958 * (y + 34.44) - .028966 * (z - 156.977);
      return forward > 7.8 && Math.abs(x) > 2.1 && up > .3 && up < 2.9;
    }));
    const reference = rgb(base);
    for (const target of [base, ...tones]) for (const limb of limbs) {
      rgb(target).forEach((value, k) => {
        const delta = value * (cheek[k] / reference[k] - limb[k] / 160);
        assert.ok(Math.abs(delta) < 9, face + ' ' + target + ' channel ' + k + ' mismatch ' + delta);
      });
    }
  }
});

test('each portrait meets the neck with continuous lighting and pigment for every complexion', () => {
  // Compare actual neighbouring samples on the side and rear overlap.
  // The portraits use a different vertex density from the shared body.
  const neck = readSkin('body').filter(v => Math.abs(v.x) < 8 && v.z > 146 && v.z < 154);
  for (const [face, base] of Object.entries(native)) {
    const reference = rgb(base);
    let matches = 0;
    for (const v of readSkin('face-' + face)) {
      const up = .99958 * (v.z - 156.977) + .028966 * (v.y + 34.44);
      const forward = .99958 * (v.y + 34.44) - .028966 * (v.z - 156.977);
      if (up > -4.2 || up < -8.5 || forward > 1.75) continue;
      let closest, limit = .8 ** 2;
      for (const b of neck) {
        const d = (b.x - v.x) ** 2 + (b.y - v.y) ** 2 + (b.z - v.z) ** 2;
        if (d < limit) { closest = b; limit = d; }
      }
      if (!closest) continue;
      matches++;
      const alignment = v.normal.reduce((sum, n, i) => sum + n * closest.normal[i], 0);
      assert.ok(alignment > .95, face + ' abrupt neck normal');
      for (const target of [base, ...tones]) rgb(target).forEach((channel, i) => {
        const portrait = Math.round(channel * v.color[i] / reference[i]);
        const body = Math.round(channel * closest.color[i] / 160);
        assert.ok(Math.abs(portrait - body) <= 5, face + ' neck tint ' + target);
      });
    }
    assert.ok(matches >= 15, face + ' is missing the overlap');
  }
});

test('each chin is closed and bends progressively from the jaw into the throat', () => {
  for (const face of Object.keys(native)) {
    const part = assets['face-' + face];
    const bytes = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + part, import.meta.url)));
    const count = bytes.readUInt32LE(0);
    const edges = new Map();
    // A single closing triangle would leave a shelf under the jaw. The
    // skin between chin and throat should move through intermediate
    // proportions of head, neck and upper spine on either athlete.
    const bends = new Set();
    // The eyes and neck opening sit outside this band. Weld split UVs.
    const points = Array.from({length: count}, (_, i) => {
      const at = 8 + i * 52;
      const xyz = [0, 4, 8].map(offset => bytes.readFloatLE(at + offset));
      if (Math.abs(xyz[0]) < 1.5 && xyz[1] > -29.8 && xyz[2] < 151) {
        const head = bytes.readFloatLE(at + 36);
        if (head > .2 && head < .9) {
          assert.deepEqual([28, 30, 32].map(i => bytes.readUInt16LE(at + i)), [54, 53, 4]);
          bends.add(Math.floor(head * 10));
        }
      }
      return { key: xyz.map(x => Math.round(x * 1000)).join(','), chin: xyz[1] > -31 && xyz[2] < 151 };
    });
    for (let j = 8 + count * 52; j < bytes.length; j += 12) for (let k = 0; k < 3; k++) {
      const a = points[bytes.readUInt32LE(j + 4 * k)];
      const b = points[bytes.readUInt32LE(j + 4 * ((k + 1) % 3))];
      if (a.key === b.key || (!a.chin && !b.chin)) continue;
      const edge = [a.key, b.key].sort().join('/');
      edges.set(edge, (edges.get(edge) || 0) + 1);
    }
    assert.ok(bends.size >= 5, face + ' missing jaw transition');
    assert.ok(edges.size > 0 && [...edges.values()].every(n => n > 1), face + ' open chin');
  }
});
