import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// The frozen v4 captures register the two heads and their garment on exactly
// the same camera pixels. Recover only the measured loss of actual fabric.
const measuredDirectory = new URL('./assets/dean-standing-v4a/', import.meta.url);
const measuredSequence = '/Game/StandingPortrait_20261206_v4a/LS_StandingReference';

async function measuredPatch(sharp, role, headBox, base, jacket) {
  const manifest = JSON.parse(await readFile(new URL('measurements.json',measuredDirectory),'utf8'));
  const { box, file, sha256 } = manifest.roles[role];
  const bytes = await readFile(new URL(file,measuredDirectory));
  if (manifest.sequence !== measuredSequence || manifest.camera !== 'side' ||
      createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error('The photographed Dean collar does not match its side-camera measurement.');
  }
  const { data, info } = await sharp(bytes).extractChannel(0).raw().toBuffer({resolveWithObject:true});
  const [x0,y0,width,height] = box, [left,top,headWidth,headHeight] = headBox;
  if (info.width !== width || info.height !== height || x0 < left || y0 < top ||
      x0+width > left+headWidth || y0+height > top+headHeight) {
    throw new Error('The photographed Dean collar lies outside its registered head.');
  }
  const rgb = (layer,x,y) => {
    const i = (y*layer.info.width+x)*layer.info.channels;
    return [...layer.data.subarray(i,i+3)];
  };
  const result = [];
  for (let y=0; y<height; y++) {
    for (let x=0; x<width; x++) {
      const coverage = data[y*width+x]/255;
      if (!coverage) continue;
      const sx=x0+x, sy=y0+y;
      result.push({x:sx-left,y:sy-top,coverage,base:rgb(base,sx,sy),jacket:rgb(jacket,sx,sy)});
    }
  }
  return result;
}

// Earlier standing poses used a warped copy of the original collar.
// Register the original collar's back tip to Dean's wider nape, tapering the
// displacement to zero at the shoulder and front lapel. Base and jacket light
// are sampled together so the folded cloth still responds to every gi colour.
// Each point marks the rear tip of the stock white collar in the 1620 × 1080
// standing picture. Head overlays use the crop box recorded by the head builder.
const roles = {
  lead: {
    original: [555, 263], originalCrop: [500, 80, 250, 280], direction: 1,
    portrait: { anchor: [544, 247], across: 12, down: 9, fadeWidth: 75 },
  },
  other: {
    original: [1048, 223], originalCrop: [880, 40, 250, 280], direction: -1,
    portrait: { anchor: [1053, 229], across: 18, down: 14, fadeWidth: 48 },
  },
};

const fits = {
  '/Game/StandingPortrait_20261205_v3final/LS_StandingReference': 'portrait',
};

function ramp(from, to, value) {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function sample(layer, x, y, channel) {
  const {data, info} = layer;
  const ix = Math.floor(x), iy = Math.floor(y);
  const offset = (iy * info.width + ix) * 3 + channel;
  const row = info.width * 3;
  const fx = x - ix, fy = y - iy;
  const a = data[offset] * (1 - fx) + data[offset + 3] * fx;
  const b = data[offset + row] * (1 - fx) + data[offset + row + 3] * fx;
  return a * (1 - fy) + b * fy;
}

export async function deanStandingCollarPatch(sharp, role, readStandingFile, sequence, headBox) {
  const {direction, original, originalCrop} = roles[role];
  const fit = roles[role][fits[sequence]] ?? { anchor: original, across: 14, down: 6, fadeWidth: 48 };
  const [anchorX, anchorY] = fit.anchor;
  const [left, top] = headBox ?? originalCrop;
  const back = anchorX - left;
  const decode = async bytes => sharp(await bytes).raw().toBuffer({resolveWithObject: true});
  const [nativeBase, nativeJacket] = await Promise.all([
    decode(readStandingFile('base.webp')), decode(readStandingFile(role + '-jacket.webp')),
  ]);
  if (sequence === measuredSequence) {
    return measuredPatch(sharp, role, headBox ?? originalCrop, nativeBase, nativeJacket);
  }
  const patch = [];
  for (let level = 171; level < 232; level++) {
    const y = anchorY - top + level - 183;
    for (let distance = -29; distance < 60; distance++) {
      const x = back + distance * direction;
      const displacement = ramp(fit.fadeWidth, 1, distance) * ramp(207, 185, level);
      const sx = left + x + direction * fit.across * displacement, sy = top + y + fit.down * displacement;
      const cloth = sample(nativeJacket, sx, sy, 1);
      // The additive jacket pass isolates just the garment at the skin edge.
      const insideBackTip = ramp(-1.5, 0.5, (sx - left - back) * direction);
      const coverage = ramp(12, 115, cloth) * insideBackTip * ramp(60, 52, distance)
        * ramp(171, 175, level) * ramp(232, 213, level);
      if (coverage < 1 / 255) continue;
      const rgb = layer => [0, 1, 2].map(c => sample(layer, sx, sy, c));
      patch.push({x, y, coverage, base: rgb(nativeBase), jacket: rgb(nativeJacket)});
    }
  }
  return patch;
}

export async function fitDeanStandingCollar(sharp, role, fileNames, readHeadFile, readStandingFile, sequence, headBox) {
  const [left, top] = headBox ?? roles[role].originalCrop;
  const decode = async bytes => sharp(await bytes).raw().toBuffer({resolveWithObject: true});
  const patch = await deanStandingCollarPatch(sharp, role, readStandingFile, sequence, headBox);
  const edits = new Map();
  for (const name of fileNames) {
    const isBase = name === role + '-base-dean.webp';
    const isJacket = name === role + '-jacket-dean.webp';
    const isHead = name.startsWith(role + '-dean-');
    if (!isBase && !isJacket && !isHead) continue;
    const {data, info} = await decode(readHeadFile(name));
    let touched = false;
    for (const p of patch) {
      if (isHead) {
        const at = (p.y * info.width + p.x) * 4 + 3;
        const alpha = Math.round(data[at] * (1 - p.coverage));
        if (data[at] !== alpha) { data[at] = alpha; touched = true; }
      } else {
        const at = ((top + p.y) * info.width + left + p.x) * 3;
        const values = isBase ? p.base : p.jacket;
        for (let c = 0; c < 3; c++) {
          const value = Math.round(data[at + c] + (values[c] - data[at + c]) * p.coverage);
          if (data[at + c] !== value) { data[at + c] = value; touched = true; }
        }
      }
    }
    // Keep every decoded pixel outside this patch, including the other fighter.
    if (touched) edits.set(name, await sharp(data, {raw:info}).webp({lossless:true, effort:6}).toBuffer());
  }
  return edits;
}
