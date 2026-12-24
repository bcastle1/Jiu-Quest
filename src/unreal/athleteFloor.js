// The mat under the Unreal athlete on his stage (the Fighter Creator and the
// rank path): the "Japanese Tatami Mats" surface the owner bought on Fab,
// rendered as the athlete's camera sees it by tools/build_unreal_athlete_floor.mjs.
//
// Two pictures, both scaled with the athlete and centred where he stands:
//   picture     the lit floor on black. The stage adds it to its black studio,
//               so it only adds light. It covers the lowest `heightShare` of
//               the athlete's height.
//   silhouette  the athlete's outline in his own 900 by 1760 picture. The floor
//               is cut out there, so the mat lies behind him in any gi.
//
// Only the rendered floor is published. The surface's own maps are not in this
// repository. Nothing here starts a stream or selects the combat renderer.
import floor from './athleteFloor.data.js';

export const UNREAL_ATHLETE_FLOOR = floor;

// The floor is cut out where the outline is: of the outline and a layer that
// covers the whole stage, the stage keeps what only one of them covers.
const CUT_OUT = `url(${floor.silhouette.url}), linear-gradient(#000, #000)`;

// What the stage's floor element carries inline; the rest is in UnrealAthlete.css.
export const UNREAL_ATHLETE_FLOOR_STYLE = Object.freeze({
  '--athlete-floor-share': floor.heightShare,
  backgroundImage: `url(${floor.picture.url})`,
  WebkitMaskImage: CUT_OUT,
  maskImage: CUT_OUT,
});

// The fitted legs uncover strips of tatami that the original cutout hides.
// Apply the same horizontal displacement to the silhouette's alpha. Add the
// exposed strips over the original cutout so its soft edges leave no outline.
async function trouserFloorStyle(silhouette, field) {
  const { width, height } = floor.silhouette;
  const top = height - floor.picture.height;
  const map = new Image();
  map.src = field;
  await map.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(map, 0, 0, width, height);
  const red = ctx.getImageData(0, top, width, height - top).data;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(silhouette, 0, 0);
  const alpha = ctx.getImageData(0, top, width, height - top).data;
  const exposed = ctx.createImageData(width, height - top);
  for (let i = 0; i < red.length; i += 4) {
    const shift = Math.round((red[i] / 255 - .5) * .08 * width);
    if (shift) exposed.data[i + 3] = 255 - alpha[i + 4 * shift + 3];
  }
  ctx.clearRect(0, 0, width, height);
  ctx.putImageData(exposed, 0, top);
  const maskImage = `url(${canvas.toDataURL()}), linear-gradient(#000, #000), url(${floor.silhouette.url})`;
  return {
    ...UNREAL_ATHLETE_FLOOR_STYLE, maskImage, WebkitMaskImage: maskImage,
    WebkitMaskComposite: 'source-over, xor', maskComposite: 'add, exclude',
  };
}

let fittedFloor;
export function fittedFloorStyle(silhouette, field) {
  // Every face shares one lower-leg cut. Keep the original mat as a fallback.
  return fittedFloor ??= trouserFloorStyle(silhouette, field).catch(() => UNREAL_ATHLETE_FLOOR_STYLE);
}
