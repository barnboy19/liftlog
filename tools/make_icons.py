"""Generate Strenlo's PNG app icons and launch logo with only the Python standard library.

Run from the project root:  python3 tools/make_icons.py
The artwork lives in icons/icon.svg (kettlebell) and icons/wordmark.svg; this only rasterizes it,
so change the SVGs and run it again.
"""
import re
import struct
import zlib
from pathlib import Path

BG = (34, 35, 37)
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
ASSETS = ROOT / "ios/App/App/Assets.xcassets"
IOS_ICON = ASSETS / "AppIcon.appiconset/AppIcon-512@2x.png"
WATCH_ICON = ROOT / "ios/App/LiftLogWatch/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
LAUNCH_LOGO = ASSETS / "LaunchLogo.imageset"
SUB = 8  # scanlines per pixel; horizontal coverage is exact


def polygons(d):
    """Flatten a path (absolute M L H V C Z only) into closed polygons."""
    out, pts, x, y = [], [], 0.0, 0.0
    for cmd, args in re.findall(r"([A-Za-z])([^A-Za-z]*)", d):
        n = [float(v) for v in re.findall(r"-?\d*\.?\d+", args)]
        if cmd == "M":
            pts = [(n[0], n[1])]
            out.append(pts)
            pts += zip(n[2::2], n[3::2])
        elif cmd == "L":
            pts += zip(n[::2], n[1::2])
        elif cmd == "H":
            pts += [(v, y) for v in n]
        elif cmd == "V":
            pts += [(x, v) for v in n]
        elif cmd == "C":
            for i in range(0, len(n), 6):
                x1, y1, x2, y2, x3, y3 = n[i:i + 6]
                for k in range(1, 33):
                    t = k / 32
                    a, b, c, e = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3
                    pts.append((a * x + b * x1 + c * x2 + e * x3, a * y + b * y1 + c * y2 + e * y3))
                x, y = x3, y3
        elif cmd == "Z":
            pts.append(pts[0])
        else:
            raise ValueError(f"path command {cmd} isn't supported")
        x, y = pts[-1]
    return out


def coverage(polys, w, h):
    """Even-odd coverage (0..1) per pixel, for polygons already in pixel units."""
    edges = [(a, b) for p in polys for a, b in zip(p, p[1:]) if a[1] != b[1]]
    grid = [[0.0] * w for _ in range(h)]
    for row in range(h * SUB):
        sy = (row + 0.5) / SUB
        line = grid[row // SUB]
        xs = sorted(a[0] + (sy - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
                    for a, b in edges if min(a[1], b[1]) <= sy < max(a[1], b[1]))
        for x0, x1 in zip(xs[::2], xs[1::2]):
            x0, x1 = max(x0, 0), min(x1, w)
            for px in range(int(x0), min(int(x1) + 1, w)):
                line[px] += max(0, min(x1, px + 1) - max(x0, px)) / SUB
    return grid


def place(d, scale, dx, dy):
    return [[(x * scale + dx, y * scale + dy) for x, y in p] for p in polygons(d)]


def rgb(hex_color):
    return tuple(int(hex_color[i:i + 2], 16) for i in (1, 3, 5))


def icon(size, corner, alpha=True):
    svg = (OUT / "icon.svg").read_text()
    tx, ty, s = map(float, re.search(r"translate\(([\d.]+),([\d.]+)\) scale\(([\d.]+)\)", svg).groups())
    d, color = re.search(r'<path d="([^"]+)" fill="(#\w{6})"', svg).groups()
    k = size / 1024
    glyph = coverage(place(d, s * k, tx * k, ty * k), size, size)
    r, c = corner * size, 0.5522847 * corner * size
    plate = (f"M{r} 0L{size - r} 0C{size - r + c} 0 {size} {r - c} {size} {r}L{size} {size - r}"
             f"C{size} {size - r + c} {size - r + c} {size} {size - r} {size}L{r} {size}"
             f"C{r - c} {size} 0 {size - r + c} 0 {size - r}L0 {r}C0 {r - c} {r - c} 0 {r} 0Z")
    shape = coverage(polygons(plate), size, size)
    fg, rows = rgb(color), []
    for g_row, s_row in zip(glyph, shape):
        row = bytearray([0])  # filter byte
        for g, a in zip(g_row, s_row):
            row += bytes(round(FG * min(g, 1) + B * (1 - min(g, 1))) for FG, B in zip(fg, BG))
            if alpha:
                row.append(round(255 * min(a, 1)))
        rows.append(bytes(row))
    return png(size, size, b"".join(rows), alpha)


def wordmark(width):
    """The wordmark on transparent, cropped to its artwork."""
    svg = (OUT / "wordmark.svg").read_text()
    (letters, white), (bell, orange) = re.findall(r'<path d="([^"]+)" fill="(#\w{6})"', svg)
    s, dx, dy = map(float, re.search(r"matrix\(([\d.]+),0,0,[\d.]+,([\d.]+),([\d.]+)\)", svg).groups())
    x0, y0, x1, y1 = 19, 23, 650, 169  # artwork bounds in the 670 x 190 viewBox
    k = width / (x1 - x0)
    height = round((y1 - y0) * k)
    a = coverage(place(letters, k, -x0 * k, -y0 * k), width, height)
    b = coverage(place(bell, s * k, (dx - x0) * k, (dy - y0) * k), width, height)
    rows = []
    for a_row, b_row in zip(a, b):
        row = bytearray([0])
        for p, q in zip(a_row, b_row):
            row += bytes(rgb(white if p > q else orange)) + bytes([round(255 * min(p + q, 1))])
        rows.append(bytes(row))
    return png(width, height, b"".join(rows), True)


def png(w, h, raw, alpha):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6 if alpha else 2, 0, 0, 0)  # 8-bit RGBA or RGB
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    jobs = {
        "icon-192.png": (192, 0.22),          # rounded square, "any"
        "icon-512.png": (512, 0.22),
        "icon-maskable-512.png": (512, 0),    # full bleed; the kettlebell fits the safe zone
        "apple-touch-icon.png": (180, 0),     # iOS applies its own rounding
    }
    for name, (size, corner) in jobs.items():
        (OUT / name).write_bytes(icon(size, corner))
        print("wrote", OUT / name)
    # App Store icon: 1024 px, square, and no alpha channel (Apple rejects icons that have one).
    store = icon(1024, 0, alpha=False)
    for path in (IOS_ICON, WATCH_ICON):
        path.write_bytes(store)
        print("wrote", path)
    # Launch screen logo, 240 pt wide.
    LAUNCH_LOGO.mkdir(exist_ok=True)
    for n in (1, 2, 3):
        path = LAUNCH_LOGO / f"LaunchLogo@{n}x.png"
        path.write_bytes(wordmark(240 * n))
        print("wrote", path)
