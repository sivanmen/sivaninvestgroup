"""Build spec/Harmony-Mapping.json from the template's AcroForm + fields_def.

Exact-name matching only: an AcroForm name `{lang}_{page}_{key}` maps to the
canonical key `key`. Every widget must map to exactly one canonical key and
every canonical key with a PDF presence must exist in fields_def, otherwise
the build fails.

Usage: python3 -I tools/build_mapping.py
"""
import hashlib
import json
import os
import re
import sys

import pymupdf

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from fields_def import F  # noqa: E402

TEMPLATE = os.path.join(ROOT, "template", "Harmony-V5.pdf")
OUT = os.path.join(ROOT, "spec", "Harmony-Mapping.json")
NAME_RE = re.compile(r"^(he|en)_(\d)_(.+)$")


def main():
    raw = open(TEMPLATE, "rb").read()
    sha = hashlib.sha256(raw).hexdigest()
    doc = pymupdf.open(stream=raw, filetype="pdf")
    fields = {k: dict(v, key=k, targets=[]) for k, v in F.items()}
    unknown = []
    count = 0
    for page in doc:
        for w in page.widgets():
            count += 1
            m = NAME_RE.match(w.field_name)
            if not m:
                unknown.append(w.field_name)
                continue
            lang, section, key = m.group(1), int(m.group(2)), m.group(3)
            if key not in fields:
                unknown.append(w.field_name)
                continue
            r = w.rect
            fields[key]["targets"].append({
                "name": w.field_name,
                "page": page.number + 1,
                "lang": lang,
                "section_page": section,
                "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                "label": fields[key]["labels"][lang],
            })
    if unknown:
        sys.exit(f"Unmapped AcroForm fields: {unknown}")
    for k, v in fields.items():
        if not v.get("process_only") and not v["targets"]:
            sys.exit(f"Canonical key without targets: {k}")
    mapping = {
        "template": {
            "file": "Harmony-V5.pdf",
            "sha256": sha,
            "pages": doc.page_count,
            "widget_count": count,
            "page_size_pt": [round(doc[0].rect.width, 2), round(doc[0].rect.height, 2)],
            "drive_source": "https://drive.google.com/file/d/1ckTh5g8G2uPQJnloildlpgAAkVHNfvSe/view",
            "languages": {"he": list(range(1, 8)), "en": list(range(8, 15))},
        },
        "rules": {
            "date_format": "DD/MM/YYYY",
            "timezone": "Asia/Jerusalem",
            "eur_decimals": 2,
            "percent_suffix": "%",
            "leading_zero_fields_are_text": True,
            "application_id": "always blank",
            "officer": {"he": "סיוון מנחם", "en": "Sivan Menahem"},
            "signature_pages": list(range(1, 15)),
            "signed_date_pages": [3, 4, 7, 10, 11, 14],
            "officer_signature_targets": ["he_7_officer_signature", "en_7_officer_signature"],
        },
        "fields": fields,
    }
    total = sum(len(v["targets"]) for v in fields.values())
    assert total == count, (total, count)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(mapping, fh, ensure_ascii=False, indent=1)
    print(f"OK {OUT}: {len(fields)} canonical keys, {total} targets, sha256={sha}")


if __name__ == "__main__":
    main()
