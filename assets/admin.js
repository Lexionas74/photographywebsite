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
  let pagesLoaded = Promise.resolve();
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

  // Lists and covers use the small copy of a photo.
  function small(u) {
    return typeof u === "string" && u.startsWith(PHOTOS_API + "/img/") ? `${u}?size=small` : u;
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
      worker = new Worker("/assets/resize-worker.js?v=20261224a");
      worker.onmessage = (ev) => {
        const job = jobs.get(ev.data.id);
        if (!job) return;
        jobs.delete(ev.data.id);
        ev.data.ok ? job.resolve(ev.data.blob) : job.reject(new Error(ev.data.error));
      };
      worker.onerror = () => { worker = null; };
    }
  } catch { worker = null; }

  async function resizeOnPage(file, maxSide, quality, maxWidth = Infinity) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height), maxWidth / bitmap.width);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * scale));
    c.height = Math.max(1, Math.round(bitmap.height * scale));
    c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
    let blob = await new Promise((r) => c.toBlob(r, "image/webp", quality));
    if (!blob || blob.type !== "image/webp") blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
    return blob;
  }

  function resize(file, maxSide, quality = 0.85, maxWidth = Infinity) {
    if (!worker) return resizeOnPage(file, maxSide, quality, maxWidth);
    return new Promise((resolve, reject) => {
      const id = ++jobId;
      jobs.set(id, { resolve, reject });
      worker.postMessage({ id, file, maxSide, quality, maxWidth });
    }).catch(() => resizeOnPage(file, maxSide, quality, maxWidth));
  }

  // The copy that galleries and covers show: 960 px wide, like the photos built into the site.
  const FULL_SIDE = 2560;
  const SMALL_WIDTH = 960;
  function makeSmall(file) { return resize(file, FULL_SIDE, 0.8, SMALL_WIDTH); }
  function asFile(blob, name) {
    return new File([blob], `${name}.${blob.type === "image/webp" ? "webp" : "jpg"}`, { type: blob.type });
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
    $("adminNav").hidden = true;
    loginSection.hidden = false;
    loginError.hidden = !message;
    loginError.textContent = message || "";
    passwordInput.focus();
  }

  function showPanel() {
    loginSection.hidden = true;
    panel.hidden = false;
    logoutButton.hidden = false;
    $("adminNav").hidden = false;
    route();
    pagesLoaded = loadLibrary().then(loadPages);
    pagesLoaded.then(fillSmallCopies);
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
        const blob = await resize(item.file, FULL_SIDE, 0.85);
        const smallBlob = await makeSmall(blob).catch(() => null); // if this fails, it's made at the next login
        const form = new FormData();
        form.append("gallery", gallery);
        form.append("title", item.title.value.trim());
        form.append("image", asFile(blob, item.file.name.replace(/\.[^.]+$/, "")));
        if (smallBlob) form.append("small", asFile(smallBlob, "small"));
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

  /* ---------- Small copies for photos uploaded before they existed ---------- */

  let filling = false;
  async function fillSmallCopies() {
    if (filling || !token) return;
    filling = true;
    const note = $("smallNote");
    let made = 0;
    let failed = 0;
    let inARow = 0;
    let missing = [];
    try {
      const res = await fetch(`${PHOTOS_API}/api/small`, { headers: authHeaders(), cache: "no-store" });
      missing = res.ok ? (await res.json()).missing || [] : []; // an older photo server doesn't have this yet
      for (const [n, m] of missing.entries()) {
        if (!token || inARow >= 3) break; // logged out, or nothing is getting through
        note.hidden = false;
        note.textContent = `Making small copies so your galleries load faster: ${n + 1} of ${missing.length}. Keep this page open.`;
        try {
          const photo = await fetch(m.image_url);
          if (!photo.ok) throw new Error(`HTTP ${photo.status}`);
          const form = new FormData();
          form.append("id", String(m.id));
          form.append("image", asFile(await makeSmall(await photo.blob()), "small"));
          const up = await fetch(`${PHOTOS_API}/api/small`, { method: "POST", headers: authHeaders(), body: form });
          if (up.status === 404) continue; // the photo was deleted in the meantime
          if (!up.ok) throw new Error(`HTTP ${up.status}`);
          made++;
          inARow = 0;
        } catch { failed++; inARow++; }
      }
    } catch { /* photo server not reachable: tries again at the next login */ }
    note.hidden = true;
    filling = false;
    if (made) toast(`Small copies made for ${plural(made, "photo")}. Your galleries load faster now.`, "good");
    if (failed) toast(`Some small copies couldn't be made. Reload this page to try those again.`, "error");
  }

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
    if (typeof img.image_url === "string" && img.image_url.startsWith(PHOTOS_API + "/img/")) pic.src = small(img.image_url);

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
    reorderButton.disabled = !pagesReady;
    renderPages();
    checkPagePrompt();
  }

  function renderPages() {
    const pages = allPages().sort((a, b) => (b.year || 0) - (a.year || 0) || a.order - b.order || a.i - b.i);
    pageCount.textContent = `(${pages.length})`;
    const kinds = [...new Set(pages.map((p) => p.kind).filter(Boolean))].sort();
    $("kindList").replaceChildren(...kinds.map((k) => el("option", { value: k })));
    pageList.replaceChildren(...pages.map((p, n) => pageRow(p, n)));
    fillHome();
  }

  function pageRow(p, n) {
    const count = p.local ? p.count : photosIn(p.gallery).length;
    const thumb = el("span", { class: "page-thumb" });
    if (p.coverUrl) {
      const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
      img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
      img.src = small(p.coverUrl);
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

  /* ---------- Reorder pages ---------- */

  // Pages show on the Portfolio page grouped by year (newest first), and in this order inside
  // each year. Saving gives every page in a year you changed an order number of 10, 20, 30...
  const reorderButton = $("reorderButton");
  const reorderList = $("reorderList");
  const reorderBar = $("reorderBar");
  const saveOrderButton = $("saveOrderButton");
  const R2_COVER_RE = /^[a-z0-9_-]{1,64}\/\d{1,16}\.(jpg|png|webp|avif)$/;
  const SITE_COVER_RE = /^\/photos\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.(jpg|jpeg|png|webp|avif)$/;
  let reordering = false;
  const touched = new Set();   // year groups you moved something in

  const ARROWS = { up: "M12 19V5M6 11l6-6 6 6", down: "M12 5v14M6 13l6 6 6-6", grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" };
  function arrow(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", ARROWS[name]);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", name === "grip" ? "3" : "1.75");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    return svg;
  }

  const sortedPages = () => allPages().sort((a, b) => (b.year || 0) - (a.year || 0) || a.order - b.order || a.i - b.i);
  const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Moves rows with a short slide, so you can see where everything went.
  function slide(list, change, skip) {
    const rows = [...list.children].filter((r) => r !== skip);
    const before = new Map(rows.map((r) => [r, r.getBoundingClientRect().top]));
    change();
    if (reduceMotion()) return;
    rows.forEach((r) => {
      const d = before.get(r) - r.getBoundingClientRect().top;
      if (d) r.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.2, 0.7, 0.1, 1)" });
    });
  }

  function markMoved(list) {
    touched.add(list.dataset.year);
    saveOrderButton.disabled = false;
    updateArrows(list);
  }

  function updateArrows(list) {
    const rows = [...list.children];
    rows.forEach((r, n) => {
      r.querySelector("[data-move=up]").disabled = n === 0;
      r.querySelector("[data-move=down]").disabled = n === rows.length - 1;
      r.querySelector(".order-pos").textContent = String(n + 1);
    });
  }

  function move(row, dir) {
    const list = row.parentElement;
    const other = dir < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!other) return;
    slide(list, () => (dir < 0 ? list.insertBefore(row, other) : list.insertBefore(other, row)));
    row.classList.remove("is-bumped");
    void row.offsetWidth;
    row.classList.add("is-bumped");
    markMoved(list);
  }

  function orderRow(p) {
    const thumb = el("span", { class: "page-thumb" });
    if (p.coverUrl) {
      const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
      img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
      img.src = small(p.coverUrl);
      thumb.append(img);
    }
    const grip = el("button", { type: "button", class: "grip", "aria-label": `Drag to move ${p.title}` }, arrow("grip"));
    const up = el("button", { type: "button", class: "icon-btn", "data-move": "up", "aria-label": `Move ${p.title} up` }, arrow("up"));
    const down = el("button", { type: "button", class: "icon-btn", "data-move": "down", "aria-label": `Move ${p.title} down` }, arrow("down"));
    const row = el("li", { class: `order-row${p.hidden ? " is-hidden-page" : ""}`, "data-slug": p.slug },
      grip,
      el("span", { class: "order-pos" }),
      thumb,
      el("span", { class: "page-text" },
        el("span", { class: "page-name", text: p.title }),
        el("span", { class: "page-meta", text: p.hidden ? "Hidden, so not on the Portfolio page" : p.kind || "" })),
      el("span", { class: "order-arrows" }, up, down));
    up.addEventListener("click", () => move(row, -1));
    down.addEventListener("click", () => move(row, 1));
    grip.addEventListener("pointerdown", (ev) => drag(ev, row, grip));
    grip.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
        ev.preventDefault();
        move(row, ev.key === "ArrowUp" ? -1 : 1);
        grip.focus();
      }
    });
    return row;
  }

  // Drag with a mouse, finger or pen. The row follows the pointer and the others slide out of the way.
  function drag(ev, row, grip) {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const list = row.parentElement;
    row.classList.add("is-dragging");
    list.classList.add("is-sorting");
    let startY = ev.clientY + window.scrollY;   // page position, so scrolling mid-drag keeps the row under the finger
    let lastY = ev.clientY;
    let dy = 0;
    let moved = false;
    let scrollTimer = 0;
    const mid = (r) => r.offsetTop + r.offsetHeight / 2;   // layout position, ignores the slide animation

    const place = () => {
      dy = lastY + window.scrollY - startY;
      for (;;) {
        const centre = row.offsetTop + dy + row.offsetHeight / 2;
        const next = row.nextElementSibling;
        const prev = row.previousElementSibling;
        let change = null;
        if (next && centre > mid(next)) change = () => list.insertBefore(next, row);
        else if (prev && centre < mid(prev)) change = () => list.insertBefore(prev, row.nextElementSibling);   // move the other row, so the dragged one keeps the pointer
        if (!change) break;
        const was = row.offsetTop;
        slide(list, change, row);
        startY += row.offsetTop - was;   // keep the row under the pointer after it changes place
        dy = lastY + window.scrollY - startY;
        moved = true;
      }
      row.style.transform = `translateY(${dy}px)`;
    };
    // Near the top or bottom of the screen, scroll the page so a long list can be dragged on a phone.
    const edgeScroll = () => {
      const bar = reorderBar.getBoundingClientRect().bottom;
      const top = Math.max(bar, 0) + 48;
      const bottom = window.innerHeight - 48;
      const step = lastY < top ? -Math.ceil((top - lastY) / 6) : lastY > bottom ? Math.ceil((lastY - bottom) / 6) : 0;
      if (step) {
        const before = window.scrollY;
        window.scrollBy(0, Math.max(-24, Math.min(24, step)));
        if (window.scrollY !== before) place();
      }
      scrollTimer = requestAnimationFrame(edgeScroll);
    };
    const onMove = (e) => { lastY = e.clientY; place(); };
    const onUp = () => {
      cancelAnimationFrame(scrollTimer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      row.style.transform = "";
      if (dy && !reduceMotion()) row.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(0.2, 0.7, 0.1, 1)" });
      row.classList.remove("is-dragging");
      list.classList.remove("is-sorting");
      if (moved) markMoved(list);
    };
    scrollTimer = requestAnimationFrame(edgeScroll);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function startReorder() {
    if (!pagesReady || reordering) return;
    closeEditor();
    reordering = true;
    touched.clear();
    const pages = sortedPages();
    const years = [...new Set(pages.map((p) => p.year || 0))];
    reorderList.replaceChildren(...years.map((y, n) => {
      const list = el("ol", { class: "order-list", "data-year": String(y), "aria-label": `Pages from ${y || "no year"}` },
        ...pages.filter((p) => (p.year || 0) === y).map(orderRow));
      const group = el("li", { class: "order-group" }, el("h3", { class: "order-year", text: y ? String(y) : "Other" }), list);
      group.style.setProperty("--n", String(Math.min(n, 12)));
      return group;
    }));
    reorderList.querySelectorAll(".order-list").forEach(updateArrows);
    saveOrderButton.disabled = true;
    pageList.hidden = true;
    reorderList.hidden = false;
    reorderBar.hidden = false;
    reorderButton.hidden = true;
    newPageButton.hidden = true;
  }

  function stopReorder() {
    reordering = false;
    reorderList.hidden = true;
    reorderBar.hidden = true;
    pageList.hidden = false;
    reorderButton.hidden = false;
    newPageButton.hidden = false;
    renderPages();
  }

  function coverForSave(p) {
    let c = p.cover || "";
    if (c.startsWith(PHOTOS_API)) c = keyFromUrl(c);
    return R2_COVER_RE.test(c) || SITE_COVER_RE.test(c) ? c : "";
  }

  saveOrderButton.addEventListener("click", async () => {
    const bySlug = Object.fromEntries(allPages().map((p) => [p.slug, p]));
    const changes = [];
    reorderList.querySelectorAll(".order-list").forEach((list) => {
      if (!touched.has(list.dataset.year)) return;
      [...list.children].forEach((row, n) => {
        const p = bySlug[row.dataset.slug];
        const order = (n + 1) * 10;
        if (p && p.order !== order) changes.push({ p, order });
      });
    });
    if (!changes.length) { stopReorder(); return; }
    saveOrderButton.disabled = true;
    $("cancelOrderButton").disabled = true;
    let done = 0;
    try {
      for (const { p, order } of changes) {
        saveOrderButton.textContent = `Saving ${done + 1} of ${changes.length}`;
        const { res, data } = await postJSON("/api/pages/save", {
          slug: p.slug, title: p.title, year: p.year || null,
          kind: p.kind || "", gear: p.gear || "", blurb: p.blurb || "",
          gallery: p.local ? "" : p.gallery || "",
          cover: coverForSave(p),
          hidden: !!p.hidden, featured: !!p.featured, order,
        });
        if (!res.ok || !data.success) throw new Error(data.error || "Couldn't save the order.");
        records = records.filter((r) => r.slug !== data.page.slug).concat(data.page);
        done++;
      }
      stopReorder();
      toast("Order saved. Your Portfolio page shows it within a minute.", "good");
    } catch (err) {
      if (token) toast(`${err.message} ${done} of ${changes.length} pages were saved. Press Save order to try the rest.`, "error");
      saveOrderButton.disabled = false;
    } finally {
      saveOrderButton.textContent = "Save order";
      $("cancelOrderButton").disabled = false;
    }
  });

  reorderButton.addEventListener("click", startReorder);
  $("cancelOrderButton").addEventListener("click", stopReorder);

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
      if (c.src.startsWith(PHOTOS_API + "/img/") || c.src.startsWith("/photos/")) img.src = small(c.src);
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
    go("pages");
    openEditor(null, {
      gallery: promptGallery,
      title: words.replace(/\b\w/g, (c) => c.toUpperCase()),
      year: m ? m[2] : "",
    });
  });

  /* ---------- Start screen and sections ---------- */

  const views = { home: $("homeView"), photos: $("photosView"), pages: $("pagesView") };
  let current = null;

  function route() {
    const name = views[location.hash.slice(1)] ? location.hash.slice(1) : "home";
    if (name === current) return;
    if (current === "pages" && reordering) stopReorder();
    current = name;
    Object.entries(views).forEach(([k, v]) => { v.hidden = k !== name; });
    document.querySelectorAll("#adminNav a").forEach((a) => {
      if (a.dataset.view === name) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    window.scrollTo(0, 0);
  }

  function go(name) {
    if (location.hash !== `#${name}`) history.pushState(null, "", `#${name}`);
    route();
  }

  window.addEventListener("hashchange", route);
  window.addEventListener("popstate", route);

  function setArt(img, src) {
    if (!src || !(src.startsWith(PHOTOS_API + "/img/") || src.startsWith("/photos/"))) return;
    img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
    img.src = small(src);
  }

  // Fills the start screen with your latest photo, your newest page and a count of each.
  function fillHome() {
    const galleries = new Set(images.map((i) => i.gallery)).size;
    $("photoStat").textContent = images.length ? `${plural(images.length, "photo")} in ${galleries} ${galleries === 1 ? "gallery" : "galleries"}` : "No photos yet";
    const latest = images.reduce((a, b) => (!a || b.id > a.id ? b : a), null);
    if (latest) setArt($("uploadArt"), latest.image_url);
    const pages = allPages();
    const shown = pages.filter((p) => !p.hidden).length;
    $("pageStat").textContent = `${plural(pages.length, "page")}, ${shown} on your Portfolio`;
    const newest = sortedPages().find((p) => !p.hidden && p.coverUrl);
    if (newest) setArt($("pageArt"), newest.coverUrl);
  }

  $("chooseUpload").addEventListener("click", () => {
    go("photos");
    $("galleryDropdown").focus({ preventScroll: true });
  });
  $("chooseNewPage").addEventListener("click", () => {
    go("pages");
    pagesLoaded.then(() => { if (pagesReady) openEditor(null); });
  });
  $("chooseReorder").addEventListener("click", () => {
    go("pages");
    pagesLoaded.then(startReorder);
  });

  /* ---------- Start ---------- */

  if (token && tokenStillGood(token)) showPanel();
  else { if (token) sessionStorage.removeItem(TOKEN_KEY); token = ""; showLogin(""); }
})();
