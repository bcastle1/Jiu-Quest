import test from 'node:test';
import assert from 'node:assert/strict';
import { categories, findDefinitions, letters } from '../src/data/definitionSearch.js';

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
