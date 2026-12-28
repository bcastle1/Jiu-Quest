// Run before packing the shaved film layers. Capture each hair silhouette,
// then remove both grooms and measure the uncovered skin at the same pose.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { registerFilm } from './film_registration.mjs';

function registerCrowns(THREE, geometry, blocks, mesh, camera, scene, renderer, gl, canvas, fitShavedCrown) {
  const position = geometry.attributes.position.array;
  const fitted = position.slice(), normals = geometry.attributes.normal.array.slice();
  const tags = new Float32Array(position.length);
  let first = 0;
  for (const { name, vertices, actor } of blocks) {
    const side = actor ^ window.roleSwap;
    const hair = name.startsWith('hair-'), face = name.startsWith('face-');
    if (face) fitShavedCrown(fitted, normals, first, first + vertices);
    for (let i = first * 3; i < (first + vertices) * 3; i += 3) {
      tags[i] = hair ? 1 + side : face ? 3 + side : 0;
      tags[i+1] = face ? 1 + side : name === 'body' ? 3 + side : 0;
      tags[i+2] = fitted[i] - position[i];
    }
    first += vertices;
  }
  geometry.setAttribute('filmTag', new THREE.BufferAttribute(tags, 3));
  const shaved = { value:false };
  const material = new THREE.MeshBasicMaterial({toneMapped:false});
  material.onBeforeCompile = shader => {
    shader.uniforms.shaved = shaved;
    const varyings = 'uniform bool shaved; varying vec2 labels;\n';
    shader.vertexShader = varyings + 'attribute vec3 filmTag;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        labels = filmTag.xy;
        if (shaved) transformed.x += filmTag.z;`);
    shader.fragmentShader = varyings + shader.fragmentShader.replace('#include <opaque_fragment>', `
      if (shaved && labels.x > .5 && labels.x < 2.5) discard;
      float label = shaved ? labels.y : labels.x;
      gl_FragColor = 1. - step(vec4(.5), abs(vec4(1.,2.,3.,4.) - label));
    `);
  };
  const width = 1280, height = 720;
  const target = new THREE.WebGLRenderTarget(width, height, { samples:4 });
  const matte = new THREE.Scene();
  mesh.material = material;
  mesh.onBeforeRender = () => {};
  renderer.shadowMap.enabled = false;
  renderer.setClearColor(0, 0);
  const render = renderer.render.bind(renderer);
  // During capture only the two ID passes need to be drawn.
  renderer.render = () => {};
  const a = new Uint8Array(width*height*4), b = new Uint8Array(a.length);
  const wordsA = new Uint32Array(a.buffer), wordsB = new Uint32Array(b.buffer);
  const output = new Uint8Array(width * height * 7), view = new DataView(output.buffer);
  canvas.captureRuns = () => {
    if (mesh.parent !== matte) matte.add(mesh);
    for (const pixels of [a,b]) {
      shaved.value = pixels === b;
      renderer.setRenderTarget(target);
      render(matte, camera);
      renderer.setRenderTarget(null);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    }
    if (gl.getError()) throw Error('Film registration failed');
    // Bits 0–1 original hair, 2–3 original face, 4–5 shaved face, 6–7 limbs.
    let offset = 0;
    for (let y = 0; y < height; y++) {
      let run = -1, last = 0;
      for (let x = 0; x < width; x++) {
        const j = (height - 1 - y)*width + x;
        if (!(wordsA[j] | wordsB[j])) { last = 0; continue; }
        const i = j*4;
        const code = (a[i] > 0) | ((a[i+1] > 0) << 1) | ((a[i+2] > 0) << 2) | ((a[i+3] > 0) << 3)
          | ((b[i] >= 127) << 4) | ((b[i+1] >= 127) << 5) | ((b[i+2] >= 127) << 6) | ((b[i+3] >= 127) << 7);
        if (code && code !== last) {
          view.setUint32(offset, y*width + x, true);
          output[offset+6] = code;
          run = x;
          offset += 7;
        }
        if (code) view.setUint16(offset - 3, x - run + 1, true);
        last = code;
      }
    }
    return output.subarray(0, offset).toBase64();
  };
}

const cast = [
  'original.fringe.none.lion.08090d.0.d99b71.17151a.f8fbff.f8fbff.d99b71',
  'tuya.curly-bob.none.phoenix.8b3ffc.0.b47a52.3b251b.112a58.112a58.b47a52',
];
const dir = 'tmp/film-crowns';
await mkdir(dir, { recursive:true });
const browser = await chromium.launch({ channel:'chromium', args:['--enable-gpu', '--disable-background-networking','--mute-audio'] });
try {
  const selected = process.argv.slice(2);
  for (const { slug, takes } of pairedStudies) {
    if (selected.length && !selected.includes(slug)) continue;
    for (const take of takes) {
      const data = await registerFilm(browser, slug, take, cast, registerCrowns);
      const name = slug + '-' + take.performerSide;
      await writeFile(dir + '/' + name + '.gz', data);
      console.log(name, take.frames, data.length);
    }
  }
} finally { await browser.close(); }
