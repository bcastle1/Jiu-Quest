// Pin the exact final-pose PNG source pairs and both published WebP layers per role.
// node tools/pin_unreal_standing_presets.mjs <natural-qa-dir> <hairless-qa-dir> <native-output-root> [groom-mattes]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESET_FACES } from '../src/unreal/athleteHeadOptions.js';
import stills from '../src/unreal/positionStills.data.js';

const [natural, hairless, native, mattes] = process.argv.slice(2);
assert.ok(natural && hairless && native, 'Supply the natural QA, hairless QA and native render directories');
const repo = fileURLToPath(new URL('..', import.meta.url));
const digest = (value) => createHash('sha256').update(value).digest('hex');
const json = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const recipeText = (await readFile(join(repo, 'tools/unreal_standing_portrait.json'), 'utf8')).replaceAll('\r\n', '\n');
const recipe = JSON.parse(recipeText);
const sequence = stills.find((entry) => entry.position === 'standing').sourceSequence;
assert.equal(sequence, recipe.package + '/LS_StandingReference');
const manifest = { sequence, recipeSha256: digest(recipeText), faces: {} };

for (const { id } of PRESET_FACES) {
  const reports = {
    natural: await json(join(natural, id + '.json')),
    hairless: await json(join(hairless, id + '.json')),
  };
  assert.equal(reports.natural.run, reports.hairless.run, 'Use matched hair-on/off captures for ' + id);
  const folder = join(native, reports.natural.run);
  const pose = await json(join(folder, 'standing-pose.json'));
  assert.equal(pose.sequence, sequence);
  assert.ok([manifest.recipeSha256, digest(recipeText.replaceAll('\n', '\r\n'))].includes(pose.recipeSha256),
    'Different native pose recipe for ' + id);
  assert.deepEqual(pose.sourcePackages, recipe.sourcePackages);
  const face = {};
  for (const role of ['lead', 'other']) {
    face[role] = {};
    for (const kind of ['natural', 'hairless']) {
      const report = reports[kind];
      assert.equal(report.face, id);
      const record = report.roles[role];
      const directory = kind === 'natural' ? 'presets' : 'hair-bases';
      const stem = id + '__' + role + (kind === 'natural' ? '-' : '-bald-');
      const paths = {
        blackPng: join(folder, stem + 'black.0000.png'),
        whitePng: join(folder, stem + 'white.0000.png'),
        baseWebp: join(repo, 'public/assets/unreal-positions/standing', directory, id, role + '-base.webp'),
        jacketWebp: join(repo, 'public/assets/unreal-positions/standing', directory, id, role + '-jacket.webp'),
      };
      const pins = { blackPng: record.dark, whitePng: record.light, baseWebp: record.base, jacketWebp: record.jacket };
      for (const [name, path] of Object.entries(paths)) {
        assert.equal(digest(await readFile(path)), pins[name], path);
      }
      assert.ok(record.collar.registeredPixels > 100, 'Missing verified collar for ' + id);
      if (kind === 'natural') {
        assert.match(record.collar.matteSha256, /^[a-f0-9]{64}$/);
        pins.hairMattePng = record.collar.matteSha256;
        if (mattes) {
          const maskPath = join(mattes, id + '-' + role + '.png');
          assert.equal(digest(await readFile(maskPath)), pins.hairMattePng, maskPath);
        }
      }
      face[role][kind] = pins;
    }
  }
  manifest.faces[id] = face;
}

await writeFile(join(repo, 'src/unreal/athletePresetStanding.pins.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('Pinned all four source and published files per role, hair state and preset.');
