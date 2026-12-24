// Runs off the main page so resizing big photos doesn't freeze the admin page.
// Drawing the photo again also drops camera details such as GPS location.
"use strict";

async function encode(canvas, quality) {
  let blob = await canvas.convertToBlob({ type: "image/webp", quality });
  // Some browsers can't make WebP and quietly return PNG; use JPEG then.
  if (blob.type !== "image/webp") blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
  return blob;
}

self.onmessage = async (ev) => {
  const { id, file, maxSide, quality, maxWidth = Infinity } = ev.data;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height), maxWidth / bitmap.width);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = await encode(canvas, quality);
    self.postMessage({ id, ok: true, blob, w, h });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
