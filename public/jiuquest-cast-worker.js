// Shared by the local 3D viewer and the Unity streaming-asset adapter.
const styles = new Set(['none','stubble','moustache','goatee','short-beard']);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

export function selectGrooms(input, choices) {
  if (!choices.some(style=>styles.has(style))) return input;
  const bytes = new Uint8Array(input);
  const header = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (header.getUint32(0,true) !== 0x46546c67 || header.getUint32(16,true) !== 0x4e4f534a) throw Error('Invalid cast model.');
  const length = header.getUint32(12,true);
  // The reviewed wrappers contain JSON with external, versioned binary buffers.
  if (length+20 !== bytes.length) throw Error('Unexpected embedded cast buffer.');
  const doc = JSON.parse(decoder.decode(bytes.subarray(20)));
  for (const [i,layer] of (doc.extras?.jiuquestFacialHair ?? []).entries()) {
    const style = choices[i];
    if (!layer || !styles.has(style) || style==='none') continue;
    const buffer = doc.buffers.push({uri:layer.model,byteLength:layer.bytes})-1;
    const view = doc.bufferViews.length, offset = doc.accessors.length;
    for (const v of layer.views) doc.bufferViews.push({...v,buffer});
    for (const a of layer.accessors) doc.accessors.push({...a,bufferView:view+a.bufferView});
    const source = doc.images.push({uri:layer.texture.replace('STYLE',style)})-1;
    const sampler = (doc.samplers ??= []).push({wrapS:33071,wrapT:33071,minFilter:9729,magFilter:9729})-1;
    const texture = doc.textures.push({source,sampler})-1;
    const name = layer.classic ? layer.prefix+'FacialHair_'+style+'_Brows_Ref_'+layer.reference : 'NativeFacialHair_'+style;
    const material = doc.materials.push({name,
      alphaMode:'BLEND',doubleSided:false,pbrMetallicRoughness:{baseColorTexture:{index:texture},metallicFactor:0,roughnessFactor:.93}})-1;
    const p = layer.primitive;
    const attributes = Object.fromEntries(Object.entries(p.attributes).map(([key,id])=>[key,offset+id]));
    const mesh = doc.meshes.push({primitives:[{attributes,indices:offset+p.indices,material}]})-1;
    const node = doc.nodes.push({mesh,name:layer.prefix+'FacialHair_'+style})-1;
    (doc.nodes[layer.joint].children ??= []).push(node);
  }
  const json = encoder.encode(JSON.stringify(doc));
  const padded = (json.length+3)&~3;
  const out = new Uint8Array(20+padded);
  out.set(bytes.subarray(0,20)); out.fill(32,20); out.set(json,20);
  const result = new DataView(out.buffer);
  result.setUint32(8,out.byteLength,true); result.setUint32(12,padded,true);
  return out.buffer;
}

export function castRequest(path) {
  const match = /^(\/assets\/animation-cast\/[0-9a-f]{16}\/[a-z-]+\/(?:lead|other)(?:-fitted-rival)?)~g1~([a-z-]+)~([a-z-]+)(\/Bjj\/[a-z_]+\.glb)$/.exec(path);
  if (!match || ![match[2],match[3]].every(v=>v==='authored' || styles.has(v))) return null;
  return {source:match[1]+match[4], choices:[match[2],match[3]]};
}

// Unity reads streaming assets itself. Only explicit, same-origin GETs for a
// personalized cast model are adapted. No requests or profile data are stored.
if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
  self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
  self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch',event=>{
    if (event.request.method !== 'GET') return;
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    const cast = castRequest(url.pathname);
    if (!cast) return;
    event.respondWith((async()=>{
      const source = await fetch(new URL(cast.source,url),{credentials:'same-origin'});
      if (!source.ok) return source;
      const body = selectGrooms(await source.arrayBuffer(),cast.choices);
      return new Response(body,{headers:{'Content-Type':'model/gltf-binary','Cache-Control':'no-store'}});
    })());
  });
}
