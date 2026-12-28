// Rebuild from the repo root with a fresh private capture directory and a
// built ArmbarWebEditor. The native renderer creates OUTPUT and OUTPUT/videos.
//   node unreal/ArmbarWeb/Tools/render_shaved_films.mjs OUTPUT [BUILT_PROJECT]
//   node tools/render_shaved_dojo.mjs OUTPUT/dojo
//   node tools/register_film_crowns.mjs
//   node tools/pack_film_crowns.mjs OUTPUT [slug ...]
// Only commit the manifest and referenced layers. The test checks for stale
// files from prior runs and catches any take or MP4 that needs a fresh bake.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { pairedStudies } from '../src/data/rotoEdge.js';
import assets from '../src/unreal/studyAssets.json' with { type:'json' };
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import { dojoSlugs } from './film_registration.mjs';

const sharp = loadSharp();
const [source, ...selected] = process.argv.slice(2);
assert.ok(source, 'Supply the private capture directory');
const folder = 'public/assets/film-crowns';
const manifest = 'src/unreal/filmCrowns.json';
const films = existsSync(manifest) ? JSON.parse(readFileSync(manifest)) : {};
mkdirSync(folder, { recursive:true });
const digest = bytes => createHash('sha256').update(bytes).digest('hex').slice(0,12);

// Compute the union of old and new silhouettes. A nearer head must keep
// its own hair when only the person behind it shaves.
function visible(tag, side) {
  return (tag & (5 << side)) || ((tag & (16 << side)) && !(tag & (5 << (1-side))));
}

const padding = 3;
function rectangles(mask, {frames, width, height}, side) {
  return Array.from({length:frames}, (_, f) => {
    let left = width, top = height, right = 0, bottom = 0;
    const end = mask.readUInt32LE(4*f+4);
    for (let i = mask.readUInt32LE(4*f); i < end; i += 7) {
      if (!visible(mask[i+6], side)) continue;
      const k = mask.readUInt32LE(i), x = k % width, y = Math.floor(k / width);
      left = Math.min(left, x); right = Math.max(right, x + mask.readUInt16LE(i+4));
      top = Math.min(top, y); bottom = Math.max(bottom, y+1);
    }
    if (!right) return null;
    const x = Math.max(0, left-padding), y = Math.max(0, top-padding);
    return { x, y, w:Math.min(width,right+padding)-x, h:Math.min(height,bottom+padding)-y };
  });
}

function sheet(rects) {
  const area = rects.reduce((sum, r) => sum + (r ? (r.w+2)*(r.h+2) : 0), 0);
  const width = area > 10_500_000 ? 4096 : area > 7_000_000 ? 3072 : 2048;
  let x = 0, y = 0, row = 0;
  for (const rect of rects.filter(Boolean).sort((a,b) => b.h - a.h)) {
    if (x + rect.w > width) { y += row; x = 0; row = 0; }
    rect.u = x; rect.v = y;
    x += rect.w + 2;
    row = Math.max(row, rect.h + 2);
  }
  const height = Math.max(1, y+row);
  assert.ok(height <= 4096);
  const pixels = Buffer.alloc(width*height*4);
  for (const r of rects) {
    if (!r) continue;
    for (let j = 0; j < r.h; j++) {
      r.tile.copy(pixels, ((r.v+j)*width + r.u)*4, j*r.w*4, (j+1)*r.w*4);
    }
    delete r.tile;
  }
  return { rects, width, height, pixels };
}

// Long hair also casts a shadow on the mat. Follow the connected change
// in illumination out from the hair, stopping at either player or fabric.
function shadow(rect, side, labels, rgb, film, width, height) {
  const {x,y,w,h} = rect;
  const margin = Math.ceil(Math.min(72, .5*Math.max(w,h)));
  const x0 = Math.max(0,x-margin), y0 = Math.max(0,y-margin);
  const x1 = Math.min(width,x+w+margin), y1 = Math.min(height,y+h+margin);
  const stride = x1-x0;
  const touched = new Uint8Array(stride*(y1-y0));
  const queue = new Int32Array(touched.length);
  let left = x, right = x+w, top = y, bottom = y+h, size = 0;
  for (let j = y; j < y+h; j++) {
    for (let i = x; i < x+w; i++) {
      const k = j*width+i;
      if (!(labels[k] & (1 << side))) continue;
      if (!(labels[k-1] & labels[k+1] & labels[k-width] & labels[k+width] & (1 << side))) queue[size++] = k;
    }
  }
  function visit(i,j) {
    if (i<x0 || i>=x1 || j<y0 || j>=y1) return;
    const k = j*width+i, idx = (j-y0)*stride+i-x0;
    if (labels[k] || touched[idx]) return;
    const p = 3*k;
    if (rgb[p+1] - film[p+1] < 10 || rgb[p+2] - film[p+2] < 8
        || rgb[p] > rgb[p+2]+3 || rgb[p+1] < rgb[p+2]*.55) return;
    touched[idx] = 1;
    queue[size++] = k;
    left = Math.min(left,i); right = Math.max(right,i+1);
    top = Math.min(top,j); bottom = Math.max(bottom,j+1);
  }
  for (let n = 0; n < size; n++) {
    const i = queue[n]%width, j = Math.floor(queue[n]/width);
    visit(i-1,j); visit(i+1,j); visit(i,j-1); visit(i,j+1);
  }
  Object.assign(rect, {x:left, y:top, w:right-left, h:bottom-top});
  const cut = new Uint8Array(rect.w*rect.h);
  for (let j = top; j < bottom; j++) {
    const start = (j-y0)*stride+left-x0;
    cut.set(touched.subarray(start,start+rect.w),(j-top)*rect.w);
  }
  return cut;
}

function stamp(rect, side, labels, rgb, film, width, height, native) {
  if (!rect) return;
  const cut = shadow(rect, side, labels, rgb, film, width, height);
  const {x,y,w,h} = rect;
  const tile = rect.tile = Buffer.alloc(w*h*4);
  // Two pixels of clean plate cover 4:2:0 hair fringes. Feather the
  // last pixel against the film, keeping the other head protected.
  for (let j = 0; j < h; j++) {
    const start = (y+j)*width+x;
    for (let i = 0; i < w;) {
      if (!visible(labels[start+i], side)) { i++; continue; }
      const left = Math.max(i-padding,0);
      while (++i < w && visible(labels[start+i], side)) { /* same silhouette */ }
      const right = Math.min(i+padding,w);
      for (let t = Math.max(j-padding,0); t <= Math.min(j+padding,h-1); t++) {
        cut.fill(1,t*w+left,t*w+right);
      }
    }
  }
  for (let j = 0; j < h; j++) {
    let p = j*w*4;
    for (let i = 0; i < w; i++, p += 4) {
      if (!cut[j*w+i]) continue;
      const k = (y+j)*width+x+i, tag = labels[k];
      if ((tag & (5 << (1-side))) && !(tag & (5 << side))) continue;
      const edge = !i || i+1===w || !j || j+1===h || !cut[j*w+i-1] || !cut[j*w+i+1]
        || !cut[j*w+i-w] || !cut[j*w+i+w];
      const role = (tag & 0x50) ? 0 : (tag & 0xa0) ? 1 : 2;
      // Match the native film's slightly darker blue mat after YUV conversion.
      const mat = native && role === 2 && rgb[k*3] + 15 < rgb[k*3+2] && rgb[k*3+1] > .6*rgb[k*3+2];
      tile[p] = mat ? Math.max(0,rgb[k*3]-4) : rgb[k*3];
      tile[p+1] = mat ? Math.max(0,rgb[k*3+1]-3) : rgb[k*3+1];
      tile[p+2] = mat ? rgb[k*3+2]-2 : rgb[k*3+2];
      tile[p+3] = 255 - 48*role - (edge ? 24 : 0);
    }
  }
}

async function pack(name, movie, take, native) {
  const { frames, width, height, fps } = take;
  assert.deepEqual([width, height, fps], [1280, 720, 24]);
  const mask = gunzipSync(readFileSync('tmp/film-crowns/' + name + '.gz'));
  assert.equal(mask.readUInt32LE(0), (frames+1)*4);
  assert.equal(mask.readUInt32LE(frames*4), mask.length);
  const layers = [0,1].map(side => rectangles(mask, take, side));
  const rgb = Buffer.alloc(width*height*6), labels = Buffer.alloc(width*height);
  const film = rgb.subarray(width*height*3);
  // Pair by frame number. The capture and MP4 use different timestamp units.
  const proc = spawn('ffmpeg', ['-nostdin','-loglevel','error','-i',movie,'-i','public/assets/unreal-studies/'+name+'.mp4',
    '-filter_complex','[0:v]settb=1/24,setpts=N,format=rgb24[a];[1:v]settb=1/24,setpts=N,format=rgb24[b];[a][b]vstack=inputs=2:shortest=1',
    '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','-'],
    { windowsHide:true, stdio:['ignore','pipe','inherit'] });
  const done = new Promise((resolve,reject) => { proc.on('error',reject); proc.on('close',resolve); });
  let frame = 0, offset = 0;
  for await (const chunk of proc.stdout) {
    for (let cursor = 0; cursor < chunk.length;) {
      const count = chunk.copy(rgb, offset, cursor);
      cursor += count;
      offset += count;
      if (offset < rgb.length) continue;
      offset = 0;
      assert.ok(frame < frames, name + ' has extra frames');
      labels.fill(0);
      for (let i = mask.readUInt32LE(frame*4); i < mask.readUInt32LE(frame*4+4); i += 7) {
        const k = mask.readUInt32LE(i);
        labels.fill(mask[i+6], k, k+mask.readUInt16LE(i+4));
      }
      layers.forEach((rects, side) => stamp(rects[frame], side, labels, rgb, film, width, height, native));
      frame++;
    }
  }
  assert.deepEqual([await done,frame,offset], [0,frames,0], name);
  return Promise.all(layers.map(sheet).map(async ({width,height,rects,pixels}) => {
    const table = Buffer.alloc(frames*12);
    rects.forEach((r,f) => {
      if (r) [r.x,r.y,r.w,r.h,r.u,r.v].forEach((n,i) => table.writeUInt16LE(n, f*12+i*2));
    });
    const image = await sharp(pixels, {raw:{width,height,channels:4}})
      .webp({quality:88, alphaQuality:100, effort:4, smartSubsample:true}).toBuffer();
    const bytes = Buffer.concat([table,image]);
    const id = digest(bytes);
    writeFileSync(join(folder,name+'-'+id+'.bin'), bytes);
    return id;
  }));
}

for (const {slug,takes} of pairedStudies) {
  if (selected.length && !selected.includes(slug)) continue;
  for (const take of takes) {
    const name = slug+'-'+take.performerSide;
    const movie = join(source, dojoSlugs.has(slug) ? 'dojo' : 'videos', name+'.mkv');
    const layers = await pack(name, movie, take, !dojoSlugs.has(slug));
    const video = digest(readFileSync('public/assets/unreal-studies/'+name+'.mp4'));
    films[name] = { take:assets['take-'+slug], video, layers };
    writeFileSync(manifest, JSON.stringify(Object.fromEntries(Object.entries(films).sort()), null, 2)+'\n');
    console.log(name, ...layers);
  }
}
