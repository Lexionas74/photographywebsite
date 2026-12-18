"""Make web-sized WebP copies of the photos kept in this repo.

The original JPEGs are 1-18 MB each, far too big for a web page. This writes
two WebP sizes of each photo (a grid size and a full-screen size), with the
camera data (EXIF, GPS) left out, and prints the list the site uses.

Run from the repo root:  python tools/make_web_images.py
"""
import json
import os
from PIL import Image, ImageOps

SRC = "portfolio/collections/images"
OUT = "photos"

GRID_W = 960      # photo grid and event covers
FULL_W = 2000     # full-screen viewer
HERO_WIDTHS = [1280, 2000, 2800]

# Photo order follows the old gallery pages.
STATIC = {
    "alfass2025": ("alfaassr12025", ["rsz_sjcphotography-7", "sjcphotography-11", "sjcphotography-12", "sjcphotography-13", "sjcphotography-14", "sjcphotography-15", "sjcphotography-16", "sjcphotography-17", "sjcphotography-8", "sjcphotography-9"]),
    "ausgp2024": ("f12024", ["DSC_2159", "DSC_2276", "DSC_2310", "sjcphotography-1", "sjcphotography-16", "sjcphotography-2", "sjcphotography", "sjcphotography-5"]),
    "ausgp2025": ("f12025", ["sjcphotography-%d" % n for n in range(27, 39)]),
    "sandown5002024": ("sandown", ["sjcphotography-21", "sjcphotography-23", "sjcphotography-24", "sjcphotography-25", "sjcphotography-94", "sjcphotography-95", "sjcphotography-96"] + ["sjcphotography--%d" % n for n in [2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]]),
    "melbzoo": ("melbzoo", ["sjcphotography-8", "sjcphotography-10", "sjcphotography-14", "sjcphotography-17"]),
}

# Covers for the events whose photos live in the R2 bucket (local copies exist here).
COVERS = {
    "gtwc2025": ("gtwc2025", "sjcphotography-119"),
    "sandown3002025": ("sandown3002025", "sjcphotography-78"),
    "fccm": ("fccm", "sjcphotography-4"),
}

HERO = ("gtwc2025", "sjcphotography-119")


def load(folder, stem):
    im = Image.open(os.path.join(SRC, folder, stem + ".jpg"))
    im = ImageOps.exif_transpose(im)   # keep portrait photos upright
    return im.convert("RGB")


def save(im, width, path, quality):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    w, h = im.size
    if w > width:
        im = im.resize((width, round(h * width / w)), Image.LANCZOS)
    im.save(path, "WEBP", quality=quality, method=6)  # no exif= argument, so no camera/GPS data
    return im.size


def main():
    data = {}
    for slug, (folder, stems) in STATIC.items():
        photos = []
        for stem in stems:
            im = load(folder, stem)
            name = stem.lower().replace("--", "-b")
            save(im, GRID_W, f"{OUT}/{slug}/{name}-960.webp", 78)
            fw, fh = save(im, FULL_W, f"{OUT}/{slug}/{name}-2000.webp", 82)
            photos.append({"n": name, "w": fw, "h": fh})
        data[slug] = photos
    for slug, (folder, stem) in COVERS.items():
        im = load(folder, stem)
        save(im, GRID_W, f"{OUT}/covers/{slug}-960.webp", 78)
    im = load(*HERO)
    for w in HERO_WIDTHS:
        save(im, w, f"{OUT}/hero/hero-{w}.webp", 80)
    print(json.dumps(data, separators=(",", ":")))


if __name__ == "__main__":
    main()
