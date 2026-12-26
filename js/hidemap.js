// Mapa okolicy do chowania się bez ARCore: budowana z głębi w kilka sekund, w układzie „tu zacząłem” (x w prawo, z do tyłu).
// Rozróżnia: przeszkody na wysokości robota (nie przejedzie), rzeczy wyżej (blat, siedzisko – przejedzie pod spodem)
// i wysokość wszystkiego (czy zasłania widok z wysokości oczu człowieka).
import { MinHeap } from "./map.js?v=0.16.0";

const DEG = Math.PI / 180;

const SOFT = [1, 8, 4, 2];   // ile razy droższa jest droga pod blatem i tuż obok niego (obok: tylko w zwiedzaniu, map.wide; chowanie musi wjechać w wąskie przejście)
export class HideMap {
  constructor({ size = 10, res = 0.05, robotH = 0.2, clear = 0.03, camH = 0.19 } = {}) {
    this.size = size; this.res = res; this.bans = []; this.n = Math.round(size / res); this.origin = -size / 2;
    this.pass = robotH + clear; this.robotH = robotH; this.camH = camH;
    const N = this.n * this.n;
    this.occ = new Int8Array(N);        // >0 przeszkoda na wysokości robota, <0 widziana wolna podłoga, 0 nieznane
    this.hi = new Float32Array(N);      // najwyższy i najniższy widziany punkt (m nad podłogą)
    this.lo = new Float32Array(N).fill(9);
    this.seen = new Uint8Array(N);      // w ilu klatkach coś tu było (pojedyncza klatka to za mało, żeby uznać to za zasłonę)
    this.over = new Uint8Array(N);      // coś nad głową robota (blat, siedzisko krzesła), pod spodem da się przejechać
    this.bare = new Uint8Array(N);      // ile razy z 1–2 m widać było, że nic tu nie wisi (przeciwwaga dla over, używana dopiero przy wąskich przejazdach)
    this.maybe = new Uint8Array(N);     // chyba coś tu wisi (blat widziany z daleka, bez nóg): przejazd tylko w ostateczności, ale to nie zasłona
    this.solid = new Uint8Array(N);     // tuż za widzianą powierzchnią: pewnie środek mebla / ściany, dopóki nie zobaczę inaczej
    this.near = new Uint8Array(N).fill(250);   // z jak bliska (w 2 cm) widziano tu przeszkodę: daleki pomiar bywa błędny o pół metra
    this.hard = new Uint8Array(N);      // tu robot już o coś uderzył (szyba, lustro, cienka noga): zostaje na stałe
    this.exposed = new Uint8Array(N);   // tu już sprawdzałem – widać mnie
    this.labels = [];                   // nazwy mebli z detekcji: { x, z, pl }
    this.frames = 0;
  }
  cell(x, z) { const i = Math.floor((x - this.origin) / this.res), j = Math.floor((z - this.origin) / this.res); return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i; }

  /* pts: Float32Array trójek (w prawo, w przód, wysokość nad podłogą) względem robota; (rx, rz) robot, yaw° w lewo, hfov° */
  integrate(pts, rx, rz, yaw, hfov, { seeker = null, people = [], weak = [] } = {}) {   // people: [{ az, half }] – kierunki ludzi i kota w kadrze (°): nie wpisujemy ich na mapę jako mebli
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
      let a = acc.get(c); if (!a) acc.set(c, (a = { low: 0, over: 0, hi: 0, lo: 9, d }));
      if (h < this.pass) a.low++; else a.over++;
      if (h > a.hi) a.hi = h; if (h < a.lo) a.lo = h;
    }
    const wk = new Map(); for (let k = 0; k < weak.length; k += 2) { const X = weak[k], F = weak[k + 1]; if (people.length) { const az = Math.atan2(X, F) / DEG; if (people.some((p) => Math.abs(az - p.az) < p.half + 4)) continue; } const c = this.cell(rx + fx * F + sx * X, rz + fz * F + sz * X); if (c >= 0) wk.set(c, (wk.get(c) || 0) + 1); }
    for (const [c, q] of wk) if (q >= 2 && this.maybe[c] < 200) this.maybe[c] += 10;
    // wolna podłoga wzdłuż promieni – do pierwszej przeszkody albo najdalszej widzianej podłogi
    const free = new Set();
    for (let b = 0; b < B; b++) {
      const L = low[b].sort((p, q) => p - q), hit = L.length >= 3 ? L[2] : Infinity;
      const end = Math.min(hit - 0.1, Math.max(floor[b], Number.isFinite(hit) ? hit - 0.1 : 0)), a = ((b + 0.5) / B * 2 - 1) * half;
      const dx = fx * Math.cos(a) + sx * Math.sin(a), dz = fz * Math.cos(a) + sz * Math.sin(a);
      for (let s = 0.1; s < end; s += this.res * 0.8) { const c = this.cell(rx + dx * s, rz + dz * s); if (c < 0 || free.has(c)) continue; free.add(c); const a = acc.get(c); if (a && a.low >= 2) continue;   // cienka noga: promień tuż obok niej nie może jej wymazać
        if (this.wide && s > 1 && s < 2.1 && this.over[c] && !(a && a.over)) this.bare[c] = Math.min(200, this.bare[c] + 4);   // z tej odległości widać też wysokość do metra: skoro nic tam nie wisi, wcześniejszy wpis był błędem pomiaru
        if (this.occ[c] > -60) this.occ[c] -= s < 1.1 ? 12 : 8;   // z bliska pomiar jest pewniejszy: szybciej czyści rozmazane krawędzie
        if (this.occ[c] < -20 && this.seen[c] && this.lo[c] < this.pass) { this.seen[c] = 0; this.hi[c] = 0; this.lo[c] = 9; this.over[c] = 0; this.near[c] = 250; } }   // widać tu podłogę, więc nic tu nie stoi (ściana zmierzona wcześniej z daleka, za blisko)
      if (Number.isFinite(hit)) for (let s = hit + 0.05; s < hit + 0.45; s += this.res * 0.8) { const c = this.cell(rx + dx * s, rz + dz * s); if (c >= 0) this.solid[c] = 1; }
    }
    for (const [c, a] of acc) {
      if (a.low >= 2) this.occ[c] = Math.min(80, Math.max(this.occ[c], -20) + 30);
      if (a.over >= 2 && this.over[c] < 200) this.over[c] += 10; else if (a.over >= 2) this.bare[c] = Math.max(0, this.bare[c] - 10);
      if (a.low + a.over >= 2) { const q = Math.round(a.d * 50); if (q < this.near[c]) this.near[c] = q; if (this.seen[c] < 200) this.seen[c]++; this.hi[c] = Math.max(this.hi[c] * 0.97, a.hi); this.lo[c] = Math.min(this.lo[c], a.lo); }
    }
    this.markFree(rx, rz, 0.12); this.frames++;
  }
  // O ile robot jest dalej / bliżej, niż myśli (m wzdłuż kierunku jazdy): przesuwam nowy skan po mapie i szukam najlepszego dopasowania.
  // Zwraca przesunięcie albo null, gdy nie widać nic charakterystycznego (np. sama długa ściana z boku).
  align(pts, rx, rz, yaw, { max = 0.3 } = {}) {
    const y = yaw * DEG, fx = -Math.sin(y), fz = -Math.cos(y), sx = Math.cos(y), sz = -Math.sin(y), cells = new Map();
    for (let k = 0; k < pts.length; k += 3) {   // rzut z góry: jeden punkt na komórkę 5 cm, tylko rzeczy ponad podłogą
      const X = pts[k], F = pts[k + 1], h = pts[k + 2], d = Math.hypot(X, F); if (d < 0.25 || d > 1.45 || h < 0.08 || h > 1.6) continue;   // dalej pomiar z kamery przy podłodze jest za mało dokładny
      const wx = rx + fx * F + sx * X, wz = rz + fz * F + sz * X, id = Math.round(wx * 20) * 4096 + Math.round(wz * 20), c = cells.get(id); if (c) c[2]++; else cells.set(id, [wx, wz, 1]);
    }
    const P = [...cells.values()].filter((c) => c[2] >= 2); if (P.length < 25) return null;
    const n = this.n, val = (x, z) => { const c = this.cell(x, z); if (c < 0) return 0; if (this.near[c] > 80) return this.near[c] === 250 && this.occ[c] < -20 ? -0.4 : 0; if (this.seen[c] >= 3) return 1; return this.seen[c + 1] >= 3 || this.seen[c - 1] >= 3 || this.seen[c + n] >= 3 || this.seen[c - n] >= 3 ? 0.4 : this.occ[c] < -20 ? -0.4 : 0; };
    const sc = []; for (let s = -max; s <= max + 1e-6; s += 0.05) { let q = 0; for (const [x, z] of P) q += val(x + fx * s, z + fz * s); sc.push([s, q / P.length]); }
    const zero = sc.find((a) => Math.abs(a[0]) < 1e-6)[1], b = sc.reduce((p, q) => (q[1] - Math.abs(q[0]) * 0.1 > p[1] - Math.abs(p[0]) * 0.1 ? q : p));
    const far = Math.max(...sc.filter((a) => Math.abs(a[0] - b[0]) > 0.12).map((a) => a[1]));
    return b[1] > 0.35 && b[1] - far > 0.12 ? (b[1] - zero > 0.03 ? b[0] : 0) : null;
  }
  markFree(x, z, r) { for (let dz = -r; dz <= r; dz += this.res) for (let dx = -r; dx <= r; dx += this.res) if (dx * dx + dz * dz <= r * r) { const c = this.cell(x + dx, z + dz); if (c >= 0) this.occ[c] = Math.min(this.occ[c], -40); } }
  // robot zatrzymał się przed czymś, czego mapa nie zna: dopisz przeszkodę przed nim
  stamp(x, z, yaw, d, hard = 0) { const y = yaw * DEG, w = hard || 0.12; for (let o = -w; o <= w + 0.001; o += 0.04) { const c = this.cell(x - Math.sin(y) * d + Math.cos(y) * o, z - Math.cos(y) * d - Math.sin(y) * o); if (c >= 0) { this.occ[c] = 100; if (hard) this.hard[c] = 1; } } }
  markExposed(x, z, r = 0.13) { for (let dz = -r; dz <= r; dz += this.res) for (let dx = -r; dx <= r; dx += this.res) if (dx * dx + dz * dz <= r * r) { const c = this.cell(x + dx, z + dz); if (c >= 0) this.exposed[c] = 1; } }

  // czy linia od oczu szukającego (S, wys. eye) do czubka robota w (x, z) coś przecina; zwraca pierwszą zasłonę od strony robota
  blockedLine(x, z, S, eye) {
    const dx = S.x - x, dz = S.z - z, L = Math.hypot(dx, dz), n = this.n;
    for (let s = 0.12; s < L - 0.6; s += this.res) {   // 0,6 m przy szukającym pomijamy: to on sam
      const t = s / L, h = this.robotH + (eye - this.robotH) * t, c = this.cell(x + dx * t, z + dz * t); if (c < 0) continue;
      for (const k of [c, c + 1, c - 1, c + n, c - n]) if (this.seen[k] >= 2 && this.hi[k] >= h - 0.02 && this.lo[k] <= h + 0.08 && (this.occ[k] > -30 || (this.over[k] >= 30 && this.lo[k] >= this.pass))) return { x: x + dx * t, z: z + dz * t, hi: this.hi[k] };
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

  // czy trasa przez pierwsze len metrów biegnie po podłodze, którą już widać
  seenPath(path, len = 0.7) { let d = 0; for (let i = 1; i < path.length && d < len; i++) { d += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z); if (d < 0.15) continue; const c = this.cell(path[i].x, path[i].z); if (c < 0 || this.occ[c] >= -5) return false; } return d > 0.3; }
  // „tędy nie”: zakaz wjazdu w koło (x, z, r) do chwili until. Zwykłe przeszkody na mapie potrafi skasować następny pomiar, który ich nie widzi; zakazu nie.
  // Druga nieudana próba obok poszerza zakaz.
  ban(x, z, r, until, man = false) { const o = this.bans.find((q) => q.man === man && Math.hypot(q.x - x, q.z - z) < (man ? 0.3 : 0.28)); if (o) { o.n++; o.until = Math.max(o.until, until); if (!man) { o.x = (o.x + x) / 2; o.z = (o.z + z) / 2; o.r = Math.min(0.34, o.r + 0.08); } else { o.x = x; o.z = z; o.r = r; } return o; } const q = { x, z, r, until, man, n: 1 }; this.bans.push(q); return q; }
  banned(x, z, pad = 0) { return this.bans.some((q) => Math.hypot(q.x - x, q.z - z) < q.r + pad); }
  isUnder(x, z) { const c = this.cell(x, z); if (c < 0) return false; let n = 0; for (const k of [c, c + 1, c - 1, c + this.n, c - this.n]) if (this.over[k] > 10 && this.hi[k] < 1.2) n++; return n >= 3; }

  // najkrótsze drogi z R do wszystkiego w oknie 7,5 × 7,5 m; radius: pół szerokości robota + zapas; S: szukający (omijać) albo null;
  // under = false: krzesła i stoły omija w całości (nóg kamera prawie nie widzi, blat i siedzisko – tak)
  reach(R, S, { radius = 0.12, under: goUnder = true, trust = 0, gates = null } = {}) {   // trust (m): przeszkody widziane tylko z dalej niż tyle to „może” – wolno podjechać i sprawdzić
    const n = this.n, r = this.res, W = Math.min(n, 150), ci = (v) => Math.floor((v - this.origin) / r), ctr = (i) => this.origin + (i + 0.5) * r;
    const ri = ci(R.x), rj = ci(R.z); if (ri < 2 || rj < 2 || ri >= n - 2 || rj >= n - 2) return null;
    const i0 = Math.max(0, Math.min(n - W, ri - (W >> 1))), j0 = Math.max(0, Math.min(n - W, rj - (W >> 1)));   // okno 7,5 × 7,5 m wokół robota
    const K = 6, dist = new Float32Array(W * W).fill(K), soft = new Uint8Array(W * W), g2 = (i, j) => (j + j0) * n + i + i0;
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
      const c = g2(i, j), v = this.occ[c], hang = this.over[c] > 10, tall = hang && this.hi[c] > 1.2 && this.lo[c] < 0.6;   // tall: ściana / szafa widziana tylko wyżej
      const table = hang && this.hi[c] < 1.2 && this.lo[c] < 1.0 && (!this.snug || (this.lo[c] > this.robotH * 0.9 && this.over[c] - this.bare[c] > 10));   // wisi nad podłogą (blat, siedzisko); mebel stojący na podłodze to zwykła przeszkoda, bez dodatkowego zapasu (tak dokładnie patrzymy dopiero, gdy szerokie drogi się skończyły)
      if (!goUnder && (table || this.maybe[c] > 15)) for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) { const x = i + a, y = j + b, d2 = a * a + b * b; if (d2 > 16 || x < 0 || y < 0 || x >= W || y >= W) continue; const v = Math.abs(a) <= 2 && Math.abs(b) <= 2 ? 1 : d2 <= 10 ? 2 : 3; if (!soft[y * W + x] || v < soft[y * W + x]) soft[y * W + x] = v; }   // 1: pod blatem i przy nim, 2–3: zapas, bo cienkich nóg w rogach często nie widać
      if (!this.hard[c] && (!(v > 35 || tall) || (trust && this.near[c] > trust * 50))) continue;
      for (let b = -K; b <= K; b++) for (let a = -K; a <= K; a++) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= W || y >= W) continue; const d = Math.sqrt(a * a + b * b); if (d < dist[y * W + x]) dist[y * W + x] = d; }
    }
    for (const q of this.bans) { const R0 = q.r / r, L = Math.ceil(R0 + K), i = ci(q.x) - i0, j = ci(q.z) - j0; for (let b = -L; b <= L; b++) for (let a = -L; a <= L; a++) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= W || y >= W) continue; const d = Math.max(0, Math.sqrt(a * a + b * b) - R0); if (d < dist[y * W + x]) dist[y * W + x] = d; } }   // „tędy nie”: miejsca, gdzie robot już próbował i nie przejechał
    const rc = radius / r, si = ri - i0, sj = rj - j0, s = sj * W + si, shut = gates && gates.length ? new Uint8Array(W * W) : null;
    if (shut) for (const d of gates) for (let o = -d.w / 2 - 0.1; o <= d.w / 2 + 0.1; o += r / 2) for (const e of [-0.05, 0, 0.05]) { const i = ci(d.x + d.nz * o + d.nx * e) - i0, j = ci(d.z - d.nx * o + d.nz * e) - j0; if (i >= 0 && j >= 0 && i < W && j < W && Math.abs(i - si) + Math.abs(j - sj) > 3) shut[j * W + i] = 1; }   // gates: przez te drzwi nie wyjeżdżaj
    // najkrótsze drogi (Dijkstra): środkiem przejść, po nieznanym drożej i najwyżej 0,8 m w głąb, z dala od szukającego
    const g = new Float32Array(W * W).fill(Infinity), from = new Int32Array(W * W).fill(-1), unk = new Uint8Array(W * W), done = new Uint8Array(W * W), heap = new MinHeap();
    g[s] = 0; heap.push(s, 0);
    while (heap.size) {
      const k = heap.pop(); if (done[k]) continue; done[k] = 1; if (g[k] > 9) break;
      const x = k % W, y = (k - x) / W, sk = S ? Math.hypot(ctr(x + i0) - S.x, ctr(y + j0) - S.z) : 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        if (!a && !b) continue; const i = x + a, j = y + b; if (i < 1 || j < 1 || i >= W - 1 || j >= W - 1) continue;
        const m = j * W + i; if (done[m] || (shut && shut[m])) continue;
        const nearR = Math.abs(i - si) <= 2 && Math.abs(j - sj) <= 2; if (dist[m] < rc && !(nearR && dist[m] > 0.5) && !(dist[m] > dist[k] && dist[k] < rc)) continue;   // ze ścisku wolno tylko wyjeżdżać
        const c = g2(i, j), known = this.occ[c] < -5, u = known ? 0 : unk[k] + 1; if (!known && ((this.solid[c] && !trust) || u > 16)) continue;
        const sd = S ? Math.hypot(ctr(i + i0) - S.x, ctr(j + j0) - S.z) : 9; if (sd < 0.45 && sd < sk) continue;   // nie przejeżdżaj szukającemu po nogach
        const w = g[k] + Math.hypot(a, b) * r * (known ? 1 : 1.8) * (1 + 2.5 * Math.max(0, 1 - (dist[m] - rc) / 2.5)) * ((this.wide && !this.snug) || soft[m] < 2 ? SOFT[soft[m]] : 1) * (sd < 1.1 ? 2.5 : 1);
        if (w < g[m]) { g[m] = w; from[m] = k; unk[m] = u; heap.push(m, w); }
      }
    }
    return { g, from, unk, dist, soft, W, i0, j0, K };
  }
  pathTo(q, k) { const p = []; for (; k !== -1; k = q.from[k]) p.push({ x: this.origin + ((k % q.W) + q.i0 + 0.5) * this.res, z: this.origin + (Math.floor(k / q.W) + q.j0 + 0.5) * this.res }); return p.reverse(); }

  /* Najlepsze miejsce do schowania. Zwraca { x, z, hidden 0…1, under, score, path, len } albo null. */
  best(R, S, { eye = 1.55, radius = 0.12, keep = null, stay = 0.12, only = null, under: goUnder = true } = {}) {
    const q = this.reach(R, S, { radius, under: goUnder }); if (!q) return null;
    const { g, unk, dist, soft, W, i0, j0, K } = q, n = this.n, r = this.res, ci = (v) => Math.floor((v - this.origin) / r), ctr = (i) => this.origin + (i + 0.5) * r, g2 = (i, j) => (j + j0) * n + i + i0;
    let best = null; const ki = keep ? ci(keep.x) - i0 : -99, kj = keep ? ci(keep.z) - j0 : -99;
    for (let j = 2; j < W - 2; j += 2) for (let i = 2; i < W - 2; i += 2) {
      const k = j * W + i, c = g2(i, j); if (!(g[k] < 7) || this.exposed[c]) continue;
      const x = ctr(i + i0), z = ctr(j + j0), ds = Math.hypot(x - S.x, z - S.z); if (ds < 0.8) continue;
      let ov = 0; if (goUnder) for (let b = -2; b <= 2; b += 2) for (let a = -2; a <= 2; a += 2) { const e = g2(i + a, j + b); if (this.over[e] > 10 && this.hi[e] < 1.2) ov++; }
      const under = ov >= 5 && this.occ[c] < -5; if (only && (only === "under") !== under) continue; if (!goUnder && soft[k] === 1) continue;
      const up = (under ? 0.3 : 0) + (dist[k] < K ? 0.08 : 0) + 0.03 * Math.min(ds, 4) - 0.07 * Math.min(g[k], 5) - (unk[k] ? 0.1 + 0.01 * unk[k] : 0) + (Math.abs(i - ki) <= 2 && Math.abs(j - kj) <= 2 ? stay : 0);
      if (best && 1 + up <= best.score) continue;   // nawet w pełni schowany nie byłby lepszy
      const hidden = this.hiddenFrac(x, z, S, eye), score = hidden + up;
      if (!best || score > best.score) best = { x, z, hidden, under, score, k, len: g[k], unknown: !!unk[k] };
    }
    if (!best) return null;
    best.path = this.pathTo(q, best.k); delete best.k; return best;
  }

  /* Dokąd jechać, żeby zobaczyć coś nowego: wolne miejsce na granicy nieznanego (np. próg drugiego pokoju), z dala od miejsc, gdzie już się rozglądałem. */
  frontier(R, { visited = [], radius = 0.12, under = true, yaw = 0, keep = null, sure = 0, trust = 0, gates = null } = {}) {   // sure (m): przeszkody widziane tylko z dalej niż tyle też są „nieznane” (np. otwarte drzwi, które z 3 m wyglądały na ścianę)
    const q = this.reach(R, null, { radius, under, trust, gates }); if (!q) return null;
    const { g, unk, soft, W, i0, j0 } = q, n = this.n, y = yaw * DEG; let best = null;
    for (let j = 6; j < W - 6; j += 2) for (let i = 6; i < W - 6; i += 2) {
      const k = j * W + i, c = (j + j0) * n + i + i0; if (!(g[k] < 8) || g[k] < 0.35 || unk[k] || soft[k] === 1 || (this.wide && !this.snug && soft[k]) || this.occ[c] > -5) continue;
      let u = 0; for (let b = -6; b <= 6; b += 2) for (let a = -6; a <= 6; a += 2) { const e = c + b * n + a; if (!this.occ[e] && !this.solid[e] && this.over[e] <= 10) u++; else if (sure && !this.snug && this.occ[e] > 20 && this.near[e] > sure * 50) u += 2; }   // ile nieznanego wokół (49 próbek w 60 × 60 cm)
      if (u < (trust ? 14 : this.snug ? 12 : 9)) continue;   // przeciskać się warto tylko tam, gdzie naprawdę jest kawałek nieznanego, nie do pustych rogów
      const x = this.origin + (i + i0 + 0.5) * this.res, z = this.origin + (j + j0 + 0.5) * this.res;
      let vd = 9; for (const v of visited) vd = Math.min(vd, Math.hypot(v.x - x, v.z - z)); if (vd < (this.snug ? 0.6 : 0.8)) continue;
      const d = Math.hypot(x - R.x, z - R.z) || 1, ahead = (-(x - R.x) * Math.sin(y) - (z - R.z) * Math.cos(y)) / d;
      const score = Math.min(1, u / 24) + 0.2 * Math.min(vd, 4) - 0.1 * g[k] + 0.12 * ahead + (keep && Math.hypot(keep.x - x, keep.z - z) < 0.35 ? 0.25 : 0);
      if (!best || score > best.score) best = { x, z, score, k, len: g[k], hidden: 0 };
    }
    if (!best) return null;
    best.path = this.pathTo(q, best.k); delete best.k; return best;
  }
  // czy robot przejedzie prosto z R do P (pas o szerokości robota, bez ostatnich 0,5 m – tam stoi cel)
  straightClear(R, P, radius = 0.12) {
    const L = Math.hypot(P.x - R.x, P.z - R.z), ux = (P.x - R.x) / (L || 1), uz = (P.z - R.z) / (L || 1);
    for (let s = 0.12; s < L - 0.5; s += this.res) for (let o = -radius; o <= radius + 1e-6; o += radius / 2) { const c = this.cell(R.x + ux * s - uz * o, R.z + uz * s + ux * o); if (c >= 0 && (this.occ[c] > 35 || this.hard[c])) return false; }
    return true;
  }
  // trasa do osiągalnego miejsca najbliżej P (najwyżej 1 m od niego) albo null
  route(R, P, { radius = 0.12, under = true } = {}) {
    const q = this.reach(R, null, { radius, under }); if (!q) return null; let b = null;
    for (let j = 1; j < q.W - 1; j++) for (let i = 1; i < q.W - 1; i++) { const k = j * q.W + i; if (!(q.g[k] < 9)) continue; const x = this.origin + (i + q.i0 + 0.5) * this.res, z = this.origin + (j + q.j0 + 0.5) * this.res, d = Math.hypot(x - P.x, z - P.z); if (d < 1 && (!b || d + 0.05 * q.g[k] < b.v)) b = { v: d + 0.05 * q.g[k], x, z, k }; }
    return b ? { x: b.x, z: b.z, path: this.pathTo(q, b.k) } : null;
  }
  // odległość środka robota od najbliższej przeszkody na mapie (m, najwyżej max)
  clearance(x, z, max = 0.35) { let b = max; for (let dz = -max; dz <= max; dz += this.res) for (let dx = -max; dx <= max; dx += this.res) { const d = Math.hypot(dx, dz); if (d < b) { const c = this.cell(x + dx, z + dz); if (c >= 0 && this.occ[c] > 35) b = d; } } return b; }
  // ile wolnego (m) według mapy na wprost punktu (x, z) w pasie ±half; Infinity, gdy mapa nic tam nie zna
  ahead(x, z, yaw, half = 0.085, max = 0.8) { const y = yaw * DEG; for (let s = 0.03; s < max; s += 0.04) for (let o = -half; o <= half + 1e-6; o += half / 2) { const c = this.cell(x - Math.sin(y) * s + Math.cos(y) * o, z - Math.cos(y) * s - Math.sin(y) * o); if (c >= 0 && (this.occ[c] > 35 || this.hard[c])) return s; } return Infinity; }
  // robot zakleszczony w swojej mapie: wokół niego zapomnij niepewne przeszkody (zobaczy je na nowo)
  soften(x, z, r = 0.6) { for (let dz = -r; dz <= r; dz += this.res) for (let dx = -r; dx <= r; dx += this.res) if (dx * dx + dz * dz <= r * r) { const c = this.cell(x + dx, z + dz); if (c >= 0 && this.occ[c] > 0) this.occ[c] = 0; if (c >= 0) this.solid[c] = 0; } }
  // trasa w stronę dalekiego P: do osiągalnego miejsca, z którego jest do P najbliżej (okno 7,5 m; przy powrocie na start powtarzane)
  toward(R, P, { radius = 0.12, under = true } = {}) {
    const q = this.reach(R, null, { radius, under }); if (!q) return null; const d0 = Math.hypot(P.x - R.x, P.z - R.z); let b = null;
    for (let j = 1; j < q.W - 1; j++) for (let i = 1; i < q.W - 1; i++) { const k = j * q.W + i; if (!(q.g[k] < 9) || q.g[k] < 0.2) continue; const x = this.origin + (i + q.i0 + 0.5) * this.res, z = this.origin + (j + q.j0 + 0.5) * this.res, d = Math.hypot(x - P.x, z - P.z), v = d + 0.15 * q.g[k]; if (!b || v < b.v) b = { v, d, x, z, k }; }
    return b && (b.d < d0 - 0.15 || b.d < 0.25) ? { x: b.x, z: b.z, path: this.pathTo(q, b.k) } : null;
  }
  // Przejścia między pokojami: wolne miejsce o szerokości drzwi, po obu bokach coś wysokiego (ściana, futryna), a przed albo za nim robi się szeroko.
  doors({ minW = 0.55, maxW = 1.15 } = {}) {
    const n = this.n, r = this.res, tall = (x, z) => { const c = this.cell(x, z); if (c < 0) return false; for (const k of [c, c + 1, c - 1, c + n, c - n]) if (this.occ[k] > 35 && this.hi[k] > 0.85 && this.near[k] <= 115) return true; return false; }, occ = (x, z) => { const c = this.cell(x, z); return c < 0 || this.occ[c] > 35; };
    const side = (x, z, dx, dz, max) => { for (let s = r; s <= max; s += r) if (tall(x + dx * s, z + dz * s)) return s; return Infinity; }, L = [], M = maxW * 0.62, ax = this.axis();
    for (let j = 6; j < n - 6; j++) for (let i = 6 + (j & 1); i < n - 6; i += 2) {
      if (!(this.occ[j * n + i] < -5)) continue; const x = this.origin + (i + 0.5) * r, z = this.origin + (j + 0.5) * r; let b = null;
      for (const a of ax == null ? [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165] : [ax, ax + 8, ax - 8, ax + 90, ax + 98, ax + 82]) { const lx = Math.cos(a * DEG), lz = Math.sin(a * DEG), p = side(x, z, lx, lz, M); if (p > M) continue; const q = side(x, z, -lx, -lz, M); if (q > M || Math.abs(p - q) > 2.5 * r) continue; const w = p + q; if (w >= minW && w <= maxW && (!b || w < b.w)) b = { x, z, w, nx: -lz, nz: lx, lx, lz }; }
      if (!b) continue; let ok = true, wide = 0, seen = 0;
      for (let s = -0.55; ok && s <= 0.56; s += r) for (const o of [-0.1, 0, 0.1]) if (occ(x + b.nx * s + b.lx * o, z + b.nz * s + b.lz * o)) { ok = false; break; }
      if (!ok) continue;
      { const run = (sg) => { let c = 0; for (let e = 1; e <= 6; e++) if (tall(x + b.lx * sg * (b.w / 2 + e * r), z + b.lz * sg * (b.w / 2 + e * r))) c++; return c; }, p = run(1), q = run(-1); if (Math.max(p, q) < 5 || Math.min(p, q) < 2) continue; }   // przerwa w ścianie, a nie szpara między rogami mebli
      for (const sg of [-1, 1]) { const px = x + b.nx * 0.5 * sg, pz = z + b.nz * 0.5 * sg, c = this.cell(px, pz); if (c >= 0 && this.occ[c] < -5) seen++; if (side(px, pz, b.lx, b.lz, 1) + side(px, pz, -b.lx, -b.lz, 1) > b.w + 0.3) wide++; }
      if (wide && seen) L.push({ x: b.x, z: b.z, nx: b.nx, nz: b.nz, w: b.w, v: b.w - 0.15 * wide });
    }
    L.sort((a, b) => a.v - b.v); const out = []; for (const d of L) if (!out.some((o) => Math.hypot(o.x - d.x, o.z - d.z) < 0.6)) out.push(d); return out.slice(0, 8);
  }
  // kierunek ścian (0…89°): przy nim wysokie rzeczy układają się w najdłuższe proste linie; null = za mało widać
  axis() {
    const P = []; for (let j = 0; j < this.n; j++) for (let i = 0; i < this.n; i++) { const c = j * this.n + i; if (this.occ[c] > 35 && this.hi[c] > 0.85 && this.near[c] <= 115) P.push(i, j); } if (P.length < 120) return null;
    let best = null; const B = new Int32Array(this.n * 3); for (let a = 0; a < 90; a += 3) { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); let v = 0; for (const [p, q] of [[c, s], [-s, c]]) { B.fill(0); for (let k = 0; k < P.length; k += 2) B[Math.round(P[k] * p + P[k + 1] * q) + this.n]++; for (const x of B) v += x * x; } if (!best || v > best.v) best = { a, v }; }
    return best.a;
  }
  // Czy przejście d naprawdę oddziela miejsce P od reszty: zamyka je w myślach i sprawdza, czy z P da się dojechać do A inną drogą.
  // Zwraca m² podłogi po stronie P (tylko widzianej), a 0, gdy jest objazd – czyli to nie drzwi, tylko szpara między meblami.
  beyond(d, P, A) {
    const n = this.n, bad = new Uint8Array(n * n), seen = new Uint8Array(n * n), r = this.res; for (let j = 2; j < n - 2; j++) for (let i = 2; i < n - 2; i++) { const c = j * n + i; if (this.occ[c] > 35) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) if (x * x + y * y < 6) bad[c + y * n + x] = 1; }   // szpary węższe niż robot (dziurki w ścianie na mapie) to nie objazd
    for (let o = -d.w / 2 - 0.15; o <= d.w / 2 + 0.15; o += r / 2) for (const e of [-0.05, 0, 0.05]) { const c = this.cell(d.x + d.nz * o + d.nx * e, d.z - d.nx * o + d.nz * e); if (c >= 0) bad[c] = 1; }
    const s = this.cell(P.x, P.z), a = this.cell(A.x, A.z); if (s < 0) return 0; const Q = [s], sa = new Set(); seen[s] = 1; let area = 0; for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) { bad[s + y * n + x] = bad[s + y * n + x] && this.occ[s + y * n + x] > 35 ? 1 : 0; sa.add(a + y * n + x); }
    while (Q.length) { const c = Q.pop(); if (sa.has(c)) return 0; if (this.occ[c] < -5) area++; for (const k of [c + 1, c - 1, c + n, c - n]) if (k > 0 && k < n * n && !seen[k] && !bad[k] && this.occ[k] < -5) { seen[k] = 1; Q.push(k); } }
    return area * r * r;
  }
  passable(d) { for (let s = -0.3; s <= 0.31; s += this.res) { const c = this.cell(d.x + d.nx * s, d.z + d.nz * s); if (c < 0 || this.occ[c] > 35 || this.hard[c]) return false; } return true; }
  // czy w kierunku dir (° jak yaw) jest jeszcze coś nieznanego przed pierwszą przeszkodą, do max metrów
  unseen(x, z, dir, max = 1.7) {
    let rays = 0; for (const o of [-20, -10, 0, 10, 20]) { const a = (dir + o) * DEG, dx = -Math.sin(a), dz = -Math.cos(a); let u = 0; for (let s = 0.25; s < max; s += this.res) { const c = this.cell(x + dx * s, z + dz * s); if (c < 0 || this.occ[c] > 35 || this.solid[c] && this.occ[c] >= -5) break; if (this.occ[c] >= -5) u++; } if (u >= 5) rays++; }
    return rays >= 2;
  }
  freeArea() { let n = 0; for (const v of this.occ) if (v < -5) n++; return n * this.res * this.res; }   // m² widzianej wolnej podłogi
  // zapomnij większość mapy (po dłuższej jeździe odometria i tak się rozjeżdża)
  forget() { for (const a of [this.occ, this.over, this.solid, this.seen, this.hi, this.exposed, this.hard]) a.fill(0); this.lo.fill(9); this.near.fill(250); this.labels = []; this.bans = []; }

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
  draw(ctx, W, H, R, yaw, { seeker = null, spot = null, span = 5, doors = null } = {}) {
    ctx.fillStyle = "#050607"; ctx.fillRect(0, 0, W, H); const s = H / span, X = (x) => W / 2 + (x - R.x) * s, Y = (z) => H / 2 + (z - R.z) * s, p = this.res * s + 0.6;
    for (let j = 0; j < this.n; j++) { const z = this.origin + j * this.res, yy = Y(z); if (yy < -p || yy > H) continue;
      for (let i = 0; i < this.n; i++) { const c = j * this.n + i, v = this.occ[c], o = this.over[c] > 10; if (!v && !o) continue; const xx = X(this.origin + i * this.res); if (xx < -p || xx > W) continue;
        ctx.fillStyle = v > 35 ? "#e6e9ee" : o ? "#4da3ff" : v < 0 ? "#1b3a2a" : "#555"; ctx.fillRect(xx, yy, p, p); } }
    if (spot) { ctx.strokeStyle = "#ffb020"; ctx.lineWidth = 2; ctx.beginPath(); (spot.path || []).forEach((q, i) => (i ? ctx.lineTo(X(q.x), Y(q.z)) : ctx.moveTo(X(q.x), Y(q.z)))); ctx.stroke(); ctx.fillStyle = "#ffb020"; ctx.beginPath(); ctx.arc(X(spot.x), Y(spot.z), 6, 0, 7); ctx.fill(); }
    for (const q of this.bans) { ctx.strokeStyle = q.man ? "#ffb347" : "#ff5c5c"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(X(q.x), Y(q.z), q.r * s, 0, 7); ctx.stroke(); }   // „tędy nie”
    for (const d of doors || []) { ctx.strokeStyle = d.bad ? "#8a5a5a" : "#ff9ff3"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(X(d.x + d.nz * d.w / 2), Y(d.z - d.nx * d.w / 2)); ctx.lineTo(X(d.x - d.nz * d.w / 2), Y(d.z + d.nx * d.w / 2)); ctx.stroke(); }   // przejścia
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
// Wolny kierunek w pasie o szerokości robota: szuka obrotu a (° w lewo) najbliżej want, przy którym przed robotem jest co najmniej need metrów.
// pts względem kamery; camF: kamera tyle przed osią kół (obrót jest wokół osi). Zwraca { a, free } albo null.
export function gapAim(pts, { want = 0, half = 0.1, pass = 0.23, camF = 0, need = 0.6, max = 30 } = {}) {
  const P = []; for (let k = 0; k < pts.length; k += 3) { const F = pts[k + 1], h = pts[k + 2]; if (F < 1.3 && Math.abs(pts[k]) < 0.8 && h > Math.max(0.05, 0.07 * F) && h < pass) P.push(pts[k], F + camF); }
  let best = null;
  for (let a = -max; a <= max; a += 3) {
    const c = Math.cos(a * DEG), s = Math.sin(a * DEG), L = [9, 9, 9]; let edge = 0.3;   // trzy najbliższe punkty w pasie; edge: ile miejsca z boku
    for (let k = 0; k < P.length; k += 2) { const x = P[k] * c + P[k + 1] * s, f = P[k + 1] * c - P[k] * s; if (f < 0.05 || f > need + camF) continue; const ax = Math.abs(x); if (ax < half) { if (f < L[2]) { L[2] = f; L.sort((p, q) => p - q); } } else if (ax - half < edge) edge = ax - half; }
    const free = L[2] - camF; if (free < need) continue; const v = Math.abs(a - want) - 60 * Math.min(edge, 0.1); if (!best || v < best.v) best = { a, free, v };
  }
  return best;
}
export function corridorFront(pts, half = 0.12, pass = 0.23) {
  const L = []; for (let k = 0; k < pts.length; k += 3) { const F = pts[k + 1], h = pts[k + 2]; if (F < 1.5 && Math.abs(pts[k]) < half && h > Math.max(0.05, 0.07 * F) && h < pass) L.push(F); }
  return L.length < 3 ? Infinity : L.sort((a, b) => a - b)[2];
}
