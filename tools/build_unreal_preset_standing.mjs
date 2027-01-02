// Build the left and right neutral standing views from verified native black/white gi pairs.
// node tools/build_unreal_preset_standing.mjs --out assets-dir --qa review-dir run-dir [...]
// Each run directory contains the renderer's original PNGs, report.json, and job-result.json.
// --out receives four WebPs per verified face. --qa receives the source hashes,
// reconstructed gi comparisons, and cropped previews for both athlete roles.
// Add --hairless for scalp-hair-off pairs captured with render_unreal_standing_hair_bases.py.
// For the reference pose, supply --groom-mattes with the native full-frame masks for each role.
// --repo changes the source checkout. --reference-check checks the matching native Dean pair in a native output root.
import assert from 'node:assert/strict';
import { fitStandingPresetCollar, loadStandingCollarPhotograph } from './fit_standing_preset_collar.mjs';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
function option(name, fallback) {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  assert.ok(args[i + 1] && !args[i + 1].startsWith('--'), name);
  return args.splice(i, 2)[1];
}
const repo = resolve(option('--repo', fileURLToPath(new URL('..', import.meta.url))));
const hairless = args.includes('--hairless');
if (hairless) args.splice(args.indexOf('--hairless'), 1);
const root = option('--out');
const qa = option('--qa');
const mattes = option('--groom-mattes');
const calibration = option('--reference-check');
const cameraLayout = option('--camera-layout');
const reference = option('--reference-module', join(repo, 'src/unreal/positionStills.data.js'));
const layerRoot = option('--layer-root', join(repo, 'public'));
assert.ok(root && qa && (args.length || calibration), 'Supply --out, --qa and at least one completed native run');
const { SCENES, loadSharp, giLight } = await import(
  pathToFileURL(join(repo, 'tools/build_unreal_athlete_heads.mjs'))
);
const { PRESET_FACES } = await import(pathToFileURL(join(repo, 'src/unreal/athleteHeadOptions.js')));
const { default: stills } = await import(pathToFileURL(resolve(reference)));
const sharp = loadSharp();
const layout = cameraLayout ? JSON.parse(await readFile(cameraLayout, 'utf8')) : null;
const view = layout?.camera ?? 'side';
assert.ok(['side', 'front'].includes(view));
const scene = layout ? {...SCENES.standing, crop: layout.sceneCrop, headBoxes: layout.headBoxes} : SCENES.standing;
const still = stills.find((s) => s.camera === view && s.families.includes('standing'));
assert.ok(still, 'Missing registered standing camera ' + view);
const [width, height] = scene.size;
const [left, top, cropWidth, cropHeight] = scene.crop;
const raw = { width, height, channels: 3 };
const roles = { lead: 'Attacker', other: 'Defender' };
const sha = (data) => createHash('sha256').update(data).digest('hex');
const json = async (file) => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const rawPipeline = (pixels) => sharp(pixels, { raw });
const decode = (bytes) => sharp(bytes).removeAlpha().toColourspace('srgb').raw().toBuffer();
const rgb = (pixels) => ({ width, height, data: pixels });

const layer = {};
for (const name of ['base', 'leadJacket', 'leadPants', 'otherJacket', 'otherPants']) {
  const bytes = await readFile(join(layerRoot, still.layers[name]));
  assert.equal(sha(bytes), still.files[name].sha256, name + ' differs from the published layer');
  layer[name] = await decode(bytes);
}
await Promise.all([mkdir(root, { recursive: true }), mkdir(qa, { recursive: true })]);

async function loadPass(folder, result, report, id, role, color, scalpHidden = hairless) {
  const cleanStem = id + '__' + role + '-bald-' + color;
  const combined = scalpHidden && report.spec.passes.some((entry) => entry.pass === cleanStem);
  const stem = combined ? cleanStem : id + '__' + role + '-' + color;
  const entry = result.outputs.find((row) => row.pass === stem && row.camera === view);
  const file = entry?.file;
  const capture = report.outputs.find((row) => row.pass === stem && row.camera === view);
  const shot = report.spec.passes.find((shot) => shot.pass === stem);
  // The renderer records a new head only when the next pass changes that athlete.
  // The black and white pair share the same settled face, independently recorded in both captures.
  const preceding = report.spec.passes
    .slice(0, report.spec.passes.indexOf(shot) + 1)
    .map((pass) => pass.pass)
    .reverse();
  const heads = report.heads.filter((row) => !row.camera || row.camera === view);
  const appliedPass = preceding.find((pass) => heads.some((row) => row.pass === pass));
  const joints = heads.find((row) => row.pass === appliedPass);
  const frame = report.captures.find((row) => row.pass === stem && row.camera === view);
  const state = frame?.state;
  const actor = roles[role];
  const otherActor = actor === 'Attacker' ? 'Defender' : 'Attacker';
  assert.ok(entry && capture && shot && joints && state, 'Missing render data for ' + stem);
  assert.equal(basename(file), file);
  assert.equal(entry.camera, view);
  assert.equal(entry.frame, 0);
  assert.equal(entry.set, 'dojo_tatami');
  assert.equal(capture.sameFrozenGeometry, true);
  assert.equal(shot.heads[actor].head, id);
  assert.ok(!shot.heads[otherActor].head, 'Unexpected second face in ' + stem);
  assert.deepEqual(shot.gi[actor], color === 'white' ? [1, 1, 1] : [0, 0, 0]);
  assert.deepEqual(shot.gi[otherActor], [0, 0, 0]);
  assert.deepEqual(shot.belt[actor], [0, 0, 0]);
  assert.deepEqual(shot.belt[otherActor], [0, 0, 0]);
  const donor = report.donors[id];
  const applied = joints.roles[actor];
  assert.equal(applied.head, id);
  assert.equal(state.roles[actor].meshes.face, donor.faceMesh, 'Different face mesh captured for ' + stem);
  assert.equal(shot.heads[actor].hair, !scalpHidden, 'Wrong scalp hair setting for ' + stem);
  const grooms = scalpHidden
    ? Object.keys(donor.grooms).filter((name) => donor.grooms[name].groom)
    : ['Hair', 'Eyebrows'];
  if (scalpHidden) {
    assert.equal(shot.heads[actor].skin, true, 'Preset skin must be retained for ' + stem);
    assert.equal(shot.heads[actor].beard, true, 'Preset facial hair must be retained for ' + stem);
  }
  for (const name of grooms) {
    assert.equal(applied.grooms[name], name !== 'Hair' || !scalpHidden, 'Wrong groom visibility for ' + stem + ' ' + name);
    assert.equal(
      applied.groomSimulation.find((g) => g.name === name)?.groom,
      donor.grooms[name].groom,
      'Different native groom captured for ' + stem + ' ' + name
    );
  }
  assert.ok(!joints.roles[otherActor].head, 'Other athlete face was replaced in ' + stem);
  assert.ok(
    Object.values(roles).every((name) => Number.isFinite(joints.headGapCm[name]) && joints.headGapCm[name] < 0.1),
    'Standing neck alignment: ' + stem
  );
  const data = await readFile(join(folder, file));
  assert.equal(data.length, entry.bytes);
  assert.equal(sha(data), entry.sha256);
  assert.equal(entry.sha256, capture.sha256);
  const metadata = await sharp(data).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height], ['png', ...scene.render]);
  const pixels = await sharp(data)
    .extract({ left, top, width: cropWidth, height: cropHeight })
    .resize(width, height, { kernel: 'lanczos3' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer();
  const frozenPose = Object.values(roles).map((roleName) => state.roles[roleName].allBonesSha256);
  assert.ok(
    frozenPose.every((pose) => /^[a-f0-9]{64}$/.test(pose.body) && /^[a-f0-9]{64}$/.test(pose.outfit)),
    'Missing frozen pose hashes for ' + stem
  );
  const counterpart = report.captures.find((row) => row.camera === view && row.pass === (combined ? id + '__' + role + '-' + color : cleanStem));
  if (counterpart) {
    assert.equal(counterpart.state.roles[actor].meshes.face, state.roles[actor].meshes.face,
      'Different face mesh between hair-on and hairless renders: ' + stem);
    for (const name of Object.values(roles)) {
      const before = state.roles[name].allBonesSha256;
      const after = counterpart.state.roles[name].allBonesSha256;
      assert.equal(before.body, after.body, 'Body moved between hair-on and hairless renders: ' + stem);
      assert.equal(before.outfit, after.outfit, 'Outfit moved between hair-on and hairless renders: ' + stem);
      if (name === actor) assert.equal(before.face, after.face, 'Selected face moved between scalp passes: ' + stem);
    }
  }
  return {
    pixels,
    sha256: entry.sha256,
    neckGapCm: joints.headGapCm[actor],
    frozenPose,
    samples: frame.mrqReport.renderSettingsReadback.spatial
  };
}

function meanDifference(a, b, [x, y, w, h]) {
  let sum = 0;
  for (let row = y; row < y + h; row++) {
    const start = (row * width + x) * 3,
      end = start + w * 3;
    for (let i = start; i < end; i++) sum += Math.abs(a[i] - b[i]);
  }
  return sum / (3 * w * h);
}

function compareUnchangedHalf(base, role) {
  // The other athlete and room are identical. Exclude the central hands and dark empty background.
  const midpoint = Math.floor(width / 2);
  const start = role === 'lead' ? midpoint + 40 : 0;
  const end = role === 'lead' ? width : midpoint - 40;
  const histogram = new Uint32Array(256);
  let samples = 0;
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = start; x < end; x++) {
      if (layout?.steadyAreas && !layout.steadyAreas[role].some(([l,t,w,h]) => x >= l && x < l+w && y >= t && y < t+h)) continue;
      const i = (y * width + x) * 3;
      if (Math.max(layer.base[i], layer.base[i + 1], layer.base[i + 2]) < 14) continue;
      for (let c = 0; c < 3; c++) {
        const delta = Math.abs(layer.base[i + c] - base[i + c]);
        histogram[delta]++;
        total += delta;
        samples++;
      }
    }
  }
  assert.ok(samples > 1000, 'The unchanged actor has too few registered sample pixels');
  let cumulative = 0;
  const percentile99 = histogram.findIndex((count) => (cumulative += count) >= samples * 0.99);
  return { mean: total / samples, percentile99 };
}

function roleJacket(black, white, role) {
  // Keep the exact published hem. Extend the native collar area across the shoulders so
  // long hair occludes the gi for this particular face. Feather into the unchanged fabric.
  const [x, y, w, h] = scene.headBoxes[role];
  const area = { left: x - 145, top: Math.max(0, y - 40), width: w + 290, height: 0 };
  area.height = y + h + 145 - area.top;
  const native = giLight(rgb(white), rgb(black)).data;
  const original = layer[role + 'Jacket'];
  const result = Buffer.from(original);
  for (let row = area.top; row < area.top + area.height; row++) {
    for (let col = area.left; col < area.left + area.width; col++) {
      const edge = Math.min(col - area.left, area.left + area.width - 1 - col, area.top + area.height - 1 - row);
      const amount = Math.min(1, edge / 14);
      const offset = (row * width + col) * 3;
      for (let c = 0; c < 3; c++)
        result[offset + c] = Math.round(
          original[offset + c] + amount * (native[offset + c] - original[offset + c])
        );
    }
  }
  return result;
}

function compareRender(black, white, jacket, pants) {
  let clothError = 0,
    cloth = 0,
    addedError = 0,
    added = 0;
  for (let i = 0; i < black.length; i += 3) {
    const d = Math.min(white[i] - black[i], white[i + 1] - black[i + 1], white[i + 2] - black[i + 2]);
    const bright = d > 45;
    const painted =
      Math.max(jacket[i] + pants[i], jacket[i + 1] + pants[i + 1], jacket[i + 2] + pants[i + 2]) > 45;
    if (!bright && !painted) continue;
    let e = 0;
    for (let c = 0; c < 3; c++)
      e += Math.abs(Math.min(255, black[i + c] + jacket[i + c] + pants[i + c]) - white[i + c]);
    if (bright) {
      clothError += e;
      cloth++;
    }
    if (painted && !bright) {
      addedError += e;
      added++;
    }
  }
  return {
    garmentPixels: cloth,
    garmentMAE: clothError / (3 * cloth),
    paintedOutsideBrightGarment: added,
    excessMAEOverGarment: addedError / (3 * cloth)
  };
}

async function writeImages(directory, images) {
  for (const [name, bytes] of images) await writeFile(join(directory, name), bytes, { flag: 'wx' });
}

async function buildImages(id, role, dark, light, images, clean) {
  let bakedBase = dark.pixels;
  let bakedJacket = roleJacket(dark.pixels, light.pixels, role);
  let collar;
  if (clean) {
    let hair, matteSha256;
    if (!hairless) {
      assert.ok(mattes, 'Supply --groom-mattes with the registered role masks from build_standing_groom_mattes.py');
      const bytes = await readFile(join(mattes, id + '-' + role + '.png'));
      matteSha256 = sha(bytes);
      const decoded = await sharp(bytes).greyscale().raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([decoded.info.width, decoded.info.height, decoded.info.channels], [width, height, 1]);
      hair = decoded.data;
    }
    let photograph;
    if (layout?.presetClothFolder) {
      const patches=await json(join(layout.presetClothFolder,id,'collar-cloth.json'));
      photograph=await loadStandingCollarPhotograph(patches[role],clean[0].sha256,clean[1].sha256,sharp);
    }
    const fit = fitStandingPresetCollar({
      role, width, base: bakedBase, jacket: bakedJacket, cleanBase: clean[0].pixels, hair,
      cleanJacket: hairless ? bakedJacket : roleJacket(clean[0].pixels, clean[1].pixels, role),
      commonBase: layer.base, commonJacket: layer[role + 'Jacket'], registration: layout?.collars[role], photograph
    });
    bakedBase = fit.base;
    bakedJacket = fit.jacket;
    collar = { registeredPixels: fit.registered, exposedPixels: fit.visible, matteSha256 };
    if (layout) {
      const mask = await sharp(fit.mask.data,{raw:{width:fit.mask.width,height:fit.mask.height,channels:1}}).png().toBuffer();
      const name = id+'-'+role+'-collar.png';
      await writeFile(join(qa,name),mask);
      collar.correction = {file:name,box:fit.mask.box,sha256:sha(mask)};
    }
  }
  const encoded = await Promise.all(
    [
      [bakedBase, 90],
      [bakedJacket, scene.jacketQuality]
    ].map(([pixels, quality]) => rawPipeline(pixels).webp({ quality, effort: 6 }).toBuffer())
  );
  const [base, jacket] = await Promise.all(encoded.map(decode));
  const pants = layer[role + 'Pants'];
  const other = role === 'lead' ? 'other' : 'lead';
  const quality = compareRender(base, light.pixels, jacket, pants);
  quality.activeHeadMAE = meanDifference(base, layer.base, scene.headBoxes[role]);
  quality.otherHeadMAE = meanDifference(base, layer.base, scene.headBoxes[other]);
  quality.unchangedHalf = compareUnchangedHalf(base, role);
  assert.ok(
    quality.unchangedHalf.mean < 1.8 && quality.unchangedHalf.percentile99 < 10,
    id + ' ' + role + ': the other athlete or room shifted ' + JSON.stringify(quality.unchangedHalf)
  );
  quality.baseEncodingMAE = meanDifference(base, dark.pixels, [0, 0, width, height]);
  assert.ok(
    quality.garmentPixels > 12000 && quality.garmentMAE < 11,
    id + ' ' + role + ': wrong gi or frame ' + JSON.stringify(quality)
  );
  assert.ok(
    quality.excessMAEOverGarment < 1.8,
    id + ' ' + role + ': paint spills outside gi ' + JSON.stringify(quality)
  );
  assert.ok(
    quality.baseEncodingMAE < 2 && quality.otherHeadMAE < 3.5 && quality.activeHeadMAE > 1,
    id + ' ' + role + ': wrong role or scene ' + JSON.stringify(quality)
  );
  const proof = Buffer.from(base);
  const custom = role === 'lead' ? [0.45, 0.66, 0.91] : [0.86, 0.64, 0.55];
  for (let i = 0; i < proof.length; i++)
    proof[i] = Math.min(255, base[i] + jacket[i] * custom[i % 3] + pants[i] * 0.35);
  const [x, y, w, h] = scene.headBoxes[role];
  const preview = await rawPipeline(proof)
    .extract({ left: x - 85, top: Math.max(0, y - 25), width: w + 170, height: h + 145 })
    .resize(260, 270, { fit: 'cover' })
    .png()
    .toBuffer();
  images.set(role + '-base.webp', encoded[0]);
  images.set(role + '-jacket.webp', encoded[1]);
  await writeFile(join(qa, id + '-' + role + '.png'), preview);
  return {
    collar,
    dark: dark.sha256,
    light: light.sha256,
    spatialSamples: [dark.samples, light.samples],
    headGapCm: [dark.neckGapCm, light.neckGapCm],
    base: sha(encoded[0]),
    jacket: sha(encoded[1]),
    baseBytes: encoded[0].length,
    jacketBytes: encoded[1].length,
    quality
  };
}

if (calibration) {
  // Calibrate with independent mixed-Dean captures at the same pose as the published wardrobe.
  const calibrationRuns = {};
  if (still.sourceSequence) {
    const directories = (await readdir(calibration, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse();
    for (const [name, prefix] of [['reference', 'mixed'], ['faces-white', 'mixedwhite']]) {
      for (const directory of directories) {
        const candidate = join(calibration, directory);
        if (!(await stat(join(candidate, prefix + '__lead-dean.0000.png')).catch(() => null))) continue;
        const receipt = await json(join(candidate, 'job-result.json')).catch(() => null);
        if (!receipt?.ok) continue;
        const report = await json(join(candidate, 'report.json'));
        if (report.spec.sequence === still.sourceSequence && report.status === 'complete') {
          calibrationRuns[name] = candidate;
          break;
        }
      }
      assert.ok(calibrationRuns[name], 'Missing mixed Dean ' + name + ' capture for ' + still.sourceSequence);
    }
  }
  const checkDir = await mkdtemp(join(qa, 'dean-reference-'));
  for (const role of Object.keys(roles)) {
    const passes = await Promise.all(
      [
        ['reference', 'mixed'],
        ['faces-white', 'mixedwhite']
      ].map(async ([name, prefix]) => {
        const folder = calibrationRuns[name] ?? join(calibration, 'athletic-20261117-standing-' + name + '-v2');
        const report = await json(join(folder, 'job-result.json'));
        assert.ok(report.ok);
        const file = prefix + '__' + role + '-dean.0000.png';
        const entry = report.outputs.find((row) => row.file === file);
        const bytes = await readFile(join(folder, file));
        assert.ok(entry && sha(bytes) === entry.sha256 && entry.camera === 'side' && entry.frame === 0);
        return {
          pixels: await sharp(bytes)
            .extract({ left, top, width: cropWidth, height: cropHeight })
            .removeAlpha()
            .toColourspace('srgb')
            .raw()
            .toBuffer(),
          sha256: entry.sha256
        };
      })
    );
    const images = new Map();
    const evidence = await buildImages('dean-reference', role, ...passes, images);
    await writeImages(checkDir, images);
    console.log('Native Dean calibration ' + role + ' ' + JSON.stringify(evidence.quality));
  }
}

for (const folder of args.map((arg) => resolve(arg))) {
  const [result, report] = await Promise.all(['job-result.json', 'report.json'].map((f) => json(join(folder, f))));
  assert.ok(
    result.ok && result.job === 'fc_pair' && report.status === 'complete',
    'Native job incomplete: ' + basename(folder)
  );
  assert.ok(report.spec.views.includes(view));
  assert.equal(report.spec.cameraFov, 45);
  assert.deepEqual(report.spec.frames, [0]);
  assert.deepEqual(report.spec.cameras[view].position, view === 'side' ? [560, 24, 115] : [320, 420, 145]);
  assert.deepEqual(report.spec.cameras[view].aim, [0, 24, 90]);
  assert.equal(report.spec.sequence, still.sourceSequence ?? '/Game/CodexHands_20261115_v1/LS_WrestlingLoop_fighter_side');
  for (const [actor, mesh] of [
    ['Attacker', 'SK_standing_tail_gi_AthleticV1'],
    ['Defender', 'SK_standing_gi_AthleticV1']
  ]) {
    const outfit = report.outfits.find((row) => row.role === actor);
    assert.equal(outfit?.shown, '/Game/AthleticFit_20261117/V1/' + mesh + '.' + mesh);
  }
  for (const id of Object.keys(report.donors)) {
    const face = PRESET_FACES.find((f) => f.id === id);
    assert.ok(face, 'Unrecognized preset: ' + id);
    const donor = report.donors[id];
    assert.equal(donor.nativePreset, '/MetaHumanCharacter/Optional/Presets/' + face.label);
    assert.ok(
      donor.grooms.Hair?.groom &&
        donor.grooms.Hair.binding &&
        donor.grooms.Eyebrows?.groom &&
        donor.faceMaterials.length > 0,
      'Missing preset styling: ' + id
    );
    const scalp = report.underHairSkin?.[id];
    if (hairless) {
      const slots = Object.values(scalp?.hairAttributeAfter ?? {});
      assert.ok(slots.length && slots.every((path) => path?.endsWith('/T_BakedGroomDefault.T_BakedGroomDefault')),
        'The native baked scalp hair map must be cleared for ' + id);
    }
    if (report.scalpPasses) {
      const expected = hairless ? scalp.hairAttributeAfter : scalp.hairAttributeBefore;
      const passes = report.scalpPasses.filter((pass) => pass.face === id && pass.hair === !hairless);
      assert.ok(passes.length >= 2, 'Expected native scalp material readbacks in both roles for ' + id);
      for (const pass of passes) assert.deepEqual(pass.slots, expected, 'Incorrect bound scalp material for ' + id);
    }
    const destination = join(root, id);
    const images = new Map();
    let staged;
    const record = { face: id, preset: donor.nativePreset, run: basename(folder), roles: {} };
    try {
      for (const role of Object.keys(roles)) {
        const passes = await Promise.all(
          ['black', 'white'].map((c) => loadPass(folder, result, report, id, role, c))
        );
        assert.deepEqual(
          passes[0].frozenPose,
          passes[1].frozenPose,
          'Head, body or outfit moved between passes: ' + id + ' ' + role
        );
        let clean;
        if (layout || still.sourceSequence === '/Game/StandingPortrait_20261205_v3final/LS_StandingReference') {
          clean = hairless ? passes : await Promise.all(
            ['black', 'white'].map((color) => loadPass(folder, result, report, id, role, color, true))
          );
        }
        record.roles[role] = await buildImages(id, role, ...passes, images, clean);
      }
      const exists = await lstat(destination).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (exists) {
        assert.ok(exists.isDirectory(), 'Expected a regular preset folder');
        for (const [name, bytes] of images) {
          const file = join(destination, name);
          assert.ok((await lstat(file)).isFile(), 'Expected a regular preset image');
          assert.ok((await readFile(file)).equals(bytes), 'A different face set already exists for ' + id);
        }
      } else {
        staged = await mkdtemp(join(root, '.' + id + '-'));
        await writeImages(staged, images);
        await rename(staged, destination);
      }
    } catch (error) {
      // Retain completed images even if a later pass fails or the destination differs.
      if (images.size && !staged) {
        staged = await mkdtemp(join(root, '.' + id + '-'));
        await writeImages(staged, images);
      }
      if (staged) console.warn('Review retained preset files in', staged);
      throw error;
    }
    await writeFile(join(qa, id + '.json'), JSON.stringify(record, null, 2) + '\n');
    console.log(JSON.stringify(record));
  }
}
