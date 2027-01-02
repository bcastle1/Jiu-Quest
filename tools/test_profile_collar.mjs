// Check the production layers before the background obscures alpha defects.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-profile-collar', logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: ['three', 'react', 'react/jsx-dev-runtime', 'react/jsx-runtime'] },
  esbuild: { jsx: 'automatic' },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  const page = await browser.newPage();
  await page.route('**/collar.html', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  await page.goto(server.resolvedUrls.local[0] + 'collar.html');
  const result = await page.evaluate(async () => {
    const { profileStudio } = await import('/src/unreal/profileStudio.js');
    const { studioLook } = await import('/src/unreal/profileTake.js');
    const { athleteHeadPicture } = await import('/src/unreal/athleteHeads.js');
    const { frontArtwork } = await import('/src/components/FrontAppearance.jsx');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 368;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const alpha = (x, y, width, height) => ctx.getImageData(x, y, width, height).data.filter((_, i) => i % 4 === 3);
    async function frame(athleteFace, pitch, angle) {
      const fighter = { look: 'unreal', athleteFace, giTop: '#f8fbff', giPants: '#112a58', emblem: 'none' };
      const shot = { angle, pitch, name: pitch + '-' + String(angle).padStart(3, '0') };
      const look = studioLook(fighter, { belt: 'black', stripes: 1 });
      const pic = athleteHeadPicture(fighter);
      const studio = await profileStudio(fighter, look, frontArtwork(fighter, pic).load,
        new AbortController().signal, pic.hair?.url);
      const plate = studio.compose(await studio.load(shot.name), shot);
      ctx.clearRect(0, 0, 368, 368);
      studio.drawHead(ctx, shot, 1440);
      ctx.drawImage(plate, (368 - plate.width) / 2, 0);
    }
    await frame('aoi', 30, 315);
    const top = Math.max(...alpha(0, 0, 368, 4));
    await frame('aoi', 0, 90);
    const strand = Math.max(...alpha(226, 192, 15, 10));
    const air = Math.max(...alpha(204, 217, 10, 8));
    await frame('aoi', 0, 270);
    const reverseAir = Math.max(...alpha(109, 215, 12, 8));
    await frame('bruce', 30, 45);
    const left = Math.min(...alpha(87, 272, 16, 10));
    await frame('dean', 30, 300);
    const right = Math.min(...alpha(242, 263, 18, 12));
    return { top, strand, air, reverseAir, left, right };
  });
  console.log(result);
  assert.ok(result.top < 40, 'Topknot must clear the frame');
  assert.ok(result.strand > 80, 'Keep the loose strand below the back of the bun');
  assert.ok(result.air < 40 && result.reverseAir < 40, 'Preserve air between hair and shoulders on both sides');
  assert.ok(result.left >= 128 && result.right >= 128, 'The background must not show through the collar');
} finally {
  await browser?.close();
  await server.close();
}
