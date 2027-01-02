"""Bake Classic mat corrections after the paired contact and sleeve passes.

Use the same environment as legacy_contacts.py. Run python tools/legacy_mat.py
with optional move IDs, or add --check to measure the published poses for
both body shapes at quarter-key intervals. Only the JSON ships with Vite.
"""

import argparse
import json
import subprocess

import clarabel
import numpy as np
from scipy import sparse

from legacy_contacts import BUILD, D, N, ROOT, Scene, fitted

TRACKS = ROOT / "tools/legacy_mat.json"
MAT = 0.007 + 0.04 / 2  # DojoStage.cs
ARTICULATED = {
    "closed_guard", "mount", "guard_pull", "guard_pass", "side_control",
    "single_leg", "trap_roll_escape",
}


def start(scene, d, weights):
    # Use the same world-space root, spine, neck, arms, thighs and knees
    # as legacy_contacts.py. Choose the correct side of the partner before
    # solving so a buried foot cannot take a shortcut through the other leg.
    if scene.name == "side_control":
        d[:, 0, 3:5, 0] = [0.52, -0.52]  # post with hands apart
        d[:, 0, 0, 1] = -0.05
    if scene.name not in ("mount", "closed_guard"):
        return []
    guard = scene.name == "closed_guard"
    upper, lower = int(guard), int(not guard)
    for joint, weight in [(1, 0.6), (2, 0.25)]:
        k = lower * (D // 2) + 3 * joint
        weights[k, k] = weight
    d[:, upper, 0, 1] = 0.115 - scene.centers[::4, upper, 7, 1]
    d[:, upper, 7:9, 0] = 1.58
    d[:, upper, 5:7, 0] = -0.20
    d[:, upper, 1, 0] = 0.23
    d[:, lower, 0, 1] = -0.035
    d[:, lower, 1, 0] = 0.095
    if guard:
        d[:, upper, 0, 0] = -0.19
        d[:, upper, 0, 2] = 0.20
        d[:, upper, 5:7, 2] = [0.14, -0.14]
        d[:, lower, 5:9] = [
            [1.18, 0.51, 0.23], [1.18, -0.51, -0.23],
            [-0.97, -1.03, -0.06], [-1.21, 1.03, 0.06],
        ]
    else:
        d[:, upper, 0, 0] = 0.12
        d[:, upper, 0, 2] = 0.18
        d[:, upper, 5:7, 2] = [0.40, -0.40]
        d[:, lower, 5:7, 0] = 0.12

    # Ground both knees, the partner's back and the back of the head.
    def support(actor, labels):
        return np.array([scene.labels.index(n) for n in labels]) + actor * scene.count

    return [
        support(upper, ["GiPantsMesh4", "GiPantsMesh5"]),
        support(upper, ["GiPantsMesh104", "GiPantsMesh105"]),
        support(lower, [f"GiJacket{i}" for i in range(9, 17)]),
        support(lower, ["Hair0", "Body1"]),
    ]


def solve(scene):
    f = scene.count_keys
    eye = sparse.eye(f, format="csr")
    v = eye[1:] - eye[:-1]
    a = v[1:] - v[:-1]
    # Preserve grip and relative height during takedowns. Dampen velocity
    # and acceleration of the correction, leaving the original timeline.
    weights = np.repeat([25., 25., 100., 25., 25., 1., 1., .22, .22], 3)
    weights[1] = 5
    if scene.name == "side_control":
        weights[9:15] = .2
    if scene.name == "single_leg":
        weights[3:6] = 2
    penalty = np.diag(np.tile(weights, 2))
    if scene.name in ("single_leg", "trap_roll_escape"):
        delta = np.eye(D)[1] - np.eye(D)[1 + D // 2]
        penalty += np.outer(delta, delta) * 3
    d = np.zeros((f, 2, N, 3))
    supports = start(scene, d, penalty)
    goal = d.copy()
    cost = sparse.kron(eye + 7 * (v.T @ v) + 50 * (a.T @ a), sparse.csc_matrix(penalty), format="csc")
    st = clarabel.DefaultSettings()
    st.verbose = False
    st.direct_solve_method = "qdldl"
    st.max_threads = 1
    st.tol_gap_abs = st.tol_gap_rel = st.tol_feas = 1e-5

    floor = len(scene.pairs) - 2 * scene.count
    scene.margin[floor:] = .041
    for group in supports:
        scene.margin[floor + group] = 1.
    for step in range(38):
        m = scene.pose(scene.interpolate(d))
        h = scene.contacts(m)
        err = np.where(h["b"] < 0, MAT + .003, .004) - h["gap"]
        peak = err.max(initial=0)
        if supports:
            # Add the opposite half-space for the lowest point in each
            # support region, keeping it within 7 mm of the mat.
            targets = []
            for group in supports:
                block = np.flatnonzero(np.isin(h["pair"], group + floor)).reshape(scene.F, -1)
                targets.extend(block[np.arange(scene.F), h["gap"][block].argmin(axis=1)])
            down = h[targets].copy()
            down["n"] *= -1
            stretch = down["gap"] - (MAT + .007)
            if step >= 16 and peak < .0017 and stretch.max() < .005:
                break
            h, err = np.r_[h, down], np.r_[err, stretch]
        elif step >= 14 and peak < .0017:
            break
        mask = err > -.009
        h, err = h[mask], err[mask]
        # Distribute intermediate contacts over the bracketing keys.
        j = scene.jac(m, h)
        ii, jj = np.nonzero(j)
        t = scene.time[h["f"][ii]]
        i = t.astype(int)
        w = t - i
        use = w > 0
        values = j[ii, jj]
        J = sparse.csc_matrix((
            np.r_[values * (1 - w), values[use] * w[use]],
            (np.r_[ii, ii[use]], np.r_[jj + D * i, (jj + D * i + D)[use]]),
        ), shape=(len(h), d.size))
        pressure = min(60000, 70 * 1.85**step)
        relax = max(0, min(.32, (17 - step) * .055))
        P = sparse.block_diag([cost, sparse.eye(len(h)) * pressure])
        A = sparse.hstack([-J, -sparse.eye(len(h))], format="csc")
        c = np.r_[relax * (cost @ (d - goal).ravel()), np.zeros(len(h))]
        result = clarabel.DefaultSolver(
            sparse.triu(P, format="csc"), c, A, -err, [clarabel.NonnegativeConeT(len(h))], st
        ).solve()
        if result.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
            raise ValueError(result.status)
        u = np.array(result.x[:d.size]).reshape(d.shape)
        limits = np.array([.088, .14, .1, .19, .19, .14, .14, .23, .23])
        lim = np.linalg.norm(u, axis=-1) / limits
        d += u / np.maximum(1, lim.max(axis=(1, 2)))[:, None, None, None]
    else:
        raise ValueError(f"{scene.name} mat solve did not converge")
    return np.rint(d.reshape(-1, D) * 10000).astype(int).tolist()


def bake(name):
    scene = Scene(fitted(name, True), True)
    if name in ARTICULATED:
        return solve(scene)
    # Both actors move together. The seated choke has a separate belt
    # adjustment at publication so only the body sets the shared height.
    floor = scene.floor
    if name == "rear_naked_choke":
        floor = floor[:, np.array(scene.labels) != "Belt0"]
    return int(np.ceil(1000 * (MAT + .0015 - floor.min())))


def check(name):
    # Exercise the same route as the player, including panel and skin fits.
    path = BUILD / (name + ".glb")
    code = """
import animationCastModels from './tools/vite_animation_cast.mjs';
import {writeFileSync} from 'node:fs';
const plugin = animationCastModels();
const version = JSON.parse(plugin.config().define.__JQ_ANIMATION_CAST_VERSION__);
plugin.configureServer({middlewares:{use(serve) {
  serve({url:'/animations/'+version+'/Bjj/'+process.argv[1]+'.glb'},
    {setHeader(){}, end(bytes){writeFileSync(process.argv[2],bytes)}}, err=>{throw err||Error()});
}}});
"""
    subprocess.run(["node", "--input-type=module", "-e", code, name, str(path)], check=True, cwd=ROOT)
    scene = Scene(path, True)
    h = scene.contacts(scene.base)
    if scene.floor.min() < MAT or np.any((h["b"] >= 0) & (h["gap"] <= 0)):
        raise ValueError(f"{name} intersects the mat or the partner")
    print(name, scene.F, "poses clear", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("names", nargs="*")
    args = parser.parse_args()
    moves = sorted(json.loads((ROOT / "public/animations/bjj/manifest.json").read_text())["animations"])
    tracks = json.loads(TRACKS.read_text())
    for name in args.names or moves:
        if name not in moves:
            parser.error("Unknown move " + name)
        if args.check:
            check(name)
        else:
            tracks[name + ".glb"] = bake(name)
    if not args.check:
        data = ",\n".join(
            f'  "{key}": ' + json.dumps(value, separators=(",", ":"))
            for key, value in sorted(tracks.items())
        )
        TRACKS.write_text("{\n" + data + "\n}\n", encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
