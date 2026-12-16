# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==12.3.0", "numpy==2.5.3"]
# ///
"""Render the 14-second Bricole handoff on macOS with Menlo and FFmpeg (libx264).

Run `uv run sites/website/branding/motion/render.py` from the repository root.
The two PNG props and the resulting handoff.mp4 live beside this script.
"""

from pathlib import Path
from functools import lru_cache
import math
import subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont

motion = Path(__file__).resolve().parent
root = motion.parent.parent
scale = 1.5
width, height, fps, duration = 1280, 720, 30, 14


def s(v):
    return round(v * scale)


def pts(seq):
    return [(s(x), s(y)) for x, y in seq]


ink = "#182d29"
sheet = "#fffaf0"
muted = "#4a5f56"
lime = "#d7eb8e"
cobalt = "#213ebe"


def clamp(v):
    return min(1, max(0, v))


def ease(t):
    t = clamp(t)
    return t * t * (3 - 2 * t)


def pop(t):
    t = clamp(t) - 1
    return 1 + 2.3 * t**3 + 1.3 * t * t


def mix(a, b, x):
    return a + (b - a) * x


@lru_cache(None)
def font(size, weight=500, family="display"):
    path = (
        root / "public/assets/bricolage-grotesque.woff2"
        if family == "display"
        else "/System/Library/Fonts/Menlo.ttc"
    )
    f = ImageFont.truetype(str(path), s(size))
    if family == "display":
        f.set_variation_by_axes([min(96, max(size, 12)), weight, 100])
    return f


def txt(d, x, y, value, size, fill=ink, w=500, fontname="display"):
    d.text((s(x), s(y)), value, fill=fill, font=font(size, w, fontname), anchor="lt")


def poly(d, seq, fill):
    d.polygon(pts(seq), fill=fill)


def ln(d, seq, fill, thick=1):
    d.line(pts(seq), fill=fill, width=max(1, s(thick)), joint="curve")


def rr(d, box, radius, fill):
    d.rounded_rectangle(tuple(s(v) for v in box), radius=s(radius), fill=fill)


def el(d, x, y, r, fill):
    d.ellipse((s(x - r), s(y - r), s(x + r), s(y + r)), fill=fill)


def line_part(points, fraction):
    n = clamp(fraction) * (len(points) - 1)
    i = int(n)
    if i == len(points) - 1:
        return points
    return points[: i + 1] + [
        (
            mix(points[i][0], points[i + 1][0], n - i),
            mix(points[i][1], points[i + 1][1], n - i),
        )
    ]


rng = np.random.default_rng(82)
bg = Image.new("RGB", (s(width), s(height)), cobalt)
d = ImageDraw.Draw(bg)
# Broad, dry-brushed arcs catch the edge of the painted backing sheet.
for i in range(70):
    a = 118 + i * 2
    p = [
        (1180 + math.cos(t / 80) * a, -95 + math.sin(t / 80) * a * 0.84)
        for t in range(245)
    ]
    ln(d, p, ("#344fc9", "#2d48c3", "#2945c0")[i % 3], 1)
for i in range(29):
    ln(d, [(-80, 527 + i * 3), (134, 692 + i * 3), (223, 743 + i * 3)], "#2945bf", 1)
base = np.array(bg).astype(np.int16)
base += rng.normal(0, 2.3, base.shape[:2]).astype(np.int16)[:, :, None]
bg = Image.fromarray(base.clip(0, 255).astype("uint8"))
d = ImageDraw.Draw(bg)
txt(d, 62, 42, "bricole", 41, "#fff5df", 770)
txt(d, 918, 54, "ARTIFACT HANDOFF", 15, "#e1e8f7", 500, "mono")
ln(d, [(62, 105), (1218, 105)], "#8194d9", 1)


# Stationary address, status, event indicators keep the visual object identifiable.
def board(t):
    im = Image.new("RGBA", bg.size)
    d = ImageDraw.Draw(im)
    poly(d, [(78, 161), (849, 153), (861, 558), (77, 570)], "#162f8e")
    poly(d, [(64, 157), (840, 146), (851, 555), (68, 563)], "#a9a8dc")
    rr(d, (62, 145, 844, 552), 14, sheet)
    rr(d, (62, 145, 844, 201), 14, "#163d33")
    rr(d, (62, 186, 844, 202), 0, "#163d33")
    # Application address bar.
    el(d, 87, 174, 5, lime)
    txt(d, 104, 165, "studio.example/a/art_…7k2p", 19, "#fcf7e6", 500, "mono")
    rev2 = t >= 10.8
    rev = "r2" if rev2 else "r1"
    bar = mix(24, 0, ease((t - 10.80) / 0.3)) if rev2 else 0
    rr(d, (777, 156, 826, 190), 7, lime if rev2 else "#486657")
    txt(d, 786, 166 + bar * 0.12, rev, 16, ink if rev2 else "#ffffff", 500, "mono")
    txt(d, 96, 232, "November rollout", 47, ink, 700)
    txt(d, 97, 297, "Release board", 19, muted)
    ln(d, [(97, 344), (810, 344)], "#aab5a6")
    txt(d, 97, 361, "SERVICE", 14, muted, 500, "mono")
    txt(d, 388, 361, "STATUS", 14, muted, 500, "mono")
    xowner = 639
    reveal = ease((t - 10.12) / 0.55)
    for j, (service, state) in enumerate(
        [("Payments", "Blocked"), ("Search", "Ready"), ("Identity", "Ready")]
    ):
        yy = 403 + 53 * j
        txt(d, 97, yy, service, 24, ink, 580)
        el(d, 395, yy + 12, 4, "#c94c29" if not j else "#3e8969")
        txt(d, 408, yy + 1, state, 21, "#87381d" if not j else "#2d6049", 580)
        if j < 2:
            ln(d, [(97, yy + 38), (810, yy + 38)], "#d2d7c9")
    if reveal:
        panel = Image.new("RGBA", bg.size)
        pd = ImageDraw.Draw(panel)
        txt(pd, xowner, 361, "OWNER", 14, muted, 500, "mono")
        for j, name in enumerate(["Mika", "Jo", "Ari"]):
            yy = 403 + 53 * j
            if j == 0:
                rr(pd, (xowner - 7, yy - 5, xowner + 72, yy + 31), 6, lime)
            txt(pd, xowner, yy, name, 23, ink, 620)
        mask = Image.new("L", bg.size)
        md = ImageDraw.Draw(mask)
        md.rectangle(
            (s(xowner - 10), s(345), s(xowner - 10 + 150 * reveal), s(541)), fill=255
        )
        im.alpha_composite(Image.composite(panel, Image.new("RGBA", bg.size), mask))
    return im


# The marker follows this imperfect oval, then pulls a thread toward the note.
circle = []
for i in range(125):
    u = i / 124
    a = math.radians(10 - 374 * u)
    circle.append(
        (
            440 + 72 * math.cos(a) + 1.65 * math.sin(5 * a),
            416 + 24 * math.sin(a) + 1.9 * math.sin(3 * a + 0.4),
        )
    )
note_path = [circle[-1], (526, 429), (528, 470), (521, 511), (526, 548), (565, 572)]
crayon = Image.open(motion / "crayon.png").convert("RGBA")
crayon = crayon.resize((s(227), s(113)), Image.Resampling.LANCZOS)
paper = (
    Image.open(motion / "comment-paper.png")
    .convert("RGBA")
    .resize((s(248), s(101)), Image.Resampling.LANCZOS)
)
paper_draw = ImageDraw.Draw(paper)
txt(paper_draw, 17, 29, "ARI  /  COMMENT", 12, "#695123", 500, "mono")
txt(paper_draw, 17, 52, "Who owns this service?", 19, ink, 610)


def render(t):
    im = bg.copy()
    d = ImageDraw.Draw(im)
    phase = 0 if t < 3.05 else 1 if t < 9.22 else 2
    people = ["Claude Code", "Browser review", "Codex"]
    titles = [
        ("Publish", "the board."),
        ("Ask about", "a blocker."),
        ("Pick up", "the thread."),
    ]
    descriptions = [
        ("An engineer shares", "the release board."),
        ("A teammate points to", "the Payments row."),
        ("A second agent adds", "the service owners."),
    ]
    x = 918
    txt(d, x, 181, people[phase], 24, lime, 640)
    for j, line in enumerate(titles[phase]):
        txt(d, x, 236 + j * 61, line, 55, "#fff6de", 690)
    for j, line in enumerate(descriptions[phase]):
        txt(d, x, 400 + j * 29, line, 24, "#eef0fd", 460)
    # Stage marker crosses three navigation stops. No time-based decorative loop.
    for i, (label, xx) in enumerate(
        [("Publish", 63), ("Review", 456), ("Revise", 849)]
    ):
        linecol = "#e2eabc" if i <= phase else "#7d91d3"
        ln(d, [(xx, 643), (xx + 365, 643)], linecol, 3 if i == phase else 1)
        txt(
            d,
            xx,
            667,
            label,
            23,
            "#fff5e3" if i == phase else "#c5d0ee",
            660 if i == phase else 430,
        )
    panel = board(t)
    offset = round(26 * (1 - pop(t / 0.57)))
    im.paste(panel, (s(-offset), s(offset * 0.6)), panel)
    d = ImageDraw.Draw(im)
    start, end = 3.42, 5.09
    draw_prog = ease((t - start) / (end - start))
    tail_prog = ease((t - end) / 0.64)
    if draw_prog > 0:
        cp = line_part(circle, draw_prog)
        ln(d, cp, "#dea137", 5)
        ln(d, [(x - 0.9, y + 1.4) for x, y in cp], "#edb554", 1)
        if tail_prog:
            ln(d, line_part(note_path, tail_prog), "#de9d31", 3)
    # Fold an amber note out of the callout, hinged to its left edge.
    note_scale = pop((t - 5.63) / 0.55)
    if note_scale > 0.008:
        note = paper.resize(
            (max(1, int(paper.width * note_scale)), paper.height),
            Image.Resampling.BICUBIC,
        )
        im.paste(note, (s(548), s(533)), note)
    if 2.97 < t < 6.0:
        p = (
            line_part(circle, draw_prog)[-1]
            if not tail_prog
            else line_part(note_path, tail_prog)[-1]
        )
        enter = 1 - ease((t - 2.97) / 0.45)
        leave = ease((t - 5.65) / 0.35)
        px = p[0] + enter * 310 + leave * 170
        py = p[1] - enter * 300 - leave * 590
        im.paste(crayon, (s(px - 3.3), s(py - 107.6)), crayon)
    return im.resize((width, height), Image.Resampling.LANCZOS)


def encode():
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pixel_format",
        "rgb24",
        "-video_size",
        f"{width}x{height}",
        "-framerate",
        str(fps),
        "-i",
        "-",
        "-an",
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-preset",
        "fast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(motion / "handoff.mp4"),
    ]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        for n in range(fps * duration):
            frame = render(n / fps)
            proc.stdin.write(frame.tobytes())
        proc.stdin.close()
        if proc.wait():
            raise SystemExit("encode failed")


if __name__ == "__main__":
    encode()
