import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import legHook from '../src/unreal/legHookTakedownTrainingClip.js';

const tracks = new URL('../src/unreal/clipFaceTracks/', import.meta.url);
const assets = new URL('../public/', import.meta.url);
const json = async name => JSON.parse(await readFile(new URL(name + '.json', tracks), 'utf8'));

async function sheetDimensions(src) {
  assert.match(src, /^\/assets\/clip-face-tracks\/[\w-]+\.webp$/);
  const bytes = await readFile(new URL('.' + src, assets));
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  switch (bytes.toString('ascii', 12, 16)) {
    case 'VP8L': {
      const size = bytes.readUInt32LE(21);
      return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
    }
    case 'VP8X':
      return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
    default:
      throw new Error('Expected WebP with an alpha channel in ' + src);
  }
}

function checkCell(cell, atlasWidth, atlasHeight, track) {
  const [x, y, w, h, left, top] = cell;
  assert.ok(cell.length === 6 && cell.every(n => Number.isInteger(n) && n >= 0));
  assert.ok(x + w <= atlasWidth && y + h <= atlasHeight, 'cell fits within the sheet');
  assert.ok(left + w <= track.width && top + h <= track.height, 'patch fits the decoded film frame');
}

for (const name of ['double-leg', 'leg-hook', 'film-fighter', 'film-opponent']) {
  test(name + ' has independently registered body-fit art for each grappler through the final frame', async () => {
    const [head, body] = await Promise.all([json(name), json('body-' + name)]);
    for (const key of ['width', 'height', 'fps', 'frames', 'posterFrame', 'sha256']) {
      assert.equal(body[key], head[key], 'body art uses the same ' + key + ' as the registered film');
    }
    for (const role of ['white', 'blue']) {
      let frame = 0;
      for (const sheet of body[role].sheets) {
        assert.equal(sheet.firstFrame, frame);
        const [width, height] = await sheetDimensions(sheet.src);
        for (const cell of sheet.cells) checkCell(cell, width, height, body);
        frame += sheet.cells.length;
      }
      assert.equal(frame, body.frames);
      for (const sheet of body[role].occlusion?.sheets ?? []) {
        const [width, height] = await sheetDimensions(sheet.src);
        assert.ok(sheet.firstFrame >= 0 && sheet.firstFrame + sheet.cells.length <= body.frames);
        for (const cell of sheet.cells) checkCell(cell, width, height, body);
      }
      const poster = body.poster?.[role];
      for (const layer of [poster, poster?.occlusion].filter(Boolean)) {
        checkCell(layer.cell, ...await sheetDimensions(layer.src), body);
      }
    }
  });
}

test('each Leg Hook fighter keeps their blue belt when only the partner is fitted', async () => {
  const sharp = loadSharp();
  const body = await json('body-leg-hook');
  const poster = await sharp(await readFile(new URL('.' + legHook.poster, assets)))
    .removeAlpha().raw().toBuffer();
  // Centers observed on the original 1280px poster. Both belts have the same
  // blue dye, so their hue alone cannot identify the athlete wearing them.
  for (const [opposite, cx, cy] of [['blue', 752, 288], ['white', 820, 272]]) {
    const { src, cell: [sx, sy, w, h, left, top] } = body.poster[opposite];
    const alpha = await sharp(await readFile(new URL('.' + src, assets)))
      .extract({ left: sx, top: sy, width: w, height: h }).extractChannel('alpha').raw().toBuffer();
    let sampled = 0;
    for (let y = cy-12; y <= cy+12; y++) {
      for (let x = cx-12; x <= cx+12; x++) {
        if ((x-cx)**2 + (y-cy)**2 >= 13**2) continue;
        const i = 3*(y*body.width+x);
        const r = poster[i], g = poster[i+1], b = poster[i+2];
        if (b <= 68 || b <= 2.4*r || b <= 1.6*g || g <= 25) continue;
        sampled++;
        if (x >= left && x < left+w && y >= top && y < top+h) {
          assert.equal(alpha[(y-top)*w+x-left], 0, `${opposite} must preserve the other belt at ${x},${y}`);
        }
      }
    }
    assert.ok(sampled > 100, 'the source patch contains visible blue belt material');
  }
});

test('retracted takedown fingertips expose the original studio or mat without a skin-colored rim', async () => {
  const sharp = loadSharp();
  // Native 1280px film coordinates. Each point lay on a filmed finger edge,
  // immediately outside the fitted silhouette. Only its owner can uncover it.
  for (const [name, frame, owner, points] of [
    ['double-leg', 20, 'white', [[659, 311], [628, 364], [629, 364]]],
    ['double-leg', 20, 'blue', [[662, 276], [677, 276], [660, 352]]],
    ['leg-hook', 55, 'blue', [[768, 222], [768, 223], [764, 226]]],
  ]) {
    const body = await json('body-' + name);
    for (const role of ['white', 'blue']) {
      const sheet = body[role].sheets.find(s => s.firstFrame <= frame && frame < s.firstFrame + s.cells.length);
      const [sx, sy, width, height, left, top] = sheet.cells[frame - sheet.firstFrame];
      const pixels = await sharp(await readFile(new URL('.' + sheet.src, assets)))
        .extract({ left: sx, top: sy, width, height }).ensureAlpha().raw().toBuffer();
      for (const [x, y] of points) {
        const within = x >= left && x < left + width && y >= top && y < top + height;
        const i = 4 * ((y - top) * width + x - left);
        const [r, g, b, a] = within ? pixels.subarray(i, i + 4) : [0, 0, 0, 0];
        const label = `${name} ${role} at ${x},${y}`;
        if (role !== owner) {
          assert.equal(a, 0, label);
          continue;
        }
        assert.equal(a, 255, label);
        if (name === 'double-leg') assert.ok(Math.max(r, g, b) < 16, 'black studio behind ' + label);
        else assert.ok(r > 140 && g > r && b >= r, 'gray-green mat behind ' + label);
      }
    }
  }
});
