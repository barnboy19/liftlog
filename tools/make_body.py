"""Sculpt LiftLog's anatomy figure (models/body.glb) from scratch.

Run from the project root:
    pip install numpy scipy numba scikit-image fast-simplification
    python3 tools/make_body.py

Original work: every shape below is written by hand as strands, ellipsoids and tapered limbs. No
scan, atlas or other 3D model is read or traced, so the result carries no third-party license.

How it works
  1. core(): a smooth mannequin (trunk, limb bones) that the muscles lie on.
  2. MUSCLES: each muscle is a bundle of strands from origin to insertion. Strands on the trunk are
     pressed onto the core so they wrap around it; limb strands are placed by angle around the bone.
  3. Every muscle becomes a distance field. One smooth surface is stretched over all of them, so the
     body flows from muscle to muscle, and each muscle gets its own piece of it with a thin line between.
  4. Marching cubes turns each field into a mesh. Shading in the creases is baked into vertex colours.
  5. Texture coordinates run across (u) and along (v) the fibres, in metres, so the app can draw them.
     The vertex colour's alpha is how much of the surface is tendon: muscles turn white at their ends.
Only the figure's left half (x > 0) is built; the file mirrors it.

Units are metres: x = the figure's left, y = up, z = front. About 1.8 m tall.
Node names are "<muscle id from js/muscles.js>_<part>", or "ctx_<material>" for everything else.
"""
import json
import struct
import sys
from pathlib import Path

import fast_simplification
import numpy as np
from numba import njit, prange
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from skimage.measure import marching_cubes

OUT = Path(__file__).resolve().parent.parent / "models" / "body.glb"
H = 0.0025 if "--draft" not in sys.argv else 0.004  # voxel size
LO, HI = np.array([0.0, -0.01, -0.17]), np.array([0.50, 1.83, 0.23])
SHAPE = np.ceil((HI - LO) / H).astype(int) + 1
GAP = 0.0003  # half the width of the crease between two muscles
BULK = {"arm": 1.0, "fore": 1.0, "thigh": 1.0, "shin": 1.02}  # overall muscle size per limb

V = lambda *a: np.array(a, float)
lerp = lambda a, b, t: a + (b - a) * t


# ---------- distance fields ----------
@njit(fastmath=True)
def _smin(a, b, k):
    h = max(k - abs(a - b), 0.0) / k
    return min(a, b) - h * h * k * 0.25


@njit(fastmath=True)
def _ell(px, py, pz, c, r):
    x, y, z = px - c[0], py - c[1], pz - c[2]
    k0 = np.sqrt((x / r[0]) ** 2 + (y / r[1]) ** 2 + (z / r[2]) ** 2)
    k1 = np.sqrt((x / r[0] ** 2) ** 2 + (y / r[1] ** 2) ** 2 + (z / r[2] ** 2) ** 2)
    return k0 * (k0 - 1.0) / k1 if k1 > 1e-9 else -min(r[0], r[1], r[2])


@njit(fastmath=True)
def _cone(px, py, pz, a, b, ra, rb):
    ex, ey, ez = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    x, y, z = px - a[0], py - a[1], pz - a[2]
    t = (x * ex + y * ey + z * ez) / (ex * ex + ey * ey + ez * ez)
    t = min(1.0, max(0.0, t))
    return np.sqrt((x - ex * t) ** 2 + (y - ey * t) ** 2 + (z - ez * t) ** 2) - (ra + (rb - ra) * t)


@njit(fastmath=True)
def _prims(px, py, pz, P, k):
    """Smooth union of rows [kind, a(3), b(3), r1, r2, r3]; kind 0 = ellipsoid, 1 = tapered limb."""
    d = 1e3
    for i in range(P.shape[0]):
        q = P[i]
        e = _ell(px, py, pz, q[1:4], q[7:10]) if q[0] == 0 else _cone(px, py, pz, q[1:4], q[4:7], q[7], q[8])
        d = e if i == 0 else _smin(d, e, k)
    return d


@njit(parallel=True, fastmath=True)
def grid_prims(lo, n, h, P, k):
    out = np.empty((n[0], n[1], n[2]), np.float32)
    for i in prange(n[0]):
        for j in range(n[1]):
            for m in range(n[2]):
                out[i, j, m] = _prims(lo[0] + i * h, lo[1] + j * h, lo[2] + m * h, P, k)
    return out


@njit(parallel=True, fastmath=True)
def grid_strands(lo, n, h, C, N, W, T, start, k):
    """Bundle of strands with an elliptical section: W wide along the surface, T thick along N."""
    out = np.empty((n[0], n[1], n[2]), np.float32)
    ns = len(start) - 1
    for i in prange(n[0]):
        for j in range(n[1]):
            for m in range(n[2]):
                px, py, pz = lo[0] + i * h, lo[1] + j * h, lo[2] + m * h
                d = 1e3
                for s in range(ns):
                    best, bi, bt = 1e9, 0, 0.0
                    for q in range(start[s], start[s + 1] - 1):
                        ex, ey, ez = C[q + 1, 0] - C[q, 0], C[q + 1, 1] - C[q, 1], C[q + 1, 2] - C[q, 2]
                        x, y, z = px - C[q, 0], py - C[q, 1], pz - C[q, 2]
                        t = (x * ex + y * ey + z * ez) / (ex * ex + ey * ey + ez * ez + 1e-12)
                        t = min(1.0, max(0.0, t))
                        e = (x - ex * t) ** 2 + (y - ey * t) ** 2 + (z - ez * t) ** 2
                        if e < best:
                            best, bi, bt = e, q, t
                    q, t = bi, bt
                    c0, c1, c2 = C[q, 0] + (C[q + 1, 0] - C[q, 0]) * t, C[q, 1] + (C[q + 1, 1] - C[q, 1]) * t, C[q, 2] + (C[q + 1, 2] - C[q, 2]) * t
                    n0, n1, n2 = N[q, 0] + (N[q + 1, 0] - N[q, 0]) * t, N[q, 1] + (N[q + 1, 1] - N[q, 1]) * t, N[q, 2] + (N[q + 1, 2] - N[q, 2]) * t
                    w, th = W[q] + (W[q + 1] - W[q]) * t, T[q] + (T[q + 1] - T[q]) * t
                    x, y, z = px - c0, py - c1, pz - c2
                    along_n = (x * n0 + y * n1 + z * n2) / np.sqrt(n0 * n0 + n1 * n1 + n2 * n2 + 1e-12)
                    rest = np.sqrt(max(best - along_n * along_n, 0.0))
                    k0 = np.sqrt((rest / w) ** 2 + (along_n / th) ** 2)
                    k1 = np.sqrt((rest / (w * w)) ** 2 + (along_n / (th * th)) ** 2)
                    e = k0 * (k0 - 1.0) / k1 if k1 > 1e-9 else -min(w, th)
                    d = e if s == 0 else _smin(d, e, k)
                out[i, j, m] = d
    return out


def smooth_max(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.maximum(a, b) + h * h * k * .25


# ---------- landmarks ----------
SHOULDER, ELBOW, WRIST = V(0.176, 1.450, -0.012), V(0.262, 1.165, -0.024), V(0.322, 0.912, 0.022)
HIP, KNEE, ANKLE = V(0.098, 0.925, 0.0), V(0.112, 0.500, 0.004), V(0.118, 0.085, -0.028)
ell = lambda c, r: [0, *c, 0, 0, 0, *r]
cone = lambda a, b, ra, rb: [1, *a, *b, ra, rb, 0]

TRUNK = np.array([
    ell((0, 1.315, -0.008), (0.137, 0.200, 0.093)),             # rib cage
    cone((0.0, 1.440, -0.022), (0.130, 1.450, -0.024), 0.055, 0.036),  # shoulder girdle
    ell((0, 1.110, 0.002), (0.112, 0.160, 0.072)),              # waist
    ell((0, 0.985, -0.010), (0.128, 0.115, 0.080)),             # pelvis
    cone((0, 1.450, -0.024), (0, 1.590, -0.004), 0.047, 0.045), # neck
])
BONES = np.array([
    cone(V(.012, 1.466, .046), V(.080, 1.484, .040), 0.0090, 0.0075), cone(V(.080, 1.484, .040), V(.160, 1.498, -.008), 0.0075, 0.0085),
    ell(ELBOW + V(0, 0.004, -0.006), (0.031, 0.026, 0.027)), cone(ELBOW, WRIST, 0.018, 0.0165), ell(WRIST, (0.026, 0.024, 0.0175)),
    cone(KNEE, ANKLE, 0.0235, 0.017), ell(KNEE + V(0, 0.002, 0.004), (0.047, 0.044, 0.043)), ell(KNEE + V(0, 0.012, 0.045), (0.022, 0.027, 0.014)),
    ell(KNEE + V(0, -0.055, 0.034), (0.016, 0.028, 0.013)),
])
DEEP = np.array([  # the darker muscle seen between the outer ones
    cone((0, 1.478, -.020), (0, 1.625, -.014), 0.0490, 0.0500),
    ell(SHOULDER + V(-.004, 0, 0), (0.046, 0.046, 0.046)), cone(lerp(SHOULDER, ELBOW, .05), lerp(SHOULDER, ELBOW, .90), 0.036, 0.028),
    cone(lerp(ELBOW, WRIST, .10), lerp(ELBOW, WRIST, .80), 0.028, 0.0165),
    cone(lerp(HIP, KNEE, -.02), lerp(HIP, KNEE, .45), 0.064, 0.060), cone(lerp(HIP, KNEE, .45), lerp(HIP, KNEE, 1.0), 0.058, 0.028),
    cone(lerp(KNEE, ANKLE, .10) + V(0, 0, -.018), lerp(KNEE, ANKLE, .40) + V(0, 0, -.020), 0.031, 0.032),
    cone(lerp(KNEE, ANKLE, .40) + V(0, 0, -.020), lerp(KNEE, ANKLE, .80) + V(0, 0, -.010), 0.032, 0.020),
])


def core_at(p):
    """Trunk distance and outward direction at points p (n, 3)."""
    f = lambda q: np.array([_prims(abs(x), y, z, TRUNK, 0.05) for x, y, z in q])
    e = 1e-3
    g = np.stack([f(p + V(e, 0, 0)) - f(p - V(e, 0, 0)), f(p + V(0, e, 0)) - f(p - V(0, e, 0)), f(p + V(0, 0, e)) - f(p - V(0, 0, e))], 1)
    return f(p), g / (np.linalg.norm(g, axis=1, keepdims=True) + 1e-12)


# ---------- strands ----------
def spline(pts, n):
    """Smooth curve through pts (Catmull-Rom), n samples evenly spread along the control points."""
    pts = np.asarray(pts, float)
    P = np.vstack([2 * pts[0] - pts[1], pts, 2 * pts[-1] - pts[-2]])
    out = []
    for u in np.linspace(0, len(pts) - 1, n):
        i = min(int(u), len(pts) - 2)
        t = u - i
        a, b, c, d = P[i], P[i + 1], P[i + 2], P[i + 3]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t ** 2 + (3 * b - a - 3 * c + d) * t ** 3))
    return np.array(out)


def profile(values, n):
    values = np.atleast_1d(np.asarray(values, float))
    return np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(values)), values)


def on_trunk(pts, w, t, lift=0.5, n=18, free=0.0):
    """Strand pressed onto the trunk. lift = how much of its thickness sits proud of the core.
    free = the share at the insertion end that leaves the trunk (towards the arm or thigh)."""
    c, w, t = spline(pts, n), profile(w, n), profile(t, n)
    hold = np.clip((1 - np.linspace(0, 1, n)) / free, 0, 1) if free else np.ones(n)
    for _ in range(6):
        d, g = core_at(c)
        c = c + g * ((t * lift - d) * hold)[:, None]
    _, g = core_at(c)
    return c, g, w, t


def frame(a, b):
    """Directions around a limb: 0° = front, 90° = the outer side, 180° = back, 270° = the inner side."""
    ax = (b - a) / np.linalg.norm(b - a)
    side = V(1, 0, 0) - ax * ax[0]
    side /= np.linalg.norm(side)
    front = np.cross(side, ax)
    if front[2] < 0:
        front = -front
    return side, front


def on_limb(a, b, path, w, t, n=18):
    """Strand along the limb a→b. path = (position 0–1, angle in degrees, distance from the bone's axis)."""
    side, front = frame(a, b)
    path = np.asarray(path, float)
    path[:, 1] = np.degrees(np.unwrap(np.radians(path[:, 1])))  # 350° → 10° goes through 0
    u, ang, r = spline(path, n).T
    ang = np.radians(ang)
    nrm = front * np.cos(ang)[:, None] + side * np.sin(ang)[:, None]
    return a + (b - a) * u[:, None] + nrm * r[:, None], nrm, profile(w, n), profile(t, n)


def over_shoulder(pts, w, t, n=18):
    """Strand draped over the shoulder and down the arm; it faces away from the upper arm bone."""
    c = spline(pts, n)
    u = np.clip(((c - SHOULDER) @ (ELBOW - SHOULDER)) / ((ELBOW - SHOULDER) @ (ELBOW - SHOULDER)), 0, 1)
    nrm = c - (SHOULDER + (ELBOW - SHOULDER) * u[:, None])
    return c, nrm / np.linalg.norm(nrm, axis=1, keepdims=True), profile(w, n), profile(t, n)


def fan(origins, insertions, n, w, t, via=None, **kw):
    """n strands spread between two curves; via = optional middle curves."""
    thick = t if callable(t) else lambda f: t  # may vary from the first strand (0) to the last (1)
    curves = [origins, *(via or []), insertions]
    rails = [spline(c, n) if len(c) > 1 else np.repeat(np.asarray(c, float), n, 0) for c in curves]
    return [on_trunk([r[i] for r in rails], w, thick(i / max(n - 1, 1)), **kw) for i in range(n)]


def limb(a, b, bulk):
    grow = lambda x: np.atleast_1d(np.asarray(x, float)) * bulk
    return lambda *path, w, t: on_limb(a, b, [(u, ang, d * (1 + (bulk - 1) * .8)) for u, ang, d in path], grow(w), grow(t))


arm, fore = limb(SHOULDER, ELBOW, BULK["arm"]), limb(ELBOW, WRIST, BULK["fore"])
thigh, shin = limb(HIP, KNEE, BULK["thigh"]), limb(KNEE, ANKLE, BULK["shin"])


def limb_point(a, b, u, ang, r):
    side, front = frame(a, b)
    return a + (b - a) * u + (front * np.cos(np.radians(ang)) + side * np.sin(np.radians(ang))) * r


HUM = lambda u, ang, r: limb_point(SHOULDER, ELBOW, u, ang, r)
FEM = lambda u, ang, r: limb_point(HIP, KNEE, u, ang, r)


# ---------- muscles ----------
def muscles():
    """name → (strands, smoothness between strands). Smaller smoothness shows more of each strand."""
    M = {}
    # Chest: collarbone and breastbone fibres gather at the front of the upper arm.
    M["chest_pectoral"] = fan([V(.118, 1.468, .02), V(.066, 1.456, .045), V(.024, 1.440, .055), V(.019, 1.390, .08), V(.019, 1.330, .09), V(.026, 1.272, .09), V(.066, 1.240, .09), V(.106, 1.246, .08)],
                              [HUM(.05, 24, .034), HUM(.10, 26, .034), HUM(.15, 28, .032), HUM(.20, 28, .030), HUM(.24, 24, .028), HUM(.27, 18, .025), HUM(.29, 10, .022), HUM(.31, 2, .020)], 13,
                              [.013, .016, .017, .015, .008],
                              # Fullest low and to the outside, thinner under the collarbone.
                              lambda f: np.array([.007, .017, .025, .022, .008]) * np.interp(f, [0, .25, .6, .85, 1], [.55, .80, 1.05, 1.10, .72]),
                              via=[[V(.140, 1.456, .035), V(.112, 1.440, .06), V(.088, 1.415, .08), V(.082, 1.380, .09), V(.082, 1.338, .10), V(.088, 1.302, .10), V(.110, 1.286, .09), V(.134, 1.296, .07)]], free=.34), .034
    # Shoulder: three heads over the joint to the outside of the upper arm.
    dw, dt = [.013, .022, .023, .019, .008], [.006, .013, .015, .014, .005]
    # The front edge follows the groove between shoulder and chest, from the outer collarbone to the armpit.
    M["shoulders_front"] = [over_shoulder([V(.126, 1.478, .018), V(.164, 1.466, .036), V(.192, 1.412, .043), HUM(.32, 38, .043), HUM(.55, 68, .032)], dw, dt),
                            over_shoulder([V(.132, 1.485, .010), V(.176, 1.478, .028), V(.210, 1.418, .035), HUM(.32, 50, .046), HUM(.57, 76, .032)], dw, dt),
                            over_shoulder([V(0.140, 1.492, .008), V(0.191, 1.484, .026), V(0.232, 1.420, .026), HUM(.33, 62, .051), HUM(.58, 82, .032)], dw, dt)], .022
    M["shoulders_side"] = [over_shoulder([V(0.159, 1.494, -.006), V(0.213, 1.484, .004), V(0.245, 1.414, .004), HUM(.34, 82, .054), HUM(.60, 88, .032)], dw, dt),
                           over_shoulder([V(0.159, 1.492, -.028), V(0.213, 1.480, -.024), V(0.244, 1.408, -.022), HUM(.34, 102, .053), HUM(.60, 94, .032)], dw, dt)], .022
    M["shoulders_rear"] = [over_shoulder([V(0.144, 1.486, -.046), V(0.194, 1.472, -.052), V(0.227, 1.402, -.046), HUM(.34, 124, .050), HUM(.58, 100, .032)], dw, dt),
                           over_shoulder([V(0.100, 1.462, -.070), V(0.159, 1.450, -.076), V(0.202, 1.386, -.066), HUM(.34, 146, .046), HUM(.56, 108, .031)], dw, dt)], .022
    M["shoulders_cuff"] = fan([V(.094, 1.408, -.10), V(.092, 1.376, -.11), V(.100, 1.342, -.10)],
                              [V(.176, 1.424, -.060), V(.176, 1.412, -.060), V(.174, 1.400, -.058)], 3, [.014, .019, .012], [.009, .015, .009], lift=.55, free=.2), .024
    # Upper arm.
    M["biceps_long"] = [arm((.10, 24, .030), (.32, 22, .034), (.62, 18, .040), (.86, 10, .032), (1.02, 2, .022), w=[.007, .013, .019, .013, .005], t=[.006, .013, .020, .013, .005])], .006
    M["biceps_short"] = [arm((.08, 350, .032), (.32, 346, .034), (.62, 344, .040), (.86, 350, .032), (1.02, 358, .022), w=[.007, .013, .019, .013, .005], t=[.006, .013, .020, .013, .005])], .006
    M["biceps_brachialis"] = [arm((.50, 58, .028), (.72, 54, .034), (.92, 42, .030), (1.03, 20, .022), w=[.006, .012, .013, .006], t=[.006, .013, .014, .006])], .006
    M["triceps_lateral"] = [arm((.16, 132, .034), (.36, 128, .042), (.55, 134, .040), (.76, 150, .028), w=[.008, .018, .018, .007], t=[.007, .017, .017, .006])], .006
    M["triceps_long"] = [arm((.10, 222, .036), (.34, 212, .044), (.56, 204, .042), (.78, 194, .029), w=[.009, .019, .019, .008], t=[.008, .018, .018, .006])], .006
    M["triceps_medial"] = [arm((.60, 232, .028), (.78, 224, .032), (.96, 206, .026), w=[.006, .013, .006], t=[.006, .012, .006]),
                           arm((.66, 120, .028), (.82, 124, .031), (.97, 142, .026), w=[.006, .011, .006], t=[.006, .011, .006])], .006
    M["ctx_tendon_triceps"] = [arm((.62, 170, .036), (.80, 174, .031), (1.0, 180, .030), w=[.007, .013, .012], t=[.004, .007, .008])], .006
    # Forearm: thumb-side roll, then the finger muscles thinning into tendons at the wrist.
    M["forearms_brachioradialis"] = [fore((-.20, 70, .024), (.02, 62, .034), (.24, 44, .034), (.52, 36, .026), (.80, 40, .021), w=[.006, .013, .014, .009, .004], t=[.006, .014, .015, .009, .004])], .006
    M["forearms_extensors"] = [fore((-.05, a0, .028), (.20, a1, .035), (.46, a2, .029), (.74, a3, .021), (.97, a4, .019), w=[.006, .011, .010, .005, .0035], t=[.006, .013, .012, .005, .003])
                               for a0, a1, a2, a3, a4 in [(92, 84, 80, 78, 84), (106, 112, 110, 106, 108), (118, 140, 140, 134, 130), (150, 170, 170, 162, 154)]], .0045
    M["forearms_flexors"] = [fore((.02, a0, .026), (.22, a1, .035), (.48, a2, .029), (.76, a3, .021), (.97, a4, .019), w=[.007, .012, .011, .005, .0035], t=[.006, .014, .012, .005, .003])
                             for a0, a1, a2, a3, a4 in [(330, 8, 10, 6, 2), (310, 336, 338, 342, 344), (296, 304, 308, 318, 322), (262, 268, 272, 286, 298), (230, 222, 228, 246, 262)]], .0045
    # Belly: paired blocks with tendon lines between them, then the long lower part down to the pubis.
    for i, (y0, y1, w) in enumerate([(1.266, 1.216, .030), (1.196, 1.150, .032), (1.130, 1.084, .032)]):
        M[f"abs_{i + 1}"] = [on_trunk([V(.0355, y0, .09), V(.0365, (y0 + y1) / 2, .09), V(.0355, y1, .09)], [w * .80, w, w * .80], [.011, .018, .011], lift=.27)], .002
    M["abs_4"] = [on_trunk([V(.0345, 1.060, .09), V(.032, 1.010, .09), V(.023, .950, .08), V(.013, .905, .07)], [.027, .031, .022, .010], [.010, .015, .011, .006], lift=.25)], .002
    M["obliques_external"] = fan([V(.150, 1.262, .035), V(.158, 1.205, .005), V(.150, 1.150, -.02), V(.140, 1.105, -.03)],
                                 [V(.076, 1.215, .08), V(.076, 1.135, .08), V(.084, 1.060, .075), V(.112, 1.036, .05)], 8, [.014, .0170, .014], [.007, .0125, .007], lift=.35), .028
    M["obliques_serratus"] = fan([V(.150, 1.345, -.02), V(.156, 1.300, -.02), V(.158, 1.255, -.015)],
                                 [V(.122, 1.318, .062), V(.124, 1.268, .062), V(.112, 1.215, .070)], 4, [.011, .0155, .011], [.006, .0125, .008], lift=.4), .006
    M["deepcore_transverse"] = fan([V(.122, 1.022, .05), V(.112, .985, .06), V(.088, .945, .07)],
                                   [V(.066, 1.030, .08), V(.060, .980, .08), V(.046, .935, .075)], 4, [.013, .0155, .013], [.005, .0085, .006], lift=.3), .024
    # Upper back: trapezius in three sheets, the shoulder-blade muscles, then the wide lats.
    M["traps_upper"] = fan([V(.013, 1.634, -.06), V(.011, 1.575, -.06), V(.011, 1.515, -.07)],
                           [V(.128, 1.488, .000), V(.152, 1.490, -.020), V(.156, 1.480, -.045)], 5, [.010, .017, .015, .009], [.007, .013, .015, .007],
                           via=[[V(.050, 1.548, -.030), V(.054, 1.530, -.045), V(.062, 1.505, -.062)]], lift=.5), .026
    M["upperback_midtraps"] = fan([V(.011, 1.495, -.09), V(.011, 1.440, -.11), V(.011, 1.390, -.11)],
                                  [V(.150, 1.468, -.055), V(.136, 1.452, -.070), V(.100, 1.432, -.085)], 5, [.014, .018, .012], [.007, .013, .008], lift=.5), .028
    M["upperback_rhomboids"] = fan([V(.060, 1.392, -.11), V(.052, 1.322, -.11)], [V(.090, 1.396, -.10), V(.086, 1.330, -.10)], 3, [.014, .017, .012], [.006, .011, .008]), .022
    M["traps_lower"] = fan([V(.011, 1.375, -.11), V(.011, 1.305, -.11), V(.011, 1.245, -.10)],
                           [V(.092, 1.428, -.10), V(.080, 1.420, -.10), V(.064, 1.408, -.10)], 5, [.012, .015, .009], [.006, .012, .006], lift=.5), .026
    M["lats_sheet"] = fan([V(.030, 1.290, -.11), V(.040, 1.200, -.10), V(.060, 1.125, -.09), V(.088, 1.074, -.08), V(.116, 1.070, -.06)],
                          [HUM(.17, 214, .034), HUM(.20, 224, .032), HUM(.23, 236, .030), HUM(.26, 248, .029), HUM(.28, 258, .028)], 10,
                          [.014, .019, .018, .014, .007], [.007, .013, .018, .018, .008],
                          via=[[V(.088, 1.305, -.10), V(.100, 1.245, -.09), V(.118, 1.195, -.075), V(.136, 1.170, -.055), V(.146, 1.165, -.035)],
                               [V(.142, 1.348, -.078), V(.152, 1.322, -.066), V(.160, 1.300, -.050), V(.164, 1.288, -.036), V(.166, 1.280, -.020)]], free=.24), .032
    M["lats_teres"] = fan([V(.100, 1.318, -.10), V(.108, 1.292, -.09)], [HUM(.12, 206, .040), HUM(.15, 214, .038)], 2, [.013, .018, .010], [.008, .017, .009], free=.3), .008
    M["lowerback_erectors"] = [on_trunk([V(x0, 1.222, -.10), V(x0 + .004, 1.160, -.09), V(x0 + .002, 1.070, -.08), V(x0 - .004, .985, -.09)], [.007, .013, .014, .007], [.005, .015, .017, .006], lift=.45)
                               for x0 in (.018, .037)], .010
    # Hips.
    M["glutes_max"] = fan([V(.028, 1.030, -.09), V(.020, .975, -.10), V(.018, .915, -.10), V(.024, .872, -.09)],
                          [FEM(.00, 112, .056), FEM(.07, 116, .057), FEM(.15, 124, .056), FEM(.21, 138, .056)], 7,
                          [.014, .025, .025, .010], [.008, .023, .021, .005],
                          via=[[V(.082, 1.005, -.095), V(.086, .955, -.115), V(.082, .905, -.115), V(.076, .868, -.100)]], free=.45, lift=.32), .036
    M["glutes_med"] = fan([V(.062, 1.058, -.075), V(.108, 1.066, -.045), V(.134, 1.050, .000)],
                          [FEM(-.02, 128, .058), FEM(-.03, 106, .058), FEM(-.02, 86, .058)], 5, [.013, .019, .012], [.006, .015, .008], free=.3), .026
    M["hipflexors_tfl"] = [thigh((-.24, 66, .048), (-.08, 66, .066), (.10, 72, .064), (.26, 82, .058), w=[.008, .015, .013, .006], t=[.008, .017, .014, .006])], .006
    M["hipflexors_iliopsoas"] = [thigh((-.13, 14, .066), (-.03, 2, .066), (.09, 346, .054), w=[.011, .017, .010], t=[.005, .008, .006]),
                                 thigh((-.10, 346, .072), (-.01, 340, .066), (.09, 334, .052), w=[.009, .015, .008], t=[.005, .008, .006])], .022
    M["hipflexors_sartorius"] = [thigh((-.21, 40, .056), (.04, 22, .072), (.28, 348, .072), (.55, 312, .064), (.82, 282, .056), (1.04, 276, .046), w=[.006, .010, .011, .011, .009, .005], t=[.006, .009, .009, .009, .008, .005])], .005
    # Thigh.
    M["quads_rectus"] = [thigh((-.10, 34, .056), (.14, 22, .072), (.42, 12, .076), (.68, 8, .064), (.88, 4, .052), w=[.009, .021, .028, .021, .010], t=[.008, .020, .025, .017, .007])], .006
    M["quads_lateral"] = [thigh((.02, 82, .058), (.28, 66, .070), (.58, 54, .068), (.84, 46, .056), (.96, 34, .050), w=[.010, .021, .024, .017, .007], t=[.010, .022, .024, .016, .006]),
                          thigh((.06, 104, .056), (.34, 92, .066), (.62, 82, .062), (.86, 72, .050), w=[.009, .018, .020, .009], t=[.009, .020, .020, .009])], .009
    M["quads_medial"] = [thigh((.36, 340, .058), (.60, 332, .064), (.82, 328, .060), (.98, 340, .050), w=[.010, .021, .024, .010], t=[.008, .018, .023, .009])], .006
    M["ctx_tendon_quads"] = [thigh((.84, 8, .050), (.94, 4, .053), (1.02, 0, .056), w=[.016, .023, .024], t=[.006, .009, .009]),
                             shin((.03, 0, .046), (.10, 0, .042), (.16, 0, .036), w=[.020, .015, .010], t=[.009, .008, .006])], .014
    M["adductors_group"] = [thigh((-.02, 318, .070), (.16, 312, .062), (.38, 318, .046), w=[.009, .016, .009], t=[.009, .016, .010]),
                            thigh((.02, 296, .074), (.24, 294, .066), (.52, 300, .050), w=[.010, .019, .010], t=[.010, .020, .010]),
                            thigh((.05, 270, .074), (.28, 268, .068), (.60, 272, .052), w=[.010, .019, .010], t=[.010, .020, .010])], .007
    M["adductors_gracilis"] = [thigh((.02, 276, .084), (.28, 274, .078), (.60, 270, .062), (.94, 266, .050), (1.07, 278, .046), w=[.006, .009, .009, .006, .004], t=[.006, .009, .009, .006, .004])], .005
    M["hamstrings_lateral"] = [thigh((.10, 176, .060), (.32, 162, .068), (.60, 146, .068), (.86, 128, .056), (1.05, 116, .046), w=[.012, .023, .026, .016, .006], t=[.011, .023, .026, .016, .006])], .006
    M["hamstrings_medial"] = [thigh((.10, 196, .062), (.32, 196, .072), (.60, 200, .070), (.86, 222, .055), (1.06, 244, .046), w=[.012, .021, .023, .013, .005], t=[.011, .023, .025, .013, .005]),
                              thigh((.14, 220, .062), (.36, 222, .068), (.62, 228, .066), (.88, 240, .054), (1.04, 250, .046), w=[.009, .015, .018, .012, .005], t=[.009, .018, .020, .013, .006])], .006
    # Lower leg.
    M["calves_inner"] = [shin((-.05, 200, .038), (.12, 208, .052), (.28, 211, .055), (.45, 206, .044), w=[.011, .024, .027, .013], t=[.009, .021, .024, .011])], .006
    M["calves_outer"] = [shin((-.05, 160, .038), (.11, 152, .050), (.25, 149, .052), (.40, 154, .043), w=[.011, .023, .025, .013], t=[.009, .020, .022, .011])], .006
    M["calves_soleus"] = [shin((.20, 104, .040), (.40, 112, .043), (.62, 140, .036), (.76, 162, .032), w=[.008, .016, .015, .007], t=[.008, .016, .014, .007]),
                          shin((.22, 256, .040), (.42, 248, .044), (.62, 218, .037), (.76, 196, .032), w=[.008, .016, .015, .007], t=[.008, .016, .014, .007])], .008
    M["calves_shin"] = [shin((.06, 28, .037), (.22, 24, .043), (.44, 20, .038), (.72, 8, .029), (.95, 350, .028), w=[.010, .019, .017, .008, .005], t=[.008, .015, .013, .006, .005])], .005
    M["calves_peroneals"] = [shin((.05, 82, .036), (.24, 74, .043), (.48, 76, .038), (.76, 96, .029), (.96, 120, .031), w=[.007, .011, .011, .006, .005], t=[.007, .013, .012, .006, .005]),
                             shin((.10, 60, .036), (.28, 54, .042), (.52, 50, .036), (.80, 36, .028), w=[.006, .009, .008, .004], t=[.006, .012, .010, .004])], .005
    M["ctx_tendon_achilles"] = [shin((.38, 181, .040), (.52, 181, .039), (.72, 180, .035), (.90, 180, .036), (1.02, 180, .035), w=[.022, .024, .014, .009, .013], t=[.006, .008, .009, .009, .009])], .006
    # Neck: not a tappable group, coloured like muscle.
    M["ctx_muscle_neck"] = [on_trunk([V(.058, 1.645, -.030), V(.053, 1.600, -.010), V(.042, 1.550, .018), V(.027, 1.500, .036), V(.012, 1.462, .042)], [.010, .012, .012, .010, .006], [.007, .010, .011, .010, .006], lift=.45),
                            on_trunk([V(.012, 1.600, .04), V(.013, 1.535, .04), V(.014, 1.472, .04)], [.008, .009, .007], [.004, .006, .005], lift=.4)], .008
    return M


def soft_min(a, b, k):
    return -smooth_max(-a, -b, k)


def sculpt_head(lo, n, h):
    """The head as a distance field on its own fine grid: a calm face with closed eyes."""
    g = lambda prims, k=.004: grid_prims(lo, n, h, np.array(prims), k)
    X, Y, Z = np.meshgrid(*[(lo[i] + np.arange(n[i]) * h).astype(np.float32) for i in range(3)], indexing="ij")
    X = np.abs(X)
    d = g([ell((0, 1.722, -.014), (.0745, .080, .094)), ell((0, 1.672, .016), (.0640, .080, .0700)),   # skull, face
           cone((.0465, 1.644, .004), (.0200, 1.6070, .054), .0180, .0160),                            # jaw
           ell((0, 1.6070, .0600), (.0215, .0155, .0190))], .026)                                      # chin
    d = soft_min(d, g([ell((.0360, 1.6590, .0490), (.0235, .0225, .0245))]), .030)                     # cheeks
    d = soft_min(d, g([ell((0, 1.6370, .0605), (.0300, .0230, .0275))]), .024)                         # around the teeth
    d = soft_min(d, g([ell((.0235, 1.7030, .0690), (.0245, .0065, .0125))]), .020)                     # brow
    d = smooth_max(d, -g([ell((.0300, 1.6865, .0925), (.0170, .0095, .0105))]), .012)                  # eye sockets
    d = soft_min(d, g([ell((.0300, 1.6850, .0675), (.0158, .0132, .0155))]), .0035)                     # eyeballs under the lids
    nose = g([cone((0, 1.6960, .0785), (0, 1.6650, .0945), .0054, .0068), ell((0, 1.6618, .0958), (.0080, .0070, .0082)),
              ell((.0090, 1.6595, .0880), (.0054, .0052, .0082))], .007)
    d = soft_min(d, nose, .009)
    lips = soft_min(g([ell((.0075, 1.6400, .0800), (.0145, .0034, .0098))]), g([ell((0, 1.6322, .0804), (.0175, .0044, .0098))]), .0014)
    d = soft_min(d, lips, .0035)
    # Fine lines: groove(centre line, half width, depth) presses a soft furrow into the surface.
    furrow = lambda off, half, depth, where: depth * np.exp(-(off / half) ** 2) * where
    fade = lambda v, a, b: np.clip((v - a) / (b - a), 0, 1)
    front = fade(Z, .055, .065)
    ex = X - .0300
    lid = np.clip(1.25 - np.abs(ex) / .0135, 0, 1) * front
    d = d + furrow(Y - (1.6806 + 16 * ex ** 2), .0008, .0016, lid)                                     # where the lids meet
    d = d + furrow(Y - (1.6922 - 9 * ex ** 2), .0012, .0008, lid)                                      # fold of the upper lid
    d = d + furrow(Y - (1.6358 - 4.5 * X ** 2 + .0006 * np.cos(X * 260)), .0008, .0016, np.clip(1.3 - X / .0190, 0, 1) * front)  # mouth
    d = d + furrow(X, .0026, .0006, fade(Y, 1.6430, 1.6450) * fade(-Y, -1.6530, -1.6510) * front)      # under the nose
    d = d + furrow(Y - 1.6228, .0040, .0016, np.clip(1.3 - X / .0170, 0, 1) * front)                   # above the chin
    return d.astype(np.float32)


def sculpt_ear(lo, n, h):
    g = lambda prims, k=.004: grid_prims(lo, n, h, np.array(prims), k)
    d = g([ell((.0755, 1.6800, -.0130), (.0068, .0250, .0165)), ell((.0740, 1.6580, -.0065), (.0062, .0110, .0085)), ell((.0790, 1.6830, -.0200), (.0052, .0210, .0085))], .010)
    d = smooth_max(d, -g([ell((.0850, 1.6810, -.0095), (.0058, .0150, .0085))]), .005)                 # the bowl
    return soft_min(d, g([ell((.0790, 1.6720, .0010), (.0030, .0045, .0030))]), .004)


def hand_prims():
    """Relaxed hands with the palm to the front and the thumb on the outside."""
    ax = (WRIST - ELBOW) / np.linalg.norm(WRIST - ELBOW)
    side, front = frame(ELBOW, WRIST)
    P = lambda down, out, fwd=0.0: WRIST + ax * down + side * out + front * fwd
    p = [cone(P(-.066, .005), P(-.010, .008), .0190, .0190), cone(P(-.066, -.005), P(-.010, -.008), .0190, .0185)]   # wrist
    p += [cone(P(-.012, .009), P(.030, .017), .0180, .0165), cone(P(-.012, -.009), P(.030, -.014), .0175, .0155)]   # heel of the hand
    p += [cone(P(.026, o * .85), P(.086, o * 1.12, .003), .0135, .0105) for o in (.0255, .0085, -.0085, -.0240)]   # palm
    p += [ell(P(.034, .026, .010), (.015, .024, .012)), ell(P(.040, -.020, .008), (.012, .024, .010))]             # pads under the thumb and little finger
    for o, spread, length, rad in [(.0285, .0045, .070, .0086), (.0095, .0015, .078, .0090), (-.0095, -.0015, .073, .0086), (-.0270, -.0050, .058, .0076)]:
        a, b = P(.088, o, .003), P(.088 + length * .46, o + spread * .6, .006)
        c, d = P(.088 + length * .76, o + spread, .013), P(.088 + length, o + spread * 1.1, .021)
        p += [cone(a, b, rad * 1.04, rad * .98), cone(b, c, rad * .98, rad * .90), cone(c, d, rad * .90, rad * .76)]
    p += [cone(P(.012, .022, .008), P(.046, .046, .014), .0140, .0112), cone(P(.046, .046, .014), P(.072, .055, .018), .0104, .0096), cone(P(.072, .055, .018), P(.094, .058, .023), .0094, .0076)]
    return np.array(p)


def foot_prims():
    x, z = ANKLE[0], ANKLE[2]
    main = [cone((x, .185, z + .002), (x, .090, z + .002), .0180, .0290), ell((x - .024, .088, z + .006), (.013, .016, .016)), ell((x + .026, .078, z - .002), (.012, .016, .015)),  # ankle
            cone((x, .090, z - .002), (x, .032, z - .014), .0310, .0280), ell((x, .028, z - .018), (.029, .028, .034)),      # heel
            cone((x, .078, z + .014), (x - .002, .050, z + .062), .0310, .0260), cone((x - .002, .050, z + .062), (x - .008, .026, .092), .0260, .0205),   # instep
            cone((x + .006, .030, z + .004), (x + .020, .019, .080), .0250, .0170), cone((x - .010, .030, z - .004), (x - .016, .022, .100), .0240, .0205),  # both edges
            ell((x - .014, .020, .106), (.0225, .0190, .0230)), ell((x + .019, .0165, .094), (.0205, .0155, .0230))]          # ball of the foot
    toes = []
    for dx, z0, z1, rad, turn in [(-.0225, .118, .160, .0125, -.002), (-.0015, .120, .160, .0088, .0), (.0135, .115, .151, .0082, .002), (.0265, .107, .140, .0076, .004), (.0380, .096, .126, .0072, .006)]:
        m = lerp(z0, z1, .55)
        toes += [cone((x + dx, rad + .007, z0 - .014), (x + dx + turn * .6, rad + .006, m), rad * .92, rad * .90), cone((x + dx + turn * .6, rad + .006, m), (x + dx + turn, rad + .001, z1), rad * .90, rad)]
    return np.array(main), np.array(toes)


# ---------- meshing ----------
def box_of(lo, hi, pad=0.020):
    a = np.maximum(np.floor((lo - pad - LO) / H).astype(int), 0)
    b = np.minimum(np.ceil((hi + pad - LO) / H).astype(int) + 1, SHAPE)
    return a, b


def prim_box(P):
    r = np.where(P[:, :1] == 0, P[:, 7:10], np.maximum(P[:, 7], P[:, 8])[:, None])
    b = np.where(P[:, :1] == 0, P[:, 1:4], P[:, 4:7])
    return np.minimum(P[:, 1:4] - r, b - r).min(0), np.maximum(P[:, 1:4] + r, b + r).max(0)


class Field:
    """A distance field on part of the shared grid."""
    def __init__(self, a, values):
        self.a, self.v = a, values

    @property
    def cut(self):
        return tuple(slice(s, s + n) for s, n in zip(self.a, self.v.shape))


def field_prims(P, k):
    a, b = box_of(*prim_box(P))
    return Field(a, grid_prims(LO + a * H, b - a, H, P, k))


def field_strands(strands, k):
    C, N, W, T = (np.concatenate([s[i] for s in strands]) for i in range(4))
    start = np.cumsum([0] + [len(s[0]) for s in strands])
    r = np.maximum(W, T)[:, None]
    a, b = box_of((C - r).min(0), (C + r).max(0))
    return Field(a, grid_strands(LO + a * H, b - a, H, C, N, W, T, start, k))


# How far the white tendon reaches into a muscle from its origin and insertion, as a share of its length.
TENDON = {
    "chest": (.10, .02), "shoulders_front": (.07, .10), "shoulders_side": (.07, .10), "shoulders_rear": (.14, .14), "shoulders_cuff": (.12, .18),
    "biceps": (.0, .20), "biceps_brachialis": (.0, .15), "triceps_lateral": (.08, .26), "triceps_long": (.08, .28), "triceps_medial": (.0, .2),
    "forearms_brachioradialis": (.05, .52), "forearms_extensors": (.08, .55), "forearms_flexors": (.07, .52),
    "abs": (.0, .0), "abs_4": (.0, .12), "obliques_external": (.03, .15), "obliques_serratus": (.04, .04), "deepcore": (.05, .22),
    "traps_upper": (.13, .06), "upperback_midtraps": (.13, .08), "upperback_rhomboids": (.1, .1), "traps_lower": (.12, .10), "lats_sheet": (.20, .10), "lats_teres": (.08, .1), "lowerback": (.25, .38),
    "glutes_max": (.12, .0), "glutes_med": (.12, .0), "hipflexors_tfl": (.0, .22), "hipflexors_iliopsoas": (.0, .0), "hipflexors_sartorius": (.0, .06),
    "quads_rectus": (.05, .20), "quads_lateral": (.03, .16), "quads_medial": (.0, .14), "adductors": (.0, .0), "adductors_gracilis": (.05, .22),
    "hamstrings_lateral": (.10, .26), "hamstrings_medial": (.10, .30), "calves_inner": (.06, .05), "calves_outer": (.06, .05), "calves_soleus": (.0, .20),
    "calves_shin": (.05, .48), "calves_peroneals": (.05, .42), "ctx_muscle_neck": (.06, .06), "ctx_tendon": (9, 9),
}


def tendon_share(name):
    keys = [k for k in TENDON if name.startswith(k)]
    return TENDON[max(keys, key=len)] if keys else (.08, .08)


def fibres(name, strands, p):
    """Across and along the fibres (metres), and how much of each point is tendon."""
    dist, across, along, ends = [], [], [], []
    e0, e1 = tendon_share(name)
    rails = [s[0] for s in strands]
    width = max(np.median(s[2]) for s in strands)
    for i, (c, nrm, w, t) in enumerate(strands):
        seg, rel = c[1:] - c[:-1], p[:, None] - c[None, :-1]
        k = np.clip((rel * seg).sum(2) / ((seg ** 2).sum(1) + 1e-12), 0, 1)
        gap2 = ((rel - seg * k[..., None]) ** 2).sum(2)
        q = gap2.argmin(1)
        rows = np.arange(len(p))
        kk = k[rows, q]
        mix = lambda x: x[q] + (x[q + 1] - x[q]) * (kk if x.ndim == 1 else kk[:, None])
        here, nn, tan = mix(c), mix(nrm), seg[q] / (np.linalg.norm(seg[q], axis=1, keepdims=True) + 1e-12)
        side = np.cross(tan, nn)
        side /= np.linalg.norm(side, axis=1, keepdims=True) + 1e-12
        off = p - here
        lateral = (off * side).sum(1)
        if len(strands) > 1:
            j = i + 1 if i + 1 < len(strands) else i - 1
            step = (mix(rails[j]) - here) * (1 if j > i else -1)
            reach = (step * side).sum(1)
            space = np.maximum(np.abs(reach), .35 * mix(w))
            v = np.clip(lateral / space * np.sign(reach), -1.2 if i == 0 else -.75, 1.2 if i == len(strands) - 1 else .75) + i
        else:
            v = np.arctan2(lateral / mix(w), (off * nn).sum(1) / mix(t)) / np.pi * 1.6
        u = (q + kk) / (len(c) - 1)
        dist.append(np.sqrt(gap2.min(1)) / mix(w))
        across.append(v * width * 1.25)
        along.append(u * np.linalg.norm(seg, axis=1).sum())
        ends.append(np.maximum(1 - u / e0 if e0 else -np.ones(len(p)), 1 - (1 - u) / e1 if e1 else -np.ones(len(p))))
    weight = np.exp(-(np.array(dist) - np.min(dist, 0)) * 9)
    weight /= weight.sum(0)
    blend = lambda x: (np.array(x) * weight).sum(0)
    return blend(across), blend(along), np.clip(blend(ends), 0, 1)


class Regions:
    """Small muscles drawn on one surface. Each spot belongs to the region with the highest score
    (roughly metres inside its edge); a dark line runs where two regions meet."""
    def __init__(self, p):
        self.p, self.rows = p, []

    def add(self, score, across, along, tendon=0.0):
        full = lambda v: np.broadcast_to(np.asarray(v, float), len(self.p))
        self.rows.append([full(score), full(across), full(along), full(tendon)])

    def strap(self, a, b, ra, rb, lift=0.0, ends=(.12, .12), where=None):
        """A band from a to b, white towards its ends."""
        a, b, p = np.array(a), np.array(b), self.p
        ax = b - a
        u = np.clip(((p - a) @ ax) / (ax @ ax), 0, 1)
        off = p - (a + u[:, None] * ax)
        out = np.array([a[0] + b[0], 0, a[2] + b[2] + .04])
        side = np.cross(ax, out)
        side /= np.linalg.norm(side)
        score = lerp(ra, rb, u) - np.linalg.norm(off, axis=1) + lift
        ends = np.maximum(1 - u / ends[0] if ends[0] else 0, 1 - (1 - u) / ends[1] if ends[1] else 0)
        self.add(score if where is None else np.where(where, score, -1), off @ side, u * np.linalg.norm(ax), np.clip(ends, 0, 1))

    def ring(self, c, r, lift, where, plane=(0, 1)):
        """Fibres circling a centre, like around the eyes and the mouth."""
        i, j = plane
        x, y = (self.p[:, i] - c[0]) / r[0], (self.p[:, j] - c[1]) / r[1]
        q = np.hypot(x, y)
        self.add(np.where(where, (1 - q) * min(r) + lift, -1), q * min(r) * 1.3, np.arctan2(y, x) * min(r))

    def done(self, line=.0016):
        score, across, along, tendon = np.array(self.rows).transpose(1, 0, 2)
        order = np.argsort(-score, 0)
        best, cols = order[0], np.arange(len(self.p))
        margin = score[best, cols] - score[order[1], cols]
        pick = lambda v: v[best, cols]
        dark = .48 * (1 - np.clip(margin / line, 0, 1)) * (1 - .75 * np.clip(pick(tendon), 0, 1))  # faint on white
        return pick(across), pick(along), pick(tendon), 1 - dark


def paint_head(p):
    x, y, z = p.T
    ramp = lambda v, a, b: np.clip((v - a) / (b - a), 0, 1)
    face = z > .035
    R = Regions(p)
    turn = np.arctan2(x, z + .015)
    # Red all the way round. A small white crown, where the forehead and the back of the head meet on top.
    crown = np.hypot(x / .040, (z + .012) / .052)
    R.add(np.where((y > 1.690) | (z < 0), 0, -1), turn * .075, y - 1.55, np.where(y > 1.74, ramp(crown, 1.15, .55), 0))
    R.add(np.where((y <= 1.690) & (z >= 0), 0, -1), y - 1.55, turn * .07, 0)
    # Forehead: upright fibres.
    R.add(np.where(z > -.01, np.minimum.reduce([.056 - x, (y - 1.694), 1.790 - y]), -1), turn * .070, y - 1.55, np.where(y > 1.74, ramp(crown, 1.15, .55), 0))
    # Temple: a fan that gathers behind the cheekbone.
    fz, fy = z - .034, y - 1.668
    fan_r = np.hypot((z - .010) / .050, (y - 1.712) / .046)
    R.add(np.where((x > .040), (1 - fan_r) * .046, -1), np.arctan2(fz, fy) * .040, np.hypot(fz, fy), .55 * ramp(fan_r, .84, 1.0))
    # Jaw and cheeks, down to the corner of the mouth.
    R.strap((.0640, 1.664, .020), (.0540, 1.620, .012), .0165, .0150, .002, (.16, .0))
    R.strap((.0580, 1.669, .034), (.0245, 1.640, .078), .0085, .0062, .005, (.0, .0))
    R.strap((.0470, 1.673, .052), (.0190, 1.648, .083), .0062, .0046, .005, (.0, .0))
    R.strap((.0200, 1.676, .076), (.0150, 1.648, .086), .0050, .0046, .0042, (.0, .0))
    R.strap((.0245, 1.632, .074), (.0320, 1.606, .054), .0055, .0095, .004, (.0, .0))
    R.strap((.0090, 1.624, .078), (.0085, 1.602, .076), .0085, .0085, .003, (.0, .0))
    R.strap((0, 1.700, .076), (0, 1.664, .094), .0105, .0150, .005, (.0, .0), where=face)
    R.ring((.0300, 1.6855), (.0235, .0165), .0055, face)
    R.ring((0, 1.6360), (.0275, .0150), .0050, face)
    # Closed lids, and lips: a paler pink, between muscle and tendon.
    lid = np.hypot((x - .0300) / .0150, (y - 1.6855) / .0088)
    R.add(np.where(face & (lid < 1), (1 - lid) * .0088 + .021, -1), (y - 1.6) * .6, x * .5, 0)
    lips = np.minimum(np.hypot((x - .0075) / .0155, (y - 1.6400) / .0046), np.hypot(x / .0185, (y - 1.6320) / .0056))
    R.add(np.where(face & (lips < 1), (1 - lips) * .0050 + .021, -1), .012, (y - 1.6) * .3, .24)
    return R.done()


def stripes(offsets, half):
    """White tendon along each ray, muscle in between. offsets: signed distance to every ray."""
    return np.clip(.46 + (half - np.abs(offsets).min(0)) / (2.4 * half), 0, 1)


def paint_hand(p, n):
    ax = (WRIST - ELBOW) / np.linalg.norm(WRIST - ELBOW)
    side, front = frame(ELBOW, WRIST)
    q = p - WRIST
    down, out, fwd = q @ ax, q @ side, q @ front
    palm = n @ front > .05
    ray = lambda base, tip: np.interp(down, [-.01, .026, .088, .165], [base * .45, base * .76, base, tip])
    rays = np.array([out - ray(b, t) for b, t in [(.0285, .0335), (.0095, .0110), (-.0095, -.0110), (-.0270, -.0322)]])
    white = stripes(rays, .0027)
    R = Regions(p)
    pts = lambda d, o, f=0.0: WRIST + ax * d + side * o + front * f
    R.add(0.0, out, down + .08, white)                                                     # tendons to the fingers
    R.add(np.where(palm, .0150 - np.abs(out + .001) - np.clip(.030 - down, 0, 1) * .25 - np.clip(down - .070, 0, 1) * 2, -1), out, down + .08, .9)  # the palm's white sheet
    R.strap(pts(.010, .012, .012), pts(.050, .040, .014), .0165, .0120, .004, (.10, .10), where=palm)     # ball of the thumb
    R.strap(pts(.012, -.016, .010), pts(.068, -.025, .008), .0110, .0095, .003, (.10, .12), where=palm)   # little finger side
    tb, tt = pts(.046, .046, .014), pts(.094, .058, .023)
    along = np.clip(((p - tb) @ (tt - tb)) / ((tt - tb) @ (tt - tb)), -.6, 1)
    off = p - (tb + along[:, None] * (tt - tb))
    cross = np.cross(tt - tb, front)
    cross /= np.linalg.norm(cross)
    t = off @ cross
    R.add(.0125 - np.linalg.norm(off, axis=1) + .001, t, along * .05 + .05, stripes(t[None], .0028))      # thumb
    R.add(.0075 - np.abs(down + .004), down + .05, np.arctan2(out, fwd) * .022, 1)         # band around the wrist
    return R.done(.0012)


def paint_foot(p, n):
    x, y, z = p.T
    x0, z0 = ANKLE[0], ANKLE[2]
    dx = x - x0
    toes = [(-.0225, -.0245), (-.0015, -.0015), (.0135, .0155), (.0265, .0305), (.0380, .0440)]
    rays = np.array([dx - np.interp(z, [z0 + .02, .050, .115, .155], [b * .12 - .002, b * .50, b, t]) for b, t in toes])
    white = stripes(rays, .0025)
    top = n[:, 1] > .18
    R = Regions(p)
    R.add(np.where(n[:, 1] < -.35, .002, -1), dx, z + .1, 1)                               # sole
    R.add(np.where(z > .0, 0, -1), dx, z + .1, np.where(top | (z > .112), white, 0))       # tendons fanning to the toes
    R.add(np.where((z <= .0) & (y > .060), 0, -1), np.arctan2(dx, z - z0) * .030, y, .0)   # above the heel
    R.strap((x0 - .026, .026, z0 - .006), (x0 - .024, .024, .100), .0135, .0110, .002, (.12, .16), where=~top)    # inner edge
    R.strap((x0 + .024, .022, z0 - .006), (x0 + .034, .017, .082), .0125, .0095, .002, (.12, .16), where=~top)    # outer edge
    heel = np.sqrt(((y - .024) / .034) ** 2 + ((z - z0 + .024) / .030) ** 2)
    R.add(np.where(z < .01, (1 - heel) * .032 + .002, -1), dx, y, 1)                       # heel
    band = (y - .104) - (z - z0 - .030) * .55  # rises to the front, so it crosses the top of the foot once
    R.add(np.where(z > z0 - .012, .0085 - np.abs(band), -1), band + .05, np.arctan2(dx, z - z0) * .030, 1)     # band across the ankle
    return R.done(.0012)


def paint(name, strands, p, n):
    """Across and along the fibres, how much is tendon, and shading for the lines between small muscles."""
    x, y, z = p.T
    zero, one = np.zeros(len(p)), np.ones(len(p))
    if strands:
        return *fibres(name, strands, p), one
    if name == "ctx_muscle_head":
        return paint_head(p)
    if name == "ctx_muscle_hand":
        return paint_hand(p, n)
    if name == "ctx_muscle_foot":
        return paint_foot(p, n)
    if name == "ctx_tendon_trunk":  # sheets of fascia: slanting down and out
        return y * .80 + x * .60, x * .80 - y * .60, one, one
    if name == "ctx_muscle_deep":
        return x + z, y * .6, zero, one
    return zero, zero, zero, one


def sample(grid, p):
    return map_coordinates(grid, ((p - LO) / H).T, order=1, mode="nearest")


FLOW = 0.92        # 0 = every muscle keeps its own bulge, 1 = one smooth body
FLOW_REACH = 0.0105  # how far the smoothing looks around it, metres
HEAD = "ctx_muscle_head"
OWN_SHAPE = ("ctx_muscle_h", "ctx_muscle_foot", "ctx_muscle_ear")  # head, hands, feet, ears: sculpted directly, no smoothing


def upsample(v):
    """Twice the detail, by halving every step."""
    for axis in range(3):
        n = v.shape[axis]
        w = np.repeat(v, 2, axis)[tuple(slice(0, 2 * n - 1) if i == axis else slice(None) for i in range(3))].copy()
        odd = tuple(slice(1, None, 2) if i == axis else slice(None) for i in range(3))
        lo = tuple(slice(0, n - 1) if i == axis else slice(None) for i in range(3))
        hi = tuple(slice(1, n) if i == axis else slice(None) for i in range(3))
        w[odd] = (v[lo] + v[hi]) / 2
        v = w
    return v


def build():
    fields, strand_of = {}, {}
    for name, (strands, k) in muscles().items():
        strand_of[name] = strands
        fields[name] = field_strands(strands, k)
    # The head and ears are sculpted at twice the detail; the shared grid gets a coarse copy to work with.
    head_a, head_b = box_of(V(0, 1.570, -.115), V(.088, 1.806, .112), pad=.004)
    fine_n = (head_b - head_a - 1) * 2 + 1
    head_fine = sculpt_head(LO + head_a * H, fine_n, H / 2)
    ear_fine = sculpt_ear(LO + head_a * H, fine_n, H / 2)
    fields[HEAD] = Field(head_a, head_fine[::2, ::2, ::2].copy())
    fields["ctx_muscle_ear"] = Field(head_a, ear_fine[::2, ::2, ::2].copy())
    fine = {HEAD: head_fine, "ctx_muscle_ear": ear_fine}
    fields["ctx_muscle_hand"] = field_prims(hand_prims(), .009)
    main, toes = foot_prims()
    foot = field_prims(np.vstack([main, toes]), .022)
    on_foot = lambda P, k: grid_prims(LO + foot.a * H, np.array(foot.v.shape), H, P, k)
    foot.v = soft_min(on_foot(main, .022), on_foot(toes, .0012), .008)
    fields["ctx_muscle_foot"] = foot
    # What shows between the muscles.
    for name, prims, k in [("ctx_bone_limbs", BONES, .014), ("ctx_tendon_trunk", TRUNK, .05), ("ctx_muscle_deep", DEEP, .014)]:
        fields[name] = field_prims(prims, k)
    # Who gets a spot where two parts meet: skin first at the wrist and ankle, the layers underneath last.
    favour = {"ctx_bone_limbs": .003, "ctx_tendon_trunk": .016, "ctx_muscle_deep": .016}
    claim = {name: f.v + favour.get(name, 0) for name, f in fields.items()}
    for name in ("ctx_muscle_hand", "ctx_muscle_foot"):
        claim[name] = np.where(claim[name] < 0, claim[name] * 4, claim[name])

    # Nearest and second-nearest claim everywhere, and the shape of everything together.
    first = np.full(SHAPE, 9.0, np.float32)
    second, shape = first.copy(), first.copy()
    owner = np.full(SHAPE, -1, np.int16)
    for i, (name, f) in enumerate(fields.items()):
        A, B, O, c = first[f.cut], second[f.cut], owner[f.cut], claim[name]
        closer = c < A
        B[:] = np.where(closer, A, np.minimum(B, c))
        O[closer] = i
        A[:] = np.where(closer, c, A)
        shape[f.cut] = np.minimum(shape[f.cut], f.v + (.003 if name in favour else 0))

    # The body's surface: the muscles, eased towards a smoothed copy of all of them together. The
    # figure is mirrored first, so the middle stays seamless.
    near = np.clip(shape, -.03, .03)
    both = np.concatenate([near[int(4 * FLOW_REACH / H):0:-1], near])
    calm = gaussian_filter(both, FLOW_REACH / H, mode="nearest")[-SHAPE[0]:]
    # The chest keeps more of its own shape, so its lower edge stays clear.
    y, z = (LO[i] + np.arange(SHAPE[i]) * H for i in (1, 2))
    chest = np.interp(y, [1.19, 1.24, 1.40, 1.46], [0, 1, 1, 0])[:, None] * np.interp(z, [.02, .06], [0, 1])[None]
    flow = (FLOW - .52 * chest).astype(np.float32)[None]
    # The belly blocks keep a little of theirs too.
    belly = np.interp(LO[0] + np.arange(SHAPE[0]) * H, [.066, .085], [1, 0])[:, None, None] * np.interp(y, [.90, .96, 1.25, 1.29], [0, 1, 1, 0])[None, :, None] * np.interp(z, [.02, .05], [0, 1])[None, None]
    flow = (flow - .34 * belly).astype(np.float32)
    skin = near * (1 - flow) + (calm - .0022) * flow  # the blur shrinks the body a little; this puts it back
    # One continuous slope where a big muscle would otherwise end in a step: shoulder into chest, glute into thigh.
    calmer = gaussian_filter(both, 2.4 * .012 / H, mode="nearest")[-SHAPE[0]:]
    x = LO[0] + np.arange(SHAPE[0]) * H
    X, Y, Z = x[:, None, None], y[None, :, None], z[None, None, :]
    for a, b, reach in [(V(.120, 1.474, .034), V(.172, 1.325, .044), .030), (V(.140, 1.040, -.010), V(.160, .850, -.040), .034)]:
        ab = b - a
        u = np.clip(((X - a[0]) * ab[0] + (Y - a[1]) * ab[1] + (Z - a[2]) * ab[2]) / (ab @ ab), 0, 1)
        away2 = (X - a[0] - u * ab[0]) ** 2 + (Y - a[1] - u * ab[1]) ** 2 + (Z - a[2] - u * ab[2]) ** 2
        join = (.92 * np.exp(-away2 / (2 * reach ** 2))).astype(np.float32)
        skin = skin * (1 - join) + (calmer - .0045) * join

    out = {}
    for i, (name, f) in enumerate(fields.items()):
        other = np.where(owner[f.cut] == i, second[f.cut], first[f.cut])
        wall = (claim[name] - other) * .5 + GAP
        surface = f.v if name.startswith(OWN_SHAPE) else skin[f.cut]
        if name in fine:
            out[name] = mesh(name, f.a, smooth_max(fine[name], upsample(wall), .0015), None, h=H / 2)
        else:
            out[name] = mesh(name, f.a, smooth_max(surface, wall, .0014), skin, strands=strand_of.get(name), own=f.v)
    return {k: m for k, m in out.items() if m is not None}


BUDGET = 1.0  # overall triangle budget multiplier
DENSITY = {"ctx_muscle_head": 36000, "ctx_muscle_ear": 2600, "ctx_muscle_hand": 12000, "ctx_muscle_foot": 10000, "ctx_tendon_trunk": 3500, "ctx_bone_limbs": 3500, "ctx_muscle_deep": 6000}


WHITE_BORDER = ("abs", "obliques_external", "deepcore", "lats_sheet", "traps", "upperback_mid", "lowerback")


def mesh(name, a, v, solid, strands=None, h=H, own=None):
    if v.min() >= 0:
        print("  nothing visible:", name)
        return None
    p, f, _, _ = marching_cubes(v, 0.0, spacing=(h, h, h), allow_degenerate=False)
    p = p + LO + a * H
    # Drop what can never be seen: the walls between two muscles, below the surface.
    buried = sample(solid, p) < -0.007 if solid is not None else np.zeros(len(p), bool)
    f = f[~buried[f].any(1)]
    if not len(f):
        return None
    # Drop loose specks left where two muscles cross.
    graph = coo_matrix((np.ones(len(f) * 2), (np.r_[f[:, 0], f[:, 1]], np.r_[f[:, 1], f[:, 2]])), shape=(len(p), len(p)))
    label = connected_components(graph, directed=False)[1][f[:, 0]]
    f = f[np.bincount(label)[label] > 1.2e-4 / H ** 2 * 6]
    if not len(f):
        return None
    use = np.unique(f)
    idx = np.full(len(p), -1)
    idx[use] = np.arange(len(use))
    p, f = p[use], idx[f]
    area = np.linalg.norm(np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]), axis=1).sum() / 2
    target = int(DENSITY.get(name, max(500, area * .58e5)) * BUDGET)
    if len(f) > target:
        p, f = fast_simplification.simplify(p.astype(np.float32), f.astype(np.int32), target_count=target, agg=3)
        p = p.astype(float)
    p[p[:, 0] < h * .35, 0] = 0.0  # close the seam with the mirrored half
    # Normals from the smooth field, not the triangles.
    at = lambda grid, x: map_coordinates(grid, ((x - LO - a * H) / h).T, order=1, mode="nearest")
    q = lambda x: at(v, x)
    e = h * 1.2
    n = np.stack([q(p + V(e, 0, 0)) - q(p - V(e, 0, 0)), q(p + V(0, e, 0)) - q(p - V(0, e, 0)), q(p + V(0, 0, e)) - q(p - V(0, 0, e))], 1)
    n[p[:, 0] == 0, 0] = 0
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-9
    # Triangles must face the same way as the normals.
    face = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
    flip = (face * n[f].sum(1)).sum(1) < 0
    f[flip] = f[flip][:, ::-1]
    # Crease shading: how closed-in the surface is, measured by stepping outward through the figure.
    shade = np.zeros(len(p))
    for step, weight in [(.004, .34), (.009, .28), (.018, .22), (.036, .16)]:
        shade += weight * np.clip((sample(solid, p + n * step) if solid is not None else q(p + n * step)) / step, 0, 1)
    shade = np.clip(.50 + .56 * shade, 0, 1) * (.62 if name == "ctx_muscle_deep" else 1)
    across, along, tendon, crease = paint(name, strands, p, n)
    shade = shade * crease
    if own is not None and name.startswith(WHITE_BORDER):  # where it stretches past its own edge, it's fascia
        tendon = np.maximum(tendon, np.clip((at(own, p) - (.0008 if name.startswith("abs") else .0045)) / .006, 0, 1))
    if name == "ctx_muscle_head":
        x, y, z = p.T
        shade = shade * (1 - .62 * np.exp(-((x - .0056) / .0026) ** 2 - ((y - 1.6555) / .0024) ** 2) * (z > .08))  # nostrils
    uv = np.stack([across - across.min(), along - along.min()], 1)  # metres, always under 1
    return p.astype(np.float32), n.astype(np.float32), np.stack([shade, tendon], 1), uv, f.astype(np.uint32)


# ---------- file ----------
def write_glb(parts):
    blob, views, acc, meshes, nodes = bytearray(), [], [], [], []

    def add(arr, target, ctype, kind, norm=False, **kw):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": arr.nbytes, "target": target, **({"byteStride": arr.strides[0]} if target == 34962 else {})})
        blob.extend(arr.tobytes())
        acc.append({"bufferView": len(views) - 1, "componentType": ctype, "count": len(arr) if kind != "SCALAR" else arr.size, "type": kind, **({"normalized": True} if norm else {}), **kw})
        return len(acc) - 1

    tris = 0
    for name, (p, n, c, uv, f) in parts.items():
        lo, size = p.min(0), float((p.max(0) - p.min(0)).max())
        q = np.zeros((len(p), 4), np.uint16)
        q[:, :3] = np.round((p - lo) / size * 65535)
        nn = np.zeros((len(p), 4), np.int8)
        nn[:, :3] = np.round(n * 127)
        col = np.full((len(p), 4), 255, np.uint8)
        col[:, :3] = np.round(c[:, :1] * 255)
        col[:, 3] = np.round(c[:, 1] * 255)
        tex = np.round(np.clip(uv, 0, 1) * 65535).astype(np.uint16)
        attrs = {"POSITION": add(q, 34962, 5123, "VEC3", True, min=q[:, :3].min(0).tolist(), max=q[:, :3].max(0).tolist()),
                 "NORMAL": add(nn, 34962, 5120, "VEC3", True), "COLOR_0": add(col, 34962, 5121, "VEC4", True), "TEXCOORD_0": add(tex, 34962, 5123, "VEC2", True)}
        idx = f.reshape(-1)
        small = len(p) < 65535
        ind = add(idx.astype(np.uint16 if small else np.uint32), 34963, 5123 if small else 5125, "SCALAR")
        meshes.append({"name": name, "primitives": [{"attributes": attrs, "indices": ind}]})
        nodes.append({"name": name, "mesh": len(meshes) - 1, "translation": lo.astype(float).tolist(), "scale": [size] * 3})
        nodes.append({"name": name + "_r", "mesh": len(meshes) - 1, "translation": [-float(lo[0]), float(lo[1]), float(lo[2])], "scale": [-size, size, size]})
        tris += 2 * len(f)
    doc = {"asset": {"version": "2.0", "generator": "LiftLog tools/make_body.py", "copyright": "LiftLog. Original work, no third-party geometry."},
           "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"],
           "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes, "accessors": acc, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
    j = json.dumps(doc, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    blob += b"\0" * (-len(blob) % 4)
    OUT.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(blob)) + struct.pack("<I4s", len(j), b"JSON") + j + struct.pack("<I4s", len(blob), b"BIN\0") + bytes(blob))
    print(f"wrote {OUT}: {OUT.stat().st_size / 1e6:.2f} MB, {tris} triangles, {len(parts)} parts")


if __name__ == "__main__":
    write_glb(build())
