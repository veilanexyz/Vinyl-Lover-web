# velvet rot — a vinyl diary

A personal, **shared** vinyl collection: each album with its own story and photos,
plus a separate **setup** page for gear. Dark-goth look with neon emo accents.

Everyone can browse the collection; **only the owner** can edit, after logging in
with an admin password. All data lives on the server, so the site looks the same
for every visitor on every device.

## Structure

```
build_static.py  builds the public read-only site into docs/
docs/            generated public site (commit this)
frontend/        site source (no build step)
  index.html     shell, header, fonts
  styles.css     theme (colors in :root at the top)
  api.js         talks to the backend
  app.js         routing, rendering, in-browser editor
backend/         FastAPI + SQLite service
  main.py        API + serves the frontend + images
  requirements.txt
  .env.example   -> copy to .env and set ADMIN_PASSWORD
  velvet_rot.db  SQLite data (created on first run; back this up)
```

## Run locally

**Docker (one command):**

```bash
printf 'ADMIN_PASSWORD=your-local-password\n' > backend/.env
docker compose up -d --build
```

**Or with a venv:**

```bash
cd backend
python3 -m venv .venv && ./.venv/bin/pip install -r requirements.txt
printf 'ADMIN_PASSWORD=your-local-password\n' > .env
./.venv/bin/uvicorn main:app --port 8139
```

Either way, open http://localhost:8139 — the backend serves the site and the API
together. Click **edit** and log in with the password from `.env` to add records.
With Docker the SQLite data lives in the `velvet_data` volume (survives rebuilds);
`docker compose logs -f` to tail, `docker compose down` to stop.

## Publishing (public, read-only)

The public site has **no login and no admin panel**. You edit locally, then
publish a static snapshot:

1. Run the local editor (above), log in, add records, photos and stories.
2. Build the static site from your local database:

   ```bash
   python3 build_static.py
   ```

   This writes `docs/` — plain HTML/CSS/JS + `data/*.json` + `images/`.
3. Commit and push `docs/`. GitHub Pages (Settings → Pages → *Deploy from a
   branch* → `main` / `/docs`) serves it. Netlify / Cloudflare Pages work too
   (publish directory `docs`, no build command).

The database (`backend/velvet_rot.db`) and `.env` are git-ignored — back the
database up yourself (copy the file, or ☰ `archive` → `export backup`).

## Features

- **Discogs auto-fill:** in the add-record modal, paste a Discogs release URL or ID
  and hit *fetch* — it pulls artist, year, label, catalog №, format, tags and the
  cover art. Works without a token (low rate limit); set `DISCOGS_TOKEN` in `.env`
  for higher limits (free token at discogs.com/settings/developers).
- **Collection fields:** besides title/artist/year/tags/story/photos, each record has
  label, catalog №, format, vinyl colour, condition, acquired, a 0–5 star rating, and
  a **now spinning** flag (shows a badge on the cover).

## Editing & backups

- **Edit:** log in (top-right `edit`, or ☰ `archive` → `log in`) with the admin
  password, then use the `+ add` tiles and the ✎ pencils.
- **Backup:** ☰ `archive` → `export backup` downloads a JSON with everything
  (including photos). `import backup` restores it. Or just copy `velvet_rot.db`.

Palette lives in the `:root` block at the top of `frontend/styles.css`
(`--acid`, `--violet`, `--blood`, `--bg*`).
