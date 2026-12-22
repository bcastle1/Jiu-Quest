// Import pre-rendered Unreal technique clips into the site.
//
// Reads the render pack's clips/technique-clips.json, checks every video against
// that manifest and against what the site can play, then:
//
//   - copies each MP4 unchanged to public/assets/unreal-clips/<move>/<performer>-<camera>.mp4
//   - encodes a smaller lossy WebP poster beside it: from the pack's lossless
//     poster for a looping clip, from frame 0 of the MP4 for a clip that plays once
//   - writes src/unreal/techniqueClips.data.js, which pins every published file
//
// An entry marked "draft": true is left out and listed under draftsLeftOut.
// The whole list is written anew and no file is ever deleted, so a clip that
// was published another way loses its row and keeps its files: the
// owner-published draft (tools/publish_unreal_clip_draft.mjs). Run that tool
// with --restore after an import; this tool says so when it leaves files
// without a row.
// A technique clip is a clip of any curriculum technique: its move is one of
// TECHNIQUE_IDS, the clip id every technique has (src/unreal/techniqueIds.js).
// It is imported only when its file and SHA-256 are listed in
// tools/unreal_clip_acceptance.json; otherwise it is left out and listed under
// notAccepted. Stance clips need no acceptance line.
// A match moment clip is a clip of the greeting before a match or of the end
// of one: its move is one of MATCH_MOMENT_IDS (src/unreal/matchMomentIds.js). It
// plays once, shows the player's athlete (the `fighter`), is 1280 by 720 at 30
// frames a second and 45 to 240 frames long, and needs an acceptance line
// exactly as a technique clip does.
// Full imports do not read the generated clip list, so they also run when
// that file is missing or broken. Append reads its generated rows as JSON
// data, without executing the module.
//
// Usage:
//   node tools/import_unreal_clips.mjs <Unreal-render-pack/clips> <ffmpeg bin dir> [--out <dir>] [--acceptance <file>]
//
// --append retains the exact published rows and adds only previously absent
// move/performer/camera entries. It rejects collisions before copying files.
// With --out, append requires the existing list and pinned media under that
// output directory; seed a rehearsal directory with the published files first.
// --out writes public/assets/unreal-clips/... and src/unreal/techniqueClips.data.js
// under <dir> instead of this working copy (a dry run). --acceptance reads another
// acceptance list (for a rehearsal). The render pack is not in this repository.
// Needs ffmpeg and ffprobe (with libwebp) in the given folder. Node only, no Python.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allMoves } from '../src/data/curriculum.js';
import { MATCH_MOMENT_IDS, MATCH_MOMENT_PERFORMER, isMatchMoment } from '../src/unreal/matchMomentIds.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';

// The clip id of every curriculum technique, in curriculum order, each once:
// any technique can take clips. None is a stance clip name
// (tests/unrealTechniqueIds.test.js), so the two kinds never overlap.
export const TECHNIQUE_IDS = Object.freeze([...new Set(allMoves.map((move) => unrealClipMoveId(move.id)))]);
export const PERFORMERS = Object.freeze(['fighter', 'opponent']);
export const CAMERAS = Object.freeze(['side', 'front']);
export const POSTER_QUALITY = 82;
// What every match moment clip has to be: the picture size and frame rate of
// every other clip, and a length between a second and a half and eight seconds.
export const MATCH_MOMENT_CLIP = Object.freeze({ width: 1280, height: 720, fps: 30, minFrames: 45, maxFrames: 240 });
// A move name: a lower-case letter, then lower-case letters, digits and underscores.
const NAME = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PUBLIC = 'public/assets/unreal-clips';
const DATA = 'src/unreal/techniqueClips.data.js';
const ACCEPTANCE = 'tools/unreal_clip_acceptance.json';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const fail = (message) => { throw new Error(message); };
const isTechnique = (move) => TECHNIQUE_IDS.includes(move);
const retiredStance = (move) => move === 'stance_capoeira' || move === 'enter_capoeira';
const isStance = (move) => move === 'standing_stance' || /^(stance|enter)_[a-z][a-z0-9_]*$/.test(move);

// The rules a match moment clip has beyond a technique clip's. Checked on the
// entry, before its acceptance line is looked for, so a bad delivery fails loudly.
function checkMatchMoment(entry) {
  const { width, height, fps, minFrames, maxFrames } = MATCH_MOMENT_CLIP;
  if (entry.performerSide !== MATCH_MOMENT_PERFORMER) fail(`${entry.file}: a match moment clip shows the player's athlete ("performerSide": "${MATCH_MOMENT_PERFORMER}")`);
  if (entry.width !== width || entry.height !== height || entry.fps !== fps) fail(`${entry.file}: a match moment clip is ${width} by ${height} at ${fps} frames a second`);
  if (entry.frames < minFrames || entry.frames > maxFrames) fail(`${entry.file}: ${entry.frames} frames, but a match moment clip has between ${minFrames} and ${maxFrames}`);
}

// The owner's acceptance list: [{ file, sha256, acceptedOn }]. Checked for shape.
export function readAcceptance(list) {
  if (!Array.isArray(list)) fail('the acceptance list must be a JSON array');
  const files = new Set();
  for (const line of list) {
    if (!line || typeof line.file !== 'string' || !SHA256.test(line.sha256 ?? '') || !DAY.test(line.acceptedOn ?? '')) {
      fail(`acceptance line ${JSON.stringify(line)} needs file, a lowercase sha256 and acceptedOn as YYYY-MM-DD`);
    }
    const key = `${line.file} ${line.sha256}`;
    if (files.has(key)) fail(`acceptance line for ${line.file} is repeated`);
    files.add(key);
  }
  return list;
}

// Pure: decides which pack entries are imported, from the manifest and the
// acceptance list alone. Throws on a malformed entry. Files are checked later.
export function selectEntries(entries, acceptance = []) {
  if (!Array.isArray(entries)) fail('technique-clips.json must be a JSON array');
  const accepted = new Set(readAcceptance(acceptance).map((line) => `${line.file} ${line.sha256}`));
  const seen = new Set();
  const selected = [];
  const held = [];
  const notAccepted = [];
  const lengths = new Map();
  for (const entry of entries) {
    // A draft is a take its maker lists a visible flaw in. It waits for the
    // owner and never blocks the files around it.
    if (entry.draft) { held.push(entry.file); continue; }
    const { moveId: move, performerSide: performer, camera } = entry;
    if (retiredStance(move)) { notAccepted.push(entry.file); continue; }
    const key = `${move}/${performer}/${camera}`;
    if (typeof move !== 'string' || !NAME.test(move) || !PERFORMERS.includes(performer) || !CAMERAS.includes(camera) || seen.has(key)) {
      fail(`unexpected or repeated clip ${key}`);
    }
    seen.add(key);
    const stem = `${move}/${performer}-${camera}`;
    if (entry.file !== `${stem}.mp4` || entry.poster !== `${stem}.webp`) fail(`${key}: file names do not follow <move>/<performer>-<camera>`);
    if (!Number.isInteger(entry.frames) || entry.frames < 1 || !(entry.fps > 0)) fail(`${entry.file}: frames and fps must be positive`);
    if (Math.abs(entry.frames / entry.fps - entry.durationSeconds) > 0.001) fail(`${entry.file}: duration does not match its frame count`);

    // A match moment is taken in by the technique's path: it plays once, every
    // view of it has the same length, and it waits for its acceptance line.
    const moment = isMatchMoment(move);
    if (isTechnique(move) || moment) {
      if (entry.loops !== false || entry.draft !== false) fail(`${entry.file}: a ${moment ? 'match moment' : 'technique'} clip plays once ("loops": false) and is not a draft ("draft": false)`);
      if (moment) checkMatchMoment(entry);
      const group = `${move}/${performer}`;
      const length = lengths.get(group);
      if (length && length.frames !== entry.frames) {
        fail(`${entry.file}: ${entry.frames} frames, but ${length.file} has ${length.frames}; every view of one performer must have the same length`);
      }
      lengths.set(group, length ?? { frames: entry.frames, file: entry.file });
      if (!accepted.has(`${entry.file} ${entry.sha256}`)) { notAccepted.push(entry.file); continue; }
    } else if (isStance(move)) {
      const loops = !move.startsWith('enter_');
      if (entry.loops !== loops) fail(`${entry.file}: a ${loops ? 'stance' : 'stance entry'} clip must have "loops": ${loops}`);
    } else {
      fail(`${entry.file}: ${move} is neither a technique (the clip id of a curriculum technique, see src/unreal/techniqueIds.js), a stance clip nor a match moment (${MATCH_MOMENT_IDS.join(', ')})`);
    }
    selected.push(entry);
  }
  selected.sort((left, right) => (left.moveId < right.moveId ? -1 : left.moveId > right.moveId ? 1 : 0)
    || PERFORMERS.indexOf(left.performerSide) - PERFORMERS.indexOf(right.performerSide)
    || CAMERAS.indexOf(left.camera) - CAMERAS.indexOf(right.camera));
  return { selected, draftsLeftOut: held, notAccepted };
}

// Python's json.dumps layout, so the generated file reads the same as before.
const dump = (clip) => `{${Object.entries(clip).map(([key, value]) => `${JSON.stringify(key)}: ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`).join(', ')}}`;

export function renderDataFile(clips) {
  const lines = [
    "// Generated by tools/import_unreal_clips.mjs from the Unreal render pack's",
    '// clips/technique-clips.json. A row marked "draft": true is added afterwards by',
    '// tools/publish_unreal_clip_draft.mjs, because the importer leaves every draft out.',
    '// Do not edit by hand: rerun the importer, then that tool with --restore.',
    'export default Object.freeze([',
  ];
  for (const clip of clips) lines.push(`  Object.freeze(${dump(clip)}),`);
  lines.push(']);', '');
  return lines.join('\n');
}

// The published files under `out` that the clip list there does not name. This
// tool rewrites the whole list and deletes nothing, so a file published another
// way (the owner-published draft) is left on disk with no row.
export function filesWithoutRow(out = ROOT) {
  const folder = path.join(out, PUBLIC);
  if (!existsSync(folder) || !existsSync(path.join(out, DATA))) return [];
  const list = readFileSync(path.join(out, DATA), 'utf8');
  const archive = path.join(out, 'tools/retired_stance.json');
  const retired = existsSync(archive) ? JSON.parse(readFileSync(archive, 'utf8')).clip : null;
  return readdirSync(folder, { withFileTypes: true }).filter((move) => move.isDirectory())
    .flatMap((move) => readdirSync(path.join(folder, move.name)).map((file) => `/assets/unreal-clips/${move.name}/${file}`))
    .filter((file) => file !== retired?.video && file !== retired?.poster && !list.includes(`"${file}"`)).sort();
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const tool = (ffbin, name) => path.join(ffbin, process.platform === 'win32' ? `${name}.exe` : name);

function probe(ffbin, file) {
  const out = execFileSync(tool(ffbin, 'ffprobe'), ['-v', 'error', '-count_frames', '-show_entries',
    'stream=codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,nb_read_frames', '-of', 'json', file], { encoding: 'utf8' });
  const streams = JSON.parse(out).streams;
  const video = streams.filter((stream) => stream.codec_type === 'video');
  if (video.length !== 1 || streams.length !== 1) fail(`${file}: expected one video stream and nothing else`);
  const stream = video[0];
  const [numerator, denominator] = stream.r_frame_rate.split('/').map(Number);
  const data = readFileSync(file);
  // A browser can start playing before the whole file arrives only if the index comes first.
  const [moov, mdat] = [data.indexOf('moov'), data.indexOf('mdat')];
  return { codec: stream.codec_name, profile: stream.profile, pixelFormat: stream.pix_fmt, width: stream.width, height: stream.height,
    fps: numerator / denominator, frames: Number(stream.nb_read_frames), faststart: moov >= 0 && moov < mdat };
}

function pictureSize(ffbin, file) {
  const out = execFileSync(tool(ffbin, 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8' });
  const stream = JSON.parse(out).streams[0];
  return [stream.width, stream.height];
}

export function parsePublishedClipRows(text) {
  // renderDataFile emits one JSON object per frozen row. Parse only that
  // grammar: a generated file must never execute code while being retained.
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('//'));
  if (lines.shift() !== 'export default Object.freeze([' || lines.pop() !== ']);') fail('append needs an intact generated clip list');
  return lines.map((line) => {
    const match = /^Object\.freeze\((\{.*\})\),$/.exec(line);
    if (!match) fail('append clip rows must contain only generated JSON data');
    try { return JSON.parse(match[1]); } catch { fail('append clip row is not valid JSON data'); }
  });
}

export function mergeClipRows(existing, incoming) {
  if (!Array.isArray(existing) || !Array.isArray(incoming)) fail('clip rows must be arrays');
  existing = existing.filter(row => !retiredStance(row.moveId));
  const retainedDrafts = new Set(existing.filter(row => row.draft === true).map(row => row.moveId));
  for (const row of incoming) {
    if (retiredStance(row.moveId)) fail(`cannot append retired stance ${row.moveId}`);
    if (retainedDrafts.has(row.moveId)) fail(`append cannot combine another take with retained draft ${row.moveId}; replace it using a complete reviewed pack`);
  }
  const keys = new Set();
  const timings = new Map();
  for (const row of [...existing, ...incoming]) {
    const key = `${row.moveId}/${row.performerSide}/${row.camera}`;
    if (keys.has(key)) fail(`append would replace published clip ${key}; use a complete reviewed pack to replace a clip`);
    keys.add(key);
    if (isTechnique(row.moveId) || isMatchMoment(row.moveId)) {
      const group = `${row.moveId}/${row.performerSide}`;
      const prior = timings.get(group);
      if (prior && (prior.frames !== row.frames || Number(prior.fps) !== Number(row.fps))) {
        fail(`${key}: every view of one performer must have the same frame count and fps, including retained views`);
      }
      timings.set(group, prior ?? row);
    }
  }
  return [...existing, ...incoming].sort((a, b) => (a.moveId < b.moveId ? -1 : a.moveId > b.moveId ? 1 : 0)
    || PERFORMERS.indexOf(a.performerSide) - PERFORMERS.indexOf(b.performerSide)
    || CAMERAS.indexOf(a.camera) - CAMERAS.indexOf(b.camera));
}

export function importClips({ source, ffbin, out = ROOT, acceptance, existingClips = [] }) {
  const entries = JSON.parse(readFileSync(path.join(source, 'technique-clips.json'), 'utf8'));
  const { selected, draftsLeftOut, notAccepted } = selectEntries(entries, acceptance);
  mergeClipRows(existingClips, selected); // Fail before any output mutation.
  for (const clip of existingClips) {
    const stem = `${clip.moveId}/${clip.performerSide}-${clip.camera}`;
    for (const [field, suffix, size, hash] of [['video', '.mp4', clip.bytes, clip.sha256], ['poster', '.webp', clip.posterBytes, clip.posterSha256]]) {
      if (clip[field] !== `/assets/unreal-clips/${stem}${suffix}`) fail(`unexpected retained ${field} path`);
      const file = path.join(out, PUBLIC, `${stem}${suffix}`);
      if (statSync(file).size !== size || sha256(file) !== hash) fail(`retained ${field} differs from its published pin: ${clip[field]}`);
    }
  }
  const clips = [];
  for (const entry of selected) {
    const stem = `${entry.moveId}/${entry.performerSide}-${entry.camera}`;
    const video = path.join(source, entry.file);
    if (statSync(video).size !== entry.bytes || sha256(video) !== entry.sha256) fail(`${entry.file} is not the file its manifest describes`);
    const found = probe(ffbin, video);
    const expected = { codec: 'h264', profile: 'High', pixelFormat: 'yuv420p', width: entry.width, height: entry.height, fps: Number(entry.fps), frames: entry.frames, faststart: true };
    if (JSON.stringify(found) !== JSON.stringify(expected)) fail(`${entry.file}: found ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`);

    const posterSource = path.join(source, entry.poster);
    const size = pictureSize(ffbin, posterSource);
    if (size[0] !== entry.width || size[1] !== entry.height) fail(`${entry.poster}: poster and video sizes differ`);

    const target = path.join(out, PUBLIC, `${stem}.mp4`);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(video, target);
    const posterTarget = path.join(out, PUBLIC, `${stem}.webp`);
    // A clip that plays once rests on its first frame before it starts, so its
    // poster is frame 0 of the video. A loop keeps the pack's poster.
    const posterFrame = entry.loops ? null : 0;
    // A smaller lossy copy, colour only (no alpha).
    execFileSync(tool(ffbin, 'ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-i', posterFrame === 0 ? video : posterSource, '-frames:v', '1',
      '-c:v', 'libwebp', '-lossless', '0', '-quality', String(POSTER_QUALITY), '-compression_level', '6', '-pix_fmt', 'yuv420p', posterTarget]);

    clips.push({
      moveId: entry.moveId, performerSide: entry.performerSide, camera: entry.camera,
      video: `/assets/unreal-clips/${stem}.mp4`, bytes: entry.bytes, sha256: entry.sha256,
      poster: `/assets/unreal-clips/${stem}.webp`, posterBytes: statSync(posterTarget).size, posterSha256: sha256(posterTarget),
      posterSourceSha256: sha256(posterSource),
      width: entry.width, height: entry.height, fps: entry.fps, frames: entry.frames,
      durationSeconds: entry.durationSeconds, loops: Boolean(entry.loops),
      choreographyReviewed: Boolean(entry.choreographyReviewed),
      posterFrame,
    });
  }
  const data = path.join(out, DATA);
  mkdirSync(path.dirname(data), { recursive: true });
  writeFileSync(data, renderDataFile(mergeClipRows(existingClips, clips)));
  return { clips: clips.length, moves: [...new Set(clips.map((clip) => clip.moveId))].sort(), draftsLeftOut, notAccepted,
    videoBytes: clips.reduce((sum, clip) => sum + clip.bytes, 0), posterBytes: clips.reduce((sum, clip) => sum + clip.posterBytes, 0) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const appendAt = args.indexOf('--append');
  const append = appendAt >= 0;
  if (append) args.splice(appendAt, 1);
  const option = (name) => {
    const at = args.indexOf(name);
    if (at < 0) return undefined;
    const [, value] = args.splice(at, 2);
    if (!value) fail(`${name} needs a value`);
    return value;
  };
  const out = option('--out');
  const acceptanceFile = option('--acceptance') ?? path.join(ROOT, ACCEPTANCE);
  const [source, ffbin] = args;
  if (!source || !ffbin || args.length !== 2) {
    console.error('usage: node tools/import_unreal_clips.mjs <Unreal-render-pack/clips> <ffmpeg bin dir> [--out <dir>] [--acceptance <file>] [--append]');
    process.exit(2);
  }
  const acceptance = JSON.parse(readFileSync(acceptanceFile, 'utf8'));
  const target = out ? path.resolve(out) : ROOT;
  const existingClips = append ? parsePublishedClipRows(readFileSync(path.join(target, DATA), 'utf8')) : [];
  console.log(JSON.stringify(importClips({ source, ffbin, out: target, acceptance, existingClips }), null, 2));
  const unpinned = filesWithoutRow(target);
  if (unpinned.length) {
    console.error(`The list just written has no row for: ${unpinned.join(', ')}.\nIf that is the owner-published draft, put its row back now: node tools/publish_unreal_clip_draft.mjs --restore (docs/unreal-integration.md, "Owner-published double-leg draft").`);
  }
}
