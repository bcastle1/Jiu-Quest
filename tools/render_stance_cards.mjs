// Render the stance menu images on the actual technique rig. Run after pack_stances.py.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import { BELTS } from '../src/data/curriculum.js';
import { MAX_STRIPES } from '../src/beltProgress.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const server = await createServer({
  configFile: false, logLevel: 'error', cacheDir: 'node_modules/.vite-stance-cards',
  optimizeDeps: { noDiscovery: true, include: ['three'] },
  server: { host: '127.0.0.1', port: 0, open: false, watch: null, hmr: false },
  plugins: [{
    name: 'standing-card-stage',
    configureServer(server) {
      server.middlewares.use('/__card', (req,res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><html><body></body></html>');
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.goto(new URL('/__card',server.resolvedUrls.local[0]).href);
  const pictures = [], regions = {};
  const ranksOnly = process.argv.includes('--ranks-only');
  await mkdir('src/assets/stance-ranks', { recursive: true });
  for (const { id, stance, picture } of UNREAL_STANCES) {
    const render = await page.evaluate(async ({id, belts, max}) => {
      const { renderStanceCard } = await import('/src/unreal/studyPlayer.js');
      const { studyLook } = await import('/src/unreal/studyCast.js');
      const image = document.createElement('canvas');
      image.width=480; image.height=600;
      const rgb = image.getContext('2d',{alpha:false,willReadFrequently:true});
      async function pose(belt, stripes) {
        const canvas = document.createElement('canvas'), controller = new AbortController();
        try {
          const look = studyLook(null, 'fighter', { belt, stripes });
          await renderStanceCard(canvas, [look], id, controller.signal);
          rgb.drawImage(canvas,0,0);
          return rgb.getImageData(0,0,image.width,image.height);
        } finally { controller.abort(); }
      }
      // The original card is the black belt with an empty rank panel. Compare
      // renders in this same camera so hands, sleeves and legs occlude the
      // belt and each stripe exactly as they do in the real player.
      const base = await pose('black', 0);
      const original = image.toDataURL();
      let quality = .93, webp = image.toDataURL('image/webp',quality);
      while (webp.length > 100 * 1024 && quality > .7) {
        quality -= .05;
        webp = image.toDataURL('image/webp',quality);
      }
      const layers = [];
      let left=image.width, top=image.height, right=0, bottom=0;
      for (const belt of belts) for (let stripes=0; stripes<=max; stripes++) {
        const frame = await pose(belt, stripes);
        const a=frame.data, b=base.data;
        for (let i=0; i<a.length; i+=4) {
          if (Math.max(Math.abs(a[i]-b[i]), Math.abs(a[i+1]-b[i+1]), Math.abs(a[i+2]-b[i+2])) < 3) {
            a[i+3] = 0;
            continue;
          }
          // Bound the crop by the cloth (zero-stripe passes) and bright tape.
          // Tape geometry can also cast a distant shadow on the mat.
          if (stripes && a[i]-b[i] < 40) continue;
          const x=(i/4)%image.width, y=Math.floor(i/4/image.width);
          left=Math.min(left,x); right=Math.max(right,x);
          top=Math.min(top,y); bottom=Math.max(bottom,y);
        }
        layers.push(frame);
      }
      left-=6; top-=6;
      const w=right-left+7, h=bottom-top+7;
      if (w<=4 || h<=4 || w>200 || h>180) throw Error('Unexpected rank bounds for '+id+' '+[left,top,w,h]);
      const sheet = document.createElement('canvas');
      sheet.width=w*(max+1); sheet.height=h*belts.length;
      const ctx=sheet.getContext('2d');
      layers.forEach((frame,i) => ctx.putImageData(frame, i%(max+1)*w-left, Math.floor(i/(max+1))*h-top, left,top,w,h));
      return { original, webp, ranks:sheet.toDataURL(), region:[left,top,w,h] };
    }, {id, belts:BELTS, max:MAX_STRIPES});
    const ranks = Buffer.from(render.ranks.split(',')[1], 'base64');
    regions[id] = render.region;
    await writeFile('src/assets/stance-ranks/'+id+'.png',ranks);
    console.log(id,'rank layers',render.region,ranks.length,'bytes');
    if (ranksOnly) continue;
    const encoded = Buffer.from(render.webp.split(',')[1], 'base64');
    // Chromium may add a VP8X color profile. These opaque sRGB cards use
    // the same simple VP8 container as the rest of the stance catalogue.
    let chunk = 12;
    while (chunk + 8 <= encoded.length && encoded.toString('ascii',chunk,chunk+4) !== 'VP8 ') {
      const size = encoded.readUInt32LE(chunk+4);
      chunk += 8 + size + (size & 1);
    }
    const n = encoded.readUInt32LE(chunk+4);
    const bytes = Buffer.concat([encoded.subarray(0,12),encoded.subarray(chunk,chunk+8+n+(n&1))]);
    bytes.writeUInt32LE(bytes.length-8,4);
    if (bytes.toString('ascii',8,16) !== 'WEBPVP8 ' || bytes.length >= 90 * 1024) throw new Error('Invalid card ' + id + ' ' + bytes.length + ' ' + bytes.toString('ascii',8,16));
    await writeFile('public' + picture,bytes);
    pictures.push({ stance, src: picture, width:480, height:600, bytes:bytes.length, sha256:hash(bytes),
      sourceSha256:hash(Buffer.from(render.original.split(',')[1],'base64')) });
    console.log(id,bytes.length);
  }
  await writeFile('src/assets/stance-ranks/regions.json', JSON.stringify(regions,null,2)+'\n');
  if (!ranksOnly) await writeFile('src/unreal/stancePictures.data.js',
    '// Rendered by tools/render_stance_cards.mjs on the shared technique skeleton.\nconst pictures = ' +
    JSON.stringify(pictures,null,2) + ';\n\nexport default Object.freeze(pictures.map((picture) => Object.freeze(picture)));\n');
} finally {
  await browser?.close();
  await server.close();
}
