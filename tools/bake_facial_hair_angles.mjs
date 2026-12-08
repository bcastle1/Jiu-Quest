import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {ATHLETE_FACES} from '../src/unreal/athleteHeadOptions.js';
import {hasFeminineBody} from '../src/unreal/athleteBody.js';
import {FACIAL_HAIR_STYLES} from '../src/unreal/facialHair.js';

const root=resolve(import.meta.dirname,'..');
const server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},logLevel:'warn',
  optimizeDeps:{entries:['tools/angled_clip_head_studio.js']},
  plugins:[{name:'facial-hair-studio',configureServer(vite) {
    vite.middlewares.use('/__facial-hair',(_req,res)=>{
      res.setHeader('Content-Type','text/html');
      res.end('<script type="module" src="/tools/angled_clip_head_studio.js"></script>');
    });
  }}]});
let browser;
try {
  await server.listen();
  browser=await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage();
  page.on('pageerror',err=>console.error(err));
  await page.goto(server.resolvedUrls.local[0]+'__facial-hair');
  await page.waitForFunction(()=>typeof window.renderFacialHairSheets==='function');
  const requested = process.argv.slice(2);
  const names=ATHLETE_FACES.map(face=>face.id).filter(id=>!hasFeminineBody(id) && (!requested.length || requested.includes(id)));
  for (const name of names) {
    const sheets=await page.evaluate(([id,styles])=>window.renderFacialHairSheets(id,styles),[name,FACIAL_HAIR_STYLES.map(s=>s.id)]);
    const dir=resolve(root,'public/assets/unreal-athlete/facial-hair-angles',name);
    await mkdir(dir,{recursive:true});
    for (const [style,bytes] of Object.entries(sheets)) await writeFile(resolve(dir,style+'.webp'),Buffer.from(bytes,'base64'));
    console.log(name);
  }
} finally {
  await browser?.close();
  await server.close();
}
