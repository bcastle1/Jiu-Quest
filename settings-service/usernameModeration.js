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
const stretched = words => new RegExp(words.map(word => word.replace(/(.)\1*/g, '$&+')).join('|'));
const explicit = stretched(terms);
const ambiguous = stretched(['ass', 'arse', 'hell', 'dick', 'cock', 'cunt', 'cum', 'sex', 'anal', 'fag', 'crap', 'spic']);
// Exempt common innocent names and words only at the matching location.
// A second, unrelated match elsewhere in the same username still counts.
const ordinary = new RegExp([
  'class', 'glass', 'grass', 'brass', 'bass', 'mass', 'pass', 'cass', 'hassan', 'assassin',
  'arsenal', 'larsen', 'sparse', 'marseille', 'hello', 'michell', 'mitchell', 'rachell', 'shell',
  'dickinson', 'dickerson', 'dickson', 'dickens', 'peacock', 'hancock', 'woodcock', 'hitchcock',
  'cockburn', 'scunthorpe', 'cumul', 'cumber', 'document', 'essex', 'sussex', 'middlesex',
  'analys', 'canal', 'banal', 'analog', 'scrap', 'spice', 'spicy',
].join('|'), 'g');
const digits = ['o', 'i', 'z', 'e', 'a', 's', 'g', 't', 'b', 'g'];
function blocked(text) {
  return explicit.test(text) || ambiguous.test(text.replace(ordinary, ' '));
}

export function containsProfanity(username) {
  const parts = username.toLowerCase().split(/[ _-]+/);
  // Check separate words before joining them, so "B Ass" cannot become "bass".
  return [...parts, parts.join('')].some(part => {
    if (blocked(part)) return true;
    if (!/\d/.test(part)) return false;
    const letters = part.replace(/\d/g, digit => digits[digit]);
    return blocked(letters) || blocked(part.replace(/1/g, 'l').replace(/\d/g, digit => digits[digit]))
      || blocked(part.replace(/\d/g, ''));
  });
}
