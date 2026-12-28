import { Color, Matrix4, SRGBColorSpace } from 'three';
import { midtone, neckShading } from '../unreal/neckShading.js';

// Each portrait is a different photograph. Measure the cheeks below the eyes
// once on load, using the same landmarks as the technique wardrobe baker.
function cheekColor(mesh, native) {
  const { position, uv } = mesh.geometry.attributes;
  const image = mesh.material.map?.image;
  if (!image) return midtone(native);
  const canvas = document.createElement('canvas');
  const size = 512;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return midtone(native);
  let pixels;
  try {
    ctx.drawImage(image, 0, 0, size, size);
    pixels = ctx.getImageData(0, 0, size, size).data;
  } catch {
    // A browser can block canvas readback while still allowing WebGL.
    return midtone(native);
  }
  const channels = [[], [], []];
  for (let i = 0; i < position.count; i++) {
    if (position.getZ(i) <= .078 || Math.abs(position.getX(i)) <= .021 ||
        position.getY(i) <= .003 || position.getY(i) >= .029) continue;
    const at = (Math.floor(uv.getY(i) * size) * size + Math.floor(uv.getX(i) * size)) * 4;
    channels.forEach((c, k) => c.push(pixels[at + k]));
  }
  const medians = channels.map(c => c.sort((a, b) => a - b)[c.length >> 1] / 255);
  if (!medians.every(c => c > 0)) return midtone(native);
  return new Color().setRGB(...medians, SRGBColorSpace);
}

// The upper and lower bodies use the same atlas with different original
// material factors. Replace those factors relative to its hand/foot midtone.
const bodyBase = new Color('#d9a285');
function tint(mesh, tone, base = bodyBase) {
  mesh.material.color.setRGB(tone.r / base.r, tone.g / base.g, tone.b / base.b);
}

// The portrait and torso have independent skin weights. Evaluate one
// oval cross section in the moving head's local space (metres). That gives
// overlapping fragments the same pigment, roughness and lighting direction.
// Exclude the hands and feet in bind space, even if a grip touches the jaw.
function blend(mesh, head, tone) {
  const local = new Matrix4();
  mesh.onBeforeRender = (_, __, camera) => local.copy(head.matrixWorld).invert().multiply(camera.matrixWorld);
  mesh.material.onBeforeCompile = shader => {
    shader.uniforms.headFromCamera = { value: local };
    shader.uniforms.neckTone = { value: tone };
    shader.vertexShader = 'varying float vNeck;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      #ifdef USE_SKINNING
        // Head-local portraits have a bind transform at skull height.
        vNeck = float(bindMatrix[3].y > 1.3 || (abs(position.x) < .15 && position.y > 1.3));
      #else
        vNeck = 1.;
      #endif`);
    const declarations = 'varying float vNeck;\nuniform mat4 headFromCamera;\nuniform vec3 neckTone;\n';
    shader.fragmentShader = declarations + shader.fragmentShader.replace('#include <normal_fragment_maps>', `
      #include <normal_fragment_maps>
      // Only photographic maps need this adjustment. The wardrobe's vertex
      // colors already carry the selected pigment and untinted eyes.
      #ifdef USE_MAP
      vec3 detail = diffuseColor.rgb / max(neckTone, vec3(.0001));
      float light = dot(detail, vec3(.55, .4, .05));
      detail = mix(vec3(light), detail, vec3(.78, .78, .4));
      detail.g = min(detail.g, detail.r + .08);
      detail.b = min(detail.b, min(detail.r + .09, detail.g + .44));
      diffuseColor.rgb = mix(diffuseColor.rgb, neckTone * min(detail, vec3(1.45)), vNeck);
      #endif

      // The opening extends the back of the portrait further into the gi.
      // Keep the shared lighting profile through that extra overlap.
      mat4 headFromView = headFromCamera;
      vec3 local = (headFromView * vec4(-vViewPosition, 1.)).xyz;
      float collar = smoothstep(.051, .100, -local.y);
      float nape = smoothstep(.003, .042, -local.y) * (1. - smoothstep(-.062, -.010, local.z));
      headFromView[3].xz -= local.xz * max(.24 * collar, .42 * nape);
      headFromView[3].y += .029 * collar;
      ${neckShading}`);
  };
}

export function blendOpeningSkin(model, reversed, white, blue, native, shaved = []) {
  const player = model.getObjectByName(reversed ? 'LowerBody' : 'UpperBody');
  const rival = model.getObjectByName(reversed ? 'UpperBody' : 'LowerBody');
  const tone = midtone(white);
  tint(player, tone);
  const rivalTone = midtone(blue);
  tint(rival, rivalTone);

  if (shaved[1]) {
    blend(shaved[1], shaved[1].parent, rivalTone);
    blend(rival, shaved[1].parent, rivalTone);
  }
  if (shaved[0]) {
    blend(shaved[0], shaved[0].parent, tone);
    blend(player, shaved[0].parent, tone);
    return;
  }

  const head = model.getObjectByName('SelectedFighterHead');
  // The eyes have a separate primitive sharing the face texture.
  const skin = head?.children.find(node => node.material?.name.startsWith('JQ_Cast_Skin_'));
  if (!skin) return;
  tint(skin, tone, cheekColor(skin, native));
  blend(skin, head, tone);
  blend(player, head, tone);
}
