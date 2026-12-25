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
