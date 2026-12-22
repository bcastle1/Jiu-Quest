// Render the stance menu images on the actual technique rig. Run after pack_stances.py.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { UNREAL_STANCES } from '../src/unreal/stances.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const server = await createServer({
  configFile: false, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, open: false },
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
  const pictures = [];
  for (const { id, stance, picture } of UNREAL_STANCES) {
    const render = await page.evaluate(async id => {
      const { renderStanceCard } = await import('/src/unreal/studyPlayer.js');
      const { studyPair } = await import('/src/unreal/studyCast.js');
      const canvas = document.createElement('canvas'), controller = new AbortController();
      try {
        await renderStanceCard(canvas,studyPair(),id,controller.signal);
        const image = document.createElement('canvas');
        image.width=480; image.height=600;
        const rgb = image.getContext('2d',{alpha:false});
        rgb.drawImage(canvas,0,0);
        let quality = .93;
        let webp = image.toDataURL('image/webp',quality);
        while (webp.length > 100 * 1024 && quality > .7) {
          quality -= .05;
          webp = image.toDataURL('image/webp',quality);
        }
        return {original:image.toDataURL(),webp};
      } finally { controller.abort(); }
    },id);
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
  await writeFile('src/unreal/stancePictures.data.js',
    '// Rendered by tools/render_stance_cards.mjs on the shared technique skeleton.\nconst pictures = ' +
    JSON.stringify(pictures,null,2) + ';\n\nexport default Object.freeze(pictures.map((picture) => Object.freeze(picture)));\n');
} finally {
  await browser?.close();
  await server.close();
}
