import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import stanceAssets from '../src/unreal/stanceAssets.json' with { type: 'json' };
import unrealStancePictures from '../src/unreal/stancePictures.data.js';
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import { MAX_STRIPES } from '../src/beltProgress.js';
import { BELTS } from '../src/data/curriculum.js';
import regions from '../src/assets/stance-ranks/regions.json' with { type: 'json' };
import retired from '../tools/retired_stance.json' with { type: 'json' };
import { customizationOptions } from '../src/storage.js';

const repoPath = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const repoFile = (path) => readFileSync(repoPath(path));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('there is one Unreal-style picture for every stance a player can pick, in the picker\'s order', () => {
  assert.deepEqual(unrealStancePictures.map((picture) => picture.stance), customizationOptions.stances);
  assert.equal(unrealStancePictures.length, 5);
  assert.ok(!unrealStancePictures.some(picture => picture.stance === retired.picture.stance));
  assert.throws(() => { unrealStancePictures.push({}); }, TypeError);
  assert.throws(() => { unrealStancePictures[0].src = 'changed'; }, TypeError);
});

test('every published stance picture is the pinned file: a small four-by-five WebP', () => {
  let total = 0;
  for (const picture of unrealStancePictures) {
    assert.match(picture.src, /^\/assets\/unreal-stances\/[a-z-]+\.webp$/);
    const bytes = repoFile(`public${picture.src}`);
    assert.equal(bytes.length, picture.bytes, `${picture.stance} size`);
    assert.equal(sha256(bytes), picture.sha256, `${picture.stance} was replaced or re-encoded`);
    assert.equal(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 16), 'RIFFWEBPVP8 ', `${picture.stance} is a lossy WebP`);
    assert.deepEqual([bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff], [picture.width, picture.height], `${picture.stance} pixel size`);
    assert.deepEqual([picture.width, picture.height], [480, 600]);
    assert.ok(picture.bytes < 90 * 1024, `${picture.stance} is ${picture.bytes} bytes`);
    // The picture it was made from, as the image job's receipt listed it.
    assert.match(picture.sourceSha256, /^[0-9a-f]{64}$/);
    assert.notEqual(picture.sourceSha256, picture.sha256);
    total += picture.bytes;
  }
  assert.ok(total < 450 * 1024, `the stance pictures are ${total} bytes`);
  assert.equal(new Set(unrealStancePictures.map((picture) => picture.sourceSha256)).size, unrealStancePictures.length, 'distinct stance pictures');
  assert.equal(new Set(unrealStancePictures.map((picture) => picture.src)).size, unrealStancePictures.length);
  const allPictures = [...unrealStancePictures, retired.picture];
  assert.equal(sha256(repoFile('public' + retired.picture.src)), retired.picture.sha256);
  assert.deepEqual(readdirSync(repoPath('public/assets/unreal-stances')).map((file) => `/assets/unreal-stances/${file}`).sort(), allPictures.map((picture) => picture.src).sort());
});

test('stance card poses are the first frame of each standing track in card order', () => {
  const poses = repoFile('src/assets/stance-card-poses.bin');
  const ids = Object.keys(stanceAssets.cards);
  const frameBytes = 67 * 12 * 4;
  assert.equal(ids.length, unrealStancePictures.length);
  assert.equal(poses.length, ids.length * frameBytes);
  ids.forEach((id, index) => {
    const track = gunzipSync(repoFile(`public/assets/study-cast/${stanceAssets.files[id]}`));
    assert.deepEqual(poses.subarray(index * frameBytes, (index + 1) * frameBytes), track.subarray(0, frameBytes), id);
  });
});

test('Profile, Arena and Admin use the same five pictures with the correct fighter or rival', () => {
  const app = repoFile('src/App.jsx').toString('utf8');
  const picker = repoFile('src/components/StancePicker.jsx').toString('utf8');
  const hook = repoFile('src/components/useStancePortraits.js').toString('utf8');
  assert.match(app, /import unrealStancePictures from '\.\/unreal\/stancePictures\.data\.js';/);
  assert.match(app, /const unrealStanceArt = Object\.fromEntries\(unrealStancePictures\.map\(\(picture\) => \[picture\.stance, standingMediaUrl\(picture\.src\)\]\)\);/);
  assert.equal(app.match(/<StancePicker\b/g)?.length, 2);
  assert.match(app, /className="unreal-stances"/);
  assert.match(app, /getImage=\{\(stance\) => unrealStanceArt\[stance\]\}/);
  assert.match(app, /<StancePicker value=\{fighter\.stance\} rank=\{beltStatus\} fighter=\{fighter\}/);
  assert.match(hook, /useStancePortraits\(fighter, rank, side = 'fighter', onlyId\)/);
  assert.match(hook, /const look = fighter && studyLook\(fighter, side, rank\)/);
  assert.match(picker, /const portraits = useStancePortraits\(fighter, rank\)/);
  assert.match(app, /const portraits = useStancePortraits\(fighter, rank, side\)/);
  assert.match(app, /<RivalStanceField npc=\{npc\}/);
  assert.match(app, /<StancePicker compact value=\{npc\.stance\} rank=\{npc\} fighter=\{nearby \? npc : null\} side="opponent"/);
  assert.match(app, /<StanceCard stance=\{stance\} src=\{src\} rank=\{rank\} portrait=\{portraits\?\.\[stance\]\}/);
  assert.match(repoFile('src/components/CombatArenaView.jsx').toString(), /<StancePicker\s+value=\{fighter\.stance\}\s+rank=\{beltStatus\}\s+fighter=\{fighter\}/);
  assert.match(picker, /<StanceCard stance=\{option\.stance\}[^>]*portrait=\{portraits\?\.\[option\.stance\]\}/);
});

test('each stance has a transparent belt overlay for every rank in its own camera frame', () => {
  assert.deepEqual(Object.keys(regions), UNREAL_STANCES.map(({ id }) => id));
  for (const { id, width, height } of UNREAL_STANCES) {
    const [x, y, w, h] = regions[id];
    assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, id);
    const png = repoFile(`src/assets/stance-ranks/${id}.png`);
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(png[25], 6, 'RGBA pixels');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [w * (MAX_STRIPES + 1), h * BELTS.length], id);
  }
});

test('Overview uses the active fighter without the standing clip poster', () => {
  for (const path of ['src/main.jsx', 'src/components/UnrealAthlete.css', 'src/game/overview.css']) {
    assert.doesNotMatch(repoFile(path).toString('utf8'), /standing-stance-poster|standing_stance\/fighter-side\.webp/);
  }
});
