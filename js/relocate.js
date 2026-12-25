// Gdzie naprawdę jestem względem startu? Przy pierwszym rozglądaniu zapamiętuje układ przeszkód wokół startu, po powrocie przykłada do niego nowe pomiary
// i szuka przesunięcia, przy którym pasują najlepiej. Kierunek zna z żyroskopu, więc szuka tylko w dwóch osiach.
export class StartPlan {
  constructor(P, R = 3.6, res = 0.05) {   // P: punkty z rozglądania przy starcie (start = 0, 0), jak z planPoints
    this.res = res; this.n = 2 * Math.round(R / res); this.o = -(this.n / 2) * res; this.near = new Float32Array(this.n * this.n); this.free = new Uint8Array(this.n * this.n); this.count = 0; const n = this.n, occ = new Uint8Array(n * n);
    for (let k = 0; k < P.length; k += 3) { const i = Math.floor((P[k] - this.o) / res), j = Math.floor((P[k + 1] - this.o) / res); if (i < 1 || j < 1 || i >= n - 1 || j >= n - 1) continue; if (P[k + 2]) { if (!occ[j * n + i]) this.count++; occ[j * n + i] = 1; } else for (const c of [0, 1, -1, n, -n]) this.free[j * n + i + c] = 1; }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (occ[j * n + i]) for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= n || y >= n) continue; const v = [1, 0.75, 0.4][Math.max(Math.abs(a), Math.abs(b))]; if (v > this.near[y * n + x]) this.near[y * n + x] = v; }
  }
  score(P, dx, dz) { const n = this.n; let s = 0, m = 0, all = 0; for (let k = 0; k < P.length; k += 3) { all += P[k + 2]; const i = Math.floor((P[k] + dx - this.o) / this.res), j = Math.floor((P[k + 1] + dz - this.o) / this.res); if (i < 0 || j < 0 || i >= n || j >= n) continue; const c = j * n + i; if (P[k + 2]) { const v = this.near[c]; m++; s += v || (this.free[c] ? -0.6 : 0); } else if (this.near[c] === 1) s -= 0.15; } return m < 40 || m < all * 0.35 ? -1 : s / Math.max(m, all * 0.6); }
  // P: [x, z, przeszkoda? 1 : 0, …] w układzie licznika drogi; zwraca poprawkę { dx, dz, s, gap } albo null, gdy nie wiadomo
  match(P, max = 2.4) {
    const G = []; for (let dx = -max; dx <= max + 1e-6; dx += 0.1) for (let dz = -max; dz <= max + 1e-6; dz += 0.1) G.push([this.score(P, dx, dz), dx, dz]); G.sort((a, b) => b[0] - a[0]); const T = []; for (const g of G) { if (T.length >= 4) break; if (!T.some((q) => Math.hypot(q[1] - g[1], q[2] - g[2]) < 0.6)) T.push(g); }
    const F = T.map((g) => { let b = g; for (let a = -0.1; a <= 0.101; a += 0.025) for (let c = -0.1; c <= 0.101; c += 0.025) { const s = this.score(P, g[1] + a, g[2] + c); if (s > b[0]) b = [s, g[1] + a, g[2] + c]; } return b; }).sort((a, b) => b[0] - a[0]); const [s, dx, dz] = F[0], gap = s - (F[1] ? F[1][0] : -1);
    return { dx, dz, s, gap, top: F.map((g) => ({ s: g[0], dx: g[1], dz: g[2] })), ok: this.count > 60 && s > 0.3 && gap > 0.06 };   // gap: drugie najlepsze miejsce musi pasować wyraźnie gorzej
  }
}
// punkty jednego pomiaru do dopasowania: przeszkody (do 2,8 m) i co któryś punkt podłogi
export function planPoints(pts, x, z, yaw, out = [], pass = 0.3) { const y = (yaw * Math.PI) / 180, S = Math.sin(y), C = Math.cos(y), seen = new Set(); for (let k = 0; k < pts.length; k += 3) { const X = pts[k], F = pts[k + 1], h = pts[k + 2], d = Math.hypot(X, F); if (d > 2.8 || d < 0.2 || h > pass) continue; const o = h > Math.max(0.05, 0.07 * d) ? 1 : 0, wx = x - S * F + C * X, wz = z - C * F - S * X, id = Math.round(wx / 0.05) * 4001 + Math.round(wz / 0.05) + (o ? 0.5 : 0); if (seen.has(id) || (!o && (k / 3) % 3)) continue; seen.add(id); out.push(wx, wz, o); } return out; }
