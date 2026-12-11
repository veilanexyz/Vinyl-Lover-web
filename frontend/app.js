/* ============================================================
   app.js — velvet rot (server-backed)
   Reads are public. Editing requires logging in with the admin
   password; the token is kept in localStorage and sent on writes.
   ============================================================ */
(() => {
  "use strict";

  // ---------- state ----------
  let albums = [];
  let setup = { intro: "", items: [] };
  let isAdmin = false;                                  // logged in as owner?
  let editing = false;                                  // edit mode on (admins only)

  const view = document.getElementById("view");
  const modalHost = document.getElementById("modalHost");
  let pendingUrls = [];                                 // temp object URLs to revoke on modal close

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => "id_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const imgUrl = (id) => API.imageUrl(id);

  function clickable(el, fn) {
    el.addEventListener("click", fn);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
    });
  }

  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.appendChild(t);
    requestAnimationFrame(() => t.classList.add("show"));
    setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 350); }, 2600);
  }

  // ---------- persistence (server) ----------
  async function load() {
    try {
      [albums, setup] = await Promise.all([API.getAlbums(), API.getSetup()]);
    } catch (e) {
      albums = albums || [];
      setup = setup || { intro: "", items: [] };
      toast("couldn't reach the server");
      console.error(e);
    }
  }

  // returns true on success; on auth failure, drops to logged-out and prompts login
  async function persist(kind) {
    try {
      if (kind === "albums") await API.saveAlbums(albums);
      else await API.saveSetup(setup);
      return true;
    } catch (e) {
      if (e.code === 401) {
        isAdmin = false; setEditing(false); refreshChrome();
        toast("session expired — log in again");
        openLoginModal();
      } else {
        toast("couldn't save — is the server up?");
        console.error(e);
      }
      return false;
    }
  }
  const saveAlbums = () => persist("albums");
  const saveSetup = () => persist("setup");

  // ---------- routing ----------
  function route() {
    const hash = location.hash || "#/collection";
    const parts = hash.replace(/^#\//, "").split("/");
    closeAnyOverlay();
    if (parts[0] === "album" && parts[1]) renderAlbum(parts[1]);
    else if (parts[0] === "setup") renderSetup();
    else renderCollection();
    $$(".nav a").forEach((a) => {
      const k = a.dataset.nav;
      a.classList.toggle("active", (k === "setup" && parts[0] === "setup") ||
        (k === "collection" && parts[0] !== "setup"));
    });
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
  }

  // ---------- views ----------
  // ---------- vinyl colour ----------
  // Turns free text like "red", "синий", "red/black splatter", "#ff66aa marble",
  // "clear", "picture disc" into a background for the disc that slides out of the sleeve.
  const VINYL_COLORS = {
    black: "#111114", "чёрный": "#111114", "черный": "#111114",
    red: "#c0182b", "красный": "#c0182b", burgundy: "#6d0f1f", "бордовый": "#6d0f1f",
    blood: "#8a0f1c", oxblood: "#5a0d16",
    orange: "#f07a1a", "оранжевый": "#f07a1a",
    yellow: "#f2c230", "жёлтый": "#f2c230", "желтый": "#f2c230",
    gold: "#d4a73a", "золотой": "#d4a73a", "золотистый": "#d4a73a",
    cream: "#efe3c4", "кремовый": "#efe3c4", bone: "#e8dfcc",
    green: "#1f9d55", "зелёный": "#1f9d55", "зеленый": "#1f9d55",
    lime: "#b6f23a", "салатовый": "#b6f23a", mint: "#9fe8c8", "мятный": "#9fe8c8",
    teal: "#139a9a", turquoise: "#21c7b8", "бирюзовый": "#21c7b8",
    blue: "#1d4fd6", "синий": "#1d4fd6", navy: "#14245c",
    "light-blue": "#6cb8ff", "голубой": "#6cb8ff", sky: "#8fcfff",
    purple: "#7b3fd1", violet: "#7b3fd1", "фиолетовый": "#7b3fd1", lilac: "#c3a3ef", "сиреневый": "#c3a3ef",
    "лавандовый": "#b9a6e8", lavender: "#b9a6e8",
    pink: "#ff6fae", "розовый": "#ff6fae", magenta: "#e0218a", "малиновый": "#c2185b",
    white: "#efece6", "белый": "#efece6",
    silver: "#b9bcc4", "серебряный": "#b9bcc4", grey: "#7d7f86", gray: "#7d7f86", "серый": "#7d7f86",
    brown: "#7a4a24", "коричневый": "#7a4a24",
    clear: "rgba(225,235,245,.28)", transparent: "rgba(225,235,245,.28)",
    "прозрачный": "rgba(225,235,245,.28)",
  };
  function vinylBackground(raw, coverId) {
    const txt = String(raw || "").toLowerCase().replace(/ё/g, "ё");
    if (!txt.trim()) return "";
    if (/picture|пикч|пикчер|картин/.test(txt) && coverId) return `center / cover no-repeat url("${imgUrl(coverId)}")`;
    const norm = txt.replace(/light\s+blue|светло[\s-]?голуб\S*/g, "light-blue");
    const cols = [];
    const re = /#[0-9a-f]{3,8}\b|[a-zа-яё-]+/g;
    let m;
    while ((m = re.exec(norm))) {
      const w = m[0];
      if (w[0] === "#") cols.push(w);
      else if (VINYL_COLORS[w]) cols.push(VINYL_COLORS[w]);
      else { const k = Object.keys(VINYL_COLORS).find((n) => n.length > 3 && w.startsWith(n.slice(0, -2))); if (k) cols.push(VINYL_COLORS[k]); }
    }
    if (!cols.length) return "";
    const [a, b = a, c = b] = cols;
    if (/splatter|сплэт|сплат|брызг|клякс/.test(norm)) {
      // fixed pseudo-random spots spread over the whole disc (incl. the edge that peeks out)
      const spots = [[22,30,5],[64,20,3],[78,62,6],[34,76,4],[52,12,2.5],[16,56,3],[86,36,4],[90,74,3],
                     [70,86,4],[82,14,2.5],[44,48,3],[94,52,2.5],[60,70,3],[28,90,2.5],[74,42,2]];
      return spots.map(([x, y, r], i) => `radial-gradient(circle at ${x}% ${y}%, ${i % 2 ? c : b} 0 ${r}%, transparent ${r + 1}%)`).join(", ") + `, ${a}`;
    }
    if (/marble|мрамор|swirl|развод/.test(norm))
      return `conic-gradient(from 20deg, ${a}, ${b} 18%, ${a} 34%, ${c} 52%, ${a} 68%, ${b} 84%, ${a})`;
    if (cols.length === 1) return a;
    // several colours: split the disc (half/half, or thirds)
    const step = 100 / cols.length;
    return `conic-gradient(${cols.map((x, i) => `${x} ${i * step}% ${(i + 1) * step}%`).join(", ")})`;
  }

  function coverMarkup(album) {
    const fb = `<div class="cover-fallback"><span class="ff-disc">&#9210;</span><span>${esc(album.title || "untitled")}</span></div>`;
    const img = album.cover
      ? `<img class="cover" src="${imgUrl(album.cover)}" alt="${esc(album.title)} cover" onerror="this.remove()" />`
      : "";
    const spin = album.nowSpinning ? `<div class="spin-badge" title="now spinning"><span class="spin-dot"></span>now spinning</div>` : "";
    const vbg = vinylBackground(album.vinylColor, album.cover);
    const vinyl = vbg ? `<div class="vinyl tinted" style='--vbg:${vbg.replace(/'/g, "&#39;").replace(/\s+/g, " ")}'></div>` : `<div class="vinyl"></div>`;
    return `<div class="sleeve${vbg ? " has-color" : ""}">${vinyl}${fb}${img}${spin}</div>`;
  }

  const ratingStars = (n) => !n ? "" :
    `<span class="rating" title="${n}/5">${[1, 2, 3, 4, 5].map((i) => `<span class="${i <= n ? "on" : ""}">&#9733;</span>`).join("")}</span>`;

  function renderCollection() {
    const total = albums.length;
    view.innerHTML = `
      <div class="page-head">
        <span class="eyebrow">the shelf &middot; ${total} record${total === 1 ? "" : "s"}</span>
        <h1 class="page-title">the collection</h1>
        <p class="page-intro">Every record here has a story tangled up in it. Click one to read it.</p>
      </div>
      <div class="toolbar">
        <label class="search">
          <span class="ico">&#9906;</span>
          <input id="q" type="text" placeholder="search title, artist, tag…" autocomplete="off" />
        </label>
        <span class="count" id="count"></span>
      </div>
      <div class="grid" id="grid"></div>`;
    const grid = $("#grid");
    const q = $("#q");

    const draw = (filter = "") => {
      const f = filter.trim().toLowerCase();
      const list = albums
        .filter((a) =>
          !f ||
          [a.title, a.artist, (a.tags || []).join(" "), String(a.year || "")]
            .join(" ").toLowerCase().includes(f))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      let html = list.map((a) => `
        <article class="card" data-id="${a.id}">
          ${coverMarkup(a)}
          <div class="card-meta">
            <div class="card-title">${esc(a.title || "untitled")}</div>
            <div class="card-artist">${esc(a.artist || "unknown artist")}</div>
            <div class="card-year">${a.year ? esc(a.year) : ""}${ratingStars(a.rating)}</div>
            ${(a.tags && a.tags.length) ? `<div class="tags">${a.tags.slice(0, 4).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
          </div>
        </article>`).join("");

      if (editing) html += `<div class="add-card only-edit" id="addAlbum" role="button" tabindex="0"><span class="plus">+</span><span>add record</span></div>`;
      if (!list.length && !editing) html = `<div class="empty"><div class="big">the shelf is bare</div><div>${isAdmin ? "turn on <em>edit</em> mode up top to add your first record." : "nothing here yet — check back soon."}</div></div>`;

      grid.innerHTML = html;
      $("#count").textContent = f ? `${list.length} / ${total}` : "";

      $$(".card", grid).forEach((c) => c.addEventListener("click", () => { location.hash = `#/album/${c.dataset.id}`; }));
      const add = $("#addAlbum"); if (add) clickable(add, () => openAlbumModal());
    };

    q.addEventListener("input", () => draw(q.value));
    draw();
  }

  function renderAlbum(id) {
    const a = albums.find((x) => x.id === id);
    if (!a) { location.hash = "#/collection"; return; }

    view.innerHTML = `
      <a class="back" href="#/collection">&larr; back to the shelf</a>
      <div class="detail">
        <div class="detail-cover">
          ${coverMarkup(a)}
          <div class="meta-line"><span>${esc(a.artist || "—")}</span><span>${a.year ? esc(a.year) : ""}</span></div>
          ${editing ? `<div class="detail-actions only-edit">
            <button class="btn btn-ghost" id="editAlbum">edit</button>
            <button class="btn btn-danger" id="delAlbum">remove</button>
          </div>` : ""}
        </div>
        <div class="detail-body">
          <span class="eyebrow">from the collection</span>
          <h1 class="detail-title">${esc(a.title || "untitled")}</h1>
          <div class="detail-artist">${esc(a.artist || "unknown artist")}</div>
          ${(a.tags && a.tags.length) ? `<div class="tags" style="margin-top:14px">${a.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
          <div class="story-block"><div class="story">${esc(a.story || "no story written yet…")}</div></div>
          ${(() => {
            const specs = [["label", a.label], ["cat №", a.catalogNo], ["format", a.format],
              ["colour", a.vinylColor], ["condition", a.condition], ["acquired", a.acquired]]
              .filter(([, v]) => v);
            if (!specs.length && !a.rating) return "";
            return `<div class="section-label">details</div><dl class="detail-specs">
              ${a.rating ? `<div><dt>rating</dt><dd>${ratingStars(a.rating)}</dd></div>` : ""}
              ${specs.map(([k, v]) => `<div><dt>${k}</dt><dd>${k === "colour" && vinylBackground(v, a.cover) ? `<span class="swatch" style='background:${vinylBackground(v, a.cover).replace(/'/g, "&#39;")}'></span>` : ""}${esc(v)}</dd></div>`).join("")}
            </dl>`;
          })()}
          ${(a.tracks && a.tracks.length) ? `
            <div class="section-label">tracklist · ${a.tracks.length}</div>
            <ol class="tracklist">${a.tracks.map((t) => `<li>${esc(t)}</li>`).join("")}</ol>` : ""}
          ${(a.photos && a.photos.length) ? `
            <div class="section-label">photographs</div>
            <div class="gallery">${a.photos.map((p) => `
              <figure><img src="${imgUrl(p)}" data-full="${p}" alt="photo" onerror="this.closest('figure').remove()" /></figure>`).join("")}</div>` : ""}
        </div>
      </div>`;

    $$(".gallery img").forEach((img) => img.addEventListener("click", () => lightbox(img.dataset.full)));
    const e = $("#editAlbum"); if (e) e.addEventListener("click", () => openAlbumModal(a));
    const d = $("#delAlbum"); if (d) d.addEventListener("click", () => confirmDeleteAlbum(a));
  }

  function renderSetup() {
    view.innerHTML = `
      <div class="page-head">
        <span class="eyebrow">the rig</span>
        <h1 class="page-title">the setup</h1>
        <div class="editable-block">
          <p class="page-intro setup-intro" id="setupIntro">${esc(setup.intro || "describe your setup here…")}</p>
          ${editing ? `<button class="mini only-edit edit-pencil" id="editIntro" title="Edit intro">&#9998;</button>` : ""}
        </div>
      </div>
      <hr class="divider" />
      <div class="setup-grid" id="setupGrid"></div>`;

    const grid = $("#setupGrid");
    let html = (setup.items || []).map((it) => `
      <div class="gear" data-id="${it.id}">
        ${editing ? `<div class="gear-actions only-edit">
          <button class="mini" data-edit="${it.id}" title="Edit">&#9998;</button>
          <button class="mini danger" data-del="${it.id}" title="Remove">&times;</button>
        </div>` : ""}
        ${it.photo
          ? `<div class="ph"><img src="${imgUrl(it.photo)}" data-full="${it.photo}" alt="${esc(it.name)}" onerror="this.closest('.ph').classList.add('empty-ph')" /></div>`
          : `<div class="ph empty-ph">no photo yet</div>`}
        <div class="body">
          <div class="cat">${esc(it.category || "gear")}</div>
          <div class="name">${esc(it.name || "untitled")}</div>
          ${it.note ? `<div class="note">${esc(it.note)}</div>` : ""}
        </div>
      </div>`).join("");

    if (editing) html += `<div class="add-card only-edit" id="addGear" role="button" tabindex="0" style="aspect-ratio:auto;min-height:160px"><span class="plus">+</span><span>add gear</span></div>`;
    if (!(setup.items || []).length && !editing) html = `<div class="empty"><div class="big">no gear listed</div><div>${isAdmin ? "turn on <em>edit</em> mode to build out your setup." : "coming soon."}</div></div>`;
    grid.innerHTML = html;

    $$(".gear img[data-full]").forEach((img) => img.addEventListener("click", () => lightbox(img.dataset.full)));
    const ei = $("#editIntro"); if (ei) ei.addEventListener("click", openIntroModal);
    const ag = $("#addGear"); if (ag) clickable(ag, () => openGearModal());
    $$("[data-edit]", grid).forEach((b) => b.addEventListener("click", () => openGearModal((setup.items || []).find((x) => x.id === b.dataset.edit))));
    $$("[data-del]", grid).forEach((b) => b.addEventListener("click", () => confirmDeleteGear((setup.items || []).find((x) => x.id === b.dataset.del))));
  }

  // ---------- lightbox ----------
  function lightbox(id) {
    const url = imgUrl(id);
    if (!url) return;
    const box = document.createElement("div");
    box.className = "lightbox";
    box.innerHTML = `<img src="${url}" alt="" />`;
    box.addEventListener("click", () => box.remove());
    document.body.appendChild(box);
  }

  // ---------- modal infra ----------
  function openModal({ title, body, footer }) {
    pendingUrls = [];
    modalHost.hidden = false;
    modalHost.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head"><h3>${esc(title)}</h3><button class="x" data-close>&times;</button></div>
        <div class="modal-body">${body}</div>
        <div class="modal-foot">${footer}</div>
      </div>`;
    modalHost.addEventListener("click", (e) => { if (e.target === modalHost || e.target.matches("[data-close]")) closeModal(); });
    document.addEventListener("keydown", escClose);
    return modalHost;
  }
  function escClose(e) { if (e.key === "Escape") closeModal(); }
  function closeModal() {
    pendingUrls.forEach((u) => URL.revokeObjectURL(u));
    pendingUrls = [];
    modalHost.hidden = true;
    modalHost.innerHTML = "";
    document.removeEventListener("keydown", escClose);
  }
  function closeAnyOverlay() {
    $(".lightbox") && $(".lightbox").remove();
    const pop = $("#menuPop"); if (pop) pop.hidden = true;
  }

  function wireFiles(zone, input, onPick) {
    zone.addEventListener("click", () => input.click());
    input.addEventListener("change", () => { [...input.files].forEach(onPick); input.value = ""; });
    ["dragover", "dragenter"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove("over"); }));
    zone.addEventListener("drop", (e) => { [...(e.dataTransfer?.files || [])].forEach((f) => { if (f.type.startsWith("image/")) onPick(f); }); });
  }

  // ---------- album add/edit ----------
  function openAlbumModal(album = null) {
    const isEdit = !!album;
    const a = album || {
      title: "", artist: "", year: "", tags: [], story: "", cover: null, photos: [],
      label: "", catalogNo: "", format: "", vinylColor: "", condition: "", acquired: "", tracks: [],
      rating: null, nowSpinning: false,
    };

    let cover = a.cover ? { id: a.cover } : null;
    let coverFile = null;
    let photos = (a.photos || []).map((id) => ({ id }));
    let ratingVal = a.rating || 0;

    openModal({
      title: isEdit ? "edit record" : "add a record",
      body: `
        <div class="field discogs-field">
          <label>import from discogs</label>
          <div class="discogs-row">
            <input id="f-discogs" type="text" placeholder="paste a Discogs release URL or ID" autocomplete="off" />
            <button type="button" class="btn btn-ghost btn-sm" id="discogsBtn">fetch</button>
          </div>
          <div class="hint">auto-fills artist, year, label, format, tags &amp; cover art.</div>
        </div>
        <div class="row">
          <div class="field"><label>title</label><input id="f-title" type="text" value="${esc(a.title)}" placeholder="Disintegration" /></div>
          <div class="field" style="max-width:120px"><label>year</label><input id="f-year" type="text" value="${esc(a.year)}" placeholder="1989" /></div>
        </div>
        <div class="field"><label>artist</label><input id="f-artist" type="text" value="${esc(a.artist)}" placeholder="The Cure" /></div>
        <div class="field"><label>tags <span style="text-transform:none">(comma separated)</span></label><input id="f-tags" type="text" value="${esc((a.tags || []).join(", "))}" placeholder="goth, blue vinyl, first press" /></div>
        <div class="field"><label>cover art</label>
          <div class="drop" id="coverDrop">drop an image or click to choose</div>
          <div id="coverPrev"></div>
        </div>

        <div class="section-divider">pressing &amp; details</div>
        <div class="row">
          <div class="field"><label>label</label><input id="f-label" type="text" value="${esc(a.label)}" placeholder="Fiction Records" /></div>
          <div class="field"><label>catalog №</label><input id="f-catno" type="text" value="${esc(a.catalogNo)}" placeholder="FIXH 14" /></div>
        </div>
        <div class="row">
          <div class="field"><label>format</label><input id="f-format" type="text" value="${esc(a.format)}" placeholder='LP, 12", 33⅓ RPM' /></div>
          <div class="field"><label>vinyl colour</label><input id="f-color" type="text" value="${esc(a.vinylColor)}" placeholder="black, splatter…" /></div>
        </div>
        <div class="row">
          <div class="field" style="max-width:130px"><label>condition</label>
            <input id="f-cond" type="text" list="vr-grades" value="${esc(a.condition)}" placeholder="NM, VG+…" />
            <datalist id="vr-grades"><option>M</option><option>NM</option><option>VG+</option><option>VG</option><option>G+</option><option>G</option><option>F</option><option>P</option></datalist>
          </div>
          <div class="field"><label>rating</label><div class="stars" id="f-stars"></div></div>
          <div class="field" style="max-width:150px"><label>on the turntable</label>
            <label class="toggle"><input type="checkbox" id="f-spin" ${a.nowSpinning ? "checked" : ""} /><span>now spinning</span></label>
          </div>
        </div>
        <div class="field"><label>acquired</label><input id="f-acq" type="text" value="${esc(a.acquired)}" placeholder="where &amp; when you got it, price…" /></div>

        <div class="field"><label>tracklist <span style="text-transform:none">(one song per line)</span></label>
          <textarea id="f-tracks" rows="6" placeholder="Smells Like Teen Spirit&#10;In Bloom&#10;Come as You Are">${esc((a.tracks || []).join("\n"))}</textarea>
        </div>

        <div class="section-divider">story &amp; photos</div>
        <div class="field"><label>your story</label>
          <textarea id="f-story" placeholder="where you found it, who it reminds you of, the night you played it on repeat…">${esc(a.story)}</textarea>
        </div>
        <div class="field"><label>your photos</label>
          <div class="drop" id="photoDrop">drop images or click to add (you can pick several)</div>
          <div class="thumbs" id="photoThumbs"></div>
          <div class="hint">these are your personal shots — the shelf, the inner sleeve, you holding it.</div>
        </div>`,
      footer: `<button class="btn btn-ghost" data-close>cancel</button><button class="btn btn-primary" id="saveAlbum"><span class="b-ico">${isEdit ? "&#10003;" : "&#9210;"}</span>${isEdit ? "save changes" : "add to shelf"}</button>`,
    });

    const coverInput = mkFileInput(false);
    const photoInput = mkFileInput(true);

    function drawCover() {
      const prev = $("#coverPrev");
      let url = null;
      if (coverFile) url = pendingUrl(coverFile);
      else if (cover && cover.id) url = imgUrl(cover.id);
      prev.innerHTML = url ? `<img class="cover-preview" src="${url}" alt="cover preview" />` : "";
    }
    function drawPhotos() {
      const wrap = $("#photoThumbs");
      wrap.innerHTML = photos.map((p, i) => {
        const url = p.file ? pendingUrl(p.file) : imgUrl(p.id);
        return `<div class="t"><img src="${url}" alt="" /><button data-rm="${i}" title="remove">&times;</button></div>`;
      }).join("");
      $$("[data-rm]", wrap).forEach((b) => b.addEventListener("click", () => { photos.splice(+b.dataset.rm, 1); drawPhotos(); }));
    }

    wireFiles($("#coverDrop"), coverInput, (f) => { coverFile = f; cover = null; drawCover(); });
    wireFiles($("#photoDrop"), photoInput, (f) => { photos.push({ file: f }); drawPhotos(); });
    drawCover(); drawPhotos();

    // star rating widget
    function drawStars() {
      const el = $("#f-stars");
      el.innerHTML = [1, 2, 3, 4, 5].map((n) =>
        `<span data-n="${n}" class="${n <= ratingVal ? "on" : ""}">&#9733;</span>`).join("") +
        `<button type="button" class="star-clear" title="clear">&times;</button>`;
      $$("[data-n]", el).forEach((s) => s.addEventListener("click", () => {
        ratingVal = (ratingVal === +s.dataset.n) ? +s.dataset.n - 1 : +s.dataset.n; drawStars();
      }));
      $(".star-clear", el).addEventListener("click", () => { ratingVal = 0; drawStars(); });
    }
    drawStars();

    // Discogs auto-fill
    $("#discogsBtn").addEventListener("click", async () => {
      const ref = $("#f-discogs").value.trim();
      if (!ref) { toast("paste a Discogs link or id first"); return; }
      const btn = $("#discogsBtn"); btn.disabled = true; btn.textContent = "…";
      try {
        const r = await API.discogs(ref);
        const setVal = (id, v) => { if (v) $(id).value = v; };
        setVal("#f-title", r.title); setVal("#f-artist", r.artist); setVal("#f-year", r.year);
        setVal("#f-label", r.label); setVal("#f-catno", r.catalogNo);
        setVal("#f-format", r.format); setVal("#f-color", r.vinylColor);
        if (r.tags && r.tags.length) {
          const cur = $("#f-tags").value.split(",").map((t) => t.trim()).filter(Boolean);
          r.tags.forEach((t) => { if (!cur.some((x) => x.toLowerCase() === t.toLowerCase())) cur.push(t.toLowerCase()); });
          $("#f-tags").value = cur.join(", ");
        }
        if (r.cover) { cover = { id: r.cover }; coverFile = null; drawCover(); }
        toast("pulled from discogs ✓");
      } catch (e) {
        if (e.code === 401) { toast("log in again"); openLoginModal(); }
        else { toast("couldn't fetch that release"); console.error(e); }
      } finally { btn.disabled = false; btn.textContent = "fetch"; }
    });
    $("#f-discogs").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#discogsBtn").click(); } });

    $("#saveAlbum").addEventListener("click", async () => {
      const btn = $("#saveAlbum"); btn.disabled = true;
      try {
        let coverId = cover ? cover.id : null;
        if (coverFile) coverId = await API.uploadImage(coverFile);

        const finalPhotos = [];
        for (const p of photos) {
          if (p.id) finalPhotos.push(p.id);
          else if (p.file) finalPhotos.push(await API.uploadImage(p.file));
        }

        const data = {
          id: a.id || uid(),
          title: $("#f-title").value.trim(),
          artist: $("#f-artist").value.trim(),
          year: $("#f-year").value.trim(),
          tags: $("#f-tags").value.split(",").map((t) => t.trim()).filter(Boolean),
          story: $("#f-story").value,
          cover: coverId,
          photos: finalPhotos,
          createdAt: a.createdAt || Date.now(),
          label: $("#f-label").value.trim(),
          catalogNo: $("#f-catno").value.trim(),
          format: $("#f-format").value.trim(),
          vinylColor: $("#f-color").value.trim(),
          condition: $("#f-cond").value.trim(),
          acquired: $("#f-acq").value.trim(),
          rating: ratingVal || null,
          nowSpinning: $("#f-spin").checked,
          tracks: $("#f-tracks").value.split("\n").map((t) => t.trim()).filter(Boolean),
        };

        const prev = albums.slice();
        if (isEdit) albums = albums.map((x) => (x.id === data.id ? data : x));
        else albums = [data, ...albums];
        if (!(await saveAlbums())) { albums = prev; return; }   // rollback on failure

        closeModal();
        toast(isEdit ? "record updated" : "added to the shelf");
        if (isEdit && location.hash.includes(data.id)) renderAlbum(data.id);
        else { location.hash = "#/collection"; route(); }
      } catch (e) {
        if (e.code === 401) { toast("log in again to save"); openLoginModal(); }
        else { toast("upload failed"); console.error(e); }
      } finally { btn.disabled = false; }
    });
  }

  async function confirmDeleteAlbum(a) {
    openModal({
      title: "remove this record?",
      body: `<p style="color:var(--ink-soft)">“${esc(a.title)}” and its story & photos will be removed from the collection. This can't be undone.</p>`,
      footer: `<button class="btn btn-ghost" data-close>keep it</button><button class="btn btn-danger" id="reallyDel"><span class="b-ico">&times;</span>remove</button>`,
    });
    $("#reallyDel").addEventListener("click", async () => {
      const prev = albums.slice();
      albums = albums.filter((x) => x.id !== a.id);
      if (!(await saveAlbums())) { albums = prev; return; }
      closeModal();
      toast("removed");
      location.hash = "#/collection";
    });
  }

  // ---------- setup intro & gear ----------
  function openIntroModal() {
    openModal({
      title: "edit the intro",
      body: `<div class="field"><label>setup intro</label><textarea id="f-intro">${esc(setup.intro)}</textarea></div>`,
      footer: `<button class="btn btn-ghost" data-close>cancel</button><button class="btn btn-primary" id="saveIntro"><span class="b-ico">&#10003;</span>save</button>`,
    });
    $("#saveIntro").addEventListener("click", async () => {
      const prev = setup.intro;
      setup.intro = $("#f-intro").value;
      if (!(await saveSetup())) { setup.intro = prev; return; }
      closeModal(); renderSetup(); toast("intro saved");
    });
  }

  function openGearModal(item = null) {
    const isEdit = !!item;
    const it = item || { name: "", category: "", note: "", photo: null };
    let photo = it.photo ? { id: it.photo } : null;
    let photoFile = null;

    openModal({
      title: isEdit ? "edit gear" : "add gear",
      body: `
        <div class="row">
          <div class="field"><label>name</label><input id="g-name" type="text" value="${esc(it.name)}" placeholder="Technics SL-1200" /></div>
          <div class="field" style="max-width:180px"><label>category</label><input id="g-cat" type="text" value="${esc(it.category)}" placeholder="turntable" /></div>
        </div>
        <div class="field"><label>photo</label>
          <div class="drop" id="gearDrop">drop an image or click to choose</div>
          <div id="gearPrev"></div>
        </div>
        <div class="field"><label>note</label><textarea id="g-note" placeholder="why you love it, what it sounds like, the story…">${esc(it.note)}</textarea></div>`,
      footer: `<button class="btn btn-ghost" data-close>cancel</button><button class="btn btn-primary" id="saveGear"><span class="b-ico">${isEdit ? "&#10003;" : "+"}</span>${isEdit ? "save" : "add gear"}</button>`,
    });

    const gearInput = mkFileInput(false);
    function drawPrev() {
      let url = photoFile ? pendingUrl(photoFile) : (photo && photo.id ? imgUrl(photo.id) : null);
      $("#gearPrev").innerHTML = url ? `<img class="cover-preview" src="${url}" alt="preview" />` : "";
    }
    wireFiles($("#gearDrop"), gearInput, (f) => { photoFile = f; photo = null; drawPrev(); });
    drawPrev();

    $("#saveGear").addEventListener("click", async () => {
      const btn = $("#saveGear"); btn.disabled = true;
      try {
        let photoId = photo ? photo.id : null;
        if (photoFile) photoId = await API.uploadImage(photoFile);
        const data = {
          id: it.id || uid(),
          name: $("#g-name").value.trim(),
          category: $("#g-cat").value.trim(),
          note: $("#g-note").value,
          photo: photoId,
        };
        const prev = setup.items.slice();
        if (isEdit) setup.items = setup.items.map((x) => (x.id === data.id ? data : x));
        else setup.items = [...setup.items, data];
        if (!(await saveSetup())) { setup.items = prev; return; }
        closeModal(); renderSetup(); toast(isEdit ? "gear updated" : "gear added");
      } catch (e) {
        if (e.code === 401) { toast("log in again to save"); openLoginModal(); }
        else { toast("upload failed"); console.error(e); }
      } finally { btn.disabled = false; }
    });
  }

  async function confirmDeleteGear(it) {
    openModal({
      title: "remove this gear?",
      body: `<p style="color:var(--ink-soft)">“${esc(it.name)}” will be removed from your setup.</p>`,
      footer: `<button class="btn btn-ghost" data-close>keep it</button><button class="btn btn-danger" id="reallyDelG"><span class="b-ico">&times;</span>remove</button>`,
    });
    $("#reallyDelG").addEventListener("click", async () => {
      const prev = setup.items.slice();
      setup.items = setup.items.filter((x) => x.id !== it.id);
      if (!(await saveSetup())) { setup.items = prev; return; }
      closeModal(); renderSetup(); toast("removed");
    });
  }

  // ---------- file input helper ----------
  function mkFileInput(multiple) {
    const i = document.createElement("input");
    i.type = "file"; i.accept = "image/*"; i.multiple = multiple; i.hidden = true;
    document.body.appendChild(i);
    return i;
  }
  function pendingUrl(file) { const u = URL.createObjectURL(file); pendingUrls.push(u); return u; }

  // ---------- auth ----------
  function openLoginModal() {
    openModal({
      title: "log in to edit",
      body: `
        <div class="field"><label>admin password</label>
          <input id="f-pass" type="password" placeholder="••••••••" autocomplete="current-password" />
        </div>
        <div class="hint">only you need this. visitors browse the collection without logging in.</div>`,
      footer: `<button class="btn btn-ghost" data-close>cancel</button><button class="btn btn-primary" id="doLogin"><span class="b-ico">&#9210;</span>log in</button>`,
    });
    const submit = async () => {
      const btn = $("#doLogin"); btn.disabled = true;
      try {
        await API.login($("#f-pass").value);
        isAdmin = true;
        closeModal();
        refreshChrome();
        toast("welcome back");
        setEditing(true);
      } catch (e) {
        toast("wrong password");
        btn.disabled = false;
      }
    };
    $("#doLogin").addEventListener("click", submit);
    $("#f-pass").addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    setTimeout(() => $("#f-pass").focus(), 60);
  }

  async function doLogout() {
    await API.logout();
    isAdmin = false;
    setEditing(false);
    refreshChrome();
    toast("logged out");
  }

  // ---------- backup (server) ----------
  async function exportBackup() {
    try {
      toast("packing backup…");
      const data = await API.exportBackup();
      const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `velvet-rot-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("backup downloaded");
    } catch (e) {
      if (e.code === 401) { toast("log in first"); openLoginModal(); }
      else { toast("export failed"); console.error(e); }
    }
  }

  function importBackup() {
    const input = document.getElementById("importFile");
    input.value = "";
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (data.app !== "velvet-rot") throw new Error("not a velvet-rot backup");
        if (!confirm("Importing will REPLACE the entire collection on the server with this backup. Continue?")) return;
        await API.importBackup(data);
        [albums, setup] = await Promise.all([API.getAlbums(), API.getSetup()]);
        toast("collection restored");
        route();
      } catch (e) {
        if (e.code === 401) { toast("log in first"); openLoginModal(); }
        else { toast("couldn't import that file"); console.error(e); }
      }
    };
    input.click();
  }

  function aboutModal() {
    openModal({
      title: "about velvet rot",
      body: `<div style="color:var(--ink-soft); line-height:1.75">
        <p>A vinyl diary — a personal record collection with the stories and photos tangled up in each one, plus the setup that plays them.</p>
        <p><strong>Visitors</strong> can browse everything. <strong>Only the owner</strong> can edit, after logging in with the admin password (☰ menu → <em>log in</em>).</p>
        <p>Everything lives on the site's own server, so the collection looks the same for everyone, on every device.</p>
        <p class="hint" style="margin-top:18px">made for someone who keeps records like keepsakes.</p>
      </div>`,
      footer: `<button class="btn btn-primary" data-close>got it</button>`,
    });
  }

  // ---------- chrome (header) ----------
  function reflectEditBtn() {
    const btn = $("#editToggle");
    btn.setAttribute("aria-pressed", String(editing));
    btn.title = isAdmin ? (editing ? "Editing on — click to finish" : "Turn on edit mode") : "Log in to edit";
    $(".edit-label", btn).textContent = editing ? "editing" : "edit";
  }

  function setEditing(on) {
    editing = on && isAdmin;
    document.body.classList.toggle("editing", editing);
    reflectEditBtn();
    route();
  }

  // rebuild the archive menu depending on login state
  function refreshChrome() {
    reflectEditBtn();
    const pop = $("#menuPop");
    pop.innerHTML = isAdmin
      ? `<button data-action="export"><span class="mp-ico">&#8595;</span><span>export backup</span></button>
         <button data-action="import"><span class="mp-ico">&#8593;</span><span>import backup</span></button>
         <button data-action="logout"><span class="mp-ico">&#8617;</span><span>log out</span></button>
         <button data-action="about"><span class="mp-ico">&#9210;</span><span>about this site</span></button>`
      : `<button data-action="login"><span class="mp-ico">&#9210;</span><span>log in</span></button>
         <button data-action="about"><span class="mp-ico">?</span><span>about this site</span></button>`;
  }

  function wireChrome() {
    refreshChrome();
    $("#editToggle").addEventListener("click", () => {
      if (!isAdmin) { openLoginModal(); return; }
      setEditing(!editing);
    });

    const menuBtn = $("#menuBtn"), pop = $("#menuPop");
    const setPop = (open) => { pop.hidden = !open; menuBtn.setAttribute("aria-expanded", String(open)); };
    menuBtn.addEventListener("click", (e) => { e.stopPropagation(); setPop(pop.hidden); });
    document.addEventListener("click", () => setPop(false));
    pop.addEventListener("click", (e) => {
      const item = e.target.closest("[data-action]");
      if (!item) return;
      setPop(false);
      const act = item.dataset.action;
      if (act === "export") exportBackup();
      else if (act === "import") importBackup();
      else if (act === "about") aboutModal();
      else if (act === "login") openLoginModal();
      else if (act === "logout") doLogout();
    });

    window.addEventListener("hashchange", route);
  }

  // ---------- boot ----------
  (async function boot() {
    if (API.isStatic) {
      // public read-only site: no edit button, no login, no archive menu
      const tools = document.querySelector(".head-tools");
      if (tools) tools.remove();
      await load();
      window.addEventListener("hashchange", route);
      route();
      return;
    }
    isAdmin = API.isLoggedIn() ? await API.check() : false;
    await load();
    wireChrome();
    route();
  })();
})();
