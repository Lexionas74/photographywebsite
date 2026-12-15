// Where the photo API (Cloudflare Worker) lives. Fill in after the Worker is deployed.
const PHOTOS_API = "https://scp-photos.stuart-clarkson-photography.workers.dev";

// Same shape the galleries used from Supabase: [{ id, gallery, title, image_url, sort_order }]
async function fetchGalleryImages(gallery) {
  try {
    const res = await fetch(`${PHOTOS_API}/api/images?gallery=${encodeURIComponent(gallery)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.error("Error loading gallery:", err);
    return [];
  }
}
