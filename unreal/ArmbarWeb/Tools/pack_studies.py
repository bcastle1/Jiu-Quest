"""Build private UE playback assets and the web film index from synchronized palettes."""
import json
import struct

import numpy as np
from gi_bends import ARMS, LEGS, cloth_rotations, compress_on_mat, fit_posted_hands
from pack_armbar import AXES, FPS, ROOT, Armbar
from render_storage import prepare_output
from rotoedge import MOUNT, study_index
from technique_cuffs import fit_cuff_contacts, fit_limb_pivots, share_wrist_twist
from technique_neck import fit_necks
from technique_shoulders import fit_shoulders

REPO = ROOT.parents[1]
MOTIONS = ROOT / "Local/motions"
DATA = ROOT / "Content/Playback"


def smooth(track, width):
    weights = np.exp(-.5 * (np.arange(-width, width + 1) / (width * .45)) ** 2)
    weights /= weights.sum()
    return np.apply_along_axis(lambda x: np.convolve(np.pad(x, width, mode="edge"), weights, "valid"), 0, track)


def basis(yaw, pitch):
    y, p = np.radians([yaw, pitch])
    eye = np.array([np.cos(y)*np.cos(p), np.sin(y)*np.cos(p), np.sin(p)])
    right = np.array([np.sin(y), -np.cos(y), 0])
    return np.stack([right, np.cross(right, eye), eye], axis=1)


def joints(asset, motion):
    rest = []
    for skin in asset.doc["skins"]:
        mat = asset.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
        rest.extend(np.linalg.inv(mat)[:, AXES, 3] * 100.)
    return (motion[:, :len(rest)] @ np.column_stack([rest, np.ones(len(rest))])[:, :, None])[..., 0]


def angle(asset, motion, name):
    # Pick a stable side with both heads visible and hands in front of the trunks.
    if name == "hip-toss":
        return 18, 16
    if name == "trap-roll-escape":
        return 153, 24
    if name == "elbow-escape-fish-hook":
        # See the near ankle lift and the lower leg slide underneath it.
        return 185, 23
    if name == MOUNT:
        return 25, 32
    xyz = joints(asset, motion[::4])
    pitch = 21 if np.max(xyz[:, :, 2]) > 148 else 33
    if name in ("kimura-guard", "americana-armlock", "purple-omoplata", "straight-armlock-guard", "triangle-choke"):
        pitch = 40
    def score(yaw):
        p = xyz @ basis(yaw, pitch)
        separation = np.minimum(np.linalg.norm(p[:, 54, :2] - p[:, 119, :2], axis=-1), 50).mean()
        hands = p[:, [8, 32, 73, 97], None]
        torsos = p[:, None, [1, 3, 4, 54, 66, 68, 69, 119]]
        hidden = ((hands[..., 2] < torsos[..., 2] - 4)
                  & (np.linalg.norm(hands[..., :2] - torsos[..., :2], axis=-1) < 17))
        apparent = np.linalg.norm(p[:, 3, :2] - p[:, 68, :2], axis=-1).mean()
        return separation + .4 * apparent - 42 * np.any(hidden, axis=2).mean()
    return max(range(9, 360, 15), key=score), pitch


def camera(asset, vertices, motion, slug):
    yaw, pitch = angle(asset, motion, slug)
    axes = basis(yaw, pitch)
    # Subsample across all garment and skin primitives. Track the envelopes
    # rather than one athlete so a reversal never leaves the frame.
    v = vertices[::19]
    rest = np.column_stack([v["position"], np.ones(len(v), np.float32)])
    world = np.empty((len(motion), len(v), 3), np.float32)
    for i in range(len(motion)):
        transforms = motion[i, v["joints"]]
        world[i] = np.einsum("ijkl,il,ij->ik", transforms, rest, v["weights"])
    box = world @ axes
    centre = smooth(.5 * (box.max(1) + box.min(1)), 16)
    q = box - centre[:, None, :]
    # Project at 37 degrees, leaving room at the bottom for playback controls.
    edge = np.maximum(abs(q[:, :, 0]) / 1.45, abs(q[:, :, 1]))
    need = (edge + .335 * q[:, :, 2]).max(1) + 4
    radius = np.maximum(74, need * 1.30)
    lead = np.lib.stride_tricks.sliding_window_view(np.pad(radius, 10, mode="edge"), 21).max(1)
    radius = np.maximum(smooth(lead, 21), radius * .99)
    centre[:, 1] -= radius * .042
    return yaw, pitch, np.column_stack([centre @ axes.T, radius]).astype("<f4")


def frame_finish(slug, track, yaw, pitch):
    """Follow the lead's crown on mount and the high ankles in the triangle."""
    if slug not in (MOUNT, "triangle-choke"):
        return
    frame = np.arange(len(track))

    def ease(start, end):
        t = np.clip((frame - start) / (end - start), 0, 1)
        return t * t * (3 - 2 * t)

    # Pan along the camera's up axis, measured in framing radii. Keep the
    # recorded distance and angle through the roll and the final hold.
    if slug == MOUNT:
        lift = .183 * (1 - ease(116, 158))
    else:
        lift = .085 * (1 - ease(81, 112)) + .145 * ease(150, 220)
    track[:, :3] += (lift * track[:, 3])[:, None] * basis(yaw, pitch)[:, 1]


def main():
    from gi_contact import PairedSleeves
    from gi_grips import Grips
    from gi_hair import PairedHair
    from gi_self_contact import clear_arms
    from americana_grip import camera as americana_camera, fit as fit_americana_grip
    from grip_transfers import fit_transfers
    from guillotine_grip import fit_guillotine
    from hand_clearance import clear_self_contacts
    from hand_transitions import fit_hand_transitions
    from kimura_grip import fit as fit_kimura_grip
    from leg_contacts import fit_legs_and_feet
    from library_parts import build_wardrobe, publish
    from library_style import add_eyes
    from mat_support import fit_support
    from rear_choke_grip import fit_rear_choke, fit_rear_choke_nape
    from rear_takedown_grip import fit as fit_rear_takedown_grip
    from source_holds import follow_source
    from technique_contacts import PairedContacts
    from technique_holds import fit_holds
    from technique_wrist_grips import fit_wrist_grips
    takes = json.loads((MOTIONS / "index.json").read_text(encoding="utf8"))
    studies = study_index(takes, FPS)
    for study in studies:
        path = MOTIONS / (study["slug"] + ".npy")
        if not path.is_file():
            raise FileNotFoundError(path)
    rig = Armbar(ROOT / "Local/armbar.glb")
    prepare_output(DATA, dedicated=True)
    inventory = {}
    grip_surfaces = {}
    samples, jacket, faces, pants = build_wardrobe(rig, inventory, grip_surfaces=grip_surfaces)
    sleeves = PairedSleeves(rig, jacket, faces)
    hair = PairedHair(DATA / "Wardrobe", sleeves.sleeves, grip_surfaces["dressed-body"])
    opponents = PairedContacts(DATA / "Wardrobe", sleeves.sleeves)
    grips = Grips(rig, sleeves, DATA / "Wardrobe", grip_surfaces)
    upper = PairedSleeves(rig, grip_surfaces["upper-sleeves"], faces)
    contact = {"body": grip_surfaces["dressed-body"]}
    sleeve_grips = Grips(rig, upper, DATA / "Wardrobe", contact)
    draped = PairedSleeves(rig, grip_surfaces["draped"], faces)
    cloth_grips = Grips(rig, draped, DATA / "Wardrobe", contact)
    print(f"Packed {len(inventory)} wardrobe parts", flush=True)
    for row in studies + [{"slug": MOUNT, "title": "Straight Arm Lock"}]:
        slug = row["slug"]
        motion = rig.palette() if slug == MOUNT else np.load(MOTIONS / (slug + ".npy"), allow_pickle=False)
        if slug != MOUNT and len(motion) != row["frames"]:
            raise ValueError(f"Motion index frame count mismatch for {slug}")
        motion = fit_shoulders(rig, motion, samples)
        palette = np.ascontiguousarray(add_eyes(rig, motion, detailed=True), dtype="<f4")
        if palette.shape[1] != 134 or samples["joints"].max() >= palette.shape[1] or not np.isfinite(palette).all():
            raise ValueError(f"Invalid joint data in {slug}")
        # Measure the Fish Hook plant before cuff alignment changes the ankle.
        support_ref = palette.copy() if slug == "elbow-escape-fish-hook" else None
        if support_ref is not None:
            # Populate the knee and ankle seam pivots for the undressed leg targets.
            cloth_rotations(rig, support_ref, LEGS)
        # Keep the authored mount synchronized with its opening orbit.
        if slug != MOUNT:
            fit_limb_pivots(rig, palette)
        yaw, pitch, track = camera(rig, samples, palette, slug)
        cloth_rotations(rig, palette, ARMS)
        compress_on_mat(palette, jacket, ARMS)
        sleeves.fit(palette)
        # Use the fitted wrists to check knee clearance after sleeve contact.
        cloth_rotations(rig, palette, LEGS)
        # Preserve the source knee and heel heights before the gi is fitted.
        if slug == MOUNT:
            support_ref = palette.copy()
        compress_on_mat(palette, pants, LEGS)
        fit_posted_hands(rig, palette)
        grips.fit(palette, slug)
        # Keep the chosen side of each hold and the existing finger curl.
        sleeve_grips.finish(palette, opening=slug == MOUNT, precise=True,
                            fish_hook=slug == "elbow-escape-fish-hook")
        if slug == "guillotine-defense":
            # The lower hand slides along the wearer's jacket as the hips
            # turn. Use the final hem weights and shoulder blend here.
            dressed = Grips(rig, sleeves, DATA / "Wardrobe", contact)
            dressed.finish(palette[153:176], precise=True, posture=True)
        # Check both hands, both sleeves and mat clearance against the
        # finished folds once the path of the grip has been established.
        cloth_grips.finish(palette, opening=slug == MOUNT, precise=True, posture=True,
                           fish_hook=slug == "elbow-escape-fish-hook")
        # Resolve the neck against the finished lapels without changing the
        # camera or the initial grip solve. Aim the eyes from the new sockets
        # and clear the moving hands from the faces before publishing.
        release = fit_necks(rig, palette, grip_surfaces["draped"], cloth_grips.core, slug, cloth_grips.sleeves)
        palette = add_eyes(rig, palette[:, :130], detailed=True, chin_release=release)
        cloth_grips.finish(palette, opening=slug == MOUNT, precise=True, posture=True,
                           fish_hook=slug == "elbow-escape-fish-hook")
        hair.fit(palette, slug)
        share_wrist_twist(rig, palette, slug)
        fit_cuff_contacts(palette, slug, sleeves.sleeves)
        palette = opponents.fit(palette, slug)
        palette = clear_arms(opponents, palette, slug)
        # Restore sustained grips against the final dressed surfaces.
        if slug == "rear-naked-choke":
            palette = fit_rear_choke(rig, opponents, palette)
        if slug == "kimura-guard":
            palette = fit_kimura_grip(rig, opponents, palette)
        palette = fit_wrist_grips(rig, opponents, palette, slug)
        palette = fit_holds(opponents, palette, slug)
        if slug == "guillotine-choke":
            palette = fit_guillotine(rig, opponents, palette, motion)
        palette = follow_source(rig, opponents, palette, slug, motion)
        palette = fit_transfers(opponents, palette, slug)
        palette = fit_legs_and_feet(opponents, palette, slug, motion, DATA / "Wardrobe")
        palette = fit_support(opponents, palette, slug, DATA / "Wardrobe", support_ref)
        if slug == "rear-naked-choke":
            palette = fit_rear_choke_nape(opponents, palette)
        if slug == "rear-takedown":
            # Keep the original camera track and framing. Face the clasp
            # so the partner's side doesn't obscure it at the waist.
            yaw, pitch = 82, 19
            palette = fit_rear_takedown_grip(rig, opponents, palette)
        if slug == "americana-armlock":
            palette = fit_americana_grip(palette)
            yaw, pitch, track = americana_camera(track)
        # The last grip and support fits can introduce sharp turns during
        # transfers and leave the lead wrist trapped against the gi.
        palette = fit_hand_transitions(palette, slug)
        clear_self_contacts(slug, palette)
        frame_finish(slug, track, yaw, pitch)
        # Geometry mode 2 assembles the selected parts at runtime. Fixed
        # topology counts are unused in this mode.
        header = struct.pack("<4sIIfIII64sffI", b"JQAB", 2, len(palette), FPS,
                             3, 3, palette.shape[1], row["title"].encode("ascii"), yaw, pitch, 2)
        data = header + track.tobytes() + palette.tobytes()
        (DATA / (slug + ".take")).write_bytes(data)
        inventory["take-" + slug] = publish("take-" + slug, data)
        print(f"{slug} {len(palette)} frames", flush=True)
    (REPO / "src/unreal/studyAssets.json").write_text(
        json.dumps(inventory, indent=2, sort_keys=True) + "\n", encoding="utf8", newline="\n")
    (REPO / "src/unreal/techniqueStudies.json").write_text(
        json.dumps(studies, indent=2) + "\n", encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
