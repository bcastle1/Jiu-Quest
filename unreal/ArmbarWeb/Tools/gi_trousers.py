"""Shape the loose cotton trouser legs in the common Z-up rest pose, in cm."""
import numpy as np


def _smooth(t):
    t = np.clip(t, 0., 1.)
    return t*t*(3 - 2*t)


def _cut(p):
    x, y, z = p.T
    # Follow each leg's own centre line from the lined cuff to the hip.
    side = np.sign(x)
    radial = np.column_stack((x - side * 11.43, y + 41.15 - .078*(z - 20)))
    radius = np.linalg.norm(radial, axis=1)
    direction = radial / np.maximum(.001, radius[:, None])
    outer, front = direction.T
    outer = outer * side

    # Keep room in the seat and release the inside seams at the gusset.
    # The old knee and calf had nearly the full diameter of the thigh.
    ease = _smooth((z - 16.2) / 8.6) * _smooth((81 - z) / 15)
    ease *= 1 - _smooth((z - 58) / 10) * _smooth((6 - abs(x)) / 5)
    take = 1.91 - .26 * _smooth((z - 38) / 12) - .72 * _smooth((z - 52) / 16)
    take += .24 * _smooth((42 - z) / 12) * (1 - front*front)

    def crease(d, width):
        t = d / width
        return np.exp(-t*t) - .76 * np.exp(-((t - 1.5) / 1.16)**2)

    # The front panel draws tight at the kneecap. Creases fan out towards
    # the side seams above and below it, with slack in the crook of the leg.
    tension = 1 - .87 * _smooth((front - .08) / .84)
    knee = .72 * crease(z - 54.5 - 4.3*front + 2*outer, 2.8)
    knee += .55 * crease(z - 46 + 3.7*front + 1.7*outer, 2.45)
    knee -= .37 * np.exp(-((z - 50.6)/2.5)**2) * _smooth(-front)
    # Break up the round cross-section with lengthwise valleys and soft
    # diagonal pulls from the inner thigh. Avoid horizontal bands at the calf.
    ridge = np.cos(5*np.arctan2(outer, front) + .071*z + .24*side)
    thigh = .51 * crease(z - 64 + 6*outer + 2.5*front + .9*side, 3.5)
    shin = .37 * crease(z - 31 - 6*outer - 4*front, 3.6)
    folds = tension*knee + thigh + shin + ridge*(.32 + .09*_smooth((z-46)/16))
    # Preserve the palm clearance of the original thigh. Roll off the
    # tops of the folds smoothly as they approach the grip surface.
    inset = take - folds
    inset = .5 * (inset + np.hypot(inset, .28))
    # Let the cotton hang straight from the calf to an open 18 cm hem.
    # Carry a couple of long vertical folds through the opening. Move the
    # turned edge with the shell, fading out inside the lining at the ankle.
    angle = np.arctan2(outer, front)
    pleat = .32 * np.cos(4*angle + .4*side + .04*z) + .16 * np.sin(3*angle - .08*z)
    hem = 8.98 - .72 * _smooth((z - 15) / 16) + pleat
    original = 7.36 + 2.2 * _smooth((z - 14) / 14)
    lower = hem + .44*(radius - original) - radius
    blend = _smooth((39 - z) / 13) * _smooth((radius - 3.6) / 2.95)
    shift = lower * blend - ease * inset * (1 - blend)
    # The front edge rides a centimetre higher over the instep as the
    # ankle bends. Keep the hidden return fixed against the shin.
    rise = (.45 + .62*front + .30*outer) * _smooth((22-z)/5) * blend
    return np.column_stack((direction * shift[:, None], rise))


def fit_trousers(position, normal, color):
    """Tailor the panels without moving the knee controls, ankle seam or feet."""
    z = position[:, 2]
    use = (z > 14) & (z < 81)
    points = position[use].astype(float)
    step = 1.45
    slope = np.stack([(_cut(points+d) - _cut(points-d)) / (2*step)
                      for d in np.eye(3)*step], axis=1)
    transform = np.eye(3) + slope
    n = np.linalg.solve(transform, normal[use, :, None])[:, :, 0]
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    normal[use] = n
    shift = _cut(points)
    position[use] += shift
    # Light falls off inside the creases, independent of the chosen gi dye.
    span = np.array([0., 0., 3.7])
    valley = .5 * (_cut(points + span) + _cut(points - span)) - shift
    light = 1 - np.clip(.155 * np.sum(valley * n, axis=1), -.035, .20)
    color[use, :3] = np.minimum(255, np.rint(color[use, :3] * light[:, None]))
