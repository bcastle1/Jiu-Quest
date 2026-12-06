// Repair the part of the raised standing collar intersected by a replacement neck mesh.
// Coordinates are in the final 1620×1080 crop of the approved paired pose.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function loadStandingCollarPhotograph(measured, darkSha, lightSha, sharp) {
  assert.deepEqual([measured.sources.base,measured.sources.white],[darkSha,lightSha]);
  const [,,w,h]=measured.box;
  const photograph={box:measured.box};
  for (const part of ['base','jacket']) {
    if (!measured[part]) {assert.equal(measured.pixels,0);continue;}
    const bytes=await readFile(measured[part].file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),measured[part].sha256);
    const {data,info}=await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height,info.channels],[w,h,4]);
    photograph[part]=data;
  }
  return photograph;
}

export function fitStandingPresetCollar({ role, width, base, jacket, cleanBase, cleanJacket, commonBase, commonJacket, hair, registration, photograph }) {
  const near = role === 'lead';
  const [anchorX, anchorY] = registration?.anchor ?? (near ? [544,247] : [1053,229]);
  const direction = registration?.direction ?? (near ? 1 : -1);
  const region = registration?.region;
  const left=Math.min(anchorX-50,region ? region[0]-3 : anchorX-50);
  const top=Math.min(anchorY-18,region ? region[1]-3 : anchorY-18);
  const cols=Math.max(anchorX+51,region ? region[0]+region[2]+3 : anchorX+51)-left;
  const rows=Math.max(anchorY+38,region ? region[1]+region[3]+3 : anchorY+38)-top;
  const offset = (col, row) => (top+row)*width+left+col;
  let core = new Uint8Array(rows * cols);
  for (let row = region ? 2 : 11; row < (region ? rows-2 : 51); row++) {
    for (let col = 1; col < cols - 1; col++) {
      const green = 3 * offset(col, row) + 1;
      if (region) {
        const x=left+col, y=top+row;
        if (x<region[0] || y<region[1] || x>=region[0]+region[2] || y>=region[1]+region[3]) continue;
      }
      if ((left+col-anchorX)*direction < 4 && commonJacket[green] - cleanJacket[green] > 70 && cleanJacket[green] < 75) {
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
  const patch = Buffer.alloc(rows*cols);
  const adjustedBase = Buffer.from(base);
  const adjustedJacket = Buffer.from(jacket);
  const channel = (value) => Math.max(0, Math.min(255, Math.round(value)));
  for (let row = 2; row < rows - 2; row++) {
    for (let col = 2; col < cols - 2; col++) {
      const p = offset(col, row), k = 3 * p;
      if (!photograph && Math.max(commonBase[k], commonBase[k + 1], commonBase[k + 2]) > 24 && commonJacket[k + 1] < 20) continue;
      let coverage = 0;
      let photoIndex;
      if (photograph) {
        const [px,py,w,h] = photograph.box;
        const x=left+col-px, y=top+row-py;
        if (!photograph.base || x<0 || y<0 || x>=w || y>=h) continue;
        photoIndex = 4*(y*w+x);
        coverage = photograph.base[photoIndex+3]/255;
      } else {
        for (let y = -2; y <= 2; y++) {
          for (let x = -2; x <= 2; x++) coverage += core[(row + y) * cols + col + x] * weights[y + 2] * weights[x + 2];
        }
        coverage /= normal;
      }
      patch[row*cols+col] = Math.round(255*coverage);
      registered += coverage;
      const amount = coverage * (hair ? 1 - hair[p] / 255 : 1);
      visible += amount;
      for (let c = k; c < k + 3; c++) {
        const dark = photograph ? photograph.base[photoIndex+c-k] : commonBase[c];
        const light = photograph ? photograph.jacket[photoIndex+c-k] : commonJacket[c];
        adjustedBase[c] = channel(base[c] + amount * (dark - cleanBase[c]));
        adjustedJacket[c] = channel(jacket[c] + amount * (light - cleanJacket[c]));
      }
    }
  }
  const [minArea, maxArea] = registration?.area ?? [100,800];
  assert.ok(registered >= minArea && registered < maxArea, 'Unexpected registered collar area for ' + role + ': ' + registered);
  return { base: adjustedBase, jacket: adjustedJacket, registered: Math.round(registered), visible: Math.round(visible),
    mask: {data:patch, width:cols,height:rows,box:[left,top,cols,rows]} };
}
