(() => {
  "use strict";

  const SUBSTRATE_MAP = {
    "1. Mud to muddy Sand": {
      label: "Fango / fango arenoso",
      color: "#854d0e",
      risk: "low",
      note: "Fondo blando sin enganches. Usa plomo de bola o pirámide suave y recogida pausada."
    },
    "2. Sand": {
      label: "Arena",
      color: "#eab308",
      risk: "low",
      note: "Arena limpia. Plomo de bola, pirámide o varilla según corriente; recogida uniforme."
    },
    "3. Coarse-grained sediment": {
      label: "Grava / sedimento grueso",
      color: "#f97316",
      risk: "medium",
      note: "Cascajo y transición productiva. Usa bajo reforzado, plomo de pirámide y recogida firme."
    },
    "4. Mixed sediment": {
      label: "Sedimento mixto",
      color: "#a855f7",
      risk: "medium",
      note: "Mezcla de arena, grava y fango. Valora plomo de aletas y mantén tensión al recoger."
    },
    "5. Rock & boulders": {
      label: "Roca y bolos",
      color: "#ef4444",
      risk: "high",
      note: "Pedrero duro con alto enroque. Usa bajo con fusible o plomo de aletas y recoge en alto."
    }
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
  const MAX_CAST_DIST = 300;
  const COMPASS_TIMEOUT_MS = 1200;
  const COMPASS_SMOOTH_ALPHA = 0.25;
  const NO_DATA_POINT_COLOR = "#64748b";
  const ROUGH_POINT_COLOR = "#ef4444";
  const ROUGHNESS_SOURCE_ID = "asturias-detalle";
  const ROUGHNESS_SOURCE_LAYER = "rugosidad_costa";
  const ROUGHNESS_PATTERN_ID = "rugosidad-hatch";
  const ROUGHNESS_SAMPLE_ZOOM = 15;
  const ROUGHNESS_TILE_CACHE_LIMIT = 64;
  const FAVORITES_STORAGE_KEY = "fondo_costa_favorites_v1";
  const NIGHT_MODE_STORAGE_KEY = "fondo_costa_night_mode_v1";
  const TIDE_REFRESH_MS = 60000;
  const HARD_ROCK_PATTERN = /rock|roca|bolo|boulder|pedrero|hard/i;
  const SOFT_SUBSTRATE_PATTERN = /\b(sand|arena|mud|fango)\b/i;
  const NON_SOFT_PATTERN = /coarse|grava|cascajo|mixed|mixto/i;
  const textDecoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8") : null;

  let geoData = null;
  let geoFeatureBboxes = [];
  let coastalPlaces = [];
  let favorites = [];
  let basePoint = null;
  let activePlaceName = "";
  let map = null;
  let mapLoaded = false;
  let placeMarkers = [];
  let targetMarker = null;
  let targetMarkerEl = null;
  let isDraggingTarget = false;
  let suppressMapClickUntil = 0;
  let detallePmtiles = null;
  let evalSeq = 0;
  let searchMatches = [];
  let searchActiveIndex = -1;
  let compassActive = false;
  let compassRequesting = false;
  let compassGotReading = false;
  let compassHasAbsoluteEvent = false;
  let compassSmoothedHeading = null;
  let compassTimeoutId = null;
  let nightMode = false;
  let wakeLockManual = false;
  let wakeLockSentinel = null;
  let lastTideLon = null;
  const roughnessTileCache = new Map();
  const roughnessPending = new Map();

  const statusBadge = document.getElementById("status-badge");
  const statusTextEl = document.getElementById("status-text");
  const legendToggleBtn = document.getElementById("legend-toggle-btn");
  const nightBtn = document.getElementById("night-btn");
  const wakelockBtn = document.getElementById("wakelock-btn");
  const mapLegendEl = document.getElementById("map-legend");
  const titleEl = document.getElementById("substrate-title");
  const riskBadgeEl = document.getElementById("risk-badge");
  const detailEl = document.getElementById("substrate-detail");
  const tideReadoutEl = document.getElementById("tide-readout");
  const retrieveWarningEl = document.getElementById("retrieve-warning");
  const swatchEl = document.getElementById("substrate-swatch");
  const coordEl = document.getElementById("coord-readout");
  const castEl = document.getElementById("cast-readout");
  const distInput = document.getElementById("dist-input");
  const bearingInput = document.getElementById("bearing-input");
  const compassBtn = document.getElementById("compass-btn");
  const distVal = document.getElementById("dist-val");
  const bearingVal = document.getElementById("bearing-val");
  const distChips = Array.from(document.querySelectorAll(".dist-chip"));
  const gpsBtn = document.getElementById("gps-btn");
  const zoomInBtn = document.getElementById("zoom-in-btn");
  const zoomOutBtn = document.getElementById("zoom-out-btn");
  const resetViewBtn = document.getElementById("reset-view-btn");
  const searchInput = document.getElementById("place-search");
  const searchClearBtn = document.getElementById("search-clear-btn");
  const searchResultsEl = document.getElementById("search-results");
  const favToggleBtn = document.getElementById("favorites-toggle-btn");
  const favCountEl = document.getElementById("fav-count");
  const favPopoverEl = document.getElementById("favorites-popover");
  const favNameInput = document.getElementById("fav-name-input");
  const favSaveBtn = document.getElementById("fav-save-btn");
  const favHintEl = document.getElementById("fav-hint");
  const favListEl = document.getElementById("fav-list");

  function setStatus(text, isError = false) {
    if (statusTextEl) {
      statusTextEl.textContent = text;
    } else if (statusBadge) {
      statusBadge.textContent = text;
    }
    if (statusBadge) {
      statusBadge.classList.toggle("is-error", Boolean(isError));
    }
  }

  function registerSW() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  function normalizeText(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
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

  function computeBearing(lat1, lon1, lat2, lon2) {
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const y = Math.sin(dLon) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) -
      Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
    return (Math.round((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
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

  function formatBearing(deg) {
    const normalized = ((Math.round(deg) % 360) + 360) % 360;
    return `${String(normalized).padStart(3, "0")}° ${cardinalLabel(normalized)}`;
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

  function decodeUtf8(bytes, start, end) {
    const slice = bytes.subarray(start, end);
    if (textDecoder) return textDecoder.decode(slice);
    let out = "";
    for (let i = 0; i < slice.length; i++) out += String.fromCharCode(slice[i]);
    return out;
  }

  function readVarint(bytes, state) {
    let result = 0;
    let multiplier = 1;
    while (state.pos < bytes.length) {
      const b = bytes[state.pos++];
      result += (b & 0x7f) * multiplier;
      if (b < 0x80) return result;
      multiplier *= 128;
    }
    return result;
  }

  function skipProtobufField(bytes, state, wireType) {
    if (wireType === 0) {
      readVarint(bytes, state);
    } else if (wireType === 1) {
      state.pos += 8;
    } else if (wireType === 2) {
      const len = readVarint(bytes, state);
      state.pos += len;
    } else if (wireType === 5) {
      state.pos += 4;
    } else {
      state.pos = bytes.length;
    }
  }

  function decodeZigZag(n) {
    return (n >>> 1) ^ -(n & 1);
  }

  function decodeMvtValue(bytes, start, end) {
    const state = { pos: start };
    while (state.pos < end) {
      const tag = readVarint(bytes, state);
      const field = tag >>> 3;
      const wt = tag & 7;
      if (field === 1 && wt === 2) {
        const len = readVarint(bytes, state);
        return decodeUtf8(bytes, state.pos, state.pos + len);
      }
      if (field === 2 && wt === 5) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset + state.pos, 4);
        return dv.getFloat32(0, true);
      }
      if (field === 3 && wt === 1) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset + state.pos, 8);
        return dv.getFloat64(0, true);
      }
      if ((field === 4 || field === 5) && wt === 0) {
        return readVarint(bytes, state);
      }
      if (field === 6 && wt === 0) {
        return decodeZigZag(readVarint(bytes, state));
      }
      if (field === 7 && wt === 0) {
        return Boolean(readVarint(bytes, state));
      }
      skipProtobufField(bytes, state, wt);
    }
    return null;
  }

  function computeRingBbox(ring) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of ring) {
      if (pt[0] < minX) minX = pt[0];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    }
    return [minX, minY, maxX, maxY];
  }

  function decodeMvtPolygonFeature(bytes, start, end, keys, values) {
    const state = { pos: start };
    let geomType = 0;
    let claseVal = null;
    let geomStart = -1;
    let geomEnd = -1;

    while (state.pos < end) {
      const tag = readVarint(bytes, state);
      const field = tag >>> 3;
      const wt = tag & 7;
      if (field === 2 && wt === 2) {
        const len = readVarint(bytes, state);
        const tagEnd = state.pos + len;
        while (state.pos < tagEnd) {
          const kIdx = readVarint(bytes, state);
          const vIdx = readVarint(bytes, state);
          if (keys[kIdx] === "clase") {
            claseVal = Number(values[vIdx]);
          }
        }
      } else if (field === 3 && wt === 0) {
        geomType = readVarint(bytes, state);
      } else if (field === 4 && wt === 2) {
        const len = readVarint(bytes, state);
        geomStart = state.pos;
        geomEnd = state.pos + len;
        state.pos = geomEnd;
      } else {
        skipProtobufField(bytes, state, wt);
      }
    }

    if (geomType !== 3 || claseVal !== 1 || geomStart < 0) return [];

    const gState = { pos: geomStart };
    let x = 0;
    let y = 0;
    let ring = [];
    const polygons = [];
    let currentPoly = null;

    while (gState.pos < geomEnd) {
      const cmdInt = readVarint(bytes, gState);
      const cmd = cmdInt & 0x7;
      const count = cmdInt >>> 3;
      if (cmd === 1) {
        for (let i = 0; i < count; i++) {
          x += decodeZigZag(readVarint(bytes, gState));
          y += decodeZigZag(readVarint(bytes, gState));
          ring = [[x, y]];
        }
      } else if (cmd === 2) {
        for (let i = 0; i < count; i++) {
          x += decodeZigZag(readVarint(bytes, gState));
          y += decodeZigZag(readVarint(bytes, gState));
          ring.push([x, y]);
        }
      } else if (cmd === 7) {
        for (let i = 0; i < count; i++) {
          if (ring.length >= 3) {
            ring.push(ring[0]);
            let signedArea = 0;
            for (let k = 0; k < ring.length - 1; k++) {
              signedArea += ring[k][0] * ring[k + 1][1] - ring[k + 1][0] * ring[k][1];
            }
            if (signedArea > 0) {
              currentPoly = { rings: [ring], bbox: computeRingBbox(ring) };
              polygons.push(currentPoly);
            } else if (signedArea < 0 && currentPoly) {
              currentPoly.rings.push(ring);
            }
          }
          ring = [];
        }
      } else {
        break;
      }
    }

    return polygons;
  }

  function decodeRoughnessMvt(buffer) {
    if (!buffer || !buffer.byteLength) return null;
    const bytes = new Uint8Array(buffer);
    const state = { pos: 0 };

    while (state.pos < bytes.length) {
      const tag = readVarint(bytes, state);
      const field = tag >>> 3;
      const wt = tag & 7;
      if (field === 3 && wt === 2) {
        const len = readVarint(bytes, state);
        const layerStart = state.pos;
        const layerEnd = state.pos + len;
        state.pos = layerEnd;

        const lState = { pos: layerStart };
        let name = "";
        let extent = 4096;
        const keys = [];
        const values = [];
        const featRanges = [];

        while (lState.pos < layerEnd) {
          const lTag = readVarint(bytes, lState);
          const lField = lTag >>> 3;
          const lWt = lTag & 7;
          if (lField === 1 && lWt === 2) {
            const nLen = readVarint(bytes, lState);
            name = decodeUtf8(bytes, lState.pos, lState.pos + nLen);
            lState.pos += nLen;
          } else if (lField === 2 && lWt === 2) {
            const fLen = readVarint(bytes, lState);
            featRanges.push([lState.pos, lState.pos + fLen]);
            lState.pos += fLen;
          } else if (lField === 3 && lWt === 2) {
            const kLen = readVarint(bytes, lState);
            keys.push(decodeUtf8(bytes, lState.pos, lState.pos + kLen));
            lState.pos += kLen;
          } else if (lField === 4 && lWt === 2) {
            const vLen = readVarint(bytes, lState);
            values.push(decodeMvtValue(bytes, lState.pos, lState.pos + vLen));
            lState.pos += vLen;
          } else if (lField === 5 && lWt === 0) {
            extent = readVarint(bytes, lState);
          } else {
            skipProtobufField(bytes, lState, lWt);
          }
        }

        if (name === ROUGHNESS_SOURCE_LAYER) {
          const polygons = [];
          for (const [fStart, fEnd] of featRanges) {
            const decoded = decodeMvtPolygonFeature(bytes, fStart, fEnd, keys, values);
            for (const poly of decoded) polygons.push(poly);
          }
          return polygons.length ? { extent, polygons } : null;
        }
      } else {
        skipProtobufField(bytes, state, wt);
      }
    }
    return null;
  }

  function lonLatToTileCoord(lon, lat, z) {
    const n = 2 ** z;
    const xFloat = ((lon + 180) / 360) * n;
    const latRad = (lat * Math.PI) / 180;
    const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
    const tx = Math.floor(xFloat);
    const ty = Math.floor(yFloat);
    return {
      z,
      tx,
      ty,
      key: `${z}/${tx}/${ty}`,
      fracX: xFloat - tx,
      fracY: yFloat - ty
    };
  }

  function cacheRoughnessTile(key, value) {
    if (roughnessTileCache.has(key)) {
      roughnessTileCache.delete(key);
    } else if (roughnessTileCache.size >= ROUGHNESS_TILE_CACHE_LIMIT) {
      const oldestKey = roughnessTileCache.keys().next().value;
      roughnessTileCache.delete(oldestKey);
    }
    roughnessTileCache.set(key, value);
  }

  function loadRoughnessTile(tile) {
    if (!detallePmtiles) return Promise.resolve(null);
    if (roughnessTileCache.has(tile.key)) {
      return Promise.resolve(roughnessTileCache.get(tile.key));
    }
    if (roughnessPending.has(tile.key)) {
      return roughnessPending.get(tile.key);
    }

    const promise = detallePmtiles
      .getZxy(tile.z, tile.tx, tile.ty)
      .then((resp) => {
        const parsed = resp && resp.data ? decodeRoughnessMvt(resp.data) : null;
        cacheRoughnessTile(tile.key, parsed);
        return parsed;
      })
      .catch(() => null)
      .finally(() => {
        roughnessPending.delete(tile.key);
      });

    roughnessPending.set(tile.key, promise);
    return promise;
  }

  function sampleRoughnessCached(lon, lat) {
    const tile = lonLatToTileCoord(lon, lat, ROUGHNESS_SAMPLE_ZOOM);
    if (!detallePmtiles) {
      return { ready: true, isRough: false, tile };
    }
    if (!roughnessTileCache.has(tile.key)) {
      return { ready: false, isRough: false, tile };
    }
    const tileData = roughnessTileCache.get(tile.key);
    if (!tileData || !tileData.polygons.length) {
      return { ready: true, isRough: false, tile };
    }
    const px = tile.fracX * tileData.extent;
    const py = tile.fracY * tileData.extent;
    for (const poly of tileData.polygons) {
      const b = poly.bbox;
      if (px < b[0] || px > b[2] || py < b[1] || py > b[3]) continue;
      if (pointInPolygon(px, py, poly.rings)) {
        return { ready: true, isRough: true, tile };
      }
    }
    return { ready: true, isRough: false, tile };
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
      const isRegionalRock = Boolean(props && isHardRockySubstrate(props));
      const roughSample = sampleRoughnessCached(lon, lat);
      const isRough = roughSample.isRough;
      const baseColor = info ? info.color : (props ? "#38bdf8" : NO_DATA_POINT_COLOR);
      return {
        fraction,
        distanceMeters: Math.round(dist * fraction),
        lon,
        lat,
        props,
        color: !isRegionalRock && isRough ? ROUGH_POINT_COLOR : baseColor,
        isRegionalRock,
        isRough,
        roughReady: roughSample.ready,
        roughTile: roughSample.tile,
        isRock: isRegionalRock || isRough
      };
    });
  }

  function buildRetrieveWarning(targetMatch, targetRough, profilePoints, dist) {
    if (!profilePoints.length || dist < RETRIEVE_MIN_DIST) {
      return "";
    }
    if (targetMatch && isHardRockySubstrate(targetMatch.props)) {
      return "";
    }

    const bands = [];
    let bandStart = null;
    let bandEnd = null;
    let bandHasRough = false;
    let anyRoughBand = false;

    const pushBand = () => {
      bands.push({
        from: Math.max(1, Math.round((bandStart - RETRIEVE_HALF_STEP) * dist)),
        to: Math.min(dist, Math.round((bandEnd + RETRIEVE_HALF_STEP) * dist)),
        hasRough: bandHasRough
      });
      if (bandHasRough) anyRoughBand = true;
      bandStart = null;
      bandEnd = null;
      bandHasRough = false;
    };

    for (const pt of profilePoints) {
      if (pt.isRock) {
        if (bandStart === null) bandStart = pt.fraction;
        bandEnd = pt.fraction;
        if (pt.isRough) bandHasRough = true;
      } else if (bandStart !== null) {
        pushBand();
      }
    }
    if (bandStart !== null) {
      pushBand();
    }

    if (!bands.length) return "";

    const ranges = bands.map((b) => `${b.from}–${b.to} m`).join(" y ");
    if (anyRoughBand) {
      return `Recogida: cruza rugosidad local (${ranges} de orilla). Eleva la caña y usa fusible o aletas.`;
    }

    if (!targetMatch || !isSoftSubstrate(targetMatch.props)) {
      return "";
    }
    return `Recogida: el trayecto cruza zona de roca (${ranges} de orilla). Recoge con la caña alta.`;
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

  function setRiskBadge(level, text) {
    if (!riskBadgeEl) return;
    riskBadgeEl.className = `risk-badge risk-${level}`;
    riskBadgeEl.textContent = text;
  }

  function createRoughnessPatternImage() {
    const size = 16;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const diag = (x + y) % 8;
        if (diag === 0) {
          data[idx] = 248;
          data[idx + 1] = 250;
          data[idx + 2] = 252;
          data[idx + 3] = 150;
        } else if (diag === 1) {
          data[idx] = 7;
          data[idx + 1] = 16;
          data[idx + 2] = 29;
          data[idx + 3] = 115;
        } else if (diag === 4 && (x % 4 === 0)) {
          data[idx] = 226;
          data[idx + 1] = 232;
          data[idx + 2] = 240;
          data[idx + 3] = 72;
        }
      }
    }
    return { width: size, height: size, data };
  }

  function ensureRoughnessPatternImage() {
    if (!map || map.hasImage(ROUGHNESS_PATTERN_ID)) return;
    map.addImage(ROUGHNESS_PATTERN_ID, createRoughnessPatternImage());
  }

  function buildMapStyle(pmtilesAbsUrl, detalleAbsUrl) {
    return {
      version: 8,
      sources: {
        "asturias-base": {
          type: "vector",
          url: `pmtiles://${pmtilesAbsUrl}`
        },
        [ROUGHNESS_SOURCE_ID]: {
          type: "vector",
          url: `pmtiles://${detalleAbsUrl}`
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
          id: "rugosidad-pattern",
          type: "fill",
          source: ROUGHNESS_SOURCE_ID,
          "source-layer": ROUGHNESS_SOURCE_LAYER,
          minzoom: 12,
          filter: ["==", ["get", "clase"], 1],
          paint: {
            "fill-pattern": ROUGHNESS_PATTERN_ID,
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.48, 13.5, 0.72, 15, 0.85]
          }
        },
        {
          id: "rugosidad-outline",
          type: "line",
          source: ROUGHNESS_SOURCE_ID,
          "source-layer": ROUGHNESS_SOURCE_LAYER,
          minzoom: 12,
          filter: ["==", ["get", "clase"], 1],
          paint: {
            "line-color": "rgba(248, 250, 252, 0.34)",
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 15, 1.1]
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
            "circle-radius": ["case", ["==", ["get", "same"], true], 2.5, 4.5],
            "circle-color": "#ffffff",
            "circle-stroke-width": ["case", ["==", ["get", "same"], true], 0, 1.5],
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
        isRock: pt.isRock,
        isRough: pt.isRough
      },
      geometry: {
        type: "Point",
        coordinates: [pt.lon, pt.lat]
      }
    }));
    src.setData({ type: "FeatureCollection", features });
  }

  function ensureTargetMarker() {
    if (!map || typeof maplibregl === "undefined") return null;
    if (targetMarker) return targetMarker;

    targetMarkerEl = document.createElement("div");
    targetMarkerEl.className = "target-drag-handle";
    targetMarkerEl.setAttribute("role", "slider");
    targetMarkerEl.setAttribute("aria-label", "Arrastrar objetivo de lance");
    targetMarkerEl.title = "Arrastra para ajustar distancia y rumbo";

    targetMarker = new maplibregl.Marker({
      element: targetMarkerEl,
      draggable: true,
      anchor: "center"
    });

    targetMarker.on("dragstart", () => {
      isDraggingTarget = true;
      stopCompass({ silent: true });
      targetMarkerEl.classList.add("is-dragging");
      closePopovers();
    });

    targetMarker.on("drag", () => {
      if (!basePoint) return;
      const ll = targetMarker.getLngLat();
      const rawDist = Math.round(distMeters(basePoint.lat, basePoint.lon, ll.lat, ll.lng));
      const clampedDist = Math.max(0, Math.min(MAX_CAST_DIST, rawDist));
      const nextBearing = clampedDist > 0
        ? computeBearing(basePoint.lat, basePoint.lon, ll.lat, ll.lng)
        : Number(bearingInput.value);

      distInput.value = String(clampedDist);
      bearingInput.value = String(nextBearing);

      if (rawDist > MAX_CAST_DIST) {
        const clampedPt = projectPoint(basePoint.lat, basePoint.lon, MAX_CAST_DIST, nextBearing);
        targetMarker.setLngLat([clampedPt.lon, clampedPt.lat]);
      }

      evaluate({ fromMarkerDrag: true });
    });

    targetMarker.on("dragend", () => {
      isDraggingTarget = false;
      suppressMapClickUntil = Date.now() + 200;
      targetMarkerEl.classList.remove("is-dragging");
      evaluate();
    });

    return targetMarker;
  }

  function syncTargetMarker(target, fromMarkerDrag) {
    if (!map || !mapLoaded) return;
    if (!basePoint || !target) {
      if (targetMarker) targetMarker.remove();
      return;
    }
    const marker = ensureTargetMarker();
    if (!marker) return;
    if (!fromMarkerDrag) {
      marker.setLngLat([target.lon, target.lat]);
    }
    if (!marker._map) {
      marker.addTo(map);
    }
  }

  function updateMapOverlay(base, target, dist, profilePoints, fromMarkerDrag = false) {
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
    syncTargetMarker(target, fromMarkerDrag);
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
      if (pt.x < 30 || pt.x > width - 30 || pt.y < 52 || pt.y > height - 42) continue;
      if (pt.x < 68 && pt.y > height - 205) continue;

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
      el.style.color = "rgba(226, 232, 240, 0.82)";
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

  function syncDistChips(dist) {
    for (const chip of distChips) {
      const active = Number(chip.dataset.dist) === dist;
      chip.classList.toggle("is-active", active);
      chip.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  function renderEvaluation(target, dist, profilePoints, targetRough, fromMarkerDrag = false) {
    coordEl.textContent = `${target.lat.toFixed(5)}, ${target.lon.toFixed(5)}`;
    coordEl.disabled = false;
    updateMapOverlay(basePoint, target, dist, profilePoints, fromMarkerDrag);

    const match = findSubstrate(target.lon, target.lat);
    if (!match) {
      if (targetRough) {
        swatchEl.style.background = ROUGH_POINT_COLOR;
        titleEl.textContent = "Lastra / pedrero local";
        setRiskBadge("high", "Riesgo alto");
        detailEl.textContent = "Relieve MDT05 detecta rugosidad costera. Usa bajo con fusible o plomo de aletas y recoge en alto.";
        setRetrieveWarning(buildRetrieveWarning(null, targetRough, profilePoints, dist));
        return;
      }
      swatchEl.style.background = "#475569";
      titleEl.textContent = "Fuera del litoral de Asturias";
      setRiskBadge("none", "Sin datos");
      detailEl.textContent = "Sin polígonos marinos a menos de 10 km. Selecciona un punto en la costa asturiana.";
      setRetrieveWarning("");
      return;
    }

    const { props, approxDist } = match;
    const info = SUBSTRATE_MAP[props.folk5] || {
      label: props.folk5,
      color: "#38bdf8",
      risk: "medium",
      note: "Sustrato geológico EMODnet. Adapta plomo y recogida según corriente."
    };
    const isRegionalRock = isHardRockySubstrate(props);
    const approxTag = approxDist > 0 ? ` (~${approxDist} m)` : "";

    if (targetRough && !isRegionalRock) {
      swatchEl.style.background = `linear-gradient(135deg, ${info.color} 50%, ${ROUGH_POINT_COLOR} 50%)`;
      titleEl.textContent = `${info.label} · Lastra / pedrero local`;
      setRiskBadge("high", "Riesgo alto");
      detailEl.textContent = `MDT05 detecta rugosidad local sobre ${info.label.toLowerCase()}${approxTag}. Usa plomo con fusible/aletas y recoge en alto.`;
    } else if (targetRough && isRegionalRock) {
      swatchEl.style.background = info.color;
      titleEl.textContent = `${info.label} · Relieve abrupto`;
      setRiskBadge("high", "Riesgo alto");
      detailEl.textContent = `Pedrero confirmado por MDT05${approxTag}. Imprescindible plomo perdido con fusible y recogida rápida alta.`;
    } else {
      swatchEl.style.background = info.color;
      titleEl.textContent = `${info.label}${approxTag}`;
      if (isRegionalRock || info.risk === "high") {
        setRiskBadge("high", "Riesgo alto");
      } else if (info.risk === "medium") {
        setRiskBadge("medium", "Riesgo medio");
      } else {
        setRiskBadge("low", "Riesgo bajo");
      }
      detailEl.textContent = approxDist > 0
        ? `Franja costera (~${approxDist} m a polígono). ${info.note}`
        : info.note;
    }

    setRetrieveWarning(buildRetrieveWarning(match, targetRough, profilePoints, dist));
  }

  function evaluate(options = {}) {
    const fromMarkerDrag = Boolean(options.fromMarkerDrag);
    const seq = ++evalSeq;
    const dist = Math.max(0, Math.min(MAX_CAST_DIST, Number(distInput.value) || 0));
    const bearing = ((Number(bearingInput.value) || 0) % 360 + 360) % 360;
    const bearingFmt = formatBearing(bearing);

    distVal.textContent = `${dist} m`;
    bearingVal.textContent = bearingFmt;
    castEl.textContent = `${dist} m · ${bearingFmt}`;
    syncDistChips(dist);

    if (!basePoint) {
      coordEl.textContent = "—";
      coordEl.disabled = true;
      updateMapOverlay(null, null, 0, [], false);
      setRetrieveWarning("");
      syncFavoriteFormState();
      return;
    }

    syncFavoriteFormState();
    updateTideReadout(false);
    const target = projectPoint(basePoint.lat, basePoint.lon, dist, bearing);
    const targetRoughSample = sampleRoughnessCached(target.lon, target.lat);
    const profilePoints = dist >= RETRIEVE_MIN_DIST
      ? sampleRetrieveProfile(basePoint, target, dist)
      : [];

    renderEvaluation(target, dist, profilePoints, targetRoughSample.isRough, fromMarkerDrag);

    const missingTiles = new Map();
    if (!targetRoughSample.ready) {
      missingTiles.set(targetRoughSample.tile.key, targetRoughSample.tile);
    }
    for (const pt of profilePoints) {
      if (!pt.roughReady && pt.roughTile) {
        missingTiles.set(pt.roughTile.key, pt.roughTile);
      }
    }

    if (missingTiles.size && detallePmtiles) {
      Promise.all(Array.from(missingTiles.values(), (tile) => loadRoughnessTile(tile))).then(() => {
        if (seq !== evalSeq || !basePoint) return;
        const freshTargetRough = sampleRoughnessCached(target.lon, target.lat).isRough;
        const freshProfile = dist >= RETRIEVE_MIN_DIST
          ? sampleRetrieveProfile(basePoint, target, dist)
          : [];
        renderEvaluation(target, dist, freshProfile, freshTargetRough, isDraggingTarget);
      });
    }
  }

  /* =========================================================
     LEGEND, SEARCH & FAVORITES POPOVERS
     ========================================================= */
  function setLegendOpen(open) {
    if (!mapLegendEl || !legendToggleBtn) return;
    mapLegendEl.hidden = !open;
    legendToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function closeSearchResults() {
    if (!searchResultsEl || !searchInput) return;
    searchResultsEl.hidden = true;
    searchInput.setAttribute("aria-expanded", "false");
    searchActiveIndex = -1;
  }

  function setFavoritesOpen(open) {
    if (!favPopoverEl || !favToggleBtn) return;
    if (open) {
      closeSearchResults();
      if (basePoint && favNameInput) {
        favNameInput.value = activePlaceName || `${basePoint.lat.toFixed(4)}, ${basePoint.lon.toFixed(4)}`;
      }
      syncFavoriteFormState();
    }
    favPopoverEl.hidden = !open;
    favToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function closePopovers() {
    closeSearchResults();
    setFavoritesOpen(false);
  }

  function selectPlace(item) {
    if (!item) return;
    basePoint = { lat: Number(item.lat), lon: Number(item.lon) };
    activePlaceName = item.n;
    if (searchInput) {
      searchInput.value = item.n;
      syncSearchClearBtn();
    }
    closeSearchResults();
    setStatus(`${item.t}: ${item.n}`);
    focusMap(basePoint.lat, basePoint.lon, 13.2);
    evaluate();
  }

  function syncSearchClearBtn() {
    if (!searchClearBtn || !searchInput) return;
    searchClearBtn.hidden = !searchInput.value.length;
  }

  function renderSearchMatches(query) {
    if (!searchResultsEl || !searchInput) return;
    const q = normalizeText(query);
    if (!q) {
      closeSearchResults();
      return;
    }

    const prefix = [];
    const contains = [];
    for (const item of coastalPlaces) {
      if (item._norm.startsWith(q)) {
        prefix.push(item);
      } else if (item._norm.includes(q)) {
        contains.push(item);
      }
      if (prefix.length >= 7) break;
    }
    searchMatches = prefix.concat(contains).slice(0, 7);
    searchActiveIndex = searchMatches.length ? 0 : -1;

    searchResultsEl.textContent = "";
    if (!searchMatches.length) {
      const li = document.createElement("li");
      li.className = "search-empty";
      li.textContent = "Sin topónimos costeros coincidentes";
      searchResultsEl.appendChild(li);
    } else {
      searchMatches.forEach((item, idx) => {
        const li = document.createElement("li");
        li.className = idx === searchActiveIndex ? "search-item is-highlighted" : "search-item";
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", idx === searchActiveIndex ? "true" : "false");

        const nameSpan = document.createElement("span");
        nameSpan.className = "search-item-name";
        nameSpan.textContent = item.n;

        const tagSpan = document.createElement("span");
        tagSpan.className = "search-item-tag";
        tagSpan.textContent = item.t;

        li.appendChild(nameSpan);
        li.appendChild(tagSpan);

        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
          selectPlace(item);
        });
        li.addEventListener("click", () => {
          selectPlace(item);
        });
        searchResultsEl.appendChild(li);
      });
    }

    searchResultsEl.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
  }

  function highlightSearchIndex(nextIndex) {
    if (!searchMatches.length || !searchResultsEl) return;
    searchActiveIndex = (nextIndex + searchMatches.length) % searchMatches.length;
    const items = searchResultsEl.querySelectorAll(".search-item");
    items.forEach((el, idx) => {
      const active = idx === searchActiveIndex;
      el.classList.toggle("is-highlighted", active);
      el.setAttribute("aria-selected", active ? "true" : "false");
      if (active) el.scrollIntoView({ block: "nearest" });
    });
  }

  /* =========================================================
     FAVORITES (localStorage)
     ========================================================= */
  function loadFavorites() {
    try {
      const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((f) => {
        if (!f || typeof f.name !== "string") return false;
        const lat = Number(f.lat);
        const lon = Number(f.lon);
        return (
          Number.isFinite(lat) &&
          Number.isFinite(lon) &&
          lat >= -90 &&
          lat <= 90 &&
          lon >= -180 &&
          lon <= 180
        );
      });
    } catch {
      return [];
    }
  }

  function persistFavorites() {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites));
    } catch {
      // Ignora fallo de cuota o modo privado
    }
  }

  function syncFavoriteFormState() {
    if (!favSaveBtn || !favHintEl) return;
    const hasPoint = Boolean(basePoint);
    favSaveBtn.disabled = !hasPoint;
    if (!hasPoint) {
      favHintEl.textContent = "Selecciona un punto en el mapa o GPS para guardarlo.";
      favHintEl.hidden = false;
    } else {
      favHintEl.textContent = "";
      favHintEl.hidden = true;
    }
  }

  function renderFavorites() {
    if (!favListEl || !favCountEl) return;
    if (favorites.length > 0) {
      favCountEl.textContent = String(favorites.length);
      favCountEl.hidden = false;
    } else {
      favCountEl.textContent = "0";
      favCountEl.hidden = true;
    }

    favListEl.textContent = "";
    if (!favorites.length) {
      const li = document.createElement("li");
      li.className = "fav-empty";
      li.textContent = "Aún no tienes pesqueros guardados.";
      favListEl.appendChild(li);
      return;
    }

    favorites.forEach((fav) => {
      const li = document.createElement("li");
      li.className = "fav-item";

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "fav-select-btn";

      const nameEl = document.createElement("span");
      nameEl.className = "fav-item-name";
      nameEl.textContent = fav.name;

      const metaEl = document.createElement("span");
      metaEl.className = "fav-item-meta";
      const distInfo = fav.dist > 0 ? ` · ${fav.dist} m ${formatBearing(fav.bearing)}` : "";
      metaEl.textContent = `${Number(fav.lat).toFixed(4)}, ${Number(fav.lon).toFixed(4)}${distInfo}`;

      selectBtn.appendChild(nameEl);
      selectBtn.appendChild(metaEl);

      selectBtn.addEventListener("click", () => {
        stopCompass({ silent: true });
        basePoint = { lat: Number(fav.lat), lon: Number(fav.lon) };
        activePlaceName = fav.name;
        if (Number.isFinite(Number(fav.dist))) {
          distInput.value = String(Math.max(0, Math.min(MAX_CAST_DIST, Number(fav.dist))));
        }
        if (Number.isFinite(Number(fav.bearing))) {
          bearingInput.value = String(((Number(fav.bearing) % 360) + 360) % 360);
        }
        setFavoritesOpen(false);
        setStatus(`Pesquero: ${fav.name}`);
        focusMap(basePoint.lat, basePoint.lon, 13.5);
        evaluate();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "fav-del-btn";
      delBtn.setAttribute("aria-label", `Borrar ${fav.name}`);
      delBtn.title = "Borrar favorito";
      delBtn.textContent = "×";
      delBtn.addEventListener("click", () => {
        favorites = favorites.filter((item) => item.id !== fav.id);
        persistFavorites();
        renderFavorites();
      });

      li.appendChild(selectBtn);
      li.appendChild(delBtn);
      favListEl.appendChild(li);
    });
  }

  function saveCurrentFavorite() {
    if (!basePoint) {
      syncFavoriteFormState();
      return;
    }
    const rawName = favNameInput ? favNameInput.value.trim() : "";
    const name = rawName || activePlaceName || `Pesquero ${basePoint.lat.toFixed(4)}, ${basePoint.lon.toFixed(4)}`;
    const dist = Number(distInput.value) || 0;
    const bearing = Number(bearingInput.value) || 0;
    const normName = normalizeText(name);

    favorites = favorites.filter((f) => normalizeText(f.name) !== normName);
    favorites.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      lat: Number(basePoint.lat.toFixed(5)),
      lon: Number(basePoint.lon.toFixed(5)),
      dist,
      bearing
    });
    if (favorites.length > 30) favorites.length = 30;
    persistFavorites();
    renderFavorites();
    if (favNameInput) favNameInput.value = "";
    setStatus(`Guardado: ${name}`);
  }

  /* =========================================================
     COMPASS AIMING (DeviceOrientation)
     ========================================================= */
  function syncCompassBtn() {
    if (!compassBtn) return;
    compassBtn.classList.toggle("is-active", compassActive);
    compassBtn.setAttribute("aria-pressed", compassActive ? "true" : "false");
    const label = compassActive ? "Fijar rumbo actual" : "Apuntar rumbo con brújula";
    compassBtn.setAttribute("aria-label", label);
    compassBtn.title = label;
  }

  function getScreenOrientationAngle() {
    const angle =
      typeof screen !== "undefined" &&
      screen.orientation &&
      typeof screen.orientation.angle === "number"
        ? screen.orientation.angle
        : typeof window.orientation === "number"
          ? window.orientation
          : 0;
    return ((angle % 360) + 360) % 360;
  }

  function extractCompassHeading(event, isAbsoluteEvent) {
    if (!event) return null;
    const screenAngle = getScreenOrientationAngle();
    if (
      typeof event.webkitCompassHeading === "number" &&
      Number.isFinite(event.webkitCompassHeading)
    ) {
      if (
        typeof event.webkitCompassAccuracy === "number" &&
        event.webkitCompassAccuracy < 0
      ) {
        return null;
      }
      return (((event.webkitCompassHeading + screenAngle) % 360) + 360) % 360;
    }
    if (
      (isAbsoluteEvent || event.absolute === true) &&
      typeof event.alpha === "number" &&
      Number.isFinite(event.alpha)
    ) {
      return (((360 - event.alpha + screenAngle) % 360) + 360) % 360;
    }
    return null;
  }

  function applyCompassHeading(heading) {
    const isFirst = !compassGotReading;
    if (isFirst) {
      compassGotReading = true;
      if (compassTimeoutId !== null) {
        window.clearTimeout(compassTimeoutId);
        compassTimeoutId = null;
      }
      compassSmoothedHeading = heading;
      setStatus("Brújula activa · pulsa para fijar");
    } else {
      const delta = ((heading - compassSmoothedHeading + 540) % 360) - 180;
      compassSmoothedHeading = (compassSmoothedHeading + delta * COMPASS_SMOOTH_ALPHA + 360) % 360;
    }

    const nextBearing = Math.round(compassSmoothedHeading) % 360;
    if (isFirst || nextBearing !== Number(bearingInput.value)) {
      bearingInput.value = String(nextBearing);
      evaluate();
    }
  }

  function onCompassAbsolute(event) {
    if (!compassActive) return;
    const heading = extractCompassHeading(event, true);
    if (heading === null) return;
    if (!compassHasAbsoluteEvent) {
      compassHasAbsoluteEvent = true;
      window.removeEventListener("deviceorientation", onCompassFallback, true);
    }
    applyCompassHeading(heading);
  }

  function onCompassFallback(event) {
    if (!compassActive || compassHasAbsoluteEvent) return;
    const heading = extractCompassHeading(event, false);
    if (heading === null) return;
    applyCompassHeading(heading);
  }

  function stopCompass(options = {}) {
    const wasActive = compassActive;
    const hadReading = compassGotReading;
    compassActive = false;
    compassGotReading = false;
    compassHasAbsoluteEvent = false;
    compassSmoothedHeading = null;
    if (compassTimeoutId !== null) {
      window.clearTimeout(compassTimeoutId);
      compassTimeoutId = null;
    }
    window.removeEventListener("deviceorientationabsolute", onCompassAbsolute, true);
    window.removeEventListener("deviceorientation", onCompassFallback, true);
    syncCompassBtn();
    if (!wakeLockManual) {
      releaseWakeLock();
    }

    if (!wasActive && !options.statusText) return;
    if (options.statusText) {
      setStatus(options.statusText, Boolean(options.isError));
    } else if (!options.silent) {
      if (hadReading) {
        const fixedBearing = ((Number(bearingInput.value) || 0) % 360 + 360) % 360;
        setStatus(`Rumbo fijado: ${formatBearing(fixedBearing)}`);
      } else {
        setStatus("Brújula detenida");
      }
    }
  }

  async function startCompass() {
    if (compassActive || compassRequesting) return;
    if (typeof window.DeviceOrientationEvent === "undefined") {
      setStatus("Brújula no soportada", true);
      return;
    }

    if (typeof window.DeviceOrientationEvent.requestPermission === "function") {
      compassRequesting = true;
      try {
        const permission = await window.DeviceOrientationEvent.requestPermission();
        if (permission !== "granted") {
          setStatus("Permiso de brújula denegado", true);
          return;
        }
      } catch {
        setStatus("Permiso de brújula denegado", true);
        return;
      } finally {
        compassRequesting = false;
      }
    }

    compassActive = true;
    compassGotReading = false;
    compassHasAbsoluteEvent = false;
    compassSmoothedHeading = null;
    syncCompassBtn();
    setStatus("Activando brújula…");
    if ("wakeLock" in navigator) {
      acquireWakeLock(false);
    }

    window.addEventListener("deviceorientationabsolute", onCompassAbsolute, true);
    window.addEventListener("deviceorientation", onCompassFallback, true);

    compassTimeoutId = window.setTimeout(() => {
      if (compassActive && !compassGotReading) {
        stopCompass({ statusText: "Sin señal de brújula", isError: true });
      }
    }, COMPASS_TIMEOUT_MS);
  }

  /* =========================================================
     NIGHT MODE, WAKE LOCK, CLIPBOARD & TIDE READOUT
     ========================================================= */
  function applyNightMode(enabled, persist = true) {
    nightMode = Boolean(enabled);
    document.documentElement.classList.toggle("night-mode", nightMode);
    if (nightBtn) {
      nightBtn.setAttribute("aria-pressed", nightMode ? "true" : "false");
      nightBtn.title = nightMode ? "Desactivar visión nocturna" : "Modo visión nocturna";
    }
    if (persist) {
      try {
        window.localStorage.setItem(NIGHT_MODE_STORAGE_KEY, nightMode ? "1" : "0");
      } catch {
        // Ignora fallo de almacenamiento
      }
    }
  }

  function loadNightMode() {
    try {
      return window.localStorage.getItem(NIGHT_MODE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function syncWakeLockBtn() {
    if (!wakelockBtn) return;
    if (!("wakeLock" in navigator)) {
      wakelockBtn.hidden = true;
      return;
    }
    wakelockBtn.hidden = false;
    wakelockBtn.setAttribute("aria-pressed", wakeLockManual ? "true" : "false");
    wakelockBtn.title = wakeLockManual
      ? "Desactivar pantalla encendida"
      : "Mantener pantalla encendida";
  }

  async function acquireWakeLock(fromManual = false) {
    if (!("wakeLock" in navigator)) {
      if (fromManual) setStatus("Pantalla activa no soportada", true);
      return false;
    }
    if (document.hidden) return false;
    if (wakeLockSentinel) return true;

    try {
      const sentinel = await navigator.wakeLock.request("screen");
      if (!wakeLockManual && !compassActive) {
        sentinel.release().catch(() => {});
        return false;
      }
      wakeLockSentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (wakeLockSentinel === sentinel) {
          wakeLockSentinel = null;
        }
      });
      return true;
    } catch {
      if (fromManual) {
        wakeLockManual = false;
        syncWakeLockBtn();
        setStatus("Pantalla activa no disponible", true);
      }
      return false;
    }
  }

  function releaseWakeLock() {
    const sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    if (sentinel) {
      sentinel.release().catch(() => {});
    }
  }

  async function toggleManualWakeLock() {
    if (!("wakeLock" in navigator)) {
      setStatus("Pantalla activa no soportada", true);
      return;
    }
    if (wakeLockManual) {
      wakeLockManual = false;
      syncWakeLockBtn();
      if (!compassActive) {
        releaseWakeLock();
      }
      setStatus("Pantalla en modo normal");
      return;
    }
    wakeLockManual = true;
    syncWakeLockBtn();
    const ok = await acquireWakeLock(true);
    if (ok) {
      setStatus("Pantalla activa");
    }
  }

  function copyTextFallback(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  async function copyCoordinates() {
    if (!basePoint || !coordEl) return;
    const text = coordEl.textContent.trim();
    if (!text || text === "—") return;

    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = copyTextFallback(text);
      }
    } else {
      copied = copyTextFallback(text);
    }

    if (copied) {
      setStatus("Coordenadas copiadas");
    } else {
      setStatus("No se pudo copiar", true);
    }
  }

  function formatMetersEs(val) {
    return Number(val).toFixed(1).replace(".", ",");
  }

  function updateTideReadout(force = true) {
    if (!tideReadoutEl || !window.AsturiasTide) return;
    const lon = basePoint && Number.isFinite(basePoint.lon) ? basePoint.lon : undefined;
    if (!force && lon !== undefined && lastTideLon !== null && Math.abs(lon - lastTideLon) < 0.02) {
      return;
    }

    const tide = window.AsturiasTide.getTideState(new Date(), lon);
    lastTideLon = tide.lon;
    const currH = formatMetersEs(tide.height);
    const nextH = formatMetersEs(tide.nextEvent.height);
    const nextKind = tide.nextEvent.type === "pleamar" ? "Pleamar" : "Bajamar";

    tideReadoutEl.textContent = `Marea: Coef. ${tide.coefficient} · ${tide.state} · ${tide.nextEvent.label} ${tide.nextEvent.timeText} (~${currH} m)`;
    tideReadoutEl.title = `Estimación astronómica sin corrección meteorológica · ${nextKind} en ${tide.nextEvent.remainingText} (~${nextH} m)`;
  }

  /* =========================================================
     MAP INITIALIZATION
     ========================================================= */
  function initMap() {
    const detalleAbsUrl = new URL("./data/asturias-detalle-costa.pmtiles", window.location.href).href;
    if (typeof pmtiles !== "undefined" && !detallePmtiles) {
      detallePmtiles = new pmtiles.PMTiles(detalleAbsUrl);
    }

    if (typeof maplibregl === "undefined" || typeof pmtiles === "undefined") {
      setStatus("Motor de mapa no disponible", true);
      return;
    }

    try {
      const pmtilesAbsUrl = new URL("./data/asturias.pmtiles", window.location.href).href;
      const protocol = new pmtiles.Protocol();
      protocol.add(new pmtiles.PMTiles(pmtilesAbsUrl));
      protocol.add(detallePmtiles);
      maplibregl.addProtocol("pmtiles", protocol.tile);

      map = new maplibregl.Map({
        container: "map",
        style: buildMapStyle(pmtilesAbsUrl, detalleAbsUrl),
        center: DEFAULT_VIEW.center,
        zoom: DEFAULT_VIEW.zoom,
        minZoom: 7.2,
        maxZoom: 15.5,
        maxBounds: ASTURIAS_MAX_BOUNDS,
        attributionControl: false
      });

      map.on("style.load", ensureRoughnessPatternImage);
      map.on("styleimagemissing", (e) => {
        if (e.id === ROUGHNESS_PATTERN_ID) {
          ensureRoughnessPatternImage();
        }
      });

      map.on("load", () => {
        mapLoaded = true;
        ensureRoughnessPatternImage();
        syncFondosSource();
        if (basePoint) {
          evaluate();
        }
        syncPlaceLabels();
      });

      map.on("idle", syncPlaceLabels);

      map.on("click", (e) => {
        if (e.originalEvent?.target?.closest?.(".target-drag-handle")) return;
        if (isDraggingTarget || Date.now() < suppressMapClickUntil) return;
        stopCompass({ silent: true });
        closePopovers();
        basePoint = {
          lat: e.lngLat.lat,
          lon: e.lngLat.lng
        };
        activePlaceName = "";
        setStatus("Punto seleccionado en carta");
        evaluate();
      });
    } catch {
      setStatus("Error al iniciar carta local", true);
    }
  }

  /* =========================================================
     EVENT BINDINGS
     ========================================================= */
  if (legendToggleBtn) {
    legendToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = mapLegendEl ? mapLegendEl.hidden : false;
      setLegendOpen(open);
    });
  }

  if (nightBtn) {
    nightBtn.addEventListener("click", () => {
      applyNightMode(!nightMode, true);
      setStatus(nightMode ? "Visión nocturna activa" : "Visión normal");
    });
  }

  if (wakelockBtn) {
    wakelockBtn.addEventListener("click", () => {
      toggleManualWakeLock();
    });
  }

  if (coordEl) {
    coordEl.addEventListener("click", () => {
      copyCoordinates();
    });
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

  if (gpsBtn) {
    gpsBtn.addEventListener("click", () => {
      if (!("geolocation" in navigator)) {
        setStatus("GPS no disponible", true);
        return;
      }
      gpsBtn.classList.add("is-locating");
      setStatus("Obteniendo señal GPS…");
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          gpsBtn.classList.remove("is-locating");
          basePoint = {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude
          };
          activePlaceName = "";
          const acc = Math.round(pos.coords.accuracy || 0);
          setStatus(`GPS activo (±${acc} m)`);
          focusMap(basePoint.lat, basePoint.lon, 13.2);
          evaluate();
        },
        (err) => {
          gpsBtn.classList.remove("is-locating");
          setStatus(`Error GPS (${err.code})`, true);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
      );
    });
  }

  distChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      distInput.value = chip.dataset.dist;
      evaluate();
    });
  });

  distInput.addEventListener("input", () => evaluate());
  bearingInput.addEventListener("pointerdown", () => {
    if (compassActive) stopCompass({ silent: true });
  });
  bearingInput.addEventListener("input", () => {
    if (compassActive) stopCompass({ silent: true });
    evaluate();
  });

  if (compassBtn) {
    compassBtn.addEventListener("click", () => {
      if (compassActive) {
        stopCompass();
      } else {
        startCompass();
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (compassActive) {
        stopCompass({ silent: true });
      }
      return;
    }
    if (wakeLockManual || compassActive) {
      acquireWakeLock(false);
    }
    updateTideReadout(true);
  });

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      syncSearchClearBtn();
      setFavoritesOpen(false);
      renderSearchMatches(searchInput.value);
    });

    searchInput.addEventListener("focus", () => {
      setFavoritesOpen(false);
      if (searchInput.value.trim()) {
        renderSearchMatches(searchInput.value);
      }
    });

    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (searchResultsEl.hidden && searchInput.value.trim()) {
          renderSearchMatches(searchInput.value);
        } else {
          highlightSearchIndex(searchActiveIndex + 1);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        highlightSearchIndex(searchActiveIndex - 1);
      } else if (e.key === "Enter") {
        if (!searchResultsEl.hidden && searchActiveIndex >= 0 && searchMatches[searchActiveIndex]) {
          e.preventDefault();
          selectPlace(searchMatches[searchActiveIndex]);
        }
      } else if (e.key === "Escape") {
        closeSearchResults();
      }
    });
  }

  if (searchClearBtn) {
    searchClearBtn.addEventListener("click", () => {
      searchInput.value = "";
      syncSearchClearBtn();
      closeSearchResults();
      searchInput.focus();
    });
  }

  if (favToggleBtn) {
    favToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = favPopoverEl ? favPopoverEl.hidden : false;
      setFavoritesOpen(open);
    });
  }

  if (favSaveBtn) {
    favSaveBtn.addEventListener("click", saveCurrentFavorite);
  }

  if (favNameInput) {
    favNameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveCurrentFavorite();
      } else if (e.key === "Escape") {
        setFavoritesOpen(false);
      }
    });
  }

  document.addEventListener("click", (e) => {
    const target = e.target;
    if (
      mapLegendEl &&
      !mapLegendEl.hidden &&
      !mapLegendEl.contains(target) &&
      !legendToggleBtn.contains(target)
    ) {
      setLegendOpen(false);
    }
    if (
      favPopoverEl &&
      !favPopoverEl.hidden &&
      !favPopoverEl.contains(target) &&
      !favToggleBtn.contains(target)
    ) {
      setFavoritesOpen(false);
    }
    if (
      searchResultsEl &&
      !searchResultsEl.hidden &&
      !searchResultsEl.contains(target) &&
      target !== searchInput
    ) {
      closeSearchResults();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setLegendOpen(false);
      closePopovers();
    }
  });

  async function init() {
    registerSW();
    applyNightMode(loadNightMode(), false);
    syncWakeLockBtn();
    updateTideReadout(true);
    window.setInterval(() => updateTideReadout(true), TIDE_REFRESH_MS);
    favorites = loadFavorites();
    renderFavorites();
    syncFavoriteFormState();
    initMap();

    const [fondosRes, placesRes] = await Promise.allSettled([
      fetch("./data/asturias-fondos.geojson").then((r) => {
        if (!r.ok) throw new Error("fondos");
        return r.json();
      }),
      fetch("./data/toponimos-costa.json").then((r) => {
        if (!r.ok) throw new Error("toponimos");
        return r.json();
      })
    ]);

    if (placesRes.status === "fulfilled" && Array.isArray(placesRes.value)) {
      coastalPlaces = placesRes.value.map((item) => ({
        ...item,
        _norm: normalizeText(item.n)
      }));
    }

    if (fondosRes.status === "fulfilled" && fondosRes.value) {
      geoData = fondosRes.value;
      geoFeatureBboxes = buildFeatureBboxes(geoData);
      syncFondosSource();
      setStatus(`Offline · ${geoData.features.length} polígonos`);
      if (basePoint) evaluate();
    } else {
      setStatus("Error cargando sustratos locales", true);
    }
  }

  init();
})();
