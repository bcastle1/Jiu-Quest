"""Register the game's shared feminine gi shape to an actual projected skeletal pose."""
import json
from pathlib import Path

import numpy as np

REFERENCE = json.loads(Path(__file__).with_name("standing_feminine_fit.json").read_text())


def axes(joints):
    pelvis = np.asarray(joints["pelvis"], dtype=float)[:2]
    shoulder = np.mean([joints["upperarm_l"][:2],joints["upperarm_r"][:2]],axis=0)
    height = np.linalg.norm(shoulder-pelvis)
    if not np.isfinite(height) or height < 18:
        raise ValueError("Cannot register the torso from these projected joints")
    up = (shoulder-pelvis)/height
    right = np.array([-up[1],up[0]])
    if right[0] < 0:
        right = -right
    return pelvis, np.column_stack((right,up)), height


def hand_fits(joints, height):
    """Project a soft-edged rectangle around each posed palm and its fingertips."""
    hands = []
    digits = ("index", "middle", "ring", "pinky", "thumb")
    for side in ("l", "r"):
        # Archived captures can omit the finger chains for one or both hands.
        if any(f"{digit}_0{n}_{side}" not in joints for digit in digits for n in (1, 2, 3)):
            continue
        wrist = np.asarray(joints["hand_" + side][:2])
        fingers = []
        for digit in digits:
            bones = [np.asarray(joints[f"{digit}_0{n}_{side}"][:2]) for n in (1, 2, 3)]
            # The native distal joint is at the base of the fingertip.
            fingers.extend([*bones, bones[2] + .85 * (bones[2] - bones[1])])
        axis = np.mean(fingers, axis=0) - wrist
        length = np.linalg.norm(axis)
        axis = axis / length if length > 1 else np.array([1., 0.])
        basis = np.stack((axis, [-axis[1], axis[0]]))
        local = (np.array([wrist, *fingers]) - wrist) @ basis.T
        pad = max(3., height * .032)
        low, high = local.min(axis=0) - pad, local.max(axis=0) + pad
        center = wrist + ((low + high) / 2) @ basis
        half = (high - low) / 2
        feather = max(4., height * .048)
        extent = (half + feather) @ np.abs(basis)
        start = np.maximum([0, 0], np.floor(center - extent)).astype(int)
        end = np.minimum([1620, 1080], np.ceil(center + extent)).astype(int)
        if np.all(end > start):
            rounded = lambda point: [round(float(n), 4) for n in point]
            hands.append({"box": [*start.tolist(), *(end-start).tolist()],
                          "wrist": rounded(wrist), "center": rounded(center),
                          "axis": rounded(axis), "half": rounded(half),
                          "feather": round(feather, 4)})
    return hands


def body_fit(role, camera, site_joints, facing=None, frontness=None, back=None):
    """Return site-space {box,points,light}; dx,dy are destination minus source.

    site_joints maps lowercase Unreal joint names to projected x,y pixels.
    frontness is zero in profile, one when the near or far chest faces the camera.
    """
    ref = REFERENCE["joints"][role]
    old_origin, old_axes, old_height = axes(ref)
    origin, basis, height = axes(site_joints)
    scale = height/old_height
    side = 1 if role == "lead" else -1
    if facing is None:
        noseward = np.asarray(site_joints["head"][:2]) - (
            np.asarray(site_joints["upperarm_l"][:2])+np.asarray(site_joints["upperarm_r"][:2]))/2
        facing = np.sign(noseward[0]) if abs(noseward[0]) > 7 else side
    if frontness is None:
        frontness = .78 if camera == "front" else 0.
    if back is None:
        back = camera == "front" and role == "lead"
    frontness = float(np.clip(frontness,0,1))
    symmetry = np.diag([1 if facing == side else -1,1])
    transform = scale*basis@symmetry@old_axes.T
    points,lights=[],[]
    reference_scale = REFERENCE["referenceSiteScale"]

    def place(row, coefficient, light=False):
        x,y,rx,ry = row[:4]
        center = origin + transform@(reference_scale*np.array([x,y])-old_origin)
        radii = np.sqrt((transform**2) @ (reference_scale*np.array([rx,ry]))**2)
        if light:
            return [*center,*radii,row[4]*coefficient]
        displacement = coefficient*transform@(reference_scale*np.asarray(row[4:6]))
        return [*center,*radii,*displacement]

    if frontness < 1:
        old = REFERENCE["poses"][role]
        points.extend(place(row,1-frontness) for row in old["points"])
        if not back:
            lights.extend(place(row,1-frontness,True) for row in old["light"])
    if frontness > 0:
        # Across the torso, the native Creator shape tapers most at the waist,
        # follows the hem into the upper thigh and lowers the shoulder caps slightly.
        # Neck, head, feet and hands stay registered to their native skeleton.
        width = abs(np.dot(np.subtract(site_joints["upperarm_l"][:2],site_joints["upperarm_r"][:2]),basis[:,0]))
        width = float(np.clip(width*1.18,height*.51,height*.94))
        for direction in (-1,1):
            for level,across,rx,ry,inward,down in (
                (.99,.52,.27,.24,.043,.043), (.81,.54,.30,.26,.024,.01),
                (.55,.52,.28,.31,.035,0), (.27,.48,.32,.30,.042,0),
                (-.04,.50,.32,.22,-.008,0), (-.27,.52,.37,.27,-.022,-.006)):
                center = origin + basis@np.array([direction*width*across,level*height])
                offset = basis@np.array([-direction*width*inward,-height*down])*frontness
                radii = np.sqrt((basis**2)@np.array([width*rx,height*ry])**2)
                points.append([*center,*radii,*offset])
            if not back:
                for level,gain in ((.77,.066),(.63,-.090)):
                    center = origin+basis@np.array([direction*width*.225,level*height])
                    lights.append([*center,width*.21,height*.105,gain*frontness])
    if not all(np.isfinite(row).all() for row in [*points,*lights]):
        raise ValueError("Invalid camera body adjustment")
    bound = np.asarray([item[:4] for item in [*points,*lights]])
    lower=np.maximum([0,0],np.floor((bound[:,:2]-bound[:,2:]).min(axis=0))).astype(int)
    upper=np.minimum([1620,1080],np.ceil((bound[:,:2]+bound[:,2:]).max(axis=0))).astype(int)
    if frontness == 0:
        left,top,right,bottom = REFERENCE["poses"][role]["area"]
        corners = np.asarray([origin+transform@(reference_scale*np.array([x,y])-old_origin)
                              for x in (left,right) for y in (top,bottom)])
        lower = np.maximum(lower,np.rint(corners.min(axis=0)).astype(int))
        upper = np.minimum(upper,np.rint(corners.max(axis=0)).astype(int))
    fit = {"box": [int(lower[0]),int(lower[1]),int(upper[0]-lower[0]),int(upper[1]-lower[1])],
            "points":[[round(float(n),3) for n in row] for row in points],
            "light":[[round(float(n),4) for n in row] for row in lights]}
    hands = hand_fits(site_joints, height)
    if hands:
        fit["hands"] = hands
    return fit
