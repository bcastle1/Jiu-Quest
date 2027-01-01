import { UNREAL_ATHLETE_FLOOR } from './athleteFloor.js';
import { capturedCamera } from './profileTake.js';

const degrees = radians => radians * 180 / Math.PI;
const wrap = n => (n % 360 + 360) % 360;
const key = (pitch, angle) => pitch + '-' + String(wrap(angle)).padStart(3, '0');

function shotFor(view) {
  const { pitch, step } = capturedCamera(view.tilt);
  const angle = wrap(step * Math.round(degrees(view.yaw) / step));
  return { pitch, angle, step, name: key(pitch, angle) };
}

function load(src) {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

// Keep a small decoded neighbourhood of the current camera. A late download
// must never replace a more recent angle, a changed outfit or a reset portrait.
export async function profileCapture(canvas, initial, signal, onFailure, layers = null) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Profile canvas unavailable');
  const stage = canvas.closest('.profile-art');
  const cache = new Map();
  function frame(name) {
    if (!cache.has(name)) {
      const pending = layers ? layers.load(name) : load('/assets/profile-orbit/cameron/' + name + '.webp');
      cache.set(name, pending);
      pending.catch(() => { if (cache.get(name) === pending) cache.delete(name); });
    }
    const entry = cache.get(name);
    cache.delete(name);
    cache.set(name, entry);
    if (cache.size > 6) cache.delete(cache.keys().next().value);
    return entry;
  }

  let current = shotFor(initial);
  const [first, floor] = await Promise.all([
    frame(current.name), load(UNREAL_ATHLETE_FLOOR.picture.url).catch(() => null),
  ]);
  signal.throwIfAborted();
  let picture = layers ? layers.compose(first, current) : first, zoom = initial.zoom, wanted = current;
  let paint;
  function draw() {
    paint = undefined;
    if (signal.aborted) return;
    const { width, height } = canvas;
    // Keep the crown in frame. The original portrait also fills the
    // height of the stage and zooms from the top center.
    const scale = height * zoom;
    ctx.clearRect(0, 0, width, height);
    if (floor) {
      const fh = scale * (.42045 + current.pitch * .007);
      const fw = fh * floor.width / floor.height;
      ctx.drawImage(floor, (width - fw) / 2, scale - fh, fw, fh);
    }
    const fw = scale * picture.width / picture.height;
    layers?.drawHead(ctx, current, scale);
    ctx.drawImage(picture, (width - fw) / 2, 0, fw, scale);
    if (stage && stage.style.getPropertyValue('--profile-zoom') !== String(zoom)) {
      stage.style.setProperty('--profile-zoom', String(zoom));
    }
    canvas.dataset.angle = String(current.angle);
    canvas.dataset.pitch = String(current.pitch);
    canvas.dataset.zoom = String(zoom);
  }
  function resize() {
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    draw();
  }
  function queue() {
    paint ??= requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    stage?.style.removeProperty('--profile-zoom');
    cancelAnimationFrame(paint);
    cache.clear();
  }, { once: true });
  resize();
  // At most one unfinished camera change in flight. A fast swipe can otherwise
  // start dozens of decodes for intermediate angles that never get painted.
  let loading = false;
  async function advance() {
    if (loading || signal.aborted || wanted.name === current.name) return;
    loading = true;
    const next = wanted;
    try {
      const image = await frame(next.name);
      if (signal.aborted || wanted.name !== next.name) return;
      picture = layers ? layers.compose(image, next) : image;
      current = next;
      queue();
      for (const side of [-1, 1]) frame(key(next.pitch, next.angle + side * next.step));
    } catch {
      if (!signal.aborted && wanted.name === next.name) onFailure();
    } finally {
      loading = false;
      if (!signal.aborted && wanted.name !== next.name) advance();
    }
  }
  return view => {
    const next = shotFor(view);
    zoom = view.zoom;
    wanted = next;
    if (wanted.name === current.name) queue();
    else advance();
  };
}
