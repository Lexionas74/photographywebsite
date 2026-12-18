// Every event on the site. Photos either live in this repo (photos: [...])
// or come from the photo API in Cloudflare R2 (r2: gallery name).
// New pages are made in the admin page and stored on the photo API; they and any
// changes to these pages are merged in by site.js. "featured" pages show on the home page.
const PHOTOS_API = "https://scp-photos.stuart-clarkson-photography.workers.dev";
const EVENTS = [
 {
  "slug": "gtwc2025",
  "featured": true,
  "title": "GT World Challenge, Rounds 7 and 8",
  "year": 2025,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6 and Canon EF 24-70mm f/4",
  "cover": "/photos/covers/gtwc2025-960.webp",
  "r2": "gtwc2025"
 },
 {
  "slug": "sandown3002025",
  "featured": true,
  "title": "Sandown 300",
  "year": 2025,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6 and Canon RF-S 18-45mm f/4.5-6.3 IS STM",
  "cover": "/photos/covers/sandown3002025-960.webp",
  "r2": "sandown3002025"
 },
 {
  "slug": "ausgp2025",
  "featured": true,
  "title": "Formula 1 Australian Grand Prix",
  "year": 2025,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6 and Canon RF-S 18-45mm",
  "cover": "/photos/ausgp2025/sjcphotography-27-960.webp",
  "photos": [
   {
    "n": "sjcphotography-27",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-28",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-29",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-30",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-31",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-32",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-33",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-34",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-35",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-36",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-37",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-38",
    "w": 1500,
    "h": 1000
   }
  ]
 },
 {
  "slug": "alfass2025",
  "title": "AROCA Super Sprint, Round 1",
  "year": 2025,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6 and Canon RF-S 18-45mm",
  "cover": "/photos/alfass2025/sjcphotography-12-960.webp",
  "photos": [
   {
    "n": "rsz_sjcphotography-7",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-11",
    "w": 2000,
    "h": 1333
   },
   {
    "n": "sjcphotography-12",
    "w": 2000,
    "h": 1333
   },
   {
    "n": "sjcphotography-13",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-14",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-15",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-16",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-17",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-8",
    "w": 2000,
    "h": 1333
   },
   {
    "n": "sjcphotography-9",
    "w": 2000,
    "h": 1125
   }
  ]
 },
 {
  "slug": "avalonairshow",
  "title": "Avalon Airshow",
  "year": 2025,
  "kind": "Aviation",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6 and Canon RF-S 18-45mm f/4.5-6.3 IS STM",
  "cover": "https://scp-photos.stuart-clarkson-photography.workers.dev/img/avalonairshow2025/1797303804862.webp",
  "r2": "avalonairshow2025"
 },
 {
  "slug": "ausgp2024",
  "title": "Formula 1 Australian Grand Prix",
  "year": 2024,
  "kind": "Motorsport",
  "gear": "Nikon D60 with Nikkor 18-55mm f/3.5-5.6",
  "cover": "/photos/ausgp2024/sjcphotography-16-960.webp",
  "photos": [
   {
    "n": "dsc_2159",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "dsc_2276",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "dsc_2310",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-1",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-16",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-2",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-5",
    "w": 1500,
    "h": 1000
   }
  ]
 },
 {
  "slug": "sandown5002024",
  "title": "Penrite Oil Sandown 500",
  "year": 2024,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6",
  "cover": "/photos/sandown5002024/sjcphotography-25-960.webp",
  "photos": [
   {
    "n": "sjcphotography-21",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-23",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-24",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-25",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-94",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-95",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-96",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-b2",
    "w": 1594,
    "h": 896
   },
   {
    "n": "sjcphotography-b3",
    "w": 1626,
    "h": 914
   },
   {
    "n": "sjcphotography-b5",
    "w": 933,
    "h": 525
   },
   {
    "n": "sjcphotography-b6",
    "w": 1500,
    "h": 843
   },
   {
    "n": "sjcphotography-b7",
    "w": 1750,
    "h": 984
   },
   {
    "n": "sjcphotography-b8",
    "w": 1881,
    "h": 1058
   },
   {
    "n": "sjcphotography-b9",
    "w": 1448,
    "h": 815
   },
   {
    "n": "sjcphotography-b10",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-b11",
    "w": 1548,
    "h": 871
   },
   {
    "n": "sjcphotography-b12",
    "w": 1502,
    "h": 844
   },
   {
    "n": "sjcphotography-b13",
    "w": 2000,
    "h": 1125
   },
   {
    "n": "sjcphotography-b14",
    "w": 1973,
    "h": 1110
   },
   {
    "n": "sjcphotography-b15",
    "w": 1165,
    "h": 655
   },
   {
    "n": "sjcphotography-b16",
    "w": 1557,
    "h": 876
   },
   {
    "n": "sjcphotography-b17",
    "w": 2000,
    "h": 1125
   }
  ]
 },
 {
  "slug": "fccm",
  "title": "Fox Classic Car Museum",
  "year": 2024,
  "kind": "Cars",
  "gear": "Nikon D60 with Nikkor 18-55mm f/3.5-5.6",
  "cover": "/photos/covers/fccm-960.webp",
  "r2": "fccm"
 },
 {
  "slug": "ausgp2026",
  "title": "Formula 1 Australian Grand Prix",
  "year": 2026,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Tamron 70-300mm f/4-5.6 and Canon EF 24-70mm f/4",
  "cover": "https://scp-photos.stuart-clarkson-photography.workers.dev/img/ausgp2026/1797303799776.webp",
  "r2": "ausgp2026",
  "unlisted": true
 },
 {
  "slug": "melbzoo",
  "title": "Melbourne Zoo",
  "year": null,
  "kind": "Wildlife",
  "gear": "",
  "cover": "/photos/melbzoo/sjcphotography-17-960.webp",
  "unlisted": true,
  "photos": [
   {
    "n": "sjcphotography-8",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-10",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-14",
    "w": 1500,
    "h": 1000
   },
   {
    "n": "sjcphotography-17",
    "w": 1500,
    "h": 1000
   }
  ]
 },
 {
  "slug": "alfaass22025",
  "title": "AROCA Super Sprint, Round 2",
  "year": 2025,
  "kind": "Motorsport",
  "gear": "Canon EOS R50 with Canon EF 70-300mm f/4-5.6 and Canon RF-S 18-45mm",
  "cover": "",
  "unlisted": true,
  "photos": []
 }
];
