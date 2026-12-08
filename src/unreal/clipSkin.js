import { animationMediaUrl } from './animationCast.js';
import { tintSkinPixels } from './athleteSkin.js';

const scale = 4;
const columns = 8;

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
  let lastFrame, rows, bounds;
  function prepare(frame) {
    reader.drawImage(image, frame % columns * w, Math.floor(frame / columns) * h, w, h, 0, 0, w, h);
    const pixels = reader.getImageData(0, 0, w, h).data;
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
        tintSkinPixels(region.data,curve,start,start+(endX-startX)*4);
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
