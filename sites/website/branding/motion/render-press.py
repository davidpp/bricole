# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow>=12,<14"]
# ///
"""Render the cardboard printer's stop-motion loop with Pillow and FFmpeg on macOS.

Run uv run sites/website/branding/motion/render-press.py from the repository root.
Coordinates refer to a 600px square artboard; both films use the same 800px masters.
"""
import math
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parent.parent / "public/assets"
SIZE, FPS, SECONDS = 800, 15, 7.2
SCALE = SIZE / 600
RESAMPLE = Image.Resampling.LANCZOS


def pixel(value):
    return round(value * SCALE)


def points(coords):
    return [(pixel(x), pixel(y)) for x, y in coords]


def rgba(path):
    return Image.open(path).convert("RGBA").resize((SIZE, SIZE), RESAMPLE)


def clamp(value):
    return min(1, max(0, value))


def progress(t, start, end):
    x = clamp((t - start) / (end - start))
    return x*x*(3 - 2*x)


original = rgba(ASSETS / "workshop-terminal.webp")
empty = rgba(HERE / "press-empty.webp")


def cut(coords):
    mask = Image.new("L", original.size)
    ImageDraw.Draw(mask).polygon(points(coords), fill=255)
    copy = original.copy()
    copy.putalpha(mask.filter(ImageFilter.GaussianBlur(.65)))
    return copy.crop(mask.getbbox())


ribbon = cut([(195,410),(274,401),(292,419),(303,448),(310,485),(329,475),
              (348,467),(366,465),(385,468),(403,476),(429,491),(453,499),
              (453,570),(432,565),(404,548),(381,529),(362,519),(350,516),
              (327,522),(305,532),(286,536),(272,533),(261,521),(254,499),
              (252,475),(250,452),(243,436),(228,423)])
card = cut([(447,451),(451,442),(573,427),(580,432),(578,555),(455,575),(447,571)])
crayon = Image.open(ASSETS / "handoff-crayon.webp").convert("RGBA")
crayon.thumbnail((pixel(128),pixel(64)), RESAMPLE)
font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", pixel(16))


def place(frame, piece, x, y, scale=1, angle=0):
    prop = piece.resize(tuple(max(1, round(v*scale)) for v in piece.size), RESAMPLE)
    if angle:
        prop = prop.rotate(angle, Image.Resampling.BICUBIC, expand=True)
    loc = (pixel(x)-prop.width//2,pixel(y)-prop.height//2)
    shadow = Image.new("RGBA",prop.size,(46,25,6,0))
    shadow.putalpha(prop.getchannel("A").filter(ImageFilter.GaussianBlur(pixel(2))).point(lambda a: a//3))
    frame.alpha_composite(shadow,(loc[0]+pixel(2),loc[1]+pixel(4)))
    frame.alpha_composite(prop,loc)


def screen_card(t):
    sheet = Image.new("RGBA", (pixel(224),pixel(122)))
    draw = ImageDraw.Draw(sheet)
    draw.polygon(points([(1,4),(219,0),(224,118),(3,122)]),fill="#f9eed0")
    draw.text((pixel(12),pixel(7)), "Publish app", font=font, fill="#213c34")
    for i, label in enumerate(("Interface", "Server", "Data")):
        y = 36 + i * 25
        draw.text((pixel(36), pixel(y)), label, font=font, fill="#213c34")
        if t >= 1.85 + .22 * i:
            draw.line(points([(14,y+9),(19,y+14),(29,y+3)]), fill="#227545", width=pixel(3))
    return sheet.rotate(4.3, Image.Resampling.BICUBIC,expand=True)


def point_between(a,b,u):
    return tuple(p+(q-p)*u for p,q in zip(a,b))


def frame_at(t):
    frame = empty.copy()
    draw = ImageDraw.Draw(frame)
    last_point = (406,101)
    checks = [(168,188),(172,225),(177,263)]
    marks = 1-progress(t,1.67,1.88)
    for i,(x,y) in enumerate(checks):
        start=.09+i*.36
        u=progress(t,start,start+.24)
        a,b,c=(x-3,y),(x+2,y+5),(x+13,y-8)
        target = point_between(a,b,min(1,u*2)) if u<.5 else point_between(b,c,(u-.5)*2)
        if marks and u:
            vertices = [a,target] if u<.5 else [a,b,target]
            draw.line(points(vertices),fill="#203c31",width=pixel(3))
        if start-.12 <= t < start+.24:
            last_point = point_between(last_point,a,progress(t,start-.12,start)) if t<start else target
            break
        if t >= start+.24: last_point=c
    if t<1.54:
        enter=progress(t,0,.11)
        exit=progress(t,1.10,1.54)
        x,y=last_point
        frame.alpha_composite(crayon,(pixel(x+65*(1-enter)+246*exit),pixel(y)-crayon.height+pixel(5-160*exit)))
    if 1.58<t<6.82:
        sheet=screen_card(t)
        show=progress(t,1.58,1.85)*(1-progress(t,6.52,6.82))
        sheet.putalpha(sheet.getchannel("A").point(lambda a: round(a*show)))
        frame.alpha_composite(sheet,(pixel(151),pixel(151)))
    # The ribbon emerges with one end fixed to the mouth. The card traces the same bend.
    feed=progress(t,2.25,4.06)
    out=progress(t,5.93,6.57)
    if feed and out<1:
        strip=ribbon.resize((max(1,round(ribbon.width*(.035+.965*feed))), max(1,round(ribbon.height*(.05+.95*math.sin(feed*math.pi/2))))),RESAMPLE)
        strip.putalpha(strip.getchannel("A").point(lambda a: round(a*(1-out))))
        frame.alpha_composite(strip,(pixel(194),pixel(407-7*feed)))
        x=242+272*feed+30*out
        y=406+96*math.sin(feed*math.pi/2)+18*math.sin(feed*math.pi*2)
        app=card.copy()
        app.putalpha(app.getchannel("A").point(lambda a: round(a*(1-out))))
        angle=13*math.sin(feed*math.pi*2.5)*(1-feed)-5*out
        place(frame,app,x,y,.055+.945*feed,angle)
    return frame.convert("RGB")


outputs = [
    (ASSETS/"publishing-press.mp4", ["-c:v","libx264","-preset","slow","-crf","22","-pix_fmt","yuv420p","-movflags","+faststart"]),
    (ASSETS/"publishing-press.webp", ["-c:v","libwebp_anim","-q:v","76","-compression_level","5","-loop","0"])
]
writers = [subprocess.Popen(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","rawvideo","-pix_fmt","rgb24","-s",f"{SIZE}x{SIZE}","-r",str(FPS),"-i","-","-an",*opts,str(path)],stdin=subprocess.PIPE) for path,opts in outputs]
for i in range(round(FPS*SECONDS)):
    data=frame_at(i/FPS).tobytes()
    for writer in writers:
        writer.stdin.write(data)
for writer in writers:
    writer.stdin.close()
    if writer.wait(): raise SystemExit("Film encoding failed")
