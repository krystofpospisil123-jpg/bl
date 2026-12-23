"""Paints the skin and cloth textures of the realistic people in the body's own UV layout.

Usage: python3 build_textures.py <mpfb2 data dir> <out dir>     (after build_people.py)
people-skin.jpg: skin detail as a factor of the skin colour (stored as sqrt(factor / 1.6)).
people-maps.png: R = height of the folds in clothes, G = eyebrows, B = beard stubble.
"""
import sys
import numpy as np
from PIL import Image, ImageFilter
from scipy.ndimage import gaussian_filter, distance_transform_edt, map_coordinates

D, OUT = sys.argv[1], sys.argv[2]
S = 2048
d = np.load('/tmp/people_tex.npz'); T, ta, tl, arm, F, FT, UV, W = (d[k] for k in ('T', 'ta', 'tl', 'arm', 'F', 'FT', 'UV', 'W'))
J = {k[2:]: d[k] for k in d.files if k.startswith('J_')}
lift = .016
for k in J: J[k] = J[k] - [0, lift, 0]
rng = np.random.default_rng(2)

# --- rest position, limb parameters and bones for every texel
data = np.c_[T, ta, tl, W[:, 3:7].sum(1), W[:, 2]]
img = np.full((S, S, data.shape[1]), np.nan, np.float32)
q = np.concatenate([np.stack([F[:, a], F[:, b], F[:, c], FT[:, a], FT[:, b], FT[:, c]], 1) for a, b, c in ((0, 1, 2), (0, 2, 3))])
for a, b, c, ua, ub, uc in q:
    P = np.c_[UV[[ua, ub, uc], 0] * S - .5, (1 - UV[[ua, ub, uc], 1]) * S - .5]
    x0, y0 = np.floor(P.min(0)).astype(int); x1, y1 = np.ceil(P.max(0)).astype(int)
    det = (P[1, 0] - P[0, 0]) * (P[2, 1] - P[0, 1]) - (P[2, 0] - P[0, 0]) * (P[1, 1] - P[0, 1])
    if abs(det) < 1e-9: continue
    X, Y = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
    w1 = ((X - P[0, 0]) * (P[2, 1] - P[0, 1]) - (P[2, 0] - P[0, 0]) * (Y - P[0, 1])) / det
    w2 = ((P[1, 0] - P[0, 0]) * (Y - P[0, 1]) - (X - P[0, 0]) * (P[1, 1] - P[0, 1])) / det
    m = (w1 >= -.02) & (w2 >= -.02) & (w1 + w2 <= 1.02) & (X >= 0) & (X < S) & (Y >= 0) & (Y < S)
    if m.any(): img[Y[m], X[m]] = (1 - w1 - w2)[m][:, None] * data[a] + w1[m][:, None] * data[b] + w2[m][:, None] * data[c]
hole = np.isnan(img[..., 0]); idx = distance_transform_edt(hole, return_distances=False, return_indices=True); img = img[idx[0], idx[1]]
x, y, z, TA, TL, ARM, HEAD = np.moveaxis(img, 2, 0); ax = np.abs(x)

def lattice(p, f, seed):
    """Smooth 3D value noise 0..1 of points p (…,3) scaled by f."""
    r = np.random.default_rng(seed); g = r.random((32, 32, 32)); c = [(p[i] * f[i]) % 32 for i in range(3)]
    return map_coordinates(g, [k.ravel() for k in c], order=1, mode='wrap').reshape(c[0].shape)
P = (x + 3, y + 3, z + 3)
def fbm(f, seed): return .5 * lattice(P, f, seed) + .3 * lattice(P, [k * 2.1 for k in f], seed + 1) + .2 * lattice(P, [k * 4.3 for k in f], seed + 2)
def g(v, c, s): return np.exp(-((v - c) / s) ** 2)
def mask(n): return np.asarray(Image.open(f'{D}/textures/mpfb_{n}.jpg').convert('L').resize((S, S), Image.LANCZOS), np.float32) / 255

E, M = J['l-eye'], J['mouth']; ey, ex, ez = E[1], E[0], E[2]
face = HEAD > .5
col = np.ones((S, S, 3), np.float32)
def tint(m, c): 
    global col
    col = col * (1 - m[..., None]) + col * np.array(c, np.float32) * m[..., None]
mott = fbm([22] * 3, 5) - .5
col *= 1 + .16 * mott[..., None] * np.array([.5, 1, 1.1]); col *= 1 + .07 * (fbm([260] * 3, 9) - .5)[..., None]
f = face * (z > J['head'][2])
tint(f * .75 * g(ax, .040, .02) * g(y, ey - .038, .02), [1.06, .80, .78])            # cheeks
tint(f * .8 * g(ax, 0, .014) * g(y, ey - .034, .014), [1.05, .80, .77])               # nose tip
tint(f * .55 * g(ax, ex, .021) * g(y, ey - .013, .009), [.86, .74, .78])               # under the eyes
tint(f * .6 * g(ax, ex, .02) * g(y, ey + .010, .008), [.84, .72, .70])                # upper lids
lids = mask('eyelids'); tint(np.clip(lids, 0, 1) * .35, [.8, .66, .64])
# Lash line: the rim of the eye opening.
r_eye = np.hypot((ax - ex) / .0165, (y - ey) / .0062)
tint(f * np.clip(1 - np.abs(r_eye - .98) / .24, 0, 1) * (z > ez + .002) * np.where(y > ey, .9, .4), [.2, .15, .14])
tint(mask('ears') * .6, [1.05, .78, .74])
lips = gaussian_filter(mask('lips'), 2); tint(np.clip(lips * 1.1, 0, 1), [.88, .52, .53])
tint(f * g(y, M[1], .0011) * (ax < .024) * (lips > .1) * .7, [.45, .3, .3])
tint(mask('fingernails') * .5, [1.08, .92, .9])
hand = (ARM > .5) & (TA > 1.9); tint(hand * .5 * np.clip(fbm([60] * 3, 31) * 1.6 - .5, 0, 1), [1.03, .85, .83])
tint(((TL > .9) & (TL < 1.1) & (ARM < .5)) * .3, [1.02, .86, .84])
# Eyebrows: short hairs following an arch.
t = (ax - .0125) / .040; arch = ey + .0205 + .0095 * np.sin(np.clip(t, 0, 1) * 2.35) - .0035 * np.clip(t, 0, 1)
thick = .0044 * np.clip(1.25 - t * .95, .12, 1) * np.clip((t + .08) * 9, 0, 1) * (t < 1.03)
hairs = lattice((ax * 900 + (y - arch) * 1500, (y - arch) * 260 + 40, 0 * x + 3), [1, 1, 1], 77)
brow = f * np.clip(1.25 - ((y - arch) / np.maximum(thick, 1e-4)) ** 2, 0, 1) * (thick > 1e-4) * (.45 + .75 * hairs)
# Stubble: jaw, chin and upper lip.
jaw = f * np.clip((M[1] + .021 - y) / .012 + np.clip((ax - .034) / .012, 0, 2), 0, 1) * np.clip((ey - .022 - y) / .02, 0, 1) * np.clip((y - (ey - .135)) / .03, 0, 1) * (1 - np.clip(lips * 2, 0, 1)) * np.clip(1.6 - g(ax, .043, .012) * g(y, ey - .045, .016) * 1.6, 0, 1)
stub = jaw * (.55 + .45 * lattice(P, [900] * 3, 12))

# --- folds
ang = np.where(ARM > .5, np.arctan2(z - J['l-shoulder'][2], ax * 0 + (y - J['l-shoulder'][1])), np.arctan2(z - J['l-knee'][2], x - np.sign(x) * J['l-knee'][0]))
def crease(u, v, fu, fv, seed):
    """Ridged noise stretched along v: long soft creases across the limb."""
    a = lattice((u * fu + 5, v * fv + 5, x * 3 + 7), [1, 1, 1], seed); return 1 - np.abs(a * 2 - 1) ** .8
arms = ARM > .5; legs = ~arms & (y < J['l-upper-leg'][1] + .06)
body = ~arms & ~legs
h = np.zeros((S, S), np.float32)
u = TA + .10 * np.sin(ang * 2 + 1); h = np.where(arms, crease(u, ang, 11, 1.1, 40) * (.25 + .9 * g(TA, 1.0, .22) + .8 * g(TA, 1.85, .16) + .35 * g(TA, .25, .2)), h)
u = TL + .07 * np.sin(ang * 2); h = np.where(legs, crease(u, ang, 15, 1.0, 42) * (.14 + .75 * g(TL, 1.02, .17) + .9 * g(TL, 1.9, .13) + .8 * g(TL, .02, .16)) + .25 * fbm([9, 4, 9], 60), h)
yy = (y - J['l-upper-leg'][1]) / (J['neck'][1] - J['l-upper-leg'][1])
u = yy - .32 * ax * 4 * np.clip(yy, 0, 1); h = np.where(body, crease(u, x * 6, 9, .8, 44) * (.22 + .75 * g(yy, .28, .16) + .5 * g(ax, .15, .05) * g(yy, .72, .16)) + .35 * fbm([7, 3.5, 7], 61), h)
seam = np.exp(-((ARM - .5) / .32) ** 2) * (y > J['l-elbow'][1]) + np.exp(-((y - J['l-upper-leg'][1] - .06) / .03) ** 2) * (~arms)
h = gaussian_filter(h, 2.2); h = h - gaussian_filter(h, 60); h *= 1 - np.clip(seam, 0, 1)
# The mesh is very dense at two spots of the chest, where folds would turn into spikes.
ed = np.linalg.norm(T[F] - T[np.roll(F, -1, 1)], axis=2).mean(1); ct = T[F].mean(1)
for sg in (1, -1):
    m = (ct[:, 0] * sg > .05) & (ct[:, 0] * sg < .16) & (ct[:, 1] > 1.15) & (ct[:, 1] < 1.42) & (ct[:, 2] > 0); c = ct[m][ed[m].argmin()]
    h *= 1 - np.exp(-(((x - c[0]) ** 2 + (y - c[1]) ** 2) / .045 ** 2) ** 2) * (z > 0)
h = gaussian_filter(h, 1.2); h = np.clip(.5 + h * .55, 0, 1)
Image.fromarray((np.sqrt(np.clip(col / 1.6, 0, 1)) * 255).astype(np.uint8)).resize((1024, 1024), Image.LANCZOS).save(f'{OUT}/people-skin.jpg', quality=92, subsampling=0)
Image.fromarray((np.stack([h, np.clip(brow, 0, 1), np.clip(stub, 0, 1)], 2) * 255).astype(np.uint8)).resize((1024, 1024), Image.LANCZOS).save(f'{OUT}/people-maps.png', optimize=True)
