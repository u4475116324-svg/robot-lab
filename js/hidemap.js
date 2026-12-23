// Mapa okolicy do chowania się bez ARCore: budowana z głębi w kilka sekund, w układzie „tu zacząłem” (x w prawo, z do tyłu).
// Rozróżnia: przeszkody na wysokości robota (nie przejedzie), rzeczy wyżej (blat, siedzisko – przejedzie pod spodem)
// i wysokość wszystkiego (czy zasłania widok z wysokości oczu człowieka).
import { MinHeap } from "./map.js?v=0.8.1";

const DEG = Math.PI / 180;

export class HideMap {
  constructor({ size = 10, res = 0.05, robotH = 0.2, clear = 0.03, camH = 0.19 } = {}) {
    this.size = size; this.res = res; this.n = Math.round(size / res); this.origin = -size / 2;
    this.pass = robotH + clear; this.robotH = robotH; this.camH = camH;
    const N = this.n * this.n;
    this.occ = new Int8Array(N);        // >0 przeszkoda na wysokości robota, <0 widziana wolna podłoga, 0 nieznane
    this.hi = new Float32Array(N);      // najwyższy i najniższy widziany punkt (m nad podłogą)
    this.lo = new Float32Array(N).fill(9);
    this.seen = new Uint8Array(N);      // w ilu klatkach coś tu było (pojedyncza klatka to za mało, żeby uznać to za zasłonę)
    this.over = new Uint8Array(N);      // coś nad głową robota (blat, siedzisko krzesła), pod spodem da się przejechać
    this.solid = new Uint8Array(N);     // tuż za widzianą powierzchnią: pewnie środek mebla / ściany, dopóki nie zobaczę inaczej
    this.exposed = new Uint8Array(N);   // tu już sprawdzałem – widać mnie
    this.labels = [];                   // nazwy mebli z detekcji: { x, z, pl }
    this.frames = 0;
  }
  cell(x, z) { const i = Math.floor((x - this.origin) / this.res), j = Math.floor((z - this.origin) / this.res); return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i; }

  /* pts: Float32Array trójek (w prawo, w przód, wysokość nad podłogą) względem robota; (rx, rz) robot, yaw° w lewo, hfov° */
  integrate(pts, rx, rz, yaw, hfov, { seeker = null, people = [] } = {}) {   // people: [{ az, half }] – kierunki ludzi i kota w kadrze (°): nie wpisujemy ich na mapę jako mebli
    const y = yaw * DEG, fx = -Math.sin(y), fz = -Math.cos(y), sx = Math.cos(y), sz = -Math.sin(y);
    const B = 48, half = (hfov / 2) * DEG, low = Array.from({ length: B }, () => []), floor = new Float32Array(B);
    const acc = new Map();
    for (let k = 0; k < pts.length; k += 3) {
      const X = pts[k], F = pts[k + 1], h = pts[k + 2], d = Math.hypot(X, F);
      if (d < 0.12 || d > 4.5 || h > 2.4 || h < -0.4) continue;
      if (people.length) { const az = Math.atan2(X, F) / DEG; if (people.some((p) => Math.abs(az - p.az) < p.half + 4)) continue; }
      const tol = Math.max(0.05, 0.07 * d), b = Math.max(0, Math.min(B - 1, Math.floor(((Math.atan2(X, F) / half + 1) / 2) * B)));
      if (h <= tol) { if (d > floor[b]) floor[b] = d; continue; }
      if (h < this.pass) low[b].push(d);
      const wx = rx + fx * F + sx * X, wz = rz + fz * F + sz * X, c = this.cell(wx, wz); if (c < 0) continue;
      if (seeker && Math.hypot(wx - seeker.x, wz - seeker.z) < 0.45) continue;
      let a = acc.get(c); if (!a) acc.set(c, (a = { low: 0, over: 0, hi: 0, lo: 9 }));
      if (h < this.pass) a.low++; else a.over++;
      if (h > a.hi) a.hi = h; if (h < a.lo) a.lo = h;
    }
    // wolna podłoga wzdłuż promieni – do pierwszej przeszkody albo najdalszej widzianej podłogi
    for (let b = 0; b < B; b++) {
      const L = low[b].sort((p, q) => p - q), hit = L.length >= 3 ? L[2] : Infinity;
      const end = Math.min(hit - 0.1, Math.max(floor[b], Number.isFinite(hit) ? hit - 0.1 : 0)), a = ((b + 0.5) / B * 2 - 1) * half;
      const dx = fx * Math.cos(a) + sx * Math.sin(a), dz = fz * Math.cos(a) + sz * Math.sin(a);
      for (let s = 0.1; s < end; s += this.res * 0.8) { const c = this.cell(rx + dx * s, rz + dz * s); if (c >= 0 && this.occ[c] > -60) this.occ[c] -= 8; }
      if (Number.isFinite(hit)) for (let s = hit + 0.05; s < hit + 0.45; s += this.res * 0.8) { const c = this.cell(rx + dx * s, rz + dz * s); if (c >= 0) this.solid[c] = 1; }
    }
    for (const [c, a] of acc) {
      if (a.low >= 2) this.occ[c] = Math.min(100, Math.max(this.occ[c], -20) + 30);
      if (a.over >= 2 && this.over[c] < 200) this.over[c] += 10;
      if (a.low + a.over >= 2) { if (this.seen[c] < 200) this.seen[c]++; this.hi[c] = Math.max(this.hi[c] * 0.97, a.hi); this.lo[c] = Math.min(this.lo[c], a.lo); }
    }
    this.markFree(rx, rz, 0.12); this.frames++;
  }
  // O ile robot jest dalej / bliżej, niż myśli (m wzdłuż kierunku jazdy): przesuwam nowy skan po mapie i szukam najlepszego dopasowania.
  // Zwraca przesunięcie albo null, gdy nie widać nic charakterystycznego (np. sama długa ściana z boku).
  align(pts, rx, rz, yaw, { max = 0.3 } = {}) {
    const y = yaw * DEG, fx = -Math.sin(y), fz = -Math.cos(y), sx = Math.cos(y), sz = -Math.sin(y), cells = new Map();
    for (let k = 0; k < pts.length; k += 3) {   // rzut z góry: jeden punkt na komórkę 5 cm, tylko rzeczy ponad podłogą
      const X = pts[k], F = pts[k + 1], h = pts[k + 2], d = Math.hypot(X, F); if (d < 0.3 || d > 3 || h < 0.12 || h > 1.6) continue;
      const wx = rx + fx * F + sx * X, wz = rz + fz * F + sz * X, id = Math.round(wx * 20) * 4096 + Math.round(wz * 20), c = cells.get(id); if (c) c[2]++; else cells.set(id, [wx, wz, 1]);
    }
    const P = [...cells.values()].filter((c) => c[2] >= 2); if (P.length < 25) return null;
    const n = this.n, val = (x, z) => { const c = this.cell(x, z); if (c < 0) return 0; if (this.seen[c] >= 3) return 1; return this.seen[c + 1] >= 3 || this.seen[c - 1] >= 3 || this.seen[c + n] >= 3 || this.seen[c - n] >= 3 ? 0.4 : this.occ[c] < -20 ? -0.4 : 0; };
    const sc = []; for (let s = -max; s <= max + 1e-6; s += 0.05) { let q = 0; for (const [x, z] of P) q += val(x + fx * s, z + fz * s); sc.push([s, q / P.length]); }
    const zero = sc.find((a) => Math.abs(a[0]) < 1e-6)[1], b = sc.reduce((p, q) => (q[1] - Math.abs(q[0]) * 0.1 > p[1] - Math.abs(p[0]) * 0.1 ? q : p));
    const far = Math.max(...sc.filter((a) => Math.abs(a[0] - b[0]) > 0.12).map((a) => a[1]));
    return b[1] > 0.35 && b[1] - far > 0.12 ? (b[1] - zero > 0.03 ? b[0] : 0) : null;
  }
  markFree(x, z, r) { for (let dz = -r; dz <= r; dz += this.res) for (let dx = -r; dx <= r; dx += this.res) if (dx * dx + dz * dz <= r * r) { const c = this.cell(x + dx, z + dz); if (c >= 0) this.occ[c] = Math.min(this.occ[c], -40); } }
  // robot zatrzymał się przed czymś, czego mapa nie zna: dopisz przeszkodę przed nim
  stamp(x, z, yaw, d) { const y = yaw * DEG; for (let o = -0.12; o <= 0.121; o += 0.04) { const c = this.cell(x - Math.sin(y) * d + Math.cos(y) * o, z - Math.cos(y) * d - Math.sin(y) * o); if (c >= 0) this.occ[c] = 100; } }
  markExposed(x, z, r = 0.13) { for (let dz = -r; dz <= r; dz += this.res) for (let dx = -r; dx <= r; dx += this.res) if (dx * dx + dz * dz <= r * r) { const c = this.cell(x + dx, z + dz); if (c >= 0) this.exposed[c] = 1; } }

  // czy linia od oczu szukającego (S, wys. eye) do czubka robota w (x, z) coś przecina; zwraca pierwszą zasłonę od strony robota
  blockedLine(x, z, S, eye) {
    const dx = S.x - x, dz = S.z - z, L = Math.hypot(dx, dz), n = this.n;
    for (let s = 0.12; s < L - 0.6; s += this.res) {   // 0,6 m przy szukającym pomijamy: to on sam
      const t = s / L, h = this.robotH + (eye - this.robotH) * t, c = this.cell(x + dx * t, z + dz * t); if (c < 0) continue;
      for (const k of [c, c + 1, c - 1, c + n, c - n]) if (this.hi[k] >= h - 0.02 && this.lo[k] <= h + 0.08 && this.seen[k] >= 2) return { x: x + dx * t, z: z + dz * t, hi: this.hi[k] };
    }
    return null;
  }
  // widzę stąd szukającego, więc na tej linii nic wysokiego nie stoi – skasuj zapisane wysokości (np. ślad po człowieku, który przeszedł)
  clearLine(x, z, S) {
    const L = Math.hypot(S.x - x, S.z - z), n = this.n;
    for (let s = 0.2; s < L; s += this.res) { const c = this.cell(x + (S.x - x) * s / L, z + (S.z - z) * s / L); if (c < 0) continue; for (const k of [c, c + 1, c - 1, c + n, c - n]) { this.hi[k] = Math.min(this.hi[k], 0.3); this.over[k] = 0; } }
  }
  // jaka część robota jest zasłonięta: średnia z tego, co wychodzi teraz, i najgorszego przypadku, gdy szukający stoi ±0,35 m obok
  hiddenFrac(x, z, S, eye) {
    const L = Math.hypot(S.x - x, S.z - z) || 1, px = -(S.z - z) / L, pz = (S.x - x) / L, frac = (sh) => { let ok = 0;
      for (const o of [-1, -0.5, 0, 0.5, 1]) if (this.blockedLine(x + px * o * 0.12, z + pz * o * 0.12, { x: S.x + px * sh, z: S.z + pz * sh }, eye)) ok++; return ok / 5; };
    const now = frac(0); return now < 0.4 ? now / 2 : (now + Math.min(frac(0.35), frac(-0.35))) / 2;
  }

  /* Najlepsze miejsce do schowania osiągalne z (R.x, R.z). Zwraca { x, z, hidden 0…1, under, score, path, len } albo null. */
  best(R, S, { eye = 1.55, radius = 0.15, keep = null, only = null } = {}) {
    const C = 2, N = Math.floor(this.n / C), r = this.res * C, blocked = new Uint8Array(N * N), infl = new Uint8Array(N * N);
    const free = new Uint8Array(N * N), solid = new Uint8Array(N * N), over = new Uint8Array(N * N), expo = new Uint8Array(N * N);
    for (let j = 0; j < N * C; j++) for (let i = 0; i < N * C; i++) {
      const c = j * this.n + i, k = Math.floor(j / C) * N + Math.floor(i / C), v = this.occ[c];
      const tall = this.over[c] > 10 && this.hi[c] > 1.2 && this.lo[c] < 0.6;   // ściana / szafa widziana tylko wyżej
      if (v > 35 || tall) blocked[k] = 1; else if (v < -5) free[k]++;
      if (this.solid[c] && v >= -5) solid[k] = 1;
      if (this.over[c] > 10 && this.hi[c] < 1.2) over[k] = 1;   // blat, siedzisko – nie ściana
      if (this.exposed[c]) expo[k] = 1;
    }
    const rad = Math.ceil(radius / r), near = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (blocked[j * N + i]) for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) {
      const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= N || y >= N) continue;
      const d2 = a * a + b * b; if (d2 * r * r <= radius * radius + 1e-9 || d2 <= (rad - 1) * (rad - 1)) infl[y * N + x] = 1; if (d2 <= 16) near[y * N + x] = 1;
    }
    const tight = new Uint8Array(N * N);   // tuż obok przeszkody: przejezdne, ale drożej – robot jedzie środkiem przejścia (np. między nogami krzesła)
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) if (!infl[j * N + i]) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (infl[(j + b) * N + i + a]) { tight[j * N + i] = 1; break; }
    const ci = (v) => Math.floor((v - this.origin) / r), ctr = (i) => this.origin + (i + 0.5) * r;
    const si = ci(R.x), sj = ci(R.z); if (si < 1 || sj < 1 || si >= N - 1 || sj >= N - 1) return null;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const k = (sj + b) * N + si + a; if (!blocked[k]) infl[k] = 0; }
    // najkrótsze drogi do wszystkich miejsc (Dijkstra); po nieznanym drożej i najwyżej 0,8 m w głąb
    const g = new Float32Array(N * N).fill(Infinity), from = new Int32Array(N * N).fill(-1), unk = new Uint8Array(N * N), done = new Uint8Array(N * N), heap = new MinHeap();
    const s = sj * N + si; g[s] = 0; heap.push(s, 0);
    while (heap.size) {
      const k = heap.pop(); if (done[k]) continue; done[k] = 1;
      const x = k % N, y = (k - x) / N;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        if (!a && !b) continue; const i = x + a, j = y + b; if (i < 0 || j < 0 || i >= N || j >= N) continue;
        const m = j * N + i; if (infl[m] || done[m]) continue;
        if (a && b && (infl[y * N + i] || infl[j * N + x])) continue;
        const known = free[m] >= 2, u = known ? 0 : unk[k] + 1; if (!known && (solid[m] || u > 8)) continue;
        const sd = Math.hypot(ctr(i) - S.x, ctr(j) - S.z); if (sd < 0.45 && sd < Math.hypot(ctr(x) - S.x, ctr(y) - S.z)) continue;   // nie przejeżdżaj szukającemu po nogach
        const w = g[k] + Math.hypot(a, b) * r * (known ? 1 : 1.8) * (tight[m] ? 2 : 1) * (sd < 1.1 ? 2.5 : 1);
        if (w < g[m]) { g[m] = w; from[m] = k; unk[m] = u; heap.push(m, w); }
      }
    }
    let best = null; const kk = keep ? ci(keep.z) * N + ci(keep.x) : -1;
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const k = j * N + i; if (!(g[k] < 7) || expo[k]) continue;
      const x = ctr(i), z = ctr(j), ds = Math.hypot(x - S.x, z - S.z); if (ds < 0.8) continue;
      let ov = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) ov += over[(j + b) * N + i + a];
      const under = ov >= 5 && free[k] >= 2; if ((only === "under") !== under && only) continue;
      const up = (under ? 0.3 : 0) + (near[k] ? 0.08 : 0) + 0.03 * Math.min(ds, 4) - 0.07 * g[k] - (unk[k] ? 0.1 + 0.02 * unk[k] : 0) + (Math.abs(k - kk) <= 1 || Math.abs(Math.abs(k - kk) - N) <= 1 ? 0.12 : 0);
      if (best && 1 + up <= best.score) continue;   // nawet w pełni schowany nie byłby lepszy
      const hidden = this.hiddenFrac(x, z, S, eye), score = hidden + up;
      if (!best || score > best.score) best = { x, z, hidden, under, score, k, len: g[k], unknown: !!unk[k] };
    }
    if (!best) return null;
    const path = []; for (let k = best.k; k !== -1; k = from[k]) path.push({ x: ctr(k % N), z: ctr(Math.floor(k / N)) });
    best.path = path.reverse(); delete best.k; return best;
  }

  // nazwa zasłony: najbliższy mebel z detekcji, inaczej „róg” (coś wysokiego) albo „przeszkoda”
  addLabel(pl, x, z, yaw) {   // kierunek z detekcji -> pierwsza rzecz na mapie w tym kierunku
    const y = yaw * DEG; for (let s = 0.3; s < 4.5; s += this.res) { const px = x - Math.sin(y) * s, pz = z - Math.cos(y) * s, c = this.cell(px, pz); if (c < 0) return;
      if (this.occ[c] > 25 || this.over[c] > 10) { if (!this.labels.some((l) => l.pl === pl && Math.hypot(l.x - px, l.z - pz) < 0.6)) this.labels.push({ pl, x: px, z: pz }); return; } }
  }
  nameFor(spot, S, eye = 1.55) {
    const o = spot.under ? spot : this.blockedLine(spot.x, spot.z, S, eye); if (!o) return null;
    let b = null, bd = 0.8; for (const l of this.labels) { const d = Math.hypot(l.x - o.x, l.z - o.z); if (d < bd) { bd = d; b = l; } }
    return b ? b.pl : null;
  }

  /* podgląd: widok z góry wokół robota; ascii do logu (co 10 cm) */
  draw(ctx, W, H, R, yaw, { seeker = null, spot = null, span = 5 } = {}) {
    ctx.fillStyle = "#050607"; ctx.fillRect(0, 0, W, H); const s = H / span, X = (x) => W / 2 + (x - R.x) * s, Y = (z) => H / 2 + (z - R.z) * s, p = this.res * s + 0.6;
    for (let j = 0; j < this.n; j++) { const z = this.origin + j * this.res, yy = Y(z); if (yy < -p || yy > H) continue;
      for (let i = 0; i < this.n; i++) { const c = j * this.n + i, v = this.occ[c], o = this.over[c] > 10; if (!v && !o) continue; const xx = X(this.origin + i * this.res); if (xx < -p || xx > W) continue;
        ctx.fillStyle = v > 35 ? "#e6e9ee" : o ? "#4da3ff" : v < 0 ? "#1b3a2a" : "#555"; ctx.fillRect(xx, yy, p, p); } }
    if (spot) { ctx.strokeStyle = "#ffb020"; ctx.lineWidth = 2; ctx.beginPath(); (spot.path || []).forEach((q, i) => (i ? ctx.lineTo(X(q.x), Y(q.z)) : ctx.moveTo(X(q.x), Y(q.z)))); ctx.stroke(); ctx.fillStyle = "#ffb020"; ctx.beginPath(); ctx.arc(X(spot.x), Y(spot.z), 6, 0, 7); ctx.fill(); }
    if (seeker) { ctx.fillStyle = "#ff5c5c"; ctx.beginPath(); ctx.arc(X(seeker.x), Y(seeker.z), 6, 0, 7); ctx.fill(); }
    const y = yaw * DEG; ctx.strokeStyle = ctx.fillStyle = "#3ddc84"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(W / 2, H / 2); ctx.lineTo(W / 2 - Math.sin(y) * 16, H / 2 - Math.cos(y) * 16); ctx.stroke(); ctx.beginPath(); ctx.arc(W / 2, H / 2, 5, 0, 7); ctx.fill();
  }
  ascii(R, S, spot, span = 6) {
    const rows = []; const at = (a, x, z) => a && Math.abs(a.x - x) < 0.051 && Math.abs(a.z - z) < 0.051;
    for (let z = R.z - span / 2; z < R.z + span / 2; z += 0.1) { let r = ""; for (let x = R.x - span / 2; x < R.x + span / 2; x += 0.1) {
      let v = 0, o = 0; for (const [a, b] of [[0, 0], [0.05, 0], [0, 0.05], [0.05, 0.05]]) { const c = this.cell(x + a, z + b); if (c >= 0) { if (this.occ[c] > 35) v = 2; else if (this.occ[c] < 0 && v < 2) v = 1; if (this.over[c] > 10) o = 1; } }
      r += at(R, x, z) ? "R" : at(S, x, z) ? "S" : at(spot, x, z) ? "X" : v === 2 ? "#" : o ? "^" : v === 1 ? "." : " "; } rows.push(r.trimEnd()); }
    return rows;
  }
}

// Czy widać stąd górną połowę szukającego? Patrzymy w głąb w jego kierunku: jeśli większość punktów jest wyraźnie bliżej niż on – zasłania.
// azDeg: kierunek szukającego względem robota (+ w prawo), dist: odległość do niego. Zwraca udział zasłoniętych punktów albo null.
export function eyeLineCovered(pts, azDeg, dist, camH = 0.19, eye = 1.55) {
  const e1 = Math.min(44, Math.atan2(eye - camH, dist) / DEG), e0 = e1 * 0.55; let n = 0, cov = 0;
  for (let k = 0; k < pts.length; k += 3) {
    const X = pts[k], F = pts[k + 1], d = Math.hypot(X, F); if (d < 0.05) continue;
    if (Math.abs(Math.atan2(X, F) / DEG - azDeg) > 5) continue;
    const el = Math.atan2(pts[k + 2] - camH, d) / DEG; if (el < e0 || el > e1 + 3) continue;
    n++; if (d < dist * 0.72) cov++;
  }
  return n >= 12 ? cov / n : null;
}

// Najbliższa przeszkoda w pasie szerokości robota prosto przed nim (m) – dokładniejsza z bliska niż stożek ±15°.
export function corridorFront(pts, half = 0.12, pass = 0.23) {
  const L = []; for (let k = 0; k < pts.length; k += 3) { const F = pts[k + 1], h = pts[k + 2]; if (F < 1.5 && Math.abs(pts[k]) < half && h > Math.max(0.05, 0.07 * F) && h < pass) L.push(F); }
  return L.length < 3 ? Infinity : L.sort((a, b) => a - b)[2];
}
