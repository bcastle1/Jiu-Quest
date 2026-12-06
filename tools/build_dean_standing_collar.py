"""Measure Dean's side-camera collar against the registered black and white native gi exposures."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from standing_capture_geometry import read_canvas, source_shot, validate_camera


SEQUENCE = '/Game/StandingPortrait_20261206_v4a/LS_StandingReference'
# These two windows enclose the photographed rear collar tips and shoulder folds.
SHOULDERS = {'lead': [544,234,77,59], 'other': [1013,216,44,45]}


def read_native(folder):
    result, report = (json.loads((folder/name).read_bytes()) for name in ('job-result.json','report.json'))
    if not result['ok'] or report['status'] != 'complete':
        raise ValueError(f'Incomplete native collar capture: {folder}')
    validate_camera(report,'side',SEQUENCE)
    return folder, result, report


def fragment(record, name, box):
    path, digest, state = source_shot(*record,'side',name)
    geometry = {role: value['allBonesSha256'] for role,value in state['roles'].items()}
    return read_canvas(path,digest,'side',box).astype(float), digest, geometry


def shoulder(plain_dark, plain_white, dean_dark, dean_white):
    cloth = (plain_white-plain_dark).mean(axis=2)
    missing = cloth-(dean_white-dean_dark).mean(axis=2)
    ratio = missing/np.maximum(cloth,1)
    # A matched black/white material signal distinguishes a genuine fabric
    # fold from the adjacent opening where the bare neck belongs.
    seed = (cloth>70)&(missing>42)&(ratio>.39)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(np.uint8(seed))
    selected = np.r_[False,stats[1:,cv2.CC_STAT_AREA]>=3][labels]
    selected = cv2.dilate(np.uint8(selected),np.ones((3,3),np.uint8))
    feather = np.clip((cloth-20)/45,0,1)*np.clip((missing-6)/37,0,1)*np.clip((ratio-.06)/.55,0,1)
    return np.uint8(np.rint(255*feather*selected))


def build(common, white, output):
    records = read_native(common), read_native(white)
    output.mkdir(parents=True,exist_ok=True)
    measurements = {'sequence':SEQUENCE,'camera':'side','roles':{}}
    for role,box in SHOULDERS.items():
        dark,dark_hash,standard_pose = fragment(records[0],'ref__base',box)
        light,light_hash,standard_white_pose = fragment(records[0],f'ref__{role}-gi-white',box)
        black,black_hash,dean_pose = fragment(records[0],f'mixed__{role}-dean',box)
        lit,lit_hash,dean_white_pose = fragment(records[1],f'mixedwhite__{role}-dean',box)
        if standard_pose!=standard_white_pose or dean_pose!=dean_white_pose:
            raise ValueError(f'The {role} collar moved between its native lighting exposures')
        matte = Image.fromarray(shoulder(dark,light,black,lit))
        bounds = matte.getbbox()
        if not bounds or bounds[0]<1 or bounds[1]<1 or bounds[2]>=box[2] or bounds[3]>=box[3]:
            raise ValueError(f'The {role} shoulder measurement is empty or clipped: {bounds}')
        file = output/f'{role}.png'
        matte.crop(bounds).save(file)
        measurements['roles'][role] = {
            'box':[box[0]+bounds[0],box[1]+bounds[1],bounds[2]-bounds[0],bounds[3]-bounds[1]],
            'file':file.name,'sha256':hashlib.sha256(file.read_bytes()).hexdigest(),
            'sources':{'standardBlack':dark_hash,'standardWhite':light_hash,'deanBlack':black_hash,'deanWhite':lit_hash}}
    (output/'measurements.json').write_text(json.dumps(measurements,indent=2)+'\n',encoding='utf8')
    print(json.dumps(measurements))


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('common',type=Path)
    parser.add_argument('white',type=Path)
    parser.add_argument('output',type=Path,nargs='?',default=Path(__file__).resolve().parent/'assets/dean-standing-v4a')
    args=parser.parse_args()
    build(args.common,args.white,args.output)
