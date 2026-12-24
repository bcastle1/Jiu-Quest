// Spoken names match the current profile, even when a fighter has been renamed
// or a player uses a name usually seen on the other side of the mat.
const voices = new Map([
  ['gus', 'gus'],
  ['ryon gracie', 'ryon-gracie'],
  ['ryu tanaka', 'ryu-tanaka'],
  ['luana rocha', 'luana-rocha'],
  ['dante silva', 'dante-silva'],
  ['new challenger', 'new-challenger'],
  ['new rival', 'new-rival'],
]);

const cleanName = name => typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';

export function introductionCall(fighter, opponent) {
  const left = cleanName(fighter) || 'Your fighter';
  const right = cleanName(opponent) || 'Your opponent';
  const first = voices.get(left.toLowerCase());
  const second = voices.get(right.toLowerCase());
  const recorded = first && second;
  return {
    text: left + ' versus ' + right + '. Fight!',
    src: '/assets/arena/intro/' + (recorded ? first + '-vs-' + second : 'fight') + '.mp3',
    useDevice: !recorded,
  };
}

// Keep spoken articles and common short names separate from lesson titles.
const finishes = new Map([
  ['americana-armlock', 'an Americana arm lock'],
  ['rear-naked-choke', 'a rear naked choke'],
  ['straight-armlock-mount', 'a straight arm lock'],
  ['triangle-choke', 'a triangle choke'],
  ['headlock-scissors-choke', 'a scissors choke from a headlock escape'],
  ['straight-armlock-guard', 'a straight arm lock from guard'],
  ['guillotine-choke', 'a guillotine choke'],
  ['kimura-guard', 'a Kimura arm lock'],
  ['standing-armlock', 'a standing arm lock'],
  ['armbar-twisting-control', 'an armbar from twisting arm control'],
  ['purple-omoplata', 'an omoplata chain'],
  ['purple-darce', "a D'Arce choke"],
  ['black-bow-arrow', 'a bow and arrow choke'],
]);

export function victoryCall({ name, side, moveId, technique }) {
  const named = cleanName(name);
  const winner = named || (side === 'fighter' ? 'Your fighter' : 'Your opponent');
  const voice = voices.get(winner.toLowerCase());
  const finish = finishes.get(moveId);
  const role = side === 'fighter' ? 'player' : 'opponent';
  const text = winner + ' wins by submission with ' + (finish ?? technique) + '.';
  // Only catalogue keys enter a URL. Never request a file using a typed name.
  const src = finish ? '/assets/arena/calls/' + (voice ?? role) + '/' + moveId + '.mp3'
    : '/assets/arena/victory-' + role + '.mp3';
  return { winner, text, src, useDevice: Boolean(named && (!voice || !finish)) };
}
