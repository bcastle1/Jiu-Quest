import { makeCanvas } from './stanceCanvas.js';
import { createStancePlayback } from './stancePlayback.js';

function readPixels(image, width = image.width, height = image.height) {
  const canvas = makeCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

// Devices without WebGL still sample the same native motion field. Cache the
// pixel-to-grid registration once per camera and retain the room between frames.
function softwarePlayback(canvas, shot, surface, room, grid) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d', { alpha: Boolean(shot.singleRole) });
  const [left, top, rawWidth, rawHeight] = shot.crop;
  const sx = width / 2560, sy = height / 1440;
  const x0 = Math.max(0, Math.ceil(left*sx - .5));
  const y0 = Math.max(0, Math.ceil(top*sy - .5));
  const x1 = Math.min(width, Math.ceil((left+rawWidth)*sx - .5));
  const y1 = Math.min(height, Math.ceil((top+rawHeight)*sy - .5));
  const { gridWidth, gridHeight, columns, scale } = shot.motion;
  const source = readPixels(surface);
  const out = new ImageData(new Uint8ClampedArray(room.data), width, height);
  const axes = (start, end, edge, span, size, count) =>
    Array.from({ length: end-start }, (_, k) => {
      const t = Math.min(1, Math.max(0, (start+k+.5-edge)/span));
      const g = t*(count-1), index = Math.min(Math.floor(g), count-2);
      return { pixel: t*size-.5, index, frac: g-index };
    });
  const xs = axes(x0,x1,left*sx,rawWidth*sx,source.width,gridWidth);
  const ys = axes(y0,y1,top*sy,rawHeight*sy,source.height,gridHeight);
  const s = source.data, g = grid.data, d = out.data, b = room.data;
  return {
    draw(frame) {
      const tileX = frame%columns*gridWidth, tileY = Math.floor(frame/columns)*gridHeight;
      for (let y=y0; y<y1; y++) {
        const row = ys[y-y0], rowStart = (tileY+row.index)*grid.width+tileX;
        const wy = row.frac;
        let dst = (y*width+x0)*4;
        for (let x=x0; x<x1; x++,dst+=4) {
          const col = xs[x-x0], wx = col.frac;
          const a = (rowStart+col.index)*4, c = a+grid.width*4;
          const w00 = (1-wx)*(1-wy), w10 = wx*(1-wy), w01 = (1-wx)*wy, w11 = wx*wy;
          const dx = (g[a]*w00+g[a+4]*w10+g[c]*w01+g[c+4]*w11-128)*scale;
          const dy = (g[a+1]*w00+g[a+5]*w10+g[c+1]*w01+g[c+5]*w11-128)*scale;
          const u = Math.min(source.width-1, Math.max(0, Math.round(col.pixel+dx)));
          const v = Math.min(source.height-1, Math.max(0, Math.round(row.pixel+dy)));
          const p = (v*source.width+u)*4, alpha = s[p+3]/255;
          if (shot.singleRole) {
            for (let k=0; k<4; k++) d[dst+k] = s[p+k];
          } else {
            for (let k=0; k<3; k++) d[dst+k] = s[p+k]*alpha + b[dst+k]*(1-alpha);
          }
        }
      }
      ctx.putImageData(out,0,0);
    },
    destroy() {},
  };
}

function softwareSequence(canvas, shot, sources) {
  canvas.width = 720;
  canvas.height = 405;
  const grid = readPixels(sources.atlas);
  let currentRoom = sources.background;
  let room = readPixels(currentRoom, canvas.width, canvas.height);
  let active, sampler;
  return {
    draw(frame) {
      const pose = sources.poses.findLast(item => item.startFrame <= frame);
      if (pose !== active) {
        active = pose;
        const backdrop = pose.background ?? sources.background;
        if (backdrop !== currentRoom) {
          room = readPixels(backdrop, canvas.width, canvas.height);
          currentRoom = backdrop;
        }
        sampler = softwarePlayback(canvas, { ...shot, crop: pose.crop }, pose.surface, room, grid);
      }
      sampler.draw(frame);
    },
    destroy() { sampler = null; },
  };
}

export function installStancePlayer(canvas, shot, sources) {
  const target = makeCanvas(1280, 720);
  let hardware;
  try { hardware = createStancePlayback(target, shot, sources); }
  catch { /* A low texture limit can still use the software sampler. */ }
  if (!hardware) return softwareSequence(canvas, shot, sources);
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext('2d', { alpha: Boolean(shot.singleRole) });
  if (shot.singleRole) ctx.globalCompositeOperation = 'copy';
  let software;
  return {
    draw(frame) {
      if (!software && hardware.lost()) software = softwareSequence(canvas, shot, sources);
      if (software) software.draw(frame);
      else {
        hardware.draw(frame);
        ctx.drawImage(target, 0, 0);
      }
    },
    destroy() {
      software?.destroy();
      hardware.destroy();
    },
  };
}
