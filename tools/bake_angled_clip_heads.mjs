import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const models = join(root, 'public/assets/unreal-athlete/animated-heads');
const registered = JSON.parse(await readFile(join(root, 'src/unreal/athleteFaceAngles.json'))).faces;
const arguments_ = process.argv.slice(2);
const nativeDir = arguments_[0];
const out = arguments_[1];
const names = arguments_.slice(2);
if (!nativeDir || !out || !names.length || names.some(name => !registered[name])) {
  throw new Error('Usage: node tools/bake_angled_clip_heads.mjs <native-mesh-dir> <output-dir> <face> [...]');
}

// Only the poses seen in the two films need to be resident in the browser.
const poses = [];
for (const role of ['fighter', 'opponent']) {
  const track = JSON.parse(await readFile(join(root, 'src/unreal/clipFaceTracks', 'film-' + role + '.json')));
  track.pitch.forEach((pitch, frame) => {
    if (Math.abs(pitch) < 14) return;
    const yaw = track.poses[frame][5];
    if (poses.every(other => Math.hypot(yaw-other.yaw, pitch-other.pitch) > 3.5)) {
      poses.push({ yaw: Math.round(yaw*10)/10, pitch: Math.round(pitch*10)/10 });
    }
  });
}
await mkdir(out, { recursive: true });
const serve = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    res.setHeader('content-type','text/html');
    res.end('<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><script type="module" src="/bake.js"></script>');
    return;
  }
  let file;
  let mime = 'text/javascript';
  if (url.pathname === '/bake.js') {
    file = join(root,'tools/angled_clip_head_studio.js');
  } else if (url.pathname.startsWith('/three/') && !url.pathname.includes('..')) {
    file = join(root,'node_modules/three',url.pathname.slice(7));
  } else if (url.pathname.startsWith('/model/') && names.includes(url.pathname.slice(7))) {
    file = join(models, url.pathname.slice(7) + '.glb');
    mime = 'model/gltf-binary';
  } else {
    res.writeHead(404).end();
    return;
  }
  try {
    res.setHeader('content-type',mime);
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolveListen => serve.listen(0,'127.0.0.1',resolveListen));
let browser;
try {
  browser = await chromium.launch({ args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? {executablePath:process.env.JIUQUEST_BROWSER_EXECUTABLE} : {}) });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error));
  await page.goto('http://127.0.0.1:' + serve.address().port);
  await page.waitForFunction(() => typeof window.renderHeadSheet === 'function');
  for (const face of names) {
    const native = JSON.parse(await readFile(join(nativeDir,face+'.json')));
    const [from,count]=native.groups.skin;
    const indices = [...new Set(native.faces.slice(from,from+count).flat())];
    const skin = indices.map(i => native.vertices[i]);
    const result = await page.evaluate(async args => window.renderHeadSheet(args), { face, poses, skin, landmarks:registered[face].landmarks3d });
    const model = await readFile(join(models,face+'.glb'));
    result.layout.modelSha256 = createHash('sha256').update(model).digest('hex');
    const bytes = Buffer.from(result.image.slice(result.image.indexOf(',')+1),'base64');
    await writeFile(join(out,face+'.webp'),bytes);
    await writeFile(join(out,face+'.json'),JSON.stringify(result.layout)+'\n');
    console.log(face + ' ' + poses.length + ' views, ' + bytes.length + ' bytes');
  }
} finally {
  await browser?.close();
  await new Promise(close => serve.close(close));
}
