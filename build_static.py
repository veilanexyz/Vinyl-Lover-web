"""
build_static.py — turn the local database into a read-only static site.

    python3 build_static.py

Reads backend/velvet_rot.db and writes docs/:
  docs/index.html, styles.css, api.js, app.js   (copied from frontend/, edit UI disabled)
  docs/data/albums.json, docs/data/setup.json   (your content)
  docs/images/<id>.<ext>                         (covers + photos)

docs/ has no login, no edit buttons and no API — just files.
Host it on GitHub Pages (Settings -> Pages -> main /docs), Netlify or Cloudflare Pages.
"""
import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DB = ROOT / "backend" / os.environ.get("VR_DB", "velvet_rot.db")
SRC = ROOT / "frontend"
OUT = ROOT / "docs"

EXT = {"image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp",
       "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg"}


def album_dict(r) -> dict:
    # same shape as GET /api/albums in backend/main.py
    k = r.keys()
    g = lambda c: r[c] if c in k else None
    return {
        "id": r["id"], "title": r["title"] or "", "artist": r["artist"] or "",
        "year": r["year"] or "", "tags": json.loads(r["tags"] or "[]"),
        "story": r["story"] or "", "cover": r["cover"],
        "photos": json.loads(r["photos"] or "[]"), "createdAt": r["created_at"],
        "label": g("label") or "", "catalogNo": g("catalog_no") or "",
        "format": g("format") or "", "vinylColor": g("vinyl_color") or "",
        "condition": g("condition") or "", "acquired": g("acquired") or "",
        "rating": g("rating"), "nowSpinning": bool(g("now_spinning")),
        "tracks": json.loads(g("tracks") or "[]"),
    }


def main():
    if not DB.exists():
        sys.exit(f"no database at {DB} — run the local editor first")

    shutil.rmtree(OUT, ignore_errors=True)
    (OUT / "data").mkdir(parents=True, exist_ok=True)
    (OUT / "images").mkdir(exist_ok=True)

    for name in ("styles.css", "api.js", "app.js"):
        shutil.copy2(SRC / name, OUT / name)
    html = (SRC / "index.html").read_text(encoding="utf-8")
    html = html.replace('<script src="api.js"></script>',
                        '<script>window.VR_STATIC = true;</script>\n  <script src="api.js"></script>', 1)
    (OUT / "index.html").write_text(html, encoding="utf-8")
    (OUT / ".nojekyll").write_text("")

    conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row

    # images -> files; remember id -> filename
    names = {}
    for r in conn.execute("SELECT id, mime, data FROM images"):
        fname = f"{r['id']}.{EXT.get((r['mime'] or '').lower(), 'jpg')}"
        (OUT / "images" / fname).write_bytes(r["data"])
        names[r["id"]] = fname
    img = lambda i: names.get(i) if i else None

    albums = []
    for r in conn.execute("SELECT * FROM albums ORDER BY position ASC"):
        a = album_dict(r)
        a["cover"] = img(a["cover"])
        a["photos"] = [p for p in (img(x) for x in a["photos"]) if p]
        albums.append(a)

    intro = conn.execute("SELECT value FROM kv WHERE key='setup_intro'").fetchone()
    setup = {
        "intro": intro["value"] if intro else "",
        "items": [{"id": g["id"], "name": g["name"] or "", "category": g["category"] or "",
                   "note": g["note"] or "", "photo": img(g["photo"])}
                  for g in conn.execute("SELECT * FROM gear ORDER BY position ASC")],
    }
    conn.close()

    dump = lambda p, d: (OUT / "data" / p).write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
    dump("albums.json", albums)
    dump("setup.json", setup)
    print(f"built docs/: {len(albums)} records, {len(setup['items'])} gear, {len(names)} images")


if __name__ == "__main__":
    main()
