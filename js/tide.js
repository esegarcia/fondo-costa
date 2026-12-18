(() => {
  "use strict";

  const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
  const DEG2RAD = Math.PI / 180;

  // Referencia de Gijón (El Musel) sobre cero hidrográfico (LAT) y límites del litoral asturiano
  const LON_REF = -5.70;
  const LON_MIN = -7.04; // Ribadeo
  const LON_MAX = -4.51; // Unquera
  const Z0 = 2.40;
  const PHASE_DEG_PER_LON_SPECIES = 0.8; // +1.6°/°lon en ondas semidiurnas (oeste -> este)

  // Constituyentes armónicos de referencia (Gijón, amplitudes en m y fases de Greenwich G en UTC)
  const CONSTITUENTS = [
    { name: "M2", H: 1.335, G: 92.3, species: 2, semi: true },
    { name: "S2", H: 0.465, G: 123.5, species: 2, semi: true },
    { name: "N2", H: 0.275, G: 73.5, species: 2, semi: true },
    { name: "K2", H: 0.130, G: 121.0, species: 2, semi: true },
    { name: "K1", H: 0.068, G: 72.0, species: 1, semi: false },
    { name: "O1", H: 0.063, G: 325.0, species: 1, semi: false },
    { name: "P1", H: 0.022, G: 62.0, species: 1, semi: false },
    { name: "Q1", H: 0.019, G: 280.0, species: 1, semi: false },
    { name: "M4", H: 0.015, G: 250.0, species: 4, semi: false }
  ];

  const MEAN_SPRING_SEMI = 1.335 + 0.465; // M2 + S2 (coeficiente de referencia 95)

  function normDeg(deg) {
    return ((deg % 360) + 360) % 360;
  }

  function clampLon(lon) {
    if (typeof lon !== "number" || !Number.isFinite(lon)) return LON_REF;
    return Math.max(LON_MIN, Math.min(LON_MAX, lon));
  }

  function astroArgs(ms) {
    const d = (ms - J2000_MS) / 86400000;
    const utcDate = new Date(ms);
    const utcHours =
      utcDate.getUTCHours() +
      utcDate.getUTCMinutes() / 60 +
      utcDate.getUTCSeconds() / 3600 +
      utcDate.getUTCMilliseconds() / 3600000;

    // Longitudes medias astronómicas (grados, época J2000.0)
    const s = normDeg(218.3164477 + 13.17639648 * d);
    const h = normDeg(280.46646 + 0.98564736 * d);
    const p = normDeg(83.3532465 + 0.11140353 * d);
    const N = normDeg(125.04452 - 0.05295377 * d);

    // Ángulos horarios respecto al paso superior en Greenwich (convención Schureman)
    const t = normDeg(15 * utcHours - 180);
    const tau0 = normDeg(t + h - s);

    return { t, tau0, s, h, p, N };
  }

  function nodalFactors(Ndeg) {
    const Nr = Ndeg * DEG2RAD;
    const cosN = Math.cos(Nr);
    const cos2N = Math.cos(2 * Nr);
    const cos3N = Math.cos(3 * Nr);
    const sinN = Math.sin(Nr);
    const sin2N = Math.sin(2 * Nr);
    const sin3N = Math.sin(3 * Nr);

    const fM2 = 1.0004 - 0.0373 * cosN + 0.0002 * cos2N;
    const uM2 = -2.14 * sinN;
    const fK2 = 1.0241 + 0.2863 * cosN + 0.0083 * cos2N - 0.0015 * cos3N;
    const uK2 = -17.74 * sinN + 0.68 * sin2N - 0.04 * sin3N;
    const fK1 = 1.0060 + 0.1150 * cosN - 0.0088 * cos2N + 0.0006 * cos3N;
    const uK1 = -8.86 * sinN + 0.68 * sin2N - 0.07 * sin3N;
    const fO1 = 1.0089 + 0.1871 * cosN - 0.0147 * cos2N + 0.0014 * cos3N;
    const uO1 = 10.80 * sinN - 1.34 * sin2N + 0.19 * sin3N;

    return {
      M2: { f: fM2, u: uM2 },
      S2: { f: 1.0, u: 0.0 },
      N2: { f: fM2, u: uM2 },
      K2: { f: fK2, u: uK2 },
      K1: { f: fK1, u: uK1 },
      O1: { f: fO1, u: uO1 },
      P1: { f: 1.0, u: 0.0 },
      Q1: { f: fO1, u: uO1 },
      M4: { f: fM2 * fM2, u: 2 * uM2 }
    };
  }

  function equilibriumV(name, a) {
    switch (name) {
      case "M2": return 2 * a.tau0;
      case "S2": return 2 * a.t;
      case "N2": return 2 * a.tau0 - a.s + a.p;
      case "K2": return 2 * a.t + 2 * a.h;
      case "K1": return a.t + a.h - 90;
      case "O1": return a.tau0 - a.s + 90;
      case "P1": return a.t - a.h + 90;
      case "Q1": return a.tau0 - 2 * a.s + a.p + 90;
      case "M4": return 4 * a.tau0;
      default: return 0;
    }
  }

  function evaluateAt(ms, lon) {
    const clampedLon = clampLon(lon);
    const lonDelta = clampedLon - LON_REF;
    const args = astroArgs(ms);
    const nodal = nodalFactors(args.N);

    let height = Z0;
    let semiRe = 0;
    let semiIm = 0;

    for (const c of CONSTITUENTS) {
      const nf = nodal[c.name];
      const phaseShift = c.species * PHASE_DEG_PER_LON_SPECIES * lonDelta;
      const angleRad = (equilibriumV(c.name, args) + nf.u - (c.G + phaseShift)) * DEG2RAD;
      const amp = nf.f * c.H;
      const cosA = Math.cos(angleRad);
      height += amp * cosA;
      if (c.semi) {
        semiRe += amp * cosA;
        semiIm += amp * Math.sin(angleRad);
      }
    }

    const semiAmp = Math.hypot(semiRe, semiIm);
    return { height, semiAmp, lon: clampedLon };
  }

  function predictHeight(dateOrMs, lon) {
    const ms = dateOrMs instanceof Date ? dateOrMs.getTime() : Number(dateOrMs);
    return evaluateAt(Number.isFinite(ms) ? ms : Date.now(), lon).height;
  }

  function derivativeSign(ms, lon) {
    return predictHeight(ms + 60000, lon) - predictHeight(ms - 60000, lon);
  }

  function formatLocalHHMM(date) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function formatRemaining(minutes) {
    const total = Math.max(1, Math.round(minutes));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h <= 0) return `${m}m`;
    return `${h}h ${String(m).padStart(2, "0")}m`;
  }

  function findNextExtremum(nowMs, lon, isRising) {
    const stepMs = 10 * 60000;
    const maxSteps = 54; // 9 horas
    let prevMs = nowMs;

    for (let i = 1; i <= maxSteps; i++) {
      const currMs = nowMs + i * stepMs;
      const dCurr = derivativeSign(currMs, lon);
      const crossed = isRising ? dCurr <= 0 : dCurr >= 0;
      if (crossed) {
        let lo = prevMs;
        let hi = currMs;
        for (let iter = 0; iter < 6; iter++) {
          const mid = (lo + hi) / 2;
          const dMid = derivativeSign(mid, lon);
          if (isRising ? dMid > 0 : dMid < 0) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const eventMs = Math.round((lo + hi) / 2);
        const eventDate = new Date(eventMs);
        const minutesRemaining = Math.max(1, Math.round((eventMs - nowMs) / 60000));
        return {
          type: isRising ? "pleamar" : "bajamar",
          label: isRising ? "Plea" : "Baja",
          date: eventDate,
          timeText: formatLocalHHMM(eventDate),
          minutesRemaining,
          remainingText: formatRemaining(minutesRemaining),
          height: Number(predictHeight(eventMs, lon).toFixed(2))
        };
      }
      prevMs = currMs;
    }

    const fallbackDate = new Date(nowMs + 6 * 3600000);
    return {
      type: isRising ? "pleamar" : "bajamar",
      label: isRising ? "Plea" : "Baja",
      date: fallbackDate,
      timeText: formatLocalHHMM(fallbackDate),
      minutesRemaining: 360,
      remainingText: "6h 00m",
      height: Number(predictHeight(fallbackDate.getTime(), lon).toFixed(2))
    };
  }

  function getTideState(date = new Date(), lon = LON_REF) {
    const ms = date instanceof Date ? date.getTime() : Number(date);
    const validMs = Number.isFinite(ms) ? ms : Date.now();
    const current = evaluateAt(validMs, lon);
    const isRising = derivativeSign(validMs, current.lon) >= 0;
    const rawCoeff = Math.round(95 * (current.semiAmp / MEAN_SPRING_SEMI));
    const coefficient = Math.max(20, Math.min(120, rawCoeff));
    const nextEvent = findNextExtremum(validMs, current.lon, isRising);

    return {
      height: Number(current.height.toFixed(2)),
      state: isRising ? "Subiendo" : "Bajando",
      isRising,
      coefficient,
      nextEvent,
      lon: current.lon
    };
  }

  window.AsturiasTide = {
    getTideState,
    predictHeight
  };
})();
