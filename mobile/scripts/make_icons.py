"""Draw the app icon (run once on the host: python3 scripts/make_icons.py).

A teal square with three white server racks and an amber dot, in the
colours of the website. No transparency: iOS rejects icons with alpha.
"""

from pathlib import Path

from PIL import Image, ImageDraw

APP = Path(__file__).resolve().parent.parent / "app"
ICONS = {"res/icon/ios/icon-1024.png": 1024}
TEAL, WHITE, AMBER = (0x0F, 0x5E, 0x63), (0xFF, 0xFF, 0xFF), (0xF2, 0xA9, 0x00)


def draw_icon(size):
    image = Image.new("RGB", (size, size), TEAL)
    draw = ImageDraw.Draw(image)
    unit = size / 16
    for column in range(3):
        left = unit * (3 + column * 3.6)
        draw.rounded_rectangle([left, unit * 4, left + unit * 2.8, unit * 12], radius=unit * 0.4, fill=WHITE)
        for row in range(4):
            top = unit * (5 + row * 1.7)
            draw.rectangle([left + unit * 0.5, top, left + unit * 2.3, top + unit * 0.5], fill=TEAL)
    draw.ellipse([unit * 11.4, unit * 1.6, unit * 13.8, unit * 4], fill=AMBER)
    return image


for relative, size in ICONS.items():
    path = APP / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    draw_icon(size).save(path)
    print(path.relative_to(APP.parent), size)
