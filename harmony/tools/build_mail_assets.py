"""Build e-mail inline (CID) assets: portraits -> JPEG (aspect kept), logos -> PNG.
CID map: harmony=logo.png, sig=4-5.png, sivan=sivaninvest-logo.png, portrait_invite/portrait_thanks."""
import os
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S, B = os.path.join(ROOT, "mail", "src"), os.path.join(ROOT, "mail", "build")
os.makedirs(B, exist_ok=True)
for src, dst in [("portrait-1.webp", "portrait-1.jpg"), ("portrait-2.webp", "portrait-2.jpg")]:
    im = Image.open(os.path.join(S, src)).convert("RGB")
    w = 240; h = round(im.height * w / im.width)          # keep the original aspect ratio
    im.resize((w, h), Image.LANCZOS).save(os.path.join(B, dst), "JPEG", quality=86, optimize=True, progressive=True)
def logo(src, dst, width):
    im = Image.open(os.path.join(S, src)).convert("RGBA")
    bbox = im.getchannel("A").getbbox() if im.getchannel("A").getextrema()[0] < 255 else None
    if src == "harmony-logo-black.png":                   # white background -> make transparent
        px = [(r, g, b, 0 if r > 245 and g > 245 and b > 245 else a) for r, g, b, a in im.getdata()]
        im.putdata(px); bbox = im.getchannel("A").getbbox()
    if bbox: im = im.crop(bbox)
    h = round(im.height * width / im.width)
    im.resize((width, h), Image.LANCZOS).save(os.path.join(B, dst), "PNG", optimize=True)
logo("harmony-logo-black.png", "logo.png", 300)
logo("sivaninvest-logo-black.png", "sivaninvest-logo.png", 300)
logo("4-5.png", "4-5.png", 300)
for f in sorted(os.listdir(B)):
    im = Image.open(os.path.join(B, f)); print(f, im.size, os.path.getsize(os.path.join(B, f)))
