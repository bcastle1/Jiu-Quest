"""Encode a reproducible armbar media pack from completed native PNG sequences.

Standard-library CPU tool; never launches Unreal, edits source frames, imports,
publishes or creates acceptance records. Structural validation does not establish
native timing, contacts or choreography quality. Keep those reviews separate.

Encode: --fighter-report <report.json> --opponent-report <report.json>
        --ffbin <ffmpeg-bin-directory> --output <new-pack-directory>
Diagnostic only: --validate-only --fighter-report <report.json>
The diagnostic may validate one role; encoding always requires the complete pair.
"""
import argparse
from fractions import Fraction
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import sys

MOVE = 'straight_armlock_mount'
PERFORMERS = ('fighter', 'opponent')
VIEWS = ('side', 'front')
WIDTH, HEIGHT, FPS, FRAMES = 1280, 720, 30, 270
SHA256 = re.compile(r'[0-9a-f]{64}')


def check(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')


def validate_metadata(report, performer):
    """Validate native report structure without modifying or evaluating assets."""
    check(report.get('status') == 'complete', 'Native capture report must be complete')
    check(report.get('performerSide') == performer, 'Native performer differs from the supplied role')
    check(report.get('job') == 'reference-armbar-' + performer, 'Unexpected native job')
    check(report.get('requestedMode') == 'continuous', 'Require continuous native capture, not inspection stills')
    check(report.get('completeOriginalTimeline') is True, 'Require the full native timeline')
    check(report.get('parentAppliedOnce') is True, 'Paired parent motion must be applied exactly once')
    check(report.get('parentAndClipBindingsSwappedTogether') is (performer == 'opponent'),
          'Performer parent/animation swap proof differs')
    white, navy = report.get('whitePhysicalActor'), report.get('navyPhysicalActor')
    check(isinstance(white, str) and white and isinstance(navy, str) and navy and white != navy,
          'Native report must identify two distinct physical athletes')
    check(report.get('roleAssignment') == {'Attacker': white if performer == 'fighter' else navy,
                                          'Defender': navy if performer == 'fighter' else white},
          'Physical athlete assignment differs from performer identity')
    sequence, spec = report.get('sequence', {}), report.get('spec', {})
    check([sequence.get(k) for k in ('fps', 'firstFrame', 'endFrame', 'seconds')]
          == [FPS, 0, FRAMES, FRAMES / FPS], 'Native sequence must be 270 frames at 30 fps')
    check([spec.get('width'), spec.get('height')] == [WIDTH, HEIGHT], 'Require native 1280 by 720 frames')
    check(spec.get('frames') == list(range(FRAMES)) and all(type(frame) is int for frame in spec['frames']),
          'Requested frames must be exactly ordered integers 0 through 269')
    views = spec.get('views', [])
    check(len(views) == 2 and set(views) == set(VIEWS), 'Require exactly side and front views')
    outputs = report.get('outputs', [])
    check(isinstance(outputs, list) and len(outputs) == len(VIEWS) * FRAMES, 'Missing or extra reported frames')
    expected = [(camera, frame) for camera in views for frame in range(FRAMES)]
    check([(row.get('camera'), row.get('frame')) for row in outputs] == expected,
          'Native output rows must be unique and ordered by requested view then frame')
    completed = report.get('continuousViews', [])
    check([(row.get('camera'), row.get('frames')) for row in completed] == [(camera, FRAMES) for camera in views],
          'Continuous view completion records differ from requested sequences')
    for row in outputs:
        check(type(row.get('frame')) is int, 'Frame indices must be integers')
        check(row.get('continuousNativeRender') is True and row.get('nominalOriginalFrameTime') is True,
              'Every frame must be a native continuous output')
        check([row.get('width'), row.get('height')] == [WIDTH, HEIGHT], 'Frame dimensions differ')
        check(row.get('pass') == 'fixed' and row.get('set') == 'current', 'Unexpected render pass or set')
        check(type(row.get('bytes')) is int and row['bytes'] > 0, 'Invalid frame size pin')
        check(isinstance(row.get('sha256'), str) and SHA256.fullmatch(row['sha256']), 'Invalid frame hash pin')
        seconds = row.get('sequenceSeconds')
        check(isinstance(seconds, (int, float)) and not isinstance(seconds, bool) and math.isfinite(seconds)
              and abs(seconds - row['frame'] / FPS) < 1e-8, 'Nominal frame timestamp differs')
    return outputs


def validate_capture(report_path, performer):
    report_path = report_path.resolve(strict=True)
    report = json.loads(report_path.read_text(encoding='utf-8-sig'))
    outputs = validate_metadata(report, performer)
    folder = report_path.parent
    expected = set()
    for row in outputs:
        name = f"armbar-{performer}-{row['camera']}-{row['frame']:04d}.png"
        path = Path(row['path']).resolve(strict=True)
        check(path.parent == folder and path.name == name, 'Native frame path escaped its exact report sequence')
        check(path not in expected, 'Repeated native frame file')
        expected.add(path)
        check(path.stat().st_size == row['bytes'] and sha(path) == row['sha256'], 'Native frame pin differs: ' + name)
        with path.open('rb') as stream:
            header = stream.read(33)
        check(len(header) == 33 and header[:8] == b'\x89PNG\r\n\x1a\n'
              and header[8:16] == b'\0\0\0\rIHDR', 'Invalid PNG header: ' + name)
        width, height, depth, color = struct.unpack('>IIBB', header[16:26])
        check((width, height) == (WIDTH, HEIGHT) and depth == 8 and color in (2, 6), 'Unexpected native PNG format: ' + name)
    # Warm-up images are explicitly outside the animation. Everything else in
    # this capture folder must belong to the exact reported pair of sequences.
    on_disk = {p.resolve() for p in folder.glob('*.png')
               if not re.fullmatch(r'warmup-\d+x\d+\.0000\.png', p.name)}
    check(on_disk == expected, 'Unreported/missing PNG sequence files: ' + str(sorted(str(p) for p in on_disk ^ expected)))
    return {'performer': performer, 'report': str(report_path), 'reportSha256': sha(report_path),
            'folder': str(folder), 'framesPerView': FRAMES, 'views': list(VIEWS),
            'nativeSequence': report['sequence']['path'], 'sourceIsDraft': report.get('sourceIsDraft'),
            'structuralValidationOnly': True, 'nativeTimingAndContactAcceptance': False,
            'frames': outputs}


def executable(folder, name):
    path = folder / (name + '.exe' if os.name == 'nt' else name)
    check(path.is_file(), 'Missing media executable: ' + str(path))
    return str(path.resolve())


def run(command, binary=False):
    completed = subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return completed.stdout if binary else completed.stdout.decode('utf-8', errors='replace')


def faststart(path):
    """Read top-level MP4 boxes; do not mistake media bytes for a box name."""
    boxes, size = [], path.stat().st_size
    with path.open('rb') as stream:
        while stream.tell() < size:
            start = stream.tell()
            header = stream.read(8)
            check(len(header) == 8, 'Truncated MP4 box')
            length, kind = struct.unpack('>I4s', header)
            minimum = 8
            if length == 1:
                extra = stream.read(8)
                check(len(extra) == 8, 'Truncated extended MP4 box')
                length, minimum = struct.unpack('>Q', extra)[0], 16
            elif length == 0:
                length = size - start
            check(length >= minimum and start + length <= size, 'Invalid MP4 box length')
            boxes.append(kind)
            stream.seek(start + length)
    check(boxes.count(b'moov') == 1 and b'mdat' in boxes and boxes.index(b'moov') < boxes.index(b'mdat'),
          'Encoded MP4 lacks a fast-start movie index')


def verify_video(ffprobe, path):
    result = json.loads(run([ffprobe, '-v', 'error', '-count_frames', '-show_entries',
        'stream=codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,nb_read_frames:format=duration',
        '-of', 'json', str(path)]))
    check(len(result.get('streams', [])) == 1, 'Expected exactly one silent video stream')
    stream = result['streams'][0]
    check([stream.get(k) for k in ('codec_type', 'codec_name', 'profile', 'pix_fmt', 'width', 'height')]
          == ['video', 'h264', 'High', 'yuv420p', WIDTH, HEIGHT], 'Encoded stream format differs')
    check(Fraction(stream['r_frame_rate']) == FPS and int(stream['nb_read_frames']) == FRAMES,
          'Encoded frame count/rate differs')
    check(abs(float(result['format']['duration']) - FRAMES / FPS) < .001, 'Encoded duration differs')
    faststart(path)
    return result


def encode_pack(inputs, ffbin, output):
    check([entry['performer'] for entry in inputs] == list(PERFORMERS), 'Encoding requires both performer reports')
    check(inputs[0]['report'] != inputs[1]['report'], 'Do not reuse one report as both performers')
    check(inputs[0]['nativeSequence'] == inputs[1]['nativeSequence'], 'Do not mix different native sequence revisions')
    ffmpeg, ffprobe = executable(ffbin, 'ffmpeg'), executable(ffbin, 'ffprobe')
    check(not output.exists(), 'Preserve prior output: choose a fresh pack folder')
    output.mkdir(parents=True)
    receipt = {'status': 'encoding', 'sourceReports': inputs, 'commands': [], 'outputs': [],
               'ffmpegVersion': run([ffmpeg, '-version']).splitlines()[0],
               'ffmpegSha256': sha(Path(ffmpeg)), 'ffprobeSha256': sha(Path(ffprobe)),
               'choreographyReviewed': False, 'publicationAccepted': False,
               'scope': 'Encoding and file validation only; source timing/contact reviews are not inferred.'}
    write(output / 'encode-report.json', receipt)
    entries = []
    try:
        clips = output / 'clips' / MOVE
        clips.mkdir(parents=True)
        for source in inputs:
            performer, folder = source['performer'], Path(source['folder'])
            for view in VIEWS:
                stem = performer + '-' + view
                video, poster = clips / (stem + '.mp4'), clips / (stem + '.webp')
                pattern = str(folder / f'armbar-{performer}-{view}-%04d.png')
                command = [ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', '-n',
                    '-framerate', str(FPS), '-start_number', '0', '-i', pattern,
                    '-frames:v', str(FRAMES), '-an', '-c:v', 'libx264', '-profile:v', 'high',
                    '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'slow', '-threads', '1',
                    '-r', str(FPS), '-movflags', '+faststart', '-map_metadata', '-1', str(video)]
                receipt['commands'].append(command)
                run(command)
                probe = verify_video(ffprobe, video)
                first = folder / f'armbar-{performer}-{view}-0000.png'
                command = [ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-i', str(first),
                    '-frames:v', '1', '-vf', 'format=bgra', '-c:v', 'libwebp', '-lossless', '1',
                    '-compression_level', '6', '-map_metadata', '-1', str(poster)]
                receipt['commands'].append(command)
                run(command)
                def pixels(path):
                    return run([ffmpeg, '-v', 'error', '-nostdin', '-i', str(path), '-frames:v', '1',
                                '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], binary=True)
                check(pixels(first) == pixels(poster), 'Lossless source poster differs from native frame zero')
                entry = {'moveId': MOVE, 'performerSide': performer, 'camera': view,
                    'file': f'{MOVE}/{stem}.mp4', 'bytes': video.stat().st_size, 'sha256': sha(video),
                    'poster': f'{MOVE}/{stem}.webp', 'width': WIDTH, 'height': HEIGHT, 'fps': FPS,
                    'frames': FRAMES, 'durationSeconds': FRAMES / FPS, 'loops': False,
                    'draft': False, 'choreographyReviewed': False, 'posterFrame': 0}
                entries.append(entry)
                receipt['outputs'].append({'entry': entry, 'probe': probe,
                    'posterBytes': poster.stat().st_size, 'posterSha256': sha(poster),
                    'nativeFrameZeroSha256': sha(first), 'posterPixelsEqualNativeFrameZero': True})
                write(output / 'encode-report.json', receipt)
        # Bind the finished encodings to unchanged source data, including the
        # report itself, before making a consumable importer manifest available.
        for source in inputs:
            check(validate_capture(Path(source['report']), source['performer']) == source,
                  'Native input changed during encoding')
        write(output / 'clips' / 'technique-clips.json', entries)
        receipt['status'] = 'encoded_unaccepted_media_pack'
        write(output / 'encode-report.json', receipt)
        return {'status': receipt['status'], 'clips': len(entries), 'manifest': str(output / 'clips' / 'technique-clips.json')}
    except Exception as error:
        receipt.update(status='failed_preserve_partial_output', error=str(error))
        write(output / 'encode-report.json', receipt)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fighter-report', type=Path)
    parser.add_argument('--opponent-report', type=Path)
    parser.add_argument('--ffbin', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--validate-only', action='store_true', help='Check supplied native files without encoding or writing a pack')
    args = parser.parse_args()
    paths = [(side, getattr(args, side + '_report')) for side in PERFORMERS]
    check(any(path for _, path in paths), 'Supply at least one native report')
    if not args.validate_only:
        check(all(path for _, path in paths) and args.ffbin and args.output,
              'Encoding needs --fighter-report, --opponent-report, --ffbin and a fresh --output')
    else:
        check(args.output is None, '--validate-only writes no pack; omit --output')
    inputs = [validate_capture(path, side) for side, path in paths if path]
    if args.validate_only:
        print(json.dumps({'status': 'structural_validation_only_not_timing_or_contact_acceptance',
            'completePerformerPair': len(inputs) == 2, 'missingPerformers': [side for side, path in paths if not path],
            'sources': [{key: value for key, value in entry.items() if key != 'frames'} for entry in inputs],
            'filesValidated': sum(len(entry['frames']) for entry in inputs), 'encoded': False,
            'publicationAccepted': False, 'choreographyReviewed': False}, indent=2))
    else:
        print(json.dumps(encode_pack(inputs, args.ffbin.resolve(), args.output.resolve()), indent=2))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        print('Armbar pack failed: ' + str(error), file=sys.stderr)
        if isinstance(error, subprocess.CalledProcessError) and error.stderr:
            print(error.stderr.decode('utf-8', errors='replace'), file=sys.stderr)
        sys.exit(1)
