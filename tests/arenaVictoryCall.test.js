import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { promotionCall, victoryCall } from '../src/arena/matchCalls.js';
import { playAnnouncement } from '../src/audio/matchAnnouncer.js';
import { allMoves } from '../src/data/curriculum.js';
import { loadState } from '../src/storage.js';

test('calls use natural articles, the winner’s name and the actual submission variant', () => {
  const call = (name, moveId) => victoryCall({ name, moveId, side: 'fighter' });
  assert.equal(call('Gus', 'straight-armlock-mount').text, 'Gus wins by submission with a straight arm lock.');
  assert.equal(call('Gus', 'straight-armlock-guard').text, 'Gus wins by submission with a straight arm lock from guard.');
  assert.equal(call('Ryu   Tanaka', 'americana-armlock').text, 'Ryu Tanaka wins by submission with an Americana arm lock.');
  assert.equal(call('Ryon Gracie', 'rear-naked-choke').text, 'Ryon Gracie wins by submission with a rear naked choke.');
  assert.equal(call('Gus', 'headlock-escape-2').text, 'Gus wins by submission with a scissors choke from a headlock escape.');
  assert.equal(call('  LUANA rocha ', 'triangle-choke').src, '/assets/arena/calls/luana-rocha/triangle-choke.mp3');
});

test('every finisher has a recording for every roster name and both fallback roles', () => {
  const { fighters, npcs } = loadState();
  const roster = [...fighters, ...npcs].map(athlete => athlete.name).concat('New Challenger', 'New Rival');
  const submissions = allMoves.filter(m => m.isSubmission);
  const recordings = new Set();
  for (const name of [...roster, '']) {
    for (const side of ['fighter', 'opponent']) {
      for (const move of submissions) {
        const call = victoryCall({ name, side, moveId: move.id, technique: move.name });
        assert.equal(call.useDevice, false);
        const speaker = name ? name.toLowerCase().replaceAll(' ', '-') : side === 'fighter' ? 'player' : 'opponent';
        const recording = move.id === 'headlock-escape-2' ? 'headlock-scissors-choke' : move.id;
        assert.equal(call.src, '/assets/arena/calls/' + speaker + '/' + recording + '.mp3');
        if (!recordings.has(call.src)) {
          const data = readFileSync(new URL('../public' + call.src, import.meta.url));
          assert.ok(data.length > 12000, call.src);
          assert.ok(data.toString('ascii', 0, 3) === 'ID3' || data[0] === 0xff, call.src);
          recordings.add(call.src);
        }
      }
    }
  }
  const distinct = submissions.filter(move => move.id !== 'headlock-escape-2');
  assert.equal(recordings.size, (roster.length + 2) * distinct.length);
});

test('a renamed fighter or rival gets their own spoken call without putting typed names into URLs', () => {
  for (const side of ['fighter', 'opponent']) {
    const call = victoryCall({ name: '  Alex   García  ', side, moveId: 'kimura-guard' });
    assert.equal(call.text, 'Alex García wins by submission with a Kimura arm lock.');
    assert.equal(call.useDevice, true);
    assert.equal(call.src, '/assets/arena/calls/' + (side === 'fighter' ? 'player' : 'opponent') + '/kimura-guard.mp3');
  }
  const added = victoryCall({ name: 'Gus', side: 'fighter', moveId: '../future', technique: 'New finish' });
  assert.equal(added.useDevice, true);
  assert.ok(!added.src.includes('future'));
});

function device(voices) {
  const stats = { calls: [], cancels: 0, plays: 0, pauses: 0, blocked: 0 };
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => voices,
    speak: line => stats.calls.push(line),
    cancel: () => stats.cancels++,
  });
  const host = {
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: synth,
  };
  const audio = { play: async () => { stats.plays++; }, pause: () => stats.pauses++ };
  const call = (useDevice = true) => playAnnouncement(audio,
    { text: 'Alex wins by submission with a triangle choke.', useDevice }, () => stats.blocked++, host);
  return { stats, synth, host, audio, call };
}

const localVoice = { lang: 'en-US', localService: true };

test('the device congratulates Gus by name on each promotion and stops blue before announcing purple', () => {
  const { stats, host } = device([localVoice]);
  const say = belt => playAnnouncement(null, promotionCall('Gus', { belt, stripes: 0 }), assert.fail, host);
  const stopBlue = say('blue');
  stats.calls[0].onstart();
  stats.calls[0].onend();
  const awarded = stats.calls[1];
  assert.deepEqual(stats.calls.map(line => [line.text, line.pitch, line.rate]), [
    ['Congratulations, Gus!', 1.16, 1.14], ['You’ve earned your Blue Belt!', 1.08, 1.06],
  ]);
  awarded.onstart();
  const stopPurple = say('purple');
  assert.equal(awarded.onend, null);
  assert.equal(stats.cancels, 1);
  stopBlue();
  stats.calls[2].onstart();
  stats.calls[2].onend();
  assert.equal(stats.calls[3].voice, localVoice);
  assert.equal(stats.calls.slice(2).map(line => line.text).join(' '), 'Congratulations, Gus! You’ve earned your Purple Belt!');
  stats.calls[3].onstart();
  stats.calls[3].onend();
  stopPurple();
  assert.equal(stats.cancels, 1);
  assert.equal(stats.plays, 0);
});

test('the popup and the announcer use the same fighter, stripe number and current belt', () => {
  for (const belt of ['White', 'Blue', 'Purple', 'Brown']) {
    for (const [index, ordinal] of ['first', 'second', 'third', 'fourth'].entries()) {
      const rank = { belt: belt.toLowerCase(), stripes: index + 1 };
      const call = promotionCall('Gus', rank);
      assert.equal(call.title, `Congratulations, Gus! You’ve earned your ${ordinal} stripe on your ${belt} Belt!`);
      assert.equal(call.text, `Congratulations! You’ve earned your ${ordinal} stripe on your ${belt} Belt!`);
    }
  }
});

test('a renamed fighter gets one personal greeting when a local voice loads, followed by the full stripe challenge', () => {
  const voices = [];
  const { stats, synth, host } = device(voices);
  const award = 'You’ve earned your fourth stripe on your Blue Belt! Beat a Purple Belt or higher to earn your Purple Belt.';
  const call = promotionCall('  Alex   García  ', { belt: 'blue', stripes: 4 },
    'Beat a Purple Belt or higher to earn your Purple Belt.');
  const stop = playAnnouncement(null, call, assert.fail, host);
  assert.equal(stats.calls.length, 0);
  voices.push({ lang: 'en-US', localService: false, default: true }, localVoice);
  synth.dispatchEvent(new Event('voiceschanged'));
  synth.dispatchEvent(new Event('voiceschanged'));
  stats.calls[0].onend();
  assert.deepEqual(stats.calls.map(line => line.text), ['Congratulations, Alex García!', award]);
  assert.equal(stats.calls.map(line => line.text).join(' '), call.title + ' Beat a Purple Belt or higher to earn your Purple Belt.');
  assert.ok(stats.calls.every(line => line.voice === localVoice));
  stop();
});

test('the default browser voice can say a roster name but never receives a custom name', () => {
  for (const [name, greeting] of [['Gus', 'Congratulations, Gus!'], ['Private Name', 'Congratulations!'], ['  ', 'Congratulations!']]) {
    const { stats, host } = device([{ lang: 'en-US', localService: false }]);
    const call = promotionCall(name, { belt: 'blue', stripes: 2 });
    assert.equal(call.title, (name.trim() ? `Congratulations, ${name.trim()}!` : 'Congratulations!') +
      ' You’ve earned your second stripe on your Blue Belt!');
    const stop = playAnnouncement(null, call, assert.fail, host);
    stats.calls[0].onend();
    assert.deepEqual(stats.calls.map(line => line.text), [greeting, 'You’ve earned your second stripe on your Blue Belt!']);
    stop();
  }
});

test('a delayed voice list cannot read a previous fighter’s name after switching awards', () => {
  const voices = [];
  const { stats, synth, host } = device(voices);
  const rank = { belt: 'black', stripes: 0 };
  playAnnouncement(null, promotionCall('Alex', rank), assert.fail, host);
  const stop = playAnnouncement(null, promotionCall('Casey', rank), assert.fail, host);
  voices.push(localVoice);
  synth.dispatchEvent(new Event('voiceschanged'));
  stats.calls[0].onend();
  assert.deepEqual(stats.calls.map(line => line.text), ['Congratulations, Casey!', 'You’ve earned your Black Belt!']);
  stop();
});

test('closing during the cheer cannot trigger a late award phrase', () => {
  const { stats, host } = device([localVoice]);
  const stop = playAnnouncement(null, promotionCall('Gus', { belt: 'brown', stripes: 0 }), assert.fail, host);
  const cheer = stats.calls[0];
  cheer.onstart();
  const lateEnd = cheer.onend;
  stop();
  lateEnd();
  assert.equal(stats.cancels, 1);
  assert.equal(stats.calls.length, 1);
});

test('a stripe with no enumerated voices uses the browser default and reports unavailable speech', () => {
  const { stats, host } = device([]);
  const title = 'Congratulations! You’ve earned your first stripe on your White Belt!';
  const say = () => playAnnouncement(null, promotionCall('', { belt: 'white', stripes: 1 }), () => stats.blocked++, host);
  const stop = say();
  assert.equal(stats.calls[0].lang, 'en-US');
  stats.calls[0].onend();
  assert.equal(stats.calls.map(line => line.text).join(' '), title);
  stats.calls[1].onerror();
  stop();
  assert.equal(stats.blocked, 1);
  delete host.speechSynthesis;
  say()();
  assert.equal(stats.blocked, 2);
  assert.equal(stats.plays, 0);
});

test('a late local voice speaks the full sentence once, and muting cancels it', () => {
  const voices = [];
  const { stats, synth, call } = device(voices);
  const stop = call();
  assert.equal(stats.calls.length, 0);
  voices.push({ lang: 'en-US', default: true, localService: false }, localVoice);
  synth.dispatchEvent(new Event('voiceschanged'));
  synth.dispatchEvent(new Event('voiceschanged'));
  assert.equal(stats.calls.length, 1);
  const line = stats.calls[0];
  assert.equal(line.voice, localVoice);
  assert.equal(line.text, 'Alex wins by submission with a triangle choke.');
  line.onstart();
  stop();
  assert.equal(stats.cancels, 1);
  assert.equal(line.onerror, null);
  assert.equal(stats.plays, 0);
});

test('mute during voice discovery cannot start either voice later', () => {
  const voices = [];
  const { stats, synth, call } = device(voices);
  const stop = call();
  stop();
  voices.push(localVoice);
  synth.dispatchEvent(new Event('voiceschanged'));
  assert.equal(stats.calls.length + stats.plays, 0);
});

test('when a device has no local English speech or reports an error the recorded move plays once', () => {
  for (const reason of ['no device', 'no English', 'remote only', 'voice error', 'roster']) {
    const voices = reason === 'no English' ? [{ lang: 'fr', localService: true }]
      : reason === 'remote only' ? [{ lang: 'en', localService: false }] : [localVoice];
    const { stats, host, call } = device(voices);
    if (reason === 'no device') delete host.speechSynthesis;
    const stop = call(reason !== 'roster');
    if (reason === 'voice error') stats.calls[0].onerror();
    else assert.equal(stats.calls.length, 0);
    assert.equal(stats.plays, 1);
    stop();
    assert.equal(stats.pauses, 1);
  }
});

test('a browser playback denial offers retry only if this call is still active', async () => {
  const { stats, audio, call } = device([]);
  audio.play = async () => { throw new Error('Playback blocked'); };
  const stop = call(false);
  await Promise.resolve();
  assert.equal(stats.blocked, 1);
  stop();
  call(false)();
  await Promise.resolve();
  assert.equal(stats.blocked, 1);
});

test('restarting during a custom victory call cannot cancel the new introduction', () => {
  const { stats, call, audio, host } = device([localVoice]);
  const leaveResult = call();
  const win = stats.calls[0];
  win.onstart();
  const stopIntro = playAnnouncement(audio, { text: 'Alex versus Jordan. Fight!', useDevice: true }, assert.fail, host);
  const intro = stats.calls[1];
  assert.equal(stats.cancels, 1, 'clear the existing speech queue before starting a new match');
  assert.equal(win.onerror, null);
  intro.onstart();
  leaveResult();
  assert.equal(stats.cancels, 1, 'late React cleanup leaves the introduction alone');
  intro.onend();
  stopIntro();
  assert.equal(stats.plays, 0);
});
