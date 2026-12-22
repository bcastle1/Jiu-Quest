import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { findStandingMotion, standingMotionViews } from '../src/unreal/standingMotion.js';
import { standingMotionShots } from '../src/unreal/standingMotion.data.js';
import { UNREAL_CLIPS } from '../src/unreal/techniqueClips.js';

const eligible = clip => clip.moveId === 'standing_stance' || clip.moveId === 'match_greeting' || clip.moveId.startsWith('stance_');
const root = new URL('../public/', import.meta.url);
const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pins = await readJson('../tools/standing_motion_receipts.json');
const retired = await readJson('../tools/retired_stance.json');
const archivedAndActiveShots = [...standingMotionShots, retired.shot];
const roles = ['lead', 'other'];
const urls = new Map();

test('greeting profile masks align with the registered neck for each camera and actor', async () => {
  const tiles = await readJson('../src/unreal/greetingNapeGuide.json');
  const atlas = await readFile(new URL('../src/unreal/greetingNapeGuide.png', import.meta.url));
  const width = atlas.readUInt32BE(16), height = atlas.readUInt32BE(20);
  const shot = findStandingMotion('match_greeting', 'fighter', 'side');
  for (const pose of shot.keys.filter(key => key.wardrobe)) {
    const frame = tiles[pose.sourceFrame];
    const slots = pose.wardrobe.headSlots;
    assert.deepEqual(Object.keys(frame).sort(), roles.filter(role => slots[role].camera === 'side'));
    for (const [role, [x,y,w,h]] of Object.entries(frame)) {
      assert.deepEqual([w,h], slots[role].neck.box.slice(2));
      assert.ok(x>=0 && y>=0 && x+w<=width && y+h<=height, role+' frame '+pose.sourceFrame);
    }
  }
});

async function asset(url) {
  assert.match(url, /^\/assets\/stance-motion\/[a-z0-9/.-]+$/);
  if (!urls.has(url)) urls.set(url, readFile(new URL(url.slice(1), root)));
  return urls.get(url);
}

test('every released stance and greeting camera uses the selected cast for its full native take', () => {
  const clips = UNREAL_CLIPS.filter(eligible);
  assert.equal(standingMotionShots.length, clips.length);
  assert.equal(findStandingMotion(retired.clip.moveId, 'fighter', 'side'), null);
  for (const clip of [...clips, retired.clip]) {
    const shot = clip === retired.clip ? retired.shot : findStandingMotion(clip.moveId, clip.performerSide, clip.camera);
    assert.ok(shot, clip.video);
    assert.equal(standingMotionViews(clip.moveId, clip.performerSide).includes(shot), clip !== retired.clip);
    assert.deepEqual([shot.width, shot.height, shot.frames, shot.fps], [1620, 1080, clip.frames, clip.fps]);
    assert.deepEqual(shot.crop.slice(2).map((size, i) => size/[shot.width,shot.height][i]), [shot.crop[2]/shot.width,shot.crop[2]/shot.width]);
    const proof = pins.shots[clip.moveId+'/'+clip.performerSide+'-'+clip.camera];
    assert.equal(proof.nativeFrames, shot.frames);
    assert.equal(proof.cornerOffset, 0);
    assert.ok(proof.rawMovieMargins.every(margin => margin > 0));
    assert.ok(Object.keys(proof.matchedWardrobeFrames).length >= 1);
    assert.ok(proof.maxOffsetPixels > 1);
    assert.ok(proof.frameErrors.length >= 3);
    const total = key => proof.frameErrors.reduce((sum, frame) => sum + frame[key], 0);
    assert.ok(total('warpedMAE') < .8*total('frozenMAE'), clip.video);
    for (const actor of ['Attacker','Defender']) {
      for (const bone of ['head','hand_l','hand_r','ball_l','ball_r']) {
        assert.ok(Number.isFinite(proof.landmarkPixels[actor][bone].p95RegistrationError));
      }
    }
    assert.equal(shot.keys?.[0]?.startFrame ?? 0, 0);
    assert.ok((shot.keys ?? []).every((key, i, list) => key.sourceFrame >= 0 && key.sourceFrame < shot.frames && (i === 0 || list[i-1].startFrame < key.startFrame)));
    if (clip.moveId === 'match_greeting' || (clip.moveId === 'stance_capoeira' && shot.frames === 96)) {
      const hands = proof.skeletalHands;
      assert.equal(hands.movieBodyFaceAndOutfitComparisons, 6*shot.frames);
      assert.match(hands.poseTransformFilesSha256, /^[0-9a-f]{64}$/);
      assert.equal(hands.worstWristPatchMAE.skeletal.measuredFrames, shot.frames - new Set(shot.keys.map(key => key.sourceFrame)).size);
      assert.ok(hands.worstWristPatchMAE.skeletal.p95 < .7*hands.worstWristPatchMAE.optical.p95);
      assert.ok(hands.worstWristPatchMAE.skeletal.maximum < 15);
    }
    if (clip.moveId === 'match_greeting') {
      assert.equal(shot.keys.length, 26);
      assert.ok(shot.keys.every((key, i) => i === 0 || shot.keys[i-1].sourceFrame < key.sourceFrame));
      assert.equal(shot.keys.at(-1).sourceFrame, shot.frames-1);
      assert.ok(shot.keys.slice(1,-1).every(k => k.wardrobe?.subjectMatte));
      assert.ok(shot.keys.every(key=>key.background?.startsWith('/assets/stance-motion/room/')));
    } else if (clip.moveId === 'stance_capoeira' && clip.frames === 96) {
      assert.ok(new Set(shot.keys.map(key => key.sourceFrame)).size >= 10);
      assert.ok(shot.keys.every(key => key.wardrobe?.layers && !key.sourceCrop));
    } else if (clip.moveId === 'stance_muay_thai') {
      assert.ok(new Set(shot.keys.map(k => k.sourceFrame)).size >= 3);
      assert.ok(shot.keys.every(k => k.wardrobe?.layers && !k.sourceCrop));
    }
  }
});

test('published inverse-motion textures and their registered clothing and head plates match their content fingerprints', async () => {
  const recipe = await readFile(new URL('../tools/unreal_standing_portrait.json', import.meta.url));
  assert.equal(pins.neutralPose.portableRecipeSha256, sha(Buffer.from(recipe.toString().replaceAll('\r\n','\n'))));
  for (const shot of archivedAndActiveShots) {
    const baseKey = shot.moveId+'/'+shot.performerSide+'-'+shot.camera;
    const proof = pins.shots[baseKey];
    const map = await asset(shot.motion.atlas);
    assert.equal(sha(map), proof.atlasSha256);
    if (proof.presentationSha256) {
      const reel=[...UNREAL_CLIPS, retired.clip].find(clip => clip.moveId === shot.moveId && clip.performerSide === shot.performerSide && clip.camera === shot.camera);
      assert.equal(sha(await readFile(new URL(reel.video.slice(1),root))),proof.presentationSha256);
    }
    const {columns, gridWidth, gridHeight} = shot.motion;
    assert.deepEqual([map.readUInt32BE(16),map.readUInt32BE(20)], [columns*gridWidth,Math.ceil(shot.frames/columns)*gridHeight]);
    await asset(shot.background);
    for (const url of new Set((shot.keys ?? []).map(key=>key.background).filter(Boolean))) await asset(url);
    for (const wardrobe of [shot.wardrobe,...(shot.keys ?? []).map(k => k.wardrobe)].filter(Boolean)) {
      assert.deepEqual(Object.keys(wardrobe.layers).sort(),roles.flatMap(role => ['Belt','Jacket','Pants'].map(part => role+part)).sort());
      const pictures = [wardrobe.base, ...Object.values(wardrobe.layers), wardrobe.subjectMatte || wardrobe.bodyBackdrop];
      if (wardrobe.presentation) {
        const grid=await asset(wardrobe.presentation.grid);
        assert.ok(wardrobe.presentation.grid.endsWith('-'+sha(grid).slice(0,12)+'.png'));
      }
      for (const role of roles) {
        const slot = wardrobe.headSlots[role];
        assert.ok(['side','front'].includes(slot.camera) && roles.includes(slot.role));
        assert.ok(slot.affine.length===6 && slot.affine.every(Number.isFinite));
        assert.ok(slot.skin.sample.length>=8 && slot.skin.reference.every(v => v>0));
        pictures.push(wardrobe.bodyRoles[role].url,slot.skin.url);
        if (slot.neck) {
          assert.equal(slot.neck.box.length,4);
          pictures.push(slot.neck.url);
        }
        for (const plate of [slot.collar,...Object.values(slot.foreground)]) {
          assert.ok('fitted' in plate);
          pictures.push(plate.url);
          if (plate.fitted) pictures.push(plate.fitted.url);
        }
      }
      for (const url of new Set(pictures)) {
        const digest = sha(await asset(url));
        assert.ok(url.endsWith('-'+digest.slice(0,12)+'.webp'),url);
      }
    }
    for (const [frame, receipt] of Object.entries(proof.wardrobeSources)) {
      if (frame !== 'neutral') {
        assert.equal(receipt.nativeNapeEnvelope, true);
        if (receipt.camera === 'front') assert.equal(receipt.nativeFrontNeck, 2);
        else {
          assert.equal(receipt.nativeSideNeck, 5);
          for (const name of ['poseSha256','meshSha256','nativeReportSha256']) assert.match(receipt.nativeFacialGeometry[name],/^[0-9a-f]{64}$/);
        }
      }
      assert.ok(Object.keys(receipt.passes).length>=12);
      assert.ok(receipt.capturePixels[0]>=1600 && receipt.capturePixels[0]*9===receipt.capturePixels[1]*16);
      assert.match(receipt.nativeResultSha256,/^[0-9a-f]{64}$/);
      assert.match(receipt.nativePoseReceiptSha256,/^[0-9a-f]{64}$/);
      assert.match(receipt.skinnedBonesSha256,/^[0-9a-f]{64}$/);
    }
  }
});

test('the stance motion inventory authenticates every runtime asset including shared dojo rooms', async () => {
  const referenced = new Set();
  function collect(value) {
    if (typeof value === 'string') {
      if (value.startsWith('/assets/stance-motion/')) referenced.add(value);
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(collect);
    }
  }
  for (const shot of archivedAndActiveShots) {
    collect(shot);
    if (!shot.wardrobe || shot.keys?.some(key => !key.wardrobe)) {
      for (const role of roles) referenced.add('/assets/stance-motion/room/'+shot.camera+'-'+role+'-body.webp');
    }
  }
  const all = Object.entries(pins.assets);
  assert.deepEqual([...referenced].sort(), Object.keys(pins.assets).sort());
  assert.equal(all.length, pins.assetTotals.files);
  let total = 0;
  for (const [url, record] of all) {
    const contents = await asset(url);
    assert.equal(contents.byteLength, record.bytes);
    assert.equal(sha(contents), record.sha256, url);
    total += contents.byteLength;
  }
  assert.equal(total, pins.assetTotals.bytes);
});
