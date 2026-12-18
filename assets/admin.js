// Admin page: log in, upload photos to the R2 photo API, remove photos, make and edit pages.
// No inline scripts, and page text is only ever set with textContent.
"use strict";

(() => {
  const TOKEN_KEY = "scp_admin_token";
  const GALLERY_KEY = "scp_admin_last_gallery";
  const GALLERY_RE = /^[a-z0-9_-]{1,64}$/;
  const NEW = "__new__";
  const $ = (id) => document.getElementById(id);

  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let images = [];
  let filter = "";

  /* ---------- Small helpers ---------- */

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    kids.flat().forEach((c) => c != null && n.append(c));
    return n;
  }

  const ICONS = { x: "M6 6l12 12M18 6L6 18", bin: "M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" };
  function icon(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", ICONS[name]);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1.75");
    p.setAttribute("stroke-linecap", "round");
    svg.append(p);
    return svg;
  }

  function leave(node, done) {
    node.classList.add("is-leaving");
    const finish = () => { node.remove(); if (done) done(); };
    node.addEventListener("animationend", finish, { once: true });
    setTimeout(finish, 450); // in case animations are switched off
  }

  function toast(text, kind = "") {
    const t = el("div", { class: `toast ${kind ? "is-" + kind : ""}`, text });
    $("toasts").append(t);
    setTimeout(() => leave(t), kind === "error" ? 6000 : 3500);
  }

  function plural(n, word) { return `${n} ${word}${n === 1 ? "" : "s"}`; }

  /* ---------- Talking to the photo API ---------- */

  function authHeaders() { return token ? { Authorization: `Bearer ${token}` } : {}; }

  function signedOut(message) {
    token = "";
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin(message);
  }

  async function getJSON(path) {
    const res = await fetch(`${PHOTOS_API}${path}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function postJSON(path, body) {
    const res = await fetch(`${PHOTOS_API}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "/api/login") signedOut("Your session ended. Please log in again.");
    return { res, data };
  }

  // Upload with a progress callback (fetch can't report upload progress).
  function uploadForm(form, onProgress) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${PHOTOS_API}/api/upload`);
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.responseType = "json";
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status === 401) signedOut("Your session ended. Please log in again.");
        resolve({ ok: xhr.status >= 200 && xhr.status < 300, data: xhr.response || {} });
      };
      xhr.onerror = () => resolve({ ok: false, data: { error: "Network error" } });
      xhr.send(form);
    });
  }

  // The token says when it runs out, so a fresh tab can skip the login.
  function tokenStillGood(t) {
    try {
      const part = t.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
      const { exp } = JSON.parse(atob(part + "===".slice((part.length + 3) % 4)));
      return typeof exp === "number" && exp - Date.now() > 60 * 1000;
    } catch { return false; }
  }

  /* ---------- Resizing, off the main page where possible ---------- */

  let worker = null;
  let jobId = 0;
  const jobs = new Map();
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      worker = new Worker("/assets/resize-worker.js");
      worker.onmessage = (ev) => {
        const job = jobs.get(ev.data.id);
        if (!job) return;
        jobs.delete(ev.data.id);
        ev.data.ok ? job.resolve(ev.data.blob) : job.reject(new Error(ev.data.error));
      };
      worker.onerror = () => { worker = null; };
    }
  } catch { worker = null; }

  async function resizeOnPage(file, maxSide, quality) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * scale));
    c.height = Math.max(1, Math.round(bitmap.height * scale));
    c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
    let blob = await new Promise((r) => c.toBlob(r, "image/webp", quality));
    if (!blob || blob.type !== "image/webp") blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
    return blob;
  }

  function resize(file, maxSide, quality = 0.85) {
    if (!worker) return resizeOnPage(file, maxSide, quality);
    return new Promise((resolve, reject) => {
      const id = ++jobId;
      jobs.set(id, { resolve, reject });
      worker.postMessage({ id, file, maxSide, quality });
    }).catch(() => resizeOnPage(file, maxSide, quality));
  }

  /* ---------- Login ---------- */

  const loginSection = $("loginSection");
  const loginForm = $("loginForm");
  const loginError = $("loginError");
  const loginButton = $("loginButton");
  const passwordInput = $("passwordInput");
  const panel = $("adminPanel");
  const logoutButton = $("logoutButton");

  function showLogin(message) {
    panel.hidden = true;
    logoutButton.hidden = true;
    loginSection.hidden = false;
    loginError.hidden = !message;
    loginError.textContent = message || "";
    passwordInput.focus();
  }

  function showPanel() {
    loginSection.hidden = true;
    panel.hidden = false;
    logoutButton.hidden = false;
    loadLibrary().then(loadPages);
  }

  function loginFailed(message) {
    loginError.textContent = message;
    loginError.hidden = false;
    const card = loginForm;
    card.classList.remove("shake");
    void card.offsetWidth; // restart the shake
    card.classList.add("shake");
    passwordInput.select();
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = passwordInput.value;
    if (!password.trim()) { loginFailed("Enter the admin password."); return; }
    loginButton.classList.add("is-busy");
    loginError.hidden = true;
    try {
      const { res, data } = await postJSON("/api/login", { password });
      if (!res.ok || !data.success || !data.token) { loginFailed(data.error || "Incorrect password."); return; }
      token = data.token;
      sessionStorage.setItem(TOKEN_KEY, token);
      passwordInput.value = "";
      showPanel();
    } catch {
      loginFailed("Couldn't reach the photo server. Check your connection and try again.");
    } finally {
      loginButton.classList.remove("is-busy");
    }
  });

  logoutButton.addEventListener("click", () => {
    token = "";
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin("");
  });

  /* ---------- Gallery picker ---------- */

  const galleryDropdown = $("galleryDropdown");
  const galleryInput = $("galleryInput");
  const newGalleryField = $("newGalleryField");

  function galleryNames() {
    return [...new Set(images.map((i) => i.gallery).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }

  function fillGalleryDropdown() {
    const keep = galleryDropdown.value || localStorage.getItem(GALLERY_KEY) || "";
    const names = galleryNames();
    galleryDropdown.replaceChildren(
      el("option", { value: "", text: names.length ? "Choose a gallery" : "No galleries yet" }),
      ...names.map((g) => el("option", { value: g, text: `${g} (${images.filter((i) => i.gallery === g).length})` })),
      el("option", { value: NEW, text: "New gallery" })
    );
    if ([...galleryDropdown.options].some((o) => o.value === keep)) galleryDropdown.value = keep;
    newGalleryField.hidden = galleryDropdown.value !== NEW;
  }

  galleryDropdown.addEventListener("change", () => {
    newGalleryField.hidden = galleryDropdown.value !== NEW;
    if (!newGalleryField.hidden) galleryInput.focus();
  });

  galleryInput.addEventListener("input", () => {
    const v = galleryInput.value.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "");
    if (v !== galleryInput.value) galleryInput.value = v;
  });

  function chosenGallery() {
    return galleryDropdown.value === NEW ? galleryInput.value.trim() : galleryDropdown.value;
  }

  /* ---------- Upload queue ---------- */

  const dropZone = $("dropZone");
  const fileInput = $("fileInput");
  const queueEl = $("queue");
  const queueActions = $("queueActions");
  const uploadButton = $("uploadButton");
  const clearButton = $("clearQueueButton");
  const summary = $("queueSummary");
  const OK_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"];
  let queue = [];
  let running = false;
  const run = { done: 0, total: 0 };

  function setState(item, state, text, progress) {
    item.state = state;
    item.node.dataset.state = state;
    item.stateEl.textContent = text;
    if (progress != null) item.bar.style.setProperty("--p", String(progress));
  }

  function refreshQueueUi() {
    const waiting = queue.filter((q) => q.state === "waiting" || q.state === "failed");
    queueActions.hidden = queue.length === 0;
    uploadButton.disabled = running || waiting.length === 0;
    uploadButton.textContent = waiting.length ? `Upload ${plural(waiting.length, "photo")}` : "Upload";
    clearButton.disabled = running;
    summary.textContent = running ? `Uploading ${Math.min(run.done + 1, run.total)} of ${run.total}` : "";
  }

  function addFiles(files) {
    const list = [...files];
    const bad = list.filter((f) => !OK_TYPES.includes(f.type));
    if (bad.length) toast(`${plural(bad.length, "file")} skipped. Only JPEG, PNG, WebP or AVIF photos can be uploaded.`, "error");
    list.filter((f) => OK_TYPES.includes(f.type)).forEach((file) => {
      const thumb = el("img", { class: "queue-thumb", alt: "" });
      const title = el("input", { class: "input", type: "text", maxlength: "200", placeholder: "Title (optional)", "aria-label": `Title for ${file.name}` });
      const bar = el("span");
      const stateEl = el("span", { class: "queue-state", text: "Ready" });
      const remove = el("button", { type: "button", class: "icon-btn", "aria-label": `Remove ${file.name}` }, icon("x"));
      const node = el("li", { class: "queue-item", "data-state": "waiting" },
        thumb,
        el("div", { class: "queue-main" }, el("span", { class: "queue-name", text: file.name }), title, el("div", { class: "queue-progress" }, bar)),
        el("div", { class: "queue-side" }, stateEl, remove));
      const item = { file, node, title, bar, stateEl, state: "waiting" };
      remove.addEventListener("click", () => {
        if (running && item.state === "uploading") return;
        queue = queue.filter((q) => q !== item);
        leave(node, refreshQueueUi);
        if (thumb.src) URL.revokeObjectURL(thumb.src);
      });
      queue.push(item);
      queueEl.append(node);
      // A small preview, made off the main page so big photos don't stall it.
      resize(file, 240, 0.7).then((b) => { thumb.src = URL.createObjectURL(b); }).catch(() => {});
    });
    refreshQueueUi();
  }

  fileInput.addEventListener("change", () => { addFiles(fileInput.files); fileInput.value = ""; });

  ["dragenter", "dragover"].forEach((t) => dropZone.addEventListener(t, (e) => {
    e.preventDefault();
    dropZone.classList.add("is-over");
  }));
  ["dragleave", "drop"].forEach((t) => dropZone.addEventListener(t, (e) => {
    e.preventDefault();
    if (t === "dragleave" && dropZone.contains(e.relatedTarget)) return;
    dropZone.classList.remove("is-over");
  }));
  dropZone.addEventListener("drop", (e) => { if (e.dataTransfer) addFiles(e.dataTransfer.files); });
  // Stop a photo dropped next to the box from opening in the tab.
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());

  clearButton.addEventListener("click", () => {
    queue.forEach((q) => { leave(q.node); const t = q.node.querySelector("img"); if (t && t.src) URL.revokeObjectURL(t.src); });
    queue = [];
    refreshQueueUi();
  });

  uploadButton.addEventListener("click", async () => {
    const gallery = chosenGallery();
    if (!gallery) { toast("Choose a gallery first.", "error"); galleryDropdown.focus(); return; }
    if (!GALLERY_RE.test(gallery)) { toast("Gallery names can only use a to z, 0 to 9, - and _.", "error"); galleryInput.focus(); return; }

    running = true;
    uploadButton.classList.add("is-busy");
    run.done = 0;
    run.total = queue.filter((q) => q.state !== "done").length;
    refreshQueueUi();
    let okCount = 0;
    let failCount = 0;

    // One at a time: the photo list on the server is rewritten on every upload.
    for (const item of queue) {
      if (item.state === "done") continue;
      if (!token) break;
      try {
        setState(item, "resizing", "Preparing", 0.05);
        const blob = await resize(item.file, 2560, 0.85);
        const ext = blob.type === "image/webp" ? "webp" : "jpg";
        const form = new FormData();
        form.append("gallery", gallery);
        form.append("title", item.title.value.trim());
        form.append("image", new File([blob], item.file.name.replace(/\.[^.]+$/, "") + "." + ext, { type: blob.type }));
        setState(item, "uploading", "Uploading", 0.1);
        const { ok, data } = await uploadForm(form, (p) => setState(item, "uploading", `${Math.round(p * 100)}%`, 0.1 + p * 0.85));
        if (!ok || !data.success) throw new Error(data.error || "Upload failed");
        setState(item, "done", "Uploaded", 1);
        item.title.disabled = true;
        okCount++;
        const entry = data.image || { id: Date.now(), gallery, title: item.title.value.trim(), image_url: data.url };
        if (!entry.image_url) entry.image_url = data.url;
        images.push(entry);
        addedIds.add(entry.id);
        run.done++;
        refreshQueueUi();
      } catch (err) {
        failCount++;
        setState(item, "failed", "Failed", 1);
        item.stateEl.title = String(err.message || err);
        run.done++;
      }
    }

    running = false;
    uploadButton.classList.remove("is-busy");
    localStorage.setItem(GALLERY_KEY, gallery);
    if (galleryDropdown.value === NEW && okCount) { galleryInput.value = ""; }
    fillGalleryDropdown();
    if (okCount) galleryDropdown.value = gallery;
    newGalleryField.hidden = galleryDropdown.value !== NEW;
    renderChips();
    renderLibrary();
    refreshQueueUi();
    if (okCount) toast(`${plural(okCount, "photo")} added to ${gallery}.`, "good");
    if (okCount) { checkPagePrompt(gallery); renderPages(); }
    if (failCount) toast(`${plural(failCount, "photo")} didn't upload. Hover "Failed" for the reason, then press Upload to try again.`, "error");
    // Clear finished rows after a moment so the list stays tidy.
    setTimeout(() => {
      queue.filter((q) => q.state === "done").forEach((q) => leave(q.node));
      queue = queue.filter((q) => q.state !== "done");
      refreshQueueUi();
    }, 2500);
  });

  /* ---------- Library ---------- */

  const library = $("library");
  const libraryEmpty = $("libraryEmpty");
  const libraryCount = $("libraryCount");
  const chips = $("galleryChips");
  const searchInput = $("searchInput");
  const sortSelect = $("deleteSortBy");
  const addedIds = new Set();

  function skeleton(n = 8) {
    library.replaceChildren(...Array.from({ length: n }, () => el("li", { class: "tile-skeleton", "aria-hidden": "true" })));
  }

  async function loadLibrary() {
    skeleton();
    try {
      images = await getJSON("/api/images");
    } catch {
      library.replaceChildren();
      toast("Couldn't load your photos. Refresh the page to try again.", "error");
      return;
    }
    fillGalleryDropdown();
    renderChips();
    renderLibrary();
  }

  function renderChips() {
    const names = galleryNames();
    if (filter && !names.includes(filter)) filter = "";
    const make = (value, label, n) => {
      const b = el("button", { type: "button", class: "chip", "aria-pressed": String(filter === value) }, label, el("span", { text: String(n) }));
      b.addEventListener("click", () => {
        filter = value;
        chips.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c === b)));
        renderLibrary();
      });
      return b;
    };
    chips.replaceChildren(make("", "All", images.length), ...names.map((g) => make(g, g, images.filter((i) => i.gallery === g).length)));
    libraryCount.textContent = `(${images.length})`;
  }

  function visibleImages() {
    const q = searchInput.value.trim().toLowerCase();
    let rows = images.filter((i) => (!filter || i.gallery === filter) && (!q || (i.title || "").toLowerCase().includes(q) || i.gallery.includes(q)));
    const sort = sortSelect.value;
    rows = [...rows].sort((a, b) =>
      sort === "id_asc" ? a.id - b.id
        : sort === "order" ? a.gallery.localeCompare(b.gallery) || (a.sort_order || 0) - (b.sort_order || 0) || a.id - b.id
        : b.id - a.id);
    return rows;
  }

  function tile(img, n) {
    const pic = el("img", { class: "tile-img", alt: img.title || `Photo in ${img.gallery}`, loading: "lazy", decoding: "async" });
    pic.addEventListener("load", () => pic.classList.add("is-loaded"), { once: true });
    pic.addEventListener("error", () => pic.classList.add("is-loaded"), { once: true });
    if (typeof img.image_url === "string" && img.image_url.startsWith(PHOTOS_API + "/img/")) pic.src = img.image_url;

    const del = el("button", { type: "button", class: "icon-btn tile-delete", "aria-label": `Delete ${img.title || "this photo"} from ${img.gallery}` }, icon("bin"));
    const li = el("li", { class: `tile${addedIds.has(img.id) ? " is-new" : ""}` },
      pic,
      el("div", { class: "tile-body" },
        el("div", { class: "tile-text" },
          el("span", { class: "tile-gallery", text: img.gallery }),
          el("span", { class: "tile-title", text: img.title || "Untitled" })),
        del));
    li.style.setProperty("--n", String(Math.min(n, 24)));

    let timer = null;
    const disarm = () => {
      clearTimeout(timer);
      del.classList.remove("is-armed");
      del.replaceChildren(icon("bin"));
    };
    del.addEventListener("click", async () => {
      if (!del.classList.contains("is-armed")) {
        del.classList.add("is-armed");
        del.textContent = "Delete?";
        timer = setTimeout(disarm, 3500);
        return;
      }
      clearTimeout(timer);
      li.classList.add("is-leaving");
      try {
        const { res, data } = await postJSON("/api/delete", { id: img.id });
        if (!res.ok || !data.success) throw new Error(data.error || "Delete failed");
        images = images.filter((i) => i.id !== img.id);
        li.remove();
        renderChips();
        fillGalleryDropdown();
        renderPages();
        libraryEmpty.hidden = library.children.length > 0;
        toast("Photo deleted.", "good");
      } catch (err) {
        li.classList.remove("is-leaving");
        disarm();
        if (token) toast(`Couldn't delete: ${err.message}`, "error");
      }
    });
    return li;
  }

  function renderLibrary() {
    const rows = visibleImages();
    library.replaceChildren(...rows.map((img, n) => tile(img, n)));
    libraryEmpty.hidden = rows.length > 0;
  }

  let searchTimer = null;
  searchInput.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderLibrary, 150); });
  sortSelect.addEventListener("change", renderLibrary);


  /* ---------- Pages ---------- */

  const BUILT_IN = Object.fromEntries(EVENTS.map((e) => [e.slug, e]));
  const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const pageList = $("pageList");
  const pageCount = $("pageCount");
  const pagesNote = $("pagesNote");
  const newPageButton = $("newPageButton");
  const editor = $("pageEditor");
  const f = {
    title: $("pTitle"), year: $("pYear"), kind: $("pKind"), gear: $("pGear"), blurb: $("pBlurb"),
    gallery: $("pGallery"), slug: $("pSlug"), listed: $("pListed"), featured: $("pFeatured"),
  };
  const coverGrid = $("coverGrid");
  const coverEmpty = $("coverEmpty");
  const editorError = $("editorError");
  const saveButton = $("savePageButton");
  const removeButton = $("removePageButton");
  let records = [];          // pages saved on the photo API
  let pagesReady = false;    // false until the photo server answers /api/pages
  let editing = null;        // { slug, isNew, builtIn, local }
  let cover = "";
  let slugTouched = false;

  function pageUrl(slug) {
    return BUILT_IN[slug] ? `/portfolio/collections/${slug}.html` : `/portfolio/gallery.html?g=${encodeURIComponent(slug)}`;
  }

  function keyFromUrl(u) {
    const base = PHOTOS_API + "/img/";
    return typeof u === "string" && u.startsWith(base) ? decodeURI(u.slice(base.length)) : "";
  }

  // Built-in pages with any saved changes laid over them, then pages made here.
  function allPages() {
    const rec = Object.fromEntries(records.map((r) => [r.slug, r]));
    const out = EVENTS.map((e, i) => {
      const r = rec[e.slug];
      return {
        slug: e.slug, builtIn: true, saved: !!r, local: !!e.photos, i,
        title: r ? r.title : e.title,
        year: r ? r.year : e.year,
        kind: r ? r.kind : e.kind,
        gear: r ? r.gear : e.gear,
        blurb: r ? r.blurb || "" : "",
        gallery: e.photos ? "" : (r && r.gallery) || e.r2 || "",
        cover: r && r.cover ? r.cover : e.cover || "",
        coverUrl: r && r.cover_url ? r.cover_url : e.cover || "",
        hidden: r ? !!r.hidden : !!e.unlisted,
        featured: r ? !!r.featured : !!e.featured,
        order: r ? r.order || 0 : 0,
        count: e.photos ? e.photos.length : null,
      };
    });
    records.filter((r) => !BUILT_IN[r.slug]).forEach((r, n) => out.push({
      slug: r.slug, builtIn: false, saved: true, local: false, i: EVENTS.length + n,
      title: r.title, year: r.year, kind: r.kind, gear: r.gear, blurb: r.blurb || "",
      gallery: r.gallery || "", cover: r.cover || "", coverUrl: r.cover_url || "",
      hidden: !!r.hidden, featured: !!r.featured, order: r.order || 0, count: null,
    }));
    return out;
  }

  function photosIn(gallery) { return images.filter((i) => i.gallery === gallery); }

  async function loadPages() {
    pageList.replaceChildren(...Array.from({ length: 3 }, () => el("li", { class: "page-skeleton", "aria-hidden": "true" })));
    try {
      const res = await fetch(`${PHOTOS_API}/api/pages`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      records = Array.isArray(data) ? data : [];
      pagesReady = true;
      pagesNote.hidden = true;
    } catch {
      records = [];
      pagesReady = false;
      pagesNote.hidden = false;
      pagesNote.textContent = "Making and editing pages needs the latest photo server. Once it's updated, you can do it here.";
    }
    newPageButton.disabled = !pagesReady;
    renderPages();
    checkPagePrompt();
  }

  function renderPages() {
    const pages = allPages().sort((a, b) => (b.year || 0) - (a.year || 0) || a.order - b.order || a.i - b.i);
    pageCount.textContent = `(${pages.length})`;
    const kinds = [...new Set(pages.map((p) => p.kind).filter(Boolean))].sort();
    $("kindList").replaceChildren(...kinds.map((k) => el("option", { value: k })));
    pageList.replaceChildren(...pages.map((p, n) => pageRow(p, n)));
  }

  function pageRow(p, n) {
    const count = p.local ? p.count : photosIn(p.gallery).length;
    const thumb = el("span", { class: "page-thumb" });
    if (p.coverUrl) {
      const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
      img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
      img.src = p.coverUrl;
      thumb.append(img);
    }
    const tags = el("span", { class: "page-tags" },
      p.hidden ? el("span", { class: "tag", text: "Hidden" }) : null,
      p.featured && !p.hidden ? el("span", { class: "tag tag-accent", text: "Home page" }) : null,
      !p.local && !p.gallery ? el("span", { class: "tag tag-warn", text: "No photos" }) : null);
    const edit = el("button", { type: "button", class: "btn btn-quiet btn-small", text: "Edit" });
    edit.disabled = !pagesReady;
    edit.addEventListener("click", () => openEditor(p));
    const li = el("li", { class: "page-row" },
      thumb,
      el("div", { class: "page-text" },
        el("span", { class: "page-name", text: `${p.title}${p.year ? " " + p.year : ""}` }),
        el("span", { class: "page-meta", text: [p.kind, plural(count || 0, "photo")].filter(Boolean).join(", ") }),
        tags),
      el("div", { class: "page-actions" },
        el("a", { class: "btn btn-quiet btn-small", href: pageUrl(p.slug), target: "_blank", rel: "noopener", text: "View" }),
        edit));
    li.style.setProperty("--n", String(Math.min(n, 20)));
    return li;
  }

  function slugify(t) {
    return t.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  }

  function suggestSlug() {
    if (!editing || !editing.isNew || slugTouched) return;
    const base = slugify([f.title.value, f.year.value].filter(Boolean).join(" "));
    f.slug.value = base;
    showSlugHint();
  }

  function slugTaken(slug) { return allPages().some((p) => p.slug === slug); }

  function showSlugHint() {
    const hint = $("pSlugHint");
    const slug = f.slug.value;
    if (!slug) { hint.textContent = "Fills in from the title."; return; }
    if (editing && editing.isNew && slugTaken(slug)) { hint.textContent = "Another page already uses this address."; return; }
    hint.textContent = `${location.host}${pageUrl(slug)}`;
  }

  function fillGallerySelect(selected) {
    const names = galleryNames();
    f.gallery.replaceChildren(
      el("option", { value: "", text: names.length ? "Choose a gallery" : "No galleries yet" }),
      ...names.map((g) => el("option", { value: g, text: `${g} (${photosIn(g).length})` })));
    if (selected && !names.includes(selected)) f.gallery.append(el("option", { value: selected, text: `${selected} (0)` }));
    f.gallery.value = selected || "";
  }

  // Cover choices: the gallery's photos, or the site's own photos for older built-in pages.
  function coverChoices(p) {
    if (editing && editing.local) {
      const e = BUILT_IN[editing.slug];
      const list = e.photos.map((ph) => ({ value: `/photos/${e.slug}/${ph.n}-960.webp`, src: `/photos/${e.slug}/${ph.n}-960.webp` }));
      if (e.cover && !list.some((c) => c.value === e.cover)) list.unshift({ value: e.cover, src: e.cover });
      return list;
    }
    const list = photosIn(f.gallery.value).map((i) => ({ value: i.key || keyFromUrl(i.image_url), src: i.image_url })).filter((c) => c.value);
    const current = p && p.cover;
    if (current && current.startsWith("/photos/") && !list.some((c) => c.value === current)) list.unshift({ value: current, src: current });
    return list;
  }

  function renderCovers(p) {
    const list = coverChoices(p);
    if (cover && cover.startsWith(PHOTOS_API)) cover = keyFromUrl(cover);
    if (!list.some((c) => c.value === cover)) cover = list.length ? list[0].value : "";
    coverEmpty.hidden = list.length > 0;
    coverGrid.replaceChildren(...list.map((c, n) => {
      const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
      img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
      if (c.src.startsWith(PHOTOS_API + "/img/") || c.src.startsWith("/photos/")) img.src = c.src;
      const b = el("button", { type: "button", class: "cover-option", "aria-pressed": String(c.value === cover), "aria-label": `Use photo ${n + 1} as the cover` }, img);
      b.addEventListener("click", () => {
        cover = c.value;
        coverGrid.querySelectorAll(".cover-option").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      });
      return el("li", {}, b);
    }));
  }

  function openEditor(p, preset = {}) {
    if (!pagesReady) return;
    editing = p
      ? { slug: p.slug, isNew: false, builtIn: p.builtIn, saved: p.saved, local: p.local, order: p.order }
      : { slug: "", isNew: true, builtIn: false, saved: false, local: false, order: 0 };
    slugTouched = false;
    $("editorTitle").textContent = p ? `Edit ${p.title}` : "New page";
    f.title.value = p ? p.title : preset.title || "";
    f.year.value = p && p.year ? p.year : preset.year || "";
    f.kind.value = p ? p.kind || "" : "";
    f.gear.value = p ? p.gear || "" : "";
    f.blurb.value = p ? p.blurb || "" : "";
    f.listed.checked = p ? !p.hidden : true;
    f.featured.checked = p ? p.featured : false;
    f.slug.value = p ? p.slug : "";
    f.slug.readOnly = !!p;
    fillGallerySelect(p ? p.gallery : preset.gallery || "");
    f.gallery.disabled = editing.local;
    f.gallery.hidden = editing.local;
    $("pGalleryNote").hidden = !editing.local;
    cover = p ? p.cover : "";
    renderCovers(p);
    if (editing.isNew) suggestSlug();
    showSlugHint();
    removeButton.hidden = !editing.saved;
    removeButton.textContent = editing.builtIn ? "Undo my changes" : "Delete page";
    disarmRemove();
    editorError.hidden = true;
    editor.hidden = false;
    editor.classList.remove("is-opening");
    void editor.offsetWidth;
    editor.classList.add("is-opening");
    editor.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    f.title.focus({ preventScroll: true });
  }

  function closeEditor() {
    if (editor.hidden) return;
    editing = null;
    leaveEditor();
  }

  function leaveEditor() {
    editor.classList.add("is-closing");
    const done = () => { editor.hidden = true; editor.classList.remove("is-closing", "is-opening"); };
    editor.addEventListener("animationend", done, { once: true });
    setTimeout(done, 400);
  }

  newPageButton.addEventListener("click", () => openEditor(null));
  $("cancelPageButton").addEventListener("click", closeEditor);
  f.title.addEventListener("input", suggestSlug);
  f.year.addEventListener("input", suggestSlug);
  f.gallery.addEventListener("change", () => { cover = ""; renderCovers(null); });
  f.slug.addEventListener("input", () => {
    slugTouched = true;
    const v = f.slug.value.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "");
    if (v !== f.slug.value) f.slug.value = v;
    showSlugHint();
  });

  function editorFailed(message) {
    editorError.textContent = message;
    editorError.hidden = false;
  }

  editor.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!editing) return;
    const title = f.title.value.trim();
    const slug = f.slug.value.trim();
    const year = f.year.value.trim();
    if (!title) { editorFailed("Give the page a title."); f.title.focus(); return; }
    if (year && !/^\d{4}$/.test(year)) { editorFailed("Year must be a number like 2026."); f.year.focus(); return; }
    if (!SLUG_RE.test(slug)) { editorFailed("The page address can only use a-z, 0-9, - and _."); f.slug.focus(); return; }
    if (editing.isNew && slugTaken(slug)) { editorFailed("Another page already uses this address. Change it and try again."); f.slug.focus(); return; }
    if (!editing.local && !f.gallery.value) { editorFailed("Choose which gallery the photos come from."); f.gallery.focus(); return; }
    editorError.hidden = true;
    saveButton.classList.add("is-busy");
    saveButton.disabled = true;
    try {
      const { res, data } = await postJSON("/api/pages/save", {
        create: editing.isNew,
        slug, title,
        year: year ? Number(year) : null,
        kind: f.kind.value.trim(),
        gear: f.gear.value.trim(),
        blurb: f.blurb.value.trim(),
        gallery: editing.local ? "" : f.gallery.value,
        cover,
        hidden: !f.listed.checked,
        featured: f.featured.checked,
        order: editing.order || 0,
      });
      if (!res.ok || !data.success) throw new Error(data.error || "Couldn't save the page.");
      records = records.filter((r) => r.slug !== data.page.slug).concat(data.page);
      const wasNew = editing.isNew;
      editing = null;
      leaveEditor();
      renderPages();
      checkPagePrompt();
      toast(wasNew ? `Page made. It's on the site within a minute.` : "Page saved. Changes show on the site within a minute.", "good");
      const row = [...pageList.children].find((li) => li.querySelector(".page-name").textContent.startsWith(title));
      if (row) row.classList.add("is-new");
    } catch (err) {
      if (token) editorFailed(err.message);
    } finally {
      saveButton.classList.remove("is-busy");
      saveButton.disabled = false;
    }
  });

  let removeTimer = null;
  function disarmRemove() {
    clearTimeout(removeTimer);
    removeButton.classList.remove("is-armed");
    if (editing) removeButton.textContent = editing.builtIn ? "Undo my changes" : "Delete page";
  }
  removeButton.addEventListener("click", async () => {
    if (!editing) return;
    if (!removeButton.classList.contains("is-armed")) {
      removeButton.classList.add("is-armed");
      removeButton.textContent = editing.builtIn ? "Tap again to undo" : "Tap again to delete";
      removeTimer = setTimeout(disarmRemove, 3500);
      return;
    }
    clearTimeout(removeTimer);
    removeButton.classList.add("is-busy");
    try {
      const slug = editing.slug;
      const builtIn = editing.builtIn;
      const { res, data } = await postJSON("/api/pages/delete", { slug });
      if (!res.ok || !data.success) throw new Error(data.error || "Couldn't remove the page.");
      records = records.filter((r) => r.slug !== slug);
      editing = null;
      leaveEditor();
      renderPages();
      checkPagePrompt();
      toast(builtIn ? "Changes undone. The page is back to how it was." : "Page deleted. Its photos are still in the gallery.", "good");
    } catch (err) {
      if (token) editorFailed(err.message);
      disarmRemove();
    } finally {
      removeButton.classList.remove("is-busy");
    }
  });

  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !editor.hidden) closeEditor(); });

  // After uploading to a gallery that has no page yet, offer to make one.
  const pagePrompt = $("pagePrompt");
  let promptGallery = "";
  function checkPagePrompt(gallery = promptGallery) {
    promptGallery = gallery;
    const hasPage = allPages().some((p) => p.gallery === gallery);
    pagePrompt.hidden = !pagesReady || !gallery || hasPage || photosIn(gallery).length === 0;
    if (!pagePrompt.hidden) $("pagePromptText").textContent = `${gallery} doesn't have a page yet, so its photos aren't on the site.`;
  }
  $("pagePromptButton").addEventListener("click", () => {
    const m = promptGallery.match(/^(.*?)[-_]?((?:19|20)\d\d)$/);
    const words = (m ? m[1] : promptGallery).replace(/[-_]+/g, " ").trim();
    openEditor(null, {
      gallery: promptGallery,
      title: words.replace(/\b\w/g, (c) => c.toUpperCase()),
      year: m ? m[2] : "",
    });
  });

  /* ---------- Start ---------- */

  if (token && tokenStillGood(token)) showPanel();
  else { if (token) sessionStorage.removeItem(TOKEN_KEY); token = ""; showLogin(""); }
})();
