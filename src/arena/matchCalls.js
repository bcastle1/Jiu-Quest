import { beltLabels, positionLabels } from '../data/curriculum.js';
import { getArenaSnapshot, otherArenaSide } from './outcome.js';
import { cleanName, matchIntroduction, matchNames, renderMatchLine } from './matchText.js';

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

const stripeAwards = ['first stripe', 'second stripe', 'third stripe', 'fourth stripe'];

export function promotionCall(name, { belt, stripes }, challenge) {
  const fighter = cleanName(name);
  const greeting = fighter ? `Congratulations, ${fighter}!` : 'Congratulations!';
  const lead = 'You’ve earned your';
  const award = stripes ? stripeAwards[stripes - 1] : `${beltLabels[belt]}!`;
  const onBelt = stripes ? `on your ${beltLabels[belt]}!` : '';
  const message = [lead, award, onBelt].filter(Boolean).join(' ');
  return {
    greeting, lead, award, onBelt, title: `${greeting} ${message}`,
    // Keep the fallback free of typed names. The announcer substitutes the
    // same greeting as the popup when the voice can safely read the name.
    text: ['Congratulations!', message, challenge].filter(Boolean).join(' '),
    useDevice: true,
    localGreetingOnly: Boolean(fighter && !voices.has(fighter.toLowerCase())),
  };
}

export function introductionCall(fighter, opponent) {
  const names = matchNames(fighter, opponent);
  const first = voices.get(names.fighter.toLowerCase());
  const second = voices.get(names.opponent.toLowerCase());
  const recorded = first && second;
  return {
    text: renderMatchLine(matchIntroduction, names),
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
  ['arena-collar-choke', 'a cross collar choke'],
]);

// The animated lesson uses the original scissors choke recordings.
const commentaryId = id => id === 'headlock-escape-2' ? 'headlock-scissors-choke' : id;

export function victoryCall({ name, side, moveId, technique }) {
  const named = cleanName(name);
  const winner = named || (side === 'fighter' ? 'Your fighter' : 'Your opponent');
  const voice = voices.get(winner.toLowerCase());
  const recording = commentaryId(moveId);
  const finish = finishes.get(recording);
  const role = side === 'fighter' ? 'player' : 'opponent';
  const text = winner + ' wins by submission with ' + (finish ?? technique) + '.';
  // Only catalogue keys enter a URL. Never request a file using a typed name.
  const src = finish ? '/assets/arena/calls/' + (voice ?? role) + '/' + recording + '.mp3'
    : '/assets/arena/victory-' + role + '.mp3';
  return { winner, text, src, useDevice: Boolean(named && (!voice || !finish)) };
}

// The phrases are spoken after the athlete's name. Keep the curriculum
// labels and the detailed instructions independent of the commentary.
const actions = new Map([
  ['protect-position', 'protects the position'],
  ['basic-punch', 'executes a straight punch'],
  ['basic-kick', 'executes a low kick'],
  ['basic-tackle', 'executes a mat tackle'],
  ['trap-roll-escape', 'executes a trap and roll escape'],
  ['trap-roll-punch-block', 'executes a trap and roll escape with a punch block'],
  ['take-the-back-mount', 'takes the back'],
  ['leg-hook-takedown', 'executes a leg hook takedown'],
  ['establish-clinch', 'establishes clinch control'],
  ['elevator-sweep', 'executes an elevator sweep'],
  ['elbow-escape-mount', 'executes an elbow escape from mount'],
  ['elbow-escape-fish-hook', 'executes an elbow escape with a fish hook'],
  ['elbow-escape-heel-drag', 'executes an elbow escape with a heel drag'],
  ['side-mount-to-full-mount', 'moves from side mount to full mount'],
  ['body-fold-takedown', 'executes a body fold takedown'],
  ['double-leg-takedown', 'executes a double leg takedown'],
  ['double-ankle-sweep', 'executes a double ankle sweep from guard'],
  ['pull-guard', 'pulls guard from standing'],
  ['standing-headlock-defense', 'executes a standing headlock defense'],
  ['blocking-standing-punch-from-ground', 'blocks a standing punch from the ground'],
  ['hook-sweep', 'executes a hook sweep takedown'],
  ['rear-takedown', 'executes a rear takedown'],
  ['haymaker-defense', 'executes a haymaker defense'],
  ['take-back-guard-head-arm', 'secures head and arm control for the back take'],
  ['take-back-guard-final-getup', 'finishes the back take from guard'],
  ['guillotine-defense', 'executes a guillotine defense'],
  ['elbow-escape-side', 'executes an elbow escape from side mount'],
  ['twisting-arm-control', 'uses twisting arm control to reach modified mount'],
  ['take-back-modified-mount', 'takes the back from modified mount'],
  ['hip-toss', 'executes a hip toss'],
  ['purple-x-guard-sweep', 'executes an X-guard sweep'],
  ['brown-pressure-pass', 'executes an over-under pressure pass'],
  ['brown-knee-cut', 'executes a knee cut chain'],
  ['brown-crucifix', 'secures crucifix control'],
  ['black-berimbolo', 'executes a berimbolo back take'],
  ['black-leg-drag', 'executes a leg drag'],
  ['arena-pass', 'passes to side control'],
  ['arena-mount', 'advances to mount'],
  ['arena-recover', 'recovers guard'],
  ['arena-sweep', 'sweeps to the top'],
  ['arena-back-escape', 'escapes back control'],
  ['arena-turtle-escape', 'regains guard'],
  ['arena-turtle-ride', 'secures back control'],
  ['arena-back-to-mount', 'follows the turn to mount'],
  ['arena-clinch-entry', 'drags the opponent into guard'],
  ['arena-turn-in', 'turns into the clinch'],
  ['arena-mat-return', 'guides the opponent to the mat'],
]);

export function moveCall(result) {
  // Only the settled move belongs to the successful athlete. A defended
  // attack or a hold against resistance leaves move empty. Position changes
  // can succeed with no film, and submissions have their own victory call.
  if (result?.outcome !== 'exchange' || result.finished || result.move?.isSubmission
      || typeof result.actorIsPlayer !== 'boolean') return null;
  const id = result.move?.id === 'arena-defend' ? 'protect-position' : result.move?.id;
  const phrase = actions.get(id);
  if (!phrase) return null;
  const name = cleanName(result.actorName);
  const actor = name || (result.actorIsPlayer ? 'Your fighter' : 'Your opponent');
  const voice = voices.get(name.toLowerCase());
  const role = result.actorIsPlayer ? 'fighter' : 'opponent';
  return {
    text: actor + ' ' + phrase + '.',
    src: '/assets/arena/moves/' + (voice ?? role) + '/' + id + '.mp3',
    useDevice: Boolean(name && !voice),
  };
}

// Most calls already contain the technique after "executes a" or
// "executes an". These actions need a noun when another fighter stops them.
const attempts = new Map([
  ['take-the-back-mount', 'back take'],
  ['establish-clinch', 'clinch entry'],
  ['side-mount-to-full-mount', 'transition from side mount to full mount'],
  ['pull-guard', 'guard pull'],
  ['take-back-guard-head-arm', 'head and arm control'],
  ['take-back-guard-final-getup', 'back take from guard'],
  ['twisting-arm-control', 'twisting arm control'],
  ['take-back-modified-mount', 'back take from modified mount'],
  ['brown-crucifix', 'crucifix control'],
  ['arena-pass', 'pass to side control'],
  ['arena-mount', 'advance to mount'],
  ['arena-recover', 'guard recovery'],
  ['arena-sweep', 'sweep'],
  ['arena-back-escape', 'back escape'],
  ['arena-turtle-escape', 'guard recovery from turtle'],
  ['arena-turtle-ride', 'back take from turtle'],
  ['arena-back-to-mount', 'transition to mount'],
  ['arena-clinch-entry', 'drag to guard'],
  ['arena-turn-in', 'turn into the clinch'],
  ['arena-mat-return', 'mat return'],
]);

export function defenseCall(result) {
  const defense = result?.defense;
  if (result?.outcome !== 'exchange' || result.finished || typeof defense?.defenderIsPlayer !== 'boolean') return null;
  const { defenderIsPlayer } = defense;
  const moveId = commentaryId(defense.moveId);
  const technique = attempts.get(moveId)
    ?? finishes.get(moveId)?.replace(/^an? /, '')
    ?? actions.get(moveId)?.match(/^executes (?:an? )?(.+)$/)?.[1];
  if (!technique) return null;

  const defender = cleanName(defense.defenderName);
  const attacker = cleanName(defense.attackerName);
  const left = defender || (defenderIsPlayer ? 'Your fighter' : 'Your opponent');
  const right = attacker || (defenderIsPlayer ? 'your opponent' : 'your fighter');
  const first = voices.get(defender.toLowerCase());
  const second = voices.get(attacker.toLowerCase());
  const root = '/assets/arena/defenses/';
  const subject = first ?? (defenderIsPlayer ? 'fighter' : 'opponent');
  const object = second ?? (defenderIsPlayer ? 'opponent' : 'fighter');
  // A whole take is available for this matchup. Reusing the defender
  // and possessive phrases keeps the rest of the roster interchangeable.
  const full = first === 'ryu-tanaka' && second === 'gus' && moveId === 'hip-toss';
  return {
    text: left + ' defends ' + right + "'s " + technique + '.',
    src: full ? root + 'ryu-tanaka-vs-gus/hip-toss.mp3' : root + subject + '.mp3',
    following: full ? [] : [root + object + '/' + moveId + '.mp3'],
    useDevice: Boolean((defender && !first) || (attacker && !second)),
  };
}

const positions = new Map([
  ['side', 'in side control'],
  ['mount', 'in full mount'],
  ['guard', 'in guard'],
  ['back', 'back'],
  ['turtle', 'in the turtle position'],
  ['headlock', 'in a headlock'],
  ['standing-headlock', 'in a standing headlock'],
  ['rear-clinch', 'in a rear clinch'],
  ['open-guard', 'in open guard'],
  ['guard-side', 'set up for a back take'],
  ['half-guard', 'in half guard'],
  ['standing', 'are standing'],
  ['kneeling', 'are on their knees'],
  ['clinch', 'are in the clinch'],
  ['scramble', 'are in a scramble'],
]);

export function positionCall(result) {
  if (result?.outcome !== 'exchange' || result.finished || !result.move || result.move.isSubmission
      || typeof result.actorIsPlayer !== 'boolean' || !Object.hasOwn(positionLabels, result.end?.position)) return null;

  // Read the actual settled roles. A sweep can put the winner on top
  // inside the other athlete's guard. In guard the bottom athlete holds
  // the position, while pins and back control have an explicit controller.
  const { family, controlSide, topSide } = getArenaSnapshot(result.end);
  const phrase = positions.get(family);
  if (!phrase) return null;
  const actor = result.actorIsPlayer ? 'fighter' : 'opponent';
  const holder = controlSide ?? otherArenaSide(topSide);
  const lead = holder ?? actor;
  const partner = otherArenaSide(lead);
  const first = cleanName(lead === actor ? result.actorName : result.otherName);
  const second = cleanName(lead === actor ? result.otherName : result.actorName);
  const left = first || 'Your ' + lead;
  const right = second || 'your ' + partner;
  const subject = voices.get(first.toLowerCase());
  const object = voices.get(second.toLowerCase());
  const root = '/assets/arena/positions/';
  const whole = family === 'side' && ((subject === 'gus' && object === 'ryu-tanaka')
    || (subject === 'ryu-tanaka' && object === 'gus'));
  const connector = holder ? ' now has ' : ' and ';
  return {
    text: left + connector + right + (family === 'back' ? "'s " : ' ') + phrase + '.',
    src: whole ? root + subject + '-vs-' + object + '/side.mp3'
      : root + (holder ? 'has/' : 'and/') + (subject ?? lead) + '.mp3',
    following: whole ? [] : [root + family + '/' + (object ?? partner) + '.mp3'],
    useDevice: Boolean((first && !subject) || (second && !object)),
  };
}

export function exchangeCall(result) {
  const defense = defenseCall(result), move = moveCall(result);
  const calls = [defense, move, positionCall(result)].filter(Boolean);
  // The old kick recordings describe a different strike. Read the whole
  // exchange locally, falling back to the remaining calls on other devices.
  const recordings = calls.filter(call => !(call === defense && result.defense.moveId === 'basic-kick')
    && !(call === move && result.move.id === 'basic-kick'));
  if (!recordings.length) return null;
  if (calls.length < 2) return calls[0] ?? null;
  const [src, ...following] = recordings.flatMap(call => [call.src, ...(call.following ?? [])]);
  return {
    text: calls.map(call => call.text).join(' '),
    src, following, useDevice: recordings.length !== calls.length || calls.some(call => call.useDevice),
  };
}
