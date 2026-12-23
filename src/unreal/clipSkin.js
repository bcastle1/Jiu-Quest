import { animationMediaUrl, animationSkinTone } from './animationCast.js';
import { skinToneTransform, studioSkinTone, tintSkinPixels } from './athleteSkin.js';

const scale = 4;
const columns = 8;

// The two filmed athletes already have different studio complexions.
// When darkening a film, split the adjustment between the 3D player's
// pigment gain and the photographic curve. This retains lit detail
// without leaving the hands and neck disproportionately bright.
export function studySkinTransform(face, tone) {
  const base = animationSkinTone(face);
  const selected = studioSkinTone(tone);
  if (!base || !selected) return null;
  const curves = skinToneTransform({ athleteFace: face, athleteSkinTone: tone });
  return [1, 3, 5].map((offset, k) => {
    const source = parseInt(base.slice(offset, offset + 2), 16);
    const target = parseInt(selected.slice(offset, offset + 2), 16);
    const gain = target / source;
    if (gain >= 1) return curves[k];
    return Uint8ClampedArray.from(curves[k], (photo, value) => (value * gain + photo) / 2);
  });
}

function smooth(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

// Interpolate the two ownership labels only where opponents touch. The
// 4-pixel blocks include collar and hair edges, so use full-resolution
// skin chroma for coverage and never interpolate across unmarked fabric.
export function tintStudyRow(data, start, x, end, y, mask, width, curves) {
  const v = (y + .5) / scale - .5;
  const top = Math.floor(v), fy = v - top;
  const bottom = Math.min(mask.length / (4 * width) - 1, top + 1);
  const a = Math.max(0, top) * width, b = bottom * width;
  for (let i = start; x < end; x++, i += 4) {
    const red = data[i], green = data[i + 1], blue = data[i + 2];
    if (!data[i + 3] || red <= green || green + 3 < blue || red < 54) continue;
    // Video chroma subsampling gives the white collar a faint warm edge.
    // Fade out near neutral cloth, brown hair and reflected highlights.
    const warmth = Math.min(red - blue, 1.8 * (red - green)) / red;
    const coverage = smooth((warmth - .04) / .25) * smooth((red - 54) / 48) * smooth((205 - blue) / 50);
    if (!coverage) continue;
    const u = (x + .5) / scale - .5;
    const col = Math.floor(u), fx = u - col;
    const left = Math.max(0, col), right = Math.min(width - 1, col + 1);
    const tl = mask[(a + left) * 4], tr = mask[(a + right) * 4];
    const bl = mask[(b + left) * 4], br = mask[(b + right) * 4];
    const white = ((tl === 85) * (1 - fx) + (tr === 85) * fx) * (1 - fy)
      + ((bl === 85) * (1 - fx) + (br === 85) * fx) * fy;
    const navy = ((tl === 170) * (1 - fx) + (tr === 170) * fx) * (1 - fy)
      + ((bl === 170) * (1 - fx) + (br === 170) * fx) * fy;
    if (!white && !navy) continue;
    const mix = smooth(navy / (white + navy));
    for (let c = 0; c < 3; c++) {
      const value = data[i + c];
      const player = curves[0]?.[c][value] ?? value;
      const rival = curves[1]?.[c][value] ?? value;
      data[i + c] = value + (player + mix * (rival - player) - value) * coverage;
    }
  }
}

// The low-resolution indexed matte identifies the owner. Pigment is evaluated
// on the final full-resolution pixels, including cuffs crossing a face.
export async function loadClipSkin(track, clip, transforms) {
  if (!transforms.some(Boolean)) return null;
  const image = new Image();
  image.src = animationMediaUrl('/assets/clip-face-tracks/skin-' + track.name + '.png');
  await image.decode();
  const w = clip.width / scale, h = clip.height / scale;
  const surface = document.createElement('canvas');
  surface.width = w;
  surface.height = h;
  const reader = surface.getContext('2d', { willReadFrequently: true });
  let lastFrame, rows, bounds, mask;
  function prepare(frame) {
    reader.drawImage(image, frame % columns * w, Math.floor(frame / columns) * h, w, h, 0, 0, w, h);
    const pixels = reader.getImageData(0, 0, w, h).data;
    if (clip.skinTrack) mask = pixels;
    rows = [];
    let left = w, right = 0, top = h, bottom = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w;) {
        const first = x, role = pixels[4 * (y * w + x)];
        while (++x < w && pixels[4 * (y * w + x)] === role) { /* same owner */ }
        const curve = transforms[role / 85 - 1];
        if (!curve) continue;
        rows.push([y * scale, first * scale, x * scale, curve]);
        left = Math.min(left,first); right = Math.max(right,x);
        top = Math.min(top,y); bottom = y+1;
      }
    }
    bounds = [left*scale, top*scale, (right-left)*scale, (bottom-top)*scale];
    lastFrame = frame;
  }
  return function paint(ctx, frame, originX=0, originY=0) {
    if (frame !== lastFrame) prepare(frame);
    if (!rows.length) return;
    const x=Math.max(bounds[0],originX), y=Math.max(bounds[1],originY);
    const width=Math.min(bounds[0]+bounds[2],originX+ctx.canvas.width)-x;
    const height=Math.min(bounds[1]+bounds[3],originY+ctx.canvas.height)-y;
    if (width<=0 || height<=0) return;
    const region = ctx.getImageData(x-originX,y-originY,width,height);
    for (const [row,left,right,curve] of rows) {
      const startX=Math.max(left,x), endX=Math.min(right,x+width);
      if (endX<=startX) continue;
      for (let line=Math.max(row,y); line<Math.min(row+scale,y+height); line++) {
        const start=((line-y)*width+startX-x)*4;
        if (mask) tintStudyRow(region.data, start, startX, endX, line, mask, w, transforms);
        else tintSkinPixels(region.data,curve,start,start+(endX-startX)*4);
      }
    }
    ctx.putImageData(region,x-originX,y-originY);
  };
}

// Native face tiles carry their own anatomy. Recolor them before the video's
// occluding hands and clothing are restored, independently of the source face.
export function tintClipHead(image, curve) {
  if (!curve) return image;
  const canvas=document.createElement('canvas');
  canvas.width=image.width; canvas.height=image.height;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
  tintSkinPixels(pixels.data,curve);
  ctx.putImageData(pixels,0,0);
  return canvas;
}
