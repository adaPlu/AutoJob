# SPDX-License-Identifier: MIT
"""Tailor only the existing summary, preserving original PDF pages and facts."""
import json
import re
import sys
from pathlib import Path
import pymupdf as pdf

def norm(s):
    return re.sub(r"\s+", " ", s).strip()

def contains(text, skill):
    return bool(re.search(r"(?<![A-Za-z0-9])" + re.escape(skill) + r"(?![A-Za-z0-9])", text, re.I))

def lines(page):
    return [(pdf.Rect(line["bbox"]), norm("".join(s["text"] for s in line["spans"])))
            for block in page.get_text("dict")["blocks"] if "lines" in block
            for line in block["lines"]]

def main():
    req = json.load(sys.stdin)
    source, target = Path(req["source"]), Path(req["target"])
    if source.resolve() == target.resolve():
        raise ValueError("Refusing to overwrite original resume")
    with pdf.open(source) as doc:
        if not len(doc) or doc.is_encrypted:
            raise ValueError("Unsupported resume PDF")
        page = doc[0]
        rows = lines(page)
        starts = [i for i, (_, text) in enumerate(rows) if text.upper() in ("PROFESSIONAL SUMMARY", "SUMMARY", "PROFILE")]
        if len(starts) != 1:
            raise ValueError("Cannot uniquely identify summary")
        start = starts[0]
        ends = [i for i in range(start+1, len(rows)) if rows[i][1].upper() in
                ("EDUCATION", "EXPERIENCE", "WORK EXPERIENCE", "PROFESSIONAL EXPERIENCE", "SKILLS", "CERTIFICATIONS", "PROJECTS")]
        if not ends or ends[0] <= start+1:
            raise ValueError("Cannot identify summary boundaries")
        end = ends[0]
        old = norm(" ".join(t for _, t in rows[start+1:end]))
        all_text = " ".join(p.get_text() for p in doc)
        posting = req.get("posting", "")
        skills = list(dict.fromkeys(s.strip() for s in req.get("skills", []) if isinstance(s, str) and 2 <= len(s.strip()) <= 60))
        matched = [s for s in skills if contains(all_text, s) and contains(posting, s)]
        if not matched:
            print(json.dumps({"ok": False, "reason": "No documented skill overlap; use original resume"}))
            return
        # Keep the original summary intact; append only exact skills already in the PDF.
        rect = pdf.Rect(rows[start+1][0].x0-0.2, rows[start+1][0].y0-0.2,
                        max(r.x1 for r, _ in rows[start+1:end])+0.3, rows[end-1][0].y1+0.4)
        if rect.y0 <= rows[start][0].y1 or rect.y1 >= rows[end][0].y0:
            raise ValueError("Summary bounds overlap another section")
        # Test layout in a scratch page before editing. Never shrink below 9 pt.
        selected = None
        for n in range(min(5, len(matched)), 0, -1):
            text = "Relevant skills: " + ", ".join(matched[:n]) + ". " + old
            for size in (10, 9.5, 9):
                with pdf.open() as scratch:
                    p = scratch.new_page(width=page.rect.width, height=page.rect.height)
                    if p.insert_textbox(rect, text, fontsize=size, fontname="helv", lineheight=1.1) >= 0:
                        selected = (text, size, matched[:n])
                        break
            if selected:
                break
        if not selected:
            raise ValueError("Tailored summary does not fit without clipping")
        text, size, used = selected
        # Record content and visual appearance outside the edited rectangle.
        before_other = [norm(" ".join(t for r,t in lines(p) if i or not r.intersects(rect))) for i,p in enumerate(doc)]
        before_links = [len(p.get_links()) for p in doc]
        before_pixels = page.get_pixmap(matrix=pdf.Matrix(2,2), alpha=False)
        page.add_redact_annot(rect, fill=(1,1,1), cross_out=False)
        page.apply_redactions(images=0, graphics=0, text=0)
        if page.insert_textbox(rect, text, fontsize=size, fontname="helv", lineheight=1.1) < 0:
            raise ValueError("Tailored summary did not fit")
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp.pdf")
        try:
            doc.save(tmp, garbage=4, deflate=True)
            with pdf.open(tmp) as check:
                if len(check) != len(doc) or [len(p.get_links()) for p in check] != before_links:
                    raise ValueError("Page or hyperlink count changed")
                after_other = [norm(" ".join(t for r,t in lines(p) if i or not r.intersects(rect))) for i,p in enumerate(check)]
                if before_other != after_other:
                    raise ValueError("Text outside summary changed")
                if norm(text) not in norm(check[0].get_text(clip=rect)):
                    raise ValueError("Summary text verification failed")
                after_pixels = check[0].get_pixmap(matrix=pdf.Matrix(2,2), alpha=False)
                # Verify that pixels outside the summary (with 2px antialias allowance) match.
                a, b = before_pixels.samples, after_pixels.samples
                stride = before_pixels.stride
                x0, y0, x1, y1 = (int(rect.x0*2)-2, int(rect.y0*2)-2, int(rect.x1*2)+3, int(rect.y1*2)+3)
                for y in range(before_pixels.height):
                    row = y*stride
                    if y < y0 or y >= y1:
                        if a[row:row+stride] != b[row:row+stride]:
                            raise ValueError("Rendering outside summary changed")
                    elif a[row:row+x0*3] != b[row:row+x0*3] or a[row+x1*3:row+stride] != b[row+x1*3:row+stride]:
                        raise ValueError("Rendering outside summary changed")
            tmp.replace(target)
        finally:
            tmp.unlink(missing_ok=True)
        print(json.dumps({"ok": True, "matchedSkills": used, "pages": len(doc)}))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"ok": False, "reason": str(exc)}))
