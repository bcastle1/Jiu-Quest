import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

// These films were updated in the browser dojo. Other published scenes were
// captured on the native Unreal mat and need the native replacement footage.
export const dojoSlugs = new Set([
  'americana-armlock', 'double-ankle-sweep', 'elevator-sweep', 'guillotine-choke', 'guillotine-defense',
  'headlock-escape-2', 'rear-naked-choke', 'rear-takedown', 'trap-roll-punch-block', 'triangle-choke',
]);

export async function withFilmStage(browser, slug, { performerSide:side, width, height }, cast, register, capture) {
  const page = await browser.newPage({ viewport:{ width, height } });
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/capture') return route.fulfill({ contentType:'text/html', body:
        '<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><style>canvas{width:1280px;height:720px}</style><canvas></canvas>' });
      if (!/^\/(src\/unreal|node_modules\/three\/build|unreal\/ArmbarWeb\/Source\/ArmbarWeb|assets)\/[.\-a-zA-Z0-9/]+$/.test(path)) return route.abort();
      let body = await readFile(path.startsWith('/assets/') ? 'public'+path : path.slice(1));
      const contentType = path.endsWith('.json') ? 'application/json' : path.endsWith('.bin') ? 'application/octet-stream' : path.endsWith('.webp') ? 'image/webp' : 'application/javascript';
      if (path.endsWith('.inl')) body = 'export default ' + JSON.stringify(body.toString());
      if (register && path.endsWith('/studyPlayer.js')) {
        const source = body.toString();
        const hook = 'shadeNecks(mesh, blocks, skeleton);';
        assert.ok(source.includes(hook));
        body = source.replace(hook, hook + '\n(' + register.toString() + ')(THREE,geometry,blocks,mesh,camera,scene,renderer,gl,canvas,fitShavedCrown);');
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
    return await capture(page);
  } finally { await page.close(); }
}

// Register visible fragments with the exact camera, pose, contact adjustments
// and depth order of the paired player. The returned table is indexed by the
// video's frame number, including when playing the opposing assignment.
export async function registerFilm(browser, slug, take, cast, register) {
  const { frames, fps } = take;
  return withFilmStage(browser, slug, take, cast, register, async page => {
    const rows = [];
    for (let start = 0; start < frames; start += 16) {
      const chunk = await page.evaluate(({ start, frames, fps }) => {
        const canvas = document.querySelector('canvas');
        const shots = [];
        for (let f = start; f < Math.min(frames, start+16); f++) {
          window.clock.currentTime = f / fps;
          window.clock.dispatchEvent(new Event('seeked'));
          if (+canvas.dataset.frame !== f || canvas.width !== 1280 || canvas.height !== 720) throw Error('Bad frame ' + f);
          shots.push(canvas.captureRuns());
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
    return gzipSync(Buffer.concat([table,...rows]), {level:9});
  });
}
