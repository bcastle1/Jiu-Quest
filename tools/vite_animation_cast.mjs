import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { animationCastVariant } from '../src/unreal/animationCast.js';
import { fitFace, prepareCast, unpackGlb } from './animation_cast_models.mjs';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const dir = '/assets/animation-cast/';
const headUrl = id => '/assets/unreal-athlete/animated-heads/' + id + '.glb';
const faceIds = new Set(ATHLETE_FACES.map(f => f.id));
const models = new Map(readdirSync(resolve(root,'animations/bjj')).filter(n=>n.endsWith('.glb'))
  .map(name=>[name,'/animations/bjj/'+name]));
models.set('opening.glb','/assets/orbit/straight-arm-lock-opening.glb');

const digest = bytes => createHash('sha256').update(bytes).digest('hex').slice(0,16);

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
  for (const file of ['./vite_animation_cast.mjs','./animation_cast_models.mjs','../src/unreal/animationCast.js','../src/unreal/animationSkinColors.json']) {
    fingerprint.update(readFileSync(new URL(file,import.meta.url)));
  }
  fingerprint.update(readFileSync(new URL('../public/jiuquest-cast-worker.js',import.meta.url)));
  fingerprint.update(readFileSync(new URL('../src/unreal/feminineBodyFaces.json',import.meta.url)));
  fingerprint.update(readFileSync(new URL('../releases/unity/release.json',import.meta.url)));
  const version = fingerprint.digest('hex').slice(0,16);
  const folder = dir+version+'/';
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
      const original = models.get(name);
      // Every variant has the same nesting depth under the shared asset directory.
      const stem = folder+'person/role/Bjj/';
      const cast = prepareCast(unpackGlb(read(original)), posix.relative(stem,original), headRole, name==='opening.glb', fittedRoles);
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
        if (!url.startsWith(dir)) return next();
        try {
          const bytes = collars.get(url) || wrapper(url);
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
      sourceDir = dist; prepared.clear(); faces.clear(); collars.clear();
      function write(url, bytes) {
        const file = resolve(dist,'.'+url);
        mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,bytes);
      }
      for (const name of models.keys()) {
        for (const variant of variants.keys()) {
          const url = folder+variant+'/Bjj/'+name;
          write(url,wrapper(url));
        }
        prepared.clear();
      }
      for (const [url,bytes] of collars) write(url,bytes);
    },
  };
}
