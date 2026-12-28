import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { filmCrownUrls, tintCrownPixels } from '../src/unreal/filmCrowns.js';
import { studySkinTransform } from '../src/unreal/clipSkin.js';
import { skinTones } from '../src/unreal/athleteSkin.js';
import films from '../src/unreal/filmCrowns.json' with { type:'json' };
import assets from '../src/unreal/studyAssets.json' with { type:'json' };

const file = path => readFileSync(new URL('../public' + path, import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex').slice(0,12);
const looks = ['fringe','shaved'].map(athleteHair => ({
  look:'unreal', athleteFace:'victor', athleteHairStyled:true, athleteHair,
}));

test('only shaved wearers need layers, independent of who performs the move', () => {
  assert.deepEqual(filmCrownUrls({}, 3), []);
  for (const {slug, takes} of pairedStudies) for (const {performerSide} of takes) {
    const [clip] = gameplayClipViews(unrealClipMoveId(slug), performerSide);
    for (let i = 0; i < 4; i++) {
      const cast = clip.appearance(looks[i & 1], looks[i >> 1]);
      const mask = Number(cast.fighter.shaved) + 2*Number(cast.opponent.shaved);
      assert.equal(mask, i);
      const name = slug+'-'+performerSide;
      const expected = films[name].layers.filter((_,side) => i & (1 << side));
      assert.deepEqual(filmCrownUrls(clip, mask), expected.map(id => '/assets/film-crowns/'+name+'-'+id+'.bin'));
    }
  }
});

test('scalps and uncovered hands follow the film skin curves while the mat stays neutral', () => {
  const palette = Object.values(skinTones).map(t => t.pigment);
  for (const [i,tone] of palette.entries()) {
    const curves = [studySkinTransform('original',tone), studySkinTransform('tuya',palette[5-i])];
    const pixels = Uint8ClampedArray.from([200,150,110,255, 152,100,80,207, 70,80,100,159, 77,90,110,135, 0,0,0,0]);
    tintCrownPixels(pixels, curves);
    assert.deepEqual([...pixels], [
      curves[0][0][200], curves[0][1][150], curves[0][2][110], 255,
      curves[1][0][152], curves[1][1][100], curves[1][2][80], 255,
      70,80,100,255, 77,90,110,128, 0,0,0,0,
    ]);
  }
});

test('each layer matches the exact camera take, video and frame bounds', () => {
  const files = new Set();
  for (const {slug,takes} of pairedStudies) for (const {performerSide} of takes) {
    const [clip] = gameplayClipViews(unrealClipMoveId(slug), performerSide);
    const name = slug+'-'+performerSide;
    assert.equal(films[name].take, assets['take-'+slug], name);
    assert.equal(films[name].video, digest(file(clip.video)), name);
    const urls = filmCrownUrls(clip, 3);
    assert.equal(urls.length, 2);
    for (const url of urls) {
      const data = file(url);
      assert.ok(url.endsWith('-'+digest(data)+'.bin'), name);
      files.add(url.split('/').pop());
      const image = data.subarray(12*clip.frames);
      assert.equal(image.toString('ascii', 0, 4), 'RIFF');
      assert.equal(image.readUInt32LE(4)+8, image.length);
      assert.equal(image.toString('ascii', 8, 16), 'WEBPVP8X');
      const width = image.readUIntLE(24,3)+1, height = image.readUIntLE(27,3)+1;
      assert.ok(width <= 4096 && height <= 4096);
      for (let f = 0; f < clip.frames; f++) {
        const [x,y,w,h,u,v] = Array.from({length:6}, (_,n) => data.readUInt16LE(f*12+n*2));
        assert.ok(x+w <= clip.width && y+h <= clip.height && u+w <= width && v+h <= height, name+' '+f);
        assert.equal(!w, !h, 'a fully hidden head has no tile');
      }
    }
  }
  assert.deepEqual(new Set(readdirSync(new URL('../public/assets/film-crowns/', import.meta.url))), files);
});
