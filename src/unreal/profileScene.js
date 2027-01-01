import {
  CanvasTexture, DirectionalLight, HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  PCFShadowMap, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, SRGBColorSpace,
  TextureLoader, Vector3, WebGLRenderer,
} from 'three';
import { loadProfileGeometry } from './studyPlayer.js';
import { fitProfilePose, profileFoot } from './profilePose.js';
import { UNREAL_ATHLETE_FLOOR } from './athleteFloor.js';

// Project the existing lit studio floor back onto the ground using the
// calibration in build_unreal_athlete_floor.mjs. Undo the two fixed foot
// shadows so the real feet can move without leaving dark marks behind.
function studioMat(map) {
  map.colorSpace = SRGBColorSpace;
  const material = new ShaderMaterial({
    uniforms: { tatami: { value: map } },
    vertexShader: `
      varying vec2 ground;
      void main() {
        ground = position.xz * .01;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 ground;
      uniform sampler2D tatami;
      float shadow(vec2 point, vec2 extent) {
        vec2 delta = point / extent;
        return exp(-.5 * dot(delta, delta));
      }
      void main() {
        vec2 p = vec2(ground.x, 3.94 - ground.y);
        float depth = max(p.y, 3.50);
        vec2 uv = vec2(.5, 1151. / 740.) + (3661. / depth) * vec2(p.x / 2600., -1.1 / 740.);
        vec3 rgb = texture2D(tatami, uv).rgb;
        rgb /= 1. - .85 * shadow(p - vec2(.165, 3.77), vec2(.085, .16));
        rgb /= 1. - .82 * shadow(p - vec2(-.265, 4.03), vec2(.14, .07));
        gl_FragColor = vec4(rgb, 1.);
        #include <colorspace_fragment>
      }`,
  });
  const mat = new Mesh(new PlaneGeometry(720, 1250).rotateX(-Math.PI / 2), material);
  mat.position.y = -2.9;
  return mat;
}

// Feathered contact shadows sit on the same plane as the feet.
function footShadows(scene) {
  const image = document.createElement('canvas');
  image.width = image.height = 64;
  const context = image.getContext('2d');
  const ink = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  ink.addColorStop(0, '#000e');
  ink.addColorStop(.52, '#0009');
  ink.addColorStop(1, '#0000');
  context.fillStyle = ink;
  context.fillRect(0, 0, 64, 64);
  const map = new CanvasTexture(image);
  const geometry = new PlaneGeometry(27, 52).rotateX(-Math.PI / 2);
  const material = new MeshBasicMaterial({ map, transparent: true, depthWrite: false });
  for (const side of [-1, 1]) {
    const { x, z, yaw } = profileFoot(side);
    const shadow = new Mesh(geometry, material);
    shadow.rotation.y = yaw;
    shadow.position.set(x, -2.8, z);
    shadow.translateZ(7);
    scene.add(shadow);
  }
  return () => { geometry.dispose(); material.dispose(); map.dispose(); };
}

function applyPortrait(material, source) {
  if (!source) return;
  const crop = document.createElement('canvas');
  crop.width = 256;
  crop.height = 288;
  crop.getContext('2d').drawImage(source, -300, 0);
  const map = new CanvasTexture(crop);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  material.onBeforeCompile = shader => {
    shader.uniforms.headPhoto = { value: map };
    shader.vertexShader = 'attribute vec3 portrait; varying vec3 vPortrait;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vPortrait = portrait;');
    shader.fragmentShader = 'uniform sampler2D headPhoto; varying vec3 vPortrait;\n' +
      shader.fragmentShader.replace('#include <opaque_fragment>', `
        if (vPortrait.z > 0.) {
          vec3 detail = texture2D(headPhoto, vPortrait.xy, -.85).rgb;
          outgoingLight = mix(outgoingLight, detail, .99 * vPortrait.z);
        } else if (vPortrait.z < 0.) {
          // Vary thread thickness across the cloth and filter the weave
          // as the stitch spacing approaches one screen pixel.
          vec2 thread = vPortrait.xy * vec2(19., 24.);
          vec2 relief = cos(thread + .4 * sin(thread.yx * .18))
            * (1. - smoothstep(vec2(1.5), vec2(4.), fwidth(thread)));
          float twill = sin(thread.x * .29 + .3 * cos(thread.y * .13)) * cos(thread.y * .07);
          float weave = 1. + .065 * relief.x + .05 * relief.y + .036 * twill;
          outgoingLight *= vec3(.93, .97, 1.04) * weave;
        }
        #include <opaque_fragment>`);
  };
  material.addEventListener('dispose', () => map.dispose());
}

// Use the crown and the soles to frame the fighter, including the nearer
// toes as they swing toward the camera. Zoom stays anchored at the head.
function frameFighter(camera, geometry) {
  const bounds = [];
  const { position } = geometry.attributes;
  for (let i = 0; i < position.count; i += 4) {
    const y = position.getY(i);
    if (y < 4 || y > 168) bounds.push(new Vector3().fromBufferAttribute(position, i));
  }
  const sample = new Vector3();
  return zoom => {
    camera.clearViewOffset();
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    let top = -Infinity, bottom = Infinity;
    for (const point of bounds) {
      const { y } = sample.copy(point).project(camera);
      top = Math.max(top, y);
      bottom = Math.min(bottom, y);
    }
    const fit = Math.min(1.9 / (top - bottom), 2 * camera.aspect);
    camera.zoom = fit * zoom;
    const offset = top * camera.zoom - .95;
    camera.setViewOffset(camera.aspect, 1, 0, -offset / 2, camera.aspect, 1);
  };
}

export async function profileScene(canvas, look, signal, artwork) {
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true, powerPreference: 'low-power' });
  if (!context || context.isContextLost()) throw new Error('3D unavailable');
  const [{ geometry, blocks }, source, floor] = await Promise.all([
    loadProfileGeometry(look, signal), artwork().catch(() => null),
    new TextureLoader().loadAsync(UNREAL_ATHLETE_FLOOR.picture.url).catch(() => null),
  ]);
  signal.throwIfAborted();
  if (context.isContextLost()) throw new Error('3D context lost');
  fitProfilePose(geometry, blocks, look.split('.')[0]);
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const scene = new Scene();
  const mat = floor && studioMat(floor);
  if (mat) scene.add(mat);
  const camera = new PerspectiveCamera(29, 1, 5, 800);
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  applyPortrait(material, source);
  const fit = frameFighter(camera, geometry);
  const model = new Mesh(geometry, material);
  model.castShadow = model.receiveShadow = true;
  const key = new DirectionalLight(0xfff9ee, 2.3);
  key.position.set(120, 265, 205);
  key.target.position.set(0, 90, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -65, right: 65, top: 105, bottom: -105, near: 50, far: 500 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -.0003;
  key.shadow.normalBias = .21;
  const rim = new DirectionalLight(0xffebce, 1.55);
  rim.position.set(-135, 145, -160);
  scene.add(model, new HemisphereLight(0xe4edff, 0xbabcc8, 1.65), key, key.target, rim);
  const disposeShadows = footShadows(scene);

  let view, frame;
  function render() {
    frame = null;
    if (!view || signal.aborted) return;
    const { yaw, tilt, zoom } = view;
    const height = 88 + 86 * (1 - 1 / zoom);
    const distance = 385 * Math.max(1, .49 / camera.aspect);
    camera.position.set(-Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt));
    camera.position.multiplyScalar(distance);
    camera.position.y += height;
    camera.lookAt(0, height, 0);
    if (mat) mat.rotation.y = -yaw;
    fit(zoom);
    renderer.render(scene, camera);
  }
  function resize() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    renderer.setSize(width, height, false);
    render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    geometry.dispose();
    material.dispose();
    key.shadow.dispose();
    mat?.geometry.dispose();
    mat?.material.dispose();
    floor?.dispose();
    disposeShadows();
    renderer.dispose();
  }, { once: true });
  resize();
  return next => {
    const first = !view;
    view = next;
    if (first) render();
    else frame ??= requestAnimationFrame(render);
  };
}
