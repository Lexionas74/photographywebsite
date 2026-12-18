// Stuart Clarkson Photography: builds the portfolio, galleries and photo viewer.
// Pages are plain HTML; this file fills in the parts that come from EVENTS
// (assets/events.js) and from the photo API. Everything is added with
// textContent / attributes, never as raw HTML, so no text can inject markup.
(function () {
  "use strict";

  const bySlug = Object.fromEntries(EVENTS.map((e) => [e.slug, e]));

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") node.textContent = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children) if (c) node.append(c);
    return node;
  }

  function eventUrl(e) {
    return `/portfolio/collections/${e.slug}.html`;
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
  }

  // Only accept photo links that point at our own photo API.
  function safeApiUrl(u) {
    return typeof u === "string" && u.startsWith(PHOTOS_API + "/img/") ? u : null;
  }

  let allApiImages = null;
  async function apiImages() {
    if (!allApiImages) {
      allApiImages = fetch(`${PHOTOS_API}/api/images`)
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);
    }
    return allApiImages;
  }

  async function galleryPhotos(e) {
    if (e.photos) {
      return e.photos.map((p) => ({
        grid: `/photos/${e.slug}/${p.n}-960.webp`,
        full: `/photos/${e.slug}/${p.n}-2000.webp`,
        w: p.w,
        h: p.h,
        title: "",
      }));
    }
    let images = [];
    try {
      const res = await fetch(`${PHOTOS_API}/api/images?gallery=${encodeURIComponent(e.r2)}`);
      if (res.ok) images = await res.json();
    } catch (err) {
      console.error("Couldn't load photos:", err);
    }
    return images
      .map((i) => ({ src: safeApiUrl(i.image_url), title: typeof i.title === "string" ? i.title : "" }))
      .filter((i) => i.src)
      .map((i) => ({ grid: i.src, full: i.src, w: null, h: null, title: i.title }));
  }

  /* ---------- Event cards (home and portfolio) ---------- */

  function eventCard(e, count, eager, showYear) {
    const meta = el("span", { class: "event-meta" },
      el("span", { text: showYear && e.year ? `${e.kind}, ${e.year}` : e.kind }),
      count === null ? null : el("span", { class: "event-count", text: plural(count, "photo") }));
    return el("li", { class: "event" },
      el("a", { href: eventUrl(e) },
        el("span", { class: "event-cover" },
          el("img", {
            src: e.cover, alt: "", width: 960, height: 640,
            loading: eager ? "eager" : "lazy", decoding: "async",
          })),
        el("span", { class: "event-title", text: e.title }),
        meta));
  }

  async function fillCounts(root) {
    const images = await apiImages();
    const counts = {};
    for (const i of images) counts[i.gallery] = (counts[i.gallery] || 0) + 1;
    root.querySelectorAll("[data-r2]").forEach((card) => {
      const n = counts[card.dataset.r2];
      if (n) card.querySelector(".event-meta").append(el("span", { class: "event-count", text: plural(n, "photo") }));
    });
  }

  function renderEventList(list, events, eagerFirst, showYear) {
    events.forEach((e, idx) => {
      const card = eventCard(e, e.photos ? e.photos.length : null, eagerFirst && idx < 3, showYear);
      if (e.r2) card.dataset.r2 = e.r2;
      list.append(card);
    });
    fillCounts(list);
  }

  function initHome() {
    const list = document.querySelector("[data-recent]");
    if (!list) return;
    const events = list.dataset.recent.split(",").map((s) => bySlug[s.trim()]).filter(Boolean);
    renderEventList(list, events, false, true);
  }

  function initPortfolio() {
    const root = document.querySelector("[data-portfolio]");
    if (!root) return;
    const listed = EVENTS.filter((e) => !e.unlisted);
    const years = [...new Set(listed.map((e) => e.year))].sort((a, b) => b - a);

    const groups = years.map((y) => {
      const list = el("ul", { class: "events" });
      renderEventList(list, listed.filter((e) => e.year === y), y === years[0]);
      const section = el("section", { class: "year-group", "data-year": y, "aria-labelledby": `y${y}` },
        el("h2", { id: `y${y}`, text: String(y) }), list);
      root.append(section);
      return section;
    });

    const sw = document.querySelector("[data-year-switch]");
    const buttons = ["all", ...years].map((y) =>
      el("button", { type: "button", "data-year": y, "aria-pressed": y === "all" ? "true" : "false", text: y === "all" ? "All years" : String(y) }));
    buttons.forEach((b) => sw.append(b));
    sw.addEventListener("click", (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      buttons.forEach((x) => x.setAttribute("aria-pressed", x === b ? "true" : "false"));
      groups.forEach((g) => { g.hidden = b.dataset.year !== "all" && g.dataset.year !== b.dataset.year; });
    });
  }

  /* ---------- Gallery page ---------- */

  async function initGallery() {
    const main = document.querySelector("[data-event]");
    if (!main) return;
    const e = bySlug[main.dataset.event];
    if (!e) return;

    const grid = main.querySelector(".photo-grid");
    const status = main.querySelector(".gallery-status");
    const countEl = main.querySelector("[data-count]");
    const photos = await galleryPhotos(e);

    if (countEl) countEl.textContent = photos.length ? plural(photos.length, "photo") : "None yet";
    if (!photos.length) {
      status.hidden = false;
      status.textContent = e.r2
        ? "The photos couldn't be loaded just now. Refresh the page to try again."
        : "Photos from this event will be added soon.";
      return;
    }

    const thumbs = [];
    photos.forEach((p, i) => {
      const img = el("img", {
        src: p.grid,
        alt: p.title || `${e.title}${e.year ? " " + e.year : ""}, photo ${i + 1} of ${photos.length}`,
        width: p.w ? 960 : null,
        height: p.w ? Math.round((960 * p.h) / p.w) : null,
        loading: i < 6 ? "eager" : "lazy",
        decoding: "async",
      });
      const li = el("li", {}, el("button", { type: "button", "aria-label": `Open photo ${i + 1} of ${photos.length}` }, img));
      if (p.w) li.style.setProperty("--ar", (p.w / p.h).toFixed(4));
      else img.addEventListener("load", () => {
        if (img.naturalWidth) li.style.setProperty("--ar", (img.naturalWidth / img.naturalHeight).toFixed(4));
      }, { once: true });
      li.querySelector("button").addEventListener("click", () => openViewer(photos, i, e, thumbs));
      thumbs.push(img);
      grid.append(li);
    });
  }

  /* ---------- Viewer ---------- */

  const ICON = {
    close: "M6 6l12 12M18 6L6 18",
    prev: "M15 5l-7 7 7 7",
    next: "M9 5l7 7-7 7",
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ICON[name]);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.75");
    svg.append(path);
    return svg;
  }

  let viewer = null;
  const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const EASE = "cubic-bezier(0.2, 0.7, 0.1, 1)";

  function buildViewer() {
    const count = el("span", { class: "viewer-count", "aria-live": "polite" });
    const close = el("button", { type: "button", class: "icon-button", "aria-label": "Close" }, icon("close"));
    const img = el("img", { alt: "", decoding: "async" });
    const prev = el("button", { type: "button", class: "icon-button viewer-prev", "aria-label": "Previous photo" }, icon("prev"));
    const next = el("button", { type: "button", class: "icon-button viewer-next", "aria-label": "Next photo" }, icon("next"));
    const caption = el("p", { class: "viewer-caption" });
    const stage = el("div", { class: "viewer-stage" }, img, prev, next);
    const dialog = el("dialog", { class: "viewer", "aria-label": "Photo viewer" },
      el("div", { class: "viewer-bar" }, count, close), stage, caption);
    document.body.append(dialog);

    const state = { photos: [], thumbs: [], i: 0, e: null, closing: false };

    // Shows the small grid copy at once (already loaded), then swaps in the sharp one.
    function setPhoto(p) {
      img.src = p.grid || p.full;
      if (p.full && p.full !== p.grid) {
        const hi = new Image();
        hi.decoding = "async";
        hi.onload = () => { if (state.photos[state.i] === p) img.src = p.full; };
        hi.src = p.full;
      }
    }

    function show(i, dir = 0) {
      const n = state.photos.length;
      state.i = (i + n) % n;
      const p = state.photos[state.i];
      setPhoto(p);
      img.alt = p.title || `${state.e.title}, photo ${state.i + 1} of ${n}`;
      count.textContent = `${state.i + 1} / ${n}`;
      caption.textContent = p.title || "";
      prev.hidden = next.hidden = n < 2;
      if (dir && !calm()) {
        img.animate(
          [{ opacity: 0, transform: `translateX(${dir * 48}px)` }, { opacity: 1, transform: "none" }],
          { duration: 280, easing: EASE }
        );
      }
      // Fetch the neighbours so moving on feels instant.
      [1, -1].forEach((d) => { const q = state.photos[(state.i + d + n) % n]; if (q) new Image().src = q.full; });
    }

    // Works out the move that makes the big photo sit exactly over its thumbnail.
    function fromThumb() {
      const t = state.thumbs[state.i];
      if (!t) return null;
      const a = t.getBoundingClientRect();
      const b = img.getBoundingClientRect();
      if (!a.width || !b.width || a.bottom < 0 || a.top > window.innerHeight) return null;
      const sx = a.width / b.width;
      const sy = a.height / b.height;
      const dx = a.left + a.width / 2 - (b.left + b.width / 2);
      const dy = a.top + a.height / 2 - (b.top + b.height / 2);
      return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
    }

    function zoomIn() {
      if (calm()) return;
      const from = fromThumb();
      const dur = 380;
      dialog.animate([{ backgroundColor: "rgba(20, 21, 23, 0)" }, { backgroundColor: "rgba(20, 21, 23, 0.97)" }], { duration: dur, easing: "ease-out" });
      if (from) {
        img.animate([{ transform: from }, { transform: "none" }], { duration: dur, easing: EASE });
      } else {
        img.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }], { duration: dur, easing: EASE });
      }
      [prev, next, close, count, caption].forEach((n) =>
        n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 140, easing: "ease-out", fill: "backwards" }));
    }

    function shut() {
      if (state.closing || !dialog.open) return;
      if (calm()) { dialog.close(); return; }
      state.closing = true;
      const to = fromThumb();
      const dur = 300;
      [prev, next, close, count, caption].forEach((n) => n.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" }));
      dialog.animate([{ backgroundColor: "rgba(20, 21, 23, 0.97)" }, { backgroundColor: "rgba(20, 21, 23, 0)" }], { duration: dur, easing: "ease-in", fill: "forwards" });
      const anim = to
        ? img.animate([{ transform: "none" }, { transform: to }], { duration: dur, easing: EASE, fill: "forwards" })
        : img.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(0.94)" }], { duration: dur, easing: EASE, fill: "forwards" });
      anim.onfinish = () => dialog.close();
    }

    close.addEventListener("click", shut);
    prev.addEventListener("click", () => show(state.i - 1, -1));
    next.addEventListener("click", () => show(state.i + 1, 1));
    dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); shut(); });
    dialog.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowLeft") show(state.i - 1, -1);
      if (ev.key === "ArrowRight") show(state.i + 1, 1);
    });
    dialog.addEventListener("click", (ev) => { if (ev.target === stage) shut(); });
    dialog.addEventListener("close", () => {
      state.closing = false;
      dialog.getAnimations({ subtree: true }).forEach((a) => a.cancel());
      document.documentElement.style.removeProperty("overflow");
      img.removeAttribute("src");
      if (state.opener) state.opener.focus({ preventScroll: true });
    });

    // Swipe left or right on touch screens.
    let x0 = null;
    stage.addEventListener("pointerdown", (ev) => { if (ev.pointerType !== "mouse") x0 = ev.clientX; });
    stage.addEventListener("pointerup", (ev) => {
      if (x0 === null) return;
      const dx = ev.clientX - x0;
      x0 = null;
      if (Math.abs(dx) > 50) show(state.i + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
    });

    return {
      open(photos, i, e, thumbs) {
        state.photos = photos;
        state.thumbs = thumbs || [];
        state.e = e;
        state.opener = document.activeElement;
        show(i);
        document.documentElement.style.setProperty("overflow", "hidden");
        dialog.showModal();
        close.focus({ preventScroll: true });
        const go = () => requestAnimationFrame(zoomIn);
        if (img.complete && img.naturalWidth) go();
        else img.addEventListener("load", go, { once: true });
      },
    };
  }

  function openViewer(photos, i, e, thumbs) {
    if (!viewer) viewer = buildViewer();
    viewer.open(photos, i, e, thumbs);
  }

  document.addEventListener("DOMContentLoaded", () => {
    initHome();
    initPortfolio();
    initGallery();
  });
})();
