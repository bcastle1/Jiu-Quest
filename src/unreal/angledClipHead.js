import { tintClipHead } from './clipSkin.js';
import { animationMediaUrl } from './animationCast.js';

const cache = new Map();
const degrees = Math.PI / 180;

function availablePitch(pitch) {
  if (!Number.isFinite(pitch)) return 0;
  const start = pitch < 0 ? 16 : 14;
  const full = pitch < 0 ? 30 : 26;
  const t = Math.max(0,Math.min(1,(Math.abs(pitch)-start)/(full-start)));
  return t*t*(3-2*t);
}

export async function loadAngledClipHead(face, track, facialHair, tone, curve) {
  if (!track?.pitch || !/^[a-z0-9-]+$/.test(face)) return null;
  const key = face + '/' + (facialHair || 'authored') + '/' + (tone || 'native');
  if (!cache.has(key)) {
    const folder = '/assets/unreal-athlete/film-head-angles/';
    const image = new Image();
    image.src = animationMediaUrl(folder + face + '.webp');
    const patch = facialHair && new Image();
    if (patch) patch.src = animationMediaUrl('/assets/unreal-athlete/facial-hair-angles/'+face+'/'+facialHair+'.webp');
    const request = Promise.all([
      fetch(animationMediaUrl(folder + face + '.json')).then(response => response.ok ? response.json() : null),
      image.decode(),
      patch && patch.decode().catch(() => null),
    ]).then(([layout]) => {
      if (!layout?.views?.length || image.width !== layout.columns * layout.tile) return null;
      let art = tintClipHead(image,curve);
      if (patch && patch.naturalWidth === image.naturalWidth && patch.naturalHeight === image.naturalHeight) {
        const skin = art;
        art = document.createElement('canvas');
        art.width = image.width; art.height = image.height;
        const ink = art.getContext('2d');
        ink.drawImage(skin,0,0);
        ink.drawImage(patch,0,0);
      }
      return { ...layout, image:art, surface:document.createElement('canvas') };
    }).catch(() => null);
    if (cache.size >= 4) cache.delete(cache.keys().next().value);
    cache.set(key,request);
  }
  return cache.get(key);
}

function neighboringViews(art,yaw,pitch) {
  // The atlas samples the released trajectories. Blending nearby samples avoids
  // a one-frame change of the facial silhouette at a sample boundary.
  const nearest = art.views.map((view,index) => ({
    view,index,distance:(view.yaw-yaw)**2 + (view.pitch-pitch)**2,
  })).sort((a,b) => a.distance-b.distance).slice(0,3);
  const total = nearest.reduce((sum,cell) => sum + 1/(.2+cell.distance)**2,0);
  return nearest.map(cell => ({ ...cell, weight:1/(.2+cell.distance)**2/total }));
}

function drawCell(ctx, art, cell, pose) {
  const [cx,cy,width,height,roll] = pose;
  const [x,y,w,h] = cell.view.skull;
  const tile = art.tile;
  const sx = cell.index % art.columns * tile;
  const sy = Math.floor(cell.index/art.columns) * tile;
  ctx.save();
  ctx.translate(cx,cy);
  ctx.rotate(roll*degrees);
  ctx.scale(width/w,height/h);
  ctx.drawImage(art.image,sx,sy,tile,tile,-x,-y,tile,tile);
  ctx.restore();
}

// Called between the source-head cleanup and foreground-occlusion passes.
// The optional callback draws the existing flat head into a canvas using the
// film's own coordinates. Alpha mixing occurs on a transparent local patch.
export function drawAngledClipHead(ctx, art, pose, pitch, brightness=1, drawFlat) {
  const mix = availablePitch(pitch);
  if (!art || !mix || !pose?.[6]) return false;
  const [cx,cy,w,h,,yaw,opacity] = pose;
  const radius = Math.ceil(Math.max(w,h)*1.45);
  const size = radius*2;
  const left = Math.floor(cx)-radius;
  const top = Math.floor(cy)-radius;
  const canvas = art.surface;
  if (canvas.width<size || canvas.height<size) {
    canvas.width=canvas.height=Math.ceil(size/64)*64;
  }
  const blend=canvas.getContext('2d');
  blend.imageSmoothingQuality='high';
  blend.clearRect(0,0,canvas.width,canvas.height);
  blend.save();
  blend.translate(-left,-top);
  if (drawFlat && mix<1) {
    drawFlat(blend);
    blend.save();
    blend.globalCompositeOperation='destination-in';
    blend.globalAlpha=1-mix;
    blend.fillStyle='#000';
    blend.fillRect(left,top,size,size);
    blend.restore();
  }
  blend.globalCompositeOperation='lighter';
  if (brightness!==1) blend.filter='brightness('+brightness+')';
  for (const cell of neighboringViews(art,yaw,pitch)) {
    blend.globalAlpha=opacity*(drawFlat ? mix : 1)*cell.weight;
    drawCell(blend,art,cell,pose);
  }
  blend.restore();
  ctx.drawImage(canvas,0,0,size,size,left,top,size,size);
  return true;
}
