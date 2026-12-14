"""HARMONY PDF renderer (PyMuPDF).

Reads one JSON command on stdin, writes one JSON result on stdout.

Commands
  render     -> fill the 14-page template from effective canonical values
  mock_sign  -> MOCK PROVIDER ONLY: place investor signatures + signed_date
                and write a "sealed" copy (no cryptographic claim)

Design rules (from the spec):
  * exact AcroForm names from the mapping, cross-checked with the rect
  * values are drawn as a locked text layer at the widget rect; every widget is
    then removed so no editable value remains; provider anchors are returned
    as coordinates at their original positions
  * no clipping: if text does not fit at a readable size -> focused error
  * Hebrew pages are RTL (visual order via the Unicode BiDi algorithm)
  * the page is never rasterised (text stays text)
"""
import hashlib
import io
import json
import os
import re
import sys

import pymupdf
from bidi import get_display  # python-bidi >= 0.5 (UBA ordering)
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT_DIRS = [os.path.join(ROOT, "pdf", "fonts"), "/usr/share/fonts/truetype/liberation"]
MIN_FONT = 6.5
MAX_FONT = 9.0
PAD_X = 3.0
TEXT_COLOR = (0.08, 0.12, 0.1)
HEB = re.compile(r"[֐-׿]")
MIRROR = {"(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<"}
LATIN = re.compile(r"[A-Za-z0-9]")


def font_path(name):
    for d in FONT_DIRS:
        p = os.path.join(d, name)
        if os.path.exists(p):
            return p
    raise FileNotFoundError(name)


FONT = pymupdf.Font(fontfile=font_path("LiberationSans-Regular.ttf"))


def visual(text, rtl_page):
    """Return the string in visual (left-to-right drawing) order."""
    if not HEB.search(text):
        return text  # pure LTR (emails, numbers, Latin names) stays as typed
    vis = get_display(text, base_dir="R" if rtl_page else "L")
    # python-bidi orders runs but does not mirror paired brackets (rule L4);
    # mirror brackets that resolve RTL (i.e. not wedged between two Latin chars).
    out = list(vis)
    for i, ch in enumerate(vis):
        if ch in MIRROR:
            left = vis[i - 1] if i > 0 else ""
            right = vis[i + 1] if i + 1 < len(vis) else ""
            if not (LATIN.match(left or " ") and LATIN.match(right or " ")):
                out[i] = MIRROR[ch]
    return "".join(out)


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def trim_alpha(path):
    """Trim fully transparent margins only (alpha based). Returns PNG bytes + size."""
    im = Image.open(path).convert("RGBA")
    bbox = im.getchannel("A").point(lambda a: 255 if a > 0 else 0).getbbox()
    if bbox:
        im = im.crop(bbox)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue(), im.size


def fit_rect(box, img_w, img_h, scale=1.0, dx=0.0, dy=0.0):
    """Centered, aspect-preserving rect inside box."""
    bw, bh = box.width, box.height
    s = min(bw / img_w, bh / img_h) * scale
    w, h = img_w * s, img_h * s
    cx, cy = box.x0 + bw / 2 + dx, box.y0 + bh / 2 + dy
    return pymupdf.Rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)


def draw_value(page, rect, text, rtl_page):
    """Draw one single-line value. Returns (ok, fontsize|error)."""
    vis = visual(text, rtl_page)
    avail = rect.width - 2 * PAD_X
    size = MAX_FONT
    while size >= MIN_FONT and FONT.text_length(vis, size) > avail:
        size -= 0.25
    if size < MIN_FONT:
        return False, f"text needs {FONT.text_length(vis, MIN_FONT):.1f}pt at {MIN_FONT}pt, field width {avail:.1f}pt"
    tw = pymupdf.TextWriter(page.rect, color=TEXT_COLOR)
    width = FONT.text_length(vis, size)
    x = rect.x1 - PAD_X - width if rtl_page else rect.x0 + PAD_X
    # baseline: vertically centred in the field box
    y = rect.y0 + rect.height / 2 + size * 0.36
    tw.append((x, y), vis, font=FONT, fontsize=size)
    tw.write_text(page)
    return True, size


def watermark(page, label):
    tw = pymupdf.TextWriter(page.rect, color=(0.75, 0.2, 0.2), opacity=0.16)
    size = 34
    vis = visual(label, True)
    w = FONT.text_length(vis, size)
    c = page.rect.tl + (page.rect.width / 2, page.rect.height / 2)
    tw.append((c.x - w / 2, c.y), vis, font=FONT, fontsize=size)
    tw.write_text(page, morph=(c, pymupdf.Matrix(-35)))


def cmd_render(job):
    mapping = json.load(open(job.get("mapping") or os.path.join(ROOT, "spec", "Harmony-Mapping.json"), encoding="utf-8"))
    tpl_path = job.get("template") or os.path.join(ROOT, "template", "Harmony-V5.pdf")
    raw = open(tpl_path, "rb").read()
    tpl_sha = sha256_bytes(raw)
    if tpl_sha != mapping["template"]["sha256"]:
        return {"ok": False, "errors": [{"code": "TEMPLATE_HASH_MISMATCH", "msg": "Template changed; production stopped until fields are re-verified and a new version approved."}]}
    doc = pymupdf.open(stream=raw, filetype="pdf")
    # The template's content streams leave a scaling transform (cm) open. Wrap every page's existing
    # content in q/Q first, so the values we draw use plain page coordinates.
    for page in doc:
        page.wrap_contents()
    rendered = job["rendered"]          # {target_name: display string} prepared by the server
    errors, anchors, drawn = [], [], 0
    widget_index = {}
    for page in doc:
        for w in page.widgets():
            widget_index[w.field_name] = (page.number, pymupdf.Rect(w.rect))
    for key, fdef in mapping["fields"].items():
        for t in fdef["targets"]:
            name = t["name"]
            pno, wrect = widget_index[name]
            if pno + 1 != t["page"] or max(abs(a - b) for a, b in zip(wrect, t["rect"])) > 0.05:
                errors.append({"code": "RECT_MISMATCH", "key": key, "target": name})
                continue
            if fdef["format"] in ("signature",) or (key == "signed_date" and rendered.get(name) in (None, "")):
                anchors.append({"name": name, "key": key, "page": t["page"], "lang": t["lang"], "rect": t["rect"],
                                "pw": round(doc[pno].rect.width, 3), "ph": round(doc[pno].rect.height, 3),
                                "type": "Signature" if key == "signature" else "Date"})
                continue
            if key == "officer_signature":
                continue
            val = rendered.get(name)
            if val in (None, ""):
                continue
            ok, info = draw_value(doc[pno], wrect, str(val), t["lang"] == "he")
            if ok:
                drawn += 1
            else:
                errors.append({"code": "FIELD_OVERFLOW", "key": key, "target": name, "page": t["page"], "msg": info})
    # company approval overlay (stamp below, signature above, same centre)
    ov = job.get("overlay")
    if ov:
        stamp_png, (sw, sh) = trim_alpha(ov["stamp"])
        sig_png, (gw, gh) = trim_alpha(ov["signature"])
        for name in mapping["rules"]["officer_signature_targets"]:
            pno, box = widget_index[name]
            page = doc[pno]
            sc, dx, dy = float(ov.get("scale", 1)), float(ov.get("dx", 0)), float(ov.get("dy", 0))
            page.insert_image(fit_rect(box, sw, sh, sc, dx, dy), stream=stamp_png, keep_proportion=True, overlay=True)
            # the signature may sit offset from the stamp (sig_dx/sig_dy, points), as a hand-signed approval would
            page.insert_image(fit_rect(box, gw, gh, sc * float(ov.get("sig_ratio", 0.92)), dx + float(ov.get("sig_dx", 0)), dy + float(ov.get("sig_dy", 0))), stream=sig_png,
                              keep_proportion=True, overlay=True)
    # lock: remove every AcroForm widget (values are now static text)
    for page in doc:
        for w in list(page.widgets()):
            page.delete_widget(w)
    if job.get("watermark"):
        for page in doc:
            watermark(page, job["watermark"])
    if errors and not job.get("allow_errors"):
        return {"ok": False, "errors": errors, "drawn": drawn}
    doc.set_metadata({"title": "HARMONY application", "producer": "HARMONY Digital Onboarding V2", "creator": "HARMONY"})
    out = doc.tobytes(garbage=3, deflate=True)
    with open(job["out"], "wb") as fh:
        fh.write(out)
    pngs = []
    if job.get("png_dir"):
        os.makedirs(job["png_dir"], exist_ok=True)
        d2 = pymupdf.open(stream=out, filetype="pdf")
        for p in d2:
            fn = os.path.join(job["png_dir"], f"page-{p.number + 1:02d}.png")
            p.get_pixmap(dpi=int(job.get("dpi", 96))).save(fn)
            pngs.append(fn)
    return {"ok": True, "sha256": sha256_bytes(out), "template_sha256": tpl_sha, "pages": doc.page_count,
            "drawn": drawn, "anchors": anchors, "errors": errors, "pngs": pngs}


def cmd_mock_sign(job):
    """MOCK provider sealing. Places investor signature image on the 14 anchors
    and the client completion date on the 6 signed_date anchors."""
    doc = pymupdf.open(job["in"])
    for page in doc:
        page.wrap_contents()
    sig_png, (gw, gh) = trim_alpha(job["signature_image"])
    for a in job["anchors"]:
        page = doc[a["page"] - 1]
        r = pymupdf.Rect(a["rect"])
        if a["type"] == "Signature":
            page.insert_image(fit_rect(r, gw, gh, 0.9), stream=sig_png, keep_proportion=True)
        elif job.get("signed_date"):   # empty when the date was already printed at issue (signing date = send date)
            draw_value(page, r, job["signed_date"], a["lang"] == "he")
    doc.set_metadata({"title": "HARMONY application (signed - MOCK provider)", "producer": "MOCK provider - not a real signature",
                      "keywords": f"mock-envelope:{job.get('envelope_id', '')}"})
    out = doc.tobytes(garbage=3, deflate=True)
    open(job["out"], "wb").write(out)
    return {"ok": True, "sha256": sha256_bytes(out), "pages": doc.page_count}


def main():
    job = json.loads(sys.stdin.read())
    try:
        res = {"render": cmd_render, "mock_sign": cmd_mock_sign}[job["cmd"]](job)
    except Exception as e:  # report, never crash silently
        res = {"ok": False, "errors": [{"code": "RENDER_EXCEPTION", "msg": f"{type(e).__name__}: {e}"}]}
    sys.stdout.write(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
