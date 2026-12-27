"""Generate Strenlo's PNG icons from icons/icon.svg with only the Python standard library.

Run from the project root:  python3 tools/make_icons.py
icon.svg holds the logo as one path of absolute M, L, H, V, C and Z commands, in a 100 x 100 box.
"""
import json
import re
import struct
import zlib
from pathlib import Path

BG = (11, 13, 16)
FG = (255, 112, 47)
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
IOS = ROOT / "ios/App/App/Assets.xcassets"
WATCH = ROOT / "ios/App/LiftLogWatch/Assets.xcassets"
SS = 8  # sample rows per pixel; coverage along a row is exact


def flatten(d):
    """Path data -> list of closed polygons."""
    tokens = re.findall(r"[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)", d)
    polys, i, cmd, x, y = [], 0, None, 0.0, 0.0

    def take(n):
        nonlocal i
        vals = [float(t) for t in tokens[i:i + n]]
        i += n
        return vals

    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
            if cmd == "Z":
                continue
        if cmd == "M":
            x, y = take(2)
            polys.append([(x, y)])
            cmd = "L"
            continue
        if cmd == "L":
            x, y = take(2)
        elif cmd == "H":
            x, = take(1)
        elif cmd == "V":
            y, = take(1)
        elif cmd == "C":
            x1, y1, x2, y2, x3, y3 = take(6)
            for k in range(1, 32):
                t, m = k / 32, 1 - k / 32
                polys[-1].append((m**3 * x + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t**3 * x3,
                                  m**3 * y + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t**3 * y3))
            x, y = x3, y3
        else:
            raise ValueError(f"icon.svg uses path command {cmd}, which this script can't read")
        polys[-1].append((x, y))
    return polys


LOGO = flatten(re.search(r'<path[^>]* d="([^"]+)"', (OUT / "icon.svg").read_text())[1])
XS = [x for p in LOGO for x, _ in p]
YS = [y for p in LOGO for _, y in p]


def logo(w, h, height):
    """The logo in pixels, `height` tall and centred on a w x h canvas."""
    s = height / (max(YS) - min(YS))
    dx, dy = w / 2 - s * (min(XS) + max(XS)) / 2, h / 2 - s * (min(YS) + max(YS)) / 2
    return [[(x * s + dx, y * s + dy) for x, y in p] for p in LOGO]


def rounded_square(size, r):
    k = 0.5523 * r
    n = size
    return flatten(f"M{r} 0 L{n-r} 0 C{n-r+k} 0 {n} {r-k} {n} {r} L{n} {n-r} C{n} {n-r+k} {n-r+k} {n} {n-r} {n} "
                   f"L{r} {n} C{r-k} {n} 0 {n-r+k} 0 {n-r} L0 {r} C0 {r-k} {r-k} 0 {r} 0 Z")


def coverage(polys, w, h):
    """How much of each pixel the shape covers, 0..1, with the even-odd rule."""
    edges = [(a, b) for p in polys for a, b in zip(p, p[1:] + p[:1]) if a[1] != b[1]]
    rows = []
    for y in range(h):
        row = [0.0] * w
        for sub in range(SS):
            sy = y + (sub + 0.5) / SS
            cross = sorted(a[0] + (sy - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
                           for a, b in edges if (a[1] <= sy) != (b[1] <= sy))
            for x0, x1 in zip(cross[::2], cross[1::2]):
                x0, x1 = max(x0, 0), min(x1, w)
                for x in range(int(x0), min(int(x1) + 1, w)):
                    row[x] += max(0, min(x1, x + 1) - max(x0, x)) / SS
        rows.append(row)
    return rows


def icon(size, height, corner=0, alpha=True):
    """App icon: the logo at `height` (a share of the icon) on the dark background."""
    fg = coverage(logo(size, size, height * size), size, size)
    box = coverage(rounded_square(size, corner * size), size, size) if corner else None
    raw = bytearray()
    for y in range(size):
        raw.append(0)  # filter byte
        for x in range(size):
            f = min(fg[y][x], 1)
            raw += bytes(round(FG[i] * f + BG[i] * (1 - f)) for i in range(3))
            if alpha:
                raw.append(round(255 * min(box[y][x], 1)) if box else 255)
    return png(size, size, bytes(raw), alpha)


def mark(height):
    """Just the logo, on a transparent background."""
    w = round(height * (max(XS) - min(XS)) / (max(YS) - min(YS)))
    raw = bytearray()
    for row in coverage(logo(w, height, height), w, height):
        raw.append(0)
        for f in row:
            raw += bytes(FG) + bytes([round(255 * min(f, 1))])
    return png(w, height, bytes(raw), True)


def png(w, h, raw, alpha):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6 if alpha else 2, 0, 0, 0)  # 8-bit RGBA or RGB
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    print("wrote", path.relative_to(ROOT))


def imageset(catalog, idiom, points, scales):
    """Logo.imageset: the bare logo, for the launch screen and the watch."""
    folder = catalog / "Logo.imageset"
    for s in scales:
        write(folder / f"logo@{s}x.png", mark(points * s))
    images = [{"filename": f"logo@{s}x.png", "idiom": idiom, "scale": f"{s}x"} for s in scales]
    contents = {"images": images, "info": {"author": "xcode", "version": 1}}
    write(folder / "Contents.json", (json.dumps(contents, indent=2) + "\n").encode())


if __name__ == "__main__":
    write(OUT / "icon-192.png", icon(192, 0.62, corner=0.22))
    write(OUT / "icon-512.png", icon(512, 0.62, corner=0.22))
    write(OUT / "icon-maskable-512.png", icon(512, 0.52))    # full bleed, logo inside the safe zone
    write(OUT / "apple-touch-icon.png", icon(180, 0.62))     # iOS applies its own rounding
    # App Store icon: 1024 px, square, and no alpha channel (Apple rejects icons that have one).
    write(IOS / "AppIcon.appiconset/AppIcon-512@2x.png", icon(1024, 0.62, alpha=False))
    write(WATCH / "AppIcon.appiconset/AppIcon.png", icon(1024, 0.56, alpha=False))  # smaller: the watch crops to a circle
    imageset(IOS, "universal", 96, (1, 2, 3))
    imageset(WATCH, "watch", 40, (2,))
