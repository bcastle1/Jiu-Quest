import { animationMediaUrl } from './animationCast.js';

// Each sheet contains only the source-registered pixels changed by the selected
// body's fit. Keep the current and next sheets decoded while a film plays.
export async function loadClipBody(track, roles, notify) {
  if (!roles.length) return null;
  const { default: body } = await track.loadBody();
  const caches = roles.map(() => new Map());

  function resource(cache, src) {
    let record = cache.get(src);
    if (!record) {
      const img = new Image();
      img.src = animationMediaUrl(src);
      record = { settled:false, image:null };
      cache.set(src, record);
      img.decode().then(() => { record.image = img; }, () => {}).finally(() => {
        record.settled = true;
        if (cache.get(src) === record) notify();
      });
    }
    return record;
  }

  function forFrame(frame, poster = false) {
    let ready = true;
    const patches = [];
    for (const [index, role] of roles.entries()) {
      const sheets = body[role].sheets;
      const i = sheets.findLastIndex(sheet => sheet.firstFrame <= frame);
      const current = sheets[i];
      const customPoster = poster && body.poster?.[role];
      const cell = customPoster ? customPoster.cell : current?.cells[frame-current.firstFrame];
      if (!cell?.[2] || !cell[3]) continue;
      const src = customPoster ? customPoster.src : current.src;
      const cache = caches[index];
      const keep = new Set();
      function take(url) {
        keep.add(url);
        return resource(cache, url);
      }
      const record = take(src);
      const foregroundSheets = body[role].occlusion?.sheets;
      const mask = foregroundSheets?.findLast(sheet => sheet.firstFrame <= frame);
      const front = customPoster ? customPoster.occlusion?.cell : mask?.cells[frame-mask.firstFrame];
      const frontSource = front?.[2] && front[3] ? take(customPoster ? customPoster.occlusion.src : mask.src) : null;
      if (customPoster && sheets[0]) {
        // The Double Leg poster shows the middle of the take. Prime the actual
        // opening so Play can paint its first decoded frame immediately.
        take(sheets[0].src);
        if (foregroundSheets?.[0]?.firstFrame === 0) take(foregroundSheets[0].src);
      }
      const ahead = !customPoster && sheets[i+1];
      // Presentation callbacks can skip frames under load. Decode the next
      // sheet while this one is displayed instead of relying on a callback
      // within nine frames of the boundary. The cache still holds only the
      // current and upcoming sheets.
      if (ahead) {
        take(ahead.src);
        const nextFront = foregroundSheets?.find(sheet => sheet.firstFrame === ahead.firstFrame);
        if (nextFront) take(nextFront.src);
      }
      for (const cached of cache.keys()) {
        if (!keep.has(cached)) cache.delete(cached);
      }
      ready &&= record.settled && (!frontSource || frontSource.settled);
      if (record.image && (!frontSource || frontSource.image)) patches.push({ image:record.image, cell,
        foreground:frontSource?.image ? { image:frontSource.image, cell:front } : null });
    }
    return ready ? patches : null;
  }
  forFrame.posterFrame = body.posterFrame;
  return forFrame;
}

export function paintClipBody(ctx, patches) {
  for (const {image, cell:[x,y,w,h,left,top]} of patches) {
    ctx.drawImage(image,x,y,w,h,left,top,w,h);
  }
}
