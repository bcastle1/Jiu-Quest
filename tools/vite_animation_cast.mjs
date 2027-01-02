import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { animationCastVariant } from '../src/unreal/animationCast.js';
import { fitFace, fitLegacyCollars, fitLegacyCuffs, fitLegacyElbows, fitLegacyKnees, fitLegacyShouldersAndHips,
  fitLegacyUpperArms, fitLegacyRankPanels, prepareCast, unpackGlb, jsonGlb } from './animation_cast_models.mjs';
import { fitLegacyShoulders } from './legacy_shoulders.mjs';
import { fitLegacyContacts } from './legacy_contacts.mjs';
import matFit from './legacy_mat.json' with { type: 'json' };

const root = fileURLToPath(new URL('../public/', import.meta.url));
const dir = '/assets/animation-cast/';
const headUrl = id => '/assets/unreal-athlete/animated-heads/' + id + '.glb';
const faceIds = new Set(ATHLETE_FACES.map(f => f.id));
const models = new Map(readdirSync(resolve(root,'animations/bjj')).filter(n=>n.endsWith('.glb'))
  .map(name=>[name,'/animations/bjj/'+name]));
models.set('opening.glb','/assets/orbit/straight-arm-lock-opening.glb');

const digest = bytes => createHash('sha256').update(bytes).digest('hex').slice(0,16);

// The Unity tatami surface sits 27 mm above the GLB origin. For a pair
// that moves together, position its shared parent once. When a leg, hand
// or shoulder crosses the mat independently, apply the fitted contact
// track to the dressed pose, leaving its existing grip helpers intact.
export function fitLegacyMat(model, name) {
  const track = matFit[name];
  if (typeof track !== 'number') {
    if (!Array.isArray(track)) throw Error('Missing mat contact for ' + name);
    return fitLegacyContacts(model, name, track, { fitArms: false, fitSkin: false });
  }
  const pair = model.doc.nodes.find(node => node.name === 'JQ_Pair');
  if (!pair || pair.matrix || pair.translation) throw Error('Unexpected pair root in ' + name);
  pair.translation = [0, track / 1000, 0];
  return model;
}

// The offline contact fit and the published cast must see the same surfaces.
export function fitLegacyGarments(bytes, opening, name) {
  const clip = unpackGlb(fitLegacyShoulders(bytes));
  const shaped = fitLegacyUpperArms(fitLegacyCollars(clip, opening), opening);
  // Derive the knee blend from the smooth garment before adding folds.
  fitLegacyKnees(shaped);
  const garment = fitLegacyShouldersAndHips(shaped, opening);
  fitLegacyElbows(garment);
  return fitLegacyCuffs(garment, opening, name, { fitSleeves:true });
}

export default function animationCastModels() {
  const prepared = new Map(), faces = new Map(), collars = new Map();
  let sourceDir = root;
  const read = url => readFileSync(resolve(sourceDir,'.'+url));
  const fingerprint = createHash('sha256');
  function addTree(path) {
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
      const full = resolve(path,entry.name);
      fingerprint.update(entry.name).update('\0');
      if (entry.isDirectory()) addTree(full);
      else fingerprint.update(readFileSync(full));
    }
  }
  for (const path of ['assets/unreal-athlete/animated-heads','assets/unreal-athlete/face-angles',
    'assets/unreal-athlete/film-head-angles','assets/unreal-athlete/facial-hair-geometry','assets/unreal-athlete/facial-hair','assets/unreal-athlete/facial-hair-angles','assets/clip-face-tracks','assets/orbit']) addTree(resolve(root,path));
  for (const file of ['./vite_animation_cast.mjs','./animation_cast_models.mjs','./legacy_shoulders.mjs',
    './legacy_contacts.mjs','./legacy_contacts.json','./legacy_held_skin.json','./legacy_self_contacts.json','./legacy_mat.json',
    './readPairedPose.mjs','../src/unreal/animationCast.js','../src/unreal/animationSkinColors.json','../src/unreal/studyBelt.js']) {
    fingerprint.update(readFileSync(new URL(file,import.meta.url)));
  }
  fingerprint.update(readFileSync(new URL('../public/jiuquest-cast-worker.js',import.meta.url)));
  fingerprint.update(readFileSync(new URL('../src/unreal/feminineBodyFaces.json',import.meta.url)));
  fingerprint.update(readFileSync(new URL('../releases/unity/release.json',import.meta.url)));
  const version = fingerprint.digest('hex').slice(0,16);
  const folder = dir+version+'/';
  // Share one fitted GLB across Classic, custom appearances and the older
  // Three.js URLs. Leave the Unity release archive and its inputs immutable.
  const motion = '/animations/'+version+'/Bjj/';
  const fitted = new Map();
  let opening;
  function model(name) {
    if (!opening) opening = unpackGlb(read(models.get('opening.glb')));
    if (name === 'opening.glb') return { url: models.get(name), source: opening };
    if (!fitted.has(name)) {
      const url = motion + name;
      const dressed = fitLegacyGarments(read(models.get(name)), opening, name);
      const grounded = fitLegacyMat(fitLegacyContacts(dressed, name), name);
      const source = fitLegacyRankPanels(grounded, opening, name);
      const { template } = prepareCast(source, posix.relative('/animations/bjj/',url), null);
      fitted.set(name, { url, source, alias: jsonGlb(template) });
    }
    return fitted.get(name);
  }
  const variants = new Map();
  for (const face of [...faceIds, null]) {
    for (const role of ['lead', 'other']) {
      for (const fitRival of [false, true]) {
        const variant = animationCastVariant(face, role, fitRival,true);
        if (!variant) continue;
        const fittedRoles = [];
        if (hasFeminineBody(face)) fittedRoles.push(role);
        if (fitRival) fittedRoles.push(role === 'lead' ? 'other' : 'lead');
        variants.set(variant, { face, playerRole:role, headRole: face ? role : null, fittedRoles });
      }
    }
  }
  function make({ headRole, fittedRoles }, name) {
    const key = [name, headRole, ...fittedRoles].join('/');
    if (!prepared.has(key)) {
      const { url, source } = model(name);
      // Every variant has the same nesting depth under the shared asset directory.
      const stem = folder+'person/role/Bjj/';
      const cast = prepareCast(source, posix.relative(stem,url), headRole, name==='opening.glb', fittedRoles);
      cast.collarUrl = folder+'collars/'+digest(cast.collar)+'.bin';
      collars.set(cast.collarUrl, cast.collar);
      prepared.set(key, cast);
    }
    return prepared.get(key);
  }
  function getFace(id) {
    if (sourceDir === root || !faces.has(id)) faces.set(id, unpackGlb(read(headUrl(id))));
    return faces.get(id);
  }
  function wrapper(url) {
    if (!url.startsWith(folder)) return;
    const [id, role, part, name, extra] = url.slice(folder.length).split('/');
    const variant = variants.get(id+'/'+role);
    if (!variant || part !== 'Bjj' || !models.has(name) || extra !== undefined) return;
    const model = make(variant,name), base = posix.dirname(url);
    const face = variant.face;
    function layer(id) {
      if (hasFeminineBody(id)) return null;
      const classic = !id;
      const url = '/assets/unreal-athlete/facial-hair-geometry/'+(id || 'classic')+'.glb';
      if (!faces.has(url)) faces.set(url,unpackGlb(read(url)));
      const folder = classic ? '/assets/unreal-athlete/facial-hair-geometry' : '/assets/unreal-athlete/facial-hair-geometry/'+id;
      return {model:faces.get(url),url:posix.relative(base,url)+'?v='+version,classic,
        texture:posix.relative(base,folder)+'/STYLE.png?v='+version};
    }
    const appearance = {id:face,playerRole:variant.playerRole,layers:[layer(face),layer(null)]};
    return fitFace(model, face ? getFace(face) : null,
      face ? posix.relative(base,headUrl(face))+'?v='+version : null, posix.relative(base,model.collarUrl),appearance);
  }
  let dist;
  return {
    name:'animated-fighter-appearance',
    config() { return {define:{__JQ_ANIMATION_CAST_VERSION__:JSON.stringify(version)}}; },
    configResolved(config) { dist = config.command === 'build' && config.publicDir && config.build.copyPublicDir ? resolve(config.root,config.build.outDir) : null; },
    configureServer(server) {
      server.middlewares.use((req,res,next)=>{
        const url = new URL(req.url,'http://localhost').pathname;
        if (!url.startsWith(dir) && !url.startsWith('/animations/')) return next();
        try {
          const name = posix.basename(url);
          const clip = models.has(name) && name !== 'opening.glb';
          const bytes = clip && url === motion + name ? model(name).source.bytes
            : clip && url === models.get(name) ? model(name).alias : collars.get(url) || wrapper(url);
          if (!bytes) return next();
          res.setHeader('Cache-Control','no-store');
          res.setHeader('Content-Type',url.endsWith('.glb')?'model/gltf-binary':'application/octet-stream');
          res.end(bytes);
        } catch (error) { next(error); }
      });
    },
    closeBundle() {
      if (!dist) return;
      // Offsets must describe the exact bytes Vite copied into this release.
      sourceDir = dist; opening = null; prepared.clear(); faces.clear(); collars.clear(); fitted.clear();
      function write(url, bytes) {
        const file = resolve(dist,'.'+url);
        mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,bytes);
      }
      for (const name of models.keys()) {
        if (name !== 'opening.glb') {
          const clip = model(name);
          write(clip.url, clip.source.bytes);
          write(models.get(name), clip.alias);
        }
        for (const variant of variants.keys()) {
          const url = folder+variant+'/Bjj/'+name;
          write(url,wrapper(url));
        }
        prepared.clear();
        fitted.clear();
      }
      for (const [url,bytes] of collars) write(url,bytes);
    },
  };
}
