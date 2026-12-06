// Rebuild transparent cosmetic face views from the checked standing artwork and native facial joints.
// node tools/build_athlete_face_angles.mjs <ClaudeLook/out>
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import {
  standingAnimationAppearance,
  standingGroomCut,
  standingHeadCut
} from '../src/unreal/standingAnimationAppearance.js';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const native = process.argv[2];
const groomOutput = process.argv[3];
if (!native) throw new Error('Supply the native ClaudeLook/out directory.');
const output = '/assets/unreal-athlete/face-angles';
const webRoot = join(repo, 'public');
const sharp = loadSharp();
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const nativeRuns = await readdir(native);
const commonFolder = nativeRuns
  .filter((folder) => folder.startsWith('paired-wardrobe-common-'))
  .sort()
  .at(-1);
const legacy = await json(join(native, commonFolder, 'report.json'));
const registeredPose = await json(
  join(
    native,
    nativeRuns
      .filter((n) => n.startsWith('stance-v4-custom-mateo-'))
      .sort()
      .at(-1),
    'report.json'
  )
);
const actorName = { lead: 'Attacker', other: 'Defender' };
const imagePath = (url) => join(webRoot, url);
const degrees = (radians) => (radians * 180) / Math.PI;
const round = (n) => Math.round(n * 100) / 100;
const minus = (a, b) => a.map((n, i) => n - b[i]);
const unit = (a) => a.map((value) => value / Math.hypot(...a));
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mean = (a, b) => a.map((n, i) => (n + b[i]) / 2);
const viewCrop = { side: [510, 255, 1620, 1080], front: [320, 120, 1920, 1280] };
const landmarkNames = {
  leftEye: 'FACIAL_L_Eye',
  rightEye: 'FACIAL_R_Eye',
  leftEar: 'FACIAL_L_Ear',
  rightEar: 'FACIAL_R_Ear',
  nose: 'FACIAL_C_NoseTip',
  noseBridge: 'FACIAL_C_NoseBridge',
  chin: 'FACIAL_C_Chin1',
  forehead: 'FACIAL_C_Forehead',
  jaw: 'FACIAL_C_Jaw',
  leftCheek: 'FACIAL_L_CheekOuter',
  rightCheek: 'FACIAL_R_CheekOuter',
  leftBrow: 'FACIAL_L_ForeheadOut',
  rightBrow: 'FACIAL_R_ForeheadOut',
  lipUpper: 'FACIAL_C_LipUpper',
  lipLower: 'FACIAL_C_LipLower',
  neck: 'neck_02',
  neckBase: 'neck_01'
};

function physicalCamera(points, camera, spec, box) {
  const origin = mean(points.FACIAL_L_Ear, points.FACIAL_R_Ear);
  const horizontal = unit(minus(points.FACIAL_L_Ear, points.FACIAL_R_Ear));
  const gaze = minus(mean(points.FACIAL_L_Eye, points.FACIAL_R_Eye), origin);
  const noseward = unit(
    minus(
      gaze,
      horizontal.map((n) => n * dot(gaze, horizontal))
    )
  );
  let cranial = unit(cross(horizontal, noseward));
  if (cranial[2] < 0) cranial = cranial.map((n) => -n);
  const axes = [horizontal, cranial, noseward];
  const { position, aim } = spec.cameras[camera];
  const forward = unit(minus(aim, position)),
    right = unit(cross([0, 0, 1], forward)),
    up = cross(forward, right);
  const vector = minus(origin, position);
  const basis = (axis) => [...axes.map((a) => dot(a, axis)), dot(vector, axis) / 100];
  const depth = basis(forward),
    u = basis(right),
    v = basis(up);
  const [x, y, w, h] = viewCrop[camera],
    sx = 1620 / w,
    sy = 1080 / h;
  const fx = 1280 / Math.tan((spec.cameraFov * Math.PI) / 360);
  const cx = (1280 - x) * sx - box[0],
    cy = (720 - y) * sy - box[1];
  const projection = [
    depth.map((d, i) => cx * d + fx * sx * u[i]),
    depth.map((d, i) => cy * d - fx * sy * v[i]),
    depth
  ];
  const landmarks = {},
    metric = {};
  for (const [label, key] of Object.entries(landmarkNames)) {
    const value = points[key] || (label === 'chin' ? points.FACIAL_C_Chin : null);
    if (!value) continue;
    const p = minus(value, origin);
    const local = axes.map((a) => dot(p, a) / 100);
    const expected = minus(projected(value, camera, spec), box.slice(0, 2));
    const clip = projection.map((row) => dot(row, [...local, 1]));
    assert.ok(
      Math.hypot(clip[0] / clip[2] - expected[0], clip[1] / clip[2] - expected[1]) < 0.0001,
      'Local matrix does not match native ' + label + ' projection'
    );
    metric[label] = local.map((n) => Number(n.toFixed(7)));
    landmarks[label] = expected.map(round);
  }
  return { projection: projection.map((row) => row.map((n) => Number(n.toFixed(8)))), metric, landmarks };
}

function projected(world, view, spec) {
  // Unreal uses X forward, Y right, Z up and a horizontal FOV. The deployed standing canvas is 1620 × 1080.
  const { position, aim } = spec.cameras[view];
  const forward = unit(minus(aim, position)),
    right = unit(cross([0, 0, 1], forward)),
    up = cross(forward, right);
  const v = minus(world, position),
    depth = dot(v, forward),
    focal = 1280 / Math.tan((spec.cameraFov * Math.PI) / 360);
  const [x, y, w, h] = viewCrop[view];
  return [
    ((1280 + (focal * dot(v, right)) / depth - x) * 1620) / w,
    ((720 - (focal * dot(v, up)) / depth - y) * 1080) / h
  ];
}

function placement(points, camera) {
  const ears = mean(points.FACIAL_L_Ear, points.FACIAL_R_Ear);
  const facing = unit(minus(points.FACIAL_C_NoseTip, ears).slice(0, 2));
  const towardCamera = unit(minus(camera.position, ears).slice(0, 2));
  const toScreenRight = [towardCamera[1], -towardCamera[0]];
  return round(degrees(Math.atan2(dot(facing, toScreenRight), dot(facing, towardCamera))));
}

async function maskPixels(part) {
  const metadata = await sharp(imagePath(part.url)).metadata();
  assert.ok(metadata.hasAlpha, 'Missing native alpha in ' + part.url);
  const [, , width, height] = part.box;
  assert.equal(metadata.width, width);
  assert.equal(metadata.height, height);
  return sharp(imagePath(part.url)).extractChannel('alpha').raw().toBuffer();
}

function cleanDetachedPlate(alpha, width, height) {
  // The neutral compositor deliberately retains tiny pieces of photographed collar. On a
  // freestanding head those become floating islands. Keep the main surface and adjacent hair.
  const ids = new Int32Array(alpha.length);
  const queue = new Int32Array(alpha.length);
  const areas = [0];
  for (let start = 0; start < alpha.length; start++) {
    if (ids[start] || alpha[start] < 8) continue;
    const id = areas.length;
    let used = 1,
      read = 0;
    queue[0] = start;
    ids[start] = id;
    while (read < used) {
      const pixel = queue[read++],
        x = pixel % width,
        y = Math.floor(pixel / width);
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const k = v * width + u;
          if (!ids[k] && alpha[k] >= 8) {
            ids[k] = id;
            queue[used++] = k;
          }
        }
      }
    }
    areas.push(used);
  }
  const primary = areas.indexOf(Math.max(...areas));
  const keep = new Set([primary]);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (!id || keep.has(id)) continue;
    const x = i % width,
      y = Math.floor(i / width);
    for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++) {
      for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++) {
        if (ids[v * width + u] === primary) keep.add(id);
      }
    }
  }
  for (let i = 0; i < alpha.length; i++) {
    if (!keep.has(ids[i])) alpha[i] = 0;
  }
  return alpha;
}

async function groomInHead(groomParts, box) {
  const [left, top, width, height] = box;
  const out = Buffer.alloc(width * height);
  for (const part of groomParts) {
    const [gx, gy, gw, gh] = part.box;
    const data = await maskPixels(part);
    for (let y = Math.max(top, gy); y < Math.min(top + height, gy + gh); y++) {
      for (let x = Math.max(left, gx); x < Math.min(left + width, gx + gw); x++) {
        const i = (y - top) * width + x - left;
        out[i] = Math.max(out[i], data[(y - gy) * gw + x - gx]);
      }
    }
  }
  return out;
}

function trimNeck(alpha, groom, box, marks, skull) {
  const [left, top, width, height] = box;
  const ears = mean(marks.FACIAL_L_Ear, marks.FACIAL_R_Ear),
    chin = marks.FACIAL_C_Chin1,
    nose = marks.FACIAL_C_NoseTip;
  const direction = Math.sign(nose[0] - ears[0]);
  const reach = Math.abs(nose[0] - ears[0]),
    tall = skull[3];
  for (let y = 0; y < height; y++) {
    const worldY = y + top;
    const down = (worldY - ears[1]) / Math.max(1, chin[1] - ears[1]);
    const fadeAtBottom = Math.max(0, Math.min(1, (top + height - 1 - worldY) / 4));
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const advance = (x + left - ears[0]) * direction;
      const behind = Math.max(0, Math.min(1, (down - 0.6) / 0.6));
      const limit = -reach * (0.41 - 0.2 * behind);
      const nape =
        reach > skull[2] * 0.42 && down > 0.6
          ? 1 - behind * (1 - Math.max(0, Math.min(1, (advance - limit + 3) / 6)))
          : 1;
      const skinFade = Math.min(fadeAtBottom, nape);
      alpha[i] = Math.round(alpha[i] * Math.max(groom[i] / 255, skinFade));
    }
  }
}

function skullBounds(mask, box, landmarks) {
  // Measure only the exposed scalp on the shaved donor cut. A tall bun, beard or long neck
  // must not change the skull position or scale supplied to the playback transform.
  const [left, top, width, height] = box,
    chin = landmarks.FACIAL_C_Chin1;
  const rows = [];
  for (let y = 0; y < height && y + top < chin[1]; y++) {
    let min = width,
      max = -1,
      count = 0;
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] < 150) continue;
      min = Math.min(min, x);
      max = Math.max(max, x);
      count++;
    }
    if (count >= 8) rows.push({ y: y + top, left: min + left, right: max + left });
  }
  assert.ok(rows.length > 20, 'The shaved scalp could not be measured.');
  const crown = rows[0].y,
    tall = chin[1] - crown;
  const middle = rows.filter((r) => r.y >= crown + tall * 0.2 && r.y <= crown + tall * 0.63);
  const percentile = (list, fraction) => list.sort((a, b) => a - b)[Math.floor((list.length - 1) * fraction)];
  const xmin = percentile(
      middle.map((r) => r.left),
      0.12
    ),
    xmax = percentile(
      middle.map((r) => r.right),
      0.88
    );
  return [round((xmin + xmax) / 2), round((crown + chin[1]) / 2), round(xmax - xmin + 1), round(tall)];
}

const manifest = { version: 1, faces: {} };
const manifestFile = resolve(repo, 'src/unreal/athleteFaceAngles.json');
let previous;
try {
  previous = await json(manifestFile);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
for (const face of ATHLETE_FACES) {
  const folder = face.portrait
    ? nativeRuns
        .filter((name) => name.startsWith('stance-v4-custom-' + face.id + '-'))
        .sort()
        .at(-1)
    : commonFolder;
  const report = face.portrait ? await json(join(native, folder, 'report.json')) : legacy;
  assert.equal(report.status, 'complete', folder);
  assert.equal(report.spec.cameraFov, 45);
  const fighter = {
    look: 'unreal',
    athleteFace: face.id,
    athleteHair: face.base?.hair,
    athleteHairColor: face.base?.hairColor,
    athleteBeard: face.base?.beard
  };
  const views = [];
  let metric;
  const dest = join(webRoot, output, face.id);
  await mkdir(dest, { recursive: true });
  for (const camera of ['front', 'side']) {
    for (const role of ['lead', 'other']) {
      const pass = face.portrait
        ? face.id + '__' + role + '-black'
        : face.id === 'dean'
          ? 'mixed__' + role + '-dean'
          : 'ref__base';
      const frame = report.captures.find((row) => row.camera === camera && row.pass === pass);
      assert.ok(frame, 'Missing ' + camera + ' ' + pass);
      const points = { ...frame.state.roles[actorName[role]].faceLandmarksWorldCm };
      if (!points.FACIAL_C_Chin1 && Math.hypot(...minus(points.FACIAL_C_Chin, points.FACIAL_L_Ear)) > 35) {
        // One early readback queried the old Chin alias, which Unreal returned as the actor origin.
        // Recover the actual Chin1 bone from the same frozen rig after checking shared facial joints.
        const standard = registeredPose.captures.find(
          (row) => row.camera === camera && row.pass === 'mateo__' + role + '-black'
        );
        const reference = standard.state.roles[actorName[role]].faceLandmarksWorldCm;
        for (const key of ['FACIAL_L_Ear', 'FACIAL_R_Eye', 'FACIAL_C_LipLower']) {
          assert.ok(
            Math.hypot(...minus(points[key], reference[key])) < 0.01,
            'Different native head pose for ' + face.id
          );
        }
        points.FACIAL_C_Chin1 = reference.FACIAL_C_Chin1;
      }
      assert.ok(points?.FACIAL_C_Chin1 || points?.FACIAL_C_Chin, 'Missing native facial joints for ' + face.id);
      const landmarks = Object.fromEntries(
        Object.entries(points).map(([k, p]) => [k, projected(p, camera, report.spec)])
      );
      landmarks.FACIAL_C_Chin1 ??= landmarks.FACIAL_C_Chin;
      const blank = { look: 'classic' };
      const { picture } = standingAnimationAppearance(
        camera,
        role === 'lead' ? fighter : blank,
        role === 'other' ? fighter : blank
      );
      const [cut] = await standingHeadCut(camera, role, fighter);
      const shaved = {
        ...fighter,
        athleteHair: 'shaved',
        athleteHairStyled: true,
        athleteHairColor: 'black',
        athleteBeard: 'none'
      };
      const [skinned] = await standingHeadCut(camera, role, shaved);
      const [left, top, width, height] = cut.box;
      const physical = physicalCamera(points, camera, report.spec, cut.box);
      if (!metric) metric = physical.metric;
      const [alpha, baldAlpha] = await Promise.all([maskPixels(cut), maskPixels(skinned)]);
      const skull = skullBounds(baldAlpha, skinned.box, landmarks);
      assert.ok(
        skull.every(Number.isFinite) && skull[2] > 40 && skull[3] > 60 && skull[3] < 230,
        'Implausible native skull for ' + face.id
      );
      const groom = await groomInHead(await standingGroomCut(camera, role, fighter), cut.box);
      trimNeck(alpha, groom, cut.box, landmarks, skull);
      cleanDetachedPlate(alpha, width, height);
      if (groomOutput) {
        await mkdir(join(groomOutput, face.id), { recursive: true });
        for (let i = 0; i < groom.length; i++) groom[i] = Math.min(groom[i], alpha[i]);
        await sharp(groom, { raw: { width, height, channels: 1 } })
          .png()
          .toFile(join(groomOutput, face.id, camera + '-' + role + '.png'));
      }
      skull[0] = round(skull[0] - left);
      skull[1] = round(skull[1] - top);
      const eyes = mean(landmarks.FACIAL_L_Eye, landmarks.FACIAL_R_Eye),
        chin = landmarks.FACIAL_C_Chin1;
      const roll = round(degrees(Math.atan2(eyes[0] - chin[0], chin[1] - eyes[1])));
      const url = output + '/' + face.id + '/' + camera + '-' + role + '.webp';
      const rgb = await sharp(imagePath(picture.base))
        .extract({ left, top, width, height })
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer();
      await sharp(rgb, { raw: { width, height, channels: 3 } })
        .joinChannel(alpha, { raw: { width, height, channels: 1 } })
        .webp({ quality: 95, alphaQuality: 100, effort: 5 })
        .toFile(imagePath(url));
      const local = (p) => [round(p[0] - left), round(p[1] - top)];
      views.push({
        url,
        yaw: placement(points, report.spec.cameras[camera]),
        roll,
        skull,
        size: [width, height],
        source: { camera, role, box: cut.box, projection: physical.projection, projectionType: 'native' },
        landmarks: physical.landmarks,
        chin: local(chin),
        eyes: local(eyes)
      });
    }
  }
  const portrait = previous?.faces?.[face.id]?.views.find((view) => view.source.camera === 'portrait');
  if (portrait) views.push(portrait);
  manifest.faces[face.id] = { landmarks3d: metric, views: views.sort((a, b) => a.yaw - b.yaw) };
}
await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
console.log('Built ' + Object.keys(manifest.faces).length + ' native face-angle sets.');
