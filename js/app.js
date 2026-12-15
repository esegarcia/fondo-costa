(() => {
  "use strict";

  const SUBSTRATE_MAP = {
    "1. Mud to muddy Sand": { label: "Fango o fango arenoso", color: "#854d0e", note: "Fondo blando y fino; baja probabilidad de enganche, habitual en zonas abrigadas o profundas." },
    "2. Sand": { label: "Arena", color: "#eab308", note: "Fondo arenoso limpio; plomos de bola o pirámide según corriente." },
    "3. Coarse-grained sediment": { label: "Sedimento grueso / Grava", color: "#f97316", note: "Cascajo, grava o arena gruesa; zona de transición muy productiva." },
    "4. Mixed sediment": { label: "Sedimento mixto", color: "#a855f7", note: "Mezcla heterogénea de arena, grava y fango." },
    "5. Rock & boulders": { label: "Roca y bolos", color: "#ef4444", note: "Pedrero o sustrato duro; alto riesgo de enroque en fondo." }
  };

  const DEFAULT_VIEW = {
    center: [-5.85, 43.55],
    zoom: 8.2
  };

  const ASTURIAS_MAX_BOUNDS = [
    [-7.25, 43.20],
    [-4.35, 43.82]
  ];

  const EMPTY_FC = { type: "FeatureCollection", features: [] };
  const RETRIEVE_MIN_DIST = 15;
  const RETRIEVE_FRACTIONS = [0.2, 0.4, 0.6, 0.8];
  const RETRIEVE_HALF_STEP = 0.1;
  const NO_DATA_POINT_COLOR = "#64748b";
  const HARD_ROCK_PATTERN = /rock|roca|bolo|boulder|pedrero|hard/i;
  const SOFT_SUBSTRATE_PATTERN = /\b(sand|arena|mud|fango)\b/i;
  const NON_SOFT_PATTERN = /coarse|grava|cascajo|mixed|mixto/i;

  let geoData = null;
  let geoFeatureBboxes = [];
  let basePoint = null;
  let map = null;
  let mapLoaded = false;
  let placeMarkers = [];

  const statusBadge = document.getElementById("status-badge");
  const titleEl = document.getElementById("substrate-title");
  const detailEl = document.getElementById("substrate-detail");
  const retrieveWarningEl = document.getElementById("retrieve-warning");
  const swatchEl = document.getElementById("substrate-swatch");
  const coordEl = document.getElementById("coord-readout");
  const castEl = document.getElementById("cast-readout");
  const distInput = document.getElementById("dist-input");
  const bearingInput = document.getElementById("bearing-input");
  const distVal = document.getElementById("dist-val");
  const bearingVal = document.getElementById("bearing-val");
  const gpsBtn = document.getElementById("gps-btn");
  const zoomInBtn = document.getElementById("zoom-in-btn");
  const zoomOutBtn = document.getElementById("zoom-out-btn");
  const resetViewBtn = document.getElementById("reset-view-btn");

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

  function computeGeometryBbox(geometry) {
    if (!geometry) return null;
    const polys = geometry.type === "Polygon"
      ? [geometry.coordinates]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates
        : [];
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const poly of polys) {
      const outer = poly[0];
      if (!outer) continue;
      for (const pt of outer) {
        if (pt[0] < minLon) minLon = pt[0];
        if (pt[0] > maxLon) maxLon = pt[0];
        if (pt[1] < minLat) minLat = pt[1];
        if (pt[1] > maxLat) maxLat = pt[1];
      }
    }
    return minLon <= maxLon ? [minLon, minLat, maxLon, maxLat] : null;
  }

  function buildFeatureBboxes(fc) {
    if (!fc || !Array.isArray(fc.features)) return [];
    return fc.features.map((feat) => computeGeometryBbox(feat.geometry));
  }

  function findExactSubstrate(lon, lat) {
    if (!geoData) return null;
    for (let i = 0; i < geoData.features.length; i++) {
      const bbox = geoFeatureBboxes[i];
      if (bbox && (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3])) {
        continue;
      }
      const feat = geoData.features[i];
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
    return null;
  }

  function findSubstrate(lon, lat) {
    if (!geoData) return null;
    const exact = findExactSubstrate(lon, lat);
    if (exact) return exact;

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

  function substrateText(props) {
    if (!props) return "";
    const info = SUBSTRATE_MAP[props.folk5];
    return [props.folk5, props.folk7, props.detalle, info ? info.label : ""]
      .filter(Boolean)
      .join(" ");
  }

  function isHardRockySubstrate(props) {
    if (!props) return false;
    if (props.folk5 === "5. Rock & boulders") return true;
    return HARD_ROCK_PATTERN.test(substrateText(props));
  }

  function isSoftSubstrate(props) {
    if (!props) return false;
    if (props.folk5 === "1. Mud to muddy Sand" || props.folk5 === "2. Sand") return true;
    if (isHardRockySubstrate(props)) return false;
    const text = substrateText(props);
    return !NON_SOFT_PATTERN.test(text) && SOFT_SUBSTRATE_PATTERN.test(text);
  }

  function sampleRetrieveProfile(orig, dest, dist) {
    if (!geoData || !orig || !dest || dist < RETRIEVE_MIN_DIST) return [];
    const dLon = dest.lon - orig.lon;
    const dLat = dest.lat - orig.lat;
    return RETRIEVE_FRACTIONS.map((fraction) => {
      const lon = orig.lon + dLon * fraction;
      const lat = orig.lat + dLat * fraction;
      const exact = findExactSubstrate(lon, lat);
      const props = exact ? exact.props : null;
      const info = props ? SUBSTRATE_MAP[props.folk5] : null;
      return {
        fraction,
        distanceMeters: Math.round(dist * fraction),
        lon,
        lat,
        props,
        color: info ? info.color : (props ? "#38bdf8" : NO_DATA_POINT_COLOR),
        isRock: Boolean(props && isHardRockySubstrate(props))
      };
    });
  }

  function buildRetrieveWarning(targetMatch, profilePoints, dist) {
    if (!targetMatch || !isSoftSubstrate(targetMatch.props) || !profilePoints.length || dist < RETRIEVE_MIN_DIST) {
      return "";
    }

    const bands = [];
    let bandStart = null;
    let bandEnd = null;
    for (const pt of profilePoints) {
      if (pt.isRock) {
        if (bandStart === null) bandStart = pt.fraction;
        bandEnd = pt.fraction;
      } else if (bandStart !== null) {
        bands.push({
          from: Math.max(1, Math.round((bandStart - RETRIEVE_HALF_STEP) * dist)),
          to: Math.min(dist, Math.round((bandEnd + RETRIEVE_HALF_STEP) * dist))
        });
        bandStart = null;
        bandEnd = null;
      }
    }
    if (bandStart !== null) {
      bands.push({
        from: Math.max(1, Math.round((bandStart - RETRIEVE_HALF_STEP) * dist)),
        to: Math.min(dist, Math.round((bandEnd + RETRIEVE_HALF_STEP) * dist))
      });
    }

    if (!bands.length) return "";
    if (bands.length === 1) {
      return `Atención en recogida: cruza zona de roca entre ${bands[0].from} m y ${bands[0].to} m de la orilla.`;
    }
    const ranges = bands.map((b) => `${b.from}–${b.to} m`).join(" y ");
    return `Atención en recogida: cruza zonas de roca (${ranges} desde la orilla).`;
  }

  function setRetrieveWarning(message) {
    if (!retrieveWarningEl) return;
    if (message) {
      retrieveWarningEl.textContent = message;
      retrieveWarningEl.hidden = false;
    } else {
      retrieveWarningEl.textContent = "";
      retrieveWarningEl.hidden = true;
    }
  }

  function buildMapStyle(pmtilesAbsUrl) {
    return {
      version: 8,
      sources: {
        "asturias-base": {
          type: "vector",
          url: `pmtiles://${pmtilesAbsUrl}`
        },
        fondos: {
          type: "geojson",
          data: EMPTY_FC
        },
        "cast-overlay": {
          type: "geojson",
          data: EMPTY_FC
        },
        "cast-profile": {
          type: "geojson",
          data: EMPTY_FC
        }
      },
      layers: [
        {
          id: "background",
          type: "background",
          paint: {
            "background-color": "#07101d"
          }
        },
        {
          id: "earth-fill",
          type: "fill",
          source: "asturias-base",
          "source-layer": "earth",
          paint: {
            "fill-color": "#152236"
          }
        },
        {
          id: "landuse-fill",
          type: "fill",
          source: "asturias-base",
          "source-layer": "landuse",
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: {
            "fill-color": [
              "match",
              ["get", "kind"],
              ["forest", "wood", "park", "meadow", "grass", "scrub", "heath", "nature_reserve"],
              "#172b28",
              ["beach", "sand"],
              "#272c32",
              ["urban_area", "residential", "industrial", "commercial"],
              "#1c2c44",
              "#18263b"
            ],
            "fill-opacity": 0.72
          }
        },
        {
          id: "water-fill",
          type: "fill",
          source: "asturias-base",
          "source-layer": "water",
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: {
            "fill-color": "#071426"
          }
        },
        {
          id: "water-line",
          type: "line",
          source: "asturias-base",
          "source-layer": "water",
          minzoom: 9,
          filter: ["==", ["geometry-type"], "LineString"],
          paint: {
            "line-color": "#0e2948",
            "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.8, 14, 2.2]
          }
        },
        {
          id: "roads-minor",
          type: "line",
          source: "asturias-base",
          "source-layer": "roads",
          minzoom: 10,
          filter: ["in", ["get", "kind"], ["literal", ["minor_road", "path", "other"]]],
          layout: {
            "line-cap": "round",
            "line-join": "round"
          },
          paint: {
            "line-color": "#3c506d",
            "line-opacity": 0.85,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 14, 2.0]
          }
        },
        {
          id: "roads-major",
          type: "line",
          source: "asturias-base",
          "source-layer": "roads",
          minzoom: 10,
          filter: ["in", ["get", "kind"], ["literal", ["highway", "major_road", "medium_road"]]],
          layout: {
            "line-cap": "round",
            "line-join": "round"
          },
          paint: {
            "line-color": [
              "match",
              ["get", "kind"],
              "highway", "#94a3b8",
              "major_road", "#64748b",
              "#4f6583"
            ],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.1, 14, 3.0]
          }
        },
        {
          id: "fondos-fill",
          type: "fill",
          source: "fondos",
          paint: {
            "fill-color": [
              "match",
              ["get", "folk5"],
              "1. Mud to muddy Sand", "#854d0e",
              "2. Sand", "#eab308",
              "3. Coarse-grained sediment", "#f97316",
              "4. Mixed sediment", "#a855f7",
              "5. Rock & boulders", "#ef4444",
              "#38bdf8"
            ],
            "fill-opacity": 0.58
          }
        },
        {
          id: "fondos-outline",
          type: "line",
          source: "fondos",
          paint: {
            "line-color": "rgba(241, 245, 249, 0.25)",
            "line-width": 0.8
          }
        },
        {
          id: "coastline-line",
          type: "line",
          source: "asturias-base",
          "source-layer": "earth",
          paint: {
            "line-color": "#4e7099",
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.9, 14, 1.8]
          }
        },
        {
          id: "places-points",
          type: "circle",
          source: "asturias-base",
          "source-layer": "places",
          minzoom: 8.5,
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 8.5, 1.8, 13, 3.0],
            "circle-color": "#94a3b8",
            "circle-opacity": 0.45
          }
        },
        {
          id: "cast-line",
          type: "line",
          source: "cast-overlay",
          filter: ["==", ["get", "role"], "line"],
          paint: {
            "line-color": "#ffffff",
            "line-width": 2,
            "line-dasharray": [2.5, 2.5],
            "line-opacity": 0.92
          }
        },
        {
          id: "cast-profile-points",
          type: "circle",
          source: "cast-profile",
          paint: {
            "circle-radius": 3.5,
            "circle-color": ["coalesce", ["get", "color"], NO_DATA_POINT_COLOR],
            "circle-stroke-width": 1.2,
            "circle-stroke-color": "#0b1320",
            "circle-opacity": 0.95
          }
        },
        {
          id: "cast-base",
          type: "circle",
          source: "cast-overlay",
          filter: ["==", ["get", "role"], "base"],
          paint: {
            "circle-radius": 6,
            "circle-color": "#38bdf8",
            "circle-stroke-width": 2,
            "circle-stroke-color": "#0b1320"
          }
        },
        {
          id: "cast-target",
          type: "circle",
          source: "cast-overlay",
          filter: ["==", ["get", "role"], "target"],
          paint: {
            "circle-radius": ["case", ["==", ["get", "same"], true], 2.5, 5.5],
            "circle-color": "#ffffff",
            "circle-stroke-width": ["case", ["==", ["get", "same"], true], 0, 2],
            "circle-stroke-color": "#0b1320"
          }
        }
      ]
    };
  }

  function syncFondosSource() {
    if (!map || !mapLoaded || !geoData) return;
    const src = map.getSource("fondos");
    if (src) src.setData(geoData);
  }

  function updateCastProfileOverlay(profilePoints) {
    if (!map || !mapLoaded) return;
    const src = map.getSource("cast-profile");
    if (!src) return;
    if (!profilePoints || !profilePoints.length) {
      src.setData(EMPTY_FC);
      return;
    }
    const features = profilePoints.map((pt) => ({
      type: "Feature",
      properties: {
        fraction: pt.fraction,
        distanceMeters: pt.distanceMeters,
        folk5: pt.props ? pt.props.folk5 : "",
        color: pt.color,
        isRock: pt.isRock
      },
      geometry: {
        type: "Point",
        coordinates: [pt.lon, pt.lat]
      }
    }));
    src.setData({ type: "FeatureCollection", features });
  }

  function updateMapOverlay(base, target, dist, profilePoints) {
    if (!map || !mapLoaded) return;
    const src = map.getSource("cast-overlay");
    if (!src) return;

    const features = [];
    if (base) {
      if (dist > 0 && target) {
        features.push({
          type: "Feature",
          properties: { role: "line" },
          geometry: {
            type: "LineString",
            coordinates: [
              [base.lon, base.lat],
              [target.lon, target.lat]
            ]
          }
        });
      }
      features.push({
        type: "Feature",
        properties: { role: "base" },
        geometry: {
          type: "Point",
          coordinates: [base.lon, base.lat]
        }
      });
      if (target) {
        features.push({
          type: "Feature",
          properties: { role: "target", same: dist <= 0 },
          geometry: {
            type: "Point",
            coordinates: [target.lon, target.lat]
          }
        });
      }
    }

    src.setData({ type: "FeatureCollection", features });
    updateCastProfileOverlay(base && dist >= RETRIEVE_MIN_DIST ? profilePoints : []);
  }

  function clearPlaceLabels() {
    for (const marker of placeMarkers) {
      marker.remove();
    }
    placeMarkers = [];
  }

  function placePriority(props) {
    const kind = props.kind || "";
    const detail = props.kind_detail || "";
    const minZoom = Number.isFinite(Number(props.min_zoom)) ? Number(props.min_zoom) : 12;
    let rank = 30;
    if (detail === "city" || kind === "region") rank = 0;
    else if (detail === "town") rank = 5;
    else if (kind === "locality") rank = 10;
    else if (detail === "village" || detail === "hamlet") rank = 15;
    else if (kind === "neighbourhood" || kind === "macrohood") rank = 22;
    return rank + minZoom;
  }

  function syncPlaceLabels() {
    clearPlaceLabels();
    if (!map || !mapLoaded || map.getZoom() < 8.5) return;

    const rendered = map.queryRenderedFeatures({ layers: ["places-points"] });
    if (!rendered.length) return;

    const byName = new Map();
    for (const feat of rendered) {
      if (!feat.geometry || feat.geometry.type !== "Point") continue;
      const props = feat.properties || {};
      const name = typeof props.name === "string" ? props.name.trim() : "";
      if (!name) continue;
      const key = name.toLowerCase();
      const score = placePriority(props);
      const prev = byName.get(key);
      if (!prev || score < prev.score) {
        byName.set(key, {
          name,
          score,
          coords: feat.geometry.coordinates
        });
      }
    }

    const candidates = Array.from(byName.values()).sort((a, b) => a.score - b.score);
    const canvas = map.getCanvas();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const placed = [];

    for (const item of candidates) {
      if (placed.length >= 12) break;
      const pt = map.project(item.coords);
      if (pt.x < 30 || pt.x > width - 30 || pt.y < 52 || pt.y > height - 58) continue;

      const collides = placed.some(
        (p) => Math.abs(p.x - pt.x) < 76 && Math.abs(p.y - pt.y) < 26
      );
      if (collides) continue;

      placed.push(pt);
      const el = document.createElement("span");
      el.textContent = item.name;
      el.style.pointerEvents = "none";
      el.style.userSelect = "none";
      el.style.whiteSpace = "nowrap";
      el.style.fontSize = "11px";
      el.style.fontWeight = "600";
      el.style.letterSpacing = "0.01em";
      el.style.color = "rgba(226, 232, 240, 0.8)";
      el.style.textShadow = "0 1px 3px rgba(7, 16, 29, 0.95), 0 0 2px rgba(7, 16, 29, 0.95)";

      const marker = new maplibregl.Marker({
        element: el,
        anchor: "bottom",
        offset: [0, -4]
      })
        .setLngLat(item.coords)
        .addTo(map);
      placeMarkers.push(marker);
    }
  }

  function isWithinAsturiasBounds(lat, lon) {
    return (
      lon >= ASTURIAS_MAX_BOUNDS[0][0] &&
      lon <= ASTURIAS_MAX_BOUNDS[1][0] &&
      lat >= ASTURIAS_MAX_BOUNDS[0][1] &&
      lat <= ASTURIAS_MAX_BOUNDS[1][1]
    );
  }

  function focusMap(lat, lon, minZoom) {
    if (!map || !isWithinAsturiasBounds(lat, lon)) return;
    map.easeTo({
      center: [lon, lat],
      zoom: Math.max(map.getZoom(), minZoom),
      duration: 420
    });
  }

  function initMap() {
    if (typeof maplibregl === "undefined" || typeof pmtiles === "undefined") {
      statusBadge.textContent = "Motor de mapa no disponible; consulta por GPS/chips activa";
      return;
    }

    try {
      const pmtilesAbsUrl = new URL("./data/asturias.pmtiles", window.location.href).href;
      const protocol = new pmtiles.Protocol();
      protocol.add(new pmtiles.PMTiles(pmtilesAbsUrl));
      maplibregl.addProtocol("pmtiles", protocol.tile);

      map = new maplibregl.Map({
        container: "map",
        style: buildMapStyle(pmtilesAbsUrl),
        center: DEFAULT_VIEW.center,
        zoom: DEFAULT_VIEW.zoom,
        minZoom: 7.2,
        maxZoom: 15.5,
        maxBounds: ASTURIAS_MAX_BOUNDS,
        attributionControl: false
      });

      map.on("load", () => {
        mapLoaded = true;
        syncFondosSource();
        if (basePoint) {
          evaluate();
        }
        syncPlaceLabels();
      });

      map.on("idle", syncPlaceLabels);

      map.on("click", (e) => {
        basePoint = {
          lat: e.lngLat.lat,
          lon: e.lngLat.lng
        };
        statusBadge.textContent = "Punto seleccionado en mapa";
        evaluate();
      });
    } catch {
      statusBadge.textContent = "No se pudo inicializar el mapa local";
    }
  }

  function evaluate() {
    const dist = Number(distInput.value);
    const bearing = Number(bearingInput.value);
    distVal.textContent = `${dist} m`;
    bearingVal.textContent = `${bearing}° (${cardinalLabel(bearing)})`;
    castEl.textContent = `${dist} m · ${bearing}° ${cardinalLabel(bearing)}`;

    if (!basePoint) {
      updateMapOverlay(null, null, 0, []);
      setRetrieveWarning("");
      return;
    }

    const target = projectPoint(basePoint.lat, basePoint.lon, dist, bearing);
    const profilePoints = dist >= RETRIEVE_MIN_DIST
      ? sampleRetrieveProfile(basePoint, target, dist)
      : [];
    coordEl.textContent = `${target.lat.toFixed(5)}, ${target.lon.toFixed(5)}`;
    updateMapOverlay(basePoint, target, dist, profilePoints);

    const match = findSubstrate(target.lon, target.lat);
    if (!match) {
      swatchEl.style.background = "#475569";
      titleEl.textContent = "Fuera de área costera de Asturias";
      detailEl.textContent = "No hay polígonos marinos a menos de 10 km de estas coordenadas.";
      setRetrieveWarning("");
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
    setRetrieveWarning(buildRetrieveWarning(match, profilePoints, dist));
  }

  if (zoomInBtn) {
    zoomInBtn.addEventListener("click", () => {
      if (map) map.zoomIn({ duration: 220 });
    });
  }

  if (zoomOutBtn) {
    zoomOutBtn.addEventListener("click", () => {
      if (map) map.zoomOut({ duration: 220 });
    });
  }

  if (resetViewBtn) {
    resetViewBtn.addEventListener("click", () => {
      if (map) {
        map.easeTo({
          center: DEFAULT_VIEW.center,
          zoom: DEFAULT_VIEW.zoom,
          bearing: 0,
          pitch: 0,
          duration: 380
        });
      }
    });
  }

  document.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      basePoint = {
        lat: Number(btn.dataset.lat),
        lon: Number(btn.dataset.lon)
      };
      statusBadge.textContent = `Referencia: ${btn.dataset.name}`;
      focusMap(basePoint.lat, basePoint.lon, 12.2);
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
        focusMap(basePoint.lat, basePoint.lon, 13);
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
    initMap();
    try {
      const res = await fetch("./data/asturias-fondos.geojson");
      geoData = await res.json();
      geoFeatureBboxes = buildFeatureBboxes(geoData);
      syncFondosSource();
      statusBadge.textContent = `Mapa offline listo · ${geoData.features.length} polígonos`;
      if (basePoint) evaluate();
    } catch {
      statusBadge.textContent = "Error al cargar data/asturias-fondos.geojson";
    }
  }

  init();
})();
