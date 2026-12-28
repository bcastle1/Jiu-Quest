// Match inside a name too. A repeated letter can stretch a word, but a word
// with a double letter still needs both letters ("pass" and "pas" differ).
const terms = [
  'fuck', 'fuk', 'fck', 'phuck', 'fvck', 'fucq', 'fudgepacker', 'mofo',
  'shit', 'shyt', 'bitch', 'biatch', 'biotch', 'bytch', 'bastard', 'damn', 'dammit',
  'piss', 'asshole', 'arsehole', 'dumbass', 'jackass', 'douche', 'turd',
  'wank', 'bollocks', 'twat', 'prick', 'dickhead', 'cockhead', 'cocksuck',
  'pussy', 'whore', 'slut', 'skank', 'dildo', 'penis', 'vagina', 'scrotum', 'boner',
  'blowjob', 'handjob', 'rimjob', 'jizz', 'orgasm', 'porn', 'hentai', 'nudes',
  'boob', 'titty', 'titties', 'tits', 'milf', 'butthole', 'nutsack',
  'nigger', 'nigga', 'faggot', 'retard', 'tranny', 'chink', 'kike',
];
const ambiguousTerms = ['ass', 'arse', 'hell', 'dick', 'cock', 'cunt', 'cum', 'sex', 'anal', 'fag', 'crap', 'spic'];
export const defaultBlockedWords = Object.freeze([...terms, ...ambiguousTerms].sort());
export const maxBlockedWords = 256;
const wordPattern = /^[a-z0-9]{1,28}$/;
const fold = text => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '');

export function normalizeBlockedWord(value) {
  if (typeof value !== 'string') return '';
  const word = fold(value).trim().replace(/[ _-]/g, '');
  return wordPattern.test(word) ? word : '';
}

export function validBlockedWords(words) {
  return Array.isArray(words) && words.length <= maxBlockedWords
    && words.every(word => typeof word === 'string' && wordPattern.test(word))
    && new Set(words).size === words.length;
}

export function storedBlockedWords(snapshot) {
  return validBlockedWords(snapshot?.blockedWords) ? snapshot.blockedWords : defaultBlockedWords;
}

const stretched = words => words.length ? new RegExp(words.map(word => word.replace(/(.)\1*/g, '$&+')).join('|')) : null;
// Exempt common innocent names and words only at the matching location.
// A second, unrelated match elsewhere in the same name still counts.
const ordinary = new RegExp([
  'class', 'glass', 'grass', 'brass', 'bass', 'mass', 'pass', 'cass', 'hassan', 'assassin',
  'arsenal', 'larsen', 'sparse', 'marseille', 'hello', 'michell', 'mitchell', 'rachell', 'shell',
  'dickinson', 'dickerson', 'dickson', 'dickens', 'peacock', 'hancock', 'woodcock', 'hitchcock',
  'cockburn', 'scunthorpe', 'cumul', 'cumber', 'document', 'essex', 'sussex', 'middlesex',
  'analys', 'canal', 'banal', 'analog', 'scrap', 'spice', 'spicy',
].join('|'), 'g');
const digits = ['o', 'i', 'z', 'e', 'a', 's', 'g', 't', 'b', 'g'];
function checkSpelling(text, blocked) {
  const parts = text.split(/[^a-z0-9]+/);
  // Check separate words before joining them, so "B Ass" cannot become "bass".
  return [...parts, parts.join('')].some(part => {
    if (blocked(part)) return true;
    if (!/\d/.test(part)) return false;
    const letters = part.replace(/\d/g, digit => digits[digit]);
    return blocked(letters) || blocked(part.replace(/1/g, 'l').replace(/\d/g, digit => digits[digit]))
      || blocked(part.replace(/\d/g, ''));
  });
}

// Fighter names allow accents and punctuation. Compare normalized spellings,
// but keep the original spelling for display, speech and storage.
const symbols = { '@': 'a', '$': 's', '!': 'i', '|': 'l', '+': 't' };
export function createNameFilter(words = defaultBlockedWords) {
  // Only canonical, literal entries can become part of the matcher.
  if (!validBlockedWords(words)) throw new Error('Invalid blocked words');
  const explicit = stretched(words.filter(word => !ambiguousTerms.includes(word)));
  const ambiguous = stretched(words.filter(word => ambiguousTerms.includes(word)));
  const blocked = text => explicit?.test(text) || ambiguous?.test(text.replace(ordinary, ' '));
  function containsProfanity(name) {
    const text = fold(name);
    if (checkSpelling(text, blocked)) return true;
    const letters = text.replace(/[@$!|+]/g, symbol => symbols[symbol]);
    return letters !== text && checkSpelling(letters, blocked);
  }

  // The game requires a Gus starter and uses Challenger for masked names.
  // These exact system labels must remain safe to sync even with a broad rule.
  function safeFighterName(name) {
    if (name === 'Gus' || name === 'Challenger') return name;
    return typeof name === 'string' && !containsProfanity(name) ? name : 'Challenger';
  }
  return { containsProfanity, safeFighterName };
}

export const fighterNameError = 'Choose a fighter name without profanity, vulgar language or blocked words.';
export const defaultNameFilter = createNameFilter();
export const { containsProfanity, safeFighterName } = defaultNameFilter;
