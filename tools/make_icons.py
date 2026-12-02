#!/usr/bin/env python3
"""Draws the crosshair icon at every size the manifests need."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
GROUND, ACCENT, INK = (20, 26, 31, 255), (79, 186, 124, 255), (230, 237, 234, 255)

for size in (16, 32, 48, 128):
    s = size * 8  # supersample, then downscale for smooth edges
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=s * 0.24, fill=GROUND)
    c, r, w = s / 2, s * 0.29, max(2, s * 0.075)
    d.ellipse([c - r, c - r, c + r, c + r], outline=ACCENT, width=round(w))
    for a, b in (((c, s * 0.1), (c, s * 0.3)), ((c, s * 0.7), (c, s * 0.9)), ((s * 0.1, c), (s * 0.3, c)), ((s * 0.7, c), (s * 0.9, c))):
        d.line([a, b], fill=ACCENT, width=round(w))
    dot = s * 0.085
    d.ellipse([c - dot, c - dot, c + dot, c + dot], fill=INK)
    im.resize((size, size), Image.LANCZOS).save(OUT / f"icon{size}.png")
print("icons written")
