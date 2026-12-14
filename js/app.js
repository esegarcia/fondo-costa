(() => {
  "use strict";

  const SUBSTRATE_MAP = {
    "1. Mud to muddy Sand": { label: "Fango o fango arenoso", color: "#854d0e", note: "Fondo blando y fino; baja probabilidad de enganche, habitual en zonas abrigadas o profundas." },
    "2. Sand": { label: "Arena", color: "#eab308", note: "Fondo arenoso limpio; plomos de bola o pirámide según corriente." },
    "3. Coarse-grained sediment": { label: "Sedimento grueso / Grava", color: "#f97316", note: "Cascajo, grava o arena gruesa; zona de transición muy productiva." },
    "4. Mixed sediment": { label: "Sedimento mixto", color: "#a855f7", note: "Mezcla heterogénea de arena, grava y fango." },
    "5. Rock & boulders": { label: "Roca y bolos", color: "#ef4444", note: "Pedrero o sustrato duro; alto riesgo de enroque en fondo." }
  };

  let geoData = null;
  let basePoint = null;

  const statusBadge = document.getElementById("status-badge");
  const titleEl = document.getElementById("substrate-title");
  const detailEl = document.getElementById("substrate-detail");
  const swatchEl = document.getElementById("substrate-swatch");
  const coordEl = document.getElementById("coord-readout");
  const castEl = document.getElementById("cast-readout");
  const distInput = document.getElementById("dist-input");
  const bearingInput = document.getElementById("bearing-input");
  const distVal = document.getElementById("dist-val");
  const bearingVal = document.getElementById("bearing-val");
  const gpsBtn = document.getElementById("gps-btn");

  function registerSW() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) &&
        (lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInPolygon(lon, lat, rings) {
    if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
    for (let i = 1; i < rings.length; i++) {
      if (pointInRing(lon, lat, rings[i])) return false;
    }
    return true;
  }

  function distMeters(lat1, lon1, lat2, lon2) {
    const R = 6378137;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
    t = Math.max(0, Math.min(1, t));
    return distMeters(py, px, ay + t * dy, ax + t * dx);
  }

  function findSubstrate(lon, lat) {
    if (!geoData) return null;
    for (const feat of geoData.features) {
      const g = feat.geometry;
      if (!g) continue;
      if (g.type === "Polygon" && pointInPolygon(lon, lat, g.coordinates)) {
        return { props: feat.properties, approxDist: 0 };
      }
      if (g.type === "MultiPolygon") {
        for (const poly of g.coordinates) {
          if (pointInPolygon(lon, lat, poly)) return { props: feat.properties, approxDist: 0 };
        }
      }
    }

    let bestProps = null;
    let minDist = Infinity;
    for (const feat of geoData.features) {
      const g = feat.geometry;
      if (!g) continue;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      for (const poly of polys) {
        const ring = poly[0];
        for (let i = 0; i < ring.length - 1; i++) {
          const d = distToSegment(lon, lat, ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]);
          if (d < minDist) {
            minDist = d;
            bestProps = feat.properties;
          }
        }
      }
    }

    if (bestProps && minDist <= 10000) {
      return { props: bestProps, approxDist: Math.round(minDist) };
    }
    return null;
  }

  function projectPoint(lat, lon, meters, deg) {
    if (meters <= 0) return { lat, lon };
    const R = 6378137;
    const brng = (deg * Math.PI) / 180;
    const lat1 = (lat * Math.PI) / 180;
    const lon1 = (lon * Math.PI) / 180;
    const dR = meters / R;

    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(dR) + Math.cos(lat1) * Math.sin(dR) * Math.cos(brng)
    );
    const lon2 = lon1 + Math.atan2(
      Math.sin(brng) * Math.sin(dR) * Math.cos(lat1),
      Math.cos(dR) - Math.sin(lat1) * Math.sin(lat2)
    );
    return { lat: (lat2 * 180) / Math.PI, lon: (lon2 * 180) / Math.PI };
  }

  function cardinalLabel(deg) {
    const dirs = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
    return dirs[Math.round(deg / 45) % 8];
  }

  function evaluate() {
    const dist = Number(distInput.value);
    const bearing = Number(bearingInput.value);
    distVal.textContent = `${dist} m`;
    bearingVal.textContent = `${bearing}° (${cardinalLabel(bearing)})`;
    castEl.textContent = `${dist} m · ${bearing}° ${cardinalLabel(bearing)}`;

    if (!basePoint) return;
    const target = projectPoint(basePoint.lat, basePoint.lon, dist, bearing);
    coordEl.textContent = `${target.lat.toFixed(5)}, ${target.lon.toFixed(5)}`;

    const match = findSubstrate(target.lon, target.lat);
    if (!match) {
      swatchEl.style.background = "#475569";
      titleEl.textContent = "Fuera de área costera de Asturias";
      detailEl.textContent = "No hay polígonos marinos a menos de 10 km de estas coordenadas.";
      return;
    }

    const { props, approxDist } = match;
    const info = SUBSTRATE_MAP[props.folk5] || {
      label: props.folk5,
      color: "#38bdf8",
      note: "Clasificación geológica EMODnet."
    };
    swatchEl.style.background = info.color;
    titleEl.textContent = approxDist > 0 ? `${info.label} (a ~${approxDist} m)` : info.label;
    const prefix = approxDist > 0
      ? `Posición en franja costera sin cubrir en 1:250k; polígono marino más próximo a ~${approxDist} m. `
      : "";
    detailEl.textContent = `${prefix}${info.note} (Clase original: ${props.detalle || props.folk7}).`;
  }

  document.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      basePoint = {
        lat: Number(btn.dataset.lat),
        lon: Number(btn.dataset.lon)
      };
      statusBadge.textContent = `Referencia: ${btn.dataset.name}`;
      evaluate();
    });
  });

  distInput.addEventListener("input", evaluate);
  bearingInput.addEventListener("input", evaluate);

  gpsBtn.addEventListener("click", () => {
    if (!("geolocation" in navigator)) {
      statusBadge.textContent = "Geolocalización no disponible en este navegador";
      return;
    }
    statusBadge.textContent = "Obteniendo señal GPS local…";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        basePoint = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude
        };
        const acc = Math.round(pos.coords.accuracy || 0);
        statusBadge.textContent = `GPS activo (±${acc} m)`;
        evaluate();
      },
      (err) => {
        statusBadge.textContent = `Error GPS (${err.code}): activa ubicación o usa punto de prueba`;
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
  });

  async function init() {
    registerSW();
    try {
      const res = await fetch("./data/asturias-fondos.geojson");
      geoData = await res.json();
      statusBadge.textContent = `Offline listo · ${geoData.features.length} polígonos cargados`;
    } catch {
      statusBadge.textContent = "Error al cargar data/asturias-fondos.geojson";
    }
  }

  init();
})();
