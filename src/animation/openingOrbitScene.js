import {
  AnimationMixer, Box3, Color, DirectionalLight, Fog, GridHelper, HemisphereLight,
  LoadingManager, LoopOnce, Mesh, MeshDepthMaterial, MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, RGBADepthPacking,
  PlaneGeometry, Scene, Vector3, WebGLRenderer,
} from 'three';
import { animationCastPath } from '../unreal/animationCast.js';
import { loadShavedHead } from '../unreal/studyPlayer.js';
import { dressOpeningBelt } from '../unreal/studyBelt.js';
import { openingFacialHair } from '../unity/castAppearance.js';
import { openingResources, openingTransfers } from './openingTransfers.js';
import { fitOpeningHair } from './openingHair.js';
import { wristContacts } from '../unreal/wristVolume.js';
import grips from '../../unreal/ArmbarWeb/Source/ArmbarWeb/WristContacts.inl?raw';
import { prepareOpeningSleeves } from './openingSleeves.js';
import { blendOpeningSkin } from './openingSkin.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const wristLimits = wristContacts(grips, 'straight-armlock-mount');
const openingUrl = '/assets/orbit/straight-arm-lock-opening.glb';
// A three-quarter view across the mat keeps the lower player's face in sight.
const startingDirection = new Vector3(0.77, 0.53, 0.36).normalize();

// The opening uses metres, with the mat 3 cm below the rig origin. Only
// the back of the lower jacket reaches that plane after skinning.
function fitJacketToMat(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <skinning_vertex>', `
    #include <skinning_vertex>
    if (transformed.y < -.028) transformed.y = -.03 + .002 / (1. + 500. * (-.028 - transformed.y));
  `);
}

function releaseObjects(root) {
  const resources = new Set();
  root.traverse((node) => {
    if (node.geometry) resources.add(node.geometry);
    if (node.customDepthMaterial) resources.add(node.customDepthMaterial);
    if (node.skeleton) resources.add(node.skeleton);
    for (const material of [node.material].flat()) {
      if (!material) continue;
      resources.add(material);
      for (const value of Object.values(material)) {
        if (value?.isTexture) resources.add(value);
      }
    }
  });
  for (const resource of resources) {
    resource.dispose();
    if (resource.isTexture) resource.source.data?.close?.();
  }
}

function dressPlayers(model, performerSide, [player, rival], shaved) {
  const reversed = performerSide === 'opponent';
  const materials = new Map();
  model.traverse((node) => {
    for (const material of [node.material].flat()) {
      if (material) materials.set(material.name, material);
    }
  });
  function matchUniform(material) {
    const slot = material.name.match(/^(Upper|Lower)(.+)$/);
    if (!slot) return material;
    return materials.get((slot[1] === 'Upper' ? 'Lower' : 'Upper') + slot[2]) ?? material;
  }
  model.traverse((node) => {
    if (node.name.startsWith('UpperCrew') || node.name.startsWith('LowerSlick')) node.visible &&= !reversed;
    if (node.name.startsWith('UpperSlick') || node.name.startsWith('LowerCrew')) node.visible &&= reversed;
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    if (reversed) {
      node.material = Array.isArray(node.material) ? node.material.map(matchUniform) : matchUniform(node.material);
    }
  });
  // Assign pigment after the uniform swap so the moving neck belongs to the portrait.
  dressOpeningBelt(model, reversed ? 'Lower' : 'Upper', player.look);
  dressOpeningBelt(model, reversed ? 'Upper' : 'Lower', rival.look);
  blendOpeningSkin(model, reversed, player.tone, rival.tone, player.native, shaved);
  const back = model.getObjectByName('LowerGiJacket');
  back.material.onBeforeCompile = fitJacketToMat;
  back.customDepthMaterial = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  back.customDepthMaterial.onBeforeCompile = fitJacketToMat;
}

export function createOpeningScene(canvas, performerSide, onPlayback, onFailure, pair, onProgress) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  scene.background = new Color(0x242e36);
  scene.fog = new Fog(0x242e36, 5, 15);
  const camera = new PerspectiveCamera(37, 1, 0.04, 40);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minPolarAngle = 0.09;
  controls.maxPolarAngle = Math.PI / 2 - 0.1;
  controls.rotateSpeed = 0.8;

  scene.add(new HemisphereLight(0xecf2ff, 0x868078, 1.9));
  const keyLight = new DirectionalLight(0xfff0dd, 2.35);
  keyLight.position.set(2, 4, 2);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  Object.assign(keyLight.shadow.camera, { left: -2, right: 2, top: 2, bottom: -2, near: 0.25, far: 9 });
  keyLight.shadow.camera.updateProjectionMatrix();
  keyLight.shadow.normalBias = 0.003;
  keyLight.shadow.bias = -0.0002;
  scene.add(keyLight);
  const rim = new DirectionalLight(0xc9e2fa, 1.1);
  rim.position.set(-2, 2, -1);
  scene.add(rim);

  const mat = new Mesh(new PlaneGeometry(60, 60), new MeshStandardMaterial({ color: 0x3c4852, roughness: 1 }));
  mat.rotation.x = -Math.PI / 2;
  mat.receiveShadow = true;
  const seams = new GridHelper(22, 22, 0x27343e, 0x27343e);
  seams.material.transparent = true;
  seams.material.opacity = 0.25;
  scene.add(mat, seams);

  const request = new AbortController();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let model;
  let mixer;
  let updateSleeves;
  let action;
  let radius;
  let state = 'loading';
  let disposed = false;
  let frame = 0;
  let lastFrame = 0;
  const isReady = () => !disposed && !!action;
  const render = () => {
    if (isReady()) renderer.render(scene, camera);
  };
  function setState(next) {
    state = next;
    onPlayback(next);
  }
  function stopTick() {
    cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = 0;
  }
  function tick(time) {
    frame = 0;
    if (!isReady() || state !== 'playing' || document.hidden) return;
    if (lastFrame) {
      mixer.update((time - lastFrame) / 1000);
      updateSleeves(wristLimits[Math.round(action.time*24)]);
    }
    lastFrame = time;
    render();
    if (state === 'playing') frame = requestAnimationFrame(tick);
  }
  function syncAnimation() {
    stopTick();
    if (state === 'playing' && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function motionChanged() {
    if (reducedMotion.matches && state === 'playing') {
      setState('paused');
      stopTick();
    }
  }
  function resetView() {
    if (!isReady()) return;
    const vertical = Math.tan(camera.fov * Math.PI / 360);
    // Include the highest hair cards as the upper player sits up at frame 19.
    const distance = 0.90 * radius / (vertical * Math.min(1, camera.aspect));
    camera.position.copy(controls.target).addScaledVector(startingDirection, distance);
    controls.update();
    render();
  }
  function resize() {
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  }
  function fail() {
    if (disposed || state === 'error') return;
    request.abort();
    assets.abort();
    stopTick();
    setState('error');
    onFailure();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  controls.addEventListener('change', render);
  canvas.addEventListener('webglcontextlost', fail);
  document.addEventListener('visibilitychange', syncAnimation);
  reducedMotion.addEventListener('change', motionChanged);

  // The GLB wrapper references external meshes and textures. Keep their
  // requests scoped to this opening so dismissal can also stop those loads.
  const assets = new LoadingManager();
  async function load() {
    const players = pair.map(look => {
      const [face, hair, beard, , , , tone, , , , native] = look.split('.');
      const shaved = hair === 'shaved';
      return { look, face, shaved, tone: '#' + tone, native: '#' + native,
        facialHair: shaved || beard === 'none' ? null : beard };
    });
    const cast = animationCastPath(players[0].face, performerSide, players[1].face);
    const url = new URL(cast ? cast + '/Bjj/opening.glb' : openingUrl, window.location.href);
    const transfers = openingTransfers(request.signal, onProgress);
    const response = await transfers.download(url);
    const bytes = await openingFacialHair(await response.arrayBuffer(), players.map(player => player.facialHair));
    if (request.signal.aborted) return;
    const options = { signal: request.signal, download: transfers.download };
    const pending = Promise.all([
      openingResources(bytes, url, transfers.download),
      ...players.map(player => player.shaved ? loadShavedHead(player.look, options) : null),
    ]);
    transfers.discovered();
    const [resources, ...shaved] = await pending;
    if (request.signal.aborted) return;
    transfers.complete();
    // Feed the downloaded resources to Three.js without fetching them again.
    const local = new Map(resources.map(([href, blob]) => [href, URL.createObjectURL(blob)]));
    assets.setURLModifier(path => local.get(new URL(path, url).href) ?? path);
    let gltf;
    try {
      gltf = await new GLTFLoader(assets).parseAsync(bytes, new URL('.', url).href);
    } finally {
      for (const objectUrl of local.values()) URL.revokeObjectURL(objectUrl);
    }
    if (request.signal.aborted) {
      releaseObjects(gltf.scene);
      return;
    }
    model = gltf.scene;
    scene.add(model);
    if (!gltf.animations[0]?.duration) throw new Error('3D opening has no animation');
    const heads = fitOpeningHair(model, shaved);
    dressPlayers(model, performerSide, players, heads);
    updateSleeves = prepareOpeningSleeves(model);
    mixer = new AnimationMixer(model);
    action = mixer.clipAction(gltf.animations[0]);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    mixer.setTime(0);
    updateSleeves(wristLimits[0]);
    const bounds = new Box3().setFromObject(model, true);
    if (bounds.isEmpty()) throw new Error('3D opening has no visible geometry');
    bounds.getCenter(controls.target);
    // The two figures lean forward as the upper player sits up. Aim between
    // both extremes so the whole opening stays framed while the camera is idle.
    controls.target.y -= 0.10;
    controls.target.z += 0.12;
    radius = bounds.getSize(new Vector3()).length() * 0.5;
    controls.minDistance = radius * 0.85;
    controls.maxDistance = radius * 5;
    mat.position.y = -0.03;
    seams.position.y = mat.position.y + 0.0001;
    mixer.addEventListener('finished', () => setState('ended'));
    resize();
    resetView();
    setState(reducedMotion.matches ? 'paused' : 'playing');
    syncAnimation();
  }
  load().catch(fail);

  return {
    resetView,
    togglePlayback() {
      if (!isReady()) return;
      if (state === 'ended') action.reset().play();
      setState(state === 'playing' ? 'paused' : 'playing');
      syncAnimation();
    },
    handleKey(key) {
      if (!isReady()) return false;
      const step = Math.PI / 12;
      switch (key) {
        case 'ArrowLeft': controls.rotateLeft(step); break;
        case 'ArrowRight': controls.rotateLeft(-step); break;
        case 'ArrowUp': controls.rotateUp(step); break;
        case 'ArrowDown': controls.rotateUp(-step); break;
        case '+': case '=': controls.dollyIn(0.85); break;
        case '-': controls.dollyOut(0.85); break;
        case 'Home': resetView(); break;
        default: return false;
      }
      return true;
    },
    dispose() {
      disposed = true;
      request.abort();
      assets.abort();
      stopTick();
      observer.disconnect();
      document.removeEventListener('visibilitychange', syncAnimation);
      reducedMotion.removeEventListener('change', motionChanged);
      canvas.removeEventListener('webglcontextlost', fail);
      controls.removeEventListener('change', render);
      controls.dispose();
      mixer?.stopAllAction();
      if (mixer) mixer.uncacheRoot(model);
      keyLight.shadow.dispose();
      releaseObjects(scene);
      renderer.dispose();
      if (!canvas.isConnected) renderer.forceContextLoss();
    },
  };
}
