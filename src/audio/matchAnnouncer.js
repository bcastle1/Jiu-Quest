const announcerKey = 'jiuquest:announcer';

export function announcerOn() {
  try { return localStorage.getItem(announcerKey) !== 'off'; }
  catch { return true; }
}

export function saveAnnouncerSetting(enabled) {
  try { localStorage.setItem(announcerKey, enabled ? 'on' : 'off'); }
  catch { /* The switch still controls this session. */ }
}

// A new match can begin before React unmounts the previous victory.
// Cancel that call before queueing the next one on the same device.
const activeCalls = new WeakMap();

// Lift the opening cheer, then slow slightly so the new rank lands clearly.
function promotionPhrases(title, greeting) {
  const split = title.indexOf('! ');
  if (split < 0) return [{ text: title }];
  return [
    { text: greeting || title.slice(0, split + 1), pitch: 1.16, rate: 1.14 },
    { text: title.slice(split + 2), pitch: 1.08, rate: 1.06 },
  ];
}

// A user can mute, replay, or leave the Arena while the device is still
// loading voices. Stop the request as well as anything already playing.
export function playAnnouncement(audio, call, onBlocked, host = window) {
  const { text, useDevice, following = [], greeting, localGreetingOnly } = call;
  activeCalls.get(host)?.();
  let active = true;
  let synth, speech, timer;
  let recordings;

  function stopWaiting() {
    clearTimeout(timer);
    synth?.removeEventListener?.('voiceschanged', voicesChanged);
  }

  function stopSpeech() {
    stopWaiting();
    if (!speech) return;
    speech.onstart = speech.onend = speech.onerror = null;
    speech = null;
    synth.cancel();
  }

  // With no local English voice, the fallback still calls "Fight!" at
  // the start or names the move for the appropriate side of the mat.
  function playRecording() {
    if (!active || recordings) return;
    stopSpeech();
    // A promotion reads the award on screen. It has no match recording.
    if (!audio) {
      onBlocked();
      return;
    }
    // Fetch the rest of this exchange while the first phrase plays. Only
    // the ending of the current part can release the next one.
    recordings = [audio, ...following.map(src => {
      const next = new host.Audio();
      next.preload = 'auto';
      next.src = src;
      return next;
    })];
    function playPart(index) {
      if (!active) return;
      const part = recordings[index];
      part.currentTime = 0;
      if (index + 1 < recordings.length) {
        part.onended = () => {
          part.onended = null;
          playPart(index + 1);
        };
      }
      part.play().catch(error => {
        if (active && error.name !== 'AbortError') onBlocked();
      });
    }
    playPart(0);
  }

  function speakPart(voice, parts, index) {
    if (!active) return;
    try {
      const part = parts[index];
      const line = new host.SpeechSynthesisUtterance(part.text);
      speech = line;
      if (voice) line.voice = voice;
      line.lang = voice?.lang ?? 'en-US';
      if (part.pitch) line.pitch = part.pitch;
      if (part.rate) line.rate = part.rate;
      line.onstart = stopWaiting;
      line.onend = () => {
        if (speech !== line) return;
        stopWaiting();
        speech = null;
        if (index + 1 < parts.length) speakPart(voice, parts, index + 1);
      };
      line.onerror = () => {
        if (speech !== line) return;
        speech = null;
        playRecording();
      };
      timer = setTimeout(playRecording, 3000);
      synth.speak(line);
    } catch {
      playRecording();
    }
  }

  function speak(timedOut = false) {
    if (!active || recordings || speech) return;
    try {
      const voices = synth.getVoices();
      // Give the browser time to list installed voices before omitting a custom name.
      if (!voices.length && (audio || localGreetingOnly) && !timedOut) return;
      const english = voices.filter(v => v.localService && /^en(?:[-_]|$)/i.test(v.lang));
      const voice = english.find(v => v.default) ?? english.find(v => v.lang === 'en-US') ?? english[0];
      // A match has a recording to fall back on. For a promotion the browser
      // default can still read the game text, including public roster names.
      if (!voice && audio) return playRecording();
      stopWaiting();
      const cheer = voice || !localGreetingOnly ? greeting : '';
      speakPart(voice, audio ? [{ text }] : promotionPhrases(text, cheer), 0);
    } catch {
      playRecording();
    }
  }

  function voicesChanged() {
    speak();
  }

  if (useDevice && host.speechSynthesis && host.SpeechSynthesisUtterance) {
    synth = host.speechSynthesis;
    synth.addEventListener?.('voiceschanged', voicesChanged);
    timer = setTimeout(() => speak(true), 1500);
    speak();
  } else {
    playRecording();
  }
  function stop() {
    if (!active) return;
    active = false;
    activeCalls.delete(host);
    stopSpeech();
    for (const part of recordings ?? []) {
      part.onended = null;
      part.pause();
    }
  }
  activeCalls.set(host, stop);
  return stop;
}
