// Assemble a new standing catalog using the previous pack's 74 wardrobe keys.
// The front catalog and its native capture receipts stay attached to the same renders.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { UNREAL_ATHLETE } from '../src/unreal/athlete.js';
import { findUnrealPositionStill } from '../src/unreal/positionStills.js';
import { createLayerInput, validateLayerInputReceipt } from './build_unreal_athlete_heads.mjs';

const [sourcePack, sequence, output, ...captureFolders] = process.argv.slice(2);
assert.ok(sourcePack && sequence?.startsWith('/Game/') && output && captureFolders.length,
  'Usage: node tools/build_standing_head_catalog.mjs <previous-heads.json> </Game/Sequence> <output-folder> <native-run-folder> [...]');
const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const sha = data => createHash('sha256').update(data).digest('hex');
const pack = json(sourcePack);
const entries = new Map();
const runs = [];
for (const folder of captureFolders) {
  const dir = resolve(folder);
  const result = json(join(dir, 'job-result.json'));
  const report = json(join(dir, 'report.json'));
  assert.equal(result.ok, true, dir);
  assert.equal(report.status, 'complete', dir);
  assert.equal(report.job, 'fc_pair', dir);
  assert.deepEqual([report.spec.sequence, report.sequence.path.split('.')[0]], [sequence, sequence], dir);
  assert.deepEqual([report.spec.camera, report.spec.frames, report.spec.sets], ['side', [0], ['dojo_tatami']], dir);
  assert.deepEqual([report.assetSaves, report.pixelsEdited], [false, false], dir);
  assert.equal(report.athletic.configSha256, pack.athleticRender.configSha256, dir);
  assert.equal(result.expectedStills, result.outputs.length, dir);
  assert.equal(result.stills, result.outputs.length, dir);
  assert.ok(Number.isInteger(report.spec.spatialSamples) && report.spec.spatialSamples > 0, dir);
  for (const capture of report.captures) assert.equal(capture.mrqReport.spatialSamples, report.spec.spatialSamples, dir);
  for (const shot of result.outputs) {
    assert.deepEqual([shot.camera, shot.frame, shot.set, shot.width, shot.height], ['side', 0, 'dojo_tatami', 2560, 1440], shot.file);
    assert.equal(shot.file, basename(shot.file));
    assert.ok(!entries.has(shot.file), 'Duplicate standing capture: ' + shot.file);
    const file = join(dir, shot.file);
    const data = readFileSync(file);
    assert.deepEqual([data.length, sha(data)], [shot.bytes, shot.sha256], file);
    entries.set(shot.file, { file, bytes: data.length, sha256: shot.sha256 });
  }
  runs.push({ scene: 'standing', out: dir, stills: result.stills, spatialSamples: report.spec.spatialSamples, planSha256: report.planSha256,
    athleticConfigSha256: report.athletic.configSha256, reportSha256: sha(readFileSync(join(dir, 'report.json'))) });
}
function replaceStandingShots(value) {
  if (Array.isArray(value)) return value.map(replaceStandingShots);
  if (!value || typeof value !== 'object') return value;
  if (value.file && value.sha256) {
    const stem = basename(value.file);
    const shot = entries.get(stem);
    assert.ok(shot, 'Missing standing capture: ' + stem);
    entries.delete(stem);
    return { ...value, ...shot };
  }
  return Object.fromEntries(Object.entries(value).map(([name, part]) => [name, replaceStandingShots(part)]));
}
pack.standing = replaceStandingShots(pack.standing);
assert.equal(entries.size, 0, 'Unassigned native captures: ' + [...entries.keys()].join(', '));
// Different camera runs can use different spatial sample counts. Keep that
// information with the individual native receipts instead of the shared label.
pack.renderer = pack.renderer?.replace(/, \d+ spatial samples per still$/, '');
pack.standingRender = { ...pack.standingRender, sequence, spatialSamples: [...new Set(runs.map(run => run.spatialSamples))].sort((a,b) => a-b) };
pack.runs = [...pack.runs.filter(row => row.scene !== 'standing'), ...runs];
pack.madeOnUtc = new Date().toISOString();
pack.note = 'The front captures retain their original V2 catalog. Standing captures use the indicated portrait sequence and the same V2 wardrobe and head plans.';

const stand = findUnrealPositionStill('standing');
const sources = stand.sources;
const layerInput = createLayerInput();
const receipt = {
  schema: 1,
  nativeSources: {
    front: { black: UNREAL_ATHLETE.sources['gi-black.png'], white: UNREAL_ATHLETE.sources['gi-white.png'], beltWhite: UNREAL_ATHLETE.sources['belt-white.png'] },
    standing: { base: sources['base.png'], leadGiWhite: sources['lead-gi-white.png'], otherGiWhite: sources['other-gi-white.png'],
      leadBeltWhite: sources['lead-belt-white.png'], otherBeltWhite: sources['other-belt-white.png'] },
  },
  layers: layerInput.files,
};
validateLayerInputReceipt(pack, layerInput.files, receipt);
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'heads.json'), JSON.stringify(pack, null, 2) + '\n');
writeFileSync(join(output, 'layer-input.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log('Verified ' + pack.standing.variants.length + ' standing variants, mixed Dean passes and body-layer receipt.');
