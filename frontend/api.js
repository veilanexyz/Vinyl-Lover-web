/* ============================================================
   api.js — talks to the FastAPI backend
   Reads are public; writes require the admin token.
   ============================================================ */
const API = (() => {
  const TOKEN_KEY = "vr-token";
  const token = () => localStorage.getItem(TOKEN_KEY) || "";
  const setToken = (t) => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

  async function req(method, path, body) {
    const headers = {};
    let payload;
    if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
    if (token()) headers["Authorization"] = "Bearer " + token();
    const r = await fetch(path, { method, headers, body: payload });
    if (r.status === 401) { const e = new Error("unauthorized"); e.code = 401; throw e; }
    if (!r.ok) throw new Error("HTTP " + r.status);
    const ct = r.headers.get("content-type") || "";
    return ct.includes("application/json") ? r.json() : r.text();
  }

  // Static (public) build: read pre-exported JSON files, no login, no writes.
  if (window.VR_STATIC) {
    const getJSON = async (p) => { const r = await fetch(p, { cache: "no-cache" }); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
    const ro = () => Promise.reject(new Error("read-only site"));
    return {
      isStatic: true,
      token: () => "", setToken: () => {}, isLoggedIn: () => false,
      login: ro, logout: async () => {}, check: async () => false,
      getAlbums: () => getJSON("data/albums.json"),
      getSetup: () => getJSON("data/setup.json"),
      saveAlbums: ro, saveSetup: ro, uploadImage: ro,
      imageUrl: (id) => id ? "images/" + encodeURIComponent(id) : null,
      exportBackup: ro, importBackup: ro, discogs: ro,
    };
  }

  return {
    isStatic: false,
    token, setToken,
    isLoggedIn: () => !!token(),

    async login(password) {
      const r = await fetch("/api/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!r.ok) throw new Error("bad password");
      const d = await r.json();
      setToken(d.token);
      return d;
    },
    async logout() { try { await req("POST", "/api/logout"); } catch (_) {} setToken(null); },
    async check() { try { await req("GET", "/api/me"); return true; } catch (_) { return false; } },

    getAlbums: () => req("GET", "/api/albums"),
    getSetup: () => req("GET", "/api/setup"),
    saveAlbums: (albums) => req("PUT", "/api/albums", { albums }),
    saveSetup: (setup) => req("PUT", "/api/setup", setup),

    imageUrl: (id) => id ? "/api/images/" + encodeURIComponent(id) : null,

    async uploadImage(file) {
      const fd = new FormData();
      fd.append("file", file);
      const headers = {};
      if (token()) headers["Authorization"] = "Bearer " + token();
      const r = await fetch("/api/images", { method: "POST", headers, body: fd });
      if (r.status === 401) { const e = new Error("unauthorized"); e.code = 401; throw e; }
      if (!r.ok) throw new Error("upload failed");
      const d = await r.json();
      return d.id;
    },

    exportBackup: () => req("GET", "/api/export"),
    importBackup: (data) => req("POST", "/api/import", data),

    discogs: (ref) => req("GET", "/api/discogs?ref=" + encodeURIComponent(ref)),
  };
})();
