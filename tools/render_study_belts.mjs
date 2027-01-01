// Run node tools/render_study_belts.mjs [study-slug ...] when the matching
// films are rendered. Uses the actual player with the film's original cast,
// camera, skinning, clothing and occluders, even when the opponent wins.
import { registerFilm } from './film_registration.mjs';
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pairedStudies } from '../src/data/rotoEdge.js';
import assets from '../src/unreal/studyAssets.json' with { type:'json' };
const cast = [
  'original.fringe.none.lion.999999.4.d99b71.17151a.f8fbff.f8fbff.d99b71',
  'tuya.curly-bob.none.phoenix.999999.4.b47a52.3b251b.112a58.112a58.b47a52',
];
const dir = 'public/assets/film-belts';
const manifest = 'src/unreal/filmBelts.json';
const records = JSON.parse(await readFile(manifest, 'utf8').catch(() => '{}'));
await mkdir(dir, { recursive:true });

// Called inside makeStage, in the same WebGL context. Red and green label
// the two *identities*. Blue carries the stripe number. Leave the black
// rank panel in the original film untouched between pieces of tape.
function registerBelts(THREE, geometry, blocks, mesh, camera, scene, renderer, gl, canvas, _crown, fitMat) {
  const tags = new Float32Array(geometry.attributes.position.count * 3);
  let offset = 0;
  for (const { name, bytes, vertices, actor } of blocks) {
    const tape = name.startsWith('stripe-') ? +name.slice(7) : 0;
    if (tape || name === 'belt') {
      const src = new Uint8Array(bytes, 8);
      for (let i = 0; i < vertices; i++) {
        if (!tape && src[i*52 + 27] !== 255) continue;
        const j = (offset + i) * 3;
        tags[j + (actor ^ window.roleSwap)] = 1;
        tags[j + 2] = tape / 4;
      }
    }
    offset += vertices;
  }
  geometry.setAttribute('filmTag', new THREE.BufferAttribute(tags, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors:true, toneMapped:false });
  material.onBeforeCompile = shader => {
    fitMat(shader);
    shader.vertexShader = 'attribute vec3 filmTag;\n' +
      shader.vertexShader.replace('#include <color_vertex>', 'vColor.xyz = filmTag;');
  };
  const target = new THREE.WebGLRenderTarget(1280, 720, { samples:4 });
  const matte = new THREE.Scene();
  matte.background = new THREE.Color(0);
  const pixels = new Uint8Array(1280*720*4), light = new Uint8Array(pixels.length);
  canvas.captureRuns = () => {
    gl.readPixels(0, 0, 1280, 720, gl.RGBA, gl.UNSIGNED_BYTE, light);
    const saved = mesh.material;
    mesh.material = material;
    matte.add(mesh);
    renderer.shadowMap.enabled = false;
    renderer.setRenderTarget(target);
    renderer.render(matte, camera);
    renderer.setRenderTarget(null);
    renderer.readRenderTargetPixels(target, 0, 0, 1280, 720, pixels);
    if (gl.getError()) throw Error('Belt registration failed');
    renderer.shadowMap.enabled = true;
    scene.add(mesh);
    mesh.material = saved;
    const out = [];
    for (let y = 0; y < 720; y++) {
      let run = -1;
      for (let x = 0; x < 1280; x++) {
        const i = ((719 - y) * 1280 + x) * 4;
        const a = pixels[i], b = pixels[i + 1], coverage = a + b;
        if (!coverage) { run = -1; continue; }
        if (run < 0) {
          run = out.length;
          out.push(x & 255, x >> 8, y & 255, y >> 8, 0, 0);
        }
        if (++out[run + 4] === 256) { out[run + 4] = 0; out[run + 5]++; }
        const tape = Math.round(4 * pixels[i + 2] / coverage);
        const alpha = Math.min(4, Math.max(1, Math.round(4 * coverage / 255)));
        // 28 neutral illumination levels, then 4 individual tapes.
        const dye = Math.max(0, Math.min(27, Math.round((light[i+1] - 44) / 6)));
        const code = tape ? 27 + tape : dye;
        out.push((b > a ? 128 : 0) | (code << 2) | (alpha - 1));
      }
    }
    return new Uint8Array(out).toBase64();
  };
}

const browser = await chromium.launch({ channel:'chromium', args:['--enable-gpu','--disable-background-networking','--mute-audio'] });
async function bake(slug, take) {
  const { frames, performerSide:side } = take;
  const name = slug + '-' + side;
  const data = await registerFilm(browser, slug, take, cast, registerBelts);
  const digest = createHash('sha256').update(data).digest('hex').slice(0,12);
  await writeFile(dir+'/'+name+'-'+digest+'.gz.bin', data);
  records[name] = { digest, take:assets['take-'+slug] };
  await writeFile(manifest, JSON.stringify(records,null,2)+'\n');
  console.log(name, frames, data.length);
}
try {
  const selected = process.argv.slice(2);
  for (const {slug, takes} of pairedStudies) {
    if (selected.length && !selected.includes(slug)) continue;
    for (const take of takes) await bake(slug,take);
  }
} finally { await browser.close(); }
