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
// Admin:   POST /api/login   {password}  -> {success, token}
//          POST /api/upload  (Bearer token, multipart: gallery, title, image[, sort_order])
//          POST /api/delete  (Bearer token, json: {id})
// Security: tokens are HMAC-signed and expire after 12 h; admin calls only from ALLOWED_ORIGINS;
// 10 wrong passwords from one address locks it out for 15 min; uploads must really be images;
// photos are served with nosniff and a CSP that blocks scripts; _index/ is never served.

const INDEX_KEY = "_index/images.json";
const TOKEN_HOURS = 12;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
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

  const obj = await env.PHOTOS.get(key, { onlyIf: request.headers });
  if (!obj) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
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

  const images = await readIndex(env);
  const id = Math.max(Date.now(), ...images.map((i) => i.id + 1));
  const inGallery = images.filter((i) => i.gallery === gallery);
  const sort_order = sortRaw !== null && sortRaw !== "" && !isNaN(Number(sortRaw))
    ? Number(sortRaw)
    : inGallery.reduce((m, i) => Math.max(m, i.sort_order), 0) + 1;

  const key = `${gallery}/${id}.${ext}`;
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: file.type } });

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

  await env.PHOTOS.delete(entry.key);
  await writeIndex(env, images.filter((i) => i.id !== id));
  return json({ success: true }, 200, cors);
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
