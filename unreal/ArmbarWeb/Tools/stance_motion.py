"""Bake single-athlete guards and the paired greeting onto the technique rig.

python Tools/stance_motion.py --reference <directory of private Unreal capture reports>
The folder layout is in REPORTS. The input GLB and outputs stay under Local.
UE positions in the reports are centimetres. Work in right-handed GLB axes
(X left, Y up, Z forward) until the final conversion to the game's palette.
"""
import argparse
import json
from pathlib import Path

import numpy as np

from library_motion import Athlete, Rig, mv, smooth, turn, unit
from pack_armbar import Armbar, AXES, ROOT
from render_storage import prepare_output


REPORTS = {
    "wrestling": "native/ClaudeLookProof/moving-front/report.json",
    "sumo": "sumo-native/ClaudeLookRenders/side-full/report.json",
    "sambo": "named-native/ClaudeLookRenders/final-sambo-fighter-side/report.json",
    "boxing": "boxer/reports/side.json",
    "karate": "karate/ClaudeLookRenders/final-karate/report.json",
    "greeting": "native/ClaudeLookProof/moving-greeting/report.json",
}
COUNT = {"wrestling": 86, "sumo": 86, "sambo": 86, "boxing": 77,
         "karate": 86, "muay_thai": 70, "greeting": 79}
HALF_SEPARATION = 87.
X, Y, Z = np.eye(3)
SIDES = (("l", 1), ("r", -1))
# Upper back flexion and each clavicle's forward roll and drop in degrees.
# The leading shoulder reaches into the guard, the rear one stays relaxed.
#                 back    left      right
GUARD = {
    "wrestling": (5,   (28, 11), (31, 18)),
    "sumo":      (9,   (28, 13), (30, 16)),
    "sambo":     (4,   (25, 14), (30, 11)),
    "boxing":    (6,   (31,  9), (28, 13)),
    "karate":    (3,   (24, 11), (20, 16)),
    "muay_thai": (4,   (29, 10), (26, 14)),
}


def vec(x, y, z):
    return np.stack(np.broadcast_arrays(x, y, z), axis=-1)


def norm(v):
    return np.linalg.norm(v, axis=-1)


def rotate(axis, degrees):
    axis = unit(np.asarray(axis))
    x, y, z = np.moveaxis(axis, -1, 0)
    skew = np.stack((vec(0, -z, y), vec(z, 0, -x), vec(-y, x, 0)), -2)
    angle = np.deg2rad(degrees)[..., None, None]
    return np.eye(3) + np.sin(angle) * skew + (1 - np.cos(angle)) * (skew @ skew)


def aim(direction, pole):
    along = unit(direction)
    across = unit(np.cross(along, pole))
    return np.stack((along, across, np.cross(along, across)), -1)


def blend(a, b, t):
    return a + (b - a) * np.asarray(t)[..., None]


def pulse(t, start, up, down, end):
    return smooth(start, up, t) * (1 - smooth(down, end, t))


def read_tracks(folder, name, times):
    """Resample the native actor's joint landmarks with a cyclic cubic spline."""
    records = json.loads((folder / REPORTS[name]).read_bytes())["captures"]
    poses = [r["state"]["roles"]["Attacker"]["worldJoints"] for r in records]
    first = poses[0]
    origin = (np.array(first["foot_l"]) + first["foot_r"]) * [.5, .5, 0]
    yaw = rotate(Y, 45 if name == "sumo" else 0)
    if name == "greeting":
        u = times * (len(poses) - 1)
        idx = lambda k: np.clip(k, 0, len(poses) - 1)
    else:
        u = times * len(poses) * (2 if len(poses) == 54 else 1)
        idx = lambda k: k % len(poses)
    frame = u.astype(int)
    t = (u - frame)[:, None]
    tracks = {}
    for key in first:
        values = (np.array([r[key] for r in poses]) - origin)[:, AXES] * [-1, 1, -1]
        a, b, c, d = (values[idx(frame + offset)] for offset in (-1, 0, 1, 2))
        tracks[key] = mv(yaw, b + .5*t*((c-a) + t*((2*a-5*b+4*c-d) + t*(3*(b-c)+d-a))))
    return tracks


def thai(t):
    """The 87-frame guard in docs/unreal-stances.md has two lead-leg lifts."""
    k = 87 * t
    tap = pulse(k, 8, 17, 18, 29)
    check = pulse(k, 45, 57, 60, 75)
    weight = pulse(k, 3, 15, 20, 32) * .65 + pulse(k, 39, 54, 63, 79)
    phase = np.pi * 2 * t
    reach = pulse(k, 28, 41, 42, 54)
    p = vec(-2 - 11*weight, 86 + 2.8*weight + .8*np.sin(4*phase), -4 - 11*weight)
    tracks = {"pelvis": p, "head": p + vec(-1, 65, 9 + 4*check)}
    for side, s in SIDES:
        tracks["thigh_"+side] = p + s*vec(10, 0, 4)
        tracks["upperarm_"+side] = p + s*vec(16, 0, 6) + [0, 48, 6]
        tracks["lowerarm_"+side] = p + vec(s*19, 33, 19+4*s)
        tracks["hand_"+side] = p + vec(s*(10.5 + check), 56 + 2*s + np.sin(phase*3+s),
                                         30 + 5*s + (6*reach if s == 1 else 0) + check*3)
        tracks["calf_"+side] = p + vec(18*s, -34, 21+11*s)
        tracks["foot_"+side] = vec(16*s, 9, np.full_like(t, s*23))
        tracks["ball_"+side] = tracks["foot_"+side] + ([1, -8, 14] if s == 1 else [-7, -8, 12])
    tracks["lift"] = tap*.24 + check
    tracks["advance"] = 2 * pulse(k, 10, 24, 52, 69)
    return tracks


def pose_tracks(folder, name):
    t = np.arange(COUNT[name]) / (COUNT[name] - int(name == "greeting"))
    if name == "muay_thai":
        q = thai(t)
    else:
        q = read_tracks(folder, name, t)
    if name == "greeting":
        # Return to the exact neutral phase of the loop, including the fingers.
        neutral = read_tracks(folder, "wrestling", np.zeros_like(t))
        q = {k: blend(neutral[k], v, pulse(t, 0, .19, .78, 1)) for k, v in q.items()}
    base = "wrestling" if name == "greeting" else name
    wave = np.pi * 2 * t
    breath = np.sin(wave)
    rock = np.sin(2*wave)
    shift = vec(1.35*breath, .5*breath, .85*rock)
    if base == "boxing":
        shift += vec(1.8*rock, -.45*np.sin(4*wave), 1.25*breath)
    for k in list(q):
        if k.startswith(("hand", "pelvis", "thigh", "head", "upperarm", "lowerarm")):
            q[k] += shift
        if k.startswith("hand"):
            s = 1 if k.endswith("l") else -1
            q[k] += vec(.7*s*rock, .9*s*breath, 1.25*s*rock)
    q["head"] += vec(.85*rock, .65*breath, .6*breath)
    if base == "sambo":
        q["hand_r"][:, 2] -= 3.5
    q["pelvis"][:, 1] -= {"sambo": 2., "karate": 4., "wrestling": 2.}.get(base, 1.)
    if base == "wrestling":
        for side, s in SIDES:
            q["hand_"+side] += [5*s, 2, 10]
    if base == "sumo":
        for side, s in SIDES:
            q["hand_"+side] += [0, 5, 8]
    if base == "boxing":
        q["hand_l"] += [5., 3., 3.]
        q["hand_r"] += [-1., 3., 2.]
    if base == "karate":
        q["hand_l"] += [0, -1., -7.]
        q["hand_r"] += [2, 6., 8.]
    if name == "greeting":
        rise = pulse(t, .03, .22, .65, .89)
        q["pelvis"][:, 1] -= rise * 5.
        q["pelvis"][:, 2] -= 10*rise
        q["head"][:, 2] -= 5*rise
        q["hand_l"] = blend(q["hand_l"], q["pelvis"] + [24, 9, 20], pulse(t, .06, .22, .69, .94))
        q["hand_r"] = blend(q["hand_r"], q["pelvis"] + [-15, 19, 39], pulse(t, .56, .68, .82, .96))
    return q, t


class Stance(Athlete):
    def __init__(self, rig, name, tracks, time):
        self.rig, self.frames = rig, len(time)
        self.pos, self.rot = {}, {}
        self.q, self.t = tracks, time
        self.base = "wrestling" if name == "greeting" else name
        self.greeting = name == "greeting"
        self.reach = pulse(time, .17, .39, .43, .63) if self.greeting else time*0
        self.rest_cm = {k: v[:3, 3]*100 for k, v in rig.rest.items()}
        self.soles()
        self.core()
        for side, s in SIDES:
            self.leg(side, s)
            self.arm(side, s)
        self.pos = {k: v*.01 for k, v in self.pos.items()}

    def attach(self, joint, parent, rot):
        self.rot[joint] = rot
        self.pos[joint] = self.pos[parent] + mv(self.rot[parent], self.rest_cm[joint]-self.rest_cm[parent])

    def soles(self):
        # Rotate the ankle about a fixed metatarsal, leaving the toes planted.
        for side, s in SIDES:
            foot, ball = "foot_"+side, "ball_"+side
            sole = self.q[ball] - self.q[foot]
            angle = np.rad2deg(np.arctan2(sole[:, 0], sole[:, 2]))
            yaw = rotate(Y, angle if self.greeting else np.full(self.frames, angle.mean()))
            lift = (self.q[foot][:, 1] - 9.1).clip(0, 6)
            if self.greeting:
                lift *= 1. - .5*pulse(self.t, .01, .2, .75, .99)
                lift += (pulse(self.t, .11, .18, .19, .26) +
                         pulse(self.t, .75, .81, .82, .89)) * (4 if s < 0 else 0)
            plant = self.q[foot].copy()
            if not self.greeting:
                plant[:] = plant.mean(axis=0)
            plant[:, 1] = 7.1
            plant[:, 2] *= {"karate": .84, "sambo": .88}.get(self.base, 1.)
            if self.base == "sumo":
                plant[:, 0] *= .88
            offset = self.rest_cm[ball] - self.rest_cm[foot]
            self.rot[ball] = yaw @ rotate(X, -4)
            self.pos[ball] = plant + mv(self.rot[ball], offset)
            self.rot[foot] = yaw @ rotate(X, -4 + 4.1*lift)
            self.pos[foot] = self.pos[ball] - mv(self.rot[foot], offset)
            if self.base == "muay_thai" and s > 0:
                # Keep the lower leg folded under the knee through the check.
                amt = self.q["lift"]
                self.pos[foot][:, 2] += self.q["advance"]
                self.pos[foot] = blend(self.pos[foot], self.q["pelvis"] + [23, -46, 25], amt)
                self.rot[foot] = yaw @ rotate(X, -4 + 46*amt)
                self.rot[ball] = self.rot[foot]
                self.pos[ball] = self.pos[foot] + mv(self.rot[foot], offset)
            if self.greeting and s < 0:
                step = 4*(pulse(self.t, .1, .18, .19, .25)+pulse(self.t, .74, .81, .82, .88))
                self.pos[foot][:, 1] += step
                self.pos[ball][:, 1] += step

    def core(self):
        q = self.q
        p = q["pelvis"].copy()
        def yaw(pair):
            d = q[pair+"_l"] - q[pair+"_r"]
            return -np.rad2deg(np.arctan2(d[:, 2], d[:, 0]))
        slope = q["head"] - p
        lean = np.rad2deg(np.arctan2(slope[:, 2], slope[:, 1])) - 1.
        tilt = np.rad2deg(np.arctan2(-slope[:, 0], slope[:, 1]))*.7
        hips = yaw("thigh")
        chest = yaw("upperarm")*.85 + 19*self.reach
        def posture(bend, spin, roll):
            return rotate(Z, tilt*roll) @ rotate(X, bend*lean) @ rotate(Y, spin)
        self.rot["pelvis"] = posture(.65, hips, .4)
        for side, _ in SIDES:
            thigh = "thigh_"+side
            ankle = self.pos["foot_"+side]
            hip = mv(self.rot["pelvis"], self.rest_cm[thigh]-self.rest_cm["pelvis"])
            horizontal = (p+hip-ankle)[:, [0, 2]]
            limit = np.sqrt(np.maximum(0, 87.7**2 - (horizontal**2).sum(-1)))
            p[:, 1] = np.minimum(p[:, 1], ankle[:, 1] + limit - hip[:, 1])
        self.pos["pelvis"] = p
        self.attach("spine_01", "pelvis", posture(.94, hips*.6+chest*.4, .85))
        self.attach("spine_02", "spine_01", posture(1.11, hips*.25+chest*.75, 1))
        # Round the upper back above the planted base. Keep the head aimed
        # independently so the chin clears the lapels as the guard comes in.
        bend = GUARD[self.base][0]
        self.attach("spine_03", "spine_02", rotate(X, bend) @ posture(1.14, chest, 1))
        self.attach("neck_01", "spine_03", rotate(X, 10) @ posture(.43, chest*.45, .65))
        face = -np.rad2deg(np.arctan2(self.pos["neck_01"][:, 0],
                                     2*HALF_SEPARATION - 2*self.pos["neck_01"][:, 2]))
        tuck = {"boxing": 7, "muay_thai": 5, "wrestling": 3, "sambo": 3}.get(self.base, 2)
        self.attach("Head", "neck_01", rotate(Y, face) @ rotate(X, tuck + .5*np.sin(2*np.pi*self.t)))
        self.bias = self.pos["pelvis"] - q["pelvis"]

    def solve(self, a, b, c, target, pole, front):
        """Solve a two-link chain with the captured bend plane and rig lengths."""
        delta = target - self.pos[a]
        axis = unit(delta)
        first = self.rest_cm[b] - self.rest_cm[a]
        last = self.rest_cm[c] - self.rest_cm[b]
        d = np.clip(norm(delta), abs(norm(first) - norm(last))+.1, norm(first)+norm(last)-.25)
        along = (d*d + first@first - last@last)/(2*d)
        perp = unit(pole - axis*(pole*axis).sum(-1, keepdims=True))
        reach = np.sqrt(np.maximum(0, first@first - along**2))
        self.pos[b] = self.pos[a] + along[:, None]*axis + reach[:, None]*perp
        self.pos[c] = self.pos[a] + d[:, None]*axis
        self.rot[a] = aim(self.pos[b]-self.pos[a], front*perp) @ aim(first, Z).T
        self.rot[b] = aim(self.pos[c]-self.pos[b], front*perp) @ aim(last, Z).T

    def leg(self, side, s):
        thigh, calf, foot = [k+"_"+side for k in ("thigh", "calf", "foot")]
        self.attach(thigh, "pelvis", None)
        pole = self.q[calf] - .5*(self.q[thigh] + self.q[foot])
        if self.base == "sumo":
            pole = .55*pole + [s*11, 0, 6]
        if self.base == "muay_thai" and s > 0:
            pole = blend(pole, [8, 12, 35], self.q["lift"])
        self.solve(thigh, calf, foot, self.pos[foot], pole, 1)

    def arm(self, side, s):
        clav, arm, elbow, hand = [k+"_"+side for k in ("clavicle", "upperarm", "lowerarm", "hand")]
        closed = self.base in ("boxing", "karate", "muay_thai")
        touch = self.reach if s < 0 else self.t*0
        protract, drop = GUARD[self.base][1 if s > 0 else 2]
        # Move the shoulder socket before solving the elbow and wrist. The
        # greeting lifts the reaching side as the knuckles meet.
        shoulder = rotate(Z, -s*(drop - 8*touch)) @ rotate(Y, -s*(protract + 6*touch))
        self.attach(clav, "spine_03", self.rot["spine_03"] @ shoulder)
        self.attach(arm, clav, None)
        target = self.q[hand] + self.bias
        pole = self.q[elbow] - .5*(self.q[arm] + self.q[hand])
        pole += [2*s, -2, 0]
        if closed:
            pole[:, 0] = s*(np.abs(pole[:, 0])*.5 + 5)
        if self.greeting:
            pole = blend(pole, [s*8, -16, -17], pulse(self.t, .04, .16, .84, .97))
            if s < 0:
                target = blend(target, self.pos[arm]+[10, -4, 27], pulse(self.t, .08, .21, .58, .75))
                target = blend(target, [-2, 130, HALF_SEPARATION-13.5], touch)
                pole = blend(pole, [-5, -23, -3], touch)
        self.solve(arm, elbow, hand, target, pole, -1)

        # Preserve a straight wrist through most of the guard. Turn the forearm
        # partway with the palm, so the sleeve tapers without a wrist kink.
        forearm = unit(self.pos[hand] - self.pos[elbow])
        palm = vec(-s, -.42 if not closed else 0, -.24)
        if self.base in ("boxing", "muay_thai"):
            forward = vec(-.1*s, 1, .18)
        elif self.base == "karate":
            forward = vec(-.15*s, .1, 1)
        elif self.base == "sumo":
            forward = vec(-.15*s, -.55, 1.)
        else:
            forward = vec(-.22*s, .18, 1.)
        forward = blend(np.broadcast_to(forward, forearm.shape), Z, touch)
        hand_dir = mv(turn(forearm, forward, 24 + 18*touch), forearm)
        hand_rot = turn(mv(self.rot[elbow], s*X), hand_dir, 85) @ self.rot[elbow]
        up = mv(hand_rot, -Y)
        desired = unit(palm - hand_dir*(palm*hand_dir).sum(-1, keepdims=True))
        twist = np.rad2deg(np.arctan2((hand_dir*np.cross(up, desired)).sum(-1),
                                      (up*desired).sum(-1))).clip(-78, 78)
        self.rot[elbow] = rotate(forearm, twist*.4) @ self.rot[elbow]
        self.rot[hand] = rotate(hand_dir, twist) @ hand_rot
        curl = self.t*0 + (.96 if closed else .21)
        if self.greeting and s < 0:
            curl += .76*pulse(self.t, .08, .24, .58, .76)
        self.fingers(side, s, hand, curl)

    def fingers(self, side, s, hand, curl):
        for i, digit in enumerate(("index", "middle", "ring", "pinky")):
            previous = hand
            for segment, degrees in enumerate((72, 91, 58), 1):
                joint = f"{digit}_{segment:02}_{side}"
                flex = degrees*curl + i*(1-curl)*3
                local = rotate(Z, -s*flex)
                if segment == 1:
                    local = rotate(Y, s*(i-1.5)*3.6*(1-curl)) @ local
                self.attach(joint, previous, self.rot[previous] @ local)
                previous = joint
        prev = hand
        for segment, goal in enumerate(((3.1, -1.65, 1.45), (2., -1.5, -2.4), (.65, -.5, -2.7)), 1):
            joint = f"thumb_{segment:02}_{side}"
            child = f"thumb_{segment+1:02}_{'leaf_' if segment == 3 else ''}{side}"
            raw = self.rest_cm[child] - self.rest_cm[joint]
            vector = blend(raw, np.array(goal)*[s, 1, 1], curl)
            self.attach(joint, prev, self.rot[hand] @ turn(np.broadcast_to(raw, vector.shape), vector, 135))
            prev = joint

    def vertices(self, names):
        mask = np.isin(self.rig.joints, [self.rig.names.index(k) for k in names]).any(axis=1)
        probes = self.rig.points[mask]
        palette = self.palette()
        result = np.zeros((self.frames, len(probes), 3))
        for j, w in zip(self.rig.joints[mask].T, self.rig.weights[mask].T):
            result += np.einsum("fvij,vj->fvi", palette[:, j], probes*w[:, None])
        return result * 100

    def finish(self):
        if self.greeting:
            right = [k for k in self.pos if k.endswith("_r") and k.startswith(("index", "middle", "ring", "pinky"))]
            knuckles = self.vertices(right)
            tip = knuckles[np.arange(self.frames), knuckles[:, :, 2].argmax(axis=1)]
            adjustment = vec(-tip[:, 0], 0, HALF_SEPARATION-tip[:, 2]) * self.reach[:, None]**5
            self.shift_hand("r", adjustment*.01)
        for side, _ in SIDES:
            parts = ["foot_"+side, "ball_"+side]
            low = self.vertices(parts)[:, :, 1].min(axis=1)
            dy = .04-low
            if self.base == "muay_thai" and side == "l" or self.greeting and side == "r":
                dy = np.maximum(0., dy) + np.minimum(0., dy)*(1-smooth(.2, 1.5, low))
            for k in parts:
                self.pos[k][:, 1] += dy*.01
        out = self.palette()[:, :, AXES, :][..., [0, 2, 1, 3]]
        out[..., 3] *= 100
        return np.ascontiguousarray(out, dtype="<f4")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--asset", type=Path, default=ROOT/"Local/armbar.glb")
    parser.add_argument("--output", type=Path, default=ROOT/"Local/stances")
    args = parser.parse_args()
    rig = Rig(Armbar(args.asset))
    prepare_output(args.output, dedicated=args.output == ROOT / "Local/stances")
    for name in COUNT:
        actor = Stance(rig, name, *pose_tracks(args.reference, name))
        result = actor.finish()
        if name == "greeting":
            result[[0, -1]] = np.load(args.output/"wrestling.npy", allow_pickle=False)[0]
        if not np.isfinite(result).all():
            raise ValueError("Non-finite joint transform in " + name)
        np.save(args.output/(name+".npy"), result, allow_pickle=False)
        print(name, len(result), flush=True)


if __name__ == "__main__":
    main()
