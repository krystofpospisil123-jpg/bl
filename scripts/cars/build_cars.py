"""Realistic everyday and sports cars (public/data/models/cars.bin and cars-masks.png).

Usage: python3 build_cars.py <out dir>        Needs numpy and pillow.
Original generic designs, no brand shapes or logos. A body is a loft of cross-sections along the
car; windows, lamps, trim and panel gaps are painted into one mask sheet per car (side, front,
rear and top view), so they stay crisp on a light mesh. Ground at y = 0, +z forward, metres.
"""
import json, struct, sys
import numpy as np
from PIL import Image

OUT = sys.argv[1]
SIDE, FRONT, REAR, TOPZ, PLAIN = range(5)

# e half length, W half width, H height, wheels (x, radius, z front, z rear), belt line, top line points (z, y)
# rs = z where the side windows end, b = B and C pillar places.
CARS = {
    'hatch': dict(e=2.06, W=.89, H=1.47, w=(.76, .315, 1.25, -1.30), belt=.95, top=[(2.06, .70), (1.85, .77), (1.45, .87), (1.0, .95), (.25, 1.385), (-.05, 1.455), (-.5, 1.47), (-1.2, 1.43), (-1.62, 1.365), (-1.90, 1.02), (-2.0, .93), (-2.06, .90)], rs=-1.52, b=(-.08, -1.0), rear_plate=.70),
    'liftback': dict(e=2.35, W=.91, H=1.46, w=(.78, .325, 1.40, -1.28), belt=.95, top=[(2.35, .70), (2.1, .77), (1.6, .88), (1.12, .95), (.32, 1.385), (.0, 1.45), (-.4, 1.46), (-1.0, 1.41), (-1.45, 1.27), (-1.98, 1.06), (-2.25, 1.03), (-2.35, 1.0)], rs=-1.50, b=(-.02, -.92), rear_plate=.70),
    'estate': dict(e=2.35, W=.91, H=1.49, w=(.78, .325, 1.40, -1.28), belt=.95, top=[(2.35, .70), (2.1, .77), (1.6, .88), (1.12, .95), (.32, 1.39), (.0, 1.455), (-.5, 1.475), (-1.4, 1.45), (-1.98, 1.40), (-2.18, 1.03), (-2.28, .93), (-2.35, .90)], rs=-1.88, b=(-.02, -.92), rear_plate=.70, rails=1),
    'superb': dict(e=2.43, W=.93, H=1.47, w=(.80, .335, 1.51, -1.33), belt=.955, top=[(2.43, .70), (2.2, .78), (1.7, .89), (1.2, .96), (.38, 1.395), (.05, 1.46), (-.4, 1.47), (-1.05, 1.415), (-1.55, 1.25), (-2.03, 1.07), (-2.33, 1.04), (-2.43, 1.01)], rs=-1.58, b=(.02, -.92), rear_plate=.72),
    'suv': dict(e=2.35, W=.94, H=1.68, w=(.81, .37, 1.42, -1.37), belt=1.09, top=[(2.35, .86), (2.12, .94), (1.65, 1.03), (1.15, 1.09), (.40, 1.565), (.1, 1.645), (-.4, 1.665), (-1.3, 1.635), (-1.9, 1.57), (-2.14, 1.18), (-2.25, 1.06), (-2.35, 1.02)], rs=-1.80, b=(-.02, -.93), rear_plate=.80, rails=1, clad=1),
    'city': dict(e=1.80, W=.82, H=1.49, w=(.69, .295, 1.18, -1.24), belt=.95, top=[(1.80, .74), (1.62, .81), (1.35, .89), (1.0, .95), (.38, 1.39), (.08, 1.465), (-.4, 1.485), (-1.0, 1.45), (-1.44, 1.39), (-1.66, 1.02), (-1.74, .93), (-1.80, .90)], rs=-1.36, b=(-.05, -.90), rear_plate=.68),
    # Sports cars: mid-engine supercar, rear-engine coupe, hot liftback.
    'rosso': dict(e=2.30, W=.98, H=1.18, w=(.835, .345, 1.33, -1.30), belt=.83, top=[(2.30, .56), (2.06, .67), (1.5, .81), (1.02, .875), (.12, 1.125), (-.15, 1.175), (-.45, 1.18), (-.85, 1.115), (-1.45, .985), (-1.95, .93), (-2.18, .945), (-2.30, .92)], rs=-.52, b=(-.44, -9), rear_plate=.47, front_plate=.33,
        sport=1, two=1, fast=1, rg=(-1.55, -.80), wn=(.86, 2.7, -1.1), y0=.13, face='blade', tail='round', flare=(.022, .05), seat=-.28, pipes=(.16, .27), louvre=1, intake=1, spokes=7),
    'gt': dict(e=2.26, W=.93, H=1.29, w=(.795, .345, 1.27, -1.19), belt=.875, top=[(2.26, .60), (2.02, .71), (1.5, .845), (1.08, .915), (.30, 1.225), (.0, 1.285), (-.3, 1.29), (-.85, 1.215), (-1.5, 1.035), (-1.88, .945), (-2.12, .955), (-2.26, .90)], rs=-1.02, b=(-.34, -9), rear_plate=.50, front_plate=.36,
        sport=1, two=1, fast=1, rg=(-1.52, -.72), wn=(.90, 2.1, -.9), y0=.14, face='round', tail='bar', flare=(.016, .055), seat=-.16, pipes=(.42, .52), louvre=2, spokes=5),
    'rs': dict(e=2.36, W=.925, H=1.42, w=(.795, .345, 1.41, -1.27), belt=.93, top=[(2.36, .68), (2.1, .755), (1.6, .865), (1.12, .93), (.30, 1.345), (.0, 1.41), (-.4, 1.42), (-1.0, 1.37), (-1.45, 1.23), (-1.98, 1.03), (-2.27, 1.035), (-2.36, 1.0)], rs=-1.50, b=(-.02, -.92), rear_plate=.68, front_plate=.42,
        sport=1, fast=1, long=1, y0=.15, face='wide', tail='wide', flare=(.012, .022), pipes=(.50, .60), spokes=5),
}
CARS['liftback'].update(fast=1, long=1); CARS['superb'].update(fast=1, long=1); CARS['estate'].update(long=1)
LAYERS = list(CARS)
ss = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((np.asarray(x, float) - a) / (b - a), 0, 1))

class Shape:
    def __init__(s, c):
        s.c = c; z, y = np.array(sorted(c['top'])).T; s.zz = np.linspace(-c['e'], c['e'], 1401)
        t = np.interp(s.zz, z, y)
        k = 41; ker = np.hanning(k); ker /= ker.sum(); s.tt = np.convolve(np.pad(t, k // 2, 'edge'), ker, 'valid')
    def top(s, z): return np.interp(z, s.zz, s.tt)
    def ends(s, z): return np.clip((np.abs(z) - (s.c['e'] - .16)) / .16, 0, 1)
    def width(s, z):
        c = s.c; r = .40; t = np.clip((np.abs(z) - (c['e'] - r)) / r, 0, 1)
        return c['W'] * (1 - .085 * ss(c['e'] - 1.25, c['e'], np.abs(z))) * np.maximum(1 - t ** 3.4, 0) ** (1 / 3.4)
    def belt(s, z): return np.minimum(s.c['belt'] + .035 * ss(1, -2, z) , s.top(z) - .045)
    def low(s, y, z):
        """Side shape below the belt line as a factor of the width, with a crease and a tucked sill."""
        b = s.belt(z); u = (y - .2) / (b - .2)
        f = np.interp(u, [0, .06, .2, .45, .66, .74, .80, .92, 1], [.925, .955, .972, .992, 1.0, .998, .982, .972, .945])
        return f
    def side_x(s, z, y): return s.width(z) * s.low(y, z)
    def section(s, z, n):
        """Half outline from the middle of the floor over the side to the middle of the top."""
        c = s.c; e = s.ends(z); b, tp = s.belt(z), s.top(z)
        cut = (1 - np.maximum(1 - e ** 2.6, 0) ** (1 / 2.6)); tp = tp - .10 * cut; b = min(b, tp - .04); y0 = c.get('y0', .19) + .09 * cut
        w = s.width(z); h = tp - b; k = ss(.1, .38, h)
        y = np.linspace(y0, b, 60); lower = np.c_[w * s.low(y, z), y]
        th = np.linspace(0, np.pi / 2, 160); N = 2.5 + 2.6 * k
        yy = np.sin(th) ** (2 / N); X = lower[-1, 0] * (1 - .235 * k * yy); up = np.c_[X * np.cos(th) ** (2 / N), b + h * yy]
        P = np.r_[[[0, y0]], lower, up[1:]]
        d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]; a = d[1]; fl = 2
        t = np.r_[np.linspace(0, a, fl + 1)[:-1], a + (d[-1] - a) * np.linspace(0, 1, n - fl)]
        Q = np.c_[np.interp(t, d, P[:, 0]), np.interp(t, d, P[:, 1])]
        lean = np.interp(Q[:, 1], [.2, .32, .5, .62, .8, 1.1], [-.045, 0, 0, -.012, -.05, -.07]) * ss(.0, 1, e)
        return np.c_[Q[:, 0], Q[:, 1], z + np.sign(z) * lean]

# ------------------------------------------------------------------ mask sheets: 2048 x 1024 per car
SW, SH = 2048, 1024
def uv_of(zone, x, y, z):
    x = np.abs(x)
    if zone == SIDE: return (z + 2.5) / 5 * 2048, 1 + np.clip(y, 0, 1.7) / 1.72 * 700
    if zone == FRONT: return (y - .1) / 1.6 * 533, 712 + x / 1.0 * 308
    if zone == REAR: return 533 + (y - .1) / 1.6 * 533, 712 + x / 1.0 * 308
    return 1070 + (z + 2.5) / 5 * 976, 712 + x / 1.0 * 308

def band(v, a, b, w): return np.clip((v - a) / w + .5, 0, 1) * np.clip((b - v) / w + .5, 0, 1)
def ge(v, a, w): return np.clip((v - a) / w + .5, 0, 1)
def stroke(d, half, w): return np.clip((half - np.abs(d)) / w + .5, 0, 1)

def masks(s, name):
    c = s.c; e, W = c['e'], c['W']; img = np.zeros((SH, SW, 4)); up = np.maximum
    R, xw = c['w'][1], c['w'][0]; zf, zr = c['w'][2], c['w'][3]; Ra = R + .052
    # --- side
    Y, Z = np.mgrid[0:704, 0:2048]; Z = Z / 2048 * 5 - 2.5; Y = (Y - 1) / 700 * 1.72; p = .0032
    edge = np.minimum(s.top(Z + .16), np.minimum(s.top(Z - .13), s.top(Z)))
    wz, wk, wr = c.get('wn', (.93 + .12 * c.get('long', 0), 1.35, .38)); two = c.get('two')
    B = s.belt(Z); end = c['rs'] + (Y - B) * wr
    win = ge(Y, B + .035, p) * ge(edge - .075, Y, p) * ge(Z, end, p) * ge(wz - (Y - B) * wk, Z, p) * ge(edge - B, .16, .02)
    pil = up(band(Z + (Y - B) * .10, c['b'][0] - .045, c['b'][0] + .045, p), band(Z - (Y - B) * .10, c['b'][1] - .02, c['b'][1] + .02, p))
    frame = ge(Y, B + .012, p) * ge(edge - .055, Y, p) * ge(Z, end - .035, p) * ge(wz + .06 - (Y - B) * wk, Z, p) * ge(edge - B, .13, .02)
    glass = win * (1 - pil); trim = np.clip(frame - glass, 0, 1)
    dw = np.minimum(np.hypot(Z - zf, Y - R), np.hypot(Z - zr, Y - R))
    clad = ge((.235 if c.get('sport') else .27) + (.07 if c.get('clad') else 0), Y, p)
    if c.get('clad'): clad = up(clad, ge(Ra + .055, dw, p))
    trim = up(trim, clad)
    # Doors: front edge, B and C cuts, sill line; the rear door follows the wheel arch.
    dz0, dz1, dz2 = zf - Ra - .10, c['b'][0] - .0, (c['b'][0] if two else c['b'][1]) - .02
    g = stroke(Z - dz0 + .10 * ss(.75, 1.0, Y), .0035, p) * band(Y, .33, B + .02, p)
    if two: arcz = zr + Ra + .16; dz1 = max(dz1, arcz) if c.get('intake') else dz1
    g = up(g, stroke(Z - dz1 + (Y - B) * .10 * (Y > B), .0035, p) * band(Y, .33, B + .3, p) * ge(edge - .03, Y, p))
    arc = np.where(Y < R + Ra * .75, zr + np.sqrt(np.maximum((Ra + .07) ** 2 - (Y - R) ** 2, 0)), dz2 - 0 * Y)
    arc = np.maximum(arc, dz2 - .0); g = up(g, stroke(Z - arc, .0035, p) * band(Y, .33, B + .02, p) * (0 if two else 1))
    g = up(g, stroke(Y - .33, .0035, p) * band(Z, dz1 if two else zr + Ra + .06, dz0, p))
    g = up(g, stroke(Y - (s.top(Z) - .10), .003, p) * band(Z, dz0 + .02, e - .22, p) * .8)  # bonnet edge
    fl = np.hypot(Z + (zr + .10), 0) ; fuel = np.maximum(np.abs(Z - zr + .04), np.abs(Y - (B - .15))) ; g = up(g, stroke(fuel - .075, .0025, p) * .8 * (0 if c.get('intake') else 1))
    if c.get('intake'):  # air for the engine behind the door
        q = (Z - (zr + Ra + .045)) / .20; trim = up(trim, band(q, 0, 1 - .0 * Y, p / .2) * band(Y, .40 + .10 * q, .735 - .16 * q, p) * ge(Z, zr + Ra + .045, p))
    # Lamps wrap around the corners.
    hl_y = s.top(np.array(e - .30)) - .135; cz = e - np.abs(Z)
    slant = (e - Z)
    head = ge(Z, e - .40, p) * ge(Y, hl_y - .055 + .13 * np.clip(slant - .05, 0, 1), p) * ge(hl_y + .055 + .03 * slant, Y, p)
    tl_y = float(s.belt(np.array(-e + .4)) - .10); ts = Z + e
    tail = ge(-e + .34, Z, p) * ge(Y, tl_y - .075 + .16 * np.clip(ts - .05, 0, 1), p) * ge(tl_y + .06 - .05 * ts, Y, p)
    face, tl = c.get('face'), c.get('tail')
    if face == 'round': head = head * 0
    if face == 'blade': head = ge(Z, e - .52, p) * ge(Y, hl_y + .02 + .16 * np.clip(slant - .05, 0, 1), p) * ge(hl_y + .060 + .17 * slant, Y, p)
    if tl == 'round': tail = tail * 0
    if tl == 'bar': tail = ge(-e + .26, Z, p) * band(Y, tl_y - .005, tl_y + .045 - .04 * ts, p)
    lamp = up(head * .5, tail * .5)
    lamp = up(lamp, head * stroke(Y - (hl_y - .040 + .13 * np.clip(slant - .05, 0, 1)), .007, p))
    lamp = up(lamp, tail * stroke(Y - (tl_y + .035 - .05 * ts), .008, p))
    lamp = up(lamp, .55 * stroke(np.maximum(np.abs(Z - dz0 - .12) / 2.2, np.abs(Y - (B - .22))) - 0, .012, p) * 0)
    img[0:704] = np.stack([glass, trim * (1 - glass), lamp, g], 2)
    # --- front and rear: rows = |x| (0..1), columns = height
    X, Y = np.mgrid[0:312, 0:533]; X = X / 308.; Y = Y / 533 * 1.6 + .1; p = .0036
    wf = s.width(np.array(e - .05)); q = X / W
    head = ge(X, .50 * W, p) * ge(Y, hl_y - .055 + .0 * X, p) * ge(hl_y + .052 - .16 * np.clip(.66 * W - X, 0, 1), Y, p)
    if face == 'round': head = ge(.092, np.hypot(X - .70 * W, (Y - hl_y - .035) * .9), p)
    if face == 'blade': head = ge(X, .44 * W, p) * ge(Y, hl_y + .02 + .05 * (X - .5), p) * ge(hl_y + .060 + .05 * (X - .5), Y, p)
    ly = hl_y + (.035 if face == 'round' else .038 if face == 'blade' else .005)
    dr = np.hypot(X - .70 * W, Y - ly); proj = ge(.018 if face == 'blade' else .036, dr, p)
    lamp = up(head * .5, up(head * stroke(Y - (hl_y - .040), .007, p), head * proj * .85))
    if face == 'round': lamp = up(head * .5, head * up(proj * .9, stroke(np.hypot(X - .70 * W, (Y - ly) * .9) - .076, .006, p)))
    if face == 'blade': lamp = up(head * .5, up(head * stroke(Y - (hl_y + .028 + .05 * (X - .5)), .006, p), head * proj * .85))
    lamp *= 1 - .5 * head * stroke(dr - .041, .004, p)
    gy0, gy1 = hl_y - .085, hl_y + .035
    grille = ge(.47 * W - .25 * np.abs(Y - (gy0 + gy1) / 2), X, p) * band(Y, gy0, gy1, p)
    low = band(Y, .235, .315, p) * ge(.62 * W, X, p); fog = ge(X, .70 * W, p) * band(Y, .285, .385, p) * ge(.9 * W, X, p)
    if face in ('round', 'blade'):
        grille = 0 * X; low = band(Y, .215, .30, p) * ge(.34 * W, X, p)
        fog = band(X, (.36 if face == 'blade' else .42) * W, .88 * W, p) * band(Y, .205, (.40 if face == 'blade' else .335) - .10 * np.clip(.7 * W - X, 0, 1), p)
    if face == 'wide': low = band(Y, .20, .335, p) * ge(.60 * W + .5 * (.30 - Y), X, p); fog = ge(X, .69 * W, p) * band(Y, .215, .40, p) * ge(.93 * W, X, p)
    trim = np.clip(grille + low + fog + ge(.17 if c.get('sport') else .235, Y, p), 0, 1)
    g = stroke(Y - (hl_y + .058), .003, p) * ge(.70 * W, X, p) * .9
    g = up(g, grille * (np.abs(((Y - gy0) / .024) % 1 - .5) < .2) * .8); g = up(g, up(low, fog if c.get('sport') else 0) * (np.abs((Y / .022) % 1 - .5) < .2) * .7)
    lamp = up(lamp, (0 if c.get('sport') else .85) * ge(.022, np.hypot(X - .80 * W, Y - .335), p) * (1 if not c.get('clad') else 1))
    img[712:1024, 0:533] = np.stack([0 * X, trim * (1 - np.clip(lamp * 2, 0, 1)), lamp, g], 2)
    # rear
    zt = np.interp(Y[0], s.top(np.linspace(-e, -e + .9, 200)), np.linspace(-e, -e + .9, 200))
    ry0, ry1 = s.belt(np.array(-e + .5)) + (.07 if not c.get('fast') else 9), s.top(np.array(c['rs'] - .1)) - .06
    half = lambda y: .74 * W - .22 * np.clip(y - ry0, 0, 1)
    glass = band(Y, ry0, ry1, p) * ge(half(Y), X, p); trim = np.clip(band(Y, ry0 - .02, ry1 + .02, p) * ge(half(Y) + .02, X, p) - glass, 0, 1)
    tail = ge(X, .52 * W, p) * ge(Y, tl_y - .075, p) * ge(tl_y + .06 - .10 * np.clip(.70 * W - X, 0, 1), Y, p)
    lamp = up(tail * .5, tail * stroke(Y - (tl_y + .035), .009, p)); lamp = up(lamp, tail * band(X, .74 * W, .755 * W, p) * 1.0)
    mesh = 0 * X
    if tl == 'round':
        d1, d2 = np.hypot(X - .60 * W, Y - tl_y + .02), np.hypot(X - .80 * W, Y - tl_y + .02); tail = up(ge(.066, d1, p), ge(.066, d2, p))
        lamp = up(tail * .5, tail * up(stroke(d1 - .050, .009, p), stroke(d2 - .050, .009, p))); mesh = band(Y, tl_y - .10, tl_y + .06, p) * ge(.91 * W, X, p)
    if tl == 'bar':
        tail = band(Y, tl_y - .005, tl_y + .045, p); lamp = up(tail * .5, tail * stroke(Y - tl_y - .022, .010, p)); mesh = band(Y, tl_y + .055, tl_y + .078, p) * ge(.80 * W, X, p)
    if tl == 'wide': mesh = band(Y, tl_y - .012, tl_y + .012, p) * ge(.55 * W, X, p); lamp = up(lamp, .5 * mesh); lamp = up(lamp, mesh * stroke(Y - tl_y, .005, p)); mesh = 0 * X
    lamp = up(lamp, .5 * band(Y, .33, .36, p) * band(X, .62 * W, .80 * W, p) * (0 if c.get('sport') else 1))
    trim = up(trim, mesh); trim = up(trim, ge((.36 - .05 * X) if c.get('sport') else .30, Y, p)); py = c['rear_plate']; trim = up(trim, band(Y, py + .07, py + .085, p) * ge(.30, X, p))
    g = stroke(X - .80 * W, .0035, p) * band(Y, .46, tl_y - .075, p); g = up(g, stroke(Y - .46, .0035, p) * ge(.80 * W, X, p))
    g = up(g, stroke(np.maximum(np.abs(X) - .29, np.abs(Y - py) - .085), .0025, p) * .5); g = up(g, mesh * (np.abs((Y / .02) % 1 - .5) < .2) * .8)
    if c.get('sport'): g = up(g, ge(.31, Y, p) * (np.abs((X / .16) % 1 - .5) < .05) * .9)  # diffuser fins
    if c.get('fast') and not two: g = up(g, stroke(Y - (tl_y + .072), .003, p) * ge(.74 * W, X, p) * .6)
    img[712:1024, 533:1066] = np.stack([glass, trim * (1 - glass) * (1 - np.clip(lamp * 2, 0, 1)), lamp, g], 2)
    # --- top: windscreen, bonnet, roof, sloping rear screen
    X, Z = np.mgrid[0:312, 0:976]; X = X / 308.; Z = Z / 976 * 5 - 2.5; p = .006
    pts = sorted(c['top'], reverse=True); zc, zr0 = pts[3][0], pts[4][0]
    def roofw(z): h = s.top(z) - s.belt(z); return s.width(z) * .945 * (1 - .235 * ss(.1, .38, h))
    rw = roofw(Z)
    screen = band(Z, zr0 + .06, zc - .02, p) * ge(rw - .075 - .02 * (zc - Z), X, p)
    ring = band(Z, zr0 + .0, zc + .05, p) * ge(rw - .045, X, p)
    glass, trim = screen, np.clip(ring - screen, 0, 1)
    if c.get('fast'):
        z0, z1 = c.get('rg', (pts[9][0] + .02, pts[7][0] - .13))
        gl = band(Z, z0, z1, p) * ge(rw - .09, X, p); glass = up(glass, gl); trim = up(trim, np.clip(band(Z, z0 - .03, z1 + .04, p) * ge(rw - .06, X, p) - gl, 0, 1))
    hb = stroke(X - (s.width(Z) * .86 - .05 * np.clip(Z - zc, 0, 2)), .004, p) * band(Z, zc + .05, e - .28, p)
    g = up(hb, stroke(Z - (zc + .055), .004, p) * ge(.80 * W, X, p) * .0)
    roof = band(Z, c['rs'] - .15, zr0 - .02, p); g = up(g, roof * stroke(X - (rw - .085), .004, p) * .7)
    if c.get('louvre'):  # slats over the engine
        a, b_ = (pts[-3][0] + .08, z0 - .06); lv = band(Z, a, b_, p) * ge(.40 * W, X, p) * (np.abs((Z / .062) % 1 - .5) < .26); trim = up(trim, lv); g = up(g, lv * .5)
    if name == 'rosso': v = band(Z, 1.30, 1.62, p) * band(X, .22 * W + .25 * (1.62 - Z), .50 * W, p); trim = up(trim, v)  # bonnet vents
    # Lamps seen from above keep the front and rear painting's edge.
    img[712:1024, 1070:2046] = np.stack([glass, trim, 0 * X, g], 2)
    o = np.clip(img, 0, 1); o[..., 3] = 1 - o[..., 3]
    return (o * 255).round().astype(np.uint8)

# ------------------------------------------------------------------ meshes
class Mesh:
    def __init__(s): s.P, s.N, s.UV, s.C, s.M, s.I, s.n = [], [], [], [], [], [], 0
    def add(s, P, N, I, col=(1, 1, 1), paint=0, rough=.5, part=PLAIN, uv=None, metal=0., layer=0):
        k = len(P); o = np.ones((k, 1)); s.P.append(P); s.N.append(N); s.UV.append(np.zeros((k, 2)) if uv is None else uv)
        s.C.append(np.c_[o * col[0], o * col[1], o * col[2], o * paint]); s.M.append(np.c_[o * rough, o * part / 255, o * layer / 255, o * metal]); s.I.append(np.asarray(I) + s.n); s.n += k
    def box(s, c, h, rot=None, **k):
        """Box with softened look: flat faces."""
        P, N, I = [], [], []
        for a in range(3):
            for d in (-1, 1):
                n = np.zeros(3); n[a] = d; u = np.roll(n, 1) * 1.; v = np.cross(n, u); o = len(P)
                for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)): P.append((n + u * su + v * sv) * h); N.append(n)
                I += [[o, o + 1, o + 2], [o, o + 2, o + 3]]
        P, N = np.array(P), np.array(N)
        if rot is not None: P, N = P @ rot.T, N @ rot.T
        s.add(P + c, N, I, **k)
    def blob(s, c, h, n=8, m=6, pw=.6, **k):
        """Rounded box (superellipsoid)."""
        th = np.linspace(0, 2 * np.pi, n + 1); ph = np.linspace(-np.pi / 2, np.pi / 2, m + 1); f = lambda v: np.sign(v) * np.abs(v) ** pw
        T, F_ = np.meshgrid(th, ph); D = np.stack([f(np.cos(F_)) * f(np.cos(T)), f(np.sin(F_)), f(np.cos(F_)) * f(np.sin(T))], 2)
        P = (D * h).reshape(-1, 3); N = np.stack([np.cos(F_) * np.cos(T), np.sin(F_), np.cos(F_) * np.sin(T)], 2).reshape(-1, 3)
        a = np.arange(m * (n + 1)).reshape(m, n + 1)[:, :-1].ravel(); I = np.r_[np.c_[a, a + n + 1, a + 1], np.c_[a + 1, a + n + 1, a + n + 2]]
        s.add(P + c, N, I, **k)
    def lathe(s, prof, seg, **k):
        """Surface of revolution about the x axis from (x, r) points, faces outwards along the profile's left."""
        pr = np.array(prof, float); d = np.gradient(pr, axis=0); nn = np.c_[-d[:, 1], d[:, 0]]; nn /= np.linalg.norm(nn, axis=1, keepdims=True)
        a = np.linspace(0, 2 * np.pi, seg + 1); P, N = [], []
        for (x, r), (nx, nr) in zip(pr, nn):
            P.append(np.c_[np.full(seg + 1, x), r * np.sin(a), r * np.cos(a)]); N.append(np.c_[np.full(seg + 1, nx), nr * np.sin(a), nr * np.cos(a)])
        P, N = np.concatenate(P), np.concatenate(N); I = []
        for i in range(len(pr) - 1):
            for j in range(seg): b = i * (seg + 1) + j; I += [[b, b + 1, b + seg + 1], [b + 1, b + seg + 2, b + seg + 1]]
        I = np.array(I); g = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]])
        flip = (g * N[I[:, 0]]).sum() < 0; s.add(P, N, I[:, ::-1] if flip else I, **k)
    def unpainted(s, col):
        """Fixed colour instead of the tint (rims on traffic cars)."""
        o = Mesh(); o.__dict__.update(s.__dict__); o.C = [np.where(c[:, 3:] > .5, np.r_[col, 0.], c) for c in s.C]; return o
    def merged(s, other, T=None, mirror=False):
        k = [np.concatenate(getattr(other, a)) for a in ('P', 'N')]; P, N = k; I = np.concatenate(other.I)
        if mirror: P, N = P * [-1, 1, -1], N * [-1, 1, -1]
        s.P.append(P + (0 if T is None else T)); s.N.append(N); s.UV += other.UV; s.C += other.C; s.M += other.M; s.I.append(I + s.n); s.n += len(P)

def wheel(R, seg, spokes=True, n=5, sport=0):
    m = Mesh(); w = .125 if sport else .105; r = R * (.76 if sport else .67); ty = dict(col=(.022, .022, .023), rough=.92)
    m.lathe([(-w * .9, r), (-w, r + .02), (-w * 1.0, R - .035), (-w * .82, R - .007), (-w * .5, R), (w * .5, R), (w * .82, R - .007), (w, R - .035), (w * 1.02, r + .03), (w * .93, r + .004), (w * .88, r - .004)][::1], seg, **ty)
    al = dict(col=(1, 1, 1), paint=1, rough=.27, metal=.85)
    m.lathe([(w * .90, r + .004), (w * .97, r - .004), (w * .88, r - .022), (w * .1, r - .034), (-w * .8, r - .02)], seg, **al)
    m.lathe([(w * .12, R * .47), (w * .12, .03)], seg, col=(.32, .32, .33), rough=.35, metal=.7)  # brake disc
    m.lathe([(-w * .1, r - .02), (-w * .1, .0)], max(8, seg // 2), col=(.012, .012, .012), rough=.9)
    for i in range(n):
        for off in (-.165, .165) if spokes else (0,):
            a = i / n * 2 * np.pi; hw0, hw1 = (.017, .012) if spokes else (.045, .035); r0, r1 = .035, r - .008
            P = []
            for rr, hw, x0, ang in ((r0, hw0, w * .80, a + off * .35), (r1, hw1, w * .86, a + off * 1.15)):
                u = np.array([0, np.sin(ang), np.cos(ang)]); v = np.array([0, np.cos(ang), -np.sin(ang)])
                for sx, sv in ((0, -1), (0, 1), (-.03, 1.25), (-.03, -1.25)): P.append(u * rr + v * hw * sv + [x0 + sx, 0, 0])
            P = np.array(P); Q, N, I = [], [], []
            for f in ((0, 1, 5, 4), (1, 2, 6, 5), (3, 0, 4, 7)):
                g = np.cross(P[f[1]] - P[f[0]], P[f[3]] - P[f[0]]); g /= np.linalg.norm(g); c = P[list(f)].mean(0) - P.mean(0); o = len(Q); Q += [P[j] for j in f]
                sg = np.sign(g @ c) or 1; N += [g * sg] * 4; I += [[o, o + 1, o + 2], [o, o + 2, o + 3]] if sg > 0 else [[o, o + 2, o + 1], [o, o + 3, o + 2]]
            m.add(np.array(Q), np.array(N), I, **al)
    m.lathe([(w * .55, .062), (w * .86, .052), (w * .90, .03), (w * .90, 0)], 12, **al)
    return m

def body(name, s, nz, ns, hi):
    c = s.c; e = c['e']; layer = LAYERS.index(name); m = Mesh()
    q = np.linspace(.12, 1, max(6, nz // 7)); tq = (1 - (1 - q) ** 3.4) ** (1 / 3.4); endz = e - .40 + .40 * tq
    mid = np.linspace(-endz[0], endz[0], nz - 2 * len(q) + 2)[1:-1]; zs = np.r_[-endz[::-1], mid, endz]
    G = np.array([s.section(z, ns) for z in zs])  # nz x ns x 3
    full = np.concatenate([G, G[:, -2:0:-1] * [-1, 1, 1]], 1); ncol = full.shape[1]; nz = len(zs)
    R, zf, zr = c['w'][1], c['w'][2], c['w'][3]; Ra = R + .052
    d = np.minimum(np.hypot(full[..., 2] - zf, full[..., 1] - R), np.hypot(full[..., 2] - zr, full[..., 1] - R))
    fl = c.get('flare', (.016, .016)); fl = np.where(full[..., 2] > 0, fl[0], fl[1]); wd = .14 if c.get('sport') else .05
    full[..., 0] += np.sign(full[..., 0]) * fl * np.exp(-((np.maximum(d - Ra, 0)) / wd) ** 2) * (np.abs(full[..., 0]) > .5) * (full[..., 1] > .22)
    V = full.reshape(-1, 3); a = np.arange(nz * ncol).reshape(nz, ncol); a2 = np.roll(a, -1, 1)
    quads = np.stack([a[:-1], a2[:-1], a2[1:], a[1:]], 2).reshape(-1, 4)
    T = np.r_[quads[:, [0, 1, 2]], quads[:, [0, 2, 3]]]; g = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    if (g * (V[T].mean(1) - [0, .7, 0])).sum() < 0: T = T[:, ::-1]; g = -g
    ok = np.linalg.norm(g, axis=1) > 1e-9; T, g = T[ok], g[ok]
    N = np.zeros_like(V)
    for k in range(3): np.add.at(N, T[:, k], g)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    fn = g / np.linalg.norm(g, axis=1, keepdims=True); ctr = V[T].mean(1); ax = np.abs(fn)
    zone = np.full(len(T), TOPZ); zone[(ax[:, 0] > ax[:, 2]) & (ax[:, 0] > ax[:, 1] * .8)] = SIDE
    fr = (ax[:, 2] >= ax[:, 0]) & (np.abs(fn[:, 2]) > (.62)) & (ax[:, 2] > ax[:, 1] * .75)
    zone[fr & (ctr[:, 2] > e - .45)] = FRONT; zone[fr & (ctr[:, 2] < -e + (.2 if c.get('fast') else .62))] = REAR
    # A narrow rounded nose between bonnet and front belongs to the front painting.
    zone[(zone == TOPZ) & (ctr[:, 2] > e - .07)] = FRONT; under = fn[:, 1] < -.6
    zone[under] = PLAIN
    for zn in (SIDE, FRONT, REAR, TOPZ, PLAIN):
        t = T[zone == zn]
        if not len(t): continue
        ids, inv = np.unique(t, return_inverse=True); I = inv.reshape(-1, 3); P = V[ids]
        if zn == PLAIN: m.add(P, N[ids], I, col=(.02, .02, .02), rough=.95, part=6, layer=layer)
        else:
            u, v = uv_of(zn, P[:, 0], P[:, 1], P[:, 2]); m.add(P, N[ids], I, paint=1, rough=.32, part=zn, layer=layer, uv=np.c_[(u + .5) / SW, (v + .5) / SH], metal=.3)
    # Wheel housings: the lip follows the bodywork, dark inside.
    seg = 20 if hi else 10
    for sx in (-1, 1):
        for zc in (zf, zr):
            a = np.linspace(-.42, np.pi + .42, seg + 1); zz, yy = zc + Ra * np.cos(a), np.maximum(R + Ra * np.sin(a), .19); xo = s.side_x(zz, np.maximum(yy, .2)) + np.interp(zc, [-1, 1], c.get('flare', (.016, .016))[::-1]) - .001
            P = np.r_[np.c_[xo, yy, zz], np.c_[xo - .03, yy, zz], np.c_[xo * 0 + .50, yy, zz]]; n = np.c_[0 * a, -np.sin(a), -np.cos(a)]; I = []
            for r in (0, 1):
                for j in range(seg): b = r * (seg + 1) + j; I += [[b, b + 1, b + seg + 1], [b + 1, b + seg + 2, b + seg + 1]]
            P = P * [sx, 1, 1]; I = np.array(I); g = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]]); N3 = np.r_[n, n, n]
            if (g * N3[I[:, 0]]).sum() < 0: I = I[:, ::-1]
            m.add(P, N3, I, col=(.013, .013, .013), rough=.95)
            P = np.array([[.50 * sx, .16, zc - Ra], [.50 * sx, .16, zc + Ra], [.50 * sx, R + Ra, zc + Ra], [.50 * sx, R + Ra, zc - Ra]]); I = [[0, 1, 2], [0, 2, 3]] if sx < 0 else [[0, 2, 1], [0, 3, 2]]
            m.add(P, np.tile([sx, 0, 0], (4, 1)), I, col=(.008, .008, .008), rough=1)
    # Mirrors, handles, rails, aerial.
    zm = sorted(c['top'], reverse=True)[3][0] - .33; ym = s.belt(np.array(zm)) + .075; xm = float(s.side_x(np.array(zm), np.array(ym - .1)))
    k = dict(n=10, m=6) if hi else dict(n=6, m=4)
    for sx in (-1, 1):
        m.blob([sx * (xm + .105), ym, zm], np.array([.105, .066, .048]), paint=1, rough=.3, metal=.3, **k)
        m.box([sx * (xm + .11), ym, zm - .046], np.array([.085, .05, .006]), col=(.25, .27, .3), rough=.03, metal=1)
        m.box([sx * (xm + .0), ym - .055, zm], np.array([.05, .014, .024]), col=(.02, .02, .02))
        for zh in ((c['b'][0] + .20,) if c.get('two') else (c['b'][0] + .16, c['b'][1] + .16)):
            yh = s.belt(np.array(zh)) - .115; xh = float(s.side_x(np.array(zh), np.array(yh)))
            m.blob([sx * (xh + .008), yh, zh], np.array([.016, .013, .095]), paint=1, rough=.28, metal=.3, **(dict(n=8, m=4) if hi else dict(n=6, m=2)))
        if c.get('rails'):
            zz = np.linspace(-c['e'] + .62, .12, 7)
            for z0, z1 in zip(zz[:-1], zz[1:]):
                y0, y1 = s.top(z0) + .012, s.top(z1) + .012; L = (z1 - z0) / 2 + .004; an = np.arctan2(y1 - y0, z1 - z0); Rx = np.array([[1, 0, 0], [0, np.cos(an), np.sin(an)], [0, -np.sin(an), np.cos(an)]])
                m.box([sx * .62 * c['W'], (y0 + y1) / 2, (z0 + z1) / 2], np.array([.014, .014, L]), rot=Rx, col=(.03, .03, .03), rough=.4)
    # Exhausts and the lip on the boot lid.
    for sx in (-1, 1):
        for xp in c.get('pipes', ()) :
            t = Mesh(); al = dict(col=(.42, .42, .44), rough=.22, metal=1.); n = 14 if hi else 8
            t.lathe([(-.16, .041), (.015, .043), (.02, .038), (.0, .034), (-.10, .032)], n, **al); t.lathe([(-.09, .034), (-.09, 0)], n, col=(.005, .005, .005), rough=1)
            for a in ('P', 'N'): setattr(t, a, [v[:, [2, 1, 0]] * [1, 1, -1] for v in getattr(t, a)])
            m.merged(t, [sx * xp, .29, -e + .045])
    if name == 'rs':
        for x in np.linspace(-.60, .60, 9):
            zl = -s.c['e'] + .10 + .10 * x * x; m.box([x, s.top(np.array(zl)) + .022, zl], np.array([.078, .012, .075]), rot=np.array([[1, 0, 0], [0, .966, .259], [0, -.259, .966]]), paint=1, rough=.3, metal=.3)
    if c.get('sport'): return m
    za = c['rs'] + .12; m.blob([0, s.top(np.array(za)) + .015, za], np.array([.018, .035, .07]), n=6, m=4, pw=1, paint=1, rough=.3)
    return m

def tail_overlay(b):
    """Rear lamp skin for the brake lights: the rear and side faces around the lamps, 3 mm out."""
    m = Mesh(); P, N, UV, C, M, I = [np.concatenate(getattr(b, a)) for a in ('P', 'N', 'UV', 'C', 'M', 'I')]
    part = np.round(M[:, 1] * 255); zmin = P[:, 2].min(); f = np.isin(part[I[:, 0]], (REAR, SIDE)) & (P[I][:, :, 2] < zmin + .45).all(1) & (P[I][:, :, 1] > .5).any(1) & (P[I][:, :, 1] < 1.1).any(1)
    ids, inv = np.unique(I[f], return_inverse=True); m.P = [P[ids] + N[ids] * .003]; m.N = [N[ids]]; m.UV = [UV[ids]]; m.C = [C[ids]]; m.M = [M[ids]]; m.I = [inv.reshape(-1, 3)]; m.n = len(ids); return m

blobs, size, meta = [], 0, {'layers': LAYERS, 'cars': {}}
def put(a):
    global size
    b = a.tobytes(); b += b'\0' * (-len(b) % 4); o = size; blobs.append(b); size += len(b); return [o, a.size]
def emit(m):
    c = lambda k: np.concatenate(getattr(m, k)); q = lambda a: np.clip(np.round(a * 255), 0, 255).astype('u1')
    return dict(v=put(c('P').astype('<f4')), n=put(np.c_[np.round(c('N') * 127), np.zeros(m.n)].astype('i1')), uv=put(np.clip(np.round(c('UV') * 65535), 0, 65535).astype('<u2')), c=put(q(np.c_[c('C')[:, :3] ** (1 / 2.2), c('C')[:, 3]])), m=put(q(c('M'))), i=put(c('I').astype('<u2' if m.n < 65536 else '<u4')))
sheets = []
for name, c in CARS.items():
    s = Shape(c); sheets.append(masks(s, name)); x, R, zf, zr = c['w']
    hi, lo = body(name, s, 74, 30, True), body(name, s, 36, 17, False); wh, wl = wheel(R, 28, True, c.get('spokes', 5), c.get('sport')), wheel(R, 12, False, c.get('spokes', 5), c.get('sport'))
    al = (.40, .41, .43); w0, w1 = wh.unpainted(al), wl.unpainted(al)
    A, Bm = Mesh(), Mesh(); A.merged(hi); Bm.merged(lo)
    for zc in (zf, zr):
        for sx in (1, -1): A.merged(w0, [sx * x, R, zc], sx < 0); Bm.merged(w1, [sx * x, R, zc], sx < 0)
    t = tail_overlay(hi)
    pts = sorted(c['top'], reverse=True)
    meta['cars'][name] = dict(hi=emit(A), lo=emit(Bm), body=emit(hi), tail=emit(t), wheel=emit(wh), wheels=[[x, R, zf], [-x, R, zf], [x, R, zr], [-x, R, zr]], halfLength=c['e'], halfWidth=c['W'],
        # For the view through the windows: belt height, roof height, front seat place, half width inside, arch radius, plate heights.
        cabin=[c['belt'] + .02, c['H'] - .06, c.get('seat', c['b'][0] - .06), c['W'] * .80, R + .052, .50 if name == 'suv' else c.get('front_plate', .40), c['rear_plate'], c['w'][1]], z=[pts[3][0], c['rs'] - .25, zf, zr])
    print(name, 'hi', sum(map(len, A.I)), 'lo', sum(map(len, Bm.I)), 'wheel', sum(map(len, wh.I)), 'tail', sum(map(len, t.I)))
h = json.dumps(meta, separators=(',', ':')).encode(); h += b' ' * (-len(h) % 4)
open(f'{OUT}/cars.bin', 'wb').write(struct.pack('<I', len(h)) + h + b''.join(blobs))
Image.fromarray(np.concatenate(sheets)).save(f'{OUT}/cars-masks.png', optimize=True); print('cars.bin', (len(h) + size) // 1024, 'kB')
