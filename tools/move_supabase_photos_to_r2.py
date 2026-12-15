#!/usr/bin/env python3
"""
One-time move of the Supabase gallery photos to the new Cloudflare photo API.

What it does, in order:
  1. Reads the list of photos from the Supabase "images" table (public key, read only).
  2. Downloads every original into ./supabase_backup/<gallery>/ so you keep a full copy.
  3. Makes a web-size WebP copy (longest side 2560 px, camera/GPS data removed).
  4. Logs in to the photo API with your admin password and uploads each copy,
     keeping the gallery, title and order.

It never changes or deletes anything in Supabase. Run it again if it stops part way:
photos already uploaded are listed in ./supabase_backup/uploaded.json and skipped.

Needs Python 3 and Pillow (pip install pillow).
Usage:  python3 move_supabase_photos_to_r2.py https://scp-photos.<you>.workers.dev
        add --dry-run to only download and resize, without uploading.
"""
import getpass, io, json, mimetypes, os, sys, urllib.request, uuid

from PIL import Image

SUPABASE_URL = "https://ygnfuztbwsngjihrinlr.supabase.co"
# Public (anon) key, already published in the website's pages. Read-only use here.
SUPABASE_ANON_KEY = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlnbmZ1enRid3NuZ2ppaHJpbmxyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjI5ODUwOTMsImV4cCI6MjA3ODU2MTA5M30.YlKPGDE3hfF9mOIVbUEQQFtN8gwt6L0MOYldH1AOMGw"
)
BACKUP = "supabase_backup"
DONE_FILE = os.path.join(BACKUP, "uploaded.json")
MAX_SIDE, QUALITY = 2560, 85


def http(url, data=None, headers=None, method=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    req.add_header("User-Agent", "photo-move-script")
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def list_supabase_images():
    url = f"{SUPABASE_URL}/rest/v1/images?select=*&order=gallery.asc,sort_order.asc,id.asc"
    raw = http(url, headers={"apikey": SUPABASE_ANON_KEY, "Authorization": f"Bearer {SUPABASE_ANON_KEY}"})
    return json.loads(raw)


def to_webp(raw):
    img = Image.open(io.BytesIO(raw))
    img = img.convert("RGB")
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    out = io.BytesIO()
    img.save(out, "WEBP", quality=QUALITY)  # no exif passed, so camera/GPS data is dropped
    return out.getvalue()


def multipart(fields, file_field, filename, content, ctype):
    boundary = uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: {ctype}\r\n\r\n".encode()
    )
    parts.append(content)
    parts.append(f"\r\n--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry-run" in sys.argv
    if not args and not dry:
        print(__doc__)
        sys.exit(1)
    api = args[0].rstrip("/") if args else ""

    os.makedirs(BACKUP, exist_ok=True)
    done = set(json.load(open(DONE_FILE))) if os.path.exists(DONE_FILE) else set()

    images = list_supabase_images()
    print(f"Supabase lists {len(images)} photos in {len({i['gallery'] for i in images})} galleries.")

    token = None
    if not dry:
        password = getpass.getpass("Admin password for the new photo API: ")
        resp = json.loads(http(f"{api}/api/login", json.dumps({"password": password}).encode(),
                               {"Content-Type": "application/json"}, "POST"))
        token = resp.get("token")
        if not token:
            sys.exit("Login failed: " + str(resp.get("error")))

    for n, img in enumerate(images, 1):
        sid = str(img["id"])
        gallery = img["gallery"]
        name = os.path.basename(img["image_url"].split("?")[0])
        folder = os.path.join(BACKUP, gallery)
        os.makedirs(folder, exist_ok=True)
        orig_path = os.path.join(folder, name)

        if not os.path.exists(orig_path):
            raw = http(img["image_url"])
            with open(orig_path, "wb") as f:
                f.write(raw)
        raw = open(orig_path, "rb").read()

        if sid in done:
            print(f"[{n}/{len(images)}] {gallery}/{name}: already uploaded, skipping")
            continue

        webp = to_webp(raw)
        print(f"[{n}/{len(images)}] {gallery}/{name}: {len(raw)//1024} KB -> {len(webp)//1024} KB", end="")
        if dry:
            print(" (dry run)")
            continue

        body, ctype = multipart(
            {"gallery": gallery, "title": img.get("title") or "", "sort_order": img.get("sort_order") or n},
            "image", os.path.splitext(name)[0] + ".webp", webp, "image/webp",
        )
        resp = json.loads(http(f"{api}/api/upload", body, {"Content-Type": ctype, "Authorization": f"Bearer {token}"}, "POST"))
        if not resp.get("success"):
            sys.exit(f"\nUpload failed: {resp.get('error')}. Fix that and run the script again.")
        print(" uploaded")
        done.add(sid)
        json.dump(sorted(done), open(DONE_FILE, "w"))

    print("Finished. Originals are kept in ./supabase_backup. Nothing in Supabase was changed.")


if __name__ == "__main__":
    main()
