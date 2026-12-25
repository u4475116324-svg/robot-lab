// „Silniki pracują, a robot stoi”: wykrywanie zablokowania bez czujników kolizji.
//  obrót w miejscu – żyroskop: koła mają kręcić robotem, a kąt się nie zmienia,
//  jazda – obraz: porównuję małą klatkę (48×64) z klatką sprzed ok. 1 s; gdy robot jedzie, krawędzie w obrazie się przesuwają
//  (w trybie z mapą zamiast obrazu: przesunięcie z ARCore).

// O ile (w pikselach małego obrazu) przesunęły się krawędzie: mediana |zmiana jasności| / |gradient| po polach z wyraźną krawędzią.
// Mediana: ktoś przechodzący przez część kadru nie udaje jazdy. null = za mało krawędzi (ciemno, biała ściana) – nie wiadomo.
export function imageShift(a, b, w, h, minGrad = 8) {
  const all = []; for (let i = 0; i < a.length; i += 7) if (a[i] === a[i]) all.push(b[i] - a[i]);   // NaN = poza kadrem
  all.sort((p, q) => p - q);
  const bias = all[all.length >> 1], v = [];   // zmiana jasności całego obrazu (automatyczna ekspozycja) to nie ruch
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, g = Math.hypot(a[i + 1] - a[i - 1], a[i + w] - a[i - w]) / 2; if (!(g >= minGrad) || a[i] !== a[i]) continue;
    v.push(Math.abs(b[i] - a[i] - bias) / g);
  }
  return v.length < 50 ? null : v.sort((p, q) => p - q)[v.length >> 1];
}

// Obraz a widziany po obrocie robota o dyaw° w lewo (kamera pochylona o tilt°): zostaje tylko różnica z przesunięcia, nie z obrotu.
// Piksele spoza starego kadru = NaN.
export function rotateView(a, w, h, dyaw, tilt = 20, vfov = 65) {
  const D = Math.PI / 180, f = h / 2 / Math.tan(vfov * D / 2), c = Math.cos(tilt * D), s = Math.sin(tilt * D), cy = Math.cos(dyaw * D), sy = Math.sin(dyaw * D), out = new Float32Array(w * h).fill(NaN);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const X = (u + 0.5 - w / 2) / f, Y = (v + 0.5 - h / 2) / f, F = c + Y * s, U = s - Y * c;   // promień: w prawo, w przód, w górę
    const X0 = X * cy - F * sy, F0 = F * cy + X * sy, z = F0 * c + U * s, y = F0 * s - U * c; if (z < 0.1) continue;   // ten sam promień w starym ustawieniu
    const pu = (X0 / z) * f + w / 2 - 0.5, pv = (y / z) * f + h / 2 - 0.5, i = Math.floor(pu), j = Math.floor(pv); if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) continue;
    const du = pu - i, dv = pv - j, k = j * w + i; out[v * w + u] = (a[k] * (1 - du) + a[k + 1] * du) * (1 - dv) + (a[k + w] * (1 - du) + a[k + w + 1] * du) * dv;
  }
  return out;
}

export class StallGuard {
  constructor() { this.all = []; this.noise = 0.055; this.tilt = 20; this.vfov = 65; this.reset(); }
  reset() { this.kind = "stop"; this.since = 0; this.yaws = []; this.cmds = []; this.shift = null; this.low = 0; this.lowT = 0; this.frames = []; this.sure = 0; this.sureFrom = 0; this.sureT = 0; this.fast = 0; this.fastFrom = 0; this.fastT = 0; }
  // jaka część czasu od t0 to była jazda do przodu (nie obrót w miejscu)
  driving(t0, now) {
    let on = 0; const C = this.cmds; if (!C.length || C[0][0] > t0 + 60) return 0;
    for (let i = 0; i < C.length; i++) { const a = Math.max(t0, C[i][0]), b = i + 1 < C.length ? C[i + 1][0] : now; if (b > a && C[i][1]) on += b - a; }
    return on / Math.max(1, now - t0);
  }
  // nowa mała klatka (jasność 0–255), t: chwila zrobienia, yaw° w tej chwili
  frame(g, w, h, t, yaw = 0) {
    this.w = w; this.h = h; this.all.push({ t, g, yaw }); while (t - this.all[0].t > 5000) this.all.shift();
    this.frames.push({ t, g, yaw }); while (this.frames.length > 2 && t - this.frames[1].t >= 900) this.frames.shift();
    {   // szybkie sprawdzenie na 0,45 s: w dzienniku 25.12 w jeździe obraz zmieniał się o 0,8 i więcej, na postoju o 0,05
      let q = null; for (const f of this.frames) if (t - f.t >= 400 && t - f.t <= 700) { q = f; break; }
      const dq = q ? yaw - q.yaw : 99; if (!q || this.kind !== "drive" || !(this.power > 0.2) || this.driving(q.t - 100, t) < 0.95 || Math.abs(dq) > 6) this.fast = 0;
      else { const z = imageShift(Math.abs(dq) > 0.2 ? rotateView(q.g, w, h, dq, this.tilt, this.vfov) : q.g, g, w, h); if (z != null && z < Math.max(0.1, Math.min(0.15, this.noise * 2)) + (Math.abs(dq) > 0.2 ? 0.01 + 0.01 * Math.abs(dq) : 0)) { if (!this.fast) this.fastFrom = q.t; this.fast++; this.fastT = t; } else this.fast = 0; }
    }
    const o = this.frames[0]; if (t - o.t > 2000) this.frames.splice(0, this.frames.length - 1); if (t - o.t < 800 || t - o.t > 2000) return;
    const dy = yaw - o.yaw; if (Math.abs(dy) > 8) { this.shift = null; return; }   // duży obrót: nie porównuję
    const s = imageShift(Math.abs(dy) > 0.2 ? rotateView(o.g, w, h, dy, this.tilt, this.vfov) : o.g, g, w, h);
    this.shift = s == null ? null : { from: o.t, t, v: s }; if (s == null) return;
    if (this.kind === "stop") { if (this.since && o.t - this.since > 300) this.noise += 0.15 * (Math.min(s, 0.3) - this.noise); return; }   // robot stoi: mierz szum obrazu
    if (this.driving(o.t, t) < 0.7) return;
    if (s < this.threshold + (Math.abs(dy) > 0.2 ? 0.04 + 0.015 * Math.abs(dy) : 0)) { this.low++; this.lowT = t; } else this.low = 0;
    if (s < Math.max(0.11, Math.min(0.165, this.noise * 1.5)) + (Math.abs(dy) > 0.2 ? 0.02 + 0.012 * Math.abs(dy) : 0) && this.driving(o.t, t) > 0.9) { if (!this.sure) this.sureFrom = o.t; this.sure++; this.sureT = t; } else this.sure = 0;   // prawie ten sam obraz mimo jazdy: robot stoi od chwili sureFrom
  }
  // od kiedy obraz jest taki sam jak teraz (przy tym samym kierunku): od tej chwili robot stoi, choć silniki pracowały. null = nie da się powiedzieć
  sameSince(yaw) {
    const A = this.all, n = A.length; if (n < 3) return null; const c = A[n - 1], thr = Math.max(0.11, Math.min(0.17, this.noise * 1.6)); let from = null, miss = 0;
    for (let i = n - 2; i >= 0; i--) { const f = A[i], dy = c.yaw - f.yaw; if (Math.abs(dy) > 14) { if (++miss > 3) break; continue; } const s = imageShift(Math.abs(dy) > 0.2 ? rotateView(f.g, this.w, this.h, dy, this.tilt, this.vfov) : f.g, c.g, this.w, this.h); if (s != null && s < thr + (Math.abs(dy) > 0.2 ? 0.02 + 0.012 * Math.abs(dy) : 0)) { from = f.t; miss = 0; } else if (++miss > 3) break; }
    return from;
  }
  // od kiedy (wg ostatnich porównań) obraz stoi mimo jazdy; 0 = rusza się albo nie wiadomo
  get still() { return this.fast > 0 ? this.fastFrom : this.sure > 0 ? this.sureFrom : 0; }
  get threshold() { return Math.max(0.13, Math.min(0.35, this.noise * 2.2)); }
  // m: { l, r } wysłane do silników; moved: przesunięcie w metrach w ostatniej ~1,1 s (ARCore) albo null = oceń z obrazu
  update(now, m, yaw, { moved = null, gyro = true } = {}) {
    const v = (m.l + m.r) / 2, w = (m.l - m.r) / 2, kind = Math.abs(v) > 0.04 ? (v > 0 ? "drive" : "back") : Math.abs(w) > 0.04 ? (w > 0 ? "right" : "left") : "stop";
    if (kind !== this.kind) { this.kind = kind; this.since = now; this.yaws.length = 0; if (kind === "back") this.low = this.sure = 0; }
    const fwd = v > 0.04 && Math.abs(w) < v * 1.5, C = this.cmds; if (fwd) this.pushT = now; this.power = Math.abs(v); if (!C.length || C[C.length - 1][1] !== fwd) C.push([now, fwd]); while (C.length > 1 && now - C[1][0] > 2500) C.shift();
    this.yaws.push([now, yaw]); while (this.yaws.length > 2 && now - this.yaws[1][0] >= 900) this.yaws.shift();
    let hit = null; this.stillFrom = null;
    if (kind === "left" || kind === "right") { if (gyro && now - this.since > 1000 && now - this.yaws[0][0] >= 850 && Math.abs(yaw - this.yaws[0][1]) < 5) hit = "turn"; }
    else if (kind === "drive") {
      if (moved != null) { if (moved < 0.03 && this.driving(now - 1200, now) > 0.8) hit = "drive"; }
      else if (this.fast >= 3 && now - this.fastT < 400) { hit = "drive"; this.stillFrom = this.fastFrom; }
      else if (this.sure >= (this.power > 0.22 ? 2 : 4) && now - this.sureT < 500) { hit = "drive"; this.stillFrom = this.sureFrom; }
      else if (this.low >= 3 && now - this.lowT < 600) hit = "drive";   // trzy porównania z rzędu bez ruchu
    }
    if (hit) { const a = this.sameSince(yaw), f = a != null && (this.stillFrom == null || a < this.stillFrom) ? a : this.stillFrom; this.reset(); this.kind = kind; this.since = now; this.stillFrom = f; this.pushed = f != null && this.pushT > f; }
    return hit;
  }
}

// Krótkie pchnięcia (po 0,2 s), po których obraz jest wciąż ten sam: robot oparł się o coś i stoi, choć silniki pracowały.
// StallGuard tego nie widzi, bo potrzebuje całej sekundy jazdy. Porównuję klatki zrobione na postoju: przed pchnięciem i po nim.
export class NudgeCheck {
  constructor() { this.tilt = 5; this.vfov = 65; this.reset(); }
  reset() { this.ref = null; this.push = 0; this.rest = 0; this.last = null; this.dirty = false; }
  // m: moce kół wysłane do silników; wywoływać w każdej klatce decyzji
  motors(now, m) {
    const v = (m.l + m.r) / 2, w = (m.l - m.r) / 2, dt = this.last == null ? 0 : Math.min(200, now - this.last); this.last = now;
    if (Math.abs(v) < 0.02 && Math.abs(w) < 0.02) { if (!this.rest) this.rest = now; return; } this.rest = 0;
    if (v > 0.04 && Math.abs(w) < v * 1.5) this.push += dt; else if (v < -0.04) this.dirty = true;   // cofnięcie: punkt odniesienia przepada
  }
  // klatka 48×64 z chwili t; zwraca { since, push } gdy mimo pchnięć robot się nie ruszył, inaczej null
  frame(g, w, h, t, yaw, threshold = 0.13) {
    if (!this.rest || t - this.rest < 220) return null; const R = this.ref;
    if (!R || this.dirty || Math.abs(yaw - R.yaw) > 7 || t - R.t > 9000) { this.ref = { g, t, yaw }; this.push = 0; this.dirty = false; return null; }
    if (this.push < 450) { if (!this.push) this.ref = { g, t, yaw }; return null; }
    const dy = yaw - R.yaw, s = imageShift(Math.abs(dy) > 0.2 ? rotateView(R.g, w, h, dy, this.tilt, this.vfov) : R.g, g, w, h), P = this.push, still = s != null && s < Math.min(0.2, threshold) + (Math.abs(dy) > 0.2 ? 0.03 + 0.012 * Math.abs(dy) : 0);
    this.ref = { g, t, yaw }; this.push = 0; this.val = s; return still ? { since: R.t, push: P } : null;
  }
}
