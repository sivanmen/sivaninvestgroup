"""Verify Harmony-V5.pdf against spec/Harmony-Mapping.json.

Run: python3 -I spec/verify.py [template.pdf] [mapping.json]
Exit code 0 only when every check passes. Requires PyMuPDF.
Any template change stops production until this passes and a new version is approved.
"""
import hashlib
import json
import os
import sys

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
pdf_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "template", "Harmony-V5.pdf")
map_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "spec", "Harmony-Mapping.json")

errors = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond:
        errors.append(msg)


raw = open(pdf_path, "rb").read()
mapping = json.load(open(map_path, encoding="utf-8"))
sha = hashlib.sha256(raw).hexdigest()
print(f"template: {pdf_path}\nsha256:   {sha}")
check(sha == mapping["template"]["sha256"], "SHA-256 matches mapping")

doc = pymupdf.open(stream=raw, filetype="pdf")
check(doc.page_count == 14, f"14 pages (found {doc.page_count})")
widgets = {}
for p in doc:
    for w in p.widgets():
        widgets[w.field_name] = (p.number + 1, [round(v, 2) for v in w.rect])
check(len(widgets) == 218, f"218 field instances (found {len(widgets)})")

targets = {}
for key, fdef in mapping["fields"].items():
    for t in fdef["targets"]:
        targets[t["name"]] = (key, t)
check(len(targets) == 218, f"218 mapped targets (found {len(targets)})")
check(set(targets) == set(widgets), "mapped names == AcroForm names (exact)")
rect_bad = [n for n, (k, t) in targets.items()
            if n in widgets and (widgets[n][0] != t["page"] or
                                 max(abs(a - b) for a, b in zip(widgets[n][1], t["rect"])) > 0.05)]
check(not rect_bad, f"page+rect cross-check for every target ({len(rect_bad)} mismatches)")
for n, (k, t) in targets.items():
    lang_ok = (t["lang"] == "he" and t["page"] <= 7) or (t["lang"] == "en" and t["page"] >= 8)
    if not lang_ok:
        errors.append(f"language/page mismatch {n}")
check(not any("language/page" in e for e in errors), "language matches page half (he 1-7, en 8-14)")

f = mapping["fields"]
sig = f["signature"]["targets"]
check(len(sig) == 14 and sorted(t["page"] for t in sig) == list(range(1, 15)), "14 investor signature anchors, one per page")
check(all(abs((t["rect"][2] - t["rect"][0]) - 172) < 0.5 and abs((t["rect"][3] - t["rect"][1]) - 55) < 0.5 for t in sig),
      "investor signature anchors are 172x55pt")
sd = sorted(t["page"] for t in f["signed_date"]["targets"])
check(sd == [3, 4, 7, 10, 11, 14], f"signed_date on pages 3,4,7,10,11,14 (found {sd})")
off = {t["name"]: t for t in f["officer_signature"]["targets"]}
check(set(off) == {"he_7_officer_signature", "en_7_officer_signature"}, "officer_signature only on he_7/en_7")
check(off.get("he_7_officer_signature", {}).get("page") == 7 and off.get("en_7_officer_signature", {}).get("page") == 14,
      "officer_signature pages 7 and 14")
check(all(abs((t["rect"][2] - t["rect"][0]) - 172) < 0.5 and abs((t["rect"][3] - t["rect"][1]) - 55) < 0.5 for t in off.values()),
      "officer_signature 172x55pt")
for t in off.values():
    inv = next(s for s in sig if s["page"] == t["page"])
    overlap = not (t["rect"][0] >= inv["rect"][2] or t["rect"][2] <= inv["rect"][0])
    check(not overlap, f"officer overlay on page {t['page']} leaves the investor area free")
check(len(f["full_name"]["targets"]) == 6, "full_name -> 6 targets")
check(len(f["application_id"]["targets"]) == 4 and f["application_id"]["format"] == "empty", "application_id: 4 targets, always blank")
check({t["name"] for t in f["first_name"]["targets"]} == {"he_1_first_name", "en_1_first_name"}, "first_name -> he_1 + en_1")
print()
if errors:
    print(f"FAILED: {len(errors)} problem(s)")
    sys.exit(1)
print("ALL CHECKS PASSED")
