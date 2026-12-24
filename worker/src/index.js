// Stuart Clarkson Photography: photo API on Cloudflare Workers + R2.
// Replaces the Supabase table, storage bucket and the login/upload/delete functions.
//
// Bindings (see wrangler.toml):
//   PHOTOS          R2 bucket
//   ADMIN_PASSWORD  secret: the admin page password
//   TOKEN_SECRET    secret: long random string used to sign login tokens
//   ALLOWED_ORIGINS comma-separated origins allowed to call the admin endpoints
// Each setting may also be named with dashes (ADMIN-PASSWORD, TOKEN-SECRET, ALLOWED-ORIGINS).
//
// Public:  GET  /api/images[?gallery=x]   list photos (same fields the site used from Supabase)
//          GET  /api/galleries            list gallery names
//          GET  /img/<key>                serve a photo from R2
//          GET  /img/<key>?size=small     the small copy for grids and covers (the photo itself if none is made yet)
// Admin:   POST /api/login   {password}  -> {success, token}
//          POST /api/upload  (Bearer token, multipart: gallery, title, image[, small][, sort_order])
//          POST /api/delete  (Bearer token, json: {id})
// Small:   GET  /api/small   (Bearer token) photos that have no small copy yet
//          POST /api/small   (Bearer token, multipart: id, image) add a small copy; never touches the photo
// Pages:   GET  /api/pages                    list of gallery pages (public)
//          POST /api/pages/save    (Bearer token, json: page fields, see cleanPage)
//          POST /api/pages/delete  (Bearer token, json: {slug})
// Security: tokens are HMAC-signed and expire after 12 h; admin calls only from ALLOWED_ORIGINS;
// 10 wrong passwords from one address locks it out for 15 min; uploads must really be images;
// photos are served with nosniff and a CSP that blocks scripts; _index/ is never served.

const INDEX_KEY = "_index/images.json";
const PAGES_KEY = "_index/pages.json";
const SMALL_PREFIX = "_small/";   // small copy of "gallery/123.webp" is "_small/gallery/123.webp"
const MAX_PAGES = 500;
const TOKEN_HOURS = 12;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_SMALL_BYTES = 3 * 1024 * 1024;
const ALLOWED_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };
const GALLERY_RE = /^[a-z0-9_-]{1,64}$/;
const MAX_LOGIN_FAILS = 10;      // wrong passwords allowed per network address...
const LOCK_MINUTES = 15;         // ...within this many minutes, then that address is locked out

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    try {
      if (request.method === "GET" && url.pathname.startsWith("/img/")) return serveImage(url, env, request);
      if (request.method === "GET" && url.pathname === "/api/images") return listImages(url, env, cors);
      if (request.method === "GET" && url.pathname === "/api/galleries") return listGalleries(env, cors);
      if (request.method === "POST" && url.pathname === "/api/login") return login(request, env, cors);
      if (request.method === "POST" && url.pathname === "/api/upload") return withAuth(request, env, cors, upload);
      if (request.method === "POST" && url.pathname === "/api/delete") return withAuth(request, env, cors, remove);
      if (request.method === "GET" && url.pathname === "/api/small") return withAuth(request, env, cors, listMissingSmall);
      if (request.method === "POST" && url.pathname === "/api/small") return withAuth(request, env, cors, addSmall);
      if (request.method === "GET" && url.pathname === "/api/pages") return listPages(url, env, cors);
      if (request.method === "POST" && url.pathname === "/api/pages/save") return withAuth(request, env, cors, savePage);
      if (request.method === "POST" && url.pathname === "/api/pages/delete") return withAuth(request, env, cors, deletePage);
      return json({ success: false, error: "Not found" }, 404, cors);
    } catch (err) {
      console.error(err);
      return json({ success: false, error: "Server error" }, 500, cors);
    }
  },
};

/* ---------- public ---------- */

async function serveImage(url, env, request) {
  const key = decodeURIComponent(url.pathname.slice("/img/".length));
  if (!key || key.startsWith("_index/") || key.includes("..")) return new Response("Not found", { status: 404 });

  const wantSmall = url.searchParams.get("size") === "small";
  let obj = wantSmall ? await env.PHOTOS.get(SMALL_PREFIX + key, { onlyIf: request.headers }) : null;
  const standIn = wantSmall && !obj;   // no small copy yet: send the photo itself for now
  if (!obj) obj = await env.PHOTOS.get(key, { onlyIf: request.headers });
  if (!obj) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", standIn ? "public, max-age=300" : "public, max-age=31536000, immutable");
  headers.set("access-control-allow-origin", "*");
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "default-src 'none'; sandbox");
  if (!("body" in obj) || obj.body === undefined) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { headers });
}

async function listImages(url, env, cors) {
  const gallery = url.searchParams.get("gallery");
  let images = await readIndex(env);
  if (gallery) images = images.filter((i) => i.gallery === gallery);
  images.sort((a, b) => (a.gallery.localeCompare(b.gallery)) || (a.sort_order - b.sort_order) || (a.id - b.id));
  const base = `${url.origin}/img/`;
  const out = images.map((i) => ({ ...i, image_url: base + encodeURI(i.key) }));
  return json(out, 200, { ...cors, "access-control-allow-origin": "*", "cache-control": "public, max-age=60" });
}

async function listGalleries(env, cors) {
  const images = await readIndex(env);
  const galleries = [...new Set(images.map((i) => i.gallery))].sort();
  return json(galleries, 200, { ...cors, "access-control-allow-origin": "*", "cache-control": "public, max-age=60" });
}

async function listPages(url, env, cors) {
  const pages = await readPages(env);
  const base = `${url.origin}/img/`;
  const out = pages.map((p) => ({ ...p, cover_url: coverUrl(p.cover, base) }));
  return json(out, 200, { ...cors, "access-control-allow-origin": "*", "cache-control": "public, max-age=30" });
}

// A cover is either a photo in R2 ("gallery/123.webp") or a picture in the site itself ("/photos/...").
function coverUrl(cover, base) {
  if (!cover) return "";
  return cover.startsWith("/") ? cover : base + encodeURI(cover);
}

/* ---------- admin ---------- */

async function login(request, env, cors) {
  if (!isAllowedOrigin(request, env)) return json({ success: false, error: "Origin not allowed" }, 403, cors);
  const failKey = await loginFailKey(request);
  const fails = await readFails(env, failKey);
  if (fails.count >= MAX_LOGIN_FAILS) {
    return json({ success: false, error: `Too many wrong passwords. Try again in ${LOCK_MINUTES} minutes.` }, 429, cors);
  }
  const body = await request.json().catch(() => ({}));
  const password = typeof body.password === "string" ? body.password : "";
  if (!setting(env, "ADMIN_PASSWORD") || !setting(env, "TOKEN_SECRET")) return json({ success: false, error: "Admin is not set up" }, 500, cors);

  const ok = await safeEqual(password, setting(env, "ADMIN_PASSWORD"));
  if (!ok) {
    await env.PHOTOS.put(failKey, JSON.stringify({ count: fails.count + 1, first: fails.first || Date.now() }));
    await sleep(1000); // slows down password guessing
    return json({ success: false, error: "Incorrect password." }, 401, cors);
  }
  if (fails.count) await env.PHOTOS.delete(failKey);
  const exp = Date.now() + TOKEN_HOURS * 3600 * 1000;
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ exp })));
  const sig = await hmac(setting(env, "TOKEN_SECRET"), payload);
  return json({ success: true, token: `${payload}.${sig}` }, 200, cors);
}

async function withAuth(request, env, cors, handler) {
  if (!isAllowedOrigin(request, env)) return json({ success: false, error: "Origin not allowed" }, 403, cors);
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!(await verifyToken(token, env))) return json({ success: false, error: "Please log in again." }, 401, cors);
  return handler(request, env, cors);
}

async function upload(request, env, cors) {
  let form;
  try { form = await request.formData(); } catch { return json({ success: false, error: "Send the image as a form upload." }, 400, cors); }
  const gallery = String(form.get("gallery") || "").trim().toLowerCase();
  const title = String(form.get("title") || "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 200);
  const file = form.get("image");
  const sortRaw = form.get("sort_order");

  if (!GALLERY_RE.test(gallery)) return json({ success: false, error: "Gallery name can only use a-z, 0-9, - and _." }, 400, cors);
  if (!file || typeof file === "string") return json({ success: false, error: "No image sent." }, 400, cors);
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) return json({ success: false, error: "Only JPEG, PNG, WebP or AVIF images." }, 400, cors);
  if (file.size > MAX_UPLOAD_BYTES) return json({ success: false, error: "Image is larger than 25 MB." }, 400, cors);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLike(bytes, ext)) return json({ success: false, error: "That file isn't a real image." }, 400, cors);
  let small = null;
  if (form.get("small")) {
    small = await readSmall(form.get("small"));
    if (small.error) return json({ success: false, error: small.error }, 400, cors);
  }

  const images = await readIndex(env);
  const id = Math.max(Date.now(), ...images.map((i) => i.id + 1));
  const inGallery = images.filter((i) => i.gallery === gallery);
  const sort_order = sortRaw !== null && sortRaw !== "" && !isNaN(Number(sortRaw))
    ? Number(sortRaw)
    : inGallery.reduce((m, i) => Math.max(m, i.sort_order), 0) + 1;

  const key = `${gallery}/${id}.${ext}`;
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: file.type } });
  if (small) await putSmall(env, key, small);

  const entry = { id, gallery, title, sort_order, key, created_at: new Date().toISOString() };
  images.push(entry);
  await writeIndex(env, images);

  const url = `${new URL(request.url).origin}/img/${encodeURI(key)}`;
  return json({ success: true, url, image: { ...entry, image_url: url } }, 200, cors);
}

async function remove(request, env, cors) {
  const body = await request.json().catch(() => ({}));
  const id = Number(body.id);
  const images = await readIndex(env);
  const entry = images.find((i) => i.id === id);
  if (!entry) return json({ success: false, error: "Image not found." }, 404, cors);

  await env.PHOTOS.delete([entry.key, SMALL_PREFIX + entry.key]);
  await writeIndex(env, images.filter((i) => i.id !== id));
  return json({ success: true }, 200, cors);
}

// Small copies: made in the admin page, kept beside the photos and used in grids and covers.
// They are found by name, so adding one never rewrites the photo list or the photo itself.
async function readSmall(file) {
  if (!file || typeof file === "string") return { error: "No image sent." };
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) return { error: "Only JPEG, PNG, WebP or AVIF images." };
  if (file.size > MAX_SMALL_BYTES) return { error: "The small copy is larger than 3 MB." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLike(bytes, ext)) return { error: "That file isn't a real image." };
  return { bytes, type: file.type };
}

async function putSmall(env, key, small) {
  await env.PHOTOS.put(SMALL_PREFIX + key, small.bytes, { httpMetadata: { contentType: small.type } });
}

async function listMissingSmall(request, env, cors) {
  const have = new Set();
  let cursor;
  do {
    const page = await env.PHOTOS.list({ prefix: SMALL_PREFIX, cursor });
    page.objects.forEach((o) => have.add(o.key.slice(SMALL_PREFIX.length)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const images = await readIndex(env);
  const base = `${new URL(request.url).origin}/img/`;
  const missing = images.filter((i) => !have.has(i.key)).map((i) => ({ id: i.id, image_url: base + encodeURI(i.key) }));
  return json({ success: true, missing }, 200, { ...cors, "cache-control": "no-store" });
}

async function addSmall(request, env, cors) {
  let form;
  try { form = await request.formData(); } catch { return json({ success: false, error: "Send the image as a form upload." }, 400, cors); }
  const entry = (await readIndex(env)).find((i) => i.id === Number(form.get("id")));
  if (!entry) return json({ success: false, error: "Image not found." }, 404, cors);
  const small = await readSmall(form.get("image"));
  if (small.error) return json({ success: false, error: small.error }, 400, cors);
  await putSmall(env, entry.key, small);
  return json({ success: true }, 200, cors);
}

// Pages: one record per gallery page. A record with the same slug as a page built into the
// site changes that page; any other slug makes a new page. Only plain text is stored, and the
// site only ever shows it with textContent, so nothing here can add markup or scripts.
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const R2_COVER_RE = /^[a-z0-9_-]{1,64}\/\d{1,16}\.(jpg|png|webp|avif)$/;
const SITE_COVER_RE = /^\/photos\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.(jpg|jpeg|png|webp|avif)$/;

function text(v, max) {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanPage(body) {
  const slug = String(body.slug || "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return { error: "The page address can only use a-z, 0-9, - and _." };
  const title = text(body.title, 120);
  if (!title) return { error: "Give the page a title." };
  let year = null;
  if (body.year !== null && body.year !== undefined && body.year !== "") {
    year = Number(body.year);
    if (!Number.isInteger(year) || year < 1900 || year > 2100) return { error: "Year must be a number like 2026." };
  }
  const gallery = String(body.gallery || "").trim().toLowerCase();
  if (gallery && !GALLERY_RE.test(gallery)) return { error: "Gallery name can only use a-z, 0-9, - and _." };
  const cover = String(body.cover || "").trim();
  if (cover && !R2_COVER_RE.test(cover) && !SITE_COVER_RE.test(cover)) return { error: "Pick a cover photo from the gallery." };
  const order = Number.isFinite(Number(body.order)) ? Math.round(Number(body.order)) : 0;
  return {
    page: {
      slug, title, year,
      kind: text(body.kind, 40),
      gear: text(body.gear, 200),
      blurb: text(body.blurb, 600),
      gallery, cover,
      hidden: body.hidden === true,
      featured: body.featured === true,
      order,
      updated_at: new Date().toISOString(),
    },
  };
}

async function savePage(request, env, cors) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ success: false, error: "Send the page as JSON." }, 400, cors);
  const { page, error } = cleanPage(body);
  if (error) return json({ success: false, error }, 400, cors);

  const pages = await readPages(env);
  const at = pages.findIndex((p) => p.slug === page.slug);
  if (at === -1 && body.create === true && pages.length >= MAX_PAGES) return json({ success: false, error: "Too many pages." }, 400, cors);
  if (at !== -1 && body.create === true) return json({ success: false, error: "A page with that address already exists." }, 409, cors);
  if (at === -1) pages.push({ ...page, created_at: page.updated_at });
  else pages[at] = { ...pages[at], ...page };
  await writePages(env, pages);

  const base = `${new URL(request.url).origin}/img/`;
  const saved = pages.find((p) => p.slug === page.slug);
  return json({ success: true, page: { ...saved, cover_url: coverUrl(saved.cover, base) } }, 200, cors);
}

// Removes the page record only. Photos in its gallery stay where they are.
async function deletePage(request, env, cors) {
  const body = await request.json().catch(() => ({}));
  const slug = String(body.slug || "");
  const pages = await readPages(env);
  if (!pages.some((p) => p.slug === slug)) return json({ success: false, error: "Page not found." }, 404, cors);
  await writePages(env, pages.filter((p) => p.slug !== slug));
  return json({ success: true }, 200, cors);
}

async function readPages(env) {
  const obj = await env.PHOTOS.get(PAGES_KEY);
  if (!obj) return [];
  try { const v = await obj.json(); return Array.isArray(v) ? v : []; } catch { return []; }
}

async function writePages(env, pages) {
  await env.PHOTOS.put(PAGES_KEY, JSON.stringify(pages), { httpMetadata: { contentType: "application/json" } });
}

/* ---------- helpers ---------- */

// One small record per network address (stored hashed, never the address itself).
async function loginFailKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("login:" + ip));
  return `_index/login-fails/${b64url(new Uint8Array(h))}.json`;
}

async function readFails(env, key) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) return { count: 0, first: 0 };
  try {
    const r = await obj.json();
    if (Date.now() - r.first > LOCK_MINUTES * 60 * 1000) return { count: 0, first: 0 };
    return { count: Number(r.count) || 0, first: Number(r.first) || 0 };
  } catch { return { count: 0, first: 0 }; }
}

// Checks the file's first bytes, so only real images are stored.
function looksLike(b, ext) {
  const at = (i, ...v) => v.every((x, j) => b[i + j] === x);
  if (ext === "jpg") return at(0, 0xff, 0xd8, 0xff);
  if (ext === "png") return at(0, 0x89, 0x50, 0x4e, 0x47);
  if (ext === "webp") return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
  if (ext === "avif") return at(4, 0x66, 0x74, 0x79, 0x70);
  return false;
}

function setting(env, name) {
  return env[name] ?? env[name.replace(/_/g, "-")];
}

async function readIndex(env) {
  const obj = await env.PHOTOS.get(INDEX_KEY);
  if (!obj) return [];
  try { return await obj.json(); } catch { return []; }
}

async function writeIndex(env, images) {
  await env.PHOTOS.put(INDEX_KEY, JSON.stringify(images), { httpMetadata: { contentType: "application/json" } });
}

function allowedOrigins(env) {
  return String(setting(env, "ALLOWED_ORIGINS") || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get("origin");
  // Browsers always send Origin on these POSTs; scripts (like the migration tool) send none.
  return !origin || allowedOrigins(env).includes(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("origin");
  const h = {
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
  if (origin && allowedOrigins(env).includes(origin)) h["access-control-allow-origin"] = origin;
  return h;
}

async function verifyToken(token, env) {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !setting(env, "TOKEN_SECRET")) return false;
  const expected = await hmac(setting(env, "TOKEN_SECRET"), payload);
  if (!(await safeEqual(sig, expected))) return false;
  try {
    const { exp } = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    return typeof exp === "number" && exp > Date.now();
  } catch { return false; }
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}

// Compares two strings without leaking how much of them matched.
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
