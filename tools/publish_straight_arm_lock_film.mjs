// Publish the Straight Arm Lock film: the whole technique, once for each winner.
//
//   node tools/publish_straight_arm_lock_film.mjs <fighter.mp4> <opponent.mp4> <ffmpeg bin dir>
//
// To pin the mounted study renders in public/assets/unreal-studies without
// replacing the original films or their registered face tracks (ffprobe on PATH):
//   node tools/publish_straight_arm_lock_film.mjs --pin-study
//
// The film uses the bodies, skeletons and animation in Rotoedge’s delivery.
// Its two uniform assignments are listed in src/unreal/straightArmLockFilm.json, which
// src/unreal/gameplayClips.js reads. `fighter` is the take in which the player's
// athlete (white gi) performs the technique; `opponent` is the same film with the
// two gi colours exchanged, for an Arena exchange the rival wins.
//
// Each MP4 is checked (H.264 High, yuv420p, 1280 by 720, 24 frames a second, 321
// frames, index before the media, no sound) and copied unchanged. Its poster is
// cut from its frame 0 with the importer's WebP settings. Both files are named by
// the start of their own SHA-256, so a revised film gets a new address and no
// browser plays a stale copy against the new list. Files of an earlier film are
// removed from the folder.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { POSTER_QUALITY } from './import_unreal_clips.mjs';

export const FILM = Object.freeze({ width: 1280, height: 720, fps: 24, frames: 321, durationSeconds: 321 / 24 });
export const FILM_FOLDER = 'public/assets/unreal-films/straight-armlock';
export const FILM_LIST = 'src/unreal/straightArmLockFilm.json';
const PERFORMERS = Object.freeze(['fighter', 'opponent']);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const fail = (message) => { throw new Error(message); };
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const tool = (ffbin, name) => path.join(ffbin, process.platform === 'win32' ? `${name}.exe` : name);

// What the page needs of the file: one silent H.264 picture of the film's size,
// rate and length, with the index first so it starts before it has all arrived.
function checkFilm(ffbin, file) {
  const out = execFileSync(tool(ffbin, 'ffprobe'), ['-v', 'error', '-count_frames', '-show_entries',
    'stream=codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,nb_read_frames', '-of', 'json', file], { encoding: 'utf8' });
  const streams = JSON.parse(out).streams;
  if (streams.length !== 1 || streams[0].codec_type !== 'video') fail(`${file}: expected one video stream and nothing else`);
  const [stream] = streams;
  const [numerator, denominator] = stream.r_frame_rate.split('/').map(Number);
  const data = readFileSync(file);
  const [moov, mdat] = [data.indexOf('moov'), data.indexOf('mdat')];
  const found = { codec: stream.codec_name, profile: stream.profile, pixelFormat: stream.pix_fmt, width: stream.width, height: stream.height,
    fps: numerator / denominator, frames: Number(stream.nb_read_frames), faststart: moov >= 0 && moov < mdat };
  const expected = { codec: 'h264', profile: 'High', pixelFormat: 'yuv420p', width: FILM.width, height: FILM.height, fps: FILM.fps, frames: FILM.frames, faststart: true };
  if (JSON.stringify(found) !== JSON.stringify(expected)) fail(`${file}: found ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`);
}

export function publishFilm({ sources, ffbin, out = ROOT }) {
  const folder = path.join(out, FILM_FOLDER);
  mkdirSync(folder, { recursive: true });
  const rows = [];
  const kept = new Set();
  for (const performerSide of PERFORMERS) {
    const source = sources[performerSide] ?? fail(`no ${performerSide} film`);
    checkFilm(ffbin, source);
    const hash = sha256(source);
    const video = `${performerSide}-${hash.slice(0, 12)}.mp4`;
    copyFileSync(source, path.join(folder, video));
    // The film rests on its first frame before it starts, so that is its poster.
    const draft = path.join(folder, `${performerSide}-poster.tmp.webp`);
    execFileSync(tool(ffbin, 'ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-frames:v', '1',
      '-c:v', 'libwebp', '-lossless', '0', '-quality', String(POSTER_QUALITY), '-compression_level', '6', '-pix_fmt', 'yuv420p', draft]);
    const posterHash = sha256(draft);
    const poster = `${performerSide}-${posterHash.slice(0, 12)}.webp`;
    copyFileSync(draft, path.join(folder, poster));
    rmSync(draft);
    kept.add(video).add(poster);
    rows.push({ performerSide, ...FILM, bytes: statSync(source).size, sha256: hash, posterBytes: statSync(path.join(folder, poster)).size, posterSha256: posterHash });
  }
  if (new Set(rows.map((row) => row.sha256)).size !== rows.length) fail('the two films are the same file: each winner needs its own take');
  for (const name of readdirSync(folder)) if (!kept.has(name)) rmSync(path.join(folder, name));
  writeFileSync(path.join(out, FILM_LIST), `${JSON.stringify(rows, null, 2)}\n`);
  return rows;
}

export function mountedStudyRows(root = ROOT) {
  const rows = PERFORMERS.map(performerSide => {
    const base = path.join(root, 'public/assets/unreal-studies/straight-armlock-mount-' + performerSide);
    const video = base + '.mp4', poster = base + '.webp';
    checkFilm('', video);
    if (readFileSync(poster).toString('ascii', 8, 12) !== 'WEBP') fail(`${poster}: expected WebP`);
    return { performerSide, ...FILM, bytes: statSync(video).size, sha256: sha256(video),
      posterBytes: statSync(poster).size, posterSha256: sha256(poster) };
  });
  for (const key of ['sha256', 'posterSha256']) {
    if (rows[0][key] === rows[1][key]) fail(`both performers have the same ${key}`);
  }
  return rows;
}

function pinMountedStudy() {
  const rows = mountedStudyRows();
  writeFileSync(path.join(ROOT, 'src/unreal/mountedStudy.json'), `${JSON.stringify(rows, null, 2)}\n`);
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [fighter, opponent, ffbin] = process.argv.slice(2);
  if (fighter === '--pin-study' && process.argv.length === 3) {
    console.log(JSON.stringify(pinMountedStudy(), null, 2));
  } else if (fighter && opponent && ffbin && process.argv.length === 5) {
    console.log(JSON.stringify(publishFilm({ sources: { fighter, opponent }, ffbin }), null, 2));
  } else {
    console.error('usage: node tools/publish_straight_arm_lock_film.mjs --pin-study | <fighter.mp4> <opponent.mp4> <ffmpeg bin dir>');
    process.exit(2);
  }
}
