import { rotateView } from "./stall.js?v=0.15.0";
// Rozpoznawanie startu wzrokiem: przy pierwszym rozglądaniu zapamiętuje malutkie szare obrazki (48×64) z kierunkami, przy powrocie porównuje z nimi widok.
// Licznik drogi bez enkoderów potrafi się pomylić o 2 m, a wygląd miejsca się nie zmienia. Obrazki żyją tylko w pamięci, do końca przejazdu.
const small = (g, w, h) => { const W = w >> 2, H = h >> 2, o = new Float32Array(W * H), n = new Float32Array(W * H); for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) { const x = g[v * w + u]; if (x !== x) continue; const k = (v >> 2) * W + (u >> 2); o[k] += x; n[k]++; } for (let k = 0; k < o.length; k++) o[k] = n[k] > 7 ? o[k] / n[k] : NaN; return o; };
// korelacja (−1…1): nie zależy od jasności całego obrazu
export function alike(a, b) { let n = 0, x = 0, y = 0, p = 0, q = 0, r = 0; for (let i = 0; i < a.length; i++) if (a[i] === a[i] && b[i] === b[i]) { n++; x += a[i]; y += b[i]; } if (n < a.length * 0.45) return null; x /= n; y /= n; for (let i = 0; i < a.length; i++) if (a[i] === a[i] && b[i] === b[i]) { const d = a[i] - x, e = b[i] - y; p += d * e; q += d * d; r += e * e; } return q / n > 9 && r / n > 9 ? p / Math.sqrt(q * r) : null; }   // gładka ściana nic nie mówi
export class HomeView {
  constructor({ w = 48, h = 64, tilt = 5, vfov = 65 } = {}) { Object.assign(this, { w, h, tilt, vfov, ref: [] }); }
  add(g, yaw) { const o = this.ref.find((f) => Math.abs((((yaw - f.yaw + 540) % 360) + 360) % 360 - 180) < 12); if (o) Object.assign(o, { g, yaw }); else if (this.ref.length < 20) this.ref.push({ g, yaw }); }
  // podobieństwo jednego widoku do startu w tym samym kierunku; null = nie ma z czym porównać
  match(g, yaw) { const s = small(g, this.w, this.h); let b = null; for (const f of this.ref) { const dy = (((yaw - f.yaw + 540) % 360) + 360) % 360 - 180; if (Math.abs(dy) > 20) continue; const c = alike(small(rotateView(f.g, this.w, this.h, dy, this.tilt, this.vfov), this.w, this.h), s); if (c != null && (b == null || c > b)) b = c; } return b; }
}
// decyzja z kilku kierunków: średnia co najmniej z trzech
export const isHome = (v, lim = 0.72) => v.length >= 3 && v.reduce((s, x) => s + x, 0) / v.length >= lim;
