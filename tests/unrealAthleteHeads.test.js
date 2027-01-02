import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ATHLETE_BEARDS, ATHLETE_FACES, CUSTOMIZABLE_FACES, PRESET_FACES, RENDERED_HAIRS, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS, ATHLETE_HEAD_FIELDS, DEFAULT_ATHLETE_HEAD,
  athleteHairsForFace, athleteHeadFields, athleteHeadKey, athleteHeadKeys, athleteHeadOf, isBaseAthleteHead, isDefaultAthleteHead,
} from '../src/unreal/athleteHeadOptions.js';
import {
  ATHLETE_HEADS, PUBLISHED_ATHLETE_PICTURE, athleteBaseUrl, athleteHeadPicture, athleteHeadThumb, athleteHairThumb, athleteHeadUrl, athleteJacketUrl,
  standingBaseUrl, standingHeadPictures, standingHeadUrl, standingJacketUrl,
} from '../src/unreal/athleteHeads.js';
import pins from '../src/unreal/athleteHeads.pins.js';
import { loadSharp, SCENES } from '../tools/build_unreal_athlete_heads.mjs';
import { DEAN_COLLAR } from '../tools/fit_dean_front_collar.mjs';
import presetFronts from '../src/unreal/athletePresetFronts.json' with { type: 'json' };
import presetStanding from '../src/unreal/athletePresetStanding.json' with { type: 'json' };
import fittedStandingFaces from '../src/unreal/feminineBodyFaces.json' with { type: 'json' };
import { UNREAL_ATHLETE } from '../src/unreal/athlete.js';
import { findUnrealPositionStill } from '../src/unreal/positionStills.js';
import { ATHLETE_STAND_IN, classicStandIn, standInAppearance } from '../src/unreal/athleteStandIn.js';
import { toUnityAthlete } from '../src/unity/bridge.js';
import { createFighter, customizationOptions, loadState, saveState } from '../src/storage.js';
import { HEAD_PICTURE, headPicture } from '../tools/unreal_athlete_head_picture.mjs';

const repoFile = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)));
const STORAGE_KEY = 'jiuquest:v1';
const baseKey = (face) => athleteHeadKey({ face: face.id, ...face.base });
const KEYS = athleteHeadKeys();
const BASE_KEYS = CUSTOMIZABLE_FACES.map(baseKey);
const LAID = KEYS.filter((key) => !BASE_KEYS.includes(key));
const OTHER_FACES = CUSTOMIZABLE_FACES.slice(1).map((face) => face.id);
const feminineFaces = new Set(['tuya', 'vivian', 'aera', 'celeste', 'etta', 'jelena']);
const feminineFolder = '/assets/unreal-athlete/feminine';
const still = findUnrealPositionStill('standing');
const { athlete, standing } = ATHLETE_HEADS;
const withHead = (head) => ({ name: 'Tester', giTop: '#f8fbff', giPants: '#f8fbff', ...Object.fromEntries(Object.entries(head).map(([part, id]) => [ATHLETE_HEAD_FIELDS[part], id])) });

// Size and transparency of a WebP file from its first chunk.
function webp(bytes) {
  assert.equal(bytes.toString('latin1', 0, 4), 'RIFF');
  assert.equal(bytes.toString('latin1', 8, 12), 'WEBP');
  const kind = bytes.toString('latin1', 12, 16);
  if (kind === 'VP8 ') return { alpha: false, width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8X') return { alpha: (bytes[20] & 0x10) !== 0, width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (kind === 'VP8L') { const bits = bytes.readUInt32LE(21); return { alpha: ((bits >>> 28) & 1) === 1, width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }; }
  throw new Error(`unexpected WebP chunk ${kind}`);
}

function onDevice(fighters, run) {
  const original = globalThis.window;
  const values = new Map();
  if (fighters) values.set(STORAGE_KEY, JSON.stringify({ selectedFighterId: fighters[0].id, fighters }));
  globalThis.window = { localStorage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } };
  try { return run(values); } finally {
    if (original === undefined) delete globalThis.window; else globalThis.window = original;
  }
}

// Every published file the choices need, by the page's own naming.
function expectedFiles() {
  const files = [];
  for (const face of OTHER_FACES) files.push({ url: athleteBaseUrl(face), size: [athlete.width, athlete.height], alpha: false, what: `front base ${face}` });
  for (const face of OTHER_FACES) files.push({ url: athleteJacketUrl(face), size: [athlete.width, athlete.height], alpha: false, what: `front jacket ${face}` });
  for (const key of LAID) files.push({ url: athleteHeadUrl(key), size: athlete.headBox.slice(2), alpha: true, what: `front head ${key}` });
  for (const face of CUSTOMIZABLE_FACES) for (const hair of RENDERED_HAIRS) files.push({ url: athleteHairThumb(face.id, hair.id), size: [athlete.thumbSize, athlete.thumbSize], alpha: false, what: `thumb ${face.id} ${hair.id}` });
  for (const role of ['lead', 'other']) {
    for (const face of OTHER_FACES) files.push({ url: standingBaseUrl(still, role, face), size: [standing.width, standing.height], alpha: false, what: `standing ${role} base ${face}` });
    for (const face of OTHER_FACES) files.push({ url: standingJacketUrl(still, role, face), size: [standing.width, standing.height], alpha: false, what: `standing ${role} jacket ${face}` });
    for (const key of LAID) files.push({ url: standingHeadUrl(role, key), size: standing[role].headBox.slice(2), alpha: true, what: `standing ${role} head ${key}` });
  }
  return files;
}

test('the two faces with custom renders support five hairstyles, four hair colours and two beards', () => {
  assert.deepEqual(CUSTOMIZABLE_FACES.map((face) => face.id), ['original', 'dean']);
  assert.deepEqual(RENDERED_HAIRS.map((hair) => hair.id), ['fringe', 'skin-fade', 'coily-fade', 'coil-buzz', 'shaved']);
  assert.equal(new Set(PRESET_FACES.map(face => face.nativeHair)).size, 15);
  assert.equal(ATHLETE_HAIRS.length, 18);
  assert.deepEqual(new Set(ATHLETE_HAIRS.map(hair => hair.id)), new Set([...RENDERED_HAIRS.map(hair => hair.id), ...PRESET_FACES.map(face => face.nativeHair)]));
  assert.deepEqual(ATHLETE_HAIR_COLORS.map((color) => color.id), ['black', 'brown', 'blond', 'grey']);
  assert.deepEqual(ATHLETE_BEARDS.map((beard) => beard.id), ['none', 'stubble']);
  for (const list of [ATHLETE_FACES, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS, ATHLETE_BEARDS]) {
    assert.equal(new Set(list.map((option) => option.id)).size, list.length);
    for (const option of list) assert.ok(option.label.length > 2 && /^[a-z0-9-]+$/.test(option.id), option.id);
    assert.throws(() => { list[0].label = 'changed'; }, TypeError);
  }
  for (const color of ATHLETE_HAIR_COLORS) assert.match(color.swatch, /^#[0-9a-f]{6}$/);
  // The first face is the published athlete, and a default head is exactly that athlete.
  assert.deepEqual({ face: ATHLETE_FACES[0].id, ...ATHLETE_FACES[0].base }, { ...DEFAULT_ATHLETE_HEAD });
  assert.deepEqual(Object.keys(ATHLETE_HEAD_FIELDS), ['face', 'hair', 'hairColor', 'beard']);
  for (const face of CUSTOMIZABLE_FACES) assert.ok(KEYS.includes(baseKey(face)), `${face.id} base is one of the choices`);
});

test('the five female-only styles follow the Unreal face regardless of the saved Classic gender', () => {
  const exclusive = ['braided-updo', 'straight-bangs', 'messy-bob', 'layered-bob', 'curly-bob'];
  for (const { id } of ATHLETE_FACES) {
    const female = feminineFaces.has(id);
    const options = athleteHairsForFace(id);
    assert.equal(options.length, female ? 18 : 13);
    for (const { id: hair } of ATHLETE_HAIRS) {
      const allowed = female || !exclusive.includes(hair);
      assert.equal(options.some(option => option.id === hair), allowed, `${id}/${hair}`);
      const fighter = createFighter({ athleteFace: id, gender: female ? 'boy' : 'girl',
        athleteHair: hair, athleteHairStyled: true, athleteHairColor: 'brown' });
      assert.equal(fighter.athleteHair, allowed ? hair : 'fringe');
      assert.equal(fighter.athleteHairColor, 'brown');
    }
  }
});

test('loading and saving replaces restricted styles only on male profiles and rivals', () => {
  const old = { id: 'old', look: 'unreal', athleteFace: 'dean', athleteHair: 'messy-bob',
    athleteHairStyled: true, athleteHairColor: 'blond', wins: 7 };
  const other = { ...old, id: 'other', athleteFace: 'etta' };
  onDevice([old, other], values => {
    const state = loadState();
    assert.deepEqual(state.fighters.map(fighter => fighter.athleteHair), ['fringe', 'messy-bob', 'curly-fade']);
    assert.equal(state.fighters[0].wins, 7);
    assert.equal(state.fighters[0].athleteHairColor, 'blond');
    assert.ok(saveState({ ...state, fighters: [old, other], npcs: [other, old] }).ok);
    const saved = JSON.parse(values.get(STORAGE_KEY));
    assert.deepEqual(saved.fighters.map(fighter => [fighter.id, fighter.athleteHair]), [
      ['old', 'fringe'], ['other', 'messy-bob'], ['fighter-gus', 'curly-fade'],
    ]);
    assert.deepEqual(saved.npcs.map(npc => npc.athleteHair), ['messy-bob', 'fringe']);
  });
});

test('the two base faces use the same registered portrait crop as the preset faces', async () => {
  const sharp = loadSharp();
  const [left, top, width, height] = SCENES.front.thumbBox;
  for (const { id } of CUSTOMIZABLE_FACES) {
    const url = athleteHeadThumb(id);
    const bytes = repoFile(`public${url}`);
    assert.deepEqual(webp(bytes), { width, height, alpha: false });
    const expected = await sharp(repoFile(`public${athleteBaseUrl(id)}`))
      .extract({ left, top, width, height }).raw().toBuffer();
    const portrait = await sharp(bytes).raw().toBuffer();
    const meanError = expected.reduce((sum, value, i) => sum + Math.abs(value - portrait[i]), 0) / expected.length;
    assert.ok(meanError < 3, `${id} keeps its own face in the roster's front-camera crop`);
  }
});

test('face and hairstyle choices keep the top of every cut inside the frame', async () => {
  const sharp = loadSharp();
  for (const { id } of ATHLETE_FACES) {
    const choices = [athleteHeadThumb(id), ...athleteHairsForFace(id).map(hair => athleteHairThumb(id, hair.id))];
    for (const url of choices) {
      const { data, info } = await sharp(repoFile(`public${url}`)).greyscale().raw().toBuffer({ resolveWithObject: true });
      // Allow faint WebP noise on the black background.
      assert.ok(data.subarray(0, info.width).every(value => value < 12), url);
    }
  }
});

test('all selected MetaHuman identities save independently and display their own portrait', () => {
  const labels = ['Mateo', 'Omari', 'Orlando', 'Trey', 'Tuya', 'Victor', 'Vivian', 'Walter', 'Aera', 'Aoi', 'Cameron', 'Bruce', 'Celeste', 'Etta', 'Isaiah', 'Jelena', 'Kelvin'];
  assert.deepEqual(ATHLETE_FACES.map(({ label }) => label), ['Standard', 'Dean', ...labels]);
  assert.equal(new Set(presetFronts).size, presetFronts.length);
  assert.ok(presetFronts.every((id) => PRESET_FACES.some((face) => face.id === id)));
  const portraits = new Set();
  const bodies = new Set();
  for (const { id, label, portrait, front, nativeHair } of PRESET_FACES) {
    const fighter = createFighter({ name: id, look: 'unreal', athleteFace: id, athleteHairColor: 'blond' });
    onDevice([fighter], () => assert.equal(loadState().fighters[0].athleteFace, id));
    assert.equal(athleteHeadThumb(id), portrait);
    assert.equal(portrait, athleteHairThumb(id, id === 'walter' ? 'fringe' : nativeHair),
      'a missing full-body layer falls back to a head-and-collar portrait');
    const picture = athleteHeadPicture(fighter);
    const identity = { key: id, label, portrait };
    const feminine = feminineFaces.has(id);
    const base = feminine ? `${feminineFolder}/${id}/native-base.webp` : front?.base ?? null;
    const jacket = feminine ? `${feminineFolder}/${id}/native-jacket.webp` : front?.jacket ?? null;
    assert.equal(athleteBaseUrl(id), base);
    assert.equal(athleteJacketUrl(id), jacket);
    if (front) {
      const wardrobe = feminine ? { pants: `${feminineFolder}/pants.webp`, belt: `${feminineFolder}/belt.webp` } : {};
      if (id === 'walter') {
        assert.equal(portrait, athleteHairThumb(id, 'fringe'));
        assert.equal(picture.key, 'walter/fringe/black');
        assert.equal(picture.fallbackPortrait.portrait, portrait);
      } else {
        assert.deepEqual(picture, { key: id, baseKey: id, base, jacket, ...wardrobe, head: null, fallbackPortrait: identity });
      }
      for (const file of [base, jacket, ...Object.values(wardrobe)]) {
        const pixels = repoFile(`public${file}`);
        const { width, height } = webp(pixels);
        assert.deepEqual([width, height], [athlete.width, athlete.height], file);
        if (file === base) bodies.add(createHash('sha256').update(pixels).digest('hex'));
      }
    } else {
      assert.deepEqual(picture, identity);
    }
    assert.equal(athleteHeadKey(athleteHeadOf(fighter)), id);
    const pinnedOriginal = createFighter({ athleteFace: id, athleteHair: nativeHair,
      athleteHairColor: 'groom', athleteHairStyled: true });
    if (id === 'walter') assert.equal(athleteHeadPicture(pinnedOriginal).key, 'walter/fringe/groom');
    else assert.deepEqual(athleteHeadPicture(pinnedOriginal), picture, `${id} keeps its own native groom material`);
    assert.equal(classicStandIn(fighter).skinTone, fighter.skinTone);
    assert.equal(classicStandIn(fighter).gender, feminine ? 'girl' : fighter.gender);
    assert.equal(classicStandIn({ ...fighter, look: 'classic' }).gender, fighter.gender);
    assert.deepEqual(standingHeadPictures(still, { lead: fighter }).heads, []);
    const bytes = repoFile(`public${portrait}`);
    const { width, height } = webp(bytes);
    assert.ok(width === height && width >= 128, label);
    portraits.add(createHash('sha256').update(bytes).digest('hex'));
  }
  assert.equal(portraits.size, labels.length);
  assert.equal(bodies.size, presetFronts.length);
});

test('the six front-view jackets drape over the chest, belt and trouser hips', async () => {
  const sharp = loadSharp();
  async function garmentEdges(url, y, left = 0, width = athlete.width) {
    const row = await sharp(repoFile(`public${url}`))
      .extract({ left, top: y, width, height: 1 }).greyscale().raw().toBuffer();
    const first = row.findIndex(value => value > 30);
    const last = row.findLastIndex(value => value > 30);
    assert.ok(first >= 0 && last > first, `visible cloth in ${url} at y=${y}`);
    return { left: left + first, right: left + last, width: last - first + 1 };
  }
  async function meanClothLight(url, x, y) {
    const patch = await sharp(repoFile(`public${url}`))
      .extract({ left: x - 6, top: y - 6, width: 13, height: 13 }).greyscale().raw().toBuffer();
    return patch.reduce((sum, pixel) => sum + pixel, 0) / patch.length;
  }
  const waist = (await garmentEdges(UNREAL_ATHLETE.layers.belt, 750)).width;
  const fittedWaist = (await garmentEdges(`${feminineFolder}/belt.webp`, 750)).width;
  const widthRatio = fittedWaist / waist;
  assert.ok(widthRatio >= 0.83 && widthRatio <= 0.91, `fuller waist under the belt (${fittedWaist} vs ${waist} px)`);
  // Sample between the hanging hands, above and below the jacket opening.
  const hip = await garmentEdges(`${feminineFolder}/pants.webp`, 878, 252, 386);
  for (const face of PRESET_FACES.filter(({ id }) => feminineFaces.has(id))) {
    const source = (await garmentEdges(face.front.jacket, 400)).width;
    for (const variant of ['native', 'styled']) {
      const jacket = `${feminineFolder}/${face.id}/${variant}-jacket.webp`;
      const fitted = (await garmentEdges(jacket, 400)).width;
      assert.ok(source - fitted >= 20, `${face.id} ${variant}: narrower shoulders (${fitted} vs ${source} px)`);
      // The nearer panel catches light above its underfold. Average fabric
      // patches away from the lapel seam so small texture changes are tolerated.
      const contrast = await meanClothLight(jacket, 499, 424) - await meanClothLight(jacket, 504, 510);
      assert.ok(contrast >= 48 && contrast <= 70, `${face.id} ${variant}: chest fold contrast ${contrast.toFixed(1)}`);
      const hem = await garmentEdges(jacket, 846, 252, 386);
      assert.ok(hem.width > fittedWaist && hem.width < fittedWaist * 1.24, `${jacket}: waist-to-hem drape`);
      assert.ok(Math.abs(hem.left - hip.left) <= 8 && Math.abs(hem.right - hip.right) <= 8,
        `${jacket}: the jacket meets the trousers on both sides`);
    }
  }
});

test('each fitted front view keeps both open hands in proportion to the wrist', async () => {
  const sharp = loadSharp();
  async function handSize(url, crop) {
    const { data, info } = await sharp(repoFile(`public${url}`)).extract(crop).raw().toBuffer({ resolveWithObject: true });
    let left = crop.width, right = -1, tip = -1;
    for (let y = 0; y < crop.height; y++) {
      for (let x = 0; x < crop.width; x++) {
        const i = (y * crop.width + x) * info.channels;
        // Warm skin on the neutral base plate excludes reflected cloth light.
        if (data[i] <= 18 || data[i] - data[i + 2] <= 10) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        tip = y;
      }
    }
    assert.ok(right > left && tip > 0, `visible hand in ${url}`);
    return { width: right - left + 1, length: tip + 1 };
  }
  const hands = [
    { left: 150, top: 835, width: 105, height: 185 },
    { left: 644, top: 840, width: 136, height: 180 },
  ];
  for (const id of feminineFaces) {
    for (const [variant, folder] of [['native', 'presets'], ['styled', 'hair-bases']]) {
      for (const crop of hands) {
        const source = await handSize(`/assets/unreal-athlete/${folder}/${id}/base.webp`, crop);
        const fitted = await handSize(`${feminineFolder}/${id}/${variant}-base.webp`, crop);
        assert.ok(fitted.width / source.width >= 0.87 && fitted.width / source.width <= 0.95, `${id} ${variant} palm`);
        assert.ok(fitted.length / source.length >= 0.90 && fitted.length / source.length <= 0.95, `${id} ${variant} fingers`);
      }
    }
  }
});

test('every selected standing face resolves to its verified base and collar in either role', () => {
  assert.equal(new Set(presetStanding).size, presetStanding.length);
  assert.ok(presetStanding.every((id) => PRESET_FACES.some((face) => face.id === id)));
  if (presetStanding.length) {
    const folder = new URL('../public/assets/unreal-positions/standing/presets/', import.meta.url);
    assert.deepEqual(readdirSync(folder).sort(), [...presetStanding].sort());
    for (const id of presetStanding) {
      assert.deepEqual(readdirSync(new URL(id, folder)).sort(), ['lead-base.webp', 'lead-jacket.webp', 'other-base.webp', 'other-jacket.webp']);
    }
  }
  const reference = { name: 'Reference athlete' };
  const baseHashes = new Set();
  for (const face of PRESET_FACES) {
    for (const role of ['lead', 'other']) {
      const opposite = role === 'lead' ? 'other' : 'lead';
      const fighters = { [role]: { athleteFace: face.id }, [opposite]: reference };
      const selected = standingHeadPictures(still, fighters);
      assert.deepEqual(selected.heads, []);
      const fallback = face.id === 'walter';
      if (fallback) assert.ok(selected.hairs[0].url.endsWith('/fringe-black.webp'));
      else assert.deepEqual(selected.hairs, []);
      const older = { athleteFace: face.id, athleteHair: 'fringe', athleteHairColor: 'blond' };
      assert.deepEqual(standingHeadPictures(still, { ...fighters, [role]: older }), selected,
        'the original groom survives a legacy save containing unrelated hair fields');
      const restored = { ...older, athleteHair: face.nativeHair, athleteHairColor: 'groom', athleteHairStyled: true };
      const restoredPicture = standingHeadPictures(still, { ...fighters, [role]: restored });
      if (fallback) assert.ok(restoredPicture.hairs[0].url.endsWith('/fringe-groom.webp'));
      else assert.deepEqual(restoredPicture, selected, 'restoring the original groom uses the published native face');
      if (!presetStanding.includes(face.id)) {
        assert.equal(standingBaseUrl(still, role, face.id), null);
        assert.equal(selected.base, still.layers.base);
        assert.deepEqual(selected.layers, {});
        continue;
      }
      const fitted = fittedStandingFaces.includes(face.id);
      const folder = '/assets/unreal-positions/standing' + (fitted ? '/feminine' : '');
      const directory = `${folder}/${fallback ? 'hair-bases' : 'presets'}/${face.id}`;
      const base = `${directory}/${role}-base.webp`;
      const jacket = `${directory}/${role}-jacket.webp`;
      assert.equal(selected.base, base);
      assert.equal(selected.key, [base, ...selected.hairs.map(hair => hair.url)].join('|'));
      const clothing = { [`${role}Jacket`]: jacket };
      if (fitted) {
        clothing[role + 'Pants'] = `${folder}/${role}-pants.webp`;
        clothing[role + 'Belt'] = `${folder}/${role}-belt.webp`;
      }
      assert.deepEqual(selected.layers, clothing);
      for (const url of [base, ...Object.values(clothing)]) {
        const pixels = repoFile(`public${url}`);
        const { width, height } = webp(pixels);
        assert.deepEqual([width, height], [still.width, still.height]);
        if (url === base) baseHashes.add(createHash('sha256').update(pixels).digest('hex'));
      }
      assert.equal(standingBaseUrl({ ...still, position: 'mount' }, role, face.id), null);
    }
  }
  assert.equal(baseHashes.size, 2 * presetStanding.length, 'each verified face and role has its own image');
});

test('every standing fighter can wear each available hairstyle and color in either position', () => {
  const images = new Map();
  // Compare the actual artwork, independently of the runtime cache keys or option labels.
  function fingerprint(url) {
    if (!images.has(url)) {
      assert.ok(url.startsWith('/assets/unreal-positions/standing/'), `standing camera artwork: ${url}`);
      const bytes = repoFile(`public${url}`);
      webp(bytes);
      images.set(url, createHash('sha256').update(bytes).digest('hex'));
    }
    return images.get(url);
  }
  for (const role of ['lead', 'other']) {
    const shavedFaces = new Set();
    for (const face of ATHLETE_FACES) {
      const stylePictures = new Set();
      const hairsForFace = athleteHairsForFace(face.id);
      for (const { id: hair } of hairsForFace) {
        const colorPictures = new Set();
        for (const color of [...ATHLETE_HAIR_COLORS.map((option) => option.id), 'groom']) {
          const fighter = { ...withHead({ face: face.id, hair, hairColor: color, beard: 'none' }), athleteHairStyled: true };
          const picture = standingHeadPictures(still, { [role]: fighter });
          const hairs = picture.hairs;
          const nativeGroom = face.nativeHair === hair && color === 'groom';
          const nativeHead = !face.portrait && RENDERED_HAIRS.some((option) => option.id === hair);
          assert.equal(hairs.length, hair === 'shaved' || nativeGroom || nativeHead ? 0 : 1, `${role} ${face.id} ${hair}/${color}`);
          if (face.portrait && !nativeGroom) {
            const folder = '/assets/unreal-positions/standing' + (fittedStandingFaces.includes(face.id) ? '/feminine' : '');
            const stem = `${folder}/hair-bases/${face.id}/${role}`;
            assert.equal(picture.base, `${stem}-base.webp`);
            assert.equal(picture.layers[`${role}Jacket`], `${stem}-jacket.webp`);
          }
          for (const sprite of hairs) {
            assert.equal(sprite.role, role);
            assert.ok(sprite.url.includes(`/hairstyles/${role}/`) && sprite.url.endsWith(`/${hair}-${color}.webp`), sprite.url);
            const [left, top, width, height] = ['left', 'top', 'width', 'height'].map((name) => parseFloat(sprite.style[name]));
            const [x, y, w, h] = standing[role].headBox;
            const cx = (left + width / 2) * still.width / 100;
            const cy = (top + height / 2) * still.height / 100;
            assert.ok(width > 0 && height > 0 && cx >= x && cx <= x + w && cy >= y && cy <= y + h,
              `${role} ${face.id} ${hair}: the groom lies on the head`);
          }
          const files = [picture.base, ...Object.values(picture.layers), ...picture.heads.map((head) => head.url), ...hairs.map((sprite) => sprite.url)];
          const signature = JSON.stringify([files.map(fingerprint), hairs.map((sprite) => sprite.style)]);
          if (hair === 'shaved' && color === 'black') shavedFaces.add(signature);
          if (color === 'black') stylePictures.add(signature);
          if (color !== 'groom') colorPictures.add(signature);
        }
        assert.equal(colorPictures.size, hair === 'shaved' ? 1 : ATHLETE_HAIR_COLORS.length, `${role} ${face.id} ${hair}: swatches change the rendered hair`);
      }
      assert.equal(stylePictures.size, hairsForFace.length, `${role} ${face.id}: every hairstyle changes the standing picture`);
    }
    assert.equal(shavedFaces.size, ATHLETE_FACES.length, `${role}: removing all hair retains each actor’s own face`);
  }
});

test('two standing fighters retain independent faces, hair colors and mirrored camera roles', () => {
  const lead = createFighter({ athleteFace: 'aoi', athleteHair: '360-waves', athleteHairColor: 'grey', athleteHairStyled: true });
  const other = createFighter({ athleteFace: 'etta', athleteHair: 'braided-updo', athleteHairColor: 'blond', athleteHairStyled: true });
  for (const [first, second] of [[lead, other], [other, lead]]) {
    const together = standingHeadPictures(still, { lead: first, other: second });
    const left = standingHeadPictures(still, { lead: first });
    const right = standingHeadPictures(still, { other: second });
    assert.equal(together.base, left.base);
    assert.equal(together.otherBase, right.base);
    assert.deepEqual(together.layers, { ...left.layers, ...right.layers });
    assert.deepEqual(together.hairs, [...left.hairs, ...right.hairs]);
    const recolored = standingHeadPictures(still, { lead: first, other: { ...second, athleteHairColor: 'brown' } });
    assert.notEqual(recolored.key, together.key, 'a change to the second athlete invalidates the picture cache');
    assert.deepEqual(recolored.hairs[0], together.hairs[0]);
    assert.notDeepEqual(recolored.hairs[1], together.hairs[1]);
  }
  onDevice([lead, other], () => {
    const [a, b] = loadState().fighters;
    assert.deepEqual(standingHeadPictures(still, { lead: a, other: b }), standingHeadPictures(still, { lead, other }));
  });
  const classic = { ...lead, look: 'classic' };
  assert.deepEqual(standingHeadPictures(still, { lead: classic, other }), standingHeadPictures(still, { other }),
    'a dormant Unreal haircut on a Classic fighter stays out of their opponent’s standing picture');
  assert.deepEqual(standingHeadPictures(still, { lead: other, other: classic }), standingHeadPictures(still, { lead: other }));
});

test('every fighter keeps their face with every available hairstyle, color and thumbnail', () => {
  const dimensions = new Map();
  function imageAt(url) {
    if (!dimensions.has(url)) dimensions.set(url, webp(repoFile(`public${url}`)));
    return dimensions.get(url);
  }
  for (const face of ATHLETE_FACES) for (const hair of athleteHairsForFace(face.id)) {
    const thumb = imageAt(athleteHairThumb(face.id, hair.id));
    assert.ok(thumb.width === thumb.height && thumb.width >= 128, `${face.id} ${hair.id}`);
    for (const color of [...ATHLETE_HAIR_COLORS, { id: 'groom' }]) {
      const fighter = createFighter({ athleteFace: face.id, athleteHair: hair.id, athleteHairColor: color.id, athleteHairStyled: true });
      const picture = athleteHeadPicture(fighter);
      if (face.nativeHair === hair.id && color.id === 'groom') {
        assert.equal(picture.key, face.id);
        assert.equal(picture.base, athleteBaseUrl(face.id));
        assert.equal(picture.jacket, athleteJacketUrl(face.id));
        continue;
      }
      assert.ok(picture.key.startsWith(`${face.id}/`));
      if (feminineFaces.has(face.id)) {
        assert.equal(picture.base, `${feminineFolder}/${face.id}/styled-base.webp`);
        assert.equal(picture.jacket, `${feminineFolder}/${face.id}/styled-jacket.webp`);
        assert.equal(picture.pants, `${feminineFolder}/pants.webp`);
        assert.equal(picture.belt, `${feminineFolder}/belt.webp`);
        assert.equal(classicStandIn({ ...fighter, look: 'unreal', gender: 'boy' }).gender, 'girl');
      } else {
        assert.equal(picture.base, face.nativeHair ? `/assets/unreal-athlete/hair-bases/${face.id}/base.webp` : athleteBaseUrl(face.id));
        assert.equal(picture.jacket, face.nativeHair ? `/assets/unreal-athlete/hair-bases/${face.id}/jacket.webp` : athleteJacketUrl(face.id));
      }
      assert.equal(imageAt(picture.base).height, athlete.height);
      assert.equal(imageAt(picture.jacket).width, athlete.width);
      if (picture.head) assert.ok(imageAt(picture.head.url).alpha);
      if (picture.hair) {
        assert.ok(imageAt(picture.hair.url).alpha);
        const { left, top, width, height } = picture.hair.style;
        const [x, y, w, h] = [left, top, width, height].map(parseFloat);
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 100 && y + h <= 100, picture.key);
      } else {
        assert.ok(hair.id === 'shaved' || (!face.portrait && RENDERED_HAIRS.includes(hair)));
      }
    }
  }
  const fighter = createFighter({ athleteFace: 'celeste', athleteHair: 'twisted-braids', athleteHairColor: 'grey', athleteHairStyled: true });
  onDevice([fighter], () => {
    const [saved] = loadState().fighters;
    assert.equal(athleteHeadPicture(saved).key, 'celeste/twisted-braids/grey');
    assert.equal(athleteHeadPicture({ ...saved, athleteHairStyled: false }).key, 'celeste');
    const donorColor = athleteHeadPicture({ ...saved, athleteHairColor: 'groom' });
    assert.equal(donorColor.hair.url, '/assets/unreal-athlete/hairstyles/twisted-braids.webp');
    assert.ok(imageAt(donorColor.hair.url).alpha);
  });
});

test('a head is named face/hair/colour/beard, and a shaved head without a beard has one picture for every colour', () => {
  assert.equal(athleteHeadKey(DEFAULT_ATHLETE_HEAD), 'original/fringe/black/none');
  assert.equal(athleteHeadKey({ face: 'dean', hair: 'shaved', hairColor: 'grey', beard: 'none' }), 'dean/shaved/black/none');
  assert.equal(athleteHeadKey({ face: 'dean', hair: 'shaved', hairColor: 'grey', beard: 'stubble' }), 'dean/shaved/grey/stubble');
  // per face: four hairstyles in four colours with and without a beard, a shaved head, and a shaved head with a beard in four colours
  assert.equal(KEYS.length, CUSTOMIZABLE_FACES.length * (4 * 4 * 2 + 1 + 4));
  assert.equal(new Set(KEYS).size, KEYS.length);
  assert.ok(isDefaultAthleteHead(DEFAULT_ATHLETE_HEAD));
  assert.ok(isBaseAthleteHead({ face: 'dean', ...ATHLETE_FACES[1].base }));
  assert.ok(!isBaseAthleteHead({ ...DEFAULT_ATHLETE_HEAD, face: 'dean' }), 'Dean with the hair of the first athlete is not his base picture');
});

test('a fighter without head choices, or with unknown ones, is the published athlete', () => {
  assert.deepEqual(athleteHeadOf(undefined), { ...DEFAULT_ATHLETE_HEAD });
  assert.deepEqual(athleteHeadOf({}), { ...DEFAULT_ATHLETE_HEAD });
  assert.deepEqual(athleteHeadOf({ athleteFace: 'dean', athleteHair: 'mullet', athleteHairColor: 7, athleteBeard: null }), { face: 'dean', hair: 'fringe', hairColor: 'black', beard: 'none' });
  assert.deepEqual(athleteHeadFields({ athleteFace: 'dean', athleteHair: 'coily-fade', athleteHairColor: 'grey', athleteBeard: 'stubble' }),
    { athleteFace: 'dean', athleteHair: 'coily-fade', athleteHairColor: 'grey', athleteBeard: 'stubble' });
  // The classic appearance fields are other fields: they never choose an Unreal head.
  assert.deepEqual(athleteHeadOf({ hairStyle: 'bald', hairColor: '#f8f4ea', skinTone: '#3d241b' }), { ...DEFAULT_ATHLETE_HEAD });
});

test('the page knows where the head pictures are and how large, and every other face has a base of its own', () => {
  assert.deepEqual([athlete.width, athlete.height], [UNREAL_ATHLETE.width, UNREAL_ATHLETE.height]);
  assert.deepEqual([standing.width, standing.height], [still.width, still.height]);
  assert.equal(athlete.folder, '/assets/unreal-athlete/athlete-01/heads');
  assert.equal(standing.folder, '/assets/unreal-positions/standing/heads');
  assert.deepEqual([...ATHLETE_HEADS.baseFaces], OTHER_FACES);
  // the boxes lie inside their pictures
  for (const [box, width, height] of [[athlete.headBox, athlete.width, athlete.height], [standing.lead.headBox, standing.width, standing.height], [standing.other.headBox, standing.width, standing.height]]) {
    assert.ok(box[0] >= 0 && box[1] >= 0 && box[0] + box[2] <= width && box[1] + box[3] <= height, `${box}`);
  }
  // 14 render pixels are 9 published ones: the front box falls on whole render pixels
  for (const value of athlete.headBox) assert.equal(value % 9, 0, `${value}`);
  assert.throws(() => { athlete.headBox[0] = 1; }, TypeError);
});

test('every choice has its published picture, pinned by size and SHA-256, and nothing else is published', () => {
  const files = expectedFiles();
  // per other face a base and a jacket layer, in the front view and in both places of the standing still
  assert.equal(files.length, 2 * OTHER_FACES.length + LAID.length + CUSTOMIZABLE_FACES.length * RENDERED_HAIRS.length + 2 * (2 * OTHER_FACES.length + LAID.length));
  assert.deepEqual(Object.keys(pins.files).sort(), files.map((file) => file.url).sort(), 'the pinned files are exactly the files the choices need');
  for (const file of files) {
    const bytes = repoFile(`public${file.url}`);
    const pin = pins.files[file.url];
    assert.equal(bytes.length, pin.bytes, `${file.what} size`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256, `${file.what} was replaced or re-encoded`);
    const info = webp(bytes);
    assert.deepEqual([info.width, info.height], file.size, `${file.what} pixel size`);
    assert.equal(info.alpha, file.alpha, `${file.what} ${file.alpha ? 'needs' : 'must not have'} transparency`);
  }
  for (const folder of [athlete.folder, standing.folder]) {
    const onDisk = readdirSync(fileURLToPath(new URL(`../public${folder}`, import.meta.url))).map((name) => `${folder}/${name}`).sort();
    assert.deepEqual(onDisk, files.map((file) => file.url).filter((url) => url.startsWith(`${folder}/`)).sort(), folder);
  }
  // every render the pictures came from is named
  for (const scene of ['front', 'standing']) {
    for (const key of KEYS) assert.match(pins.sources[scene][key], /^[0-9a-f]{64}$/, `${scene} ${key}`);
    // and no render stands in for a second choice
    assert.equal(new Set(KEYS.map((key) => pins.sources[scene][key])).size, KEYS.length, `${scene}: every choice has a render of its own`);
  }
  assert.throws(() => { pins.files[files[0].url].sha256 = 'changed'; }, TypeError);
});

test('Dean’s collar stays in front of the neck and its white fabric is supplied by the tintable jacket', async () => {
  const sharp = loadSharp();
  const patch = repoFile('tools/assets/dean-gi-collar.png');
  assert.equal(createHash('sha256').update(patch).digest('hex'), pins.sources.front['collar/dean']);
  const folder = `public${athlete.folder}/`;
  const read = name => sharp(repoFile(folder + name)).raw().toBuffer();
  const [cloth, base, jacket, head] = await Promise.all([
    sharp(patch).ensureAlpha().raw().toBuffer(), read('base-dean.webp'), read('jacket-dean.webp'), read('dean-shaved-black-none.webp'),
  ]);
  const [headX, headY, headWidth, headHeight] = athlete.headBox;
  let overlap = 0;
  for (let i = 0; i < cloth.length; i += 4) {
    if (cloth[i + 3] !== 255) continue;
    const x = DEAN_COLLAR.left + (i / 4) % DEAN_COLLAR.width;
    const y = DEAN_COLLAR.top + Math.floor(i / 4 / DEAN_COLLAR.width);
    const pixel = (y * athlete.width + x) * 3;
    for (let c = 0; c < 3; c++) {
      assert.equal(base[pixel + c] + jacket[pixel + c], cloth[i + c]);
      assert.ok(base[pixel + c] <= cloth[i + c] * 0.15 + 1, 'a dark jacket can darken the collar');
    }
    if (x >= headX && x < headX + headWidth && y >= headY && y < headY + headHeight) {
      assert.equal(head[((y - headY) * headWidth + x - headX) * 4 + 3], 0, 'skin must not occlude solid cloth');
      overlap++;
    }
  }
  assert.ok(overlap > 100, 'the authored collar intersects the head overlay');
});

test('Dean’s nape remains behind the recolorable collar in both standing roles', async () => {
  const sharp = loadSharp();
  const readPixel = (bytes, left, top) => sharp(bytes)
    .extract({ left, top, width: 1, height: 1 }).raw().toBuffer();
  const pixel = (file, x, y) => readPixel(repoFile(`public${standing.folder}/${file}.webp`), x, y);
  const measurements = JSON.parse(repoFile('tools/assets/dean-standing-v4a/measurements.json'));
  assert.equal(measurements.sequence, still.sourceSequence);
  const fabric = { lead: [[555, 256], [575, 245], [601, 267]], other: [[1030, 226]] };
  const neck = { lead: [612, 269], other: [1033, 235] };
  for (const [role, points] of Object.entries(fabric)) {
    const [left, top] = standing[role].headBox;
    const measurement = measurements.roles[role];
    const [maskLeft, maskTop] = measurement.box;
    const mask = repoFile(`tools/assets/dean-standing-v4a/${measurement.file}`);
    assert.equal(createHash('sha256').update(mask).digest('hex'), measurement.sha256);
    const coverage = async ([x, y]) => (await readPixel(mask, x - maskLeft, y - maskTop))[0];
    assert.equal(await coverage(neck[role]), 0, `${role}: the original neckline is preserved`);
    const overlays = LAID.filter(key => key.startsWith('dean/'));
    const swapped = standingHeadPictures(still, { [role]: withHead({ face: 'dean', hair: '360-waves', hairColor: 'blond', beard: 'none' }) });
    assert.equal(swapped.layers[`${role}Jacket`], `${standing.folder}/${role}-jacket-dean.webp`);
    assert.equal(swapped.heads[0].url, `${standing.folder}/${role}-dean-shaved-black-none.webp`);
    const [groom] = swapped.hairs;
    assert.ok(groom, `${role}: the transferred waves have a standing sprite`);
    const sprite = sharp(repoFile(`public${groom.url}`)).ensureAlpha();
    const { width, height } = await sprite.metadata();
    const fraction = name => parseFloat(groom.style[name]) / 100;
    for (const [sceneX, sceneY] of points) {
      const x = sceneX - left, y = sceneY - top;
      assert.equal(await coverage([sceneX, sceneY]), 255);
      const [base, jacket, nativeBase, nativeJacket, heads] = await Promise.all([
        pixel(`${role}-base-dean`, sceneX, sceneY),
        pixel(`${role}-jacket-dean`, sceneX, sceneY),
        readPixel(repoFile(`public${still.layers.base}`), sceneX, sceneY),
        readPixel(repoFile(`public${still.layers[`${role}Jacket`]}`), sceneX, sceneY),
        Promise.all(overlays.map(key => pixel(`${role}-${key.replaceAll('/', '-')}`, x, y))),
      ]);
      assert.deepEqual(base, nativeBase, `${role}: the native dark fabric is visible`);
      assert.deepEqual(jacket, nativeJacket, `${role}: the native gi lighting is visible`);
      heads.forEach((head, index) => assert.equal(head[3], 0, `${role}: ${overlays[index]} leaves the collar visible`));
      const gx = Math.floor((sceneX / still.width - fraction('left')) / fraction('width') * width);
      const gy = Math.floor((sceneY / still.height - fraction('top')) / fraction('height') * height);
      if (gx >= 0 && gx < width && gy >= 0 && gy < height) {
        const rgba = await sprite.clone().extract({ left: gx, top: gy, width: 1, height: 1 }).raw().toBuffer();
        assert.equal(rgba[3], 0, `${role}: the transferred short style leaves the collar visible`);
      }
    }
  }
});

test('the head pictures belong to the published layers they were built on', () => {
  // The heads tool keeps the SHA-256 of every published layer it read (pins.layers): the base of each picture, which
  // it measured its reference renders against and on which the head pictures lie, and the jacket layers Dean's own
  // are made from. New layers (another floor, light, pose or encoding) without new heads would lay the old heads on
  // a new picture, and no other test would notice: the tool's own check runs only when the tool runs, and it measured
  // 1.11 of 255 for heads rendered with the old hands, under its limit of 1.5.
  const layers = {
    [UNREAL_ATHLETE.layers.base]: UNREAL_ATHLETE.files.base.sha256,
    [UNREAL_ATHLETE.layers.jacket]: UNREAL_ATHLETE.files.jacket.sha256,
    [still.layers.base]: still.files.base.sha256,
    [still.layers.leadJacket]: still.files.leadJacket.sha256,
    [still.layers.otherJacket]: still.files.otherJacket.sha256,
  };
  assert.deepEqual(Object.keys(pins.layers).sort(), Object.keys(layers).sort(), 'the tool read the base and the jacket layers of both pictures');
  for (const [url, digest] of Object.entries(layers)) {
    const rebuild = `${url} is not the layer the head pictures were built on: rebuild them from renders of its scene (docs/unreal-integration.md, "Faces, hair and beards of the Unreal athlete")`;
    assert.equal(pins.layers[url], digest, rebuild);
    assert.equal(createHash('sha256').update(repoFile(`public${url}`)).digest('hex'), digest, rebuild);
  }
  // Output redirection does not select body inputs. The checked reader uses the
  // explicit input root (or this checkout's public) and records the bytes it read.
  const tool = repoFile('tools/build_unreal_athlete_heads.mjs').toString('utf8');
  assert.match(tool, /createLayerInput\(layerInputOption \?\? join\(ROOT, 'public'\)\)/);
  assert.match(tool, /function publishedLayer\(url\) \{\s+const data = layerInput\.read\(url\);\s+layersRead\[url\] = layerInput\.files\[url\]\.sha256;/);
  // Dean's standing jacket layers are the published ones with his own collar light, at their WebP quality.
  const layerTool = repoFile('tools/build_unreal_position_layers.mjs').toString('utf8');
  assert.equal(Number(tool.match(/jacketQuality: (\d+),/)[1]), Number(layerTool.match(/let POSITIONS = \{\s+standing: \{[\s\S]*?\n\s+quality: (\d+),/)[1]));
});

test('the pins are for the tests: the page never loads them', () => {
  const sources = (folder) => readdirSync(fileURLToPath(new URL(`../${folder}`, import.meta.url)), { recursive: true })
    .filter((name) => /\.(js|jsx)$/.test(name)).map((name) => `${folder}/${String(name).replaceAll('\\', '/')}`);
  // Comments may name the module; no file of the page imports it, statically or on demand.
  const importing = sources('src').filter((file) => /(?:^|\n)\s*import\b[^;]*athleteHeads\.pins|import\(\s*['"][^'"]*athleteHeads\.pins/.test(repoFile(file).toString('utf8')));
  assert.deepEqual(importing, []);
  assert.ok(sources('src').length > 40, 'the page sources were read');
  assert.doesNotMatch(repoFile('src/unreal/athleteHeads.data.js').toString('utf8'), /[0-9a-f]{64}/, 'the page module carries no hashes');
});

test('the athlete of a fighter is the base of the chosen face with the chosen head laid over it', () => {
  const published = UNREAL_ATHLETE.layers.base;
  const jacket = UNREAL_ATHLETE.layers.jacket;
  assert.deepEqual(athleteHeadPicture({ name: 'New' }), { key: 'original/fringe/black/none', baseKey: 'original/fringe/black/none', base: published, jacket, head: null });
  assert.deepEqual({ ...PUBLISHED_ATHLETE_PICTURE }, { key: null, baseKey: null, base: published, jacket, head: null });
  const fade = athleteHeadPicture(withHead({ face: 'original', hair: 'skin-fade', hairColor: 'blond', beard: 'stubble' }));
  assert.equal(fade.key, 'original/skin-fade/blond/stubble');
  assert.equal(fade.baseKey, 'original/fringe/black/none', 'what the base shows by itself: it stays if the head picture cannot load');
  assert.deepEqual([fade.base, fade.jacket], [published, jacket], 'another hairstyle of the first face keeps the published base and jacket layer');
  assert.equal(fade.head.url, '/assets/unreal-athlete/athlete-01/heads/original-skin-fade-blond-stubble.webp');
  const [left, top, width, height] = athlete.headBox;
  assert.deepEqual(fade.head.style, { left: `${(left / 900) * 100}%`, top: `${(top / 1760) * 100}%`, width: `${(width / 900) * 100}%`, height: `${(height / 1760) * 100}%` });
  // Dean's own look is his base picture; any other head of his is laid over that base.
  const dean = athleteHeadPicture(withHead({ face: 'dean', ...ATHLETE_FACES[1].base }));
  // another neck uncovers other parts of the collar: Dean has a jacket layer of his own, and the published pants and belt
  assert.deepEqual(dean, { key: baseKey(ATHLETE_FACES[1]), baseKey: baseKey(ATHLETE_FACES[1]), base: '/assets/unreal-athlete/athlete-01/heads/base-dean.webp', jacket: '/assets/unreal-athlete/athlete-01/heads/jacket-dean.webp', head: null });
  const deanFringe = athleteHeadPicture(withHead({ face: 'dean', hair: 'fringe', hairColor: 'black', beard: 'none' }));
  assert.deepEqual([deanFringe.base, deanFringe.jacket], [dean.base, dean.jacket]);
  assert.equal(deanFringe.head.url, '/assets/unreal-athlete/athlete-01/heads/dean-fringe-black-none.webp');
  assert.equal(deanFringe.baseKey, baseKey(ATHLETE_FACES[1]));
  // every choice resolves to pinned files
  for (const key of KEYS) {
    const [face, hair, hairColor, beard] = key.split('/');
    const picture = athleteHeadPicture(withHead({ face, hair, hairColor, beard }));
    assert.equal(picture.key, key);
    assert.ok(picture.base === published || pins.files[picture.base], key);
    assert.ok(picture.jacket === jacket || pins.files[picture.jacket], key);
    assert.equal(picture.base === published, picture.jacket === jacket, `${key}: a base and its jacket layer belong together`);
    assert.equal(picture.head === null, BASE_KEYS.includes(key), key);
    if (picture.head) assert.ok(pins.files[picture.head.url], key);
  }
  for (const face of CUSTOMIZABLE_FACES) for (const hair of RENDERED_HAIRS) assert.ok(pins.files[athleteHairThumb(face.id, hair.id)], `${face.id} ${hair.id}`);
  assert.equal(athleteHeadThumb('nobody'), null);
});

test('the standing still shows the player\'s head in the player\'s place and the published athlete in the other', () => {
  const opponent = { name: 'Ryu Tanaka', giTop: '#112a58', giPants: '#f8fbff', hairStyle: 'shadow spikes' };
  const plain = standingHeadPictures(still, { lead: withHead(DEFAULT_ATHLETE_HEAD), other: opponent });
  assert.deepEqual(plain, { key: still.layers.base, base: still.layers.base, otherBase: null, layers: {}, heads: [], hairs: [] });
  const player = withHead({ face: 'original', hair: 'coily-fade', hairColor: 'brown', beard: 'none' });
  const asLead = standingHeadPictures(still, { lead: player, other: opponent });
  assert.deepEqual([asLead.base, asLead.layers], [still.layers.base, {}]);
  assert.deepEqual(asLead.heads.map((head) => [head.role, head.url]), [['lead', '/assets/unreal-positions/standing/heads/lead-original-coily-fade-brown-none.webp']]);
  const asOther = standingHeadPictures(still, { lead: opponent, other: player });
  assert.deepEqual(asOther.heads.map((head) => [head.role, head.url]), [['other', '/assets/unreal-positions/standing/heads/other-original-coily-fade-brown-none.webp']]);
  const box = standing.other.headBox;
  assert.deepEqual(asOther.heads[0].style, { left: `${(box[0] / still.width) * 100}%`, top: `${(box[1] / still.height) * 100}%`, width: `${(box[2] / still.width) * 100}%`, height: `${(box[3] / still.height) * 100}%` });
  // another face: the whole picture changes (hands and feet too), and the head choice is laid over it
  const dean = withHead({ face: 'dean', hair: 'fringe', hairColor: 'grey', beard: 'stubble' });
  const deanLead = standingHeadPictures(still, { lead: dean, other: opponent });
  assert.equal(deanLead.base, '/assets/unreal-positions/standing/heads/lead-base-dean.webp');
  assert.deepEqual(deanLead.layers, { leadJacket: '/assets/unreal-positions/standing/heads/lead-jacket-dean.webp' }, 'the jacket layer of the athlete with the other face is replaced, and only that one');
  assert.deepEqual(deanLead.heads.map((head) => head.url), ['/assets/unreal-positions/standing/heads/lead-dean-fringe-grey-stubble.webp']);
  const deanOther = standingHeadPictures(still, { lead: opponent, other: withHead({ face: 'dean', ...ATHLETE_FACES[1].base }) });
  assert.deepEqual(deanOther, { key: '/assets/unreal-positions/standing/heads/other-base-dean.webp', base: '/assets/unreal-positions/standing/heads/other-base-dean.webp',
    otherBase: null, layers: { otherJacket: '/assets/unreal-positions/standing/heads/other-jacket-dean.webp' }, heads: [], hairs: [] });
  // The other fighter has their own face, collar and head even when both athletes use the same face.
  const both = standingHeadPictures(still, { lead: dean, other: dean });
  assert.deepEqual([both.base, both.otherBase], [deanLead.base, deanOther.base]);
  assert.deepEqual(both.layers, { ...deanLead.layers, ...deanOther.layers });
  assert.deepEqual(both.heads.map((head) => head.role), ['lead', 'other']);
  assert.notEqual(asLead.key, asOther.key);
  // every file a still can ask for is pinned
  for (const role of ['lead', 'other']) {
    for (const key of KEYS) {
      const [face, hair, hairColor, beard] = key.split('/');
      const athletes = role === 'lead' ? { lead: withHead({ face, hair, hairColor, beard }), other: opponent } : { lead: opponent, other: withHead({ face, hair, hairColor, beard }) };
      const pictures = standingHeadPictures(still, athletes);
      assert.ok(pictures.base === still.layers.base || pins.files[pictures.base], `${role} ${key}`);
      for (const head of pictures.heads) assert.ok(pins.files[head.url], `${role} ${key}`);
      for (const [name, url] of Object.entries(pictures.layers)) assert.ok(still.layers[name] && pins.files[url], `${role} ${key} ${name}`);
      assert.equal(pictures.base === still.layers.base, Object.keys(pictures.layers).length === 0, `${role} ${key}: a base and its jacket layer belong together`);
      assert.equal(pictures.heads.length, BASE_KEYS.includes(key) ? 0 : 1, `${role} ${key}`);
    }
  }
});

test('head choices are saved with the fighter and survive a reload; older saves load as the published athlete', () => {
  const fresh = createFighter({ name: 'Fresh' });
  assert.deepEqual(athleteHeadOf(fresh), { ...DEFAULT_ATHLETE_HEAD });
  for (const field of Object.values(ATHLETE_HEAD_FIELDS)) assert.equal(typeof fresh[field], 'string', field);
  const chosen = createFighter({ name: 'Chosen', athleteFace: 'dean', athleteHair: 'skin-fade', athleteHairColor: 'grey', athleteBeard: 'stubble' });
  assert.deepEqual(athleteHeadOf(chosen), { face: 'dean', hair: 'skin-fade', hairColor: 'grey', beard: 'stubble' });
  onDevice([
    { id: 'old', name: 'Saved before heads', look: 'unreal', giTop: '#b61f2b', giPants: '#151922' },
    { id: 'kept', name: 'Kept', look: 'unreal', athleteFace: 'dean', athleteHair: 'coily-fade', athleteHairColor: 'blond', athleteBeard: 'stubble', giTop: '#1d7d68' },
    { id: 'odd', name: 'Odd', look: 'unreal', athleteFace: 'someone', athleteHair: 'shaved', athleteHairColor: 'blue', athleteBeard: 'none' },
  ], (values) => {
    const state = loadState();
    assert.deepEqual(state.fighters.map(athleteHeadOf), [
      { ...DEFAULT_ATHLETE_HEAD },
      { face: 'dean', hair: 'coily-fade', hairColor: 'blond', beard: 'stubble' },
      { face: 'original', hair: 'shaved', hairColor: 'black', beard: 'none' },
      { face: 'dean', hair: 'curly-fade', hairColor: 'brown', beard: 'stubble' },
    ]);
    // gi colours are untouched by the head choices
    assert.deepEqual(state.fighters.map((fighter) => fighter.giTop), ['#b61f2b', '#1d7d68', '#f8fbff', '#151922']);
    assert.equal(state.fighters[0].giPants, '#151922');
    assert.equal(saveState(state).ok, true);
    assert.match(values.get(STORAGE_KEY), /"athleteFace":"dean"/);
    assert.deepEqual(loadState().fighters.map(athleteHeadOf), state.fighters.map(athleteHeadOf));
  });
});

test('the pictures tool and the page read the same choices and the same boxes', () => {
  const tool = repoFile('tools/build_unreal_athlete_heads.mjs').toString('utf8');
  assert.match(tool, /from '\.\.\/src\/unreal\/athleteHeadOptions\.js';/);
  const box = (name) => JSON.parse(tool.match(new RegExp(`${name}: (\\[[\\d, ]+\\])`))[1]);
  assert.deepEqual(box('headBox'), [...athlete.headBox]);
  assert.deepEqual(box('lead'), [...standing.lead.headBox]);
  assert.deepEqual(box('other'), [...standing.other.headBox]);
  assert.equal(Number(tool.match(/thumbSize: (\d+)/)[1]), athlete.thumbSize);
});

// ---- Where the Unreal athlete cannot be shown (src/unreal/athleteStandIn.js) ----

test('classic pictures use the stand-in and Unity matches the selected face’s skin tone without changing the save', () => {
  const classicFields = ['gender', 'skinTone', 'hairStyle', 'hairColor', 'emblem'];
  const player = createFighter({ name: 'Stand-in', look: 'unreal', gender: 'girl', skinTone: '#120805', hairColor: '#f8f4ea', hairStyle: 'long hair', emblem: 'lion', ...withHead({ face: 'dean', hair: 'shaved', hairColor: 'grey', beard: 'stubble' }) });
  const drawn = classicStandIn(player);
  assert.notEqual(drawn, player);
  // The Unity stand-in omits the jacket patch.
  assert.deepEqual(classicFields.map((field) => drawn[field]), ['boy', '#a86b4d', 'bald', '#6b6f86', 'none']);
  // everything else is the fighter's own: the name, the gi colors, the head fields
  for (const [field, value] of Object.entries(player)) if (!classicFields.includes(field)) assert.deepEqual(drawn[field], value, field);
  // Rendering a stand-in does not overwrite the original fields.
  assert.deepEqual(classicFields.map((field) => player[field]), ['girl', '#120805', 'long hair', '#f8f4ea', 'lion']);
  // a fighter with the Classic look, an opponent and nothing at all come back as they are
  const classic = { look: 'classic', hairStyle: 'mohawk' };
  assert.equal(classicStandIn(classic), classic);
  const rival = { name: 'Ryu Tanaka', hairStyle: 'short fade', skinTone: '#d99b71' };
  assert.equal(classicStandIn(rival), rival);
  assert.equal(classicStandIn(undefined), undefined);
  // every choice has a classic value the classic renderers know
  for (const face of CUSTOMIZABLE_FACES) {
    assert.ok(customizationOptions.skinTones.includes(ATHLETE_STAND_IN.face[face.id].skinTone), face.id);
    assert.ok(customizationOptions.genders.includes(ATHLETE_STAND_IN.face[face.id].gender), face.id);
  }
  for (const hair of ATHLETE_HAIRS) assert.ok(customizationOptions.hairStyles.includes(ATHLETE_STAND_IN.hairStyle[hair.id]), hair.id);
  for (const color of ATHLETE_HAIR_COLORS) assert.ok(customizationOptions.hairColors.includes(ATHLETE_STAND_IN.hairColor[color.id]), color.id);
  // The classic list has two short cuts for the three here: the two buzz cuts share the crew cut, and the short
  // coily cut is the short fade (the classic curly style is a tall head of curls, not a short cut).
  assert.deepEqual(RENDERED_HAIRS.map(hair => ATHLETE_STAND_IN.hairStyle[hair.id]), ['wave cut', 'crew cut', 'short fade', 'crew cut', 'bald']);
  assert.equal(ATHLETE_STAND_IN.emblem, 'none');
  assert.equal(standInAppearance({ athleteFace: 'dean', athleteHair: 'swept-up', athleteHairColor: 'groom' }).hairColor, '#d7c09a');
  assert.equal(standInAppearance({ athleteFace: 'walter', athleteHair: 'layered-bob', athleteHairColor: 'groom', athleteHairStyled: true }).hairStyle, 'wave cut');
  assert.ok(customizationOptions.emblems.includes(ATHLETE_STAND_IN.emblem));
  assert.deepEqual(standInAppearance({}), { gender: 'boy', skinTone: '#d99b71', hairStyle: 'wave cut', hairColor: '#11131c', emblem: 'none' }, 'the head of a new fighter');
  // The Unity bridge also accepts the original classic look.
  const unity = toUnityAthlete(drawn, 'white');
  assert.deepEqual([unity.skinTone, unity.hairStyle, unity.hairColor], ['#a86b4d', 'bald', '#6b6f86']);
  // the stages that draw the classic picture and the Unity scene ask for it
  assert.match(repoFile('src/components/GrapplingSnapshotStage.jsx').toString('utf8'), /const player = useMemo\(\(\) => illustratedStandIn\(fighter\), \[fighter\]\);/);
  assert.match(repoFile('src/components/GrapplingSnapshotStage.jsx').toString('utf8'), /const rival = useMemo\(\(\) => illustratedStandIn\(opponent\), \[opponent\]\);/);
  const stage = repoFile('src/components/UnrealGrapplingStage.jsx').toString('utf8');
  assert.match(stage, /fighter: toUnityAthlete\(classicStandIn\(fighter\), fighterBelt\)/);
  assert.match(stage, /opponent: toUnityAthlete\(classicStandIn\(opponent\), opponentBelt\)/);
  // The Unity cast also checks its native skin reference and an explicit skin
  // selection in animationCast.test.js for either performer side.

});

// ---- The Arena scoreboard (src/components/CombatArenaView.jsx) ----

test('the Arena scoreboard shows both athletes’ round portraits at every width', () => {
  const arena = repoFile('src/components/CombatArenaView.jsx').toString('utf8');
  assert.match(arena, /<span className="mini-portrait" aria-hidden="true">\s+<UnrealAthlete fighter=\{athlete\} belt=\{belt\} stripes=\{stripes\} \/>\s+<\/span>/);
  assert.doesNotMatch(arena, /snapshot-kit/);
  const css = repoFile('src/game/arena.css').toString('utf8');
  // older rules hide a portrait in this bar at some widths
  assert.match(css, /\.app-shell\.jq-game \.fighter-card \.mini-portrait \{[^}]*display: block;[^}]*border-radius: 50%;[^}]*\}/);
  // The portrait stands above the name where the bar is narrow. The bar measures itself, so that holds on phones
  // and in every wider window where the Arena has two columns and a long word would otherwise break inside.
  assert.match(css, /\.app-shell\.jq-game \.arena-top \{\r?\n\s+container: jiuquest-versus \/ inline-size;\r?\n\}\r?\n@container jiuquest-versus \(max-width: 560px\) \{\r?\n\s+\.app-shell\.jq-game \.arena-top:has\(\.fighter-card\.has-portrait\) \.fighter-card \{[^}]*flex-direction: column;/);
});

// ---- Pictures that cannot load (src/components/UnrealAthlete.jsx) ----

test('a head picture that cannot load leaves the chosen face as its base shows it, and a missing base leaves the published athlete', () => {
  const component = repoFile('src/components/UnrealAthlete.jsx').toString('utf8');
  assert.match(component, /const fallback = wanted\.fallbackPortrait \?\? PUBLISHED_PICTURE;/);
  assert.match(component, /const shown = !hasBody \? fallback : hasHead \? wanted : \{ \.\.\.wanted, key: wanted\.baseKey, head: null, hair: null \};/);
  // the files are tried again twice, whichever file failed, and a pending try ends with the athlete
  assert.match(component, /const RETRY_DELAYS = \[4000, 15000\];/);
  assert.match(component, /const waiting = !arrived\.every\(Boolean\) && tries < RETRY_DELAYS\.length;/);
  assert.match(component, /if \(waiting\) timer = setTimeout\(\(\) => setRetry\(\{ id, count: tries \+ 1 \}\), RETRY_DELAYS\[tries\]\);/);
  // while a failed file is still to be tried again the stand-in shows another head than the pressed buttons,
  // so the athlete keeps its sign that it is working on it
  assert.match(component, /changing: decided\.id !== id \|\| decided\.waiting,/);
  // After a try that followed a failure every picture is a new element (one that failed keeps its broken picture
  // while its address is the same); a new choice alone never makes them anew.
  assert.match(component, /setDecided\(\(previous\) => \(\{ id, shown, pose, waiting, attempt: tries > 0 \? previous\.attempt \+ 1 : previous\.attempt \}\)\);/);
  for (const key of ['key={`base-${attempt}`}', 'key={`head-${attempt}`}', 'key={`${name}-${attempt}`}']) assert.ok(component.includes(key), key);
  assert.match(component, /return \(\) => \{ mounted = false; clearTimeout\(timer\); \};/);
  // the first time an athlete shows, its own images are in the page; after that it stays shown
  assert.match(component, /inPage\.head === picture\.head\.url\)/);
  assert.match(component, /inPage\.hair === picture\.hair\.url\);\r?\n\s+if \(whole && !revealed\) setRevealed\(true\);/);
  assert.match(component, /className=\{`unreal-athlete \$\{revealed \? 'is-ready' : ''\} \$\{changing \? 'is-changing' : ''\} \$\{className\}`/);
});

// ---- The build tool (tools/build_unreal_athlete_heads.mjs) ----

test('the build tool stops before it reads or writes anything when a flag has no value or a trial names no module', () => {
  const tool = fileURLToPath(new URL('../tools/build_unreal_athlete_heads.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
  // the pack named here does not exist: the tool must stop on the flags first
  const noValue = run('no-such-pack.json', '--public');
  assert.equal(noValue.status, 1);
  assert.match(noValue.stderr, /--public needs a value/);
  const flagAsValue = run('no-such-pack.json', '--module', '--debug', 'somewhere');
  assert.equal(flagAsValue.status, 1);
  assert.match(flagAsValue.stderr, /--module needs a value/);
  const trialWithoutModule = run('no-such-pack.json', '--public', 'somewhere');
  assert.equal(trialWithoutModule.status, 1);
  assert.match(trialWithoutModule.stderr, /--public needs --module too/);
  const source = repoFile('tools/build_unreal_athlete_heads.mjs').toString('utf8');
  assert.match(source, /const target = join\(stage.root, folder, name\);/);
  assert.doesNotMatch(source, /\brmSync\(/);
  assert.ok(source.indexOf('const standingVariants = variantsOf(\'standing\');') < source.indexOf('const stage = createHeadStage('), 'both lists precede staging');
  assert.ok(source.indexOf('stage.publish(moduleText, pinsText);') > source.indexOf('const pinsText ='), 'publish only after both modules are ready');
});

test('a head picture leaves out only faint light at the edge of its box, and a head that reaches the edge still stops the tool', () => {
  // The rule the tool makes every head picture with, tried on small made-up boxes: a base of even grey, and a render
  // that differs from it in squares given as [left, top, size, how many levels brighter].
  const width = 100, height = 80;
  const box = (...squares) => {
    const data = Buffer.alloc(width * height * 3, 40);
    for (const [left, top, size, rise] of squares) {
      for (let y = top; y < top + size; y += 1) data.fill(40 + rise, (y * width + left) * 3, (y * width + left + size) * 3);
    }
    return { width, height, data };
  };
  const base = box();
  const head = [40, 25, 16, 100];                 // a head, well inside its box
  const cheek = [14, 30, 6, 12];                  // faint light away from the edge, apart from the head
  const corner = (rise) => [92, 72, 8, rise];     // light in the lower right corner, as on the lead's hand in the dojo set
  const alpha = (picture, x, y) => picture.data[(y * width + x) * 4 + 3];
  assert.equal(HEAD_PICTURE.faintEdge, 20);
  const inside = headPicture(box(head, cheek), base);
  assert.deepEqual([inside.touchesEdge, inside.leftOut, inside.changed], [0, undefined, 16 * 16 + 6 * 6], 'a picture inside its box is kept whole');
  assert.ok(alpha(inside, 48, 33) === 255 && alpha(inside, 17, 33) > 0, 'the head and the faint light beside it are in the picture');
  assert.deepEqual([...inside.data.subarray((33 * width + 48) * 4, (33 * width + 48) * 4 + 4)], [140, 140, 140, 255], 'the render, where the picture covers');
  // Up to 20 levels a part at the edge is left out: the hand keeps the base's light, and the picture is the one it
  // would be had the corner not changed at all.
  for (const rise of [17, 20]) {
    const picture = headPicture(box(head, cheek, corner(rise)), base);
    assert.deepEqual([picture.touchesEdge, picture.leftOut], [0, { parts: 1, pixels: 8 * 8, largestDifference: rise }], `${rise} levels at the edge`);
    assert.equal(alpha(picture, 95, 75), 0, `${rise}: the corner is not in the picture`);
    assert.ok(picture.data.equals(inside.data), `${rise}: the rest of the picture is unchanged`);
  }
  // More than that is not light: the picture still reaches the edge, so the tool stops.
  const stronger = headPicture(box(head, cheek, corner(21)), base);
  assert.ok(stronger.touchesEdge > 0 && stronger.leftOut === undefined, '21 levels at the edge stop the tool');
  // So does a head that reaches the edge itself, and faint light the covered region joins to the head.
  const tooBig = headPicture(box([40, 0, 16, 100]), base);
  assert.ok(tooBig.touchesEdge > 0 && tooBig.leftOut === undefined, 'a head too big for its box');
  const joined = headPicture(box(head, [44, 5, 8, 15]), base);
  assert.ok(joined.touchesEdge > 0 && joined.leftOut === undefined, 'faint light joined to the head is part of the head');
  // A picture that would hold only faint light at the edge, or nothing, is nothing: the tool stops on that too.
  assert.equal(headPicture(box(corner(17)), base), null);
  assert.equal(headPicture(base, base), null);
  // The tool makes its head pictures with this rule, in one place, and stops on both outcomes in both pictures.
  const tool = repoFile('tools/build_unreal_athlete_heads.mjs').toString('utf8');
  assert.match(tool, /^import \{[^}]*\bheadPicture\b[^}]*\} from '\.\/unreal_athlete_head_picture\.mjs';$/m);
  assert.doesNotMatch(tool, /function (?:headPicture|faintEdgeParts|coverChange)\b|\bfaintEdge:/);
  assert.equal(tool.match(/const picture = headPicture\(/g).length, 2);
  assert.equal(tool.match(/if \(!picture\) fail\(/g).length, 2);
  assert.equal(tool.match(/if \(picture\.touchesEdge\) fail\(/g).length, 2);
});
