import { Color, SRGBColorSpace } from 'three';

// Same diffuse midtone as library_heads.py. GLTFLoader and Three do the
// lighting in linear space. The 3D study and saved swatches use sRGB bytes.
export function midtone(value) {
  const c = new Color(value).convertLinearToSRGB();
  return c.setRGB(c.r * .84, c.g * .795, c.b * .84, SRGBColorSpace);
}

// Apply after the normal maps. Both players supply head-local metres and
// the same diffuse reference for the portrait and its moving torso.
export const neckShading = `
      vec3 p = (headFromView * vec4(-vViewPosition, 1.0)).xyz;
      float front = smoothstep(.005, .05, p.z);
      float joint = vNeck * smoothstep(-.003, .036, -p.y)
                  * (1. - smoothstep(.084, .115, -p.y))
                  * (1. - smoothstep(.046, .080, p.z))
                  * (1. - smoothstep(.065, .087, length(p.xz)));
      if (joint > 0.) {
        vec3 radial = vec3(p.x, -.0052 - .0145 * front, p.z + .0048);
        // The front and back surfaces can be at different depths on
        // the same viewing ray. Sample one rounded profile across that
        // ray, fading to the local normal when looking along the neck.
        vec3 view = normalize(mat3(headFromView) * vViewPosition);
        vec2 ray = view.xz / max(.01, length(view.xz));
        vec2 across = radial.xz - ray * dot(ray, radial.xz);
        float depth = .052 / (1. + .65 * dot(across, across) / (.052 * .052));
        radial.xz = mix(radial.xz, across + ray * depth, .9 * smoothstep(.25, .7, length(view.xz)));
        vec3 neckNormal = normalize(transpose(mat3(headFromView)) * radial);
        normal = normalize(mix(normal, neckNormal, joint));
        roughnessFactor = mix(roughnessFactor, .86, joint);
        diffuseColor.rgb = mix(diffuseColor.rgb, neckTone * (.9 - .08 * front), joint);
        // Keep the underside of the jaw legible across the blended skin.
        float underJaw = smoothstep(.047, .074, -p.y + .20 * abs(p.x));
        diffuseColor.rgb *= 1. - .34 * joint * front * underJaw;
      }`;
