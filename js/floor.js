// Odległość z segmentacji podłogi: gdzie w obrazie kończy się podłoga, tam stoi przeszkoda. Znając wysokość i pochylenie kamery,
// odległość wychodzi z geometrii, bez zgadywania przez model głębi. Nie widzi tego, co wisi nad podłogą (blat, siedzisko).
export const NOSE = 0.07;   // przód robota wystaje tyle przed obiektyw (m)

// punkt podłogi widziany w (u, v) (ułamki obrazu, v w dół): { X w prawo, F do przodu } w metrach od obiektywu; null = nad horyzontem
export function groundAt(u, v, { camHeight = 0.25, tiltDeg = 5, vfovDeg = 65, aspect = 0.75 } = {}) {
  const tv = Math.tan((vfovDeg * Math.PI) / 360), y = (1 - 2 * v) * tv, x = (2 * u - 1) * tv * aspect, t = (tiltDeg * Math.PI) / 180, up = Math.sin(t) + Math.cos(t) * y; if (up >= -1e-3) return null;
  const s = camHeight / -up; return { X: s * x, F: s * (Math.cos(t) - Math.sin(t) * y) };
}

// cls: siatka klas lw × lh (wiersz 0 = góra). Dla każdej kolumny idzie od dołu w górę do pierwszego miejsca, gdzie podłoga się kończy.
// Wynik: front = najbliższa przeszkoda w pasie robota (m od obiektywu; Infinity = wolno), touch = zasłania już dół obrazu (bliżej, niż widać podłogę),
// cols: [{ u, v, X, F }] styki, share: jaka część dolnej połowy obrazu to podłoga.
export function floorEdge(cls, lw, lh, floorIds, cam = {}, half = 0.105) {
  const c = { ...cam, aspect: cam.aspect || 0.75 }, cols = [], F = (i, j) => floorIds.has(cls[j * lw + i]), minF = groundAt(0.5, 1, c), out = []; let fl = 0, all = 0;
  for (let j = lh >> 1; j < lh; j++) for (let i = 0; i < lw; i++) { all++; if (F(i, j)) fl++; }
  for (let i = 0; i < lw; i++) {
    let j = lh - 1; while (j >= 0) { if (F(i, j)) { j--; continue; } let k = 0; while (k < 2 && j - k >= 0 && !F(i, j - k)) k++; if (k >= 2) break; j -= k; }   // pojedyncza dziura w masce to szum
    const v = Math.min(1, (j + 1) / lh), g = j < 0 ? null : groundAt((i + 0.5) / lw, v, c), q = { u: (i + 0.5) / lw, v, touch: j >= lh - 1, X: g ? g.X : null, F: g ? g.F : Infinity }; cols.push(q);
    if (g && Math.abs(g.X) < half && g.F < 4) out.push(q);
  }
  out.sort((a, b) => a.F - b.F); const two = out.length >= 2 ? out[1] : null;   // dwie kolumny muszą się zgodzić
  return { front: two ? two.F : Infinity, touch: !!two && two.touch, minF: minF ? minF.F : null, cols, share: all ? fl / all : 0 };
}
export const median = (a) => { const s = a.filter((x) => x != null && !Number.isNaN(x)).sort((p, q) => p - q); return s.length ? s[s.length >> 1] : null; };

/* ---------- jazda z segmentacją: podłoga z segmentacji (gdzie stoi przeszkoda), głębia (jak jest wysoka i co wisi) ---------- */
// Poprawka głębi (1/model = a + b/prawda) z pikseli, o których wiadomo, że są podłogą. Zwraca { a, b, n } albo null.
export function segFit(gray, w, h, range, cls, lw, lh, floorIds, cfg) {
  const [lo, hi] = range, k = (hi - lo) / 255, th = (cfg.tiltDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th), f = lh / 2 / Math.tan((cfg.vfovDeg * Math.PI) / 360), P = [];
  for (let i = 1; i < lw - 1; i++) for (let j = lh - 1; j >= 2; j--) { if (!floorIds.has(cls[j * lw + i]) || !floorIds.has(cls[(j - 1) * lw + i])) break; const g = (((j + 0.5 - lh / 2) / f) * c - s) / cfg.camHeight; if (g < 0.45) break; P.push(g, 1 / Math.max(0.05, lo + gray[(Math.floor(((j + 0.5) * h) / lh) * w + Math.floor(((i + 0.5) * w) / lw)) * 4] * k)); }
  let keep = P, r = null;
  for (let it = 0; it < 4; it++) {
    const n = keep.length / 2; if (n < 60) return null; let x = 0, y = 0, xx = 0, xy = 0; for (let i = 0; i < keep.length; i += 2) { x += keep[i]; y += keep[i + 1]; xx += keep[i] * keep[i]; xy += keep[i] * keep[i + 1]; }
    const v = n * xx - x * x; if (v / (n * n) < 0.01) return null; const b = (n * xy - x * y) / v, a = (y - b * x) / n; if (!(b > 0)) return null; r = { a, b, n };
    const e = []; for (let i = 0; i < keep.length; i += 2) e.push(Math.abs(keep[i + 1] - a - b * keep[i])); const lim = Math.max(0.01 * (a + b), 2.5 * median(e)), q = []; for (let i = 0; i < keep.length; i += 2) if (e[i / 2] <= lim) q.push(keep[i], keep[i + 1]); if (q.length === keep.length) break; keep = q;
  }
  const G0 = 1 / 0.45; return r.a > -0.15 * (r.a + r.b * G0) && (r.b * G0) / (r.a + r.b * G0) > 0.12 ? r : null;
}
// Punkty dla mapy i hamowania z obu źródeł. sc: { pts, weak } z głębi albo null; r: wynik floorEdge; trójki (w prawo, w przód, wysokość).
export function fusePts(sc, r, cam) {
  const c = { camHeight: 0.25, tiltDeg: 5, vfovDeg: 65, aspect: 0.75, ...cam }, tv = Math.tan((c.vfovDeg * Math.PI) / 360), th = (c.tiltDeg * Math.PI) / 180, C = Math.cos(th), S = Math.sin(th), n = r.cols.length, minF = r.minF || 0.4, out = [];
  for (const q of r.cols) {
    if (!q.touch) for (let v = 1 - 0.5 / 64; v > q.v; v -= 1 / 64) { const g = groundAt(q.u, v, c); if (!g || g.F > 3.2) break; out.push(g.X, g.F, 0); }
    if (q.touch) { const g = groundAt(q.u, 1, c), F = minF * 0.92; if (g) for (let k = 0; k < 3; k++) out.push(g.X * 0.92, F, 0.1); }   // zasłania dół kadru: „bliżej, niż widać”
    else if (q.F < 2.8) for (let k = 0; k < 3; k++) out.push(q.X, q.F + 0.02, Math.max(0.1, 0.085 * q.F));
  }
  if (sc) for (let i = 0; i < sc.pts.length; i += 3) {
    let X = sc.pts[i], F = sc.pts[i + 1], h = sc.pts[i + 2]; if (h <= Math.max(0.05, 0.07 * Math.hypot(X, F))) continue;   // podłogę bierzemy z segmentacji
    const z = F * C + (h - c.camHeight) * S, u = 0.5 + X / z / (2 * tv * c.aspect), q = r.cols[Math.max(0, Math.min(n - 1, Math.floor(u * n)))], e = q.touch ? minF * 0.92 : q.F, k = e / F;
    if (k > 1.25 && h < 0.12) continue;   // głębia widzi płaską „przeszkodę”, a segmentacja podłogę: dywan, kartka, plama światła
    if (Number.isFinite(e) && k > 0.74 && k < 1.25) { X *= k; F *= k; h = c.camHeight + (h - c.camHeight) * k; }   // ta sama rzecz: odległość z krawędzi podłogi jest pewniejsza
    out.push(X, F, h);
  }
  const pts = Float32Array.from(out); pts.minF = minF; return { pts, weak: sc ? sc.weak || [] : [] };
}
// Czy segmentacji można wierzyć: głębia widzi szeroką podłogę, a segmentacja prawie żadnej = pomyliła podłogę z czymś innym
export const segTrust = (r, fit) => !(r.share < 0.06 && fit && fit.cols > 0.4);
