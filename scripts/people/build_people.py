"""Builds the realistic people (public/data/models/people.bin, people-skin.jpg, people-cloth.png).

Usage: python3 build_people.py <mpfb2 data dir> <out dir>
The body comes from the MakeHuman / MPFB base mesh and its shape targets (CC0 1.0, found in the
`anny` package on PyPI under anny/data/mpfb2). Clothes, shoes and hair are modelled here from
the body's surface. Needs numpy, scipy, trimesh, embreex, fast_simplification, pillow.
"""
import gzip, json, struct, sys
from scipy.spatial import cKDTree
import numpy as np
import scipy.sparse as sp
import trimesh, fast_simplification
from PIL import Image, ImageFilter

D, OUT = sys.argv[1], sys.argv[2]
SKIN, TOP, LEGS, HAIR, SHOES, SLEEVE, SHIN, ARMSKIN, LEGSKIN, EYE, SOLE = range(11)
BONES = ['hips', 'chest', 'head', 'armL', 'armR', 'foreL', 'foreR', 'thighL', 'thighR', 'shinL', 'shinR']
B = {b: i for i, b in enumerate(BONES)}
rng = np.random.default_rng(4)

# ------------------------------------------------------------------ base mesh
V0, UV, F, FT, FG = [], [], [], [], []
group = ''
for line in open(f'{D}/3dobjs/base.obj'):
    p = line.split()
    if not p: continue
    if p[0] == 'v': V0.append([float(x) for x in p[1:4]])
    elif p[0] == 'vt': UV.append([float(x) for x in p[1:3]])
    elif p[0] == 'g': group = p[1]
    elif p[0] == 'f':
        ix = [q.split('/') for q in p[1:]]
        if len(ix) == 3: ix.append(ix[2])
        F.append([int(i[0]) - 1 for i in ix]); FT.append([int(i[1]) - 1 for i in ix]); FG.append(group)
V0, UV, F, FT, FG = np.array(V0), np.array(UV), np.array(F), np.array(FT), np.array(FG)
VG = json.load(open(f'{D}/mesh_metadata/basemesh_vertex_groups.json'))
BODY = FG == 'body'

def target(name):
    d = np.zeros_like(V0)
    for l in gzip.open(f'{D}/targets/{name}.target.gz', 'rt'):
        p = l.split()
        if len(p) == 4 and p[0][0] != '#': d[int(p[0])] = [float(x) for x in p[1:]]
    return d

def joint(V, name):
    a, b = VG['joint-' + name][0]
    return V[a:b + 1].mean(0)

def group_of(bone):
    n, s = (bone.split('.') + [''])[:2]
    if n.startswith(('upperarm', 'shoulder')): return [('arm' + s, 1)] if n.startswith('upper') else [('arm' + s, .55), ('chest', .45)]
    if n.startswith(('lowerarm', 'wrist', 'finger', 'metacarpal')): return [('fore' + s, 1)]
    if n.startswith('upperleg'): return [('thigh' + s, 1)]
    if n.startswith(('lowerleg', 'foot', 'toe')): return [('shin' + s, 1)]
    if n in ('root', 'spine05') or n.startswith('pelvis'): return [('hips', 1)]
    if n == 'spine04': return [('hips', .5), ('chest', .5)]
    if n.startswith(('spine', 'clavicle', 'breast')): return [('chest', 1)]
    if n == 'neck01': return [('chest', .7), ('head', .3)]
    if n == 'neck02': return [('chest', .35), ('head', .65)]
    return [('head', 1)]

W = np.zeros((len(V0), 11))
for bone, lst in json.load(open(f'{D}/rigs/standard/weights.default.json'))['weights'].items():
    for g, k in group_of(bone):
        for i, w in lst: W[int(i), B[g]] += w * k
W /= np.maximum(W.sum(1, keepdims=True), 1e-9); W0 = W.copy()

# ------------------------------------------------------------------ helpers
def tris(q):
    t = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    return t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]

def normals(V, q):
    t = tris(q); n = np.cross(V[t[:, 1]] - V[t[:, 0]], V[t[:, 2]] - V[t[:, 0]]); o = np.zeros_like(V)
    for k in range(3): np.add.at(o, t[:, k], n)
    return o / np.maximum(np.linalg.norm(o, axis=1, keepdims=True), 1e-12)

def lap(n, q):
    e = np.concatenate([q[:, [0, 1]], q[:, [1, 2]], q[:, [2, 3]], q[:, [3, 0]]]); e = e[e[:, 0] != e[:, 1]]
    A = sp.coo_matrix((np.ones(len(e) * 2), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr(); A.data[:] = 1
    d = np.asarray(A.sum(1)).ravel()
    return sp.diags(1 / np.maximum(d, 1)) @ A

def boundary(q):
    """Directed boundary edges of a quad patch."""
    e = np.concatenate([q[:, [0, 1]], q[:, [1, 2]], q[:, [2, 3]], q[:, [3, 0]]]); e = e[e[:, 0] != e[:, 1]]
    s = set(map(tuple, e))
    return np.array([x for x in s if (x[1], x[0]) not in s])

def smooth01(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

def noise(p, f, seed=0):
    r = np.random.default_rng(seed); o = 0
    for k in range(5):
        d = r.normal(size=3); d /= np.linalg.norm(d); o = o + np.sin(p @ d * f * (0.7 + r.random() * .8) + r.random() * 6.28)
    return o / 5

class Part:
    def __init__(s, V, q, qt, slot, w, src, edge=None):
        s.V, s.q, s.qt, s.slot, s.w, s.src = V, q, qt, slot, w, src
        s.edge = np.zeros(len(V)) if edge is None else edge

def patch(V, mask):
    """Body faces for which every vertex passes `mask`, re-indexed. Returns quads, uv quads, vertex ids."""
    f = BODY & mask[F].all(1)
    q = F[f]; ids, inv = np.unique(q, return_inverse=True)
    return inv.reshape(q.shape), FT[f], ids

def garment(V, N, mask, offset, slot, iters=25, hold=None, hem=.012, floor=.6, soft=0):
    """A layer over the body: pushed out by `offset`, smoothed so it hangs instead of clinging, with folded hems."""
    q, qt, ids = patch(V, mask)
    P0, n, off = V[ids], N[ids], offset[ids]
    P = P0 + n * off[:, None]; L = lap(len(ids), q)
    be = boundary(q); isb = np.zeros(len(ids), bool); isb[be.ravel()] = True
    bL = lap(len(ids), np.c_[be, be[:, ::-1]])
    # The cloth keeps its distance from a softened body, so it does not show every detail of it.
    G = P0.copy()
    for _ in range(soft): G = .5 * G + .5 * (L @ G); G[isb] = P0[isb]
    if soft: n = normals(G, q)
    P0 = P0 + n * np.minimum(0, ((G - P0) * n).sum(1))[:, None]
    for _ in range(iters):
        S = L @ P; S[isb] = (bL @ P)[isb]
        P = P + .6 * (S - P) * (1 if hold is None else (1 - hold[ids])[:, None])
        d = ((P - P0) * n).sum(1); P += n * np.maximum(0, off * floor - d)[:, None]
    if soft and slot == TOP:  # no body detail on the chest: a smooth patch fitted to the cloth around it
        dens = cKDTree(P0).query(P0, 7)[0][:, 1:].mean(1)
        for sg in (-1, 1):
            m = (P0[:, 0] * sg > .04) & (P0[:, 0] * sg < .17) & (P0[:, 1] > 1.12) & (P0[:, 1] < 1.42) & (n[:, 2] > .3); f = np.flatnonzero(m)[dens[m].argmin()]
            r = np.linalg.norm((P - P[f])[:, :2], axis=1); front = n[:, 2] > 0
            fit = lambda k: np.c_[np.ones(k.sum()), (P[k] - P[f])[:, :2], (P[k] - P[f])[:, 0] ** 2, (P[k] - P[f])[:, 1] ** 2, (P[k] - P[f])[:, 0] * (P[k] - P[f])[:, 1]]
            ring = front & (r > .045) & (r < .085); c = np.linalg.lstsq(fit(ring), P[ring, 2], rcond=None)[0]
            k = front & (r < .07); t = np.clip((.07 - r[k]) / .03, 0, 1); t = t * t * (3 - 2 * t)
            P[k, 2] += t * (fit(k) @ c - P[k, 2])
    # Hem: the edge turns inwards, so the cloth has a thickness.
    if hem:
        m = {v: len(ids) + i for i, v in enumerate(np.unique(be))}; bv = np.array(list(m))
        pn = normals(P, q); P = np.r_[P, P[bv] - pn[bv] * hem]
        uvq = {}
        for f, t in zip(q, qt):
            for a, b in zip(f, t): uvq[a] = b
        q = np.r_[q, [[b, a, m[a], m[b]] for a, b in be]]
        qt = np.r_[qt, [[uvq[b], uvq[a], uvq[a], uvq[b]] for a, b in be]]
        ids = np.r_[ids, ids[bv]]
    e = np.zeros(len(ids)); e[np.unique(be)] = 1; e[len(isb):] = 1
    return Part(P, q, qt, np.full(len(ids), slot), W[ids], ids, e)

def turn(a, b):
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b); v = np.cross(a, b); c = a @ b
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]]); return np.eye(3) + K + K @ K / (1 + c)

def arms_down(T):
    """Lowers the arms of the base mesh (a wide A pose) so clothes are shaped for a natural stance."""
    L = lap(13380, F[BODY]); w = np.array(W[:13380]); up = {'l': B['armL'], 'r': B['armR']}; out = T.copy(); moved = {}
    for _ in range(14): w = .4 * w + .6 * (L @ w)
    for s, sg in (('l', 1), ('r', -1)):
        S, E_, H = joint(T, s + '-shoulder'), joint(T, s + '-elbow'), joint(T, s + '-hand')
        R1 = turn(E_ - S, np.array([sg * .13, -1, -.03])); E1 = S + R1 @ (E_ - S)
        R2 = turn(H - E_, np.array([sg * .05, -1, .16])); H1 = E1 + R2 @ (H - E_)
        wa, wf = w[:, up[s]][:, None], w[:, up[s] + 2][:, None]; P = T[:13380]
        out[:13380] += wa * ((P - S) @ R1.T + S - P) + wf * ((P - E_) @ R2.T + E1 - P)
        moved.update({s + '-elbow': E1, s + '-hand': H1})
    # The skinning uses the same soft shoulder.
    W[:13380] = np.where((w[:, [3, 4]].sum(1) > .02)[:, None] & (W[:13380, 2] < .05)[:, None], w / w.sum(1, keepdims=True), W[:13380])
    return out, moved

def shoe(T, J, s, sg):
    """A plain sneaker: rounded sections from heel to toe on a flat sole."""
    f = T[:13380][(W[:13380, B['shinL' if sg > 0 else 'shinR']] > .5) & (T[:13380, 1] < .05)]
    heel = f[f[:, 2].argmin()]; toe = f[f[:, 2] > f[:, 2].max() - .03].mean(0); ax = (toe - heel) * [1, 0, 1]; ax /= np.linalg.norm(ax)
    side = np.array([ax[2], 0, -ax[0]]) * sg  # outwards
    a0, a1 = (f @ ax).min() - .008, (f @ ax).max() + .014; Lf = a1 - a0; k = Lf / .29
    mid = np.median(f @ side)
    n, m = 22, 13; V, q, slot = [], [], []
    S_ = np.array([0, .05, .15, .27, .38, .5, .62, .74, .85, .94, 1])
    hw = np.interp(1 - (1 - np.linspace(0, 1, n)) ** 1.0, S_, np.array([.012, .027, .034, .036, .036, .038, .044, .048, .044, .032, .010]) * k)
    ht = np.interp(np.linspace(0, 1, n), S_, np.array([.050, .078, .098, .104, .094, .074, .060, .052, .046, .036, .014]) * k)
    bend = np.interp(np.linspace(0, 1, n), S_, np.array([0, 0, 0, 0, 0, .002, .004, .003, -.003, -.008, -.011]) * k)
    def ring(i, layer):
        c = heel * 0 + ax * (a0 + Lf * i / (n - 1)) + side * (mid + bend[i]); grow = [0, .0035][layer]
        for j in range(m):
            th = np.pi * j / (m - 1); cx, sy = np.cos(th), np.sin(th)
            if layer: V.append(c + side * np.sign(cx) * (hw[i] + grow) * (1 if j in (0, 1, m - 2, m - 1) else abs(cx) ** .5) + [0, [-.016, .014][0 if j in (0, m - 1) else 1], 0])
            else:
                narrow = 1 - .30 * sy ** 2 * (ht[i] > .07 * k)
                V.append(c + side * np.sign(cx) * abs(cx) ** .72 * hw[i] * narrow + [0, .006 + (ht[i]) * sy ** .8, 0])
    for layer in (0, 1):
        o = len(V)
        for i in range(n): ring(i, layer)
        slot += [SOLE if layer else SHOES] * (n * m)
        for i in range(n - 1):
            for j in range(m - 1): q.append([o + i * m + j, o + i * m + j + 1, o + (i + 1) * m + j + 1, o + (i + 1) * m + j])
        for i in (0, n - 1):  # end caps
            for j in range(m // 2): 
                b = o + i * m; f4 = [b + j, b + j + 1, b + m - 2 - j, b + m - 1 - j]; q.append(f4 if i else f4[::-1])
        if layer:
            for i in range(n - 1): q.append([o + i * m, o + (i + 1) * m, o + (i + 1) * m + m - 1, o + i * m + m - 1])
    V, q = np.array(V), np.array(q); q[(q[:, 2] == q[:, 1])] = q[(q[:, 2] == q[:, 1])]
    if (normals(V, q)[:n * m] * [0, 1, 0]).sum() < 0: q = q[:, ::-1]
    w = np.zeros((len(V), 11)); w[:, B['shinL' if sg > 0 else 'shinR']] = 1; out = []
    for l, sl in ((0, SHOES), (1, SOLE)):
        fq = q[(q[:, 0] >= n * m) == bool(l)] - l * n * m
        # `edge` = place along the shoe, for laces and the toe cap.
        out.append(Part(V[l * n * m:(l + 1) * n * m], fq, np.zeros_like(fq), np.full(n * m, sl), w[:n * m], np.zeros(n * m, int), np.repeat(np.linspace(0, 1, n), m)))
    return out

# ------------------------------------------------------------------ one person
def build(gender, age, weight, face):
    W[:] = W0
    race = [('caucasian', 1.0)]
    T = V0.copy()
    for r, k in race:
        T += target(f'macrodetails/{r}-{gender}-young') * k * (1 - age) + (target(f'macrodetails/{r}-{gender}-old') * k * age if age else 0)
    for ag, ka in (('young', 1 - age), ('old', age)):
        if not ka: continue
        T += target(f'macrodetails/universal-{gender}-{ag}-averagemuscle-averageweight') * ka * (1 - abs(weight))
        if weight: T += target(f"macrodetails/universal-{gender}-{ag}-averagemuscle-{'max' if weight > 0 else 'min'}weight") * ka * abs(weight)
    for k in '123':
        for e in 'lr': T += target(f'eyes/{e}-eye-height{k}-decr') * .55
    for name, k in face.items(): T += target(name) * k
    T *= .1
    y0 = T[:13380, 1].min(); T[:, 1] -= y0
    T *= 1.75 / T[:13380, 1].max()
    T, moved = arms_down(T)
    N = normals(T[:13380], F[BODY]); N = np.r_[N, np.zeros((len(T) - 13380, 3))]
    x, y, z = T.T
    J = {k: joint(T, k) for k in ['l-shoulder', 'r-shoulder', 'l-elbow', 'r-elbow', 'l-hand', 'r-hand', 'l-upper-leg', 'r-upper-leg', 'l-knee', 'r-knee', 'l-ankle', 'r-ankle', 'neck', 'head', 'pelvis', 'spine-3', 'l-eye', 'r-eye', 'mouth']}
    J.update(moved)
    arm = W[:, [B['armL'], B['armR'], B['foreL'], B['foreR']]].sum(1)
    # Parameter along each arm (0 shoulder, 1 elbow, 2 wrist) and leg (0 hip, 1 knee, 2 ankle).
    ta, tl = np.zeros(len(T)), np.zeros(len(T))
    for s, sg in (('l', 1), ('r', -1)):
        S, E_, H = J[s + '-shoulder'], J[s + '-elbow'], J[s + '-hand']; m = np.sign(x) == sg
        a = ((T - S) @ (E_ - S)) / ((E_ - S) @ (E_ - S)); b = ((T - E_) @ (H - E_)) / ((H - E_) @ (H - E_))
        ta[m] = np.where(a < 1, a, 1 + np.maximum(b, 0))[m]
        S, E_, H = J[s + '-upper-leg'], J[s + '-knee'], J[s + '-ankle']
        tl[m] = np.where(y > E_[1], (S[1] - y) / (S[1] - E_[1]), 1 + (E_[1] - y) / (E_[1] - H[1]))[m]
    fem = gender == 'female'
    is_arm = arm > .5
    neck_y, hip_y, waist = J['neck'][1], J['l-upper-leg'][1], J['spine-3'][1]
    fz = z - J['neck'][2]
    collar = neck_y - .012 - np.clip(fz, 0, 1) * (.55 if fem else .3)  # the neckline drops towards the front
    torso = (~is_arm) & (y < collar + .03) & (y > hip_y - .02)
    parts = []
    # Skin that shows: head and neck, hands; forearms and shins only with short clothes.
    head = (~is_arm) & (y > collar - .02) & ((np.hypot(x, z - J['neck'][2]) < .088) | (W[:, B['head']] > .4))
    mouth_in = np.zeros(len(T), bool)
    for f in range(2):
        q, qt, ids = patch(T, head if f == 0 else (is_arm & (ta > 1.86)))
        parts.append(Part(T[ids], q, qt, np.full(len(ids), SKIN), W[ids], ids))
    for mask, slot in ((is_arm & (ta > .57) & (ta < 1.98), ARMSKIN), ((tl > .97) & (tl < 1.98) & ~is_arm & (y < hip_y), LEGSKIN)):
        q, qt, ids = patch(T, mask); parts.append(Part(T[ids], q, qt, np.full(len(ids), slot), W[ids], ids))
    # Eyes: a ball each; aux colouring from the distance to the optical axis.
    for g in ('helper-l-eye', 'helper-r-eye'):
        f = FG == g; q = F[f]; ids, inv = np.unique(q, return_inverse=True)
        c = T[ids].mean(0); r = (T[ids] - c); rad = np.abs(r).max()
        e = np.hypot(r[:, 0], r[:, 1]) / rad; e[r[:, 2] < 0] = 1
        parts.append(Part(T[ids], inv.reshape(q.shape), FT[f], np.full(len(ids), EYE), np.eye(11)[[B['head']] * len(ids)], ids, e))
    # Trousers.
    legs = (~is_arm) & (y < hip_y + .055) & (tl < 1.93)
    lo = np.where(tl < 1, .008 + .012 * smooth01(.1, 1, tl), .02 + .016 * smooth01(1, 1.9, tl)) * (.75 if fem else 1)
    lo[np.abs(x) < .03] = .006
    g = garment(T, N, legs, lo, LEGS, 45, floor=.75, soft=12)
    q, qt, keep = split(g, tl[g.src] < 1.06); parts.append(sub(g, q, qt, keep, LEGS))
    q, qt, keep = split(g, tl[g.src] > .98); parts.append(sub(g, q, qt, keep, SHIN))
    # Top: torso with short sleeves, and the rest of long sleeves.
    top = ((torso | (is_arm & (ta < 1.93))) & (y > hip_y + .0)) | (is_arm & (ta < 1.93))
    to = np.where(is_arm, .009 + .009 * smooth01(0, 1.9, ta), .014 + .012 * smooth01(neck_y - .1, waist, y) * 0 + .013 * smooth01(neck_y - .15, waist - .05, y))
    to = np.where(~is_arm, .012 + .016 * (1 - smooth01(waist - .05, neck_y - .12, y)), to) * (.8 if fem else 1)
    to = to + .007 * (~is_arm) * smooth01(hip_y + .1, hip_y + .03, y)
    hold = np.where(is_arm, smooth01(0, .3, ta) * .3, 0)
    g = garment(T, N, top, to, TOP, 130, hold, floor=.7, soft=30)
    a_src, t_src = is_arm[g.src], ta[g.src]
    q, qt, keep = split(g, ~(a_src & (t_src > .62))); parts.append(sub(g, q, qt, keep, TOP))
    q, qt, keep = split(g, a_src & (t_src > .42)); parts.append(sub(g, q, qt, keep, SLEEVE))
    # Collar band.
    # Shoes: the toes melt together, a flat sole below.
    for sd, sg in (('l', 1), ('r', -1)): parts += shoe(T, J, sd, sg)
    # ---- hair: grown from the scalp
    c = np.array([0, (J['l-eye'][1] + T[:13380, 1].max()) / 2, J['head'][2] + .01])
    ey, ez = J['l-eye'][1], J['l-eye'][2]
    r = T - c; az = np.arctan2(np.abs(r[:, 0]), r[:, 2])  # 0 front .. pi back
    # Hairline height as a function of the direction around the head.
    line = np.interp(az, [0, .55, .95, 1.2, 1.45, 1.75, 2.2, 3.15], np.array([.071, .068, .045, .01, -.018, .008, -.045, -.07]) if not fem else np.array([.068, .062, .03, .0, -.015, .01, -.05, -.075])) + ey
    line = line + noise(T, 160, 3) * .0025
    d = y - line
    scalp = (W[:, B['head']] > .4) & (d > -.012) & (np.arange(len(T)) < 13380)
    ear = np.zeros(len(T), bool)
    er = J['l-eye'] * [0, 1, 0]
    ear = (np.abs(x) > .068) & (y < ey + .035) & (y > ey - .055) & (np.abs(z - J['head'][2] - .012) < .04)
    hair = {}
    def hairpart(vol, mask, it=8):
        o = np.maximum(.0012, vol) 
        g = garment(T, N, mask, o, HAIR, it, hem=0, floor=.9)
        g.edge = np.clip(d[g.src] / .022, 0, 1); return subdiv(g)
    base = scalp & ~ear
    grow = smooth01(-.005, .035, d); topf = smooth01(.02, .09, d)
    tuft = 1 + .28 * noise(T * [1, .6, 1], 70, 8)
    hair['short'] = [hairpart(grow * (.007 + .013 * topf * tuft), base)]
    hair['crop'] = [hairpart(grow * (.003 + .003 * topf), base, 3)]
    hair['tied'] = [hairpart(grow * (.006 + .007 * topf), base)]
    ty = ey + .035
    def lock(center0, pts, rad, n=14, wave=.0):
        """A tapering bundle of hair along a path."""
        pts = np.array(pts, float); k = len(pts); V, q = [], []
        for i in range(k):
            t = pts[min(i + 1, k - 1)] - pts[max(i - 1, 0)]; t /= np.linalg.norm(t)
            u = np.cross(t, [0, 0, 1.0]) if abs(t[2]) < .9 else np.cross(t, [1.0, 0, 0]); u /= np.linalg.norm(u); v = np.cross(t, u)
            for j in range(n):
                a = j / n * 2 * np.pi; rr = rad[i] * (1 + .12 * np.sin(a * 5 + i * .3))
                V.append(pts[i] + (u * np.cos(a) + v * np.sin(a)) * rr)
        for i in range(k - 1):
            for j in range(n): q.append([i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j])
        V, q = np.array(V), np.array(q)
        if (normals(V, q) * (V - np.repeat(pts, n, 0))).sum() < 0: q = q[:, ::-1]
        w = np.zeros((len(V), 11)); w[:, B['head']] = 1
        return Part(V, q, np.zeros_like(q), np.full(len(V), HAIR), w, np.full(len(V), int(np.argmax(y[:13380]))), np.ones(len(V)))
    back = T[:13380][W[:13380, B['head']] > .5, 2].min()
    tail0 = np.array([0, ty + .03, back - .012])
    hair['ponytail'] = hair['tied'] + [lock(0, [tail0 + [0, a, b] for a, b in ((.01, .02), (.012, -.012), (0, -.035), (-.04, -.055), (-.09, -.06), (-.15, -.052), (-.2, -.04), (-.225, -.034))], [.012, .017, .024, .029, .028, .023, .014, .003])]
    ball = trimesh.creation.icosphere(3, .042); bv = ball.vertices * [1, .92, .8] * (1 + .05 * np.sin(ball.vertices @ [90, 160, 40]))[:, None] + tail0 + [0, .02, -.012]
    bw = np.zeros((len(bv), 11)); bw[:, B['head']] = 1; bq = np.c_[ball.faces, ball.faces[:, 2]]
    hair['bun'] = hair['tied'] + [Part(bv, bq, np.zeros_like(bq), np.full(len(bv), HAIR), bw, np.full(len(bv), int(np.argmax(y[:13380]))), np.ones(len(bv)))]
    # Long hair: the scalp cap plus a curtain hanging from the sides and the back over the shoulders.
    hair['long'] = hair['tied'] + [curtain(T, c, ey, N, y, neck_y)]
    # Baseball cap: crown over the scalp and a curved peak.
    capm = (W[:, B['head']] > .4) & (y > ey + .035) & (np.arange(len(T)) < 13380)
    g = garment(T, N, capm, np.full(len(T), .013), TOP, 18, floor=.9, hem=.006); parts_cap = [g]
    a = np.linspace(-1, 1, 15); front = T[:13380][(np.abs(x[:13380]) < .01) & (np.abs(y[:13380] - ey - .045) < .012), 2].max() + .01
    hw = np.abs(T[:13380][np.abs(y[:13380] - ey - .045) < .01, 0]).max() * .93
    top_, bot = [], []
    for row in range(6):
        k = row / 5
        for s_ in a: top_.append([s_ * hw * (1 - .1 * k), ey + .047 - .02 * k - .028 * s_ * s_ * (.35 + k * .4), front - .078 * s_ * s_ + .068 * k * (1 - .25 * s_ * s_) - .006])
    top_ = np.array(top_); bot = top_ - [0, .004, 0]; n = len(a); q = []
    for r_ in range(5):
        for j in range(n - 1): q += [[r_ * n + j, (r_ + 1) * n + j, (r_ + 1) * n + j + 1, r_ * n + j + 1], [r_ * n + j + n * 6, r_ * n + j + 1 + n * 6, (r_ + 1) * n + j + 1 + n * 6, (r_ + 1) * n + j + n * 6]]
    ring = [5 * n + j for j in range(n)]
    for u_, v_ in zip(ring[:-1], ring[1:]): q.append([u_, u_ + n * 6, v_ + n * 6, v_])
    q = np.array(q); pv = np.r_[top_, bot]; pw = np.zeros((len(pv), 11)); pw[:, B['head']] = 1
    parts_cap.append(Part(pv, q, np.zeros_like(q), np.full(len(pv), TOP), pw, np.full(len(pv), int(np.argmax(y[:13380])))))
    hair['cap'] = hair['crop'] + parts_cap
    del hair['tied']
    lift = .016
    for p in parts: p.V = p.V + [0, lift, 0]
    seen = set()
    for hp in hair.values():
        for p in hp:
            if id(p) not in seen: p.V = p.V + [0, lift, 0]; seen.add(id(p))
    for k in J: J[k] = J[k] + [0, lift, 0]
    return parts, hair, J, T, ta, tl, is_arm

def curtain(T, c, ey, N, y, neck_y):
    """Long hair: a sheet around the sides and back of the head, wavy at the ends."""
    n, rows = 44, 16; V, q, e = [], [], []
    head = T[:13380][(W[:13380, B['head']] > .5) & (T[:13380, 1] > ey - .06)]
    ht = head[:, 1].max()
    for layer in (0, 1):
        for i in range(rows):
            t = i / (rows - 1); yy = ht - .035 - t * (ht - .035 - neck_y + .115)
            ref = head[np.abs(head[:, 1] - max(yy, ey - .02)) < .012]
            for j in range(n + 1):
                a = np.interp(j / n, [0, 1], [.98, 2 * np.pi - .98]); dirv = np.array([np.sin(a), np.cos(a)])
                rad = ((ref[:, [0, 2]] - c[[0, 2]]) @ dirv).max()
                rad = rad * (1 - .1 * smooth01(.55, .8, t)) + .014 + .006 * np.sin(a * 13 + 1.7 * np.sin(t * 5)) * t + .004 * np.sin(a * 31 + t * 7)
                rad += .022 * smooth01(.75, 1, t) * (np.cos(a) < .3) - layer * .008
                V.append([c[0] + dirv[0] * rad, yy + .006 * np.sin(a * 9) * t, c[2] + dirv[1] * rad]); e.append(1 - .9 * smooth01(.9, 1, t))
        o = layer * rows * (n + 1)
        for i in range(rows - 1):
            for j in range(n):
                f = [o + i * (n + 1) + j, o + i * (n + 1) + j + 1, o + (i + 1) * (n + 1) + j + 1, o + (i + 1) * (n + 1) + j]
                q.append(f if layer else f[::-1])
    V, q = np.array(V), np.array(q)
    m = q[:len(q) // 2]
    if (normals(V, m)[:rows * (n + 1)] * (V[:rows * (n + 1)] - c)).sum() < 0: q = q[:, ::-1]
    w = np.zeros((len(V), 11)); k = smooth01(neck_y - .06, ey - .06, V[:, 1]); w[:, B['head']] = .35 + .65 * k; w[:, B['chest']] = .65 - .65 * k
    return Part(V, q, np.zeros_like(q), np.full(len(V), HAIR), w, np.full(len(V), int(np.argmax(y[:13380]))), np.array(e))

def split(p, mask):
    f = mask[p.q].all(1); return p.q[f], p.qt[f], np.unique(p.q[f])

def sub(p, q, qt, keep, slot):
    m = np.full(len(p.V), -1); m[keep] = np.arange(len(keep))
    r = Part(p.V[keep], m[q], qt, np.full(len(keep), slot), p.w[keep], p.src[keep], p.edge[keep]); r.n = normals(p.V, p.q)[keep]; return r

def subdiv(p):
    """One smooth subdivision (Catmull-Clark style averaging without moving the edge)."""
    V, q = p.V, p.q; e = {}; nv, ne, nw, ns = list(V), list(p.edge), list(p.w), list(p.src); nq = []
    nrm = normals(V, q)
    def mid(a, b):
        k = (min(a, b), max(a, b))
        if k not in e:
            e[k] = len(nv); m = (V[a] + V[b]) / 2
            # Curved midpoint (PN style) keeps the head round.
            m = m + ((V[a] - V[b]) @ nrm[b] * nrm[b] + (V[b] - V[a]) @ nrm[a] * nrm[a]) * .125
            nv.append(m); ne.append((p.edge[a] + p.edge[b]) / 2); nw.append((p.w[a] + p.w[b]) / 2); ns.append(p.src[a])
        return e[k]
    for f in q:
        if f[2] == f[3]: continue
        m = [mid(f[i], f[(i + 1) % 4]) for i in range(4)]; c = len(nv)
        nv.append(np.mean([nv[i] for i in m], 0)); ne.append(p.edge[f].mean()); nw.append(p.w[f].mean(0)); ns.append(p.src[f[0]])
        for i in range(4): nq.append([f[i], m[i], c, m[i - 1]])
    nq = np.array(nq)
    return Part(np.array(nv), nq, np.zeros_like(nq), np.full(len(nv), HAIR), np.array(nw), np.array(ns), np.array(ne))

# ------------------------------------------------------------------ export
blobs, meta = [], {'bones': BONES, 'people': {}, 'attrs': ['position f32x3', 'normal i8x4', 'uv u16x2', 'info u8x4 (slot, ao, edge, 0)', 'bones u8x4', 'weights u8x4']}
size = 0
def put(a):
    global size
    b = a.tobytes(); b += b'\0' * (-len(b) % 4); o = size; blobs.append(b); size += len(b); return [o, a.size]

def emit(parts, ao_scene, ratio=None):
    P, Nn, U, I, Bi, Bw, Ix = [], [], [], [], [], [], []; n0 = 0
    for p in parts:
        nrm = getattr(p, 'n', None)
        nrm = normals(p.V, p.q) if nrm is None else nrm
        t = np.concatenate([p.q[:, [0, 1, 2]], p.q[:, [0, 2, 3]]]); tt = np.concatenate([p.qt[:, [0, 1, 2]], p.qt[:, [0, 2, 3]]])
        ok = (t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2]); t, tt = t[ok], tt[ok]
        if ratio and len(t) > 60:
            r = ratio * (1.6 if p.slot[0] in (SKIN,) else 1)
            v2, t2 = fast_simplification.simplify(p.V.astype(np.float32), t.astype(np.int32), target_reduction=max(0, 1 - max(r, 24 / len(t))))
            from scipy.spatial import cKDTree
            near = cKDTree(p.V).query(v2)[1]; first = np.zeros(len(p.V), int); first[t.ravel()] = tt.ravel()
            pv, pn, pu, ps, pe, pw, t = v2, normals(v2, np.c_[t2, t2[:, 2]]), UV[first[near]], p.slot[near], p.edge[near], p.w[near], t2
        else:
            key = np.c_[t.ravel(), tt.ravel()]; u, inv = np.unique(key, axis=0, return_inverse=True)
            pv, pn, pu, ps, pe, pw, t = p.V[u[:, 0]], nrm[u[:, 0]], UV[u[:, 1]], p.slot[u[:, 0]], p.edge[u[:, 0]], p.w[u[:, 0]], inv.reshape(-1, 3)
        P.append(pv); Nn.append(pn); U.append(pu); Ix.append(t + n0); n0 += len(pv)
        o = np.argsort(-pw, axis=1)[:, :4]; w = np.take_along_axis(pw, o, 1); w /= w.sum(1, keepdims=True)
        Bi.append(o); Bw.append(np.round(w * 255)); 
        ao = np.ones(len(pv)) if ao_scene is None or ps[0] == EYE else occlusion(ao_scene, pv, pn)
        I.append(np.c_[ps, ao * 255, pe * 255, np.zeros(len(pv))])
    c = np.concatenate
    return {'v': put(c(P).astype('<f4')), 'n': put(c([np.c_[np.round(n * 127), np.zeros(len(n))] for n in Nn]).astype('i1')), 'uv': put(np.clip(np.round(c(U) * 65535), 0, 65535).astype('<u2')),
            'info': put(np.clip(np.round(c(I)), 0, 255).astype('u1')), 'bi': put(c(Bi).astype('u1')), 'bw': put(c(Bw).astype('u1')), 'i': put(c(Ix).astype('<u4'))}

def occlusion(mesh, P, N, rays=48, dist=.35):
    d = rng.normal(size=(rays, 3)); d /= np.linalg.norm(d, axis=1, keepdims=True)
    o = np.repeat(P + N * .004, rays, 0); dd = np.tile(d, (len(P), 1)) + np.repeat(N, rays, 0) * 1.02; dd /= np.linalg.norm(dd, axis=1, keepdims=True)
    hit = np.zeros(len(o), bool); loc, ir, _ = mesh.ray.intersects_location(o, dd, multiple_hits=False)
    hit[ir[np.linalg.norm(loc - o[ir], axis=1) < dist]] = True
    return 1 - .75 * hit.reshape(-1, rays).mean(1)

VARIANTS = {
    'm1': ('male', 0, 0, {'chin/chin-width-incr': .2, 'nose/nose-scale-horiz-decr': .2}),
    'm2': ('male', .55, .45, {'nose/nose-scale-depth-incr': .5, 'chin/chin-height-decr': .3}),
    'f1': ('female', 0, -.25, {}),
    'f2': ('female', .5, .35, {'nose/nose-scale-horiz-incr': .3}),
}
for name, args in VARIANTS.items():
    parts, hair, J, T, ta, tl, is_arm = build(*args)
    shown = [p for p in parts if p.slot[0] not in (ARMSKIN, LEGSKIN)]
    sc = trimesh.util.concatenate([trimesh.Trimesh(p.V, tris(p.q), process=False) for p in shown])
    m = {'joints': {k: [round(float(a), 4) for a in v] for k, v in J.items()}, 'body': emit(parts, sc), 'bodyLo': emit([p for p in parts], sc, .13), 'hair': {}, 'hairLo': {}}
    for h, ps in hair.items(): m['hair'][h] = emit(ps, None); m['hairLo'][h] = emit(ps, None, .12)
    meta['people'][name] = m
    print(name, 'tris', m['body']['i'][1] // 3, 'lo', m['bodyLo']['i'][1] // 3, 'hair', {k: v['i'][1] // 3 for k, v in m['hair'].items()}, {k: round(float(v[1]), 2) for k, v in J.items()})
    if name in ('m1', 'f1'): meta.setdefault('_tex', {})[name] = (T, ta, tl, is_arm, J)

tex = meta.pop('_tex')
h = json.dumps(meta, separators=(',', ':')).encode(); h += b' ' * (-len(h) % 4)
open(f'{OUT}/people.bin', 'wb').write(struct.pack('<I', len(h)) + h + b''.join(blobs)); print('people.bin', (len(h) + size) // 1024, 'kB')
np.savez('/tmp/people_tex.npz', T=tex['m1'][0], ta=tex['m1'][1], tl=tex['m1'][2], arm=tex['m1'][3], F=F[BODY], FT=FT[BODY], UV=UV, W=W, **{'J_' + k: v for k, v in tex['m1'][4].items()})
