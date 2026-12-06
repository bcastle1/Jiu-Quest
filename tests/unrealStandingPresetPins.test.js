import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STANDING_MEDIA_DIRECTORIES } from '../src/unreal/standingMedia.js';
import { standingMediaVersion } from '../tools/standing_media_version.mjs';
import test from 'node:test';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import proofs from '../src/unreal/athletePresetStanding.pins.json' with { type: 'json' };
import { PRESET_FACES } from '../src/unreal/athleteHeadOptions.js';
import stills from '../src/unreal/positionStills.data.js';

test('both standing roles publish the verified natural and hairless assets for every preset', () => {
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const recipe = readFileSync(new URL('../tools/unreal_standing_portrait.json', import.meta.url), 'utf8');
  assert.equal(digest(recipe.replaceAll('\r\n', '\n')), proofs.recipeSha256);
  assert.equal(proofs.sequence, stills.find((entry) => entry.position === 'standing').sourceSequence);
  assert.deepEqual(Object.keys(proofs.faces).sort(), PRESET_FACES.map((face) => face.id).sort());
  for (const [id, face] of Object.entries(proofs.faces)) {
    assert.deepEqual(Object.keys(face).sort(), ['lead', 'other']);
    for (const [role, states] of Object.entries(face)) {
      assert.deepEqual(Object.keys(states).sort(), ['hairless', 'natural']);
      for (const [kind, pins] of Object.entries(states)) {
        if (kind === 'natural') assert.match(pins.hairMattePng, /^[a-f0-9]{64}$/);
        assert.match(pins.blackPng, /^[a-f0-9]{64}$/);
        assert.match(pins.whitePng, /^[a-f0-9]{64}$/);
        assert.notEqual(pins.blackPng, pins.whitePng);
        const directory = kind === 'natural' ? 'presets' : 'hair-bases';
        for (const layer of ['base', 'jacket']) {
          const path = new URL('../public/assets/unreal-positions/standing/' + directory + '/' + id +
            '/' + role + '-' + layer + '.webp', import.meta.url);
          assert.equal(digest(readFileSync(path)), pins[layer + 'Webp'], path.pathname);
        }
      }
    }
  }
});

test('the raised standing collar accepts gi tint with each clean preset and stays behind long native hair', async () => {
  const sharp = loadSharp();
  for (const { id } of PRESET_FACES) {
    for (const [role, [left, top]] of Object.entries({ lead: [533, 259], other: [1067, 239] })) {
      for (const directory of ['hair-bases', 'presets']) {
        // Celeste's long loose hair covers both collar probes. Aoi wears a short style at the nape.
        if (directory === 'presets' && !['celeste', 'aoi'].includes(id)) continue;
        const file = new URL('../public/assets/unreal-positions/standing/' + directory + '/' + id + '/' +
          role + '-jacket.webp', import.meta.url);
        const [, green] = await sharp(readFileSync(file)).extract({ left, top, width: 1, height: 1 }).raw().toBuffer();
        const hidden = id === 'celeste' && directory === 'presets';
        assert.ok(hidden ? green < 26 : green > 100, file.pathname + ' tint signal ' + green);
      }
    }
  }
});

test('a replacement standing image or movie changes the shared release fingerprint', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'standing-media-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const directory of STANDING_MEDIA_DIRECTORIES) {
    mkdirSync(join(folder, directory.slice(1)), { recursive: true });
  }
  const body = join(folder, 'assets/unreal-positions/standing/base.webp');
  const movie = join(folder, 'assets/arena/dojo/standing_stance/fighter-side.mp4');
  writeFileSync(body, 'first standing pose');
  writeFileSync(movie, 'first stance movie');
  const first = standingMediaVersion(folder);
  assert.match(first, /^[a-f0-9]{16}$/);
  writeFileSync(body, 'first standing pose');
  assert.equal(standingMediaVersion(folder), first);
  writeFileSync(body, 'second standing pose');
  const second = standingMediaVersion(folder);
  assert.notEqual(second, first);
  writeFileSync(movie, 'second stance movie');
  assert.notEqual(standingMediaVersion(folder), second);
});
