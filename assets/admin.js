// Admin page: log in, upload photos to the R2 photo API, delete photos.
// Kept in its own file so the page can block every inline script.
"use strict";
    // Makes text safe to put inside the page.
function esc(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/************************************************
 * CONFIG
 ***********************************************/
// Login token from the photo API, kept only for this browser tab.
let authToken = sessionStorage.getItem("scp_admin_token") || "";

async function apiGet(path) {
  const res = await fetch(`${PHOTOS_API}${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function apiPost(path, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(`${PHOTOS_API}${path}`, {
    method: "POST",
    headers: {
      ...(isForm ? {} : { "Content-Type": "application/json" }),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: isForm ? body : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/api/login") {
    sessionStorage.removeItem("scp_admin_token");
    authToken = "";
  }
  return { res, data };
}

// Shrinks a photo to web size (longest side 2560 px, WebP) before upload.
// Drawing it again also drops camera data such as GPS location.
async function toWebSize(file, maxSide = 2560, quality = 0.85) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/webp", quality));
  return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".webp", { type: "image/webp" });
}

const GALLERY_STORAGE_KEY = "scp_admin_last_gallery";

/************************************************
 * LOAD GALLERIES INTO DROPDOWN (UPLOAD)
 ***********************************************/
async function loadGalleryList() {
  const dropdown = document.getElementById("galleryDropdown");
  dropdown.innerHTML = `<option>Loading...</option>`;

  let unique;
  try {
    unique = await apiGet("/api/galleries");
  } catch (error) {
    console.error("Error loading galleries:", error);
    dropdown.innerHTML = `<option value="">Error loading galleries</option>`;
    return;
  }

  if (unique.length === 0) {
    dropdown.innerHTML = `<option value="">No galleries yet</option>`;
    return;
  }

  dropdown.innerHTML = `<option value="">-- Select gallery --</option>`;

  unique.forEach(g => {
    dropdown.innerHTML += `<option value="${esc(g)}">${esc(g)}</option>`;
  });

  dropdown.innerHTML += `<option value="__new__">New gallery (type the name below)</option>`;

  // Restore last selected gallery if it still exists
  const lastGallery = localStorage.getItem(GALLERY_STORAGE_KEY);
  if (lastGallery) {
    const optionExists = Array.from(dropdown.options).some(
      opt => opt.value === lastGallery
    );
    if (optionExists) {
      dropdown.value = lastGallery;
    }
  }
}

/************************************************
 * LOGIN HANDLER
 ***********************************************/
const loginButton = document.getElementById("loginButton");
const passwordInput = document.getElementById("passwordInput");
const loginError = document.getElementById("loginError");
const loginSection = document.getElementById("loginSection");
const adminPanel = document.getElementById("adminPanel");

loginButton.addEventListener("click", doLogin);
passwordInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") doLogin();
});

async function doLogin() {
  const pass = passwordInput.value.trim();

  // Hide previous error
  loginError.classList.add("hidden");

  if (!pass) {
    loginError.textContent = "Please enter the admin password.";
    loginError.classList.remove("hidden");
    return;
  }

  try {
    const { data } = await apiPost("/api/login", { password: pass });

    if (!data || !data.success || !data.token) {
      loginError.textContent = data?.error || "Incorrect password.";
      loginError.classList.remove("hidden");
      return;
    }

    // Success
    authToken = data.token;
    sessionStorage.setItem("scp_admin_token", authToken);
    passwordInput.value = "";
    loginSection.classList.add("hidden");
    adminPanel.classList.remove("hidden");
    loginError.classList.add("hidden");

    await loadGalleryList();
    await loadDeleteTable();
  } catch (err) {
    console.error("Login error:", err);
    loginError.textContent = "Network error. Please try again.";
    loginError.classList.remove("hidden");
  }
}

/************************************************
 * UPLOAD HANDLER
 ***********************************************/
const uploadForm = document.getElementById("uploadForm");
const galleryInput = document.getElementById("galleryInput");
const titleInput = document.getElementById("titleInput");
const fileInput = document.getElementById("fileInput");
const previewSection = document.getElementById("previewSection");
const previewImage = document.getElementById("previewImage");
const imageUrlEl = document.getElementById("imageUrl");
const galleryDropdown = document.getElementById("galleryDropdown");

uploadForm.addEventListener("submit", async (e) => {
  e.preventDefault();

  let gallery = galleryDropdown.value;
  const manualGallery = galleryInput.value.trim();

  if (gallery === "__new__" && manualGallery) {
    gallery = manualGallery;
  }

  if (!gallery) {
    alert("Please select a gallery or enter a new gallery name.");
    return;
  }

  const title = titleInput.value.trim();
  const file = fileInput.files[0];

  if (!file) {
    alert("Please choose an image.");
    return;
  }

  const formData = new FormData();
  formData.append("gallery", gallery);
  formData.append("title", title);
  let webFile;
  try {
    webFile = await toWebSize(file);
  } catch (err) {
    console.error("Resize failed:", err);
    alert("Couldn't read that image. Try a JPEG or PNG.");
    return;
  }
  formData.append("image", webFile);

  try {
    const { res, data } = await apiPost("/api/upload", formData);

    if (!res.ok || !data.success) {
      alert("Upload failed: " + (data.error || "Unknown error"));
      return;
    }

    // Remember last gallery
    localStorage.setItem(GALLERY_STORAGE_KEY, gallery);

    // Show preview
    previewSection.classList.remove("hidden");
    previewImage.src = data.url;
    imageUrlEl.textContent = data.url;

    fileInput.value = "";
    titleInput.value = "";

    await loadDeleteTable();
    await loadGalleryList();
  } catch (err) {
    console.error("Upload error:", err);
    alert("Upload failed due to network error.");
  }
});

/************************************************
 * DELETE TABLE STATE
 ***********************************************/
const deleteGalleryFilter = document.getElementById("deleteGalleryFilter");
const deleteSortBy = document.getElementById("deleteSortBy");
let deleteImagesCache = [];

if (deleteGalleryFilter) {
  deleteGalleryFilter.addEventListener("change", () => {
    renderDeleteTable();
  });
}

if (deleteSortBy) {
  deleteSortBy.addEventListener("change", () => {
    renderDeleteTable();
  });
}

function updateDeleteGalleryFilterOptions() {
  if (!deleteGalleryFilter) return;

  const prev = deleteGalleryFilter.value || "";

  const galleries = [
    ...new Set(deleteImagesCache.map((img) => img.gallery).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));

  deleteGalleryFilter.innerHTML = "";

  const optAll = document.createElement("option");
  optAll.value = "";
  optAll.textContent = "All Galleries";
  deleteGalleryFilter.appendChild(optAll);

  galleries.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g;
    opt.textContent = g;
    deleteGalleryFilter.appendChild(opt);
  });

  // restore previous selection if still present
  if (prev && galleries.includes(prev)) {
    deleteGalleryFilter.value = prev;
  } else {
    deleteGalleryFilter.value = "";
  }
}

/************************************************
 * LOAD DELETE TABLE (SORT BY GALLERY)
 ***********************************************/
async function loadDeleteTable() {
  
  let images;
  try {
    images = await apiGet("/api/images");
  } catch (error) {
    console.error("Error loading images:", error);
    return;
  }

  deleteImagesCache = images || [];
  updateDeleteGalleryFilterOptions();
  renderDeleteTable();
}

function renderDeleteTable() {
  const tbody = document.getElementById("deleteTable");
  if (!tbody) return;

  let rows = deleteImagesCache;

  const galleryFilterValue = deleteGalleryFilter ? deleteGalleryFilter.value : "";
  if (galleryFilterValue) {
    rows = rows.filter((img) => img.gallery === galleryFilterValue);
  }

  const sortValue = deleteSortBy ? deleteSortBy.value : "gallery_asc";
  rows = [...rows].sort((a, b) => {
    const galleryA = (a.gallery || "").toLowerCase();
    const galleryB = (b.gallery || "").toLowerCase();

    if (sortValue === "gallery_desc") {
      return galleryB.localeCompare(galleryA) || a.id - b.id;
    }
    if (sortValue === "id_desc") {
      return b.id - a.id;
    }
    if (sortValue === "id_asc") {
      return a.id - b.id;
    }

    return galleryA.localeCompare(galleryB) || a.id - b.id;
  });

  tbody.innerHTML = "";

  if (!rows || rows.length === 0) {
    const emptyRow = document.createElement("tr");
    emptyRow.innerHTML = '<td colspan="5">No images found.</td>';
    tbody.appendChild(emptyRow);
    return;
  }

  rows.forEach((img) => {

    const tr = document.createElement("tr");
    
    tr.innerHTML = `
      <td>${esc(img.id)}</td>
      <td>${esc(img.gallery)}</td>
      <td>${esc(img.title || "")}</td>
      <td>
        <img src="${esc(img.image_url)}" alt="" loading="lazy" />
      </td>
      <td>
        <button type="button" class="btn btn-quiet" data-id="${esc(img.id)}">Delete</button>
      </td>
    `;

    tbody.appendChild(tr);
  });

  // Wire delete buttons
  tbody.querySelectorAll("button[data-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = parseInt(btn.getAttribute("data-id"), 10);
      deleteImage(id);
    });
  });
}

/************************************************
 * DELETE IMAGE
 ***********************************************/
async function deleteImage(id) {
  if (!confirm("Delete this image permanently?")) return;

  try {
    const { res, data } = await apiPost("/api/delete", { id });

    if (!res.ok || !data.success) {
      alert("Delete failed: " + (data.error || "Unknown error"));
      return;
    }

    alert("Image deleted.");
    await loadDeleteTable();
    await loadGalleryList();
  } catch (err) {
    console.error("Delete error:", err);
    alert("Network error while deleting.");
  }
}
  
