// Run node tools/render_arena_strike_skin.mjs [basic-punch|basic-kick]
// after repacking a strike. With no selector, bake both moves. Use the
// film's actor order, wardrobe, camera and occluders.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { withFilmStage } from './film_registration.mjs';
import { arenaStrikeClip } from '../src/unreal/gameplayClips.js';
import { resolveArenaClipPlayback } from '../src/unreal/techniqueIds.js';
import { allMoves } from '../src/data/curriculum.js';

const cast = [
  'original.fringe.none.none.191b21.2.d99b71.201913.f8fbff.f8fbff.d99b71',
  'tuya.360-waves.none.none.332654.1.b47a52.181416.214a9e.214a9e.b47a52',
];

// This hook runs inside the player. Render visible skin in red or green by
// roster identity, with clothing, hair and the background blocking the mask.
function registerSkin(THREE, geometry, blocks, mesh, camera, scene, renderer, gl, canvas) {
  const colors = geometry.attributes.color.array;
  colors.fill(0);
  let offset = 0;
  for (const { vertices, actor, skin, bytes } of blocks) {
    if (skin) {
      const tags = new Uint8Array(bytes, 8);
      const channel = actor ^ window.roleSwap;
      for (let i = 0; i < vertices; i++) {
        if (tags[i * 52 + 27] === 255) colors[3 * (offset + i) + channel] = 1;
      }
    }
    offset += vertices;
  }
  mesh.material = new THREE.MeshBasicMaterial({ vertexColors: true });
  scene.background.setHex(0);
  scene.onBeforeRender = () => {
    for (const child of scene.children) child.visible = child === mesh;
  };
  renderer.shadowMap.enabled = false;
  const pixels = new Uint8Array(canvas.width * canvas.height * 4);
  canvas.captureSkin = (sheet, stride, frame) => {
    const { width, height } = canvas;
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.getError()) throw Error('Skin registration failed');
    const tile = Math.floor(frame / 8) * (height / 4) * stride + frame % 8 * (width / 16) + 1;
    const counts = [0, 0];
    for (let y = 0; y < height; y += 4) {
      for (let x = 0; x < width; x += 4) {
        let red = 0, green = 0;
        for (let dy = 0; dy < 4; dy++) {
          const start = 4 * ((height - 1 - y - dy) * width + x);
          for (let i = start; i < start + 16; i += 4) {
            red += pixels[i];
            green += pixels[i + 1];
          }
        }
        if (!red && !green) continue;
        const role = red > green ? 1 : 2;
        counts[role - 1]++;
        sheet[tile + (y / 4) * stride + (x >> 4)] |= role << (6 - ((x >> 1) & 6));
      }
    }
    if (Math.min(...counts) < 20) throw Error('Missing visible skin at ' + frame);
  };
}

// Four grayscale codes per byte decode to 0, 85, 170 and 255. Keep the
// zero filter byte on each scanline for lossless, deterministic labels.
function sheetPng(width, height, rows) {
  function chunk(tag, data) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(tag, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function bake(browser, clip) {
  const { slug, frames, fps, width, height, skinTrack } = clip;
  const w = 8 * width / 4, h = Math.ceil(frames / 8) * height / 4;
  const encoded = await withFilmStage(browser, slug, clip, cast, registerSkin, page =>
    page.evaluate(({ frames, fps, w, h, width, height }) => {
      const canvas = document.querySelector('canvas');
      if (width !== canvas.width || height !== canvas.height) throw Error('Wrong capture size');
      const stride = w / 4 + 1, sheet = new Uint8Array(h * stride);
      for (let f = 0; f < frames; f++) {
        window.clock.currentTime = f / fps;
        window.clock.dispatchEvent(new Event('seeked'));
        if (+canvas.dataset.frame !== f) throw Error('Wrong pose at ' + f);
        canvas.captureSkin(sheet, stride, f);
      }
      return sheet.toBase64();
    }, { frames, fps, w, h, width, height }));
  const rows = Buffer.from(encoded, 'base64');
  assert.equal(rows.length, h * (w / 4 + 1));
  const png = sheetPng(w, h, rows);
  await writeFile('public/assets/clip-face-tracks/skin-' + skinTrack.name + '.png', png);
  console.log(skinTrack.name, frames, png.length);
}

const ids = ['basic-punch', 'basic-kick'];
const selected = process.argv.slice(2);
assert.ok(selected.every(id => ids.includes(id)), 'Expected basic-punch or basic-kick');
const browser = await chromium.launch({ args: ['--enable-gpu', '--enable-unsafe-swiftshader', '--mute-audio'],
  channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
try {
  for (const id of ids) {
    if (selected.length && !selected.includes(id)) continue;
    for (const knockdown of [false, true]) for (const actorIsPlayer of [true, false]) {
      const result = { move: allMoves.find(m => m.id === id), startedFrom: 'standing', animationSucceeded: true, actorIsPlayer, knockdown };
      const clip = arenaStrikeClip(result, resolveArenaClipPlayback(result));
      await bake(browser, clip);
    }
  }
} finally {
  await browser.close();
}
