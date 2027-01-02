// Inline playback of the Unreal skinning palette. MP4 is the clock, including
// seeks and reduced motion. No pose estimation or screen-space image warping.
import * as THREE from 'three';
import { prepareWrists, wristContacts } from './wristVolume.js';
import { prepareSleeves, sleeveContacts } from './sleeveBend.js';
import { midtone, neckShading } from './neckShading.js';
import { omariCrownWidth } from './shavedCrown.js';
import { loadStudio } from './studio.js';
import { mapPortraits, studyPortraits } from './studyPortrait.js';
import { readStudy, seatedGuardFrame, studyFrame, studyHandoff } from './studyHandoff.js';
import { victoryPose, VICTORY_SECONDS } from './victoryPose.js';
import stanceAssets from './stanceAssets.json' with { type: 'json' };
import files from './studyAssets.json' with { type: 'json' };

const cache = new Map();
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

function load(name, library = files, { signal, download } = {}) {
  if (!Object.hasOwn(library, name)) throw new Error('Unknown study part');
  const path = '/assets/study-cast/' + library[name];
  if (!cache.has(path)) {
    const pending = (download ? download(path) : fetch(path, { signal })).then(async response => {
      if (!response.ok || !response.body) throw new Error('Unavailable technique asset');
      return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    });
    // A dismissed opening must never abort a request shared with the film.
    if (signal) return pending;
    cache.set(path, pending);
    pending.catch(() => cache.delete(path));
    if (cache.size > 32) cache.delete(cache.keys().next().value);
  }
  return cache.get(path);
}

const rgb = text => [0, 2, 4].map(i => parseInt(text.slice(i, i + 2), 16));
const ratios = (color, base) => rgb(color).map((channel, i) =>
  channel / Math.max(1, typeof base === 'number' ? base : rgb(base)[i]));

function parts(look, actor, headOnly = false, request) {
  const [face, hair, beard, patch, belt, stripes, skin, tint, jacket, pants, base] = look.split('.');
  const names = headOnly ? [] : [
    ['body', ratios(skin, 160)], ['jacket', ratios(jacket, 245)], ['pants', ratios(pants, 245)],
    ['belt', ratios(belt, 128)],
  ];
  names.push(['face-' + face, ratios(skin, base)]);
  if (hair !== 'shaved') names.push(['hair-' + hair, ratios(tint, 128)]);
  if (beard !== 'none') names.push(['beard-' + face + '-' + beard, ratios(tint, 128)]);
  if (!headOnly) {
    if (patch !== 'none') names.push(['patch-' + patch]);
    for (let i = 1; i <= Number(stripes); i++) names.push(['stripe-' + i]);
  }
  return names.map(async ([name, tint]) => {
    const bytes = await load(name, files, request);
    const [vertices, indices] = new Uint32Array(bytes, 0, 2);
    if (8 + vertices * 52 + indices * 4 !== bytes.byteLength) throw new Error('Invalid wardrobe');
    const complexion = name === 'body' || name.startsWith('face-') ? midtone('#' + skin) : null;
    const shaved = hair === 'shaved' && name.startsWith('face-');
    return { name, vertices, indices, bytes, actor, tint, skin: complexion, shaved };
  });
}

// The victory and guard tracks use the same standing waist in reflected
// bind space (centimetres). Keep the wrap above the folding jacket skirt.
export function fitVictoryBelt(positions) {
  for (let i = 0; i < positions.length; i += 3) {
    const depth = positions[i+1], height = positions[i+2];
    if (height >= 99 && depth >= 22) {
      // Allow 6 mm at either side and 11 mm in front of the jacket.
      positions[i] *= 1.036;
      positions[i+1] -= 1.1 * THREE.MathUtils.smoothstep(33 - depth, 0, 9);
      positions[i+1] += .02 * (positions[i+1] - 34);
      positions[i+2] += 1.25 + .28 * (105 - height);
    } else if (depth < 21 && height > 94 && height < 100) {
      // Feed the two tail roots under the knot, closing a 3 mm gap.
      const tuck = THREE.MathUtils.smoothstep(height, 94, 99.9);
      positions[i] *= 1 - .15 * tuck;
      positions[i+2] += tuck;
    }
  }
}

function pairedGeometry(blocks, { standing = false, stationary = false } = {}) {
  const count = blocks.reduce((n, b) => n + b.vertices, 0);
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3), weights = new Float32Array(count * 4);
  const bones = new Uint16Array(count * 4);
  const neckRole = new Uint8Array(count);
  const triangles = new Uint32Array(blocks.reduce((n, b) => n + b.indices, 0));
  const sleeves = [], wrists = [], belts = [[], []];
  let vertex = 0, index = 0;
  for (const { name, vertices, indices, bytes, actor, tint, skin, shaved } of blocks) {
    const first = vertex;
    const f32 = new Float32Array(bytes, 8), u16 = new Uint16Array(bytes, 8), u8 = new Uint8Array(bytes, 8);
    const faces = new Uint32Array(bytes, 8 + vertices * 52, indices);
    for (let i = 0; i < indices; i++) {
      if (faces[i] >= vertices) throw new Error('Invalid wardrobe face');
      triangles[index++] = vertex + faces[i];
    }
    for (let i = 0; i < vertices; i++, vertex++) {
      const p = i * 13, c = i * 52 + 24;
      // Tag the face and torso in bind space, excluding eyes, limbs and clothing.
      if (skin && u8[c+3] === 255 && Math.abs(f32[p]) < 22 && f32[p+2] > 100) neckRole[vertex] = actor + 1;
      const movingSleeve = !stationary && name === 'jacket' && Math.abs(f32[p]) > 16;
      for (let k = 0; k < 3; k++) {
        // Reflect the UE Y axis to keep the camera, meshes and lighting right-handed.
        const sign = k === 1 && !movingSleeve ? -1 : 1;
        positions[vertex*3+k] = f32[p+k] * sign;
        normals[vertex*3+k] = f32[p+k+3] * sign;
        // Only dyeable cloth is tagged 255. The rank panel keeps its
        // baked black color on every belt, including a new belt.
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
    if (standing && (name === 'belt' || name.startsWith('stripe-'))) {
      const start = first*3, size = vertices*3;
      const pose = prepareStandingBelt(positions.subarray(start, start+size), normals.subarray(start, start+size));
      belts[actor].push({ pose, start, size });
    }
    if (shaved) fitShavedCrown(positions, normals, first, vertex);
    if (!stationary && (name === 'body' || name === 'jacket')) {
      // The sleeves and wrist skin are posed in rig space. A shared final
      // transform reflects them into the scene while the rest stays on the GPU.
      const start = first*3, size = vertices*3;
      const xyz = positions.subarray(start,start+size), normal = normals.subarray(start,start+size);
      const joints = bones.slice(first*4,vertex*4).map(j => j-actor*65);
      const mass = weights.subarray(first*4,vertex*4);
      function usePosedVertex(i) {
        const j = 4*(first+i);
        bones[j] = 134+actor;
        weights[j] = 1;
        weights.fill(0,j+1,j+4);
      }
      if (name === 'body') {
        const fit = prepareWrists(xyz,normal,joints,mass,true);
        fit.vertices.forEach(usePosedVertex);
        wrists[actor] = { pose:fit.pose, start, size };
      } else {
        const pose = prepareSleeves(xyz,normal,faces,joints,mass.slice());
        for (let i = 0; i < vertices; i++) if (Math.abs(xyz[i*3]) > 16) usePosedVertex(i);
        sleeves[actor] = { pose, start, size };
      }
    }
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setIndex(new THREE.BufferAttribute(triangles, 1));
  mesh.setAttribute('neckRole', new THREE.BufferAttribute(neckRole, 1));
  for (const [key, values, size] of [['position',positions,3], ['normal',normals,3], ['color',colors,3],
    ['skinIndex',bones,4], ['skinWeight',weights,4]]) mesh.setAttribute(key, new THREE.BufferAttribute(values, size));
  mesh.attributes.position.setUsage(THREE.DynamicDrawUsage);
  mesh.attributes.normal.setUsage(THREE.DynamicDrawUsage);
  return { geometry:mesh, sleeves, wrists, belts };
}

// Profile uses the same fitted head, skin, uniform and rank as the moving
// fighter. Leave the sleeves in bind pose for a single static fitting.
export async function loadProfileGeometry(look, signal, keepStubble = false) {
  // Short stubble is already in the profile texture. Its separate triangles
  // are meant for motion and break into isolated flecks in a close-up.
  const outfit = keepStubble ? look : look.replace('.stubble.', '.none.');
  const blocks = await Promise.all(parts(outfit, 0, false, { signal }));
  signal.throwIfAborted();
  const { geometry } = pairedGeometry(blocks, { stationary: true });
  geometry.translate(0, -36, 0).rotateX(-Math.PI / 2);
  return { geometry, blocks };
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

// Convert the study's reflected centimetres to metres in the head's rest
// basis. The head transforms in each take already include the inverse bind.
const headSpace = new THREE.Matrix4()
  .makeRotationX(-Math.PI/2 - Math.atan2(.028966, .99958))
  .scale(new THREE.Vector3(.01, .01, .01))
  .multiply(new THREE.Matrix4().makeTranslation(0, -34.44, -156.977));

// library_heads.py fits every haircut to one ellipsoid. Use its actual
// dimensions in head-local metres, independent of who wears the cut.
const width = .174, radius = .117, apex = .071 + radius;
function crownScale(depth) {
  const d = Math.max(.0001, depth);
  const span = Math.sqrt(1 - (1 - d * width / radius) ** 2);
  const blend = THREE.MathUtils.smoothstep(d, .35, .55);
  return 1 + (omariCrownWidth(d) / span - 1) * (1 - blend);
}

// Fit once in the rest pose, before either role is animated. Work on the
// instance buffers so a teammate with the same face can keep their hair.
export function fitShavedCrown(positions, normals, first, end) {
  const m = headSpace.elements;
  for (let i = first * 3; i < end * 3; i += 3) {
    const up = m[5] * positions[i+1] + m[9] * positions[i+2] + m[13];
    const depth = (apex - up) / width;
    if (depth >= .55) continue;
    const scale = crownScale(depth);
    // Apply the inverse transpose of the local deformation so highlights
    // follow the taper even when the fighter rolls under the light.
    const slope = (crownScale(depth + .0001) - crownScale(depth - .0001)) / .0002;
    const nx = normals[i] / scale;
    const bend = nx * positions[i] * slope / width;
    const ny = normals[i+1] + bend * m[5], nz = normals[i+2] + bend * m[9];
    const length = Math.hypot(nx, ny, nz);
    positions[i] *= scale;
    normals[i] = nx / length;
    normals[i+1] = ny / length;
    normals[i+2] = nz / length;
  }
}

// The opening orbit uses a head-local mesh and has no separate eye bones.
// Share the study's fitted scalp, beard, colours and neck weights with it.
export async function loadShavedHead(look, request) {
  const { geometry } = pairedGeometry(await Promise.all(parts(look, 0, true, request)));
  const joints = geometry.attributes.skinIndex.array;
  for (let i = 0; i < joints.length; i++) if (joints[i] >= 130) joints[i] = 54;
  return geometry.applyMatrix4(headSpace);
}

// Match FArmbarClip::Pose after skinning. Ease the last 2 mm of travel
// into the mat instead of cutting off a fingertip or flattening a hem.
function fitMat(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <skinning_vertex>', `
    #include <skinning_vertex>
    if (transformed.z < -2.8) transformed.z = -3.0 + .2 / (1.0 + 5.0 * (-2.8 - transformed.z));
  `);
}

function shadeNecks(mesh, blocks, skeleton, film, portraits) {
  const applyPortraits = mapPortraits(mesh.geometry, blocks, portraits, mesh.material);
  const head = [0, 1].map(() => new THREE.Matrix4());
  const tone = [0, 1].map(actor => blocks.find(b => b.actor === actor && b.skin)?.skin ?? new THREE.Color());
  mesh.onBeforeRender = (_, __, camera) => {
    for (const actor of [0, 1]) {
      head[actor].copy(skeleton.bones[65 * actor + 54].matrixWorld).invert()
        .premultiply(headSpace).multiply(camera.matrixWorld);
    }
  };
  mesh.material.onBeforeCompile = shader => {
    if (film) fitMat(shader);
    applyPortraits?.(shader);
    shader.uniforms.headSpace = { value: head };
    shader.uniforms.skinTone = { value: tone };
    shader.vertexShader = 'attribute float neckRole; varying float vRole;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRole = neckRole;');
    shader.fragmentShader = 'varying float vRole; uniform mat4 headSpace[2]; uniform vec3 skinTone[2];\n' +
      shader.fragmentShader.replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        if (vRole > .5) {
          int role = vRole > 1.5 ? 1 : 0;
          mat4 headFromView = headSpace[role];
          vec3 neckTone = skinTone[role];
          float vNeck = 1.;
          ${neckShading}
        }`);
  };
}

// Keep the stance picker on its neutral mat. Match and Training playback
// share the studio, wardrobe, skeleton, lights and camera projection.
function makeStage(canvas, blocks, signal, format = 'film', portraits) {
  const victory = format === 'victory', card = victory || format === 'card', responsive = format === 'standing';
  const { geometry, sleeves, wrists, belts } = pairedGeometry(blocks, { standing: card || responsive });
  const gl = canvas.getContext('webgl2', { antialias:true, alpha:victory, preserveDrawingBuffer:true });
  if (!gl) throw new Error('Use the film on this device');
  const renderer = new THREE.WebGLRenderer({ canvas, context:gl, antialias:true, alpha:victory, preserveDrawingBuffer:true });
  const size = victory ? 640 : card ? 480 : Math.min(1280, Math.max(640, Math.round(canvas.clientWidth * Math.min(devicePixelRatio || 1, 1.5))));
  renderer.setSize(size, card ? size*5/4 : Math.round(size*9/16), false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(37, card ? 4/5 : 16/9, 3, 5000);
  scene.background = new THREE.Color(0x263745);
  camera.up.set(0,0,1);
  const direction = new THREE.Vector3();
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
  const skeleton = new THREE.Skeleton(Array.from({length:136}, () => new THREE.Bone()));
  mesh.bind(skeleton, new THREE.Matrix4());
  shadeNecks(mesh, blocks, skeleton, format === 'film', portraits);
  if (format === 'film') {
    mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    mesh.customDepthMaterial.onBeforeCompile = fitMat;
  }
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh, mat, sky, sun, sun.target, rim);
  if (victory) {
    scene.remove(mat);
    scene.background = null;
    renderer.setClearColor(0, 0);
    sun.position.set(-150, -300, 310);
    sun.target.position.set(0, 0, 135);
    sun.intensity = 2.28;
    sky.intensity = 2.25;
    rim.color.setHex(0xffd594);
    rim.position.set(100, 360, 200);
    rim.intensity = 4.8;
  }
  if (!card) loadStudio(signal, room => {
    scene.remove(mat);
    scene.add(room);
    // A paused stance or scrubbed frame may have no further animation ticks.
    if (canvas.dataset.ready === 'true') renderer.render(scene, camera);
    canvas.dataset.setting = 'indoor-dojo';
  });
  function aim(x,y,z,distance,yaw,pitch) {
    if (responsive && canvas.clientHeight && canvas.clientWidth) {
      const h = Math.round(size * canvas.clientHeight / canvas.clientWidth);
      if (canvas.height !== h) {
        renderer.setSize(size,h,false);
        camera.aspect = size/h;
        camera.updateProjectionMatrix();
      }
    }
    target.set(x,-y,z);
    direction.set(Math.cos(pitch)*Math.cos(yaw), -Math.cos(pitch)*Math.sin(yaw), Math.sin(pitch));
    camera.position.copy(target).addScaledVector(direction,distance);
    camera.lookAt(target);
    renderer.render(scene,camera);
  }
  signal.addEventListener('abort', () => {
    for (const obj of [mesh, mat]) { obj.geometry.dispose(); obj.material.dispose(); }
    mesh.customDepthMaterial?.dispose();
    skeleton.dispose();
    sun.shadow.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }, { once:true });
  function drape(actor, palette, base, offset, pressure, volume) {
    const wrist = wrists[actor], sleeve = sleeves[actor];
    wrist.pose(palette,base,volume);
    sleeve.pose(palette,base,pressure);
    for (const belt of belts[actor]) {
      belt.pose(palette, base);
      geometry.attributes.position.addUpdateRange(belt.start, belt.size);
      geometry.attributes.normal.addUpdateRange(belt.start, belt.size);
    }
    const s = offset !== undefined && actor ? -1 : 1;
    skeleton.bones[134+actor].matrixWorld.makeScale(s,-s,1)
      .setPosition(0,s*(offset ?? 0),offset === undefined ? 0 : -2.75);
    for (const a of [geometry.attributes.position,geometry.attributes.normal]) {
      a.addUpdateRange(wrist.start,wrist.size);
      a.addUpdateRange(sleeve.start,sleeve.size);
      a.needsUpdate = true;
    }
  }
  return { bones:skeleton.bones, aim, drape };
}

export async function mountStudy({ canvas, video, slug, cast, profiles, opponentWins, signal, openingPose, fixedPose }) {
  const fixed = fixedPose === 'first' || fixedPose === 'last' || fixedPose === 'seated';
  const previous = !fixed && openingPose?.slug;
  const byRole = pair => opponentWins && pair ? [pair[1], pair[0]] : pair;
  const roles = byRole(cast);
  const [table, grips, take, prior, portraits, ...blocks] = await Promise.all([
    import('../../unreal/ArmbarWeb/Source/ArmbarWeb/SleeveContacts.inl?raw'),
    import('../../unreal/ArmbarWeb/Source/ArmbarWeb/WristContacts.inl?raw'),
    load('take-' + slug), previous ? load('take-' + previous) : null,
    studyPortraits(byRole(profiles), signal),
    ...parts(roles[0],0), ...parts(roles[1],1),
  ]);
  if (signal.aborted) return;
  const read = (data, id) => readStudy(data, sleeveContacts(table.default, id), wristContacts(grips.default, id));
  const study = read(take, slug);
  const { count, fps } = study;
  let sample = fixedPose === 'seated' ? () => seatedGuardFrame(study) : frame => studyFrame(study, frame);
  if (prior) {
    const before = read(prior, previous);
    const swap = Boolean(openingPose.opponentWins) !== Boolean(opponentWins);
    const opening = openingPose.seated ? seatedGuardFrame(before, swap)
      : studyFrame(before, openingPose.end ? before.count - 1 : 0, swap);
    sample = studyHandoff(opening, study);
  }
  const { bones, aim, drape } = makeStage(canvas,blocks,signal,'film',portraits);
  let frame = -1, tick;
  function draw() {
    const next = fixed ? (fixedPose === 'last' ? count - 1 : 0)
      : Math.min(count-1, Math.max(0, Math.floor(video.currentTime*fps + .0001)));
    if (next === frame) return;
    frame = next;
    const { pose: m, camera, pressure, volume } = sample(frame);
    for (let i=0; i<134; i++) {
      const j = i*12;
      bones[i].matrixWorld.set(m[j],-m[j+1],m[j+2],m[j+3],
        -m[j+4],m[j+5],-m[j+6],-m[j+7], m[j+8],-m[j+9],m[j+10],m[j+11], 0,0,0,1);
    }
    drape(0, m, 0, undefined, pressure?.[0], volume?.[0]);
    drape(1, m, 65*12, undefined, pressure?.[1], volume?.[1]);
    aim(camera[0], camera[1], camera[2], .92*camera[3]/Math.tan(18.5*Math.PI/180), camera[4], camera[5]);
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
  };
  draw();
  canvas.dataset.lead = roles[0].split('.')[0];
  canvas.dataset.other = roles[1].split('.')[0];
  if (portraits) canvas.dataset.profileHeads = portraits.map(view => view?.id ?? '-').join('|');
  canvas.dataset.ready = 'true';
  if (fixed) return;
  signal.addEventListener('abort',dispose,{ once:true });
  for (const e of events) video.addEventListener(e,start);
  start();
}

// The recorded waist tips forward into a crouch. Pivot both hanging ends
// under the knot so they hang in front of the thighs. Carry the rank tape
// and normals through the same rigid turns, always from their rest pose.
export function prepareStandingBelt(positions, normals) {
  const ends = [];
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i+1] < 21 && positions[i+2] < 100) ends.push(i);
  }
  fitVictoryBelt(positions);
  const rest = positions.slice(), normal = normals.slice();
  return (palette, base) => {
    const waist = base + 2*12;
    const lean = Math.atan2(-palette[waist+9], palette[waist+10]);
    // As the lead knee closes on the jacket, let both ends settle to its side.
    const swing = .34 + .6*lean, bank = .75*Math.max(0, lean - .15);
    const s = Math.sin(swing), c = Math.cos(swing), sb = Math.sin(bank), cb = Math.cos(bank);
    for (const i of ends) {
      const root = Math.sign(rest[i])*1.8;
      const x = rest[i]-root, y = rest[i+1]-20, z = rest[i+2]-100.85;
      const up = sb*x + cb*z;
      positions[i] = root + cb*x - sb*z;
      positions[i+1] = 20 + c*y + s*up;
      positions[i+2] = 100.85 - s*y + c*up;
      const nz = sb*normal[i] + cb*normal[i+2];
      normals[i] = cb*normal[i] - sb*normal[i+2];
      normals[i+1] = c*normal[i+1] + s*nz;
      normals[i+2] = -s*normal[i+1] + c*nz;
    }
  };
}

const lowGuard = id => id === 'wrestling' || id === 'greeting' || id === 'sambo';
const foldedSleeves = { crouch: true };
export const guardSleeves = id => lowGuard(id) ? foldedSleeves : undefined;

// Tuck loose ends toward the crown (169 cm in bind space) as the collar
// rises behind the neck. The greeting opens and closes in wrestling guard,
// so those poses need the same fit. Scalp vertices stay on the head joint.
export function standingHairFit(hair, id) {
  const crouch = lowGuard(id);
  let height = 1;
  if (hair === 'curly-bob' || hair === 'straight-bangs') height = crouch ? .65 : .8;
  if (hair === 'messy-bob') height = crouch ? .65 : .94;
  if (crouch && hair === 'updo-buns') height = .74;
  if (crouch && (hair === 'braided-updo' || hair === 'layered-bob')) height = .89;
  return height === 1 ? null : new THREE.Matrix4().makeScale(1, 1, height).setPosition(0, 0, 169 * (1-height));
}

// One palette per guard. A partner can take any other guard independently,
// including the same one with a different breathing phase.
async function standingTrack(id, look) {
  const data = await load(id, stanceAssets.files);
  const frames = data.byteLength / (67*12*4);
  if (!Number.isInteger(frames) || frames < 24) throw new Error('Invalid stance');
  return { id, frames, palette:new Float32Array(data), tips: standingHairFit(look.split('.')[1], id) };
}

export function poseGuard(bones, track, frame, actor, offset, drape) {
  drape?.(actor, track.palette, frame*67*12, offset, guardSleeves(track.id));
  const m = track.palette;
  const s = actor ? -1 : 1;
  for (let i=0; i<67; i++) {
    // Technique tracks use slot 0 for hair contact. In the standing tracks
    // that slot is a fixed root, so the tips follow the head with the scalp.
    const j = (frame*67 + (i === 0 ? 54 : i))*12;
    const k = i < 65 ? actor*65+i : 130+actor*2+(i-65);
    bones[k].matrixWorld.set(s*m[j], -s*m[j+1], s*m[j+2], s*m[j+3],
      -s*m[j+4], s*m[j+5], -s*m[j+6], s*(offset-m[j+7]),
      m[j+8], -m[j+9], m[j+10], m[j+11]-2.75, 0,0,0,1);
  }
  if (track.tips) bones[actor*65].matrixWorld.multiply(track.tips);
}

function drawStanceCard({ bones, aim, drape }, track) {
  poseGuard(bones, track, 0, 0, 0, drape);
  const [x,y,z,distance,yaw,pitch] = stanceAssets.cards[track.id];
  aim(x,y,z-2.75,distance,yaw*Math.PI/180,pitch*Math.PI/180);
}

export async function renderStanceCard(canvas, cast, id, signal) {
  const [track, ...blocks] = await Promise.all([standingTrack(id, cast[0]), ...parts(cast[0],0)]);
  if (signal.aborted) return;
  drawStanceCard(makeStage(canvas, blocks, signal, 'card'), track);
}

// Share one wardrobe and canvas across the stance picker. The opponent
// list only needs the selected guard from each rival's first-frame pack.
export async function renderStancePortraits(look, signal, onlyId) {
  const ids = Object.keys(stanceAssets.cards);
  const stride = 67 * 12;
  const poses = fetch(new URL('../assets/stance-card-poses.bin', import.meta.url), { signal, cache: 'force-cache' })
    .then(response => {
      if (!response.ok) throw new Error('Stance poses unavailable');
      return response.arrayBuffer();
    });
  const [data, ...blocks] = await Promise.all([poses, ...parts(look, 0)]);
  signal.throwIfAborted();
  if (data.byteLength !== ids.length * stride * 4) throw new Error('Invalid stance poses');
  const canvas = document.createElement('canvas');
  const stage = makeStage(canvas, blocks, signal, 'card');
  const gl = canvas.getContext('webgl2');
  const portraits = {};
  for (const [index, id] of ids.entries()) {
    if (onlyId && id !== onlyId) continue;
    signal.throwIfAborted();
    const palette = new Float32Array(data, index * stride * 4, stride);
    drawStanceCard(stage, { id, palette, tips: standingHairFit(look.split('.')[1], id) });
    if (!gl || gl.isContextLost()) throw new Error('Stance camera unavailable');
    portraits[id] = await new Promise(resolve => canvas.toBlob(resolve));
    if (!portraits[id]) throw new Error('Stance portrait unavailable');
  }
  return portraits;
}

// A solo, transparent 4:5 portrait uses the same cast and gi fitting as the
// match. Keep the last draw on the canvas until the result is dismissed.
export async function mountVictory({ canvas, look, signal, reducedMotion, done }) {
  const [track, ...blocks] = await Promise.all([standingTrack('boxing', look), ...parts(look, 0)]);
  if (signal.aborted) return;
  const { bones, aim, drape } = makeStage(canvas, blocks, signal, 'victory');
  const { fps } = stanceAssets;
  const last = VICTORY_SECONDS * fps;
  let tick, started, frame = -1;
  function draw(next) {
    if (frame === next) return;
    frame = next;
    const t = frame / fps;
    const palette = victoryPose(track.palette, t);
    poseGuard(bones, { palette, tips: track.tips }, 0, 0, 0, drape);
    const lift = THREE.MathUtils.smoothstep(t, .05, .86);
    const settle = THREE.MathUtils.smoothstep(t, .9, 3.9);
    aim(1, 6, 124 + 8*lift, 241 - 11*settle, (97 - 8*settle)*Math.PI/180, -.045);
    canvas.dataset.frame = String(frame);
  }
  function animate(now) {
    if (signal.aborted) return;
    started ??= now;
    draw(Math.min(last, Math.floor((now-started)*fps/1000)));
    if (frame < last) tick = requestAnimationFrame(animate);
    else done?.();
  }
  draw(reducedMotion ? last : 0);
  canvas.dataset.lead = look.split('.')[0];
  canvas.dataset.ready = 'true';
  if (reducedMotion) { done?.(); return; }
  signal.addEventListener('abort', () => cancelAnimationFrame(tick), { once: true });
  tick = requestAnimationFrame(animate);
}

// The near fighter's back foot steps toward the front camera in Sambo and
// the greeting. Lower that camera's target while keeping tall guards in view.
export function standingCamera(view) {
  const front = view === 'front';
  return [0, 0, front ? 72 : 81, front ? 382 : 341,
    (front ? 136 : 175)*Math.PI/180, (front ? 12 : 9)*Math.PI/180];
}

export async function mountStanding({canvas, cast, signal, done, fail}) {
  const blocks = await Promise.all([...parts(cast[0],0), ...parts(cast[1],1)]);
  if (signal.aborted) return;
  const { bones, aim, drape } = makeStage(canvas, blocks, signal, 'standing');
  const { spacing, fps } = stanceAssets;
  let tick, start, elapsed = 0, prior = -1, revision = 0;
  let player, rival, camera = 'side', playing = false, finished = false;
  function draw() {
    const sample = Math.floor(elapsed*fps/1000);
    if (prior === sample || !player) return;
    prior = sample;
    const greeting = player.id === 'greeting';
    const frame = greeting ? Math.min(sample,player.frames-1) : sample % player.frames;
    const other = greeting ? frame : (sample + Math.floor(rival.frames*.37)) % rival.frames;
    poseGuard(bones, player, frame, 0, spacing, drape);
    poseGuard(bones, rival, other, 1, spacing, drape);
    aim(...standingCamera(camera));
    canvas.dataset.frame = String(frame);
    canvas.dataset.rivalFrame = String(other);
    canvas.dataset.ready = 'true';
    if (greeting && frame === player.frames-1 && !finished) {
      finished = true;
      done();
    }
  }
  function animate(time) {
    if (signal.aborted || !playing || document.hidden || finished || !player) return;
    if (start != null) elapsed += Math.max(0,Math.min(time-start,125));
    start = time;
    draw();
    if (!finished) tick = requestAnimationFrame(animate);
  }
  function sync() {
    cancelAnimationFrame(tick);
    start = null;
    if (playing && !document.hidden && !finished && player) tick = requestAnimationFrame(animate);
  }
  const resize = new ResizeObserver(() => {
    if (!signal.aborted && !finished) { prior = -1; draw(); }
  });
  resize.observe(canvas);
  signal.addEventListener('abort', () => resize.disconnect(), {once:true});
  document.addEventListener('visibilitychange',sync,{ signal });
  signal.addEventListener('abort', () => cancelAnimationFrame(tick), {once:true});
  return {
    play(value) { playing = value; sync(); },
    view(value) { camera = value; prior = -1; draw(); },
    async select(first, second) {
      const current = ++revision;
      try {
        const tracks = await Promise.all([standingTrack(first,cast[0]),standingTrack(second,cast[1])]);
        if (signal.aborted || current !== revision) return;
        [player,rival] = tracks;
        canvas.dataset.playerStance = first;
        canvas.dataset.opponentStance = second;
        canvas.dataset.frames = String(player.frames);
        canvas.dataset.lead = cast[0].split('.')[0];
        canvas.dataset.other = cast[1].split('.')[0];
        elapsed = 0;
        prior = -1;
        draw();
        sync();
        return true;
      } catch (error) {
        if (current === revision && !signal.aborted) fail(error);
      }
    }
  };
}
