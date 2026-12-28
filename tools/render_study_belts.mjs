// Run node tools/render_study_belts.mjs [study-slug ...] when the matching
// films are rendered. Uses the actual player with the film's original cast,
// camera, skinning, clothing and occluders, even when the opponent wins.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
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
function registerBelts(THREE, geometry, blocks, mesh, camera, scene, renderer, gl, canvas) {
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
    shader.vertexShader = 'attribute vec3 filmTag;\n' +
      shader.vertexShader.replace('#include <color_vertex>', 'vColor.xyz = filmTag;');
  };
  const target = new THREE.WebGLRenderTarget(1280, 720, { samples:4 });
  const matte = new THREE.Scene();
  matte.background = new THREE.Color(0);
  const pixels = new Uint8Array(1280*720*4), light = new Uint8Array(pixels.length);
  canvas.beltRuns = () => {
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
async function bake(slug, { frames, fps, performerSide:side, width, height }) {
  const name = slug + '-' + side;
  const page = await browser.newPage({ viewport:{ width, height } });
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/capture') return route.fulfill({ contentType:'text/html', body:
        '<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><style>canvas{width:1280px;height:720px}</style><canvas></canvas>' });
      if (!/^\/(src\/unreal|node_modules\/three\/build|unreal\/ArmbarWeb\/Source\/ArmbarWeb|assets)\/[.\-a-zA-Z0-9/]+$/.test(path)) return route.abort();
      let body = await readFile(path.startsWith('/assets/') ? 'public'+path : path.slice(1));
      const contentType = path.endsWith('.json') ? 'application/json' : path.endsWith('.bin') ? 'application/octet-stream' : path.endsWith('.webp') ? 'image/webp' : 'application/javascript';
      if (path.endsWith('.inl')) body = 'export default ' + JSON.stringify(body.toString());
      if (path.endsWith('/studyPlayer.js')) {
        const source = body.toString();
        const hook = 'shadeNecks(mesh, blocks, skeleton);';
        assert.ok(source.includes(hook));
        body = source.replace(hook, hook + '\n(' + registerBelts.toString() + ')(THREE,geometry,blocks,mesh,camera,scene,renderer,gl,canvas);');
      }
      return route.fulfill({ body, contentType });
    });
    await page.goto('http://127.0.0.1/capture');
    await page.evaluate(async ({slug, side, cast}) => {
      window.roleSwap = Number(side === 'opponent');
      const { mountStudy } = await import('/src/unreal/studyPlayer.js');
      const canvas = document.querySelector('canvas');
      const video = window.clock = new EventTarget();
      video.paused = true; video.currentTime = 0;
      await mountStudy({canvas,video,slug,cast,opponentWins:Boolean(window.roleSwap),signal:new AbortController().signal});
    }, {slug,side,cast});
    await page.waitForSelector('canvas[data-setting="indoor-dojo"]');
    const rows = [];
    for (let start = 0; start < frames; start += 16) {
      const chunk = await page.evaluate(({ start, frames, fps }) => {
        const canvas = document.querySelector('canvas');
        const shots = [];
        for (let f = start; f < Math.min(frames, start+16); f++) {
          window.clock.currentTime = f / fps;
          window.clock.dispatchEvent(new Event('seeked'));
          if (+canvas.dataset.frame !== f || canvas.width !== 1280 || canvas.height !== 720) throw Error('Bad frame ' + f);
          shots.push(canvas.beltRuns());
        }
        return shots;
      }, {start, frames, fps});
      rows.push(...chunk.map(row => Buffer.from(row, 'base64')));
    }
    const table = Buffer.alloc(4*(frames+1));
    let offset = table.length;
    for (const [i, row] of rows.entries()) {
      table.writeUInt32LE(offset, 4*i);
      offset += row.length;
    }
    table.writeUInt32LE(offset, frames*4);
    assert.ok(offset > 100*frames);
    const data = gzipSync(Buffer.concat([table,...rows]), {level:9});
    const digest = createHash('sha256').update(data).digest('hex').slice(0,12);
    await writeFile(dir+'/'+name+'-'+digest+'.gz.bin', data);
    records[name] = { digest, take:assets['take-'+slug] };
    await writeFile(manifest, JSON.stringify(records,null,2)+'\n');
    console.log(name, frames, data.length);
  } finally { await page.close(); }
}
try {
  const selected = process.argv.slice(2);
  for (const {slug, takes} of pairedStudies) {
    if (selected.length && !selected.includes(slug)) continue;
    for (const take of takes) await bake(slug,take);
  }
} finally { await browser.close(); }
