import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { moves } from '../src/data/curriculum.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';
import { createFighter, customizationOptions, defaultNpcs } from '../src/storage.js';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { FACIAL_HAIR_STYLES } from '../src/unreal/facialHair.js';
import { studyLook, studyPair } from '../src/unreal/studyCast.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

test('every selectable 3D emblem lies entirely on the jacket chest', () => {
  for (const emblem of customizationOptions.emblems) {
    if (emblem === 'none') continue;
    const file = assets['patch-' + emblem];
    const data = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
    const count = data.readUInt32LE(0);
    assert.ok(count > 0 && data.readUInt32LE(4) > 0, emblem + ' has visible geometry');
    // Unreal bind-pose coordinates in cm, before either athlete starts moving.
    for (let i = 0; i < count; i++) {
      const offset = 8 + i * 52;
      const x = data.readFloatLE(offset), z = data.readFloatLE(offset + 8);
      assert.ok(x > 5 && x < 25 && z > 125 && z < 150, emblem + ' must stay on the chest');
    }
  }
});

test('a direct visit uses the pilot pair, in roster order', () => {
  assert.deepEqual(studyPair(), [
    'original.fringe.none.lion.08090d.0.d99b71.17151a.f8fbff.f8fbff.d99b71',
    'tuya.curly-bob.none.phoenix.8b3ffc.0.b47a52.3b251b.112a58.112a58.b47a52',
  ]);
});

test('a saved pair keeps distinct outfits, head settings and earned or assigned rank', () => {
  const lessons = moves.filter(move => move.belt === 'blue' && !move.preview && hasRotoEdgeAnimation(move));
  const learned = count => Object.fromEntries(lessons.slice(0, count).map(move => [move.id, 5]));
  const fighter = createFighter({
    look: 'unreal', athleteFace: 'mateo', athleteHairStyled: true, athleteHair: 'shaved',
    athleteFacialHair: 'goatee', athleteHairColor: 'blond', athleteSkinTone: '#3D241B',
    giTop: '#7D52FF', giPants: '#151922', emblem: 'none',
    progress: learned(10),
  });
  const rival = {
    look: 'unreal', athleteFace: 'tuya', athleteHair: 'fringe', athleteHairStyled: false,
    athleteHairColor: 'grey', athleteFacialHair: 'stubble', emblem: 'wave',
    giTop: '#1D7D68', giPants: '#B61F2B', belt: 'brown', stripes: 4,
  };
  assert.deepEqual(studyPair(fighter, rival), [
    'mateo.shaved.goatee.none.f8fbff.2.774a36.c9a567.7d52ff.151922.905f3a',
    'tuya.curly-bob.none.wave.8b5a32.4.b47a52.3b251b.1d7d68.b61f2b.b47a52',
  ]);
  const ready = { ...fighter, progress: learned(lessons.length) };
  assert.deepEqual(studyLook(ready).split('.').slice(4, 6), ['f8fbff', '4']);
  const promoted = { ...ready, earnedBelt: 'blue' };
  assert.deepEqual(studyLook(promoted).split('.').slice(4, 6), ['2368ff', '0']);
  promoted.progress['purple-omoplata'] = 5;
  const firstAward = studyLook(promoted, 'fighter', { belt: 'blue', stripes: 0 });
  assert.deepEqual(firstAward.split('.').slice(4, 6), ['2368ff', '0']);
  assert.deepEqual(studyLook(promoted).split('.').slice(4, 6), ['2368ff', '4']);
  assert.deepEqual(studyLook({ ...promoted, earnedBelt: 'purple' }).split('.').slice(4, 6), ['8b3ffc', '0']);
});

test('migrated fighters and rivals use their own hair, skin, emblem and stripe choices', () => {
  assert.equal(studyLook(defaultNpcs[1], 'opponent'),
    'tuya.twisted-braids.none.lion.f8fbff.2.c18a66.4a3122.f8fbff.151922.b47a52');
  const classic = createFighter({ look: 'classic', hairStyle: 'bald', classicFacialHair: 'moustache', athleteFace: 'vivian' });
  assert.deepEqual(studyLook(classic).split('.').slice(0, 4), ['original', 'shaved', 'moustache', 'triangle']);
  for (const emblem of customizationOptions.emblems) {
    assert.equal(studyLook({ ...classic, emblem }).split('.')[3], emblem);
  }
  assert.equal(studyLook({ ...classic, emblem: undefined }, 'opponent').split('.')[3], 'phoenix');
});

test('beards follow the available 3D face geometry, including legacy stubble', () => {
  const assets = new URL('../public/assets/unreal-athlete/facial-hair-geometry/', import.meta.url);
  for (const { id: face } of ATHLETE_FACES) {
    for (const { id: style } of FACIAL_HAIR_STYLES) {
      const take = studyLook({ look: 'unreal', athleteFace: face, athleteFacialHair: style });
      const available = existsSync(new URL(`${face}.glb`, assets)) && existsSync(new URL(`${face}/${style}.png`, assets));
      assert.equal(take.split('.')[2], available ? style : 'none', `${face} / ${style}`);
    }
  }
  const legacy = { look: 'unreal', athleteFace: 'dean', athleteBeard: 'stubble' };
  assert.equal(studyLook(legacy).split('.')[2], 'stubble');
  assert.equal(studyLook({ ...legacy, athleteFacialHair: 'none' }).split('.')[2], 'none');
});

test('unrecognized saved appearance values cannot insert viewer fields', () => {
  const look = studyLook({
    look: 'unreal', name: 'Private name', athleteFace: '../x', athleteHair: 'x.y', athleteFacialHair: 'x.y',
    athleteHairColor: '#fff', athleteSkinTone: 'invalid', belt: 'constructor', stripes: 99,
    giTop: '#1.2', giPants: 'url()', emblem: '../lion',
  });
  assert.equal(look, 'original.fringe.none.none.f8fbff.4.d99b71.17151a.f8fbff.f8fbff.d99b71');
});
