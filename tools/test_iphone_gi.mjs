// Run with `node tools/test_iphone_gi.mjs` after `pnpm exec playwright install webkit`.
// Chromium doesn't reproduce WebKit's grid sizing beside the live gi preview.
import assert from 'node:assert/strict';
import { devices, webkit } from 'playwright';
import { createServer } from 'vite';
import { customizationOptions } from '../src/customizationOptions.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, esbuild: { jsx: 'automatic' },
  cacheDir: 'node_modules/.vite-iphone-gi',
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
let browser;
try {
  await server?.listen();
  browser = await webkit.launch({ executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  const page = await browser.newPage({ ...devices['iPhone 13'], reducedMotion: 'reduce' });
  await page.goto((target || server.resolvedUrls.local[0]) + '?engine=snapshot', { timeout: 120000 });
  await page.getByRole('button', { name: 'Profile', exact: true }).tap();
  const picker = page.locator('.gi-colors');
  await picker.locator('.gi-colors-athlete.is-ready').waitFor();
  // A 320px window with a 15px scrollbar leaves 305px for the page.
  for (const [width, height] of [[305, 568], [320, 568], [390, 844], [430, 932], [844, 390]]) {
    await page.setViewportSize({ width, height });
    const rankFits = await page.locator('.fighter-select .active-rank').evaluate(rank =>
      rank.clientWidth > 0 && rank.scrollWidth <= rank.clientWidth);
    assert.ok(rankFits, `The active fighter's rank fits the header at ${width}px`);
    const hair = await page.getByRole('group', { name: 'Hair color' }).evaluate(group => {
      const label = group.querySelector('span').getBoundingClientRect();
      return [...group.querySelectorAll(':scope > div > button')].map(dot => {
        const rect = dot.getBoundingClientRect();
        return rect.width >= 44 && rect.height >= 44 && rect.right <= innerWidth &&
          Math.abs(rect.y + rect.height / 2 - label.y - label.height / 2) < 1;
      });
    });
    assert.deepEqual(hair, [true, true, true, true], `Hair Color stays inline at ${width}px`);
    await picker.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    // The page itself can hide overflow even when the buttons are cut in half.
    const clipped = await picker.locator('button').evaluateAll(buttons => buttons.filter(button => {
      const r = button.getBoundingClientRect();
      const row = button.closest('.swatch-row').getBoundingClientRect();
      return r.width < 44 || r.height < 44 || r.left < row.left || r.right > row.right ||
        r.left < 0 || r.right > innerWidth || document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== button;
    }).map(button => button.getAttribute('aria-label')));
    assert.deepEqual(clipped, [], `Every gi color must fit and accept taps at ${width}px`);
    for (const garment of ['Gi Jacket', 'Gi Pants']) {
      for (const color of customizationOptions.giColors) {
        const choice = picker.getByRole('button', { name: `${garment}: ${color}`, exact: true });
        await choice.tap();
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
      }
    }
    console.log(`WebKit ${width} × ${height} passed for jacket and pants`);
  }
} finally {
  await browser?.close();
  await server?.close();
}
