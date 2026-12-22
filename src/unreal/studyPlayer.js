// Inline playback of the Unreal skinning palette. MP4 is the clock, including
// seeks and reduced motion. No pose estimation or screen-space image warping.
import * as THREE from 'three';
import files from './studyAssets.json' with { type: 'json' };

const cache = new Map();
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

function load(name) {
  if (!Object.hasOwn(files, name)) throw new Error('Unknown study part');
  const path = '/assets/study-cast/' + files[name];
  if (!cache.has(path)) {
    const pending = fetch(path).then(async response => {
      if (!response.ok || !response.body) throw new Error('Unavailable technique asset');
      return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    });
    cache.set(path, pending);
    pending.catch(() => cache.delete(path));
    if (cache.size > 32) cache.delete(cache.keys().next().value);
  }
  return cache.get(path);
}

const rgb = text => [0, 2, 4].map(i => parseInt(text.slice(i, i + 2), 16));
const ratios = (color, base) => rgb(color).map((channel, i) =>
  channel / Math.max(1, typeof base === 'number' ? base : rgb(base)[i]));

function parts(look, actor) {
  const [face, hair, beard, patch, belt, stripes, skin, tint, jacket, pants, base] = look.split('.');
  const names = [
    ['body', ratios(skin, 160)], ['jacket', ratios(jacket, 245)], ['pants', ratios(pants, 245)],
    ['belt', ratios(belt, 128)], ['face-' + face, ratios(skin, base)],
  ];
  if (hair !== 'shaved') names.push(['hair-' + hair, ratios(tint, 128)]);
  if (beard !== 'none') names.push(['beard-' + face + '-' + beard, ratios(tint, 128)]);
  if (patch !== 'none') names.push(['patch-' + patch]);
  for (let i = 1; i <= Number(stripes); i++) names.push(['stripe-' + i]);
  return names.map(async ([name, tint]) => {
    const bytes = await load(name);
    const [vertices, indices] = new Uint32Array(bytes, 0, 2);
    if (8 + vertices * 52 + indices * 4 !== bytes.byteLength) throw new Error('Invalid wardrobe');
    return { vertices, indices, bytes, actor, tint };
  });
}

function pairedGeometry(blocks) {
  const count = blocks.reduce((n, b) => n + b.vertices, 0);
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3), weights = new Float32Array(count * 4);
  const bones = new Uint16Array(count * 4);
  const triangles = new Uint32Array(blocks.reduce((n, b) => n + b.indices, 0));
  let vertex = 0, index = 0;
  for (const { vertices, indices, bytes, actor, tint } of blocks) {
    const f32 = new Float32Array(bytes, 8), u16 = new Uint16Array(bytes, 8), u8 = new Uint8Array(bytes, 8);
    const faces = new Uint32Array(bytes, 8 + vertices * 52, indices);
    for (let i = 0; i < indices; i++) {
      if (faces[i] >= vertices) throw new Error('Invalid wardrobe face');
      triangles[index++] = vertex + faces[i];
    }
    for (let i = 0; i < vertices; i++, vertex++) {
      const p = i * 13, c = i * 52 + 24;
      for (let k = 0; k < 3; k++) {
        // Reflect the UE Y axis to keep the camera, meshes and lighting right-handed.
        const sign = k === 1 ? -1 : 1;
        positions[vertex*3+k] = f32[p+k] * sign;
        normals[vertex*3+k] = f32[p+k+3] * sign;
        const gain = tint && u8[c+3] === 255 ? tint[k] : 1;
        colors[vertex*3+k] = linear[Math.min(255, Math.round(u8[c+k] * gain))];
      }
      for (let k = 0; k < 4; k++) {
        const joint = u16[i*26+14+k];
        if (joint > 66) throw new Error('Invalid joint');
        bones[vertex*4+k] = joint < 65 ? actor*65 + joint : 130 + actor*2 + joint - 65;
        weights[vertex*4+k] = f32[p+9+k];
      }
    }
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setIndex(new THREE.BufferAttribute(triangles, 1));
  for (const [key, values, size] of [['position',positions,3], ['normal',normals,3], ['color',colors,3],
    ['skinIndex',bones,4], ['skinWeight',weights,4]]) mesh.setAttribute(key, new THREE.BufferAttribute(values, size));
  return mesh;
}

function dojo() {
  const geometry = new THREE.PlaneGeometry(1600, 1600, 16, 16).toNonIndexed();
  const attr = geometry.getAttribute('position');
  const colors = [];
  for (let v = 0; v < attr.count; v += 6) {
    const x = Math.floor(v / 6) % 16, y = Math.floor(v / 96);
    const color = new THREE.Color((x+y) % 2 ? 0x415362 : 0x445766);
    for (let j = 0; j < 6; j++) {
      const i = v + j;
      attr.setXYZ(i, attr.getX(i)*.996 + .4*(x-7.5)+50, attr.getY(i)*.996 - .4*(y-7.5)-50, -3);
      colors.push(color.r,color.g,color.b);
    }
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const floor = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .96 }));
  floor.receiveShadow = true;
  return floor;
}

export async function mountStudy({ canvas, video, slug, cast, opponentWins, signal }) {
  const roles = opponentWins ? [cast[1], cast[0]] : cast;
  const [take, ...blocks] = await Promise.all([load('take-' + slug), ...parts(roles[0],0), ...parts(roles[1],1)]);
  if (signal.aborted) return;
  const header = new DataView(take);
  const count = header.getUint32(8,true), fps = header.getFloat32(12,true);
  if (header.getUint32(0,false) !== 0x4a514142 || header.getUint32(24,true) !== 134 ||
      take.byteLength !== 104 + count * (16 + 134*48)) throw new Error('Invalid technique');
  const yaw = header.getFloat32(92,true) * Math.PI / 180, pitch = header.getFloat32(96,true) * Math.PI / 180;
  const track = new Float32Array(take, 104, count*4);
  const poses = new Float32Array(take, 104 + count*16);
  const geometry = pairedGeometry(blocks);
  const gl = canvas.getContext('webgl2', { antialias:true, alpha:false, preserveDrawingBuffer:true });
  if (!gl) throw new Error('Use the film on this device');
  const renderer = new THREE.WebGLRenderer({ canvas, context:gl, antialias:true, preserveDrawingBuffer:true });
  const size = Math.min(1280, Math.max(640, Math.round(canvas.clientWidth * Math.min(devicePixelRatio || 1, 1.5))));
  renderer.setSize(size, Math.round(size*9/16), false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(37, 16/9, 3, 5000);
  scene.background = new THREE.Color(0x263745);
  camera.up.set(0,0,1);
  const direction = new THREE.Vector3(Math.cos(pitch)*Math.cos(yaw), -Math.cos(pitch)*Math.sin(yaw), Math.sin(pitch));
  const target = new THREE.Vector3();
  const sun = new THREE.DirectionalLight(0xfff1df, 2.3);
  sun.position.set(235,-195,415);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left:-310, right:310, top:310, bottom:-310, near:10, far:1150 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(1024,1024);
  sun.shadow.bias = -.0004;
  sun.shadow.normalBias = .55;
  const sky = new THREE.HemisphereLight(0xe8f1ff, 0xa4a8b6, 1.85);
  sky.position.set(0,0,1);
  const rim = new THREE.DirectionalLight(0xcddeff,.88);
  rim.position.set(-300,230,140);
  const mat = dojo();
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ vertexColors:true, roughness:.86 }));
  const skeleton = new THREE.Skeleton(Array.from({length:134}, () => new THREE.Bone()));
  mesh.bind(skeleton, new THREE.Matrix4());
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh, mat, sky, sun, sun.target, rim);
  let frame = -1, tick;
  function draw() {
    const next = Math.min(count-1, Math.max(0, Math.floor(video.currentTime*fps + .0001)));
    if (next === frame) return;
    frame = next;
    for (let i=0; i<134; i++) {
      const j = (frame*134+i)*12, m = poses;
      skeleton.bones[i].matrixWorld.set(m[j],-m[j+1],m[j+2],m[j+3],
        -m[j+4],m[j+5],-m[j+6],-m[j+7], m[j+8],-m[j+9],m[j+10],m[j+11], 0,0,0,1);
    }
    target.set(track[frame*4], -track[frame*4+1], track[frame*4+2]);
    camera.position.copy(target).addScaledVector(direction, .92*track[frame*4+3]/Math.tan(18.5*Math.PI/180));
    camera.lookAt(target);
    renderer.render(scene,camera);
    canvas.dataset.frame = String(frame);
  }
  function loop() {
    draw();
    if (!video.paused && !video.ended) tick = requestAnimationFrame(loop);
  }
  function start() { cancelAnimationFrame(tick); loop(); }
  const events = ['playing','pause','seeked','loadeddata','ended','timeupdate'];
  const dispose = () => {
    cancelAnimationFrame(tick);
    for (const e of events) video.removeEventListener(e,start);
    for (const obj of [mesh, mat]) { obj.geometry.dispose(); obj.material.dispose(); }
    skeleton.dispose();
    sun.shadow.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
  signal.addEventListener('abort',dispose,{ once:true });
  draw();
  canvas.dataset.lead = roles[0].split('.')[0];
  canvas.dataset.other = roles[1].split('.')[0];
  canvas.dataset.ready = 'true';
  for (const e of events) video.addEventListener(e,start);
  start();
}
