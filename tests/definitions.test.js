import test from 'node:test';
import assert from 'node:assert/strict';
import { categories, findDefinitions, letters } from '../src/data/definitionSearch.js';
import { allMoves } from '../src/data/curriculum.js';
import { availableDemos, definitionDemos, linkedPage } from '../src/data/definitionDemos.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';

test('every glossary term is unique, alphabetical, and reachable by category and initial', () => {
  const entries = findDefinitions();
  const terms = entries.map(item => item.term);
  assert.deepEqual(terms, [...new Set(terms)].sort((a, b) => a.localeCompare(b, 'en')));
  for (const entry of entries) {
    assert.ok(entry.definition.trim());
    assert.ok(categories.includes(entry.category));
    const initial = /^\d/.test(entry.term) ? '#' : entry.term[0];
    assert.ok(letters.includes(initial));
    assert.ok(findDefinitions('', entry.category, initial).includes(entry));
    for (const name of [entry.term, ...(entry.aliases ?? [])]) {
      assert.equal(findDefinitions(name)[0].term, entry.term);
    }
  }
});

test('search favors names and aliases, including different spellings, over mentions', () => {
  for (const [input, term] of [
    ['  arm bar ', 'Armbar'], ['rnc', 'Rear Naked Choke'], ['mata leao', 'Rear Naked Choke'],
    ['darce', "D'Arce Choke"], ['50-50', '50/50'], ['no gi', 'No-Gi'], ['shrimp', 'Hip Escape'],
    ['guard', 'Guard'], ['kimono', 'Gi'], ['bjj', 'Jiu-Jitsu'],
  ]) assert.equal(findDefinitions(input)[0].term, term);
  assert.ok(findDefinitions('abdomen').some(entry => entry.term === 'Knee on Belly'));
});

test('category, search and letter filters narrow results together', () => {
  assert.deepEqual(findDefinitions('grip', 'Grips').map(entry => entry.term),
    ['Gable Grip', 'Monkey Grip', 'S-Grip', 'Thumb Grip']);
  assert.deepEqual(findDefinitions('grip', 'Grips', 'S').map(entry => entry.term), ['S-Grip']);
  assert.deepEqual(findDefinitions('armbar', 'Belts'), []);
  assert.deepEqual(findDefinitions('not a matching term'), []);
});

test('glossary examples link each term to distinct, real Lab views and Training films', () => {
  const terms = new Set(findDefinitions().map(entry => entry.term));
  const links = Object.values(definitionDemos).flat();
  for (const [term, demos] of Object.entries(definitionDemos)) {
    assert.ok(terms.has(term), term);
    const routes = demos.map(({ page, id }) => page + '/' + id);
    assert.equal(new Set(routes).size, routes.length, term);
    for (const route of routes) assert.equal(linkedPage('#' + route), route);
  }
  const ids = page => new Set(links.filter(link => link.page === page).map(link => link.id));
  assert.deepEqual(ids('lab'), new Set([
    'standing', 'kneeling', 'guard-top', 'half-guard-top', 'side-top', 'mount-top', 'back-control',
    'turtle-top', 'gable-grip', 's-grip', 'monkey-grip', 'thumb-grip',
  ]));
  assert.deepEqual(ids('training'), new Set(allMoves.filter(hasRotoEdgeAnimation).map(move => move.id)));
  assert.equal(definitionDemos['Arm Triangle'], undefined);
  assert.equal(definitionDemos['Ankle Pick'], undefined);
});

test('the glossary follows published Training availability without hiding Lab examples', () => {
  const labOnly = availableDemos([]);
  assert.equal(labOnly['Closed Guard'][0].id, 'guard-top');
  assert.deepEqual(labOnly['Monkey Grip'].map(link => link.id), ['monkey-grip']);
  assert.deepEqual(labOnly.Armbar, []);
  const oneFilm = availableDemos(allMoves.filter(move => move.id === 'straight-armlock-guard'));
  assert.deepEqual(oneFilm.Armbar.map(link => link.id), ['straight-armlock-guard']);
  assert.deepEqual(availableDemos(allMoves).Armbar.map(link => link.id),
    ['straight-armlock-mount', 'straight-armlock-guard']);
});

test('the Lab and definitions routes accept only their own hash format', () => {
  assert.equal(linkedPage('#lab'), 'grappling');
  assert.equal(linkedPage('#definitions'), 'definitions');
  for (const hash of ['', '#admin', '#training/', '#lab/../profile', '#lab/a?b', '#definitions/guard']) {
    assert.equal(linkedPage(hash), null);
  }
});
