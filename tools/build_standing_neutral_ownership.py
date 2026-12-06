"""Measure which actor occupies every pixel of a neutral camera, including areas of overlap."""
import argparse
from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from build_standing_head_cutouts import reference_canvas
from build_standing_hairstyles import publish, read_json


def owner(original, lead, other, room):
    pair, left, right, background = (im.astype(np.float32) for im in (original,lead,other,room))
    lead_change = np.max(np.abs(left-background),axis=2)
    other_change = np.max(np.abs(right-background),axis=2)
    delta = right-left
    strength = np.sum(delta*delta,axis=2)
    observed = (np.sum((pair-left)*delta,axis=2)/np.maximum(1,strength)).clip(0,1)
    # The rendered overlap determines ownership wherever both isolated actors
    # are visible. Empty hall takes the nearest actor, giving larger grooms
    # space while removing the former hair whenever the player picks shaved.
    seen = (np.maximum(lead_change,other_change)>10) & (strength>210)
    left_exact = np.uint8(~(seen & (observed<.25)))
    right_exact = np.uint8(~(seen & (observed>.75)))
    left_dist = cv2.distanceTransform(left_exact,cv2.DIST_L2,5)
    right_dist = cv2.distanceTransform(right_exact,cv2.DIST_L2,5)
    extension = ((left_dist-right_dist+1)/2).clip(0,1)
    confidence = ((strength-125)/165).clip(0,1)*(np.maximum(lead_change,other_change)>7)
    return np.uint8(np.rint(255*(confidence*observed+(1-confidence)*extension)))


def run(view, sources, output, scratch):
    source = {k:reference_canvas(sources[k],view) for k in ("original","lead-isolated","other-isolated","room")}
    alpha = owner(source["original"],source["lead-isolated"],source["other-isolated"],source["room"])
    image = Image.new("RGBA",(alpha.shape[1],alpha.shape[0]),"white")
    image.putalpha(Image.fromarray(alpha))
    output.parent.mkdir(parents=True,exist_ok=True)
    buffer=BytesIO()
    image.save(buffer,format="WEBP",lossless=True,method=6)
    publish(output,buffer.getvalue())
    scratch.mkdir(parents=True,exist_ok=True)
    for role,background in (("lead","other-isolated"),("other","lead-isolated")):
        Image.fromarray(source[background]).save(scratch/f"{role}-background.png")


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("camera",choices=("side","front"))
    for name in ("sources","output","scratch"):
        parser.add_argument(name,type=Path)
    args=parser.parse_args()
    run(args.camera,read_json(args.sources),args.output,args.scratch)
