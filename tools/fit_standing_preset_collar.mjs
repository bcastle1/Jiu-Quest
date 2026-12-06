// Repair the part of the raised standing collar intersected by a replacement neck mesh.
// Coordinates are in the final 1620×1080 crop of the approved paired pose.
import assert from 'node:assert/strict';

export function fitStandingPresetCollar({ role, width, base, jacket, cleanBase, cleanJacket, commonBase, commonJacket, hair }) {
  const near = role === 'lead';
  const anchorX = near ? 544 : 1053;
  const anchorY = near ? 247 : 229;
  const direction = near ? 1 : -1;
  const cols = 101;
  const rows = 56;
  const offset = (col, row) => (anchorY - 18 + row) * width + anchorX - 50 + col;
  let core = new Uint8Array(rows * cols);
  for (let row = 11; row < 51; row++) {
    for (let col = 1; col < cols - 1; col++) {
      const green = 3 * offset(col, row) + 1;
      if ((col - 50) * direction < 4 && commonJacket[green] - cleanJacket[green] > 70 && cleanJacket[green] < 75) {
        core[row * cols + col] = 1;
      }
    }
  }
  for (let i = 0; i < 2; i++) {
    const wider = core.slice();
    for (let k = cols + 1; k < core.length - cols - 1; k++) {
      wider[k] |= core[k - 1] | core[k + 1] | core[k - cols] | core[k + cols];
    }
    core = wider;
  }
  // Gaussian edge coverage at sigma 0.56 pixels. The surrounding captured hair stays in front.
  const weights = [-2, -1, 0, 1, 2].map((n) => Math.exp(-0.5 * (n / 0.56) ** 2));
  const normal = weights.reduce((a, b) => a + b) ** 2;
  let registered = 0, visible = 0;
  const adjustedBase = Buffer.from(base);
  const adjustedJacket = Buffer.from(jacket);
  const channel = (value) => Math.max(0, Math.min(255, Math.round(value)));
  for (let row = 2; row < rows - 2; row++) {
    for (let col = 2; col < cols - 2; col++) {
      const p = offset(col, row), k = 3 * p;
      if (Math.max(commonBase[k], commonBase[k + 1], commonBase[k + 2]) > 24 && commonJacket[k + 1] < 20) continue;
      let coverage = 0;
      for (let y = -2; y <= 2; y++) {
        for (let x = -2; x <= 2; x++) coverage += core[(row + y) * cols + col + x] * weights[y + 2] * weights[x + 2];
      }
      coverage /= normal;
      registered += coverage;
      const amount = coverage * (hair ? 1 - hair[p] / 255 : 1);
      visible += amount;
      for (let c = k; c < k + 3; c++) {
        adjustedBase[c] = channel(base[c] + amount * (commonBase[c] - cleanBase[c]));
        adjustedJacket[c] = channel(jacket[c] + amount * (commonJacket[c] - cleanJacket[c]));
      }
    }
  }
  assert.ok(registered > 100 && registered < 800, 'Unexpected registered collar area for ' + role);
  return { base: adjustedBase, jacket: adjustedJacket, registered: Math.round(registered), visible: Math.round(visible) };
}
