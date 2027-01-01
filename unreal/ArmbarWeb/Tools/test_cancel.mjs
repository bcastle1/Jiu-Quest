// Exercise the real isolated viewer and service worker. Holding the response
// bodies open lets us verify cancellation at the server, beyond the UI.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import inventory from '../pages.json' with { type: 'json' };

const pending = new Set();
const transfers = [];
let hold = 'module';
let resumeModule;
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/') {
    res.setHeader('Content-Type', 'text/html');
    return res.end('<a target="_blank" rel="noopener" href="/armbar/?technique=hip-toss">Full 3D</a>');
  }
  const file = pathname === '/armbar/' ? 'index.html' : pathname.slice('/armbar/'.length);
  if (!pathname.startsWith('/armbar/') || !Object.hasOwn(inventory, file)) return res.writeHead(404).end();
  const types = { js: 'text/javascript', html: 'text/html', json: 'application/json' };
  res.setHeader('Content-Type', types[file.split('.').pop()] || 'application/octet-stream');
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = Number(range?.[1] || 0);
  const end = Math.min(Number(range?.[2] || Infinity), inventory[file].bytes - 1);
  if (range) {
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${inventory[file].bytes}`);
  }
  res.setHeader('Content-Length', end - start + 1);
  if (req.method === 'HEAD') return res.end();
  const source = createReadStream(new URL('../../../public/armbar/' + file, import.meta.url), { start, end });
  if (!hold || inventory[file].bytes < 1e7 || (hold === 'data' && file.endsWith('.gz.bin'))) return source.pipe(res);
  transfers.push({ file, range: Boolean(range) });
  pending.add(res);
  if (file.endsWith('.gz.bin')) {
    // Stop twice to check that the bar follows compressed bytes, not time.
    resumeModule = () => source.resume();
    source.on('data', chunk => {
      res.write(chunk);
      if (source.bytesRead === 65536 || source.bytesRead >= 12 * 1024 * 1024) source.pause();
    });
  } else source.once('data', chunk => { source.destroy(); res.write(chunk); });
  res.on('close', () => { source.destroy(); pending.delete(res); });
});

async function until(check, message) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(50);
  }
  assert.fail(message);
}

const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-gpu'] });
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const home = 'http://127.0.0.1:' + server.address().port + '/';
  const context = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });
  const errors = [];
  context.on('weberror', e => errors.push(e.error().message));
  const parent = await context.newPage();
  await parent.goto(home);
  for (const viewport of [{ width: 375, height: 740 }, { width: 740, height: 375 }]) {
    const opened = context.waitForEvent('page');
    await parent.getByRole('link').tap();
    const page = await opened;
    await page.setViewportSize(viewport);
    if (hold === 'module') await until(() => pending.size > 0, 'A large download should be in progress');
    else await until(() => transfers.some(t => t.range), 'A worker should be loading a range of the content file');
    const cancel = page.getByRole('button', { name: 'Cancel download' });
    const meter = page.getByRole('progressbar', { name: '3D animation download' });
    await meter.waitFor();
    await page.waitForFunction(() => document.getElementById('download-meter').value > 0);
    if (hold === 'module') {
      const initial = await meter.evaluate(el => el.value);
      assert.ok(initial < 0.01);
      assert.ok(await cancel.isVisible());
      resumeModule();
      await page.waitForFunction(() => document.getElementById('download-meter').value > 0.11);
      assert.ok(await meter.evaluate(el => el.value < 0.13), '12 MiB of compressed data');
    }
    const fraction = await meter.evaluate(el => el.value);
    assert.ok(fraction > 0 && fraction < 1);
    assert.equal(await page.locator('#download-percent').textContent(), Math.floor(fraction * 100) + '%');
    assert.match(await page.locator('#download-amount').textContent(), /[\d.]+ MB downloaded/);
    assert.ok(parseFloat(await page.locator('#download-left').textContent()) > 0);
    const bar = await meter.boundingBox();
    assert.ok(bar.height > 0 && bar.y >= 0 && bar.y + bar.height <= viewport.height);
    const box = await cancel.boundingBox();
    assert.ok(box.height >= 44 && box.y >= 0 && box.y + box.height <= viewport.height);
    if (process.env.JIUQUEST_BROWSER_ARTIFACTS) {
      await page.screenshot({ path: process.env.JIUQUEST_BROWSER_ARTIFACTS + '/full-' + hold + '.png' });
    }
    const started = transfers.length;
    await cancel.tap();
    await until(() => page.isClosed(), 'Cancel should close the new tab');
    await until(() => pending.size === 0, 'The service worker should abort every pending transfer');
    await delay(500);
    assert.equal(transfers.length, started, 'A canceled load should never retry by itself');
    assert.equal(parent.url(), home);
    console.log('Canceled', viewport, 'and verified closed connections');
    hold = 'data';
  }
  hold = null;
  const opened = context.waitForEvent('page');
  await parent.getByRole('link').tap();
  const viewer = await opened;
  const close = viewer.getByRole('button', { name: 'Close 3D' });
  await close.waitFor({ timeout: 60000 });
  assert.equal(await viewer.locator('body').getAttribute('data-cover'), 'lifted');
  assert.equal(await viewer.locator('#download-meter').evaluate(el => el.value), 1);
  assert.equal(await viewer.locator('#download-left').textContent(), '0.0 MB left');
  await close.tap();
  await until(() => viewer.isClosed(), 'Close 3D should dismiss the running viewer');
  assert.deepEqual(errors, []);
  console.log('Reopened and closed the running 3D animation');
} finally {
  server.close();
  server.closeAllConnections();
  await browser.close();
}
