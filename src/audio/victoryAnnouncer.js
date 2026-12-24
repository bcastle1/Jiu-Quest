// A user can mute, replay, or leave the result while the device is still
// loading voices. Stop the request as well as anything already playing.
export function playVictoryCall(audio, text, useDevice, onBlocked, host = window) {
  let active = true;
  let synth, speech, timer;
  let usingRecording = false;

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

  // The recorded fallback still announces the real submission if speech
  // services are disabled or the device has no local English voice.
  function playRecording() {
    if (!active || usingRecording) return;
    usingRecording = true;
    stopSpeech();
    audio.currentTime = 0;
    audio.play().catch(error => {
      if (active && error.name !== 'AbortError') onBlocked();
    });
  }

  function speak() {
    if (!active || usingRecording || speech) return;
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
  return () => {
    active = false;
    stopSpeech();
    audio.pause();
  };
}
