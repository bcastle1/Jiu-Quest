import { classicStandingSprites } from '../arena/appearance.js';
import { parseGiColor } from '../arena/giPalette.js';
import { standingMediaUrl } from './standingMedia.js';

const folder = '/assets/unreal-positions/standing/classic';
const imageCache = new Map();
let layoutRequest;

export function standingSourceFighter(fighter) {
  if (fighter?.look === 'unreal') return fighter;
  return { ...fighter, look: 'unreal', athleteFace: 'original', athleteHair: 'shaved',
    athleteHairStyled: true, athleteHairColor: 'black', athleteBeard: 'none' };
}

function loadLayout() {
  if (!layoutRequest) layoutRequest = fetch(standingMediaUrl(folder + '/layout.json')).then(async response => {
    if (!response.ok) throw new Error('The standing appearance layout could not load.');
    const layout = await response.json();
    if (layout.maskVersion !== 1) throw new Error('The Classic standing masks require a matching layout.');
    return layout;
  }).catch(error => { layoutRequest = undefined; throw error; });
  return layoutRequest;
}

function loadImage(path) {
  if (!imageCache.has(path)) {
    const image = new Image();
    image.src = standingMediaUrl(path);
    imageCache.set(path, image.decode().then(() => image).catch(error => {
      imageCache.delete(path);
      throw error;
    }));
  }
  return imageCache.get(path);
}

function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

const exposedBodyMasks = new Map();

// The packed native skin pass is also registered to the Unreal athlete's
// exposed hands, feet and chest in these cameras. Exclude nearer sleeves.
export function standingExposedBody(camera, role) {
  const key = camera + '-' + role;
  if (!exposedBodyMasks.has(key)) {
    const pending = Promise.all([loadLayout(), loadImage(folder + '/' + key + '.webp')]).then(([layout, image]) => {
      const box = layout[camera][role].box;
      const canvas = surface(box[2], box[3]);
      const paint = canvas.getContext('2d', { willReadFrequently: true });
      paint.drawImage(image, 0, 0);
      const pixels = paint.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = Math.max(0, pixels.data[i]-128) * 255/127;
      paint.putImageData(pixels, 0, 0);
      return { canvas, box };
    });
    exposedBodyMasks.set(key, pending);
    pending.catch(() => exposedBodyMasks.delete(key));
  }
  return exposedBodyMasks.get(key);
}

// Map three authored landmarks to their projections from the frozen Unreal camera.
// Splitting the two bases keeps the true roll, yaw and facing of each head.
function mapTriangle(context, source, target) {
  const [[x,y],[u,v],[m,n]] = source;
  const [[X,Y],[U,V],[M,N]] = target;
  const det = (u-x)*(n-y) - (m-x)*(v-y);
  const a = ((U-X)*(n-y) - (M-X)*(v-y)) / det;
  const b = ((V-Y)*(n-y) - (N-Y)*(v-y)) / det;
  const c = ((u-x)*(M-X) - (m-x)*(U-X)) / det;
  const d = ((u-x)*(N-Y) - (m-x)*(V-Y)) / det;
  context.transform(a,b,c,d,X-a*x-c*y,Y-b*x-d*y);
}

function paintHair(context, hair, fit) {
  const { crown, skullWidth, facing, angle } = fit;
  const size = skullWidth / hair.skullWidth;
  context.save();
  context.translate(...crown);
  context.rotate(angle);
  context.scale(size * facing, size * fit.hairHeight);
  context.drawImage(hair.image, hair.crop[0]-hair.crown[0], hair.crop[1]-hair.crown[1]);
  context.restore();
}

// A skin matte also reaches the hands and toes. Limit groom composition and
// foreground reads to the transformed corners of the selected atlas sprite.
export function classicStandingHairBox(fit, hair) {
  const [x,y,w,h] = hair.crop;
  const [cx,cy] = fit.crown;
  const factor = fit.skullWidth / hair.skullWidth;
  const cos = Math.cos(fit.angle), sin = Math.sin(fit.angle);
  const corners = [[x,y],[x+w,y],[x,y+h],[x+w,y+h]].map(([u,v]) => {
    const dx = (u-hair.crown[0])*factor*fit.facing;
    const dy = (v-hair.crown[1])*factor*fit.hairHeight;
    return [cx+dx*cos-dy*sin,cy+dx*sin+dy*cos];
  });
  if (fit.view === 'rear') {
    const [sx,sy,wide,nape,napeX] = fit.rear;
    corners.push([Math.min(sx,napeX)-wide*.7,sy],[Math.max(sx,napeX)+wide*.7,sy+nape]);
  }
  const [left,top,width,height] = fit.box;
  const x0 = Math.max(left,Math.floor(Math.min(...corners.map(point => point[0])))-2);
  const x1 = Math.min(left+width,Math.ceil(Math.max(...corners.map(point => point[0])))+2);
  const y0 = Math.max(top,Math.floor(Math.min(...corners.map(point => point[1])))-2);
  const y1 = Math.min(top+height,Math.ceil(Math.max(...corners.map(point => point[1])))+2);
  return [x0,y0,x1-x0,y1-y0];
}

// The front camera looks over the lead's shoulder. Fill the frontal sprite's
// face opening with the strands behind the ear in the same cut's profile.
function paintRearScalp(context, fit, hair, skin) {
  const [left, top, width, height] = fit.box;
  const [x, y, skullWidth, nape, napeX] = fit.rear;
  const short = ['short fade', 'crew cut', 'wave cut'].includes(hair.name);
  const length = nape * (short ? .84 : 1);
  const halfWidth = skullWidth * (hair.name === 'mohawk' ? .20 : .68);
  const back = hair.rear, image = back.image;
  const source = image.getContext('2d').getImageData(0,0,image.width,image.height).data;
  const sourceX = back.crown[0]-back.crop[0], sourceY = back.crown[1]-back.crop[1];
  const mohawk = hair.name === 'mohawk';
  // The authored profile sprite contains the real strands and fade behind
  // the ear. Read its crown-to-nape strip to cover the opening at the back.
  const fromX = Math.max(0,Math.floor(sourceX - back.skullWidth*(mohawk ? .37 : .68)));
  const toX = Math.min(image.width,Math.ceil(sourceX + back.skullWidth*(mohawk ? .16 : -.05)));
  const fromY = Math.max(0,Math.floor(sourceY - back.skullWidth*(mohawk ? .64 : .14)));
  const toY = Math.min(image.height-1,Math.round(mohawk ? sourceY : back.ear[1]-back.crop[1]+back.skullWidth*.19));
  const cover = context.createImageData(width, height);
  const startY = Math.max(0, Math.floor(y-top)), endY = Math.min(height,Math.ceil(y-top+length));
  for (let py=startY; py<endY; py++) {
    const v = (py+top-y)/length;
    const sy = Math.round(fromY+v*(toY-fromY));
    const row=[];
    for (let sx=fromX;sx<toX;sx++) {
      const at=(sy*image.width+sx)*4;
      if (source[at+3]>=128) row.push(at);
    }
    if (row.length<3) continue;
    const centerX = x + ((napeX ?? x)-x)*v*.78;
    const reach = halfWidth*(1-.18*v);
    const startX = Math.max(0,Math.floor(centerX-left-reach)), endX = Math.min(width,Math.ceil(centerX-left+reach));
    for (let px=startX; px<endX; px++) {
      const i = (py*width+px)*4;
      if (!skin.data[i+1]) continue;
      const u = (px+left-centerX)/reach;
      const side = Math.min(1,Math.max(0,(1-Math.abs(u))*10));
      const end = Math.min(1,Math.max(0,(1-.18*u*u-v)*(short ? 3.4 : 8)));
      const blend = Math.min(1,Math.max(0,(v-.09)*4));
      const relative = Math.max(0,Math.min(1,(u+1)/2));
      const sourceAt = row[Math.round(relative*(row.length-1))];
      for (let c=0;c<3;c++) cover.data[i+c]=source[sourceAt+c];
      cover.data[i+3] = skin.data[i+1]*source[sourceAt+3]/255*side*end*blend;
    }
  }
  const texture = surface(width,height);
  texture.getContext('2d').putImageData(cover,0,0);
  context.drawImage(texture,0,0);
}

function hairLayer(fit, hair, skin) {
  const [left, top, width, height] = fit.box;
  const layer = surface(width, height), paint = layer.getContext('2d');
  paint.save();
  paint.translate(-left, -top);
  paintHair(paint, hair, fit);
  paint.restore();
  if (fit.view === 'rear') paintRearScalp(paint, fit, hair, skin);
  const occlusion = surface(width, height), clip = occlusion.getContext('2d');
  const excluded = clip.createImageData(width, height);
  for (let i = 0; i < skin.data.length; i += 4) excluded.data[i+3] = skin.data[i+2];
  clip.putImageData(excluded, 0, 0);
  paint.globalCompositeOperation = 'destination-out';
  paint.drawImage(occlusion, 0, 0);
  return layer;
}

// Named stances transfer the neutral head and hair separately from the body.
// Add this to the native bald head matte so a long cut or high bun survives.
export async function classicStandingGroom(camera, role, fighter) {
  if (fighter?.look === 'unreal' || fighter?.hairStyle === 'bald') return null;
  const layout = await loadLayout(), fit = layout[camera][role];
  const [{ hair }, matte] = await Promise.all([classicStandingSprites(fighter ?? {}, fit.view, false),
    loadImage(folder + '/' + camera + '-' + role + '.webp')]);
  const groom = { ...fit, box:classicStandingHairBox(fit,hair) };
  const [left, top, width, height] = groom.box;
  const sample = surface(width, height).getContext('2d', { willReadFrequently: true });
  sample.drawImage(matte,fit.box[0]-left,fit.box[1]-top);
  const cut = hairLayer(groom, hair, sample.getImageData(0, 0, width, height));
  return { image:cut, box:groom.box };
}

export async function classicStandingHeadMask(camera, role, fighter) {
  const groom = await classicStandingGroom(camera,role,fighter);
  if (!groom) return null;
  const layout = await loadLayout();
  const result = surface(layout.width,layout.height);
  result.getContext('2d').drawImage(groom.image,...groom.box);
  return result;
}

// Caller passes the fully composited frame-zero scene for this camera. The
// matte's red channel holds native skin shading, green marks visible facial
// features and blue marks foreground occluders. The top half of alpha encodes
// exposed skin coverage independently from a nearer sleeve or hand.
export async function applyClassicStanceLook(canvas, { camera, role, fighter }) {
  if (fighter?.look === 'unreal') return canvas;
  const actor = fighter ?? {};
  const layout = await loadLayout();
  const fit = layout[camera]?.[role];
  if (!fit) throw new Error('The Classic fighter is missing its standing camera registration.');
  const emblem = ['triangle','lion','wave','star','phoenix','mountain'].includes(actor.emblem) ? actor.emblem : null;
  const [{ face, hair }, matte, badge] = await Promise.all([
    classicStandingSprites(actor, fit.view), loadImage(folder + '/' + camera + '-' + role + '.webp'),
    emblem && fit.patch ? loadImage('/assets/emblems/' + emblem + '.png') : null,
  ]);
  const [left, top, width, height] = fit.box;
  const layer = surface(width, height);
  const paint = layer.getContext('2d', { willReadFrequently: true });
  paint.drawImage(matte, 0, 0);
  const skin = paint.getImageData(0, 0, width, height);
  const groom = hair && { ...fit, box:classicStandingHairBox(fit,hair) };
  const strands = groom && hairLayer(groom,hair,paint.getImageData(groom.box[0]-left,groom.box[1]-top,...groom.box.slice(2)));
  const faceMask = face && paint.createImageData(width, height);
  const color = parseGiColor(actor.skinTone, '#d99b71');
  for (let i = 0; i < skin.data.length; i += 4) {
    const shade = skin.data[i] / 218;
    if (faceMask) faceMask.data[i+3] = skin.data[i+1];
    skin.data[i+3] = Math.max(0,skin.data[i+3]-128)*255/127;
    for (let c = 0; c < 3; c++) skin.data[i+c] = color[c] * shade;
  }
  paint.putImageData(skin, 0, 0);
  if (face) {
    const features = surface(width, height), ctx = features.getContext('2d');
    ctx.translate(-left, -top);
    mapTriangle(ctx, face.points, fit.facePoints);
    ctx.drawImage(face.image, face.crop[0], face.crop[1]);
    ctx.resetTransform();
    const mask = surface(width, height);
    mask.getContext('2d').putImageData(faceMask, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0);
    paint.drawImage(features, 0, 0);
  }
  const result = canvas.getContext('2d');
  result.save();
  result.scale(canvas.width / layout.width, canvas.height / layout.height);
  result.drawImage(layer, left, top);
  if (strands) result.drawImage(strands,groom.box[0],groom.box[1]);
  if (badge) {
    const [x,y,w,h,angle] = fit.patch;
    result.translate(x,y); result.rotate(angle);
    result.drawImage(badge, -w/2, -h/2, w, h);
  }
  result.restore();
  return canvas;
}
