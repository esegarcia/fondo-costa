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
  const ROUGH_POINT_COLOR = "#ef4444";
  const ROUGHNESS_SOURCE_ID = "asturias-detalle";
  const ROUGHNESS_SOURCE_LAYER = "rugosidad_costa";
  const ROUGHNESS_PATTERN_ID = "rugosidad-hatch";
  const ROUGHNESS_SAMPLE_ZOOM = 15;
  const ROUGHNESS_TILE_CACHE_LIMIT = 64;
  const HARD_ROCK_PATTERN = /rock|roca|bolo|boulder|pedrero|hard/i;
  const SOFT_SUBSTRATE_PATTERN = /\b(sand|arena|mud|fango)\b/i;
  const NON_SOFT_PATTERN = /coarse|grava|cascajo|mixed|mixto/i;
  const textDecoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8") : null;

  let geoData = null;
  let geoFeatureBboxes = [];
  let basePoint = null;
  let map = null;
  let mapLoaded = false;
  let placeMarkers = [];
  let detallePmtiles = null;
  let evalSeq = 0;
  const roughnessTileCache = new Map();
  const roughnessPending = new Map();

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

    if (anyRoughBand) {
      if (bands.length === 1) {
        return `Atención en recogida: el trayecto cruza zona rugosa local (lastra, pedrero o escollera) entre ${bands[0].from} m y ${bands[0].to} m de la orilla. Riesgo alto de enganche: eleva la caña al recoger y valora plomo con fusible o de aletas.`;
      }
      const ranges = bands.map((b) => `${b.from}–${b.to} m`).join(" y ");
      return `Atención en recogida: el trayecto cruza zonas rugosas locales (lastra, pedrero o escollera) (${ranges} desde la orilla). Riesgo alto de enganche: eleva la caña al recoger y valora plomo con fusible o de aletas.`;
    }

    if (!targetMatch || !isSoftSubstrate(targetMatch.props)) {
      return "";
    }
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
    const detalleAbsUrl = new URL("./data/asturias-detalle-costa.pmtiles", window.location.href).href;
    if (typeof pmtiles !== "undefined" && !detallePmtiles) {
      detallePmtiles = new pmtiles.PMTiles(detalleAbsUrl);
    }

    if (typeof maplibregl === "undefined" || typeof pmtiles === "undefined") {
      statusBadge.textContent = "Motor de mapa no disponible; consulta por GPS/chips activa";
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

  function renderEvaluation(target, dist, profilePoints, targetRough) {
    coordEl.textContent = `${target.lat.toFixed(5)}, ${target.lon.toFixed(5)}`;
    updateMapOverlay(basePoint, target, dist, profilePoints);

    const match = findSubstrate(target.lon, target.lat);
    if (!match) {
      if (targetRough) {
        swatchEl.style.background = ROUGH_POINT_COLOR;
        titleEl.textContent = "Lastra / pedrero / escollera local";
        detailEl.textContent = "Relieve intermareal MDT05 (5 m) detecta alta rugosidad local en este punto costero. Riesgo alto de enganche: usa bajo con fusible/plomo perdido o plomo de aletas y recoge elevando la caña.";
        setRetrieveWarning(buildRetrieveWarning(null, targetRough, profilePoints, dist));
        return;
      }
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
    const isRegionalRock = isHardRockySubstrate(props);
    const approxSuffix = approxDist > 0 ? ` (a ~${approxDist} m)` : "";
    const prefix = approxDist > 0
      ? `Posición en franja costera sin cubrir en 1:250k; polígono marino más próximo a ~${approxDist} m. `
      : "";

    if (targetRough && !isRegionalRock) {
      swatchEl.style.background = `linear-gradient(135deg, ${info.color} 50%, ${ROUGH_POINT_COLOR} 50%)`;
      titleEl.textContent = `${info.label}${approxSuffix} · Lastra / pedrero local`;
      detailEl.textContent = `${prefix}Relieve intermareal MDT05 (5 m) detecta alta rugosidad local (posible lastra, pedrero o escollera) aunque el sustrato regional indique ${info.label.toLowerCase()}. Riesgo alto de enganche: usa bajo con fusible/plomo perdido, plomo de aletas o recogida rápida elevando la caña. (Clase regional: ${props.detalle || props.folk7}).`;
    } else if (targetRough && isRegionalRock) {
      swatchEl.style.background = info.color;
      titleEl.textContent = `${info.label}${approxSuffix} · Relieve abrupto`;
      detailEl.textContent = `${prefix}${info.note} El relieve intermareal MDT05 (5 m) confirma alta rugosidad local (lastra, pedrero o escollera): riesgo muy alto de enroque; recomienda plomo perdido con fusible y recogida alta. (Clase original: ${props.detalle || props.folk7}).`;
    } else {
      swatchEl.style.background = info.color;
      titleEl.textContent = `${info.label}${approxSuffix}`;
      detailEl.textContent = `${prefix}${info.note} (Clase original: ${props.detalle || props.folk7}).`;
    }

    setRetrieveWarning(buildRetrieveWarning(match, targetRough, profilePoints, dist));
  }

  function evaluate() {
    const seq = ++evalSeq;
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
    const targetRoughSample = sampleRoughnessCached(target.lon, target.lat);
    const profilePoints = dist >= RETRIEVE_MIN_DIST
      ? sampleRetrieveProfile(basePoint, target, dist)
      : [];

    renderEvaluation(target, dist, profilePoints, targetRoughSample.isRough);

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
        renderEvaluation(target, dist, freshProfile, freshTargetRough);
      });
    }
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
