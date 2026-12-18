const CACHE_NAME = "fondo-costa-v9";
const ASSETS = [
  "./",
  "./index.html",
  "./ATTRIBUTION.md",
  "./manifest.webmanifest",
  "./css/style.css",
  "./js/tide.js",
  "./js/app.js",
  "./icons/icon.svg",
  "./vendor/maplibre-gl.js",
  "./vendor/maplibre-gl.css",
  "./vendor/pmtiles.js",
  "./data/asturias-fondos.geojson",
  "./data/toponimos-costa.json",
  "./data/asturias.pmtiles",
  "./data/asturias-detalle-costa.pmtiles"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

async function buildRangeResponse(sourceResponse, rangeHeader) {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return sourceResponse;

  const blob = await sourceResponse.blob();
  const size = blob.size;
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;

  if (Number.isNaN(start) || Number.isNaN(requestedEnd) || start >= size || start > requestedEnd) {
    return new Response(null, {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: {
        "Content-Range": `bytes */${size}`
      }
    });
  }

  const end = Math.min(requestedEnd, size - 1);
  const sliced = blob.slice(start, end + 1);
  const headers = new Headers();
  headers.set("Content-Type", sourceResponse.headers.get("Content-Type") || "application/octet-stream");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));

  return new Response(sliced, {
    status: 206,
    statusText: "Partial Content",
    headers
  });
}

async function handleRangeRequest(request, rangeHeader) {
  const cached = await caches.match(request.url);
  if (cached) {
    return buildRangeResponse(cached, rangeHeader);
  }
  const networkResp = await fetch(request);
  if (networkResp.status === 200) {
    return buildRangeResponse(networkResp, rangeHeader);
  }
  return networkResp;
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) {
    if (url.protocol === "http:" || url.protocol === "https:") {
      event.respondWith(Response.error());
    }
    return;
  }

  if (event.request.method !== "GET") return;

  const rangeHeader = event.request.headers.get("range");
  if (rangeHeader) {
    event.respondWith(handleRangeRequest(event.request, rangeHeader));
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
