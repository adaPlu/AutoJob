# SPDX-License-Identifier: MIT
"""Read only the exact configured applicant resume. Never modify it."""
import json, sys
from pathlib import Path
import pymupdf
try:
    req = json.load(sys.stdin)
    source = Path(req["source"])
    with pymupdf.open(source) as doc:
        if doc.is_encrypted or not len(doc):
            raise ValueError("Unsupported PDF")
        text = "\n".join(page.get_text() for page in doc)
        if len(text.strip()) < 40:
            raise ValueError("No usable resume text")
        print(json.dumps({"ok": True, "text": text[:100000]}))
except Exception:
    print(json.dumps({"ok": False}))
