import * as THREE from 'three';

// Orthographic renders of DojoStage.cs. The first three strips are the sign,
// belt display and opposite wall. The square below them is the empty mat.
const studioUrl = '/assets/arena/dojo/studio-95cf8ea0b1e1.webp';
const wallRows = 468;
const atlasHeight = wallRows * 3 + 1536;

function surface(width, height, top, bottom, inset = 0) {
  const geometry = new THREE.PlaneGeometry(width, height);
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    const x = inset + (1 - 2 * inset) * uv.getX(i);
    const y = bottom + (top - bottom) * uv.getY(i);
    uv.setXY(i, x, 1 - y / atlasHeight);
  }
  return geometry;
}

// The room stays fixed as the technique camera moves. Only the floor receives
// the athletes' shadows. Keep the simple mat if the optional texture fails.
export function loadStudio(signal, onReady) {
  const map = new THREE.TextureLoader().load(studioUrl, () => {
    if (signal.aborted) return;
    const room = new THREE.Group();
    const walls = new THREE.MeshBasicMaterial({ map });
    const floor = new THREE.MeshStandardMaterial({ map, color: 0xdddddd, roughness: .96 });
    const half = 640;
    for (const [side, strip] of [0, 1, 0, 2].entries()) {
      const row = strip * wallRows;
      const panel = surface(2 * half, 352, row + 8, row + 460);
      panel.rotateX(Math.PI / 2).translate(0, half, 176).rotateZ(side * Math.PI / 2);
      room.add(new THREE.Mesh(panel, walls));
    }
    // Stop at the inside edge of the furniture, already on the wall panels.
    const mat = new THREE.Mesh(surface(2 * half, 2 * half, 1532, 2812, 128 / 1536), floor);
    mat.receiveShadow = true;
    room.add(mat);
    room.position.z = -3;
    room.rotation.z = -THREE.MathUtils.degToRad(85);
    signal.addEventListener('abort', () => {
      for (const mesh of room.children) mesh.geometry.dispose();
      walls.dispose();
      floor.dispose();
    }, { once: true });
    onReady(room);
  });
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  signal.addEventListener('abort', () => map.dispose(), { once: true });
}
