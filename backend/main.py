"""
velvet rot — backend
====================
A tiny FastAPI + SQLite service for a shared vinyl collection.

- Reads (albums, setup, images) are PUBLIC — everyone sees the collection.
- Writes require the admin token, obtained by POST /api/login with the
  ADMIN_PASSWORD (set in backend/.env).

Data model (SQLite, single file — back it up by copying it):
  albums(id, title, artist, year, tags, story, cover, photos, created_at, position)
  gear(id, name, category, note, photo, position)
  images(id, mime, data BLOB, created_at)      -- covers + personal photos
  kv(key, value)                               -- setup intro, seed flag
  sessions(token, created_at)                  -- active admin logins
"""
import base64
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
import urllib.request
from contextlib import closing
from pathlib import Path
from typing import List, Optional, Union

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, HTTPException, Response, UploadFile
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE = Path(__file__).resolve().parent
load_dotenv(BASE / ".env")

ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
DB_PATH = BASE / os.environ.get("VR_DB", "velvet_rot.db")
FRONTEND_DIR = (BASE / os.environ.get("VR_FRONTEND", "../frontend")).resolve()
MAX_IMAGE_BYTES = int(os.environ.get("VR_MAX_IMAGE_MB", "12")) * 1024 * 1024

# Discogs auto-fill. Token is OPTIONAL (higher rate limit if set); a User-Agent
# is required by Discogs either way.
DISCOGS_TOKEN = os.environ.get("DISCOGS_TOKEN", "")
DISCOGS_UA = os.environ.get("DISCOGS_UA", "VelvetRot/1.0 +https://github.com/velvet-rot")

if not ADMIN_PASSWORD:
    # Never run public without a password; fall back only for local dev.
    ADMIN_PASSWORD = "devpass"
    print("\n\033[93m[velvet-rot] WARNING: ADMIN_PASSWORD not set — using 'devpass'. "
          "Set it in backend/.env before deploying!\033[0m\n")


# ---------- database ----------
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    with closing(db()) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS albums (
                id TEXT PRIMARY KEY, title TEXT, artist TEXT, year TEXT,
                tags TEXT, story TEXT, cover TEXT, photos TEXT,
                created_at INTEGER, position INTEGER
            );
            CREATE TABLE IF NOT EXISTS gear (
                id TEXT PRIMARY KEY, name TEXT, category TEXT, note TEXT,
                photo TEXT, position INTEGER
            );
            CREATE TABLE IF NOT EXISTS images (
                id TEXT PRIMARY KEY, mime TEXT, data BLOB, created_at INTEGER
            );
            CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, created_at INTEGER);
            """
        )
        _migrate(conn)
        conn.commit()
        _seed_if_empty(conn)


# extra album columns added over time; ALTER keeps existing rows intact
ALBUM_EXTRA_COLUMNS = {
    "label": "TEXT", "catalog_no": "TEXT", "format": "TEXT", "vinyl_color": "TEXT",
    "condition": "TEXT", "acquired": "TEXT", "rating": "INTEGER", "now_spinning": "INTEGER",
    "tracks": "TEXT",
}


def _migrate(conn):
    existing = {r["name"] for r in conn.execute("PRAGMA table_info(albums)")}
    for name, decl in ALBUM_EXTRA_COLUMNS.items():
        if name not in existing:
            conn.execute(f"ALTER TABLE albums ADD COLUMN {name} {decl}")
    conn.execute("INSERT INTO kv (key,value) VALUES ('schema_version','2')"
                 " ON CONFLICT(key) DO UPDATE SET value=excluded.value")


def _seed_if_empty(conn):
    seeded = conn.execute("SELECT value FROM kv WHERE key='seeded'").fetchone()
    if seeded:
        return
    now = int(time.time() * 1000)
    demo_albums = [
        ("id_seed1", "Disintegration", "The Cure", "1989",
         json.dumps(["goth", "first press", "blue vinyl"]),
         "The one that started the whole shelf. I found this at a tiny shop where the "
         "owner had a parrot that screamed along to 'Lullaby'.\n\nIt rained the whole walk "
         "home and I kept it tucked under my coat like a stray animal.",
         None, "[]", now, 0),
        ("id_seed2", "Cowboy Bebop OST", "Seatbelts", "1998",
         json.dumps(["jazz", "ost", "yellow"]),
         "Birthday gift from someone who knew me better than I knew myself at the time.\n\n"
         "Replace this with your own story — log in, flip on edit, then the pencil.",
         None, "[]", now - 1, 1),
    ]
    conn.executemany(
        "INSERT INTO albums (id,title,artist,year,tags,story,cover,photos,created_at,position)"
        " VALUES (?,?,?,?,?,?,?,?,?,?)", demo_albums)
    conn.execute("INSERT INTO kv (key,value) VALUES ('setup_intro',?)",
                 ("Where it all gets played. Nothing audiophile-precious — just gear I love "
                  "and the corner of the room it lives in. I update this whenever something changes.",))
    conn.executemany(
        "INSERT INTO gear (id,name,category,note,photo,position) VALUES (?,?,?,?,?,?)",
        [("id_g1", "Technics SL-1200", "turntable",
          "The workhorse. Heavy as a tombstone, will outlive me.", None, 0),
         ("id_g2", "the listening corner", "the space",
          "Candles, a bad posture chair, and a cat who hates the spin-up sound.", None, 1)])
    conn.execute("INSERT INTO kv (key,value) VALUES ('seeded','1')")
    conn.commit()


def collect_referenced_images(conn) -> set:
    ids = set()
    for row in conn.execute("SELECT cover, photos FROM albums"):
        if row["cover"]:
            ids.add(row["cover"])
        ids.update(json.loads(row["photos"] or "[]"))
    for row in conn.execute("SELECT photo FROM gear"):
        if row["photo"]:
            ids.add(row["photo"])
    return ids


def gc_images(conn):
    """Delete image blobs no longer referenced by any album or gear item."""
    referenced = collect_referenced_images(conn)
    all_ids = [r["id"] for r in conn.execute("SELECT id FROM images")]
    for iid in all_ids:
        if iid not in referenced:
            conn.execute("DELETE FROM images WHERE id=?", (iid,))


# ---------- models ----------
class Album(BaseModel):
    id: str
    title: str = ""
    artist: str = ""
    year: Union[str, int, None] = ""
    tags: List[str] = []
    story: str = ""
    cover: Optional[str] = None
    photos: List[str] = []
    createdAt: Optional[int] = None
    # pressing & collection details
    label: str = ""
    catalogNo: str = ""
    format: str = ""
    vinylColor: str = ""
    condition: str = ""
    acquired: str = ""
    rating: Optional[int] = None
    nowSpinning: bool = False
    tracks: List[str] = []


class AlbumsPayload(BaseModel):
    albums: List[Album]


class Gear(BaseModel):
    id: str
    name: str = ""
    category: str = ""
    note: str = ""
    photo: Optional[str] = None


class SetupPayload(BaseModel):
    intro: str = ""
    items: List[Gear] = []


class LoginPayload(BaseModel):
    password: str


class ImportPayload(BaseModel):
    app: str
    version: Optional[int] = 1
    albums: List[Album] = []
    setup: SetupPayload = Field(default_factory=SetupPayload)
    images: dict = {}


# ---------- auth ----------
bearer = HTTPBearer(auto_error=False)


def require_admin(cred: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
    if not cred or not cred.credentials:
        raise HTTPException(status_code=401, detail="login required")
    with closing(db()) as conn:
        row = conn.execute("SELECT 1 FROM sessions WHERE token=?", (cred.credentials,)).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail="invalid or expired session")
    return True


# ---------- app ----------
app = FastAPI(title="velvet rot")


@app.on_event("startup")
def _startup():
    init_db()


@app.get("/api/health")
def health():
    return {"ok": True}


# --- auth routes ---
@app.post("/api/login")
def login(payload: LoginPayload):
    if not hmac.compare_digest(payload.password, ADMIN_PASSWORD):
        raise HTTPException(status_code=401, detail="wrong password")
    token = secrets.token_urlsafe(32)
    with closing(db()) as conn:
        conn.execute("INSERT INTO sessions (token, created_at) VALUES (?,?)",
                     (token, int(time.time())))
        conn.commit()
    return {"token": token}


@app.post("/api/logout")
def logout(cred: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
    if cred and cred.credentials:
        with closing(db()) as conn:
            conn.execute("DELETE FROM sessions WHERE token=?", (cred.credentials,))
            conn.commit()
    return {"ok": True}


@app.get("/api/me")
def me(_: bool = Depends(require_admin)):
    return {"admin": True}


# --- albums ---
def _album_row_to_dict(r) -> dict:
    keys = r.keys()
    g = lambda k: (r[k] if k in keys else None)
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


_ALBUM_INSERT_SQL = (
    "INSERT INTO albums (id,title,artist,year,tags,story,cover,photos,created_at,position,"
    "label,catalog_no,format,vinyl_color,condition,acquired,rating,now_spinning,tracks)"
    " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
)


def _album_insert_values(a: "Album", position: int) -> tuple:
    return (
        a.id, a.title, a.artist, "" if a.year is None else str(a.year),
        json.dumps(a.tags), a.story, a.cover, json.dumps(a.photos),
        a.createdAt or int(time.time() * 1000), position,
        a.label, a.catalogNo, a.format, a.vinylColor, a.condition, a.acquired,
        a.rating, 1 if a.nowSpinning else 0, json.dumps(a.tracks, ensure_ascii=False),
    )


@app.get("/api/albums")
def get_albums():
    with closing(db()) as conn:
        rows = conn.execute("SELECT * FROM albums ORDER BY position ASC").fetchall()
    return [_album_row_to_dict(r) for r in rows]


@app.put("/api/albums")
def put_albums(payload: AlbumsPayload, _: bool = Depends(require_admin)):
    with closing(db()) as conn:
        conn.execute("DELETE FROM albums")
        for i, a in enumerate(payload.albums):
            conn.execute(_ALBUM_INSERT_SQL, _album_insert_values(a, i))
        gc_images(conn)
        conn.commit()
    return {"ok": True, "count": len(payload.albums)}


@app.get("/api/albums/brief")
def get_albums_brief():
    """Lightweight list for hardware devices (ESP32): id/title/artist/nowSpinning only."""
    with closing(db()) as conn:
        rows = conn.execute(
            "SELECT id, title, artist, now_spinning FROM albums ORDER BY position ASC").fetchall()
    return [{"id": r["id"], "title": r["title"] or "", "artist": r["artist"] or "",
             "nowSpinning": bool(r["now_spinning"])} for r in rows]


@app.post("/api/albums/{album_id}/now-spinning")
def toggle_now_spinning(album_id: str, _: bool = Depends(require_admin)):
    """Exclusively mark one album as 'now spinning' (or clear it if already on).
    Used by the physical selector device; also handy from the web UI."""
    with closing(db()) as conn:
        row = conn.execute("SELECT now_spinning FROM albums WHERE id=?", (album_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="no such album")
        turning_on = not bool(row["now_spinning"])
        conn.execute("UPDATE albums SET now_spinning=0")  # only one spins at a time
        if turning_on:
            conn.execute("UPDATE albums SET now_spinning=1 WHERE id=?", (album_id,))
        conn.commit()
    return {"id": album_id, "nowSpinning": turning_on}


# --- setup ---
@app.get("/api/setup")
def get_setup():
    with closing(db()) as conn:
        intro_row = conn.execute("SELECT value FROM kv WHERE key='setup_intro'").fetchone()
        gear = conn.execute("SELECT * FROM gear ORDER BY position ASC").fetchall()
    return {
        "intro": intro_row["value"] if intro_row else "",
        "items": [{"id": g["id"], "name": g["name"] or "", "category": g["category"] or "",
                   "note": g["note"] or "", "photo": g["photo"]} for g in gear],
    }


@app.put("/api/setup")
def put_setup(payload: SetupPayload, _: bool = Depends(require_admin)):
    with closing(db()) as conn:
        conn.execute("INSERT INTO kv (key,value) VALUES ('setup_intro',?)"
                     " ON CONFLICT(key) DO UPDATE SET value=excluded.value", (payload.intro,))
        conn.execute("DELETE FROM gear")
        for i, g in enumerate(payload.items):
            conn.execute("INSERT INTO gear (id,name,category,note,photo,position) VALUES (?,?,?,?,?,?)",
                         (g.id, g.name, g.category, g.note, g.photo, i))
        gc_images(conn)
        conn.commit()
    return {"ok": True}


# --- images ---
@app.get("/api/images/{image_id}")
def get_image(image_id: str):
    with closing(db()) as conn:
        row = conn.execute("SELECT mime, data FROM images WHERE id=?", (image_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="not found")
    return Response(content=row["data"], media_type=row["mime"] or "application/octet-stream",
                    headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.post("/api/images")
async def upload_image(file: UploadFile = File(...), _: bool = Depends(require_admin)):
    data = await file.read()
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="image too large")
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(status_code=400, detail="not an image")
    image_id = "img_" + secrets.token_urlsafe(12)
    with closing(db()) as conn:
        conn.execute("INSERT INTO images (id,mime,data,created_at) VALUES (?,?,?,?)",
                     (image_id, file.content_type, data, int(time.time())))
        conn.commit()
    return {"id": image_id, "mime": file.content_type}


# --- backup ---
@app.get("/api/export")
def export_all(_: bool = Depends(require_admin)):
    with closing(db()) as conn:
        albums = [_album_row_to_dict(r) for r in
                  conn.execute("SELECT * FROM albums ORDER BY position ASC")]
        intro_row = conn.execute("SELECT value FROM kv WHERE key='setup_intro'").fetchone()
        gear = [{"id": g["id"], "name": g["name"] or "", "category": g["category"] or "",
                 "note": g["note"] or "", "photo": g["photo"]}
                for g in conn.execute("SELECT * FROM gear ORDER BY position ASC")]
        images = {}
        for r in conn.execute("SELECT id, mime, data FROM images"):
            b64 = base64.b64encode(r["data"]).decode("ascii")
            images[r["id"]] = f"data:{r['mime'] or 'image/png'};base64,{b64}"
    return {"app": "velvet-rot", "version": 1, "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "albums": albums, "setup": {"intro": intro_row["value"] if intro_row else "", "items": gear},
            "images": images}


@app.post("/api/import")
def import_all(payload: ImportPayload, _: bool = Depends(require_admin)):
    if payload.app != "velvet-rot":
        raise HTTPException(status_code=400, detail="not a velvet-rot backup")
    with closing(db()) as conn:
        conn.execute("DELETE FROM images")
        for iid, dataurl in payload.images.items():
            mime, b64 = "image/png", dataurl
            if dataurl.startswith("data:"):
                head, b64 = dataurl.split(",", 1)
                mime = head[5:].split(";")[0] or "image/png"
            conn.execute("INSERT INTO images (id,mime,data,created_at) VALUES (?,?,?,?)",
                         (iid, mime, base64.b64decode(b64), int(time.time())))
        conn.execute("DELETE FROM albums")
        for i, a in enumerate(payload.albums):
            conn.execute(_ALBUM_INSERT_SQL, _album_insert_values(a, i))
        conn.execute("INSERT INTO kv (key,value) VALUES ('setup_intro',?)"
                     " ON CONFLICT(key) DO UPDATE SET value=excluded.value", (payload.setup.intro,))
        conn.execute("DELETE FROM gear")
        for i, g in enumerate(payload.setup.items):
            conn.execute("INSERT INTO gear (id,name,category,note,photo,position) VALUES (?,?,?,?,?,?)",
                         (g.id, g.name, g.category, g.note, g.photo, i))
        gc_images(conn)
        conn.commit()
    return {"ok": True, "albums": len(payload.albums), "images": len(payload.images)}


# --- discogs auto-fill (admin only) ---
def _discogs_get(path: str) -> dict:
    headers = {"User-Agent": DISCOGS_UA}
    if DISCOGS_TOKEN:
        headers["Authorization"] = f"Discogs token={DISCOGS_TOKEN}"
    req = urllib.request.Request("https://api.discogs.com" + path, headers=headers)
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8"))


def _discogs_bytes(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": DISCOGS_UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read(), r.headers.get("Content-Type", "image/jpeg")


def _clean_name(s: Optional[str]) -> str:
    # Discogs disambiguates duplicate names with a trailing " (2)"
    return re.sub(r"\s*\(\d+\)\s*$", "", (s or "").strip())


def _parse_discogs_ref(ref: str):
    ref = (ref or "").strip()
    if ref.isdigit():
        return "release", ref
    m = re.search(r"/(release|master)s?/(\d+)", ref)
    if m:
        return ("master" if m.group(1) == "master" else "release"), m.group(2)
    m = re.search(r"\[?([rm])(\d+)\]?", ref)
    if m:
        return ("master" if m.group(1) == "m" else "release"), m.group(2)
    raise HTTPException(status_code=400, detail="couldn't find a Discogs release id in that")


@app.get("/api/discogs")
def discogs_lookup(ref: str, _: bool = Depends(require_admin)):
    kind, rid = _parse_discogs_ref(ref)
    try:
        if kind == "master":
            rid = str(_discogs_get(f"/masters/{rid}").get("main_release") or rid)
        d = _discogs_get(f"/releases/{rid}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Discogs request failed: {e}")

    artist = ", ".join(_clean_name(a.get("name")) for a in d.get("artists", [])) or ""
    labels = d.get("labels", [])
    label = _clean_name(labels[0].get("name")) if labels else ""
    catno = labels[0].get("catno", "") if labels else ""
    fmt, color = "", ""
    fmts = d.get("formats", [])
    if fmts:
        f0 = fmts[0]
        fmt = ", ".join(p for p in [f0.get("name", "")] + (f0.get("descriptions") or []) if p)
        color = f0.get("text", "") or ""
    tags: List[str] = []
    for t in (d.get("genres") or []) + (d.get("styles") or []):
        if t and t.lower() not in {x.lower() for x in tags}:
            tags.append(t)

    cover_id = None
    imgs = d.get("images") or []
    primary = next((i for i in imgs if i.get("type") == "primary"), imgs[0] if imgs else None)
    if primary and primary.get("uri"):
        try:
            data, ctype = _discogs_bytes(primary["uri"])
            if 0 < len(data) <= MAX_IMAGE_BYTES:
                cover_id = "img_" + secrets.token_urlsafe(12)
                with closing(db()) as conn:
                    conn.execute("INSERT INTO images (id,mime,data,created_at) VALUES (?,?,?,?)",
                                 (cover_id, ctype, data, int(time.time())))
                    conn.commit()
        except Exception:
            pass  # metadata is still useful without the cover

    return {
        "title": d.get("title", ""), "artist": artist, "year": str(d.get("year") or ""),
        "label": label, "catalogNo": catno, "format": fmt, "vinylColor": color,
        "tags": tags, "cover": cover_id, "discogsId": rid, "sourceUrl": d.get("uri", ""),
    }


# --- static frontend (must be mounted LAST so /api/* wins) ---
if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="static")
