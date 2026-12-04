"""Generate the extension icons (16/32/48/128 px).

The 128 px icon follows Chrome Web Store guidance: about 96x96 artwork centred
with transparent padding. Small sizes use the full canvas so they stay readable.

Usage: python3 scripts/make_icons.py
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'icons')
SCALE = 8  # draw large, then downsample for smooth edges

BG = (79, 70, 229, 255)        # indigo
FRONT = (255, 255, 255, 255)
BACK = (199, 210, 254, 255)    # light indigo, the "second account"


def person(draw, cx, cy, r, color):
    """Head + shoulders centred around (cx, cy) inside a circle of radius r."""
    head = r * 0.30
    draw.ellipse([cx - head, cy - r * 0.62, cx + head, cy - r * 0.62 + head * 2], fill=color)
    body_w = r * 0.62
    top = cy + r * 0.08
    draw.pieslice([cx - body_w, top, cx + body_w, top + body_w * 2], 180, 360, fill=color)


def icon(size, padding):
    big = size * SCALE
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    p = padding * SCALE
    d.ellipse([p, p, big - p, big - p], fill=BG)

    r = (big - 2 * p) / 2
    c = big / 2
    # Clip the people to the circle.
    people = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    pd = ImageDraw.Draw(people)
    person(pd, c + r * 0.22, c + r * 0.02, r * 0.78, BACK)
    person(pd, c - r * 0.16, c + r * 0.10, r * 0.86, FRONT)
    mask = Image.new('L', (big, big), 0)
    ImageDraw.Draw(mask).ellipse([p, p, big - p, big - p], fill=255)
    img.paste(people, (0, 0), Image.composite(people, Image.new('RGBA', (big, big)), mask).split()[3])

    return img.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for size, pad in ((16, 0), (32, 1), (48, 2), (128, 16)):
        icon(size, pad).save(os.path.join(OUT, f'icon{size}.png'))
    print('icons written to', OUT)
