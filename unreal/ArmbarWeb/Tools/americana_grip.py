"""Seat both Americana monkey grips against the moving wrists at 24 fps."""

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.spatial.transform import Rotation, Slerp

from gi_bends import ARMS
from gi_contact import CLOTH_SLOTS
from library_motion import turn, unit
from technique_contacts import N, deform, ease
from technique_cuffs import fit_wrist_roll


SEAT = 99
# Contact adjustments in cm to the lead's right shoulder, elbow, wrist
# on entry (65 to 79) and in the fully seated grip at frame 99. Throughout
# the finish, the elbow and wrist follow the captured arm as a group.
_ENTRY = np.array([
    [-0.0010, 0.0020, 0.0000, -0.0990, 0.1420, 0.0480, -0.0690, 0.0550, -0.0340],
    [-0.0140, 0.0180, 0.0010, -0.5160, 0.7660, 0.2430, -0.3480, 0.2280, -0.1060],
    [-0.0510, 0.0530, -0.0010, -1.1330, 1.7290, 0.5200, -0.7210, 0.2820, -0.1140],
    [-0.1170, 0.0890, -0.0060, -1.7600, 2.7140, 0.7930, -1.0330, -0.0250, -0.0820],
    [-0.2150, 0.0900, -0.0090, -2.3020, 3.4920, 1.0250, -1.1950, -0.5620, 0.0140],
    [-0.3530, 0.0100, -0.0020, -2.7640, 3.9840, 1.2140, -1.2570, -1.0780, 0.0810],
    [-0.5492, -0.1859, 0.0189, -3.2907, 4.2379, 1.3796, -1.3681, -1.4443, 0.1342],
    [-0.8026, -0.4926, 0.0419, -3.8772, 4.4047, 1.5447, -1.6091, -1.4521, 0.3366],
    [-1.0726, -0.8228, 0.0338, -4.4570, 4.5832, 1.6283, -1.6613, -1.5212, 0.5180],
    [-1.3001, -1.0209, -0.0623, -4.9667, 4.9880, 1.5836, -1.0956, -2.1131, 0.4616],
    [-1.4958, -1.0711, -0.2705, -5.4219, 5.6632, 1.3556, -0.4548, -2.5608, 0.4130],
    [-1.6916, -1.0343, -0.5861, -5.7869, 6.3231, 0.8374, 0.5086, -3.0523, 0.2546],
    [-1.8851, -0.9284, -1.0033, -6.2152, 7.0264, 0.0746, 1.6526, -3.5420, 0.0009],
    [-2.0148, -0.6925, -1.5130, -6.7269, 7.7030, -0.8913, 2.2770, -3.6598, -0.1129],
    [-2.0838, -0.3914, -2.0654, -7.4593, 8.4282, -1.8670, 1.9145, -3.2547, -0.0091],
    [-3.4861, 3.4829, -3.5272, -10.5055, 0.5664, -3.0426, 0.3566, 4.1624, 1.8179],
]).reshape(-1,3,3)
_SHOULDER = np.array([
    [-2.1338, -0.1016, -2.5752],
    [-2.1997, 0.1025, -2.9766],
    [-2.2899, 0.1922, -3.2344],
    [-2.3835, 0.1919, -3.3378],
    [-2.4861, 0.0794, -3.2900],
    [-2.5952, -0.1653, -3.1224],
    [-2.6866, -0.4244, -2.8708],
    [-2.7264, -0.6309, -2.6124],
    [-2.6544, -0.7690, -2.4444],
    [-2.4916, -0.8070, -2.3755],
    [-2.3530, -0.8364, -2.3732],
    [-2.2909, -0.8988, -2.3964],
    [-2.2971, -0.9744, -2.4180],
    [-2.3110, -0.9869, -2.4461],
    [-2.2684, -0.8713, -2.5441],
    [-2.1289, -0.5099, -2.8150],
    [-1.8723, 0.3449, -3.3880],
    [-1.3835, 1.8828, -4.3753],
    [-2.4857, 2.7692, -4.3181],
    [-3.4861, 3.4829, -3.5272],
    [-4.1956, 3.7662, -2.9083],
    [-4.4987, 3.6474, -3.2328],
    [-4.7173, 3.0766, -3.3532],
    [-4.9396, 2.4952, -2.8068],
    [-4.9318, 2.0545, -1.8416],
    [-4.4278, 1.9568, -1.1518],
    [-3.0868, 2.3633, -1.5362],
    [-1.7057, 2.0860, -2.0008],
    [-1.7518, 0.7275, -1.6918],
    [-1.8821, -0.0385, -1.4546],
    [-1.9320, -0.3628, -1.2401],
    [-1.8363, -0.4954, -1.1025],
    [-1.7087, -0.4949, -0.9681],
    [-1.6390, -0.4466, -0.8118],
    [-1.6567, -0.3912, -0.6356],
    [-1.7240, -0.3386, -0.4624],
    [-1.7311, -0.2750, -0.3408],
    [-1.5669, -0.2500, -0.3404],
    [-1.3140, -0.1951, -0.3909],
    [-1.0439, -0.1202, -0.4530],
])

def _thread(src):
    if len(src) != 120:
        raise ValueError("Expected the 120-frame Americana take")
    t = np.arange(len(src))
    out = src.copy()
    a = np.array([-46.30115, -40., 142.54688])
    b = np.array([-70.64872, -39.24, 142.54688])
    elbow = src[:, 31] @ np.r_[a, 1.]
    wrist = src[:, 32] @ np.r_[b, 1.]
    left = src[:, 8] @ np.r_[70.64873, b[1], 142.54689, 1.]
    shaft = unit((src[:, 7] @ [46.30115, -40., 142.54688, 1.]) - left)

    # Follow the moving forearm across the palm. Give the arm time to
    # slide through before rolling the fingers down over the wrist.
    y = unit(shaft * [1., 1., .2])
    x = unit(np.cross(y, [0., 0., 1.]))
    basis = np.stack([x, y, np.cross(x, y)], axis=2)
    basis = basis @ Rotation.from_euler("y", 63., degrees=True).as_matrix()
    hand = src[:, 32, :, :3]
    swing = Rotation.from_matrix(basis @ hand.astype(float).transpose(0, 2, 1)).as_rotvec()
    rotation = Rotation.from_rotvec(ease(t, 70, 82)[:, None] * swing).as_matrix()
    target = left - (rotation @ hand) @ [-11.4, 2., -10.3]
    reach = ease(t, 74, 84)[:, None]
    end = wrist * (1. - reach) + reach * target

    # The reused cloth controls are not phalanges. Keep the hand and all
    # five digits together around the moved pivot and refit its forearm.
    digits = [j for j in range(32, 53) if j not in CLOTH_SLOTS]
    posed = src[:, digits].astype(float)
    posed[..., 3] -= wrist[:, None]
    posed = rotation[:, None] @ posed
    posed[..., 3] += end[:, None]
    out[:, digits] = posed
    forearm = turn(wrist - elbow, end - elbow, 180) @ src[:, 31, :, :3].astype(float)
    axis = b - a
    forearm += (end - elbow - forearm @ axis)[:, :, None] * (axis / (axis @ axis))
    out[:, 31, :, :3] = forearm
    out[:, 31, :, 3] = end - forearm @ b
    fit_wrist_roll(out, "americana-armlock", 32, a, b)
    out[:69] = src[:69]

    offsets = np.zeros((len(src), 2, N, 3))
    offsets[80:, 0, 6] = _SHOULDER
    offsets[np.r_[65:80, SEAT], 0, 6:9] = _ENTRY
    return deform(out, offsets)

# Approximate bind-space centres of the moving phalanges, in palette
# order. Keep the digit transforms rigid through the approach.
_JOINTS = np.array([
    [-81.57,-35.04,141.16], [-85.65,-35.09,141.11], [-88.54,-35.15,141.12],
    [-81.68,-37.55,141.22], [-85.99,-37.62,141.34], [-89.02,-37.73,141.44],
    [-80.28,-42.52,141.29], [-83.72,-42.67,141.54], [-86.39,-43.01,141.54],
    [-81.18,-40.32,141.49], [-85.15,-40.32,141.43], [-88.15,-40.46,141.35],
    [-74.17,-35.43,139.91], [-76.65,-33.73,137.71], [-80.33,-32.65,135.88],
])


def _rest(side):
    return np.array([side*46.30115, -40., 142.54688]), np.array([
        70.64873 if side > 0 else -70.64872, -39.24, 142.54689 if side > 0 else 142.54688
    ])


def _point(pose, joint):
    elbow, wrist = _rest(-1 if joint in (31, 32) else 1)
    return pose[:,joint] @ np.r_[wrist if joint in (8, 32, 73) else elbow, 1.]


def _turn(pose, ids, angles, pivot):
    motion = pose[:,ids].astype(float)
    motion[...,3] -= pivot[:,None]
    motion = Rotation.from_rotvec(angles).as_matrix()[:,None] @ motion
    motion[...,3] += pivot[:,None]
    pose[:,ids] = motion


def _seat(pose):
    # Open the first knuckles for the wrist to enter. At the fitted
    # reference frame, the palm and the pad of each digit make contact.
    t = np.arange(len(pose))
    for i, j in enumerate([33,37,41,45]):
        pivot = pose[:,j] @ np.r_[_JOINTS[i*3], 1.]
        hinge = unit(pose[:,j,:,1])
        angle = np.radians(24.) * ease(t,73,82)
        angle[SEAT] += [-.00569965, -.03869539, .03039514, .04174396][i]
        _turn(pose, slice(j,j+3), hinge * angle[:,None], pivot)
    seat = pose[SEAT:SEAT+1]
    _turn(seat, slice(49,52), [[.13240530, -.19914803, -.07065867]],
          seat[:,49] @ np.r_[_JOINTS[12],1.])
    ids = [j for j in range(32,53) if j not in CLOTH_SLOTS]
    _turn(seat, ids, [[-.03925151, .16568913, .03701324]], _point(seat,32))
    delta = np.zeros((1,2,N,3))
    delta[0,0,8] = [.08394822,.47912516,-.07155536]
    _compression(seat, np.array([.08]))
    seat[:] = deform(seat,delta)


def _compression(pose, pressure):
    a, b = _rest(-1)
    direction = unit(b-a)
    forearm = pose[:,31,:,:3].astype(float)
    trim = pressure[:,None,None] * (forearm @ (np.eye(3)-np.outer(direction,direction)))
    pose[:,31,:,:3] = forearm - trim
    pose[:,31,:,3] += trim @ b


def _pin(pose):
    # Weighted rigid alignment of the two left forearms. The pinned
    # wrist follows its original path exactly before the mat allowance.
    pivots = np.stack([_point(pose,j) for j in (7,8,72,73)],axis=1)
    weights = np.array([1.,4.,1.,6.])
    centered = pivots - np.average(pivots,axis=1,weights=weights)[:,None]
    cov = centered.transpose(0,2,1) @ (centered[SEAT]*weights[:,None])
    u,_,v = np.linalg.svd(cov)
    u[:,:,2] *= np.linalg.det(u@v)[:,None]
    rot = u @ v
    return rot, pivots[:,3] - rot @ pivots[SEAT,3]


def _swing(start, target, fraction):
    rel = Rotation.from_matrix(target @ start.transpose(0,2,1)).as_rotvec()
    return Rotation.from_rotvec(rel*fraction[:,None]).as_matrix() @ start


def _carry(pose):
    t = np.arange(len(pose))
    h = ease(t,72,80)
    rot, offset = _pin(pose)
    out = pose.copy()
    for actor,side,j in [(0,-1,32),(0,1,8),(1,1,73)]:
        a,b = _rest(side)
        elbow, wrist = _point(pose,j-1), _point(pose,j)
        target = offset + rot @ wrist[SEAT]
        goal = offset + rot @ elbow[SEAT]
        end = wrist + h[:,None]*(target-wrist)
        mid = elbow + h[:,None]*(goal-elbow)
        old = pose[:,j,:,:3].astype(float)
        new = _swing(old,rot @ old[SEAT],h)
        if j == 32:
            # Start on frame 72, after the half turn, so the wrist rolls
            # over the grip along the anatomical side of the arc.
            turns = Rotation.from_matrix([old[72], new[80]])
            new[73:80] = Slerp([72,80],turns)(t[73:80]).as_matrix()
        out[:,j,:,:3] = new
        out[:,j,:,3] = end - new @ b
        ids = [k for k in range(j+1,j+21) if k%65 not in CLOTH_SLOTS]
        for k, point in zip(ids, _JOINTS * [-side,1.,1.]):
            # Blend in hand space about the phalanx pivot, so the
            # fingers never shrink through a rotation of the hand.
            local = old.transpose(0,2,1) @ pose[:,k,:,:3]
            rel = (old.transpose(0,2,1) @ ((pose[:,k]@np.r_[point,1.])-wrist)[...,None])[...,0]
            axes = new @ _swing(local,np.broadcast_to(local[SEAT],local.shape),h)
            center = rel + h[:,None]*(rel[SEAT]-rel)
            out[:,k,:,:3] = axes
            out[:,k,:,3] = end + (new @ center[...,None])[...,0] - axes @ point
        axis = b-a
        forearm = pose[:,j-1,:,:3].astype(float)
        mat = forearm + h[:,None,None]*(rot@forearm[SEAT]-forearm)
        mat += (end-mid-mat@axis)[:,:,None]*(axis/(axis@axis))
        out[:,j-1,:,:3] = mat
        out[:,j-1,:,3] = end-mat@b
        shift = mid-elbow
        out[:,j-2,:,0] += shift / (side*(46.30115-21.2))
        out[:,j-2,:,3] -= shift*(21.2/(46.30115-21.2))
        for k in ARMS[0 if side==1 else 1][1:-1]:
            out[:,actor*65+k,:,3] += shift
    out[:73] = pose[:73]
    return out


def _open_thumb(src):
    """Let the thumb settle next to the index without cutting through it."""
    out = src.copy()
    basis = src[:,32,:,:3].astype(float)
    local = basis[SEAT].T @ [.30,.125,-.48]
    angle = (basis@local)*ease(np.arange(len(src)),73,80)[:,None]
    pivot = src[:,49] @ np.r_[_JOINTS[12],1.]
    _turn(out,slice(49,52),angle,pivot)
    return out


# Clearance keys at 24 fps, frames 71 through 79. These guide the
# fingertips around the outside of the wrist before the clasp closes.
# Elbow and wrist deltas in cm, followed by radial sleeve compression.
_REACH = np.array([
    [-0.002068, 0.017931, 0.010906, -0.108427, -0.326223, -0.446882, 0.000139],
    [-0.005479, 0.047537, 0.028918, -0.408397, -0.778397, -1.110301, 0.000504],
    [-0.009578, 0.083166, 0.050602, -0.773684, -1.362649, -1.884921, 0.001192],
    [-0.013703, 0.119087, 0.072476, -1.092245, -2.069551, -2.658953, 0.002258],
    [-0.017099, 0.148736, 0.090543, -1.220440, -2.928315, -3.329319, 0.003634],
    [-0.018826, 0.163889, 0.099792, -1.145423, -3.752149, -3.708819, 0.004994],
    [-0.017652, 0.153776, 0.093655, -0.859221, -4.302996, -3.563720, 0.005559],
    [-0.011956, 0.104180, 0.063453, -0.644411, -4.057874, -2.495220, 0.003872],
    [-0.005041, 0.043927, 0.026756, -0.298508, -2.018715, -0.690743, 0.001628],
])

# World rotation vector at the wrist, first knuckle bends in palette
# order, and world rotation vector at the thumb base, all in radians.
_CURL = np.array([
    [0.015619, 0.004034, 0.029010, 0.008921, 0.007995, -0.006542, 0.004016, -0.002112, 0.020938, -0.007396],
    [0.039580, -0.001963, 0.092764, 0.022610, 0.022221, -0.018195, 0.010784, -0.012772, 0.039319, 0.002692],
    [0.071309, -0.009370, 0.169159, 0.037032, 0.041131, -0.033707, 0.019024, -0.029527, 0.059340, 0.023447],
    [0.109933, -0.011667, 0.238246, 0.047668, 0.062885, -0.051581, 0.027055, -0.050524, 0.081666, 0.050807],
    [0.156202, -0.000510, 0.274389, 0.046458, 0.084598, -0.069477, 0.032342, -0.072595, 0.104379, 0.080076],
    [0.201041, 0.018358, 0.269828, 0.038505, 0.101352, -0.083401, 0.031051, -0.090201, 0.121940, 0.104374],
    [0.234419, 0.035612, 0.216806, 0.027428, 0.109378, -0.086734, 0.017641, -0.094197, 0.123838, 0.112909],
    [0.242387, 0.019171, 0.141571, 0.015884, 0.102693, -0.069194, 0.010755, -0.070600, 0.093065, 0.089282],
    [0.165753, -0.010113, 0.061221, 0.006049, 0.071419, -0.031545, 0.028945, -0.031240, 0.041226, 0.040516],
])


def _approach(out):
    frames = out[71:80]
    delta = np.zeros((len(frames), 2, N, 3))
    delta[:, 0, 7:9] = _REACH[:, :6].reshape(-1, 2, 3)
    hand = deform(frames, delta)
    ids = [j for j in range(32, 53) if j not in CLOTH_SLOTS]
    _turn(hand, ids, _CURL[:, :3], _point(hand, 32))
    for i, j in enumerate([33, 37, 41, 45, 49]):
        pivot = hand[:, j] @ np.r_[_JOINTS[i*3], 1.]
        angle = _CURL[:, 7:] if j == 49 else unit(hand[:, j, :, 1]) * _CURL[:, 3+i, None]
        _turn(hand, slice(j, j+3), angle, pivot)
    _compression(hand, _REACH[:, 6])
    frames[:] = hand


def _thumb(pose, hand, rotations):
    """Rotate each thumb segment and its children about the moving joint."""
    points = _JOINTS[12:] * ([-1, 1, 1] if hand == 8 else [1, 1, 1])
    basis = pose[:, hand, :, :3].astype(float)
    for i, point in enumerate(points):
        j = hand + 17 + i
        pivot = pose[:, j] @ np.r_[point, 1.]
        angles = (basis @ rotations[:, i, :, None])[..., 0]
        _turn(pose, slice(j, hand + 20), angles, pivot)


def _monkey_grips(pose):
    """Carry both thumbs beside the index fingers in palm space at 24 fps."""
    t = np.arange(len(pose))
    # The pinning hand follows the cuff as the opponent's wrist rolls.
    curl = PchipInterpolator(
        [0, 5, 7, 10, 14, 16, 18, 21, 23, 27, 31, 34, 37, 40, 44, 47,
         55, 59, 61, 65, 68, 70, 74, 77, 80, 119],
        [0, .011, .029, .034, .096, .110, .158, .202, .195, .255, .295,
         .345, .382, .328, .252, .236, .264, .266, .242, .188, .138, .133,
         .073, .110, .103, .103],
    )(t)
    left = np.zeros((len(pose), 3, 3))
    left[:, 0, 2] = -.55 * curl - .11 * np.maximum(0, 1 - t / 24)
    left[:, 1, 1] = curl
    left[:, 1, 2] = -.08
    left[:, 2, 1] = 1.5 * curl
    # Key the left thumb as the wrist rolls into the pin during entry.
    left[:8] = np.array([
        [.0617,.0694,-.3615, .0474,.0440,.3511, .0608,-.1818,.1375],
        [.0259,.0307,-.3516, .0125,.0609,.3274, .0726,-.1514,.1259],
        [.0042,.0215,-.3173, .0067,.0745,.3099, .0775,-.1219,.1132],
        [-.0019,.0092,-.3041, .0015,.0669,.2582, .0654,-.1034,.0960],
        [.0062,-.0012,-.2568, .0033,.0518,.1855, .0517,-.0760,.0757],
        [.0021,.0020,-.2040, .0010,.0456,.0942, .0328,-.0353,.0500],
        [-.0015,.0018,-.1520, -.0010,.0382,.0041, .0150,.0056,.0243],
        [-.0020,.0001,-.1105, -.0013,.0321,-.0614, .0028,.0361,.0055],
    ]).reshape(8, 3, 3)
    _thumb(pose, 8, left)

    # As the right hand threads over our own wrist, turn the pad in to
    # clear the edge of our cuff and settle beside the other four fingers.
    right = np.array([
        [-.1551, -.4855, .4973],
        [.0723, .0699, -.3428],
        [-.0862, .0816, .1688],
    ])
    _thumb(pose, 32, ease(t, 73, 80)[:, None, None] * right)

    # Follow the opponent's wrist with all four fingertips during the lift.
    bends = [[.3577, .0533, -.4407], [.545, -.401, -.399],
             [.2, -.064, -.085], [.143, -.054, -.059]]
    close = ease(t, 74, 80)
    for digit, start in enumerate((9, 13, 17, 21)):
        for i, bend in enumerate(bends[digit]):
            j = start + i
            point = _JOINTS[3 * digit + i] * [-1, 1, 1]
            pivot = pose[:, j] @ np.r_[point, 1.]
            angle = pose[:, j, :, 1].astype(float) * (close * bend)[:, None]
            _turn(pose, slice(j, start + 3), angle, pivot)

    # Seat the index pad between the thumb and middle finger. Follow the
    # hand's local frame as it rocks over the cuff during the last roll.
    palm = pose[:, 8, :, :3].astype(float)
    pivot = pose[:, 9] @ np.r_[_JOINTS[0] * [-1, 1, 1], 1.]
    angle = palm @ [.0534, 0, -.10595]
    _turn(pose, slice(9, 12), angle * close[:, None], pivot)
    shift = palm @ [.3682, -.3865, -.3776]
    pose[:, 9:12, :, 3] += (shift * close[:, None])[:, None]
    spread = np.array([.03, .06, .054])
    pose[77:80, 9:12, :, 3] += (palm[77:80, :, 1] * spread[:, None])[:, None]


def camera(track):
    """Look along the pinned forearm so the near shoulder cannot hide the grips."""
    # Follow the original framing until the pin. Ease in as the lead lowers
    # their chest, keeping headroom for taller hairstyles during the entry.
    zoom = ease(np.arange(len(track)), 6, 42)
    track = track.copy()
    track[:, 2] += 14 - 10 * zoom
    track[:, 3] *= 1 - .20 * zoom
    return 104, 15, track


def fit(src):
    pose = _thread(src)
    _seat(pose)
    out = _carry(pose)
    t = np.arange(len(src))
    # Carry the clasp together past the head and the mat, and bring the
    # threading elbow forward along the axis of the sleeve.
    enter = ease(t,72,79)*ease(t,89,82)
    exit = ease(t,94,101)*ease(t,108,101)
    floor = PchipInterpolator([0,79,84,90,94,98,103,110,115,119],
                              [0,0,.2,.58,.45,.15,.6,1.53,1.38,1.42])(t)
    move = enter[:,None]*[-.50,1.,0.] + exit[:,None]*[-.15,.45,0.] + floor[:,None]*[0,0,1]
    delta = np.zeros((len(src),2,N,3))
    for actor,j in [(0,4),(0,7),(1,4)]:
        delta[:,actor,j:j+2] = move[:,None]
    delta[:,0,4] += (ease(t,67,73)*ease(t,79,74))[:,None]*[-.28,.33,0.]
    delta[:,0,7] += 3*ease(t,73,81)[:,None]*unit(_point(out,32)-_point(out,31))
    # Let the right shoulder follow the elbow as its sleeve clears
    # the outside of the knee. Keep the wrist and elbow path fixed.
    relief = PchipInterpolator([0,91,95,100,106,110,112,116,119],
                              [0,0,.32,0,0,.25,.42,1.48,.22])(t)
    delta[:,0,6] = relief[:,None]*[-1.,1.,.5]
    out = deform(out,delta)
    _compression(out,.03*ease(t,73,80))
    out = _open_thumb(out)
    _approach(out)
    _monkey_grips(out)
    return out
