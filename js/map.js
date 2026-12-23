// Mapa mieszkania: siatka zajętości w układzie ARCore (x w prawo, z do tyłu, y w górę), trasa A*, miejsca.

export class GridMap {
  constructor(size = 20, res = 0.05) {
    this.size = size; this.res = res;
    this.n = Math.round(size / res);
    this.origin = -size / 2;
    this.occ = new Int8Array(this.n * this.n);   // <0 wolne, >0 przeszkoda, 0 nieznane
    this.tmp = new Int8Array(this.n * this.n);   // tymczasowe przeszkody z jazdy robota (nie zapisywane, wygasają)
    this.places = {};                              // nazwa -> {x, z}
    this.hand = false;                             // mapa zrobiona z ręki (dokładniejsza) – robot ją tylko uzupełnia
    this.trail = [];                               // ślad przejazdu robota (co ~15 cm) – na pewno przejezdne
    this.version = 2;
  }

  cell(x, z) {
    const i = Math.floor((x - this.origin) / this.res), j = Math.floor((z - this.origin) / this.res);
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i;
  }
  center(c) { return { x: this.origin + ((c % this.n) + 0.5) * this.res, z: this.origin + (Math.floor(c / this.n) + 0.5) * this.res }; }

  // ślad robota: tam, gdzie stał robot, na pewno nie ma przeszkody
  addTrail(x, z) {
    const last = this.trail[this.trail.length - 1];
    if (last && Math.hypot(last.x - x, last.z - z) < 0.15) return;
    this.trail.push({ x: +x.toFixed(3), z: +z.toFixed(3) });
    if (this.trail.length > 20000) this.trail.splice(0, 2000);
    const r = 0.15;
    for (let dz = -r; dz <= r; dz += this.res) for (let dx = -r; dx <= r; dx += this.res) {
      if (dx * dx + dz * dz > r * r) continue;
      const c = this.cell(x + dx, z + dz); if (c >= 0) this.occ[c] = Math.min(this.occ[c], -60);
    }
  }

  // Dopasowanie skanu do mapy: punkty przeszkód [x, z, ...] (już w układzie mapy) próbujemy przesunąć
  // i obrócić wokół robota (cx, cz) tak, by trafiały w znane przeszkody, a nie w znaną wolną podłogę.
  // Zwraca najlepsze przesunięcie {dth, dx, dz} i wyniki (score – najlepszy, score0 – bez zmiany).
  matchScan(pts, cx, cz, { maxXY = 0.15, stepXY = 0.05, maxTh = 0.08, stepTh = 0.026, maxPts = 160 } = {}) {
    const n0 = pts.length / 2, every = Math.max(1, Math.ceil(n0 / maxPts)), P = [];
    for (let i = 0; i < n0; i += every) P.push(pts[2 * i] - cx, pts[2 * i + 1] - cz);
    const n = P.length / 2, inv = 1 / this.res, half = this.n / 2, N = this.n, occ = this.occ;
    if (n < 15) return null;
    const val = (x, z) => {
      const i = Math.floor(x * inv + half), j = Math.floor(z * inv + half);
      if (i < 0 || j < 0 || i >= N || j >= N) return 0;
      const v = occ[j * N + i];
      return v > 30 ? 1 : v > 5 ? 0.5 : v < -40 ? -0.5 : 0;
    };
    let best = null; const all = [];
    for (let th = -maxTh; th <= maxTh + 1e-9; th += stepTh) {
      const c = Math.cos(th), s = Math.sin(th);
      const rx = new Float32Array(n), rz = new Float32Array(n);
      for (let k = 0; k < n; k++) { const x = P[2 * k], z = P[2 * k + 1]; rx[k] = c * x - s * z + cx; rz[k] = s * x + c * z + cz; }
      for (let dz = -maxXY; dz <= maxXY + 1e-9; dz += stepXY) for (let dx = -maxXY; dx <= maxXY + 1e-9; dx += stepXY) {
        let sc = 0; for (let k = 0; k < n; k++) sc += val(rx[k] + dx, rz[k] + dz);
        // przy równym wyniku wolimy mniejszą zmianę
        sc -= (Math.abs(dx) + Math.abs(dz) + Math.abs(th)) * 0.02 * n;
        all.push(th, dx, dz, sc);
        if (!best || sc > best.score) best = { dth: th, dx, dz, score: sc };
      }
    }
    // drugi najlepszy wynik WYRAŹNIE gdzie indziej (>20 cm albo >6°): gdy jest prawie tak dobry jak najlepszy,
    // dopasowanie jest dwuznaczne (np. podobne ściany) i nie można mu ufać
    let second = -Infinity;
    for (let k = 0; k < all.length; k += 4) {
      if (Math.hypot(all[k + 1] - best.dx, all[k + 2] - best.dz) > 0.2 || Math.abs(all[k] - best.dth) > 0.1) second = Math.max(second, all[k + 3]);
    }
    let score0 = 0, known = 0;
    for (let k = 0; k < n; k++) {
      const x = P[2 * k] + cx, z = P[2 * k + 1] + cz; score0 += val(x, z);
      const i = Math.floor(x * inv + half), j = Math.floor(z * inv + half);
      if (i >= 0 && j >= 0 && i < N && j < N && Math.abs(occ[j * N + i]) > 5) known++;
    }
    return { ...best, second, score0, n, known };
  }

  // warstwa tymczasowa: to, co robot widzi z dołu podczas jazdy po mapie z ręki – pomaga omijać, ale nie psuje mapy
  addTmpObstacle(x, z, w = 15) { const c = this.cell(x, z); if (c >= 0) this.tmp[c] = Math.min(100, this.tmp[c] + w); }
  // podłoga czyści tylko słabe (migające) przeszkody tymczasowe – mocnej (robot się zatrzymał) nie zmaże,
  // bo pod meblem na nóżkach kamera z dołu widzi podłogę, choć robot się tam nie zmieści
  addTmpFree(x, z, w = 3) { const c = this.cell(x, z); if (c >= 0 && this.tmp[c] > 0 && this.tmp[c] < 50) this.tmp[c] = Math.max(0, this.tmp[c] - w); }
  decayTmp(k = 0.85) { const t = this.tmp; for (let i = 0; i < t.length; i++) if (t[i]) t[i] = Math.trunc(t[i] * k); }
  clearTmp() { this.tmp.fill(0); }
  // mapa z zabawy (z poziomu podłogi): przeszkody powoli bledną, jeśli robot ich znowu nie zobaczy – szum sam znika
  decayObstacles(k = 0.97) { const o = this.occ; for (let i = 0; i < o.length; i++) if (o[i] > 0) o[i] = Math.trunc(o[i] * k); }
  addObstacle(x, z, w = 12) { const c = this.cell(x, z); if (c >= 0) this.occ[c] = Math.min(100, this.occ[c] + w); }
  addFree(x, z, w = 6) { const c = this.cell(x, z); if (c >= 0) this.occ[c] = Math.max(-100, this.occ[c] - w); }
  // swobodne miejsce wzdłuż promienia od robota do punktu (bez samego punktu)
  carve(x0, z0, x1, z1, w = 3) {
    const d = Math.hypot(x1 - x0, z1 - z0), steps = Math.floor(d / this.res);
    for (let k = 1; k < steps - 1; k++) { const t = k / steps; this.addFree(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, w); }
  }

  /* ----- trasa: A* na zgrubnej siatce (co 10 cm), przeszkody poszerzone o promień robota ----- */
  // Trasa; jeśli się nie da, druga próba z mniejszym marginesem i wyższym progiem przeszkody.
  plan(start, goal, opts = {}) {
    return this.planOnce(start, goal, opts) || this.planOnce(start, goal, { robotRadius: 0.08, occThr: 70, ...opts, second: true });
  }

  planOnce(start, goal, { robotRadius = 0.15, coarse = 2, occThr = 40 } = {}) {
    const N = Math.floor(this.n / coarse), R = this.res * coarse;
    const blocked = new Uint8Array(N * N), unknown = new Uint8Array(N * N);
    for (let j = 0; j < this.n; j++) for (let i = 0; i < this.n; i++) {
      // świeża przeszkoda z jazdy (warstwa tymczasowa) wygrywa z mapą – np. przestawione krzesło na „wolnej” podłodze
      const t = this.tmp[j * this.n + i], v = t > 40 ? 100 : this.occ[j * this.n + i], ci = Math.floor(i / coarse), cj = Math.floor(j / coarse);
      if (ci >= N || cj >= N) continue;
      const k = cj * N + ci;
      if (v > occThr) blocked[k] = 1;
      if (v === 0) unknown[k] = (unknown[k] || 0) + 1;
    }
    // poszerzenie przeszkód
    const rad = Math.ceil(robotRadius / R), inflated = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      if (!blocked[j * N + i]) continue;
      for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
        if (di * di + dj * dj > rad * rad) continue;
        const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < N && b < N) inflated[b * N + a] = 1;
      }
    }
    // ślad przejazdu zawsze przejezdny (nawet jeśli szum głębi narysował tam „ścianę”)
    const onTrail = new Uint8Array(N * N);
    const tr = Math.ceil(0.12 / R);
    for (const t of this.trail) {
      const i = Math.floor((t.x - this.origin) / R), j = Math.floor((t.z - this.origin) / R);
      for (let dj = -tr; dj <= tr; dj++) for (let di = -tr; di <= tr; di++) {
        const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < N && b < N) { onTrail[b * N + a] = 1; inflated[b * N + a] = 0; }
      }
    }
    const toC = (p) => { const i = Math.floor((p.x - this.origin) / R), j = Math.floor((p.z - this.origin) / R); return i < 0 || j < 0 || i >= N || j >= N ? -1 : j * N + i; };
    const s = toC(start), g = toC(goal);
    if (s < 0 || g < 0) return null;
    // miejsce, w którym robot teraz stoi, jest przejezdne (poszerzone przeszkody obok nie mogą go „zamurować”)
    { const si = s % N, sj = Math.floor(s / N), sr = Math.ceil(0.12 / R);
      for (let dj = -sr; dj <= sr; dj++) for (let di = -sr; di <= sr; di++) { const a = si + di, b = sj + dj; if (a >= 0 && b >= 0 && a < N && b < N && !blocked[b * N + a]) inflated[b * N + a] = 0; } }
    inflated[s] = 0; inflated[g] = 0;                 // start i cel zawsze dostępne
    const full = coarse * coarse;
    const cost = (k) => (onTrail[k] ? 0.8 : unknown[k] >= full ? 2.5 : 1);  // ślad tani, nieznane droższe
    const gx = g % N, gy = Math.floor(g / N);
    const h = (k) => Math.hypot((k % N) - gx, Math.floor(k / N) - gy);
    const gScore = new Float32Array(N * N).fill(Infinity), came = new Int32Array(N * N).fill(-1), closed = new Uint8Array(N * N);
    const heap = new MinHeap();
    gScore[s] = 0; heap.push(s, h(s));
    const nb = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    let found = false, iter = 0;
    while (heap.size && iter++ < 200000) {
      const k = heap.pop(); if (closed[k]) continue; closed[k] = 1;
      if (k === g) { found = true; break; }
      const x = k % N, y = Math.floor(k / N);
      for (const [dx, dy, dc] of nb) {
        const a = x + dx, b = y + dy; if (a < 0 || b < 0 || a >= N || b >= N) continue;
        const m = b * N + a; if (inflated[m] || closed[m]) continue;
        if (dx && dy && (inflated[y * N + a] || inflated[b * N + x])) continue;   // bez ścinania rogów
        const t = gScore[k] + dc * cost(m);
        if (t < gScore[m]) { gScore[m] = t; came[m] = k; heap.push(m, t + h(m)); }
      }
    }
    if (!found) return null;
    const cells = []; for (let k = g; k !== -1; k = came[k]) cells.push(k);
    cells.reverse();
    const pts = cells.map((k) => ({ x: this.origin + ((k % N) + 0.5) * R, z: this.origin + (Math.floor(k / N) + 0.5) * R }));
    return simplify(pts, 0.25);
  }


  /* ----- granica zbadanego terenu: wolne pola sąsiadujące z nieznanymi ----- */
  frontiers(from, { minDist = 1.0, avoid = [], avoidDist = 1.0, max = 8 } = {}) {
    const coarse = 4, N = Math.floor(this.n / coarse), R = this.res * coarse;
    const state = new Int8Array(N * N);   // -1 wolne, 1 przeszkoda, 0 nieznane
    for (let cj = 0; cj < N; cj++) for (let ci = 0; ci < N; ci++) {
      let free = 0, occ = 0;
      for (let dj = 0; dj < coarse; dj++) for (let di = 0; di < coarse; di++) {
        const v = this.occ[(cj * coarse + dj) * this.n + ci * coarse + di]; if (v < 0) free++; else if (v > 30) occ++;
      }
      state[cj * N + ci] = occ > 0 ? 1 : free > 2 ? -1 : 0;
    }
    const out = [];
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      if (state[j * N + i] !== -1) continue;
      let unk = 0;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (state[(j + b) * N + i + a] === 0) unk++;
      if (!unk) continue;
      const p = { x: this.origin + (i + 0.5) * R, z: this.origin + (j + 0.5) * R };
      const d = Math.hypot(p.x - from.x, p.z - from.z);
      if (d < minDist || avoid.some((v) => Math.hypot(v.x - p.x, v.z - p.z) < avoidDist)) continue;
      out.push({ ...p, d, unk });
    }
    out.sort((a, b) => a.d - b.d);
    return out.slice(0, max);
  }

  /* ----- miejsca ----- */
  setPlace(name, x, z) { this.places[name] = { x, z }; }
  findPlace(spoken) {
    const want = normName(spoken); if (!want) return null;
    let best = null, bestScore = 0;
    for (const name of Object.keys(this.places)) {
      const have = normName(name), cp = commonPrefix(want, have);
      const need = Math.max(3, Math.min(want.length, have.length) - 2);
      if (cp >= need && cp > bestScore) { best = name; bestScore = cp; }
    }
    return best ? { name: best, ...this.places[best] } : null;
  }
  nearestPlace(x, z) {
    let best = null, bd = Infinity;
    for (const [name, p] of Object.entries(this.places)) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = name; } }
    return best ? { name: best, dist: bd } : null;
  }

  /* ----- zapis ----- */
  toJSON() {
    let bin = ""; const u = new Uint8Array(this.occ.buffer);
    for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return { version: this.version, size: this.size, res: this.res, places: this.places, trail: this.trail, hand: this.hand, occ: btoa(bin) };
  }
  static fromJSON(o) {
    const m = new GridMap(o.size, o.res);
    const bin = atob(o.occ); for (let i = 0; i < bin.length && i < m.occ.length; i++) m.occ[i] = (bin.charCodeAt(i) << 24) >> 24;
    m.places = o.places || {}; m.trail = o.trail || []; m.hand = !!o.hand; return m;
  }

  /* ----- rysowanie (widok z góry wokół robota) ----- */
  draw(ctx, W, H, pose, { span = 6, path = null } = {}) {
    ctx.fillStyle = "#050607"; ctx.fillRect(0, 0, W, H);
    const cx = pose ? pose.x : 0, cz = pose ? pose.z : 0, s = W / span;
    const X = (x) => W / 2 + (x - cx) * s, Y = (z) => H / 2 + (z - cz) * s;
    const i0 = Math.max(0, Math.floor((cx - span / 2 - this.origin) / this.res)), i1 = Math.min(this.n - 1, Math.ceil((cx + span / 2 - this.origin) / this.res));
    const j0 = Math.max(0, Math.floor((cz - span / 2 - this.origin) / this.res)), j1 = Math.min(this.n - 1, Math.ceil((cz + span / 2 - this.origin) / this.res));
    const px = Math.max(1, this.res * s);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const v = this.occ[j * this.n + i], t = this.tmp[j * this.n + i]; if (!v && !t) continue;
      ctx.fillStyle = t > 30 ? "#ff9f1c" : v > 30 ? "#e6e9ee" : v > 0 ? "#555" : "#1b3a2a";
      ctx.fillRect(X(this.origin + i * this.res), Y(this.origin + j * this.res), px + 0.5, px + 0.5);
    }
    if (path && path.length) {
      ctx.strokeStyle = "#4da3ff"; ctx.lineWidth = 3; ctx.beginPath();
      ctx.moveTo(X(cx), Y(cz)); for (const p of path) ctx.lineTo(X(p.x), Y(p.z)); ctx.stroke();
    }
    ctx.font = "13px system-ui";
    for (const [name, p] of Object.entries(this.places)) {
      ctx.fillStyle = "#ffb020"; ctx.beginPath(); ctx.arc(X(p.x), Y(p.z), 5, 0, 7); ctx.fill(); ctx.fillText(name, X(p.x) + 7, Y(p.z) - 6);
    }
    if (pose) {
      const L = 0.35;
      ctx.strokeStyle = "#3ddc84"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(X(cx), Y(cz));
      ctx.lineTo(X(cx + Math.sin(pose.heading) * L), Y(cz - Math.cos(pose.heading) * L)); ctx.stroke();
      ctx.fillStyle = "#3ddc84"; ctx.beginPath(); ctx.arc(X(cx), Y(cz), 6, 0, 7); ctx.fill();
    }
    ctx.fillStyle = "rgba(255,255,255,.5)"; ctx.fillText(`${span} m`, 6, H - 6);
  }
}

export function normName(s) {
  return String(s).toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\b(moja|moj|moje|nasza|nasz|ta|ten|to|jest|do|na|w|we)\b/g, " ").replace(/\s+/g, " ").trim();
}
function commonPrefix(a, b) { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; }

// usuwa punkty pośrednie leżące prawie na prostej (Douglas–Peucker)
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const dist = (p, a, b) => { const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1e-9; return Math.abs((p.x - a.x) * dz - (p.z - a.z) * dx) / L; };
  let idx = 0, dmax = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = dist(pts[i], pts[0], pts[pts.length - 1]); if (d > dmax) { dmax = d; idx = i; } }
  if (dmax <= eps) return [pts[0], pts[pts.length - 1]];
  return simplify(pts.slice(0, idx + 1), eps).slice(0, -1).concat(simplify(pts.slice(idx), eps));
}

export class MinHeap {
  constructor() { this.k = []; this.p = []; }
  get size() { return this.k.length; }
  push(key, pri) {
    const k = this.k, p = this.p; k.push(key); p.push(pri); let i = k.length - 1;
    while (i > 0) { const j = (i - 1) >> 1; if (p[j] <= p[i]) break; [k[i], k[j]] = [k[j], k[i]]; [p[i], p[j]] = [p[j], p[i]]; i = j; }
  }
  pop() {
    const k = this.k, p = this.p, top = k[0], lk = k.pop(), lp = p.pop();
    if (k.length) {
      k[0] = lk; p[0] = lp; let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < k.length && p[l] < p[m]) m = l; if (r < k.length && p[r] < p[m]) m = r; if (m === i) break;
        [k[i], k[m]] = [k[m], k[i]]; [p[i], p[m]] = [p[m], p[i]]; i = m; }
    }
    return top;
  }
}
