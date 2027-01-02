import { BufferAttribute, CanvasTexture, SRGBColorSpace, Vector3 } from 'three';
import { portraitFeatures } from './portraitSkin.js';
import { studioLook } from './profileTake.js';

// Keep only the three finished camera cells per fighter between exchanges.
// The much larger source sheets and the WebGL texture belong to one scene.
const prepared = new Map();
async function loadHead(fighter, signal) {
  const key = JSON.stringify(fighter);
  if (prepared.has(key)) return prepared.get(key);
  const { profileHeadViews } = await import('./profileStudio.js');
  signal.throwIfAborted();
  const views = await profileHeadViews(fighter, studioLook(fighter), signal);
  if (prepared.size >= 4) prepared.delete(prepared.keys().next().value);
  prepared.set(key, views);
  return views;
}

// One missing camera pass must not replace either model with the fallback film.
export async function studyPortraits(profiles, signal) {
  if (!profiles || signal.aborted) return null;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 4000);
  signal.addEventListener('abort', cancel, { once: true });
  const expired = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(null), { once: true }));
  try {
    return await Promise.all(profiles.map(fighter =>
      Promise.race([loadHead(fighter, controller.signal).catch(() => null), expired])));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export function mapPortraits(geometry, blocks, views, material) {
  if (!views?.some(Boolean)) return;
  const atlas = document.createElement('canvas');
  atlas.width = 3 * 416;
  atlas.height = 2 * 448;
  const ctx = atlas.getContext('2d');
  if (!ctx) return;
  const roles = new Uint8Array(geometry.attributes.position.count);
  const landmarks = [new Vector3(), new Vector3()];
  let start = 0;
  for (const { name, actor, vertices } of blocks) {
    if (views[actor] && name.startsWith('face-')) {
      const { eyes, mouth } = portraitFeatures(name.slice(5));
      landmarks[actor].set(eyes, mouth, views[actor].crown);
      ctx.drawImage(views[actor].canvas, 0, actor * 448);
    }
    if (views[actor] && /^(face|beard|hair)-/.test(name)) {
      roles.fill(actor + (name.startsWith('hair-') ? 3 : 1), start, start + vertices);
    }
    start += vertices;
  }
  geometry.setAttribute('profileRole', new BufferAttribute(roles, 1));
  const map = new CanvasTexture(atlas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  material.addEventListener('dispose', () => map.dispose());
  return shader => {
    shader.uniforms.profileHeads = { value: map };
    shader.uniforms.profileLandmarks = { value: landmarks };
    shader.vertexShader = 'attribute float profileRole; varying vec4 vProfile;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        // Register before skinning. Leave the independently animated
        // eyeballs on their original material so they can track a rival.
        vProfile = vec4(position.x, position.z, 36. - position.y, skinIndex.x >= 130. ? 0. : profileRole);
      `);
    shader.fragmentShader = `
      varying vec4 vProfile;
      uniform sampler2D profileHeads;
      uniform vec3 profileLandmarks[2];
    ` + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      if (vProfile.w > .5) {
        bool groom = vProfile.w > 2.5;
        int actor = int(round(vProfile.w)) - (groom ? 3 : 1);
        vec3 marks = profileLandmarks[actor];
        float x = vProfile.x, h = vProfile.y, depth = vProfile.z;
        // The rig shares an eye line and lip height. Project the chosen
        // face's landmarks into the 260 x 280 profile camera at pitch 10.
        float eye = 112. + .62 * (marks.x - 135.);
        float y = h < 161.4 ? eye + (161.4 - h) * (marks.y - marks.x) * .62 / 7.25
                            : eye + (marks.z - eye) * (h - 161.4) / 15.;
        // Pull the crown slightly inside the photographed silhouette.
        // The hair cards extend beyond the photographed skull.
        float scale = groom ? .94 - .26 * smoothstep(169., 179., h) : 1.;
        if (groom) y = max(marks.z + 4., y);
        float v = 1. - .5 * (float(actor) + clamp(y / 280., .03, .97));
        float u = (132.7 + 5.75 * x * scale) / 780.;
        float side = (390. - 5.62 * (5.18 + .86 * (depth - 3.) * scale)) / 780.;
        vec4 front = texture2D(profileHeads, vec2(u, v), -.75);
        vec4 temple = texture2D(profileHeads, vec2(side, v), -.75);
        float wrap = smoothstep(4.6, 8.1, depth) * (1. - smoothstep(5.7, 7.6, abs(x)));
        vec4 photo = mix(temple, front, wrap);
        float weight = smoothstep(149., 152., h) * (1. - smoothstep(172., 176., h));
        weight *= mix(.58 * smoothstep(-4., 1., depth), 1., wrap);
        if (groom) {
          // The last camera on this sheet is 15 degrees off the back.
          float back = (650. - 5.5 * (.97 * x + .26 * depth) * scale) / 780.;
          vec4 rear = texture2D(profileHeads, vec2(back, v), -.75);
          photo = mix(rear, photo, smoothstep(-5., 2., depth));
          // The cut can overhang the forehead or ear. Limit spill from
          // brighter skin outside its silhouette and keep the 3D strands.
          photo.rgb = min(photo.rgb, diffuseColor.rgb * 2. + .005);
          weight = .68 * smoothstep(156., 167., h);
        } else {
          // Feather out the photographed lashes and iris around the
          // moving eyelids, retaining the portrait's brows and cheeks.
          vec2 socket = vec2((abs(x) - 3.3) / 1.9, (h - 161.4) / .97);
          weight *= smoothstep(.7, 1.58, length(socket));
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, photo.rgb, weight * smoothstep(.55, .98, photo.a));
      }
    `);
  };
}
