import profileTiles from './greetingNapeGuide.json' with { type: 'json' };

const profileMasks = new WeakMap();
const profileAtlas = new URL('./greetingNapeGuide.png', import.meta.url).href;
let decodedAtlas;

export function greetingNape(shot, actor) {
  if (shot.moveId !== 'match_greeting') return null;
  // In the front camera's paired portrait the lead faces away and the other
  // fighter faces us. Profile views expose only part of the back of the neck.
  if (actor.camera === 'front') return actor.sourceRole === 'lead' ? 'rear' : null;
  return profileTiles[shot.sourceFrame]?.[actor.role] ?? null;
}

async function profileMask(tile, helpers) {
  if (!decodedAtlas) {
    decodedAtlas = helpers.loadImage(profileAtlas);
    decodedAtlas.catch(() => { decodedAtlas = undefined; });
  }
  if (!profileMasks.has(tile)) {
    const pending = decodedAtlas.then(atlas => {
      const [x,y,w,h] = tile;
      const ctx = helpers.makeCanvas(w,h).getContext('2d', {willReadFrequently:true});
      ctx.drawImage(atlas,x,y,w,h,0,0,w,h);
      return ctx.getImageData(0,0,w,h).data;
    });
    profileMasks.set(tile,pending);
    pending.catch(() => profileMasks.delete(tile));
  }
  return profileMasks.get(tile);
}

function joinChinToThroat(neck, pixels, data, w, h) {
  if (neck.down) {
    // The chin shape belongs to the individual donor. Fill a gap beneath
    // it only where the native face mesh supplies a throat and the chosen
    // jaw and visible neck sit on opposite ends of a short neck-axis ray.
    const coverage=new Uint8Array(w*h), permitted=new Uint8Array(w*h);
    for (let i=0;i<coverage.length;i++) {
      coverage[i]=data[i*4];
      permitted[i]=data[i*4+1];
      data[i*4]=data[i*4+2];
      data[i*4+3]=coverage[i];
    }
    const [dx,dy]=neck.down;
    for (let row=0;row<h;row++) for (let col=0;col<w;col++) {
      const i=row*w+col;
      if (permitted[i]<=coverage[i]+4 || pixels[i*4+3]>248) continue;
      let above=0,below=0;
      for (let step=1;step<=neck.join && (!above || !below);step++) {
        const ox=Math.round(dx*step),oy=Math.round(dy*step);
        let px=col-ox,py=row-oy;
        if (!above && px>=0 && px<w && py>=0 && py<h) {
          const j=(py*w+px)*4;
          if (pixels[j+3]>210 && pixels[j]>pixels[j+1]*1.04 && pixels[j+1]>pixels[j+2]*.94) above=step;
        }
        px=col+ox;
        py=row+oy;
        if (!below && px>=0 && px<w && py>=0 && py<h && coverage[py*w+px]>=142) below=step;
      }
      if (above && below && above+below<=neck.join+2) data[i*4+3]=permitted[i];
    }
    return permitted;
  }
}

// A donor skull can be narrower than the registered neck. Preserve its
// outside contour and fill gaps enclosed between the chosen head and throat.
function exteriorOfNeck(data, photograph, w, h) {
  const exterior=new Uint8Array(w*h), queue=new Int32Array(w*h);
  let next=0, count=0;
  function visit(i) {
    if (exterior[i] || Math.max(data[i*4+3],photograph[i*4+3])>=240) return;
    exterior[i]=1;
    queue[count++]=i;
  }
  for (let x=0;x<w;x++) { visit(x); visit((h-1)*w+x); }
  for (let y=0;y<h;y++) { visit(y*w); visit(y*w+w-1); }
  while (next<count) {
    const i=queue[next++], x=i%w;
    if (x>0) visit(i-1);
    if (x+1<w) visit(i+1);
    if (i>=w) visit(i-w);
    if (i+w<exterior.length) visit(i+w);
  }
  return exterior;
}

function prepareExposedNape(data, visibleSkin, photograph, bare, bareNeck, w, h) {
  // The registered light field extends the nearest exposed skin sample into
  // areas originally hidden by hair. Average that illumination across a small
  // neighborhood before it meets the fine detail of the selected portrait.
  const stride=w+1, sums=new Uint32Array(stride*(h+1));
  for (let y=0;y<h;y++) {
    let rowSum=0;
    for (let x=0;x<w;x++) {
      rowSum+=data[(y*w+x)*4];
      sums[(y+1)*stride+x+1]=sums[y*stride+x+1]+rowSum;
    }
  }
  const radius=8, exterior=exteriorOfNeck(data,photograph,w,h);
  // A wispy haircut can leave an open channel into a neck that is solid in
  // this fighter's shaved portrait. Check both contours independently so
  // the space outside two separate silhouettes stays clear.
  const bareExterior=bare ? exteriorOfNeck(bareNeck,bare,w,h) : exterior;
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const i=y*w+x, at=i*4;
    const x0=Math.max(0,x-radius), x1=Math.min(w,x+radius+1);
    const y0=Math.max(0,y-radius), y1=Math.min(h,y+radius+1);
    const sum=sums[y1*stride+x1]-sums[y0*stride+x1]-sums[y1*stride+x0]+sums[y0*stride+x0];
    data[at]=sum/((x1-x0)*(y1-y0));
    // Give the photographed head and hair an opaque backing wherever the
    // posed face mesh has visible neck, even between two loose strands.
    const support=exterior[i] && bareExterior[i] ? Math.max(photograph[at+3],bare?.[at+3] ?? 0)/255 : 1;
    data[at+3]=Math.max(data[at+3],visibleSkin[i]*support,bareNeck?.[at+3] ?? 0);
  }
}

function shadeSelectedSkin(data, pixels, w, h, fallback) {
  const samples = [];
  for (let row=0;row<h;row+=2) {
    for (let col=0;col<w;col+=2) {
      const i=(row*w+col)*4;
      if (data[i+3]<32 || pixels[i+3]<236) continue;
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
      if (r<24 || r<g*1.06 || g<b*.98) continue;
      samples.push([col,row,r,g,b,(r+2*g+b)/4]);
    }
  }
  samples.sort((a,b) => a[5]-b[5]);
  const usable = samples.slice(Math.floor(samples.length*.18), Math.ceil(samples.length*.9));
  const average = usable.length ? [0,1,2].map(ch => usable.reduce((s,p) => s+p[ch+2],0)/usable.length) : fallback;
  const step = 12, columns=Math.ceil(w/step)+1, rows=Math.ceil(h/step)+1;
  const colors = new Float32Array(columns*rows*3);
  for (let row=0;row<rows;row++) {
    for (let col=0;col<columns;col++) {
      const ox=col*step,oy=row*step, i=(row*columns+col)*3;
      const sum=average.map(v => v*.12);
      let weight=.12;
      for (const sample of usable) {
        const dx=ox-sample[0],dy=oy-sample[1],distance=dx*dx+dy*dy;
        if (distance>1600) continue;
        const factor=1/(1+distance/72)**2;
        weight+=factor;
        for (let ch=0;ch<3;ch++) sum[ch]+=sample[ch+2]*factor;
      }
      for (let ch=0;ch<3;ch++) colors[i+ch]=sum[ch]/weight;
    }
  }
  for (let row=0;row<h;row++) {
    const gy=Math.floor(row/step), fy=row/step-gy;
    for (let col=0;col<w;col++) {
      const i=(row*w+col)*4;
      if (!data[i+3]) continue;
      const gx=Math.floor(col/step), fx=col/step-gx, a=(gy*columns+gx)*3, b=a+columns*3;
      const lighting=data[i]/128;
      for (let ch=0;ch<3;ch++) {
        const upper=colors[a+ch]*(1-fx)+colors[a+3+ch]*fx;
        const lower=colors[b+ch]*(1-fx)+colors[b+3+ch]*fx;
        data[i+ch]=(upper*(1-fy)+lower*fy)*lighting;
      }
    }
  }
}

// Both layers can be translucent next to the collar. Interpolate their
// premultiplied colors so the graded profile guide preserves edge coverage.
function mixProfileSkin(data, original, at, weight) {
  const oldAlpha=original[at+3]*(1-weight), newAlpha=data[at+3]*weight;
  const alpha=oldAlpha+newAlpha;
  if (alpha>0) {
    for (let c=0;c<3;c++) data[at+c]=(oldAlpha*original[at+c]+newAlpha*data[at+c])/alpha;
  }
  data[at+3]=alpha;
}

function featherDonorEdge(target, data, pixels, w, h, x, y, helpers, lighting) {
  const {visibleSkin, donor, profile, original}=lighting;
  // The neutral image ends where its own gi begins. Feather its last skin
  // pixels into the selected neck where the posed native skin continues.
  const edge = new Uint8Array(w*h);
  const limit = 8;
  for (let i=0;i<edge.length;i++) edge[i]=pixels[i*4+3]>64 ? limit : 0;
  for (let row=0;row<h;row++) for (let col=0;col<w;col++) {
    const i=row*w+col;
    if (col) edge[i]=Math.min(edge[i],edge[i-1]+1);
    if (row) edge[i]=Math.min(edge[i],edge[i-w]+1);
  }
  for (let row=h-1;row>=0;row--) for (let col=w-1;col>=0;col--) {
    const i=row*w+col;
    if (col+1<w) edge[i]=Math.min(edge[i],edge[i+1]+1);
    if (row+1<h) edge[i]=Math.min(edge[i],edge[i+w]+1);
  }
  const join = helpers.makeCanvas(w,h);
  const joinContext=join.getContext('2d');
  const feather=joinContext.createImageData(w,h);
  for (let i=0;i<edge.length;i++) {
    const at=i*4, skinOpacity=pixels[at+3]/255;
    if (visibleSkin?.[i] && skinOpacity) {
      // During the turn the body mask clips the portrait at the top of the
      // native nape. Continue the same photographed skin behind that cut.
      // The native visibility channel excludes the gi, hands and background.
      // The last two portrait texels can already contain its old collar.
      const t=Math.max(0,(edge[i]-2)/(limit-2));
      const weight=visibleSkin[i]/255 * skinOpacity * t*t*(3-2*t);
      for (let ch=0;ch<3;ch++) data[at+ch]+=(pixels[at+ch]-data[at+ch])*weight;
    }
    const falloff=skinOpacity*(1-edge[i]/limit);
    let remove=data[at+3]*falloff;
    if (visibleSkin && edge[i]<limit) {
      // These pixels have already been joined on the underlying neck. Drawing
      // the antialiased portrait edge over them again restores its dark fringe.
      const opaqueBacking=Math.max(0,(data[at+3]-248)/7);
      remove=Math.max(remove,visibleSkin[i]*opaqueBacking);
    }
    // Groom subtraction in the sampling pass gives the fraction of the
    // original portrait visible between the hairs, including fine strands.
    if (donor && donor[at+3]) remove*=Math.min(1,pixels[at+3]/donor[at+3]);
    if (profile) {
      const weight=profile[at]/255;
      remove=original[at+3]*falloff*(1-weight)+remove*weight;
      mixProfileSkin(data,original,at,weight);
    }
    feather.data[at+3]=remove;
  }
  joinContext.putImageData(feather,0,0);
  const foreground=target.getContext('2d');
  foreground.save();
  foreground.globalCompositeOperation='destination-out';
  foreground.drawImage(join,x,y);
  foreground.restore();
}

// The bare nape can become visible when a fighter turns. Fill its native
// silhouette with the actual selected skin sampled around the visible join.
export async function drawStandingNeck(ctx, target, source, head, left, top, helpers, fallback, nape, getBareHead) {
  const neck = head.neck;
  const [x,y,w,h] = neck.box;
  const patch = helpers.makeCanvas(w,h);
  const paint = patch.getContext('2d',{willReadFrequently:true});
  paint.drawImage(await helpers.loadImage(neck.url),0,0,w,h);
  const field = paint.getImageData(0,0,w,h);
  const data = field.data;
  const selected = helpers.makeCanvas(w,h);
  const skin = selected.getContext('2d',{willReadFrequently:true});
  skin.drawImage(target,left-x,top-y);
  const donor = nape && source.groom ? skin.getImageData(0,0,w,h).data : null;
  if (source.groom) {
    const [a,b,c,d,e,f] = head.affine;
    skin.setTransform(a,b,c,d,e-x,f-y);
    skin.globalCompositeOperation='destination-out';
    skin.drawImage(source.groom,source.x,source.y);
    skin.resetTransform();
  }
  const pixels = skin.getImageData(0,0,w,h).data;
  // Strands can hide the chin samples that establish where this fighter's
  // throat begins. Keep the native coverage for the same ray test on bare skin.
  const nativeField=donor && getBareHead ? data.slice() : null;
  const permitted=joinChinToThroat(neck,pixels,data,w,h);
  const visibleSkin=nape ? permitted : null;
  const profile=visibleSkin && Array.isArray(nape) ? await profileMask(nape,helpers) : null;
  const original=profile ? data.slice() : null;
  if (original) shadeSelectedSkin(original,pixels,w,h,fallback);
  let barePixels, bareNeck;
  if (visibleSkin) {
    // A long or dark groom can hide every useful skin sample in this pose.
    // Recover the same fighter's photographed complexion under the groom.
    if (donor && getBareHead) {
      let overlap=0;
      for (let i=0;i<w*h && overlap<255;i++) {
        const at=i*4;
        overlap+=(donor[at+3]-pixels[at+3])*(visibleSkin[i]/255)*(profile ? profile[at]/255 : 1);
      }
      if (overlap>=255) {
        const bare=await getBareHead();
        const [a,b,c,d,e,f]=head.affine;
        skin.globalCompositeOperation='source-over';
        skin.clearRect(0,0,w,h);
        skin.setTransform(a,b,c,d,e-x,f-y);
        skin.drawImage(bare.picture,bare.x,bare.y);
        barePixels=skin.getImageData(0,0,w,h).data;
        // A borrowed groom and its shaved view use the same photographed
        // head. A native hairstyle can have its own, narrower head contour.
        if (source.baseCut && source.baseCut===bare.baseCut) {
          bareNeck=nativeField;
          joinChinToThroat(neck,barePixels,bareNeck,w,h);
        }
      }
    }
    prepareExposedNape(data,visibleSkin,donor ?? pixels,bareNeck ? barePixels : null,bareNeck,w,h);
  }
  shadeSelectedSkin(data,barePixels ?? pixels,w,h,fallback);
  featherDonorEdge(target,data,pixels,w,h,x-left,y-top,helpers,{visibleSkin,donor,profile,original});
  paint.putImageData(field,0,0);
  ctx.drawImage(patch,x,y);
  if (visibleSkin && donor) {
    // A foreground matte can also contain the stock head's lighting change.
    // On physically visible nape it must not clip the selected hair a second
    // time. The native depth and garment visibility exclude real occluders.
    const groom=paint.createImageData(w,h);
    for (let i=0;i<w*h;i++) {
      const at=i*4, opacity=donor[at+3];
      if (!opacity) continue;
      const hair=1-Math.min(1,pixels[at+3]/opacity);
      groom.data[at+3]=visibleSkin[i]*hair*(profile ? profile[at]/255 : 1);
    }
    paint.putImageData(groom,0,0);
    return patch;
  }
}
