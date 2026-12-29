// Disposable guest-only proof. Run node tools/test_promotion_match.mjs, or set
// JIUQUEST_PREVIEW_URL=https://jiuquest.com/ to exercise the published app.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, promotionPaths } from '../src/data/curriculum.js';
import { defaultNpcs } from '../src/storage.js';
import { checkBeltTip } from './check_belt_badge.mjs';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-promotion-proof', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const hip = allMoves.find(move => move.id === 'hip-toss');
const finish = allMoves.find(move => move.id === 'straight-armlock-mount');
const challenge = /beat a blue belt or higher to earn your blue belt/i;
const player = { id: 'promotion-proof', name: 'Casey', look: 'unreal', athleteFace: 'dean', giTop: '#b61f2b', giPants: '#b61f2b' };
const ordinaryBlue = defaultNpcs.find(npc => npc.belt === 'blue');
const ordinaryWhite = defaultNpcs.find(npc => npc.belt === 'white');
const higher = { ...ordinaryBlue, id: 'proof-purple', belt: 'purple', name: 'Purple Opponent', difficulty: 72 };
const npcs = [ordinaryWhite, ordinaryBlue, higher];
let browser;

async function run(mobile, opponent) {
  const address = new URL(target || server.resolvedUrls.local[0]);
  const label = (mobile ? 'mobile' : 'desktop') + '-' + opponent.belt;
  const progress = Object.fromEntries(promotionPaths.blue.map(id => [id, id === hip.id ? 4 : id === finish.id ? 50 : 5]));
  // The phone fighter also trained the next path early. Winning Blue reveals four new stripes.
  if (mobile) for (const id of promotionPaths.purple) progress[id] = 5;
  const page = await browser.newPage({
    serviceWorkers: 'block', viewport: mobile ? {width:390,height:844} : {width:1440,height:900},
    reducedMotion:'reduce', isMobile:mobile, hasTouch:mobile,
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(25000);
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    // No network writes, player accounts, telemetry or third-party media.
    if (req.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 1, availability: {} } });
    if (url.origin !== address.origin || /\.(mp3|m4a|wav|ogg|aac|opus|jqm|flac)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(save => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(save));
    localStorage.setItem('jiuquest:announcer','off');
    // Capture the two phrases without using a real voice or sending the name off-device.
    window.promotionCalls = [];
    Object.defineProperty(window,'SpeechSynthesisUtterance',{value:class { constructor(text) { this.text=text; } }});
    Object.defineProperty(window,'speechSynthesis',{value:{
      getVoices:()=>[{default:true,localService:true,lang:'en-US'}],
      speak(line) {
        window.promotionCalls.push(line.text);
        line.onstart?.();
        queueMicrotask(()=>line.onend?.());
      },
      cancel() {},
    }});
  }, {selectedFighterId:player.id, gusStarterApplied:true, fighters:[{...player,progress}], npcs,
    adminSettings:{algorithm:{npcVariance:0},music:{enabled:false}}});
  const press = el => mobile ? el.tap() : el.click();
  const button = name => page.getByRole('button',{name,exact:true});
  const go = name => press(page.getByRole('navigation',{name:'Main'}).getByRole('button',{name,exact:true}));
  const text = async el => (await el.innerText()).replace(/\s+/g,' ').trim();
  const modal = page.locator('[role="dialog"].rank-celebration');
  const home = page.locator('.rank-card');
  const saved = () => page.evaluate(id=>JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f=>f.id===id),player.id);
  const snapshot = async (tag,el) => {
    console.log(label,tag,await text(el));
    if (process.env.JIUQUEST_BROWSER_ARTIFACTS) await el.screenshot({path:process.env.JIUQUEST_BROWSER_ARTIFACTS+'/promotion-'+label+'-'+tag+'.png'});
  };
  async function rank(container,expected,count) {
    const badge=container.locator('.belt-rank[role="img"]');
    await badge.waitFor();
    assert.equal(await badge.getAttribute('aria-label'),expected+' Belt, '+ count +' stripes');
    const bar=badge.locator('.belt-rank-bar');
    await bar.waitFor({state:'visible'});
    await checkBeltTip(bar);
    assert.equal(await bar.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(17, 20, 26)');
    assert.equal(await bar.locator('b').count(),count);
  }
  async function portrait(container,count) {
    const belt=container.locator('.unreal-athlete.is-ready [data-layer="belt"]');
    await belt.waitFor({state:'visible'});
    const markings=await belt.evaluate(async el=>{
      const image=new Image();
      image.src=getComputedStyle(el).backgroundImage.match(/url\("(data:image\/svg\+xml,[^"]+)"\)/)[1];
      await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=900;
      canvas.height=1760;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(image,0,0,900,1760);
      const pixel=(x,y)=>[...ctx.getImageData(x,y,1,1).data];
      return {
        // Cloth used to peek through along both edges and the curved hem.
        edges:[[437,937],[450,978],[463,970],[481,956],[492,946]].map(([x,y])=>pixel(x,y)),
        slots:Array.from({length:4},(_,i)=>pixel(455+i*3,884+i*19)),
      };
    });
    const black=[17,20,26,255], ivory=[247,243,233,255];
    assert.deepEqual(markings.edges,Array(5).fill(black));
    assert.deepEqual(markings.slots,Array.from({length:4},(_,i)=>i<count?ivory:black));
  }
  async function order(move) {
    const cards=page.getByRole('list',{name:move.name+' step order'}).getByRole('listitem');
    await cards.first().waitFor();
    for (const [to,step] of move.steps.entries()) {
      const at=(await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(at>=to,step);
      for(let i=at;i>to;i--) await press(cards.nth(i).getByRole('button',{name:/^Move step \d+ up/}));
    }
    assert.deepEqual(await cards.locator('> p').allTextContents(),move.steps);
  }
  async function breakdown(trigger, npc, lines, total, earned = false) {
    await press(trigger);
    const dialog = page.locator('dialog.arena-points-dialog[open]')
      .and(page.getByRole('dialog', { name: 'Win breakdown', exact: true }));
    await dialog.waitFor();
    const details = await text(dialog);
    for (const item of [npc.name, 'Difficulty ' + npc.difficulty, 'Easy']) assert.ok(details.includes(item), details);
    assert.equal(await dialog.locator('[data-factor]').count(), Object.keys(lines).length);
    for (const [key, [count, rate]] of Object.entries(lines)) {
      const line = dialog.locator('[data-factor="' + key + '"]');
      assert.equal(await text(line.locator('.score-math')), count + ' × ' + rate);
      assert.equal(await text(line.locator('.score-value')), '+' + count * rate);
    }
    assert.match(await dialog.locator('.score-total').textContent(), earned ? /Points earned/ : /Projected total/);
    assert.equal((await text(dialog.locator('.score-total strong'))).match(/\+[\d,]+/)?.[0], total);
    assert.ok(await dialog.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
        && el.scrollWidth <= el.clientWidth;
    }), label + ' promotion breakdown fits');
    await press(dialog.getByRole('button', { name: 'Close points breakdown' }));
    await dialog.waitFor({ state: 'hidden' });
  }
  async function win(npc, promotes = false) {
    await go('Arena');
    const choose=page.getByLabel('Choose opponent');
    await choose.selectOption(npc.id);
    assert.match(await text(choose.locator('option:checked')),new RegExp(npc.belt+' belt','i'));
    const lines = { match: [1, 20], win: [1, 5], mode: [1, 0], rival: [npc.difficulty - 20, 1] };
    if (promotes) lines.belt = [1, 500];
    if (promotes && mobile) lines.stripe = [4, 100];
    const total = Object.values(lines).reduce((sum, [count, rate]) => sum + count * rate, 0);
    const projected = '+' + total.toLocaleString('en-US');
    const preview = page.locator('.arena-win-points');
    assert.equal(await preview.textContent(), projected);
    await breakdown(preview, npc, lines, projected);
    await page.getByLabel('Your starting position').selectOption('mount-top');
    await press(button('Position Start'));
    await press(page.locator('.combat-moves button:enabled[data-move-id="'+finish.id+'"]'));
    await order(finish);
    await press(button('Submit sequence'));
    const result=page.locator('.arena-outcome[data-finished="true"]');
    await result.waitFor();
    const earned = result.locator('.arena-earned-points');
    assert.equal(await earned.textContent(),projected+' leaderboard points earned');
    assert.match(await text(result.locator('> span')),/^Casey wins by submission with Straight Arm Lock/i);
    if (promotes) await celebration('Blue',0);
    await modal.waitFor({state:'detached'});
    await breakdown(earned, npc, lines, projected, true);
    console.log(label,'won against '+npc.belt);
  }
  async function celebration(belt,stripes) {
    await modal.waitFor();
    await modal.locator('.arena-victory[data-state="held"] .victory-cast canvas[data-ready="true"]').waitFor();
    const greeting=`Congratulations, ${player.name}!`;
    const award=stripes===4 ? `You’ve earned your fourth stripe on your ${belt} Belt!` : `You’ve earned your ${belt} Belt!`;
    const title=greeting+' '+award;
    const instruction='Beat a Blue Belt or higher to earn your Blue Belt.';
    assert.equal(await modal.locator('h2').textContent(),title);
    assert.deepEqual(await modal.locator('.rank-challenge').allTextContents(),stripes===4?[instruction]:[]);
    await rank(modal,belt,stripes);
    assert.ok(await modal.evaluate(el => { const b=el.getBoundingClientRect(); return b.left>=-1 && b.top>=-1 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1; }), 'dialog fits');
    await snapshot(stripes===4?'challenge':'award',modal);
    if (mobile) {
      const portrait = page.viewportSize();
      for (const [width,height] of [[480,320],[568,320],[844,390]]) {
        await page.setViewportSize({width,height});
        assert.ok(await modal.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          const actor = el.querySelector('.victory-cast > canvas').getBoundingClientRect();
          const badge = el.querySelector('.belt-wrap').getBoundingClientRect();
          return actor.top >= bounds.top && actor.bottom <= bounds.bottom
            && badge.top >= bounds.top && badge.bottom <= bounds.bottom;
        }), 'Both belts fit the landscape promotion at '+width+'×'+height);
        await snapshot((stripes===4?'challenge':'award')+'-'+width,modal);
      }
      await page.setViewportSize(portrait);
    }
    assert.deepEqual(await page.evaluate(()=>window.promotionCalls),[],'The muted announcer stays silent');
    if(belt==='Blue') {
      const speaker=modal.getByRole('button',{name:'Promotion announcer',exact:true});
      await press(speaker);
      await page.waitForFunction(()=>window.promotionCalls.length>=2);
      assert.deepEqual(await page.evaluate(()=>window.promotionCalls),[greeting,award]);
      await press(modal.getByRole('button',{name:'Replay celebration',exact:true}));
      await page.waitForFunction(()=>window.promotionCalls.length>=4);
      assert.deepEqual(await page.evaluate(()=>window.promotionCalls),[greeting,award,greeting,award]);
      assert.deepEqual(await modal.locator('h2, .rank-challenge').allTextContents(),[title]);
      await press(speaker);
      assert.equal(await speaker.getAttribute('aria-pressed'),'false');
    }
    await press(modal.getByRole('button',{name:'Continue',exact:true}));
    if (mobile && belt === 'Blue') {
      await modal.locator('h2').filter({hasText:'fourth stripe on your Blue Belt'}).waitFor();
      await rank(modal,'Blue',4);
      await press(modal.getByRole('button',{name:'Continue',exact:true}));
    }
    await modal.waitFor({state:'detached'});
  }
  async function reload(belt,stripes,wins) {
    await page.reload({waitUntil:'domcontentloaded'});
    await rank(home,belt,stripes);
    await portrait(page.locator('.hero-athlete'),stripes);
    assert.equal(await modal.count(),0,'no celebration on reload');
    const f=await saved();
    assert.equal(f.wins,wins);
    assert.equal(f.matches,wins);
    if(stripes===4 || belt==='Blue') assert.equal(f.earnedBelt, belt.toLowerCase());
    for(const [id,reps] of Object.entries(progress)) assert.equal(f.progress[id],id===hip.id && stripes!==3 ? 5 : reps,id);
    if(stripes===4 && belt==='White') assert.match(await text(home),challenge);
    await snapshot('saved-'+wins+'-'+stripes,home);
  }
  try {
    await page.goto(address.href,{waitUntil:'domcontentloaded'});
    await rank(home,'White',3);
    await snapshot('before',home);
    let wins=0;
    if (!mobile) {
      // A victory before completing the path is not a promotion.
      await win(ordinaryBlue);
      await go('Overview');
      await rank(home,'White',3);
      await reload('White',3,++wins);
    }
    await go('Training');
    await press(page.locator('.move-row').filter({has:page.getByText(hip.name,{exact:true})}));
    await page.locator('.technique-head').getByText('4/50',{exact:true}).waitFor();
    await order(hip);
    await press(button('Perform Technique'));
    await celebration('White',4);
    await go('Insights');
    const hero=page.locator('.progress-hero');
    await rank(hero,'White',4);
    await portrait(hero,4);
    assert.match(await text(hero),challenge);
    await reload('White',4,wins);
    if(!mobile) {
      await win(ordinaryWhite);
      await go('Overview');
      await rank(home,'White',4);
      await reload('White',4,++wins);
    }
    await win(opponent,true);
    await go('Overview');
    await rank(home,'Blue',mobile ? 4 : 0);
    await reload('Blue',mobile ? 4 : 0,++wins);
    assert.deepEqual(errors,[]);
    console.log('PASS',address.origin,label,'earnedBelt=blue, wins='+wins);
  } catch(error) {
    const observation=await Promise.all([home,modal,page.locator('.arena-outcome')].map(async node=>await node.count()?await text(node):''));
    console.error('Failed at',label,observation,errors);
    throw error;
  } finally {
    await page.close();
  }
}
try {
  await server?.listen();
  browser=await chromium.launch({channel:process.env.JIUQUEST_BROWSER_CHANNEL, executablePath:process.env.JIUQUEST_BROWSER_EXECUTABLE, args:['--enable-unsafe-swiftshader','--mute-audio']});
  await run(false,ordinaryBlue);
  await run(true,higher);
} finally {
  await browser?.close();
  await server?.close();
}
