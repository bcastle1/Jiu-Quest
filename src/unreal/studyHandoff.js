// Both athletes share the JiuQuest skeleton. The take stores 65 skinning
// matrices per role, followed by two eyes per role, in Unreal centimetres.
const stride = 134 * 12;

export function readStudy(buffer, pressure, volume) {
  const h = new DataView(buffer);
  const count = h.getUint32(8, true), fps = h.getFloat32(12, true);
  if (h.getUint32(0, false) !== 0x4a514142 || h.getUint32(24, true) !== 134 ||
      !count || !(fps > 0) || buffer.byteLength !== 104 + count * (16 + stride * 4)) {
    throw new Error('Invalid technique');
  }
  return {
    count, fps, pressure, volume,
    yaw: h.getFloat32(92, true) * Math.PI / 180, pitch: h.getFloat32(96, true) * Math.PI / 180,
    track: new Float32Array(buffer, 104, count * 4), poses: new Float32Array(buffer, 104 + count * 16),
  };
}

export function studyFrame(take, frame, swap = false) {
  const pose = take.poses.subarray(frame * stride, (frame + 1) * stride);
  const camera = [...take.track.subarray(frame * 4, frame * 4 + 4), take.yaw, take.pitch];
  const pressure = take.pressure?.[frame], volume = take.volume?.[frame];
  if (!swap) return { pose, camera, pressure, volume };
  // The next performer was the partner. Move the whole person, including the
  // eyes and baked garment contacts, into their new slot without mirroring.
  const reversed = new Float32Array(stride);
  for (const [i, j, length] of [[0, 65, 65], [130, 132, 2]]) {
    reversed.set(pose.subarray(i * 12, (i + length) * 12), j * 12);
    reversed.set(pose.subarray(j * 12, (j + length) * 12), i * 12);
  }
  return { pose: reversed, camera, pressure: pressure?.slice().reverse(), volume: volume?.slice().reverse() };
}

const offset = (actor, i) => (i < 65 ? actor * 65 + i : 130 + actor * 2 + i - 65) * 12;

// Hook Sweep has a seated, posted fighter at frame 85 and a standing
// partner at frame 0. Keep both complete rigs, including eyes and gi,
// and give the seated fighter room for both feet in front of the partner.
export function seatedGuardFrame(take, swap = false) {
  const standing = studyFrame(take, 0, swap);
  const seated = studyFrame(take, 85, swap);
  const actor = swap ? 1 : 0;
  const pose = standing.pose.slice();
  for (let joint = 0; joint < 67; joint++) {
    const j = offset(actor, joint);
    pose.set(seated.pose.subarray(j, j + 12), j);
    pose[j + 7] += 58; // Unreal Y, centimetres
  }
  const contacts = key => standing[key]?.map((value, i) => i === actor ? seated[key]?.[i] : value);
  return { pose, camera: [0, 40, 65, 119, -.15, .28], pressure: contacts('pressure'), volume: contacts('volume') };
}

// Hold the previous exchange until the clock advances. Cut to the next
// Unreal take as a complete pair, with its own camera, eyes, cuffs and grips.
// Even length-preserving joint blends can move a wrist through a chest or
// sweep a foot below the mat between two different guard configurations.
export function studyHandoff(opening, take) {
  return frame => frame === 0 ? opening : studyFrame(take, frame);
}
