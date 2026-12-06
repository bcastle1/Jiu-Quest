import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STANDING_MEDIA_DIRECTORIES } from '../src/unreal/standingMedia.js';
import { standingMediaVersion } from '../tools/standing_media_version.mjs';
import test from 'node:test';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import proofs from '../src/unreal/athletePresetStanding.pins.json' with { type: 'json' };
import { PRESET_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { standingHeadPictures } from '../src/unreal/athleteHeads.js';
import stills from '../src/unreal/positionStills.data.js';
import { fittedStandingEyes, fittedStandingJackets, fittedStandingSprite } from '../src/unreal/standingPoseFit.js';
import fit from '../src/unreal/standingFit.json' with { type: 'json' };
import eyeTiles from '../src/unreal/standingEyeTiles.json' with { type: 'json' };
import fitProof from '../src/unreal/standingFit.pins.json' with { type: 'json' };

test('the fitted artwork is pinned to the five revised wardrobe captures', () => {
  const passes = ['ref__base', 'ref__lead-belt-white', 'ref__lead-gi-white', 'ref__other-belt-white', 'ref__other-gi-white'];
  assert.deepEqual(Object.keys(fitProof.after).sort(), passes);
  assert.deepEqual(Object.keys(fitProof.before).sort(), passes);
  for (const pass of passes) {
    assert.match(fitProof.after[pass], /^[a-f0-9]{64}$/);
    assert.notEqual(fitProof.after[pass], fitProof.before[pass], pass);
  }
  const folder = new URL('../public/assets/unreal-positions/standing/shoulders/', import.meta.url);
  const names = readdirSync(folder, {recursive:true}).map(name => name.replaceAll('\\', '/')).filter(name => name.endsWith('.webp')).sort();
  const hash = createHash('sha256');
  for (const name of names) {
    const bytes = readFileSync(new URL(name, folder));
    hash.update(name + ' ' + createHash('sha256').update(bytes).digest('hex') + '\n');
  }
  assert.equal(names.length, 100);
  assert.equal(hash.digest('hex'), fitProof.patchSetSha256);
});

test('each rendered head uses its own iris tile in the same crop and hairstyle', async () => {
  const sharp = loadSharp();
  const still = stills.find(entry => entry.position === 'standing');
  for (const [role, faces] of Object.entries(eyeTiles)) {
    for (const { box, names } of Object.values(faces)) {
      assert.equal(names.length, 36);
      const patches = names.map(name => {
        const url = '/assets/unreal-positions/standing/heads/' + name + '.webp';
        const [eye] = fittedStandingEyes(still, [{ role, url }]);
        return eye;
      });
      assert.equal(new Set(patches.map(patch => patch.style.backgroundPosition)).size, names.length);
      assert.equal(new Set(patches.map(patch => patch.url)).size, 1);
      const { width, height, hasAlpha } = await sharp(readFileSync(new URL('../public' + patches[0].url, import.meta.url))).metadata();
      assert.deepEqual([width, height, hasAlpha], [box[2] * names.length, box[3], true]);
    }
  }
});

test('every saved neutral outfit has a matching dark and tintable patch in each role', async () => {
  const still = stills.find(entry => entry.position === 'standing');
  const sharp = loadSharp();
  for (const role of ['lead', 'other']) {
    const layer = role + 'Jacket';
    const sources = [{ [layer]: still.layers[layer] }, { [layer]: '/assets/unreal-positions/standing/heads/' + role + '-jacket-dean.webp' }];
    for (const { id } of PRESET_FACES) {
      for (const styled of [false, true]) {
        const fighter = { athleteFace: id, athleteHair: 'shaved', athleteHairStyled: styled };
        const { layers } = standingHeadPictures(still, { [role]: fighter });
        const patch = fittedStandingJackets(still, layers).find(candidate => candidate.layer === layer);
        assert.equal(patch.url.includes('/feminine/'), hasFeminineBody(id), id);
        assert.equal(patch.waistUrl.includes('/feminine/'), hasFeminineBody(id), id);
        sources.push(layers);
      }
    }
    for (const layers of sources) {
      const patch = fittedStandingJackets(still, layers).find(candidate => candidate.layer === layer);
      for (const url of [patch.url, patch.waistUrl]) {
        const meta = await sharp(readFileSync(new URL('../public' + url, import.meta.url))).metadata();
        const [, , width, height] = fit[role].box;
        assert.deepEqual([meta.width, meta.height], [width, height * 2], url);
      }
    }
    const point = fittedStandingSprite({ role, style: { left:'32%', top:'5%', width:'12%', height:'15%' } }, still);
    assert.ok(point.transform.includes('matrix(') && !point.transform.includes('NaN'));
  }
});

test('standing head and hair registration follows the native eye and nose landmarks', () => {
  // Measured independently on the paired camera before and after the head pitch,
  // in the native frame. The web artwork crops 510 px at the left and 255 at the top.
  const points = {
    lead: [[1155.853,462.9343,1155.8163,463.1554], [1170.9122,485.6202,1168.6748,486.9655]],
    other: [[1459.377,449.1386,1459.4492,449.3534], [1447.9814,474.4596,1450.384,475.4064]],
  };
  for (const [role, landmarks] of Object.entries(points)) {
    const [a, b, tx, c, d, ty] = fit[role].transform;
    for (const [x0, y0, x1, y1] of landmarks) {
      const x = x0 - 510, y = y0 - 255;
      assert.ok(Math.hypot(a*x+b*y+tx - (x1-510), c*x+d*y+ty - (y1-255)) < 1, role);
    }
  }
});

test('the revised camera plates preserve the selected body at the chest and waist in both roles', async () => {
  const sharp = loadSharp();
  const root = new URL('../public/assets/unreal-positions/standing/shoulders/', import.meta.url);
  for (const [role, { box: [left, top, width, height] }] of Object.entries(fit)) {
    const jacket = async path => sharp(readFileSync(new URL(path, root)))
      .extract({left: 0, top: height, width, height}).extractChannel('green').raw().toBuffer();
    const baseline = await jacket(`hair-bases/aoi/${role}-jacket.webp`);
    function edge(pixels, row, fromRight) {
      const [lo, hi] = role === 'lead' ? [120, 415] : [610, 940];
      for (let x = fromRight ? hi : lo; x >= lo && x <= hi; x += fromRight ? -1 : 1) {
        const local = Math.round(x*1.5) - left;
        if (local >= 0 && local < width && pixels[(Math.round(row*1.5)-top)*width+local] > 68) return x;
      }
      assert.fail('Missing jacket edge at ' + role + ' ' + row);
    }
    for (const { id } of PRESET_FACES.filter(face => hasFeminineBody(face.id))) {
      const fitted = await jacket(`feminine/hair-bases/${id}/${role}-jacket.webp`);
      for (const [row, front, minimum] of [[240, true, 3], [285, false, 12]]) {
        const fromRight = (role === 'lead') === front;
        const travel = edge(fitted, row, fromRight) - edge(baseline, row, fromRight);
        assert.ok(travel*(role === 'lead' ? 1 : -1) >= minimum, `${id} ${role} at row ${row}`);
      }
    }
  }
});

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

test('the selected standing fit changes chest, waist and hip contours and preserves the other athlete and floor', async () => {
  const sharp = loadSharp();
  const root = new URL('../public/assets/unreal-positions/standing/', import.meta.url);
  const crops = { lead: { left: 810, top: 0, width: 810, height: 1080 }, other: { left: 0, top: 0, width: 810, height: 1080 } };
  for (const [role, opposite] of Object.entries(crops)) {
    const file = 'presets/tuya/' + role;
    const read = (fit, layer) => sharp(readFileSync(new URL((fit ? 'feminine/' : '') + file + '-' + layer + '.webp', root)));
    for (const area of [opposite, { left: 0, top: 730, width: 1620, height: 350 }]) {
      const pair = await Promise.all([false, true].map(fit => read(fit, 'base').extract(area).raw().toBuffer()));
      assert.ok(pair[0].equals(pair[1]), role + ' keeps the opposite fighter and floor pixel-identical');
    }
    const jackets = await Promise.all([false, true].map(fit => read(fit, 'jacket').extractChannel('green').raw().toBuffer()));
    // Horizontal slices on the 1080 × 720 reference. Sample the side of the
    // jacket facing the camera at the chest, small of the back, and hip.
    function edge(pixels, y, from, to, step) {
      for (let x = from; x !== to; x += step) {
        const index = Math.round(y * 1.5) * 1620 + Math.round(x * 1.5);
        if (pixels[index] > 68) return x;
      }
      assert.fail(role + ' jacket is missing at ' + y);
    }
    const left = role === 'lead';
    for (const [y, forward, sign] of [[240, true, 1], [285, false, 1], [345, false, -1]]) {
      const fromRight = left === forward;
      const low = left ? 120 : 610, high = left ? 415 : 940;
      const [before, after] = jackets.map(jacket => edge(jacket, y, fromRight ? high : low, fromRight ? low : high, fromRight ? -1 : 1));
      assert.ok((after - before) * sign * (left ? 1 : -1) >= 5, role + ' changes the garment contour at ' + y);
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
