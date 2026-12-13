import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const el = id => document.getElementById(id);
const canvas = document.querySelector('canvas');
const comparison = new URLSearchParams(location.search).get('compare') === '1';
document.body.classList.toggle('comparison', comparison);
const status = el('loading');
const fps = 24, frameCount = 321, length = frameCount / fps;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const metrics = { firstFrameMs: null, intervals: [], frames: 0, renderer: 'Three.js', modelBytes: 0 };
window.armbarMetrics = metrics;
const error = () => { status.hidden = false; status.textContent = '3D preview unavailable. Check WebGL and the local armbar model.'; };
canvas.addEventListener('webglcontextlost', error);

async function start() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(1.65, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x222d39);
  scene.fog = new THREE.Fog(0x222d39, 4, 11);
  const camera = new THREE.PerspectiveCamera(37, 1, 0.04, 45);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.85;
  controls.maxDistance = 7;
  controls.minPolarAngle = 0.015;
  controls.maxPolarAngle = Math.PI / 2 - 0.11;
  controls.rotateSpeed = 0.8;
  controls.autoRotateSpeed = 1.25;
  controls.enablePan = false;
  const fill = new THREE.HemisphereLight(0xeaf2ff, 0xb4a693, 1.62);
  const key = new THREE.DirectionalLight(0xffedd8, 2.45);
  key.position.set(2, 4, 2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048,2048);
  Object.assign(key.shadow.camera,{left:-1.75,right:1.75,top:1.75,bottom:-1.75,near:.2,far:8});
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.00015;
  key.shadow.normalBias = .002;
  const rim = new THREE.DirectionalLight(0xb9d4ff, 1.65);
  rim.position.set(-2, 2, -1);
  scene.add(key, fill, rim);
  const mat = new THREE.Mesh(new THREE.PlaneGeometry(60,60),new THREE.MeshStandardMaterial({color:0x405364,roughness:1}));
  mat.rotation.x = -Math.PI / 2;
  mat.position.y = -0.03;
  mat.receiveShadow = true;
  const lines = new THREE.GridHelper(19,19,0x26323b,0x26323b);
  lines.position.y = mat.position.y + .001;
  lines.material.transparent = true;
  lines.material.opacity = 0.35;
  scene.add(mat, lines);
  const response = await fetch('/armbar.glb');
  if (!response.ok) throw Error('Motion data missing');
  const glb = await response.arrayBuffer();
  metrics.modelBytes = glb.byteLength;
  const { scene: fighters, animations } = await new GLTFLoader().parseAsync(glb, '/');
  if (animations.length !== 1 || Math.round(animations[0].duration * fps) !== frameCount-1) throw Error('Expected the full 321 frames');
  fighters.traverse(mesh => {
    if (mesh.isMesh) {
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
    }
  });
  scene.add(fighters);
  const mixer = new THREE.AnimationMixer(fighters);
  const action = mixer.clipAction(animations[0]);
  action.play();
  let playing = !reduced.matches, loop = true, speed = 1, t = 0, last = 0, dirty = true;
  let seconds = 0, count = 0;
  const update = () => {
    // Hold the final sample for its entire 1/24 second, even when stepping backwards.
    mixer.setTime(Math.min(t, animations[0].duration - 1e-6));
    const index = Math.min(frameCount, Math.floor(t * fps + 1e-5) + 1);
    el('position').value = index;
    el('time').firstChild.data = String(index).padStart(3, '0') + ' ';
    dirty = true;
  };
  const play = value => {
    playing = value;
    last = 0;
    if (playing && t >= length) t = 0;
    el('play').textContent = playing ? 'Ⅱ' : t >= length ? '↺' : '▶';
    el('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    if (!playing) el('fps').textContent = 'Paused';
    update();
  };
  const seek = n => {
    t = (THREE.MathUtils.clamp(n,1,frameCount)-1) / fps;
    play(false);
  };
  const auto = on => {
    controls.autoRotate = on;
    el('orbit').setAttribute('aria-pressed',String(on));
    last = 0;
  };
  function view(x=0.77,y=0.53,z=0.36) {
    auto(false);
    const direction = new THREE.Vector3(x,y,z).normalize();
    if (comparison && !arguments.length) {
      // Match the default Unreal camera at 25 degrees yaw, 32 degrees elevation.
      direction.setFromSphericalCoords(1, THREE.MathUtils.degToRad(58), THREE.MathUtils.degToRad(65));
    }
    if (comparison) controls.target.set(.16076,.21,.28275);
    else controls.target.set(0.12,0.31,0.13);
    camera.position.copy(controls.target).addScaledVector(direction, comparison ? 3.40133 : 3.05);
    controls.update();
    dirty = true;
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    camera.aspect = w/h;
    camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(18.5))/Math.min(camera.aspect,1)));
    camera.updateProjectionMatrix();
    renderer.setSize(w,h,false);
    dirty = true;
  }
  new ResizeObserver(resize).observe(canvas);
  controls.addEventListener('change', () => { dirty = true; });
  controls.addEventListener('start', () => auto(false));
  el('play').disabled = false;
  el('play').onclick = () => play(!playing);
  el('back').onclick = () => seek(Number(el('position').value)-1);
  el('forward').onclick = () => seek(Number(el('position').value)+1);
  el('position').oninput = event => seek(Number(event.target.value));
  el('fit').onclick = () => view();
  el('side').onclick = () => view(-1,.38,.03);
  el('top').onclick = () => view(.02,1,0);
  el('orbit').onclick = () => auto(!controls.autoRotate);
  el('loop').onclick = () => el('loop').setAttribute('aria-pressed',String(loop = !loop));
  el('expand').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  for (const button of document.querySelectorAll('[data-rate]')) button.onclick = () => {
    speed = Number(button.dataset.rate);
    for (const btn of button.parentElement.children) btn.setAttribute('aria-pressed',String(button===btn));
  };
  document.addEventListener('visibilitychange', () => {last = 0;});
  reduced.addEventListener('change', () => { if(reduced.matches) { play(false);auto(false); } });
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'INPUT') return;
    if (e.code === 'Space' && e.target.tagName !== 'BUTTON') play(!playing);
    else if (e.code==='KeyF') view();
    else if (e.code==='KeyR') {t = 0;play(true);}
    else if (e.key==='ArrowRight') controls.rotateLeft(-.16);
    else if (e.key==='ArrowLeft') controls.rotateLeft(.16);
    else if (e.key==='ArrowUp') controls.rotateUp(.16);
    else if (e.key==='ArrowDown') controls.rotateUp(-.16);
    else return;
    controls.update();
    e.preventDefault();
  });
  function draw(now) {
    if (document.hidden) { last = 0; requestAnimationFrame(draw); return; }
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    if (playing) {
      t += dt * speed;
      if (t >= length) {
        if (loop) t %= length;
        else { t = length; play(false); }
      }
      update();
    }
    if (controls.autoRotate) controls.update(dt);
    if (dirty) {
      renderer.render(scene,camera);
      dirty = false;
      if (metrics.firstFrameMs === null) {
        metrics.firstFrameMs = performance.now();
        status.hidden = true;
      }
      if (playing && dt>0) {
        metrics.frames++;
        if (metrics.intervals.length<5000) metrics.intervals.push(dt*1000);
        seconds += dt;
        count++;
        if (seconds >= .6) {
          el('fps').textContent = Math.round(count/seconds) + ' FPS';
          seconds = count = 0;
        }
      }
    }
    requestAnimationFrame(draw);
  }
  view();resize();play(playing);requestAnimationFrame(draw);
}
start().catch(e => { console.error(e); error(); });
