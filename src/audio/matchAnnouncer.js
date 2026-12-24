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

// A user can mute, replay, or leave the Arena while the device is still
// loading voices. Stop the request as well as anything already playing.
export function playAnnouncement(audio, text, useDevice, onBlocked, host = window, following = []) {
  activeCalls.get(host)?.();
  let active = true;
  let synth, speech, timer;
  let recordings;

  function stopWaiting() {
    clearTimeout(timer);
    synth?.removeEventListener?.('voiceschanged', speak);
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

  function speak() {
    if (!active || recordings || speech) return;
    try {
      const voices = synth.getVoices();
      if (!voices.length) return; // Some browsers populate this list later.
      const english = voices.filter(v => v.localService && /^en(?:[-_]|$)/i.test(v.lang));
      const voice = english.find(v => v.default) ?? english.find(v => v.lang === 'en-US') ?? english[0];
      if (!voice) return playRecording();
      stopWaiting();
      speech = new host.SpeechSynthesisUtterance(text);
      speech.voice = voice;
      speech.lang = voice.lang;
      speech.onstart = stopWaiting;
      speech.onend = () => { stopWaiting(); speech = null; };
      speech.onerror = () => { speech = null; playRecording(); };
      timer = setTimeout(playRecording, 3000);
      synth.speak(speech);
    } catch {
      playRecording();
    }
  }

  if (useDevice && host.speechSynthesis && host.SpeechSynthesisUtterance) {
    synth = host.speechSynthesis;
    synth.addEventListener?.('voiceschanged', speak);
    timer = setTimeout(playRecording, 1500);
    speak();
  } else {
    playRecording();
  }
  function stop() {
    if (!active) return;
    active = false;
    activeCalls.delete(host);
    stopSpeech();
    for (const part of recordings ?? [audio]) {
      part.onended = null;
      part.pause();
    }
  }
  activeCalls.set(host, stop);
  return stop;
}
