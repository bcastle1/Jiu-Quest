import { animationMediaUrl } from '../unreal/animationCast.js';

const script = '/jiuquest-cast-worker.js';
let takeover;
const owns = worker => worker && [script, '/lobby/isolate.js'].includes(new URL(worker.scriptURL).pathname);

async function controlCastRequests() {
  const services = navigator.serviceWorker;
  if (!services) return false;
  if (owns(services.controller)) return true;
  return new Promise(resolve=>{
    let settled = false;
    const done = ready => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      services.removeEventListener('controllerchange',changed);
      resolve(ready);
    };
    const changed = () => { if (owns(services.controller)) done(true); };
    const timer = setTimeout(()=>done(false),5000);
    services.addEventListener('controllerchange',changed);
    // The timeout also covers a blocked registration or an offline script.
    (async()=>{
      const prior = await services.getRegistration('/');
      if (settled) return;
      if ([prior?.active,prior?.waiting,prior?.installing].some(worker=>worker && !owns(worker))) return done(false);
      await services.register(script,{scope:'/',type:'module',updateViaCache:'none'});
      changed();
    })().catch(()=>done(false));
  });
}

// A browser that disables service workers can still play the reviewed cast.
export async function unityFacialHairPath(cast, choices) {
  if (!cast || !choices?.some(Boolean)) return cast;
  takeover ??= controlCastRequests().catch(()=>false);
  if (!await takeover) { takeover=null; return cast; }
  return cast+'~g1~'+choices.map(style=>style || 'authored').join('~');
}

export async function openingFacialHair(bytes, choices) {
  if (!choices.some(Boolean)) return bytes;
  const moduleUrl = new URL(animationMediaUrl(script),window.location.origin).href;
  const {selectGrooms} = await import(/* @vite-ignore */ moduleUrl);
  return selectGrooms(bytes,choices);
}
