import assert from 'node:assert/strict';
import { RENDERED_HAIRS } from '../src/unreal/athleteHeadOptions.js';

// Pixel coordinates in the published 900 × 1760 front render.
export const DEAN_COLLAR = { left: 300, top: 232, width: 270, height: 208 };
export const FACE_THUMB_CROP = { left: 267, top: 0, width: 324, height: 324 };
const mix = (background, foreground, alpha) => Math.round(background + (foreground - background) * (alpha / 255));

// Return edits to the native WebPs in memory. The caller applies them once,
// while the native export is still staged, before calculating published pins.
export async function fitDeanFrontCollar(sharp, scene, patchBytes, names, readNative) {
  const patch = await sharp(patchBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([patch.info.width, patch.info.height], [DEAN_COLLAR.width, DEAN_COLLAR.height]);
  const edits = new Map();
  const [headLeft, headTop] = scene.headBox;
  for (const name of names) {
    const isBase = name === 'base-dean.webp';
    const isJacket = name === 'jacket-dean.webp';
    const isHead = name.startsWith('dean-');
    if (!isBase && !isJacket && !isHead) continue;
    const { data, info } = await sharp(await readNative(name)).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.channels, isHead ? 4 : 3);
    const left = DEAN_COLLAR.left - (isHead ? headLeft : 0);
    const top = DEAN_COLLAR.top - (isHead ? headTop : 0);
    let touched = false;
    for (let y = 0; y < patch.info.height; y++) {
      if (y + top < 0 || y + top >= info.height) continue;
      for (let x = 0; x < patch.info.width; x++) {
        if (x + left < 0 || x + left >= info.width) continue;
        const src = (y * patch.info.width + x) * 4;
        const at = ((y + top) * info.width + x + left) * info.channels;
        const coverage = patch.data[src + 3];
        if (!coverage || (isHead && !data[at + 3])) continue;
        touched = true;
        if (isHead && coverage === 255) {
          data[at + 3] = 0;
          continue;
        }
        for (let c = 0; c < 3; c++) {
          const white = patch.data[src + c];
          // The adjacent native lapel contributes about 20 levels at white 195
          // in the black-gi pass, and 6 levels in its darker folds at white 90.
          const black = Math.round(white * 0.105 * (white / 220) ** 0.45);
          data[at + c] = mix(data[at + c], isJacket ? white - black : black, coverage);
        }
      }
    }
    // Preserve the decoded render outside the cloth. In particular, head
    // variants ending above the collar keep their original encoded bytes.
    if (touched) edits.set(name, await sharp(data, { raw: info }).webp({ lossless: true, effort: 6 }).toBuffer());
  }
  const fitted = async (name) => edits.get(name) ?? await readNative(name);
  const base = await fitted('base-dean.webp');
  const jacket = await fitted('jacket-dean.webp');
  for (const { id } of RENDERED_HAIRS) {
    const head = await fitted(`dean-${id}-black-none.webp`);
    const portrait = await sharp(base).composite([{ input: head, left: headLeft, top: headTop }, { input: jacket, blend: 'add' }])
      .png().toBuffer();
    const thumb = await sharp(portrait).extract(FACE_THUMB_CROP).resize(scene.thumbSize, scene.thumbSize)
      .removeAlpha().webp({ quality: 90, effort: 6 }).toBuffer();
    edits.set(`thumb-dean-${id}.webp`, thumb);
  }
  return edits;
}
