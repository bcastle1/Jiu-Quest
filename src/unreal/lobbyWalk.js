// Centimetres, with the entrance on +Z and the registration desk on -Z.
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const tau = 2 * Math.PI;
export function lobbyState() {
  return { x: 0, y: 0, z: 420, yaw: 0, facing: 0, pitch: .21, vertical: 0,
    phase: 0, time: 0, forward: 0, right: 0, air: 0 };
}

export function stepLobby(p, input, seconds) {
  const duration = clamp(seconds, 0, .12);
  const length = Math.max(1, Math.hypot(input.forward, input.right));
  const forward = input.forward / length, right = input.right / length;
  if (input.jump && p.y === 0) p.vertical = 344;
  // Substep so a slow frame cannot carry the player through the desk.
  for (let left = duration; left > 0; left -= 1 / 90) {
    const dt = Math.min(left, 1 / 90);
    p.time += dt;
    if (input.focus) {
      const target = input.focus === 'board' ? Math.atan2(838 - p.x, p.z) : Math.atan2(-p.x, p.z + 559);
      const delta = Math.atan2(Math.sin(target - p.yaw), Math.cos(target - p.yaw));
      if (Math.abs(delta) < .002) {
        p.yaw = target;
        input.focus = null;
      } else p.yaw += delta * (1 - Math.exp(-8 * dt));
    }
    const response = 1 - Math.exp(-16 * dt);
    p.forward += (forward - p.forward) * response;
    p.right += (right - p.right) * response;
    if (forward || right) {
      const angle = p.yaw - p.facing;
      p.facing += Math.atan2(Math.sin(angle), Math.cos(angle)) * response;
    }
    const s = Math.sin(p.yaw), c = Math.cos(p.yaw);
    const speed = (p.forward < 0 ? 170 : 218) * dt;
    const toX = p.x + (s * p.forward + c * p.right) * speed;
    const toZ = p.z + (s * p.right - c * p.forward) * speed;
    let x = clamp(toX, -765, 765);
    let z = clamp(toZ, -715, 715);
    // The counter and staff area behind it are solid. Slide along an edge.
    if (Math.abs(x) < 294 && z < -486) {
      if (p.z >= -486) z = -486;
      else x = Math.sign(p.x) * 294;
    }
    if (x !== toX || z !== toZ) {
      // Plant the feet at contact and retain only the motion along the edge.
      const vx = (x - p.x) / speed, vz = (z - p.z) / speed;
      p.forward = s * vx - c * vz;
      p.right = c * vx + s * vz;
    }
    p.phase = (p.phase + Math.hypot(x - p.x, z - p.z) * tau / 125) % tau;
    p.x = x;
    p.z = z;
    p.y = Math.max(0, p.y + p.vertical * dt - 490 * dt * dt);
    p.vertical = p.y ? p.vertical - 980 * dt : 0;
    p.air = Math.min(1, p.y / 38);
  }
}

export function atDesk(p) {
  return Math.hypot(p.x, p.z + 559) < 225;
}

export function facingScreen(p) {
  const distance = Math.hypot(838 - p.x, p.z);
  return distance < 420 && ((838 - p.x) * Math.sin(p.yaw) + p.z * Math.cos(p.yaw)) / distance > .72;
}

// The same camera is used by WebGL and Unreal. Keep the boom inside the
// walls and above the counter even when the player backs into a corner.
export function lobbyView(p, aspect) {
  const dx = -Math.sin(p.yaw), dz = Math.cos(p.yaw);
  const reach = (origin, delta, limit) => (limit - Math.sign(delta) * origin) / Math.max(.0001, Math.abs(delta));
  const distance = Math.min(338, reach(p.x, dx, 821), reach(p.z, dz, 768));
  const lift = p.y * .44;
  const eyeY = Math.max(190, 138 + Math.tan(p.pitch) * distance) + lift + Math.max(0, 146 - distance) * .8;
  const focus = Math.max(0, 338 - distance) * .23;
  const verticalFov = (aspect < .9 ? 64 : 55) + (338 - distance) * .096;
  const hfov = Math.atan(Math.tan(verticalFov * Math.PI / 360) * aspect) * 360 / Math.PI;
  const eye = [p.x + dx * distance, eyeY, p.z + dz * distance];
  const aim = [p.x - dx * focus, 138 - focus + lift, p.z - dz * focus];
  // Ease over the shoulder near the keyboard. Looking away hands control
  // straight back to the normal camera without snapping to a new heading.
  const toDesk = Math.hypot(p.x, p.z + 559);
  const dot = (dx * p.x + dz * (p.z + 559)) / toDesk;
  const blend = x => x * x * (3 - 2 * x);
  const over = blend(clamp((360 - toDesk) / 255, 0, 1)) * blend(clamp((dot - .34) / .57, 0, 1));
  eye[0] += (p.x + dx * 124 + dz * 160 - eye[0]) * over;
  eye[2] += (p.z + dz * 124 - dx * 160 - eye[2]) * over;
  eye[1] += (195 + lift - eye[1]) * over;
  aim[0] += (-9 - aim[0]) * over;
  aim[1] += (133 + lift - aim[1]) * over;
  aim[2] += (-551 - aim[2]) * over;
  const dist = Math.hypot(838 - p.x, p.z);
  const facing = (dx * (p.x - 838) + dz * p.z) / dist;
  const watching = blend(clamp((facing - .55) / .4, 0, 1)) * blend(clamp((940 - dist) / 780, 0, 1));
  aim[1] += watching * 96;
  // Ease into a straight-on view as the player approaches the screen.
  // Back up farther in portrait so the points and last update stay in frame.
  const reading = blend(clamp((390 - dist) / 240, 0, 1)) * blend(clamp((facing - .55) / .4, 0, 1));
  const span = clamp(224 / Math.tan(hfov * Math.PI / 360) + 60, 515, 1350);
  eye[0] += (838 - span - eye[0]) * reading;
  eye[1] += (311 + lift - eye[1]) * reading;
  eye[2] *= 1 - reading;
  aim[0] += (838 - aim[0]) * reading;
  aim[1] += (251 + lift - aim[1]) * reading;
  aim[2] *= 1 - reading;
  return { eye, aim, verticalFov, hfov };
}
