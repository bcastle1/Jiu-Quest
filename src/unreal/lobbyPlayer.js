import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer,
  PCFShadowMap, Mesh, PlaneGeometry, MeshBasicMaterial, CanvasTexture, Vector3, Vector4, Matrix4 } from 'three';
import { createLobbyAthlete } from './lobbyAthlete.js';
import { createLobbyRoom } from './lobbyRoom.js';
import { atDesk, facingScreen, lobbyState, lobbyView, stepLobby } from './lobbyWalk.js';

// The desk attendant is part of the scenery, never a fake online opponent.
const host = { look: 'unreal', athleteFace: 'cameron', athleteHair: '360-waves',
  giTop: '#f8fbff', giPants: '#151922', emblem: 'phoenix' };

// Keep live type legible in both renderers. Map the board's 960 x 540
// surface directly onto the four corners of the right-wall display.
function wallProjector(screen, camera, world) {
  const projection = new Matrix4();
  const origin = new Vector4(), across = new Vector4(), down = new Vector4();
  return () => {
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    origin.set(838,418,-224,1).applyMatrix4(projection);
    across.set(0,0,448/960,0).applyMatrix4(projection);
    down.set(0,-252/540,0,0).applyMatrix4(projection);
    const closest = origin.w + Math.min(0, across.w * 960) + Math.min(0, down.w * 540);
    screen.hidden = closest <= 1;
    if (screen.hidden) return;
    const column = v => [
      (v.x + v.w) * world.clientWidth / 2, (v.w - v.y) * world.clientHeight / 2, 0, v.w
    ];
    screen.style.transform = 'matrix3d(' + [...column(across),...column(down),0,0,1,0,...column(origin)].join(',') + ')';
  };
}

function webPlayer(world, room, player, attendant, camera) {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  const scene = new Scene();
  renderer.setPixelRatio(Math.min(1.7, window.devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const key = new DirectionalLight(0xffeed8, 1.75);
  key.position.set(320, 850, 260);
  key.castShadow = true;
  Object.assign(key.shadow.camera, { left: -1120, right: 1120, top: 1130, bottom: -1130, near: 5, far: 2400 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.normalBias = .7;
  const shade = document.createElement('canvas');
  shade.width = shade.height = 96;
  const ctx = shade.getContext('2d');
  const fill = ctx.createRadialGradient(48,48,1,48,48,48);
  fill.addColorStop(0, '#000b');
  fill.addColorStop(1, '#0000');
  ctx.fillStyle = fill;
  ctx.fillRect(0,0,96,96);
  const shadow = new Mesh(new PlaneGeometry(94,76).rotateX(-Math.PI/2),
    new MeshBasicMaterial({ map: new CanvasTexture(shade), transparent: true, depthWrite: false }));
  scene.add(new HemisphereLight(0xfff8ed,0x9daeca,1.85), key, room.mesh, attendant.mesh, player.mesh, shadow);
  world.append(renderer.domElement);
  const size = new ResizeObserver(() => renderer.setSize(world.clientWidth, world.clientHeight, false));
  size.observe(world);
  return {
    draw(p, view) {
      player.mesh.position.set(p.x,p.y,p.z);
      player.mesh.rotation.y = -p.facing;
      shadow.position.set(p.x,1.1,p.z);
      shadow.material.opacity = 1 - p.air * .6;
      renderer.render(scene,camera);
    },
    dispose() {
      size.disconnect();
      key.shadow.dispose();
      shadow.geometry.dispose();
      shadow.material.map.dispose();
      shadow.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

// The iframe's Shipping build pulls the mesh data into its own memory.
// Only numeric geometry and the camera cross the renderer boundary.
function unrealPlayer(world, room, player, attendant, update, report, fail) {
  const frame = document.createElement('iframe');
  frame.title = 'Unreal Engine tournament hall';
  frame.tabIndex = -1;
  frame.allow = 'cross-origin-isolated';
  const desk = attendant.mesh.geometry;
  desk.rotateY(Math.PI).translate(0,0,-697);
  const parts = [[room.mesh.geometry, desk], [player.mesh.geometry]];
  let active = true, started = false;
  let timer;
  function delayed() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (active && !started) fail(); }, 55000);
  }
  const api = {
    progress(percent) { if (active && !started) { delayed(); report(percent); } },
    fail() { if (active) fail(); },
    sizes(buffer, offset) {
      if (!active) return false;
      const sizes = new Int32Array(buffer, offset, 4);
      parts.forEach((group, part) => {
        sizes[part*2] = group.reduce((n, g) => n + g.attributes.position.count, 0);
        sizes[part*2+1] = group.reduce((n, g) => n + g.index.count, 0);
      });
      return true;
    },
    mesh(buffer, part, positions, normals, colors, triangles) {
      if (!active) return false;
      let base = 0, index = 0;
      for (const g of parts[part]) {
        const { position, normal, color } = g.attributes;
        new Float32Array(buffer, positions + 12 * base, position.count * 3).set(position.array);
        new Float32Array(buffer, normals + 12 * base, normal.count * 3).set(normal.array);
        const out = new Uint8ClampedArray(buffer, colors + 4 * base, position.count * 4);
        for (let i = 0; i < position.count; ++i) {
          out[i*4] = color.getZ(i) * 255;
          out[i*4+1] = color.getY(i) * 255;
          out[i*4+2] = color.getX(i) * 255;
          out[i*4+3] = 255;
        }
        const indices = new Int32Array(buffer, triangles + 4 * index, g.index.count);
        for (let i = 0; i < indices.length; ++i) indices[i] = g.index.array[i] + base;
        base += position.count;
        index += indices.length;
      }
      return true;
    },
    frame(buffer, offset, positions, normals) {
      if (!active || document.hidden) return 0;
      const sample = update();
      if (!sample) return 0;
      const { p, view } = sample;
      new Float32Array(buffer, offset, 11).set([p.x,p.y,p.z,p.facing * 180/Math.PI,...view.eye,...view.aim,view.hfov]);
      const { position, normal } = player.mesh.geometry.attributes;
      new Float32Array(buffer, positions, position.count * 3).set(position.array);
      new Float32Array(buffer, normals, normal.count * 3).set(normal.array);
      if (!started) {
        started = true;
        clearTimeout(timer);
        frame.style.visibility = 'visible';
        report(100);
      }
      return 2;
    },
  };
  window.jqLobby = api;
  frame.style.visibility = 'hidden';
  frame.src = '/lobby/engine/index.html';
  world.append(frame);
  delayed();
  return {
    dispose() {
      active = false;
      clearTimeout(timer);
      if (window.jqLobby === api) delete window.jqLobby;
      try { frame.contentWindow?.shutdownLobby?.(); } finally { frame.remove(); }
    },
  };
}

export async function startHall(world, fighter, rank, input, unreal, events, signal) {
  const p = lobbyState();
  const camera = new PerspectiveCamera(55, 1, 2, 4200);
  const point = new Vector3();
  // Project the lid, hinge and keyboard onto the same camera used to draw
  // the room. The target stays on the laptop as the player turns or jumps.
  const terminal = events.terminal;
  const projectWall = wallProjector(events.wall, camera, world);
  function placeTerminal() {
    let left = 1, right = -1, top = -1, bottom = 1;
    for (const x of [-33,33]) for (const [y,z] of [[154,-562],[113,-556],[113,-522]]) {
      point.set(x,y,z).project(camera);
      if (point.z > 1 || point.z < -1) { terminal.hidden = true; return; }
      left = Math.min(left, point.x);
      right = Math.max(right, point.x);
      top = Math.max(top, point.y);
      bottom = Math.min(bottom, point.y);
    }
    terminal.hidden = right < -.95 || left > .95 || bottom > .8 || top < -.8;
    terminal.style.left = (1 + (left + right) / 2) * 50 + '%';
    terminal.style.top = (1 - (top + bottom) / 2) * 50 + '%';
    terminal.style.width = (right - left) * 50 + '%';
    terminal.style.height = (top - bottom) * 50 + '%';
  }
  let player, attendant, room, renderer, last, near = false, atScreen = false, raf, ready = false;
  const release = () => {
    cancelAnimationFrame(raf);
    renderer?.dispose();
    player?.dispose();
    attendant?.dispose();
    room?.dispose();
  };
  const update = () => {
    const now = performance.now();
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    if (signal.aborted || !world.clientHeight || !world.clientWidth || input.paused || document.hidden) return;
    p.yaw += input.dx;
    p.pitch = Math.max(.12, Math.min(.77, p.pitch + input.dy));
    input.dx = input.dy = 0;
    const pressed = code => Number(input.keys.has(code));
    input.forward = pressed('KeyW') - pressed('KeyS');
    input.right = pressed('KeyD') - pressed('KeyA');
    stepLobby(p, input, dt);
    input.jump = false;
    player.pose(p);
    const view = lobbyView(p, world.clientWidth / world.clientHeight);
    camera.position.set(...view.eye);
    camera.lookAt(...view.aim);
    camera.aspect = world.clientWidth / world.clientHeight;
    camera.fov = view.verticalFov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    projectWall();
    const reading = facingScreen(p);
    if (atScreen !== reading) {
      atScreen = reading;
      input.atScreen = atScreen;
      if (atScreen && document.pointerLockElement === world) document.exitPointerLock();
    }
    if (near !== atDesk(p)) {
      near = atDesk(p);
      if (near && document.pointerLockElement === world) document.exitPointerLock();
      events.near(near);
    }
    if (near) placeTerminal();
    else terminal.hidden = true;
    if (!ready) {
      world.dataset.ready = 'true';
      ready = true;
      events.ready();
    }
    for (const key of ['x','y','z','yaw']) world.dataset[key] = p[key].toFixed(3);
    return { p, view };
  };
  try {
    player = await createLobbyAthlete(fighter, rank, signal);
    attendant = await createLobbyAthlete(host, { belt: 'black', stripes: 2 }, signal);
    signal.throwIfAborted();
    room = createLobbyRoom();
    if (unreal) {
      renderer = unrealPlayer(world, room, player, attendant, update, events.progress, events.fallback);
    } else {
      attendant.mesh.position.set(0,0,-697);
      attendant.mesh.rotation.y = Math.PI;
      renderer = webPlayer(world, room, player, attendant, camera);
      const tick = () => {
        const frame = update();
        if (frame) renderer.draw(frame.p, frame.view);
        raf = requestAnimationFrame(tick);
      };
      tick();
    }
    signal.addEventListener('abort', release, { once: true });
  } catch (error) {
    release();
    if (!signal.aborted) throw error;
  }
}
