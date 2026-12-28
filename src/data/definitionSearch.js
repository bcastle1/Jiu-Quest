import definitions from './definitions.json' with { type: 'json' };

// Let "no gi", "No-Gi" and "nogi" find the same entry, including accented aliases.
function normalize(text) {
  return text.normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const index = definitions.map(entry => ({
  entry,
  letter: /^\d/.test(entry.term) ? '#' : entry.term[0],
  names: [entry.term, ...(entry.aliases ?? [])].map(normalize),
  meaning: normalize(entry.definition),
}));

export const categories = [...new Set(definitions.map(entry => entry.category))].sort();
export const letters = [...new Set(index.map(item => item.letter))];

export function findDefinitions(query = '', category = '', letter = '') {
  const text = normalize(query);
  const exact = [], partial = [], related = [];
  for (const item of index) {
    if (category && item.entry.category !== category) continue;
    if (letter && item.letter !== letter) continue;
    if (!text || item.names.includes(text)) exact.push(item.entry);
    else if (item.names.some(name => name.includes(text))) partial.push(item.entry);
    else if (text.length >= 3 && item.meaning.includes(text)) related.push(item.entry);
  }
  return [...exact, ...partial, ...related];
}
