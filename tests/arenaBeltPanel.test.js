import test from 'node:test';
import assert from 'node:assert/strict';
import { createBeltLookup, drawBeltPanel, getArenaAppearanceKey } from '../src/arena/appearance.js';
import { ARENA_BELT_MASKS } from '../src/arena/beltMasks.js';
import { findUnrealPositionStill } from '../src/unreal/positionStills.js';
import { standingBeltTint } from '../src/unreal/standingBeltTint.js';
import { paintAtlasBeltPanels } from '../src/unreal/atlasBeltPanels.js';
import art from '../src/unreal/standingAnimationArt.json' with { type: 'json' };
import { standingMotionShots } from '../src/unreal/standingMotion.data.js';

test('the illustrated belt panel stays the same size from zero to four stripes', () => {
  for (const [key, { stripes, belts }] of Object.entries(ARENA_BELT_MASKS)) {
    stripes.forEach((spec, index) => {
      let panel;
      for (let count = 0; count <= 4; count++) {
        const fills = [];
        const ctx = {
          save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
          translate() {}, rotate() {}, strokeRect() {},
          clip() { this.clipped = true; },
          fillRect(...box) {
            assert.ok(this.clipped);
            fills.push([this.fillStyle, ...box]);
          },
        };
        drawBeltPanel(ctx, spec, count, belts[index]);
        if (key === 'half-guard' && index === 0) {
          assert.deepEqual(fills, [], 'the top athlete’s belt ends are hidden');
          continue;
        }
        assert.equal(fills.length, 1 + count, key);
        panel ??= fills[0];
        assert.equal(panel[0], '#181b23');
        assert.deepEqual(fills[0], panel, key);
        for (const [color, x, y, w, h] of fills.slice(1)) {
          assert.equal(color, '#e8e7e2');
          assert.ok(x > panel[1] && y > panel[2] && x + w < panel[1] + panel[3] && y + h < panel[2] + panel[4]);
        }
      }
    });
  }
});

test('illustrated belt masks cover the last cloth pixels and stop before the gi', () => {
  // Sample points in the 1536 × 1024 artwork, including two exposed tail
  // edges, a lit fold and the gap between the lower athlete’s belt ends.
  for (const [key, actor, cloth, outside] of [
    ['side-control', 1, [838, 500], [840, 500]],
    ['back-control', 1, [815, 600], [817, 600]],
    ['half-guard', 0, [605, 260], [604, 260]],
    ['side-control', 1, [817, 505], [793, 505]],
  ]) {
    const beltAt = createBeltLookup(ARENA_BELT_MASKS[key].belts);
    assert.equal(beltAt(...cloth), actor, key);
    assert.equal(beltAt(...outside), -1, key);
  }
});

test('the backing reaches the hem of the standing belt without touching the neighboring tail', () => {
  // Coordinates are from the original 1620 × 1080 light passes.
  const side = findUnrealPositionStill('standing');
  const front = art.front.still;
  const karate = standingMotionShots.find(shot => shot.moveId === 'stance_karate').wardrobe;
  for (const [still, name, hem, outside] of [
    [side, 'leadBelt', [512, 618], [464, 557]],
    [side, 'otherBelt', [1145, 626], [1145, 575]],
    [front, 'otherBelt', [1001, 630], [978, 566]],
    [karate, 'leadBelt', [488, 698], [514, 657]],
  ]) {
    const url = still.layers[name];
    const svg = decodeURIComponent(standingBeltTint({ name, url, color: '#2368ff' }, 0, 0));
    const [, x, y, angle, scale] = /translate\((\d+) (\d+)\) rotate\((-?\d+)\) scale\(1 ([.\d]+)\)/.exec(svg).map(Number);
    const [, width, height] = /width="(\d+)" height="(\d+)" fill="#121212"/.exec(svg).map(Number);
    const inside = ([u, v]) => {
      const rad = angle * Math.PI / 180;
      const dx = (u-x) * Math.cos(rad) + (v-y) * Math.sin(rad);
      const dy = (v-y) * Math.cos(rad) - (u-x) * Math.sin(rad);
      return Math.abs(dx) < width / 2 && dy > 0 && dy < height * scale;
    };
    assert.ok(inside(hem), url);
    assert.ok(!inside(outside), url);
  }
});

test('an explicit zero cannot reuse a scene with inherited stripes', () => {
  const player = { stripes: 3 };
  assert.notEqual(getArenaAppearanceKey('guard', player), getArenaAppearanceKey('guard', player, {}, { stripes: 0 }));
});

test('moving stance layers keep the rank panel when a fighter earns a fresh belt', () => {
  for (const { wardrobe } of standingMotionShots) {
    if (!wardrobe || wardrobe.garmentAtlas) continue;
    for (const name of ['leadBelt', 'otherBelt']) {
      const tint = { name, url: wardrobe.layers[name], color: '#2368ff' };
      const fresh = decodeURIComponent(standingBeltTint(tint, 0, 0));
      assert.match(fresh, /fill="#121212"/, tint.url);
      assert.doesNotMatch(fresh, /fill="#f5e8d5"/, tint.url);
      const earned = decodeURIComponent(standingBeltTint(tint, 2, 4));
      assert.equal(earned.match(/fill="#f5e8d5"/g)?.length, name === 'leadBelt' ? 2 : 4, tint.url);
    }
  }
});

test('greeting and stance frames keep the black backing with zero or four stripes', () => {
  const atlases = standingMotionShots.flatMap(shot => shot.keys ?? [])
    .map(key => key.wardrobe?.garmentAtlas).filter(Boolean);
  assert.ok(atlases.length);
  for (const atlas of atlases) {
    const marks = [];
    const ctx = {
      save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, translate() {}, rotate() {},
      fillRect(...box) { marks.push([this.fillStyle, ...box]); },
    };
    // One bow frame hides the lead athlete's belt end behind the body.
    const hiddenLead = atlas.url.endsWith('ef288ae32b5d.webp');
    const cast = { fighter: { stripes: 3 }, fighterBelt: { stripes: 0 }, opponent: { stripes: 0 } };
    paintAtlasBeltPanels(ctx, atlas, cast);
    const empty = marks.splice(0);
    assert.equal(empty.length, hiddenLead ? 1 : 2, atlas.url);
    assert.ok(empty.every(([color]) => color === '#121212'));
    // The swinging belt ends reach 50 pixels below the registered tape center.
    assert.ok(empty.every(([, , top, , height]) => top + height >= 50), atlas.url);
    paintAtlasBeltPanels(ctx, atlas, { ...cast, fighterBelt: { stripes: 4 }, opponentBelt: { stripes: 1 } });
    assert.deepEqual(marks.filter(([color]) => color === '#121212'), empty);
    assert.equal(marks.filter(([color]) => color === '#f5e8d5').length, hiddenLead ? 1 : 5, atlas.url);
  }
});

test('standing tints mark only visible belt tails and respect each athlete’s count', () => {
  const side = findUnrealPositionStill('standing');
  const front = art.front.still;
  const tint = (still, name) => ({ name, url: still.layers[name], color: '#2368ff' });
  assert.equal(standingBeltTint(tint(front, 'leadBelt'), 4, 4), null);
  assert.equal(standingBeltTint(tint(side, 'leadJacket'), 4, 4), null);
  for (let n = 0; n <= 4; n++) {
    for (const [still, name, expected] of [[side, 'leadBelt', n], [side, 'otherBelt', 4 - n], [front, 'otherBelt', 4 - n]]) {
      const svg = decodeURIComponent(standingBeltTint(tint(still, name), n, 4 - n));
      assert.match(svg, /fill="#2368ff"/);
      assert.match(svg, /fill="#121212"/);
      assert.equal(svg.match(/fill="#f5e8d5"/g)?.length ?? 0, expected);
    }
  }
});
