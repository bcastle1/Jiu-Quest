// Run with node tools/build_feminine_standing.mjs. Fit all registered wardrobe
// passes together in the fixed standing camera without resampling the other
// athlete, the mat, or the head that the hairstyle sprites are registered to.
import assert from 'node:assert/strict';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import faces from '../src/unreal/feminineBodyFaces.json' with { type: 'json' };
import reference from './standing_feminine_fit.json' with { type: 'json' };
import { loadSharp } from './build_unreal_athlete_heads.mjs';

const sharp = loadSharp();
const args = process.argv.slice(2);
const rootOption = args.indexOf('--root'), layoutOption = args.indexOf('--layout');
const faceOption = args.indexOf('--face');
const selectedFaces=faceOption < 0 ? faces : [args[faceOption+1]];
assert.ok(selectedFaces.every(face=>faces.includes(face)),'Unknown feminine standing preset');
const standing = rootOption >= 0 ? args[rootOption+1] : fileURLToPath(new URL('../public/assets/unreal-positions/standing/', import.meta.url));
const layout = layoutOption >= 0 ? JSON.parse(await readFile(args[layoutOption+1], 'utf8')) : null;
const width = 1620, height = 1080;
const scale = layout ? 1 : reference.referenceSiteScale;
const poses = layout ? Object.fromEntries(Object.entries(layout.bodyFits).map(([role, fit]) => {
  const [x,y,w,h] = fit.box;
  return [role, {area:[x,y,x+w,y+h],points:fit.points,light:fit.light ?? []}];
})) : reference.poses;

// A smooth falloff with zero slope at the landmark and its outer boundary.
function influence(x, y, [cx, cy, rx, ry]) {
  const r2 = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
  return r2 < 1 ? (1 - r2) ** 2 : 0;
}

function makeLookup(pose) {
  const [left, top, right, bottom] = pose.area.map(v => Math.round(v * scale));
  const pixels = [];
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const u = x / scale, v = y / scale;
      let dx = 0, dy = 0, gain = 1;
      for (const point of pose.points) {
        const weight = influence(u, v, point);
        dx += weight * point[4];
        dy += weight * point[5];
      }
      // Broad light/dark transitions follow the wrap of the lapel. Keeping
      // the shading on the fabric layer preserves every preset's skin tone.
      for (const light of pose.light) gain += influence(u, v, light) * light[4];
      if (!dx && !dy && gain === 1) continue;
      const sx = x - dx * scale, sy = y - dy * scale;
      const ix = Math.floor(sx), iy = Math.floor(sy);
      pixels.push({
        dst: (y * width + x) * 3, src: (iy * width + ix) * 3,
        fx: sx - ix, fy: sy - iy, gain,
      });
    }
  }
  return pixels;
}

async function pixels(file) {
  const { data, info } = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [width, height, 3], file);
  return data;
}

async function encode(file, result) {
  const out = join(standing, 'feminine', file);
  await mkdir(dirname(out), { recursive: true });
  const encoded = await sharp(result, { raw: { width, height, channels: 3 } }).webp({ lossless: true, effort: 4 }).toBuffer();
  const temporary = out + '.' + process.pid + '.tmp';
  await writeFile(temporary, encoded);
  await rename(temporary, out);
}

async function fit(file, lookup, jacket = false, background, protectedMask) {
  const data = await pixels(join(standing,file));
  const result = Buffer.from(data);
  const value = background ? i => data[i] - background[i] : i => data[i];
  for (const { dst, src, fx, fy, gain } of lookup) {
    const below = src + width * 3;
    for (let c = 0; c < 3; c++) {
      // The unoccluded opponent/room is already visible behind this role in
      // its isolated pass. Only move the change supplied by the selected body.
      const a = (1 - fx) * value(src+c) + fx * value(src+3+c);
      const b = (1 - fx) * value(below+c) + fx * value(below+3+c);
      const fitted = (background?.[dst+c] ?? 0) + ((1-fy)*a+fy*b)*(jacket ? gain : 1);
      const hold = (protectedMask?.[dst/3] ?? 0)/255;
      result[dst+c] = Math.max(0,Math.min(255,Math.round(hold*data[dst+c]+(1-hold)*fitted)));
    }
  }
  await encode(file,result);
  return { original:data, fitted:result };
}

for (const [role, pose] of Object.entries(poses)) {
  const lookup = makeLookup(pose);
  await fit(role + '-pants.webp', lookup);
  await fit(role + '-belt.webp', lookup);
  const background = layout ? await pixels(layout.background[role]) : null;
  for (const face of selectedFaces) {
    if (layout) {
      const [left,top,w,h] = layout.headCuts[role][face+'-shaved'];
      const local = await sharp(join(standing,'head-masks',role,face+'-shaved.webp')).ensureAlpha().extractChannel('alpha').raw().toBuffer();
      assert.equal(local.length,w*h);
      const head = Buffer.alloc(width*height);
      for (let y=0;y<h;y++) local.copy(head,(y+top)*width+left,y*w,(y+1)*w);
      const hair = await sharp(join(layout.matteFolder,face+'-'+role+'.png')).greyscale().raw().toBuffer();
      assert.equal(hair.length,width*height);
      for(const kind of ['base','jacket']) {
        const bare = await fit(join('hair-bases',face,role+'-'+kind+'.webp'),lookup,kind==='jacket',kind==='base' ? background : null,head);
        const file=join('presets',face,role+'-'+kind+'.webp');
        const natural=await pixels(join(standing,file));
        // Reuse the same fitted cloth through both captures. Authored locks,
        // including a bob over the lapel, retain their original coordinates.
        for(const {dst} of lookup) {
          const visible=1-hair[dst/3]/255;
          for(let c=dst;c<dst+3;c++) natural[c]=Math.max(0,Math.min(255,Math.round(natural[c]+visible*(bare.fitted[c]-bare.original[c]))));
        }
        await encode(file,natural);
      }
      continue;
    }
    for (const source of ['presets', 'hair-bases']) {
      const prefix = join(source, face, role);
      await fit(prefix + '-base.webp', lookup);
      await fit(prefix + '-jacket.webp', lookup, true);
    }
  }
}
