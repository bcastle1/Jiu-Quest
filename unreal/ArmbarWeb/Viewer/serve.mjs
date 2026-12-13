import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { brotliCompressSync, constants } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, extname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const routes = new Map([
  ['/', resolve(here, 'index.html')],
  ['/viewer.js', resolve(here, 'viewer.js')],
  ['/studio.css', resolve(here, 'studio.css')],
  ['/armbar.glb', resolve(here, '../Local/armbar.glb')],
  ['/monogram.svg', resolve(root, 'src/assets/monogram.svg')],
]);
for (const path of ['build/three.module.min.js', 'build/three.core.min.js', 'examples/jsm/loaders/GLTFLoader.js',
  'examples/jsm/controls/OrbitControls.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/utils/SkeletonUtils.js']) {
  routes.set('/three/' + path, resolve(root, 'node_modules/three/' + path));
}
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.glb':'model/gltf-binary', '.svg':'image/svg+xml' };
const port = Number(process.env.JQ_PREVIEW_PORT || 8760);
// Precompress before listening so compression work does not affect the timed run.
const files = new Map();
for (const path of routes.values()) {
  const raw = await readFile(path);
  const br = brotliCompressSync(raw, {params:{[constants.BROTLI_PARAM_QUALITY]:11}});
  files.set(path,{raw,br});
}
routes.set('/compare',resolve(here,'../Local/Armbar comparison.html'));
createServer(async (req, res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('X-Content-Type-Options','nosniff');
  const path = routes.get(req.url.split('?')[0]);
  if (!path || !['GET','HEAD'].includes(req.method) || !['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)) {
    res.writeHead(404).end(); return;
  }
  try {
    const file = files.get(path);
    const compress = file && /(?:^|,\s*)br(?:,|$)/i.test(req.headers['accept-encoding'] || '');
    const bytes = compress ? file.br : file?.raw || await readFile(path);
    if (extname(path)==='.html') {
      const html = (file?.raw || bytes).toString('utf8').replace(/\r\n?/g,'\n');
      const hash = block => block ? "'sha256-"+createHash('sha256').update(block).digest('base64')+"'" : '';
      const style = hash(html.match(/<style>([\s\S]+?)<\/style>/)?.[1]);
      const script = hash(html.match(/<script(?: type="importmap")?>([\s\S]+?)<\/script>/)?.[1]);
      res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob: data:; connect-src 'self' blob:; style-src 'self' "+style+"; script-src 'self' "+script+"; frame-ancestors 'none'");
    }
    if (compress) res.setHeader('Content-Encoding','br');
    res.setHeader('Vary','Accept-Encoding');
    res.writeHead(200, { 'Content-Type':mime[extname(path)], 'Content-Length':bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch { res.writeHead(500).end('Preview file unavailable'); }
}).listen(port, '127.0.0.1', () => console.log('JiuQuest local reference http://127.0.0.1:' + port));
