import { loadAngledClipHead, drawAngledClipHead } from './angledClipHead.js';
import { paintClipBody } from './clipBody.js';
import { animationMediaUrl } from './animationCast.js';
export { selectedAnimationFace } from './animationCast.js';

function registered(frames, fps, name) {
  return { frames, fps, load:() => import(`./clipFaceTracks/${name}.json`),
    loadBody:() => import(`./clipFaceTracks/body-${name}.json`) };
}
const tracks = new Map([
  ['7f382d14aba50babfa33d7476d02962adcb1794b2464792c25952d0c368c464a', registered(126, 30, 'double-leg')],
  ['0cc24f30fffc1d684ca1e5f589836470a87cbf42351e9df9dcea81d9ef474330', registered(99, 30, 'leg-hook')],
  ['5e304e32efcb6233328bcfc32bbdd979bc3ed6574d83a72cbde38b347263e733', registered(321, 24, 'film-fighter')],
  ['74dcd4121fb6c7fe9e800d302cbf5c68748d8c6ed11c30a9babca598de1f9ed0', registered(321, 24, 'film-opponent')],
]);
const radians = degrees => degrees * Math.PI / 180;

export function clipFaceTrack(clip) {
  const track = tracks.get(clip?.sha256);
  return track && track.frames === clip.frames && track.fps === clip.fps ? track : null;
}

function angleDistance(a, b) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

function upright(view, image) {
  const [cx, cy, w, h] = view.skull;
  const tilt = radians(-view.roll);
  const cos = Math.cos(tilt), sin = Math.sin(tilt);
  const turn = ([x,y]) => [cos*(x-cx) - sin*(y-cy), sin*(x-cx) + cos*(y-cy)];
  const corners = [[0,0],[0,image.height],[image.width,0],[image.width,image.height]].map(turn);
  const left = Math.floor(Math.min(...corners.map(p => p[0])));
  const top = Math.floor(Math.min(...corners.map(p => p[1])));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(Math.max(...corners.map(p => p[0]))) - left;
  canvas.height = Math.ceil(Math.max(...corners.map(p => p[1]))) - top;
  const ctx = canvas.getContext('2d');
  ctx.translate(-left,-top);
  ctx.rotate(tilt);
  ctx.drawImage(image,-cx,-cy);
  return { image:canvas, left, top, w, h, yaw:view.yaw, eye:turn(view.eyes)[1], chin:turn(view.chin)[1] };
}

export async function loadClipFace(face, descriptor) {
  const [{default:angles},{default:track}] = await Promise.all([import('./athleteFaceAngles.json'),descriptor.load()]);
  const cache = new Map();
  function image(url) {
    if (!cache.has(url)) {
      const img = new Image();
      img.src = animationMediaUrl(url);
      cache.set(url, img.decode().then(() => img));
    }
    return cache.get(url);
  }
  async function plate(spec) {
    return spec ? { ...spec, image:await image(spec.src) } : null;
  }
  let angled = null;
  const angledReady = loadAngledClipHead(face,track).then(result => { angled = result; return result; });
  const [originals, cleanup, occlusion] = await Promise.all([
    Promise.all(angles.faces[face].views.map(async view => upright(view,await image(view.url)))),
    plate(track.cleanup), plate(track.occlusion),
  ]);
  const views = originals.flatMap(view => [{view,yaw:view.yaw,flip:false}, {view,yaw:-view.yaw,flip:true}]);
  return { views, cleanup, occlusion, track, angled, angledReady };
}

function drawPlate(ctx, plate, frame) {
  if (!plate) return;
  if (plate.cells) {
    const cell = plate.cells[frame];
    if (cell && cell[2] && cell[3]) {
      const [x,y,w,h,left,top] = cell;
      ctx.drawImage(plate.image,x,y,w,h,left,top,w,h);
    }
    return;
  }
  const origin = plate.origins[frame];
  if (!origin) return;
  const { tileWidth:w, tileHeight:h, columns } = plate;
  ctx.drawImage(plate.image, (frame % columns) * w, Math.floor(frame / columns) * h, w, h, origin[0], origin[1], w, h);
}

// Remove source-sized sleeves and hands from the head overlays wherever a
// chosen body moved those pixels. Only its newly fitted foreground covers
// the selected face. The same cutout keeps the native head-cleanup pass from
// restoring an unfitted garment below the face.
function drawFaceLayer(ctx, art, plate, frame, patches, foreground = false) {
  if (!plate || !patches.length) { drawPlate(ctx, plate, frame); return; }
  const native = plate.cells ? plate.cells[frame] : [
    0,0,plate.tileWidth,plate.tileHeight,...(plate.origins[frame] || [0,0])];
  const covers = foreground ? patches.map(p => p.foreground).filter(Boolean) : [];
  const areas = [native, ...covers.map(p => p.cell)].filter(cell => cell?.[2] && cell[3]);
  if (!areas.length) return;
  const left = Math.min(...areas.map(cell => cell[4])), top = Math.min(...areas.map(cell => cell[5]));
  const right = Math.max(...areas.map(cell => cell[4]+cell[2])), bottom = Math.max(...areas.map(cell => cell[5]+cell[3]));
  const changed = patches.filter(({cell:[,,w,h,x,y]}) => x < right && x+w > left && y < bottom && y+h > top);
  if (!changed.length) { drawPlate(ctx,plate,frame); return; }
  const w = right-left, h = bottom-top;
  const buffer = art.faceLayer ??= document.createElement('canvas');
  if (buffer.width < w) buffer.width = w;
  if (buffer.height < h) buffer.height = h;
  const layer = buffer.getContext('2d');
  layer.clearRect(0,0,w,h);
  layer.save();
  layer.translate(-left,-top);
  drawPlate(layer,plate,frame);
  layer.globalCompositeOperation = 'destination-out';
  paintClipBody(layer,changed);
  layer.globalCompositeOperation = 'source-over';
  paintClipBody(layer,covers);
  layer.restore();
  ctx.drawImage(buffer,0,0,w,h,left,top,w,h);
}

// During steep head tilts the eyes and chin move down inside the projected skull.
// Keep the crown and overlap at the collar registered to the source plate.
function drawHead(ctx, view, eyes, chin) {
  const {image,left,top,h} = view;
  const bottom = top + image.height;
  if (!Number.isFinite(eyes) || !Number.isFinite(chin) || view.eye <= top || view.chin <= view.eye || view.chin >= bottom) {
    ctx.drawImage(image,left,top);
    return;
  }
  const eyeY = (Math.min(eyes,.73)-.5)*h, chinY = (chin-.5)*h;
  if (chinY <= eyeY) { ctx.drawImage(image,left,top); return; }
  const from = [top,view.eye,view.chin,bottom];
  const to = [top,eyeY,chinY,chinY + bottom-view.chin];
  for (let i=0;i<3;i++) {
    ctx.drawImage(image,0,from[i]-top,image.width,from[i+1]-from[i],left,to[i],image.width,to[i+1]-to[i]);
  }
}

export function paintClipFace(ctx, art, frame, patches = []) {
  const {track} = art;
  const [cx, cy, width, height, roll, yaw, opacity] = track.poses[frame];
  if (!opacity || width <= 0 || height <= 0) return;
  drawFaceLayer(ctx, art, art.cleanup, frame, patches);
  function drawFlat(target) {
    const score = candidate => angleDistance(candidate.yaw,yaw) + (candidate.flip ? 8 : 0);
    const {view,flip} = art.views.reduce((best, candidate) => score(candidate) < score(best) ? candidate : best);
    target.save();
    target.globalAlpha = opacity;
    target.translate(cx, cy);
    target.rotate(radians(roll));
    target.scale((flip ? -1 : 1) * width/view.w, height/view.h);
    if (track.brightness) target.filter = 'brightness(' + track.brightness[frame] + ')';
    drawHead(target, view, track.eyeLine?.[frame], track.chinLine?.[frame]);
    target.restore();
  }
  if (!drawAngledClipHead(ctx, art.angled, track.poses[frame], track.pitch?.[frame], track.brightness?.[frame] ?? 1, drawFlat)) {
    drawFlat(ctx);
  }
  drawFaceLayer(ctx, art, art.occlusion, frame, patches, true);
}
