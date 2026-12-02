#!/usr/bin/env python3
"""Rebuild data/catalog.js and data/programme.js from the official VIT files.

usage: python3 tools/build_data.py "<Course Offered List.pdf>" "<Programme Sheet.xlsx>"
needs: pip install pdfplumber openpyxl
"""
import json
import re
import sys
from datetime import date
from pathlib import Path

import openpyxl
import pdfplumber

ROOT = Path(__file__).resolve().parent.parent
CODE_RE = re.compile(r"^[A-Z]{3,5}\d{3}[A-Z]?$")


def cell_lines(page, bbox):
    """Text lines of one table cell, with their right edge (to undo Excel's word wrap)."""
    if bbox is None:
        return []
    # Each character goes to the cell its left edge is in. crop() would clip a character that overlaps two
    # cells into both, and the 2026-27 list lets a course code's last digit overflow ("9Principles of Sociology").
    x0, top, x1, bottom = bbox
    chars = [c for c in page.chars if c["text"].strip()
             and x0 <= c["x0"] + 0.5 < x1 and top <= (c["top"] + c["bottom"]) / 2 <= bottom]
    rows = {}
    for c in chars:
        rows.setdefault(round(c["top"]), []).append(c)
    lines = []
    for top in sorted(rows):
        cs = sorted(rows[top], key=lambda c: c["x0"])
        text, last = "", None
        for c in cs:
            if last is not None and c["x0"] - last["x1"] > 1.2:
                text += " "
            text += c["text"]
            last = c
        lines.append({"t": text, "x1": cs[-1]["x1"] - bbox[0], "w0": cs[0]["x1"] - cs[0]["x0"]})
    return lines


def join_lines(lines, edge, vocab):
    out = ""
    for i, line in enumerate(lines):
        if i == 0:
            out = line["t"]
            continue
        prev = lines[i - 1]
        a = (prev["t"].split() or [""])[-1].upper()
        b = (line["t"].split() or [""])[0].upper()
        if a + b in vocab:
            glued = True
        elif len(b) == 1 and a in vocab:
            glued = False
        elif a in vocab and b in vocab:
            glued = False
        else:
            # a word broken mid-way fills the cell right up to its edge
            glued = edge - prev["x1"] < line["w0"] * 0.9
        out += line["t"] if glued else " " + line["t"]
    return re.sub(r"\s+", " ", out).strip()


def parse_offered(pdf_path, vocab_extra=None):
    raw = []
    with pdfplumber.open(pdf_path) as pdf:
        for pi, page in enumerate(pdf.pages):
            for table in page.find_tables():
                for row in table.rows:
                    if len(row.cells) < 8:
                        continue
                    n_cells = 10 if len(row.cells) >= 10 else 8
                    cells = [cell_lines(page, c) for c in row.cells[:n_cells]]
                    if cells[0] and CODE_RE.match(cells[0][0]["t"]):
                        raw.append((pi, cells, n_cells))
    edges, vocab = {}, set()
    if vocab_extra:
        vocab.update(vocab_extra)
    for pi, cells, n_cells in raw:
        e = edges.setdefault(pi, {})
        for ci, lines in enumerate(cells):
            for line in lines:
                e[ci] = max(e.get(ci, 0), line["x1"])
            if len(lines) == 1:
                vocab.update(w.upper() for w in lines[0]["t"].split())
    rows = []
    for pi, cells, n_cells in raw:
        vals = [join_lines(lines, edges[pi][ci], vocab) for ci, lines in enumerate(cells)]
        if n_cells >= 10:
            code, title, ctype, credits, class_id, room, slot, erp, faculty, school = vals[:10]
        else:
            code, title, credits, class_id, slot, erp, faculty, school = vals[:8]
        rows.append({
            "code": code, "title": title, "credits": credits, "classId": class_id,
            "slot": slot.replace(" ", ""), "erp": erp, "faculty": faculty, "school": school,
        })
    return rows


def rating_names(f, var):
    """Teacher names (upper case, dots dropped) from one ratings file, with their erp when it has one."""
    p = ROOT / f
    if not p.exists():
        return []
    s = p.read_text()
    data = json.loads(s[s.index("{", s.index(var)):s.rindex("}") + 1])
    fields = data["fields"]
    clean = lambda n: re.sub(r"\s+", " ", str(n).upper().replace(".", " ")).strip()
    rows = [dict(zip(fields, r)) for r in data["profs"]]
    return [(clean(r["name"]), str(r.get("erp") or "")) for r in rows if r.get("name")]


def fix_names(rows):
    """'DOMINIC SAVIOM' -> 'DOMINIC SAVIO M'. The PDF's word wrap eats or adds spaces; vitfac and VITRATE
    have their own wrap damage, so a spelling is only taken when both sites agree on it (same letters)."""
    vitfac = {erp: n for n, erp in rating_names("data/ratings-vitfac.js", "FFCS_RATINGS_VITFAC") if erp}
    vitrate = {n for n, _ in rating_names("data/ratings.js", "FFCS_RATINGS")}
    letters = lambda n: re.sub(r"[^A-Z]", "", n.upper())
    fixed = 0
    for r in rows:
        good = vitfac.get(r["erp"])
        if good and good != r["faculty"] and good in vitrate and letters(good) == letters(r["faculty"]):
            r["faculty"] = good
            fixed += 1
    return fixed


def parse_programme(xlsx_path):
    wb = openpyxl.load_workbook(xlsx_path, data_only=True)
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    header = None
    header_idx = -1
    for i, r in enumerate(rows):
        cells = [str(c).strip().lower() if c is not None else "" for c in r]
        if any("course code" in c for c in cells):
            header = cells
            header_idx = i
            break
    if not header:
        raise ValueError("Could not find header row with course code")

    def col_idx(*names, exact=False):
        for n in names:
            for idx, h in enumerate(header):
                if (h == n) if exact else (n in h):
                    return idx
        return None

    code_i = col_idx("course code")
    title_i = col_idx("course title")
    type_i = col_idx("course type")
    slot_i = col_idx("slot", exact=True) or col_idx("slot")
    theory_i = col_idx("theoryslot", "theory slot")
    lab_i = col_idx("lab slot", "labslot")
    erp_i = col_idx("erp id", "erp")
    fac_i = col_idx("employee name", "faculty")
    l_i, t_i, p_i, j_i, c_i = [col_idx(k, exact=True) for k in ("l", "t", "p", "j", "c")]

    # Dual-column format: theoryslot + lab slot
    if theory_i is not None and lab_i is not None:
        courses = {}
        for r in rows[header_idx + 1:]:
            cells = [str(c).strip() if c is not None else "" for c in r]
            if not cells[code_i]:
                continue
            code = cells[code_i]
            c = courses.setdefault(code, {
                "code": code,
                "title": cells[title_i],
                "ltpjc": [cells[k] if k is not None else "0" for k in (l_i, t_i, p_i, j_i, c_i)],
                "pairs": [],
            })
            pair = [cells[theory_i].replace(" ", ""), cells[lab_i].replace(" ", "")]
            if pair[0] and pair not in c["pairs"]:
                c["pairs"].append(pair)
        return {"programme": Path(xlsx_path).stem.split("_")[0], "sheet": ws.title, "courses": list(courses.values())}

    # Block format: ETH / ELA / TH / SS
    by_course = {}
    for r in rows[header_idx + 1:]:
        cells = [str(c).strip() if c is not None else "" for c in r]
        if not cells[code_i]:
            continue
        code = cells[code_i]
        title = cells[title_i]
        ctype = cells[type_i].upper() if type_i is not None else ""
        slot = cells[slot_i].replace(" ", "") if slot_i is not None else ""
        erp = cells[erp_i] if erp_i is not None else ""
        fac = cells[fac_i] if fac_i is not None else ""
        ltpjc_vals = [int(cells[idx]) if idx is not None and cells[idx].isdigit() else 0 for idx in (l_i, t_i, p_i, j_i, c_i)]

        c = by_course.setdefault(code, {
            "code": code,
            "title": title,
            "eth": [],
            "ela": [],
            "th": [],
            "ltpjc_by_type": {},
        })
        if ctype not in c["ltpjc_by_type"]:
            c["ltpjc_by_type"][ctype] = ltpjc_vals
        row_obj = {"slot": slot, "erp": erp, "fac": fac}
        if ctype == "ETH":
            c["eth"].append(row_obj)
        elif ctype == "ELA":
            c["ela"].append(row_obj)
        else:
            c["th"].append(row_obj)

    courses = []
    for code, c in by_course.items():
        if "ETH" in c["ltpjc_by_type"] and "ELA" in c["ltpjc_by_type"]:
            combined = [str(a + b) for a, b in zip(c["ltpjc_by_type"]["ETH"], c["ltpjc_by_type"]["ELA"])]
        elif c["ltpjc_by_type"]:
            first_type = next(iter(c["ltpjc_by_type"]))
            combined = [str(x) for x in c["ltpjc_by_type"][first_type]]
        else:
            combined = ["0", "0", "0", "0", "0"]

        pairs = []
        if c["eth"] and c["ela"]:
            ela_by_erp = {}
            for row in c["ela"]:
                ela_by_erp.setdefault(row["erp"] or row["fac"], []).append(row["slot"])
            ela_ptrs = {k: 0 for k in ela_by_erp}
            for row in c["eth"]:
                k = row["erp"] or row["fac"]
                ela_slots = ela_by_erp.get(k, [])
                ptr = ela_ptrs.get(k, 0)
                ela_slot = ela_slots[ptr] if ptr < len(ela_slots) else ""
                ela_ptrs[k] = ptr + 1
                pair = [row["slot"], ela_slot]
                if pair not in pairs:
                    pairs.append(pair)
        else:
            all_th = c["th"] or c["eth"] or c["ela"]
            for row in all_th:
                pair = [row["slot"], ""]
                if pair not in pairs and pair[0]:
                    pairs.append(pair)

        # Every class the sheet lists (theory "T", lab "L"): VTOP shows a programme only these sections.
        classes = []
        for kind, group in (("T", c["eth"] + c["th"]), ("L", c["ela"])):
            for row in group:
                item = [kind, row["slot"], row["erp"]]
                if row["slot"] and item not in classes:
                    classes.append(item)
        courses.append({
            "code": code,
            "title": c["title"],
            "ltpjc": combined,
            "pairs": pairs,
            "classes": classes,
        })

    return {"programme": Path(xlsx_path).stem.split("_")[0], "sheet": ws.title, "courses": courses}


def main():
    pdf_path, xlsx_path = sys.argv[1], sys.argv[2]
    prog = parse_programme(xlsx_path)
    vocab = set()
    for c in prog["courses"]:
        vocab.update(w.upper() for w in c["title"].split())

    rows = parse_offered(pdf_path, vocab_extra=vocab)
    print(f"{fix_names(rows)} teacher names re-spaced (vitfac and VITRATE agree)")
    titles = {}
    for r in rows:
        titles.setdefault(r["code"], r["title"])
    for c in prog["courses"]:
        if c["code"] in titles and c["title"]:
            titles[c["code"]] = c["title"]

    catalog = {
        "semester": "Winter Semester 2026-27",
        "campus": "chennai" if rows and rows[0]["classId"].startswith("CH") else "unknown",
        "generated": date.today().isoformat(),
        "titles": titles,
        # compact: [code, classId, slot, credits, erp, faculty, school]
        "classes": [[r["code"], r["classId"], r["slot"], r["credits"], r["erp"], r["faculty"], r["school"]] for r in rows],
    }
    (ROOT / "data/catalog.js").write_text(
        "/* Generated by tools/build_data.py from the official Course Offered List. */\n"
        "globalThis.FFCS_CATALOG = " + json.dumps(catalog, separators=(",", ":")) + ";\n")
    (ROOT / "data/programme.js").write_text(
        "/* Generated by tools/build_data.py from the programme sheet. */\n"
        "globalThis.FFCS_PROGRAMME = " + json.dumps(prog, indent=1) + ";\n")
    print(f"{len(rows)} classes, {len(titles)} courses; programme {prog['programme']}: {len(prog['courses'])} courses")


if __name__ == "__main__":
    main()
