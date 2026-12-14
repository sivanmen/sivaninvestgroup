"""Generate clearly-marked DEMO stamp/signature images for staging only.
The real private/stamp.webp and private/signature.webp were not in the upload;
production refuses to issue while the demo assets (or their hashes) are in use."""
import os, sys
from PIL import Image, ImageDraw, ImageFont
out = sys.argv[1] if len(sys.argv) > 1 else "private-demo"
os.makedirs(out, exist_ok=True)
F = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pdf", "fonts", "LiberationSans-Bold.ttf")  # shipped with the app
# stamp: round seal, transparent background, with margins (to test alpha trim)
s = Image.new("RGBA", (700, 700), (0, 0, 0, 0)); d = ImageDraw.Draw(s)
c = (31, 58, 120, 210)
d.ellipse((90, 90, 610, 610), outline=c, width=14); d.ellipse((140, 140, 560, 560), outline=c, width=5)
d.text((350, 300), "DEMO STAMP", fill=c, font=ImageFont.truetype(F, 54), anchor="mm")
d.text((350, 380), "NOT VALID", fill=c, font=ImageFont.truetype(F, 40), anchor="mm")
s.save(os.path.join(out, "stamp.webp"), "WEBP", lossless=True)
# signature: handwriting-like stroke, transparent background
g = Image.new("RGBA", (900, 300), (0, 0, 0, 0)); d = ImageDraw.Draw(g)
pts = [(80, 200), (140, 90), (190, 220), (250, 80), (300, 210), (360, 120), (430, 190), (520, 110), (600, 200), (700, 130), (820, 170)]
d.line(pts, fill=(10, 20, 60, 255), width=10, joint="curve")
d.text((450, 260), "DEMO SIGNATURE", fill=(10, 20, 60, 255), font=ImageFont.truetype(F, 30), anchor="mm")
g.save(os.path.join(out, "signature.webp"), "WEBP", lossless=True)
# investor signature used only by the MOCK signing provider
v = Image.new("RGBA", (800, 260), (0, 0, 0, 0)); d = ImageDraw.Draw(v)
d.line([(60, 180), (120, 70), (170, 190), (260, 100), (340, 170), (420, 90), (540, 160), (720, 120)], fill=(20, 20, 20, 255), width=9, joint="curve")
v.save(os.path.join(out, "mock-investor-signature.png"))
print("demo assets ->", out)
