"""Convert an uploaded stamp/signature image to the renderer's WebP (RGBA, lossless).
A scan without transparency gets its near-white background removed. Usage: convert_asset.py IN OUT"""
import sys
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
im = Image.open(src)
im.load()
if im.width < 60 or im.height < 30 or im.width * im.height > 25_000_000:
    sys.exit("bad_dimensions")
has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
im = im.convert("RGBA")
if not has_alpha:
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            m = min(r, g, b)
            if m > 235:
                px[x, y] = (r, g, b, 0)
            elif m > 200:
                px[x, y] = (r, g, b, int(a * (235 - m) / 35))
bbox = im.getbbox()
if not bbox:
    sys.exit("empty_image")
im = im.crop(bbox)
im.save(dst, "WEBP", lossless=True)
print(f"{im.width}x{im.height}")
