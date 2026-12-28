import assert from 'node:assert/strict';
import test from 'node:test';
import { maxRivals, maxRivalNameLength, normalizeRivals } from '../src/rivals.js';
import { arenaOpponents, customizationOptions, defaultNpcs, loadState, savedAthleteAppearance } from '../src/storage.js';
import { BELTS } from '../src/data/curriculum.js';
import { createNameFilter, defaultBlockedWords } from '../src/nameModeration.js';
import { ATHLETE_FACES, athleteHairsForFace } from '../src/unreal/athleteHeadOptions.js';

const [ryu, luana, dante] = defaultNpcs;
const edited = patch => normalizeRivals([{ ...ryu, ...patch }]);

test('stock and customized rivals round-trip in roster order without sharing local references', () => {
  const stored = loadState().npcs;
  const roster = normalizeRivals(stored);
  assert.deepEqual(roster, defaultNpcs);
  assert.notEqual(roster, stored);
  assert.notEqual(roster[0], stored[0]);
  const changed = {
    ...luana, id: 'npc-1798712000000', name: 'Éva O’Neill', difficulty: 98, belt: 'black', stripes: 4,
    country: 'Canada', stance: 'sambo crouch', aura: 'emerald focus', emblem: 'none',
    giTop: '#aabb33', giPants: '#02a45b', athleteSkinTone: '#d99b71', athleteFace: 'jelena',
    athleteHair: 'braided-updo', athleteHairColor: 'groom', athleteHairStyled: true,
  };
  const input = [dante, { ...changed, name: ' Éva O’Neill ', giTop: '#AABB33' }, ryu];
  const published = normalizeRivals(input);
  assert.deepEqual(published, [dante, changed, ryu]);
  assert.deepEqual(normalizeRivals(JSON.parse(JSON.stringify(published))), published);
  assert.equal(input[1].giTop, '#AABB33');
  assert.equal(edited({ athleteFacialHair: 'stubble' })[0].athleteBeard, 'stubble');
  assert.equal(edited({ athleteFacialHair: 'goatee' })[0].athleteFacialHair, 'goatee');
});

test('the editor’s own ranks, stances, swatches, faces and hairstyles are valid for publication', () => {
  for (const [field, options] of Object.entries({
    belt: BELTS, country: customizationOptions.countries, stance: customizationOptions.stances,
    aura: customizationOptions.auras, emblem: customizationOptions.emblems, giTop: customizationOptions.giColors,
    athleteSkinTone: customizationOptions.skinTones, stripes: [0, 1, 2, 3, 4], difficulty: [20, 98],
  })) {
    for (const value of options) assert.equal(edited({ [field]: value })[0][field], value);
  }
  for (const { id: athleteFace } of ATHLETE_FACES) {
    for (const { id: athleteHair } of athleteHairsForFace(athleteFace)) {
      const [npc] = edited({ athleteFace, athleteHair, athleteHairStyled: true });
      assert.equal(npc.athleteFace, athleteFace);
      assert.equal(npc.athleteHair, athleteHair);
    }
  }
});

test('legacy rivals use the roster appearance migration and only public fields are emitted', () => {
  const legacy = {
    id: 'standing-rival', name: 'Rival', country: 'Japan', belt: 'purple', stripes: 2, difficulty: 61,
    skinTone: '#d99b71', hairColor: '#11131c', hairStyle: 'short fade', gender: 'boy',
    giTop: '#151922', giPants: '#151922', stance: 'karate stance', aura: 'blue flame', emblem: 'wave',
  };
  const privateFields = {
    email: 'private@example.invalid', progress: { 'hip-toss': 50 }, userId: 'private',
    portrait: { url: 'https://example.invalid' }, wins: 10, adminSettings: {}, token: 'private',
    constructor: 'private', ['__proto__']: { hidden: true },
  };
  const roster = normalizeRivals([{ ...legacy, ...privateFields }, { ...ryu, ...privateFields }]);
  assert.deepEqual(roster, [{ ...legacy, ...savedAthleteAppearance(legacy) }, ryu]);
  assert.deepEqual(normalizeRivals(roster), roster);
});

test('roster length, stable IDs and promotion guest exclusions apply to the whole update', () => {
  assert.equal(maxRivals, 100);
  const full = Array.from({ length: maxRivals }, (_, i) => ({ ...ryu, id: 'npc-' + i }));
  assert.deepEqual(normalizeRivals(full), full);
  const guests = arenaOpponents([ryu], { ready: true, target: 'blue' });
  for (const bad of [
    null, undefined, false, {}, 'roster', [], [null], [ryu, []], [ryu, {}], [ryu, ryu],
    [...full, dante], guests, [{ ...ryu, promotionGuest: true }], [{ ...ryu, id: 'promotion-blue' }],
  ]) assert.equal(normalizeRivals(bad), null);
  for (const id of [null, 42, {}, [], '', 'bad id', '../npc', 'a@b', 'a'.repeat(129), '__proto__', 'constructor', 'prototype']) {
    assert.equal(edited({ id }), null);
  }
});

test('invalid or private names, ranks, difficulty and appearance choices prevent publication', () => {
  const invalid = {
    name: [null, 5, {}, '', '   ', 'A'.repeat(maxRivalNameLength + 1), 'B!tch King', 'private@example.invalid',
      '<img>', 'https://example.invalid', 'A\u202eB', 'A\nB', 'A\u0000B'],
    belt: [null, 'red', 4], stripes: [-1, 5, 1.5, '2', null], difficulty: [19, 99, 49.5, '40', null],
    country: ['unknown', {}], stance: ['none'], aura: ['hidden'], emblem: ['constructor', ['lion']],
    skinTone: ['url(private)'], hairColor: ['#fff'], giTop: ['red'], giPants: [['#112233']],
    gender: ['private'], hairStyle: ['private'], look: ['private'], athleteHairStyled: ['false'],
    athleteFace: ['url(private)'], athleteHair: ['private'], athleteSkinTone: [false, 'blue'],
    athleteBeard: ['private'], athleteFacialHair: ['private'], athleteHairColor: ['private'],
  };
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of values) assert.equal(edited({ [key]: value }), null, key);
  }
});

test('both additions and removals in the published word list apply without losing system names', () => {
  const filter = createNameFilter([...defaultBlockedWords.filter(word => word !== 'damn'), 'tanaka']);
  assert.equal(normalizeRivals(defaultNpcs, filter), null);
  assert.equal(normalizeRivals([{ ...ryu, name: 'Tán-a-ka' }], filter), null);
  const allowed = [{ ...ryu, name: 'Damn Fast' }];
  assert.equal(normalizeRivals(allowed), null);
  assert.deepEqual(normalizeRivals(allowed, filter), allowed);
  const fallback = [{ ...ryu, name: 'Challenger' }, { ...luana, name: 'Gus' }];
  assert.deepEqual(normalizeRivals(fallback, createNameFilter(['g'])), fallback);
});
