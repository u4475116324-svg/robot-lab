// Symulator mieszkania 3D do testów: prostopadłościany, kamera robota (wysokość, pochylenie, pole widzenia jak w telefonie),
// głębia jako obraz szarości z błędną skalą, szumem i kwantyzacją. real: zniekształcenie zmierzone na prawdziwym modelu i obrazach o znanej
// głębi: 1/model = a + b/prawda, a i b inne w każdym widoku (bliska podłoga „2–3 m”, daleka ściana „3–6 m”). yaw° w lewo, 0 = patrzy w -z.
import { Brain, CLS, floorScan, floorFit, FitTracker } from "../js/brain.js";
import { floorEdge, fusePts, segFit, segTrust, settle } from "../js/floor.js"; import { scanPts } from "../js/brain.js";
import { NudgeCheck } from "../js/stall.js"; import { StallGuard } from "../js/stall.js";
import { TurnModel } from "../js/turn.js";
const D2R = Math.PI / 180, wrap = (a) => ((a + 180) % 360 + 360) % 360 - 180;
export const box = (x0, x1, z0, z1, y0, y1, name = "") => ({ x0, x1, z0, z1, y0, y1, name });
export function chair(x, z, r = 0.2) { const L = 0.02, b = [box(x - r, x + r, z - r, z + r, 0.43, 0.47, "krzesło"), box(x - r, x + r, z + r - 0.03, z + r, 0.47, 0.9, "krzesło")];
  for (const a of [-1, 1]) for (const c of [-1, 1]) b.push(box(x + a * r - L, x + a * r + L, z + c * r - L, z + c * r + L, 0, 0.43, "noga")); return b; }
export function table(x0, x1, z0, z1, h = 0.74) { const L = 0.03, b = [box(x0, x1, z0, z1, h - 0.04, h, "stół")]; for (const x of [x0 + L, x1 - L]) for (const z of [z0 + L, z1 - L]) b.push(box(x - L, x + L, z - L, z + L, 0, h, "noga")); return b; }
export const room = (x0, x1, z0, z1) => [box(x0 - 0.1, x0, z0, z1, 0, 2.5, "ściana"), box(x1, x1 + 0.1, z0, z1, 0, 2.5, "ściana"), box(x0, x1, z0 - 0.1, z0, 0, 2.5, "ściana"), box(x0, x1, z1, z1 + 0.1, 0, 2.5, "ściana")];

let hitId = -1;
function hit(ox, oy, oz, dx, dy, dz, boxes) {
  let best = Infinity, id = -1; hitId = -1;
  for (const b of boxes) {
    let t0 = 0.001, t1 = best;
    for (const [o, d, a, c] of [[ox, dx, b.x0, b.x1], [oy, dy, b.y0, b.y1], [oz, dz, b.z0, b.z1]]) {
      if (Math.abs(d) < 1e-9) { if (o < a || o > c) { t0 = 1; t1 = 0; break; } continue; }
      let p = (a - o) / d, q = (c - o) / d; if (p > q) [p, q] = [q, p]; if (p > t0) t0 = p; if (q < t1) t1 = q; if (t0 > t1) break;
    }
    id++; if (t0 <= t1 && t0 < best) { best = t0; hitId = id; }
  }
  return best;
}
export class World {
  constructor({ boxes, seeker, start = { x: 0, z: 0, yaw: 0 }, scale = 0.55, noise = 0.03, speedK = 1, turnK = 1, seed = 1, robotH = 0.28, robotR = 0.1, camH = 0.25, tilt = 5, camF = 0.06, tiltErr = 0, real = false }) {
    this.camF = camF;   // kamera tyle przed osią kół; obrót jest wokół osi
    Object.assign(this, { boxes, seeker, r: { ...start }, scale, noise, speedK, turnK, robotH, robotR, camH, tilt, tiltErr }); this.s = seed; this.real = real; this.wv = 0; this.phase = seed * 1.7; this.W = 72; this.H = 96; this.bumps = 0; this.path = [];
  }
  rnd() { this.s = (this.s * 1103515245 + 12345) & 0x7fffffff; return this.s / 0x7fffffff; }
  get cam() { const y = this.r.yaw * D2R; return { x: this.r.x - Math.sin(y) * this.camF, z: this.r.z - Math.cos(y) * this.camF, yaw: this.r.yaw }; }
  // kształt robota: oś z kołami (16 cm), nos 13 cm przed osią, ogon 7 cm za nią; najwyższa rzecz niżej niż robotH go zatrzyma
  hits(x, z, yaw) {
    const y = yaw * D2R, C = this.camF ? [[0, 0.082], [0.075, 0.052], [-0.03, 0.045]] : [[0, this.robotR]];
    return [...this.boxes, this.person()].some((b) => b.y0 < this.robotH && C.some(([o, R]) => { const px = x - Math.sin(y) * o, pz = z - Math.cos(y) * o, dx = Math.max(b.x0 - px, 0, px - b.x1), dz = Math.max(b.z0 - pz, 0, pz - b.z1); return dx * dx + dz * dz < R * R; }));
  }
  person() { const s = this.seeker; return box(s.x - 0.22, s.x + 0.22, s.z - 0.15, s.z + 0.15, 0, 1.75, "człowiek"); }
  frame() {   // obraz głębi (RGBA, jak z modelu) + zakres
    const { W, H } = this, r = this.cam, y = r.yaw * D2R, th = (this.tilt + this.tiltErr) * D2R, f = H / 2 / Math.tan(32.5 * D2R), real = this.real, all = [...this.boxes.filter((b) => b.name !== "szyba" && !(real && b.name === "noga" && (Math.hypot((b.x0 + b.x1) / 2 - r.x, (b.z0 + b.z1) / 2 - r.z) > 1.3 || this.rnd() < 0.25))), this.person()], d = new Float32Array(W * H);
    const scale = real ? 1 : this.scale, fb = 0.15 * Math.exp(0.4 * Math.sin(2 * y + this.phase) + 0.2 * (this.rnd() - 0.5)), fa = fb * Math.exp(0.9 * Math.sin(1.3 * y + 2.1 * this.phase) + 0.2 * (this.rnd() - 0.5)), noise = real ? this.noise * 0.4 : this.noise; this.lastScale = scale; this.lastFit = real ? { a: fa, b: fb } : { a: 0, b: scale };
    const fx = -Math.sin(y), fz = -Math.cos(y), sx = Math.cos(y), sz = -Math.sin(y), n1 = this.rnd() * 6, n2 = this.rnd() * 6, g = 1 + (this.rnd() - 0.5) * noise;
    for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
      const X = (u + 0.5 - W / 2) / f, Y = (v + 0.5 - H / 2) / f, F = Math.cos(th) + Y * Math.sin(th), U = Math.sin(th) - Y * Math.cos(th);
      const dx = fx * F + sx * X, dz = fz * F + sz * X; let t = hit(r.x, this.camH, r.z, dx, U, dz, all);
      if (U < 0) t = Math.min(t, -this.camH / U); if (U > 0) t = Math.min(t, (2.5 - this.camH) / U);
      d[v * W + u] = (real ? 1 / (fa + fb / Math.min(9, t)) : Math.min(9, t) / scale) * g * (1 + noise * (Math.sin(u / 9 + n1) * Math.cos(v / 11 + n2)) + (this.rnd() - 0.5) * noise);
    }
    // sieć rozmywa krawędzie: średnia 3×1
    const e = new Float32Array(W * H); for (let i = 0; i < W * H; i++) { const u = i % W; e[i] = u && u < W - 1 ? (d[i - 1] + 2 * d[i] + d[i + 1]) / 4 : d[i]; }
    let lo = Infinity, hi = 0; for (const x of e) { if (x < lo) lo = x; if (x > hi) hi = x; }
    const gray = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) gray[i * 4] = Math.round(((e[i] - lo) / (hi - lo)) * 255);
    return { gray, w: W, h: H, range: [lo, hi] };
  }
  // maska z segmentacji 48×64 z typowymi błędami: krawędź przesunięta o wiersz, plamy podłogi wzięte za mebel i odwrotnie, cienkie nogi często niewidoczne, szyba przezroczysta.
  // patches: [{ x, z, r }] – miejsca na podłodze (odblask, wzorzysty dywan), które model stale bierze za coś innego
  seg() {
    const w = 48, h = 64, r = this.cam, y = r.yaw * D2R, th = (this.tilt + this.tiltErr) * D2R, f = h / 2 / Math.tan(32.5 * D2R), q = this.segNoise ?? 1, all = [...this.boxes.filter((b) => b.name !== "szyba" && !(b.name === "noga" && this.rnd() < 0.5 * q)), this.person()], m = new Uint8Array(w * h), n1 = this.rnd() * 6, n2 = this.rnd() * 6;
    for (let u = 0; u < w; u++) { const dv = q * (0.8 * Math.sin(u / 5 + n1) + (this.rnd() - 0.5) * 1.2); for (let v = 0; v < h; v++) {
      const X = (u + 0.5 - w / 2) / f, Y = (v + 0.5 + dv - h / 2) / f, F = Math.cos(th) + Y * Math.sin(th), U = Math.sin(th) - Y * Math.cos(th), dx = -Math.sin(y) * F + Math.cos(y) * X, dz = -Math.cos(y) * F - Math.sin(y) * X, t = hit(r.x, this.camH, r.z, dx, U, dz, all);
      let k = 0; if (U < 0 && -this.camH / U < t) { k = 3; const s = -this.camH / U, px = r.x + dx * s, pz = r.z + dz * s; for (const p of this.patches || []) if (Math.hypot(px - p.x, pz - p.z) < p.r) k = 7; } m[v * w + u] = k; } }
    const blob = (cx, cy, R, k) => { for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) if (Math.hypot(u - cx, (v - cy) * 1.3) < R) m[v * w + u] = k; };
    if (this.rnd() < 0.12 * q) blob(this.rnd() * w, h * (0.6 + 0.4 * this.rnd()), 1.5 + 3 * this.rnd(), 7); if (this.rnd() < 0.12 * q) blob(this.rnd() * w, h * (0.5 + 0.4 * this.rnd()), 1.5 + 3 * this.rnd(), 3);
    // z dziennika 25.12: w co 6. klatce plama „nie-podłogi” przy dolnej krawędzi (nad nią znów podłoga), a czasem model nie widzi podłogi wcale
    if (this.lowBlobs) { if (this.rnd() < this.lowBlobs) { const c = this.rnd() * w, W2 = 4 + this.rnd() * 12, hh = 3 + this.rnd() * 9; for (let v = Math.round(h - hh); v < h; v++) for (let u = 0; u < w; u++) if (Math.abs(u - c) < W2) m[v * w + u] = 7; } else if (this.rnd() < this.lowBlobs / 3) m.fill(7, 0); }
    return { cls: m, lw: w, lh: h, n2 };
  }
  // mały szary obraz 48×64 z kamery: jasność ścian i mebli, słaby wzór na powierzchniach, szum matrycy, pływająca ekspozycja
  image(pxNoise = this.pxNoise ?? 0.9) {   // szum jak w telefonie: w dzienniku 25.12 mediana zmian obrazu na postoju była poniżej 0,06
    const w = 48, h = 64, r = this.cam, y = r.yaw * D2R, th = this.tilt * D2R, f = h / 2 / Math.tan(32.5 * D2R), all = [...this.boxes.filter((b) => b.name !== "szyba"), this.person()], g = new Float32Array(w * h), exp = (this.rnd() - 0.5) * 6;
    for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
      let s = 0; for (const [a, b] of [[0.25, 0.25], [0.75, 0.75]]) {
        const X = (u + a - w / 2) / f, Y = (v + b - h / 2) / f, F = Math.cos(th) + Y * Math.sin(th), U = Math.sin(th) - Y * Math.cos(th), dx = -Math.sin(y) * F + Math.cos(y) * X, dz = -Math.cos(y) * F - Math.sin(y) * X;
        let t = hit(r.x, this.camH, r.z, dx, U, dz, all), base = hitId < 0 ? 200 : 70 + ((hitId * 67) % 130);
        if (U < 0 && -this.camH / U < t) { t = -this.camH / U; base = 120; } if (U > 0 && (2.5 - this.camH) / U < t) { t = (2.5 - this.camH) / U; base = 225; }
        const px = r.x + dx * t, py = this.camH + U * t, pz = r.z + dz * t; s += base + 9 * Math.sin(px * 9 + pz * 7) + 7 * Math.sin(py * 12 + px * 3) + (t < 2.2 ? 9 * Math.sin(px * 27 - pz * 19 + py * 21) : 0);   // faktura: panele, słoje, tkanina
      }
      g[v * w + u] = s / 2 + exp + (this.rnd() + this.rnd() - 1) * pxNoise * 1.7;
    }
    return g;
  }
  // detekcja człowieka: widać, gdy odsłonięte jest dość ciała; ramka = odsłonięta część w kadrze
  dets() {
    const { seeker: s } = this, r = this.cam, half = Math.atan(Math.tan(32.5 * D2R) * 0.75) / D2R, dx = s.x - r.x, dz = s.z - r.z, D = Math.hypot(dx, dz), b = Math.atan2(-dx, -dz) / D2R, a = -wrap(b - r.yaw);
    if (Math.abs(a) > half + 3) return [];
    let top = 9, bot = -9, n = 0; for (let h = 0.03; h <= 1.75; h += 0.06) { const y = 0.5 - Math.tan(Math.atan2(h - this.camH, D) - this.tilt * D2R) / Math.tan(32.5 * D2R) / 2; if (y < 0 || y > 1) continue; if (hit(r.x, this.camH, r.z, dx, h - this.camH, dz, this.boxes) < 0.98) continue; n++; top = Math.min(top, y); bot = Math.max(bot, y); }
    return n >= 5 ? [{ cls: CLS.person, id: 1, cx: Math.max(-1, Math.min(1, Math.tan(a * D2R) / Math.tan(half * D2R))), h: bot - top, bot: bot > 0.95 ? 1 : bot, yaw: r.yaw }] : [];
  }
  step(m, dt) {
    const p = (x) => (Math.abs(x) < 0.02 ? 0 : Math.sign(x) * (0.25 + 0.75 * Math.min(1, Math.abs(x)))), k = 0.5, v = (m.l + m.r) / 2 * k, w = (m.l - m.r) / 2 * k;
    const want = -p(w) * (this.real ? 430 : 330) * this.turnK * (Math.abs(v) > 0.05 ? 0.35 : 1); this.wv = this.real ? this.wv + (want - this.wv) * (this.lag ? Math.min(1, dt / this.lag) : 0.5) : want;
    const inHit = this.hits(this.r.x, this.r.z, this.r.yaw), ny = this.r.yaw + this.wv * dt; let col = false; if (!inHit && this.hits(this.r.x, this.r.z, ny)) { col = true; this.wv = 0; } else this.r.yaw = ny;
    const s = p(v) * 0.6 * this.speedK * dt, y = this.r.yaw * D2R, nx = this.r.x - Math.sin(y) * s, nz = this.r.z - Math.cos(y) * s;
    if (!inHit && this.hits(nx, nz, this.r.yaw)) col = true; else { this.r.x = nx; this.r.z = nz; }
    if (col) this.bumps++;
    const l = this.path[this.path.length - 1]; if (!l || Math.hypot(l[0] - this.r.x, l[1] - this.r.z) > 0.1) this.path.push([+this.r.x.toFixed(2), +this.r.z.toFixed(2)]);
  }
  // prawda: jaka część robota jest niewidoczna z oczu szukającego (9 punktów)
  hiddenTruth(eye = 1.6) { const s = this.seeker; let n = 0, c = 0; for (const h of [0.03, 0.5 * this.robotH, 0.95 * this.robotH]) for (const o of [-0.08, 0, 0.08]) { const L = Math.hypot(s.x - this.r.x, s.z - this.r.z) || 1, x = this.r.x - (s.z - this.r.z) / L * o, z = this.r.z + (s.x - this.r.x) / L * o; n++; if (hit(s.x, eye, s.z, x - s.x, h - eye, z - s.z, this.boxes) < 0.995) c++; } return c / n; }
  under() { return this.boxes.some((b) => b.y0 >= this.robotH && b.y0 < 1.2 && this.r.x > b.x0 && this.r.x < b.x1 && this.r.z > b.z0 && this.r.z < b.z1); }
}
// przebieg jednej komendy: detekcja co 0,15 s z opóźnieniem 0,2 s, głębia co 0,3 s z opóźnieniem 0,25 s, decyzja co 50 ms
export function runCommand(W, cmd, { maxS = 100, cfg = {}, onStep = null, follow = false, stall = true, seg = false, every = 6, late = 250, floorSeen = 1, act = { tau: 0.05, lag: 0.1 }, turn: withTurn = true } = {}) {
  const c = { useMind: false, hfovDeg: 51.1, camFwd: W.camF, camHeight: W.camH, tiltDeg: W.tilt, vfovDeg: 65, stopDist: 0.35, slowDist: 0.8, robotH: W.robotH, obstacleMaxH: W.robotH + 0.03, driveScale: 0.5, ...cfg }, b = new Brain(c);
  const MV = { stop: [0, 0], forward: [0.6, 0.6], slow: [0.35, 0.35], forwardLeft: [0.3, 0.6], forwardRight: [0.6, 0.3], turnLeft: [-0.4, 0.4], turnRight: [0.4, -0.4], turnLeftSlow: [-0.22, 0.22], turnRightSlow: [0.22, -0.22], back: [-0.4, -0.4] };
  const says = [], evs = [], q = [], scales = [], tracker = new FitTracker(); let t = 0, dets = [], scan = null, depth = null, lastYaw = W.r.yaw;
  const guard = new StallGuard(), nudge = new NudgeCheck(); let unmoved = null, view = null; let last = { l: 0, r: 0 }, falseStall = 0, realStall = 0, still = 0;
  // act: { tau, lag } – silniki z opóźnieniem jak w robocie; turn: mózg z modelem obrotu
  const aq = [[-1e9, 0, 0]]; let pulseEnd = 0; if (act) W.lag = act.lag; if (withTurn) b.turn = new TurnModel({ tau: 0.05, lag: 0.1, scale: 0.75, k: 330 });
  says.push(b.command(cmd, 0, W.r.yaw));
  const st0 = b.state;
  for (let i = 0; i < maxS * 20 && (b.state === st0 || (follow && (b.state !== "idle" || b.st))); i++) {
    t += 50; let dF = false, zF = false; const rate = Math.abs(W.r.yaw - lastYaw) / 0.05; lastYaw = W.r.yaw;
    if (i % 3 === 0) q.push({ at: t + 200, k: "d", v: W.dets() });
    if (i % every === 0) q.push({ at: t + late, k: "z", v: W.frame(), sg: seg ? W.seg() : null, fit: W.lastFit, yaw: W.r.yaw, t, rate, people: W.dets().map((d) => { const D = Math.hypot(W.seeker.x - W.r.x, W.seeker.z - W.r.z); return { az: d.cx * 25.5, half: Math.atan(0.25 / D) / D2R }; }) });
    for (let j = 0; j < q.length; ) { if (q[j].at > t) { j++; continue; } const e = q.splice(j, 1)[0];
      if (e.k === "d") { dets = e.v; dF = true; } else {
        const FL = new Set([3]), cam = { camHeight: b.cfg.camHeight, tiltDeg: b.cfg.tiltDeg, vfovDeg: 65, aspect: 0.75 }, ff = W.rnd() < floorSeen ? floorFit(e.v.gray, e.v.w, e.v.h, e.v.range, b.cfg) : null, ed = e.sg ? floorEdge(e.sg.cls, e.sg.lw, e.sg.lh, FL, cam) : null, use = ed && segTrust(ed, ff);
        const z = tracker.next((use && segFit(e.v.gray, e.v.w, e.v.h, e.v.range, e.sg.cls, e.sg.lw, e.sg.lh, FL, b.cfg)) || ff, e.yaw, e.t);
        b.setConfig({ depthFit: z.fit }); if (z.sure) scales.push([z.fit.b / e.fit.b, z.fit.a / Math.max(0.01, e.fit.a)]);
        const prev = scan; scan = floorScan(e.v.gray, e.v.w, e.v.h, e.v.range, b.cfg, 1); if (use) { settle(ed, z.sure ? scan : null, cam, b.cfg.robotW / 2 + 0.02, !!(ff && ff.cols > 0.3)); const F = fusePts(z.sure ? scan : null, ed, cam); scan = scanPts(F.pts, F.weak, 51.1 * D2R, b.cfg); if (ed.share > 0.04) z.sure = true; } const raw = scan.front; if (prev) scan.front = Math.max(raw, prev.raw); scan.raw = raw; depth = { pts: scan.pts, weak: scan.weak, yaw: e.yaw, t: e.t, rate: e.rate, people: e.people, sure: z.sure }; zF = true; } }
    let stalled = null; if (stall) { nudge.motors(t, last); unmoved = null; if (i % 3 === 0) { const im = W.image(); view = { g: im, yaw: W.r.yaw, t }; guard.frame(im, 48, 64, t, W.r.yaw); unmoved = nudge.frame(im, 48, 64, t, W.r.yaw, guard.threshold); } stalled = guard.update(t, last, W.r.yaw); if (stalled) still > 600 ? realStall++ : falseStall++; }
    const r = b.update({ dets, detsFresh: dF, stalled, stillFrom: guard.stillFrom, pushed: guard.pushed, still: guard.still, unmoved, view, scan, depth, depthFresh: zF, yaw: W.r.yaw }, t);
    if (r.say) says.push(r.say); for (const e of b.drainEvents()) evs.push({ t, ...e });
    const m = r.motors || { l: MV[r.move][0], r: MV[r.move][1] }; if (onStep) onStep(b, r, t, W); const p0 = [W.r.x, W.r.z, W.r.yaw]; if (act) {
      if (!(r.hold && pulseEnd > t)) { while (aq.at(-1)[0] >= t) aq.pop(); aq.push([t, m.l, m.r]); pulseEnd = 0; if (r.pulse) { pulseEnd = t + r.pulse; aq.push([pulseEnd, 0, 0]); } if (b.turn) { const v = (m.l + m.r) / 4, w = (m.l - m.r) / 2 * 0.75; b.turn.command(t, v + w, v - w, r.pulse); } }
      for (let q = 0; q < 5; q++) { let c = aq[0]; for (const e of aq) if (e[0] <= t + q * 10 - act.tau * 1000) c = e; W.step({ l: c[1], r: c[2] }, 0.01); }
    } else W.step(m, 0.05);
    last = { l: m.l / 2, r: m.r / 2 };
    still = Math.hypot(W.r.x - p0[0], W.r.z - p0[1]) + Math.abs(W.r.yaw - p0[2]) * 0.01 < 1e-4 && (last.l || last.r) ? still + 50 : 0;
  }
  return { b, says, evs, t: t / 1000, fitErr: scales, falseStall, realStall };
}
export const SCENES = {
  "kanapa w pokoju": { boxes: [...room(-2, 2.2, -2, 3.4), box(-1.3, 0.5, 1.4, 2.2, 0, 0.8, "kanapa")], seeker: { x: 0, z: -1.4 } },
  "szafa wystaje": { boxes: [...room(-2, 2.2, -2.2, 3), box(1.6, 2.2, 0.8, 1.8, 0, 2, "szafa")], seeker: { x: -0.3, z: -1.5 } },
  "drzwi na korytarz": { boxes: [box(-2.1, -2, -2, 2, 0, 2.5), box(2, 2.1, -2, 4.2, 0, 2.5), box(-2, 2, -2.1, -2, 0, 2.5), box(-2, 0.3, 2, 2.12, 0, 2.5, "ściana"), box(1.15, 2, 2, 2.12, 0, 2.5, "ściana"), box(-2, 2, 4.2, 4.3, 0, 2.5), box(-2.1, -2, 2, 4.2, 0, 2.5)], seeker: { x: -0.2, z: -1.5 } },
  "łóżko niskie i szafka": { boxes: [...room(-2.2, 1.8, -2, 2.8), box(-2.2, -0.6, 0.6, 2.6, 0.12, 0.5, "łóżko"), box(1.2, 1.8, 1.9, 2.4, 0, 0.6, "szafka")], seeker: { x: 0.2, z: -1.4 } },
  "stół i krzesła": { boxes: [...room(-2, 2, -2, 3), ...table(-0.9, 0.5, 1.2, 2.0), ...chair(-0.5, 1.0), ...chair(0.2, 1.0)], seeker: { x: 0.3, z: -1.4 } },
  // jak w logu użytkownika: kanapa pod ścianą, stół z krzesłami 45 cm od niej, za kanapą nic, wyjście na korytarz za stołem
  "salon: stół 45 cm od kanapy": { boxes: [box(-2.1, -2, -2, 2.6, 0, 2.5), box(1.9, 2, -2, 1.5, 0, 2.5, "ściana"), box(1.9, 2, 2.3, 2.6, 0, 2.5, "ściana"), box(-2, 3.2, -2.1, -2, 0, 2.5), box(-2, 3.2, 2.6, 2.7, 0, 2.5), box(3.2, 3.3, -2, 2.6, 0, 2.5), box(-2, -1.1, -0.4, 1.9, 0, 0.8, "kanapa"), ...table(-0.65, 0.35, 0.5, 1.4), ...chair(-0.15, 1.62), ...chair(0.62, 0.95)], seeker: { x: 0.6, z: -1.5 } },
  "fotel i stół": { boxes: [...room(-2, 2, -2, 2.8), box(-1.9, -1.0, 1.2, 2.0, 0, 0.9, "fotel"), ...table(-0.5, 0.6, 1.0, 1.7), ...chair(0.05, 0.75), box(1.4, 2, 0.6, 1.8, 0, 2, "szafa")], seeker: { x: 0.2, z: -1.5 } },
  "sam pokój i krzesło": { boxes: [...room(-1.8, 1.8, -2, 2.4), ...chair(-0.9, 1.3, 0.23)], seeker: { x: 0, z: -1.4 } },
  // zwykły pokój: kanapa pod ścianą (nic za nią), regał, stolik, drzwi 80 cm na korytarz
  "kanapa pod ścianą i drzwi": { boxes: [box(-2.1, -2, -1.8, 2.2, 0, 2.5), box(2, 2.1, -1.8, 1.0, 0, 2.5, "ściana"), box(2, 2.1, 1.8, 2.2, 0, 2.5, "ściana"), box(-2, 3.2, -1.9, -1.8, 0, 2.5), box(-2, 3.2, 2.2, 2.3, 0, 2.5), box(3.2, 3.3, -1.8, 2.2, 0, 2.5), box(-2, -1.15, -0.8, 1.2, 0, 0.8, "kanapa"), ...table(-0.7, -0.1, 0.7, 1.4, 0.45), box(0.2, 1.4, 1.85, 2.2, 0, 1.9, "regał")], seeker: { x: 0.2, z: -1.3 } },
  // fotel stojący skosem od rogu + szafa przy drzwiach
  "fotel w rogu": { boxes: [...room(-1.9, 1.9, -1.9, 2.4), box(-1.3, -0.5, 1.0, 1.7, 0, 0.9, "fotel"), box(1.3, 1.9, -0.2, 1.0, 0, 2, "szafa")], seeker: { x: 0.2, z: -1.4 } },
};
// całe mieszkania do szukania: szukający-człowiek stoi w innym pokoju niż robot
const wall = (x0, x1, z0, z1) => box(x0, x1, z0, z1, 0, 2.5, "ściana");
export const FLATS = {
  // salon (robot) – drzwi 80 cm – korytarz – dwa pokoje po drugiej stronie; człowiek w sypialni
  "człowiek w sypialni": { boxes: [wall(-2.1, 5.1, -2.1, -2), wall(-2.1, -2, -2, 2), wall(-2, 0.4, 2, 2.1), wall(1.2, 5, 2, 2.1), wall(5, 5.1, -2, 6.4), wall(-2.1, -2, 2, 6.4), wall(-2, -0.2, 3.3, 3.4), wall(0.6, 2.6, 3.3, 3.4), wall(3.4, 5, 3.3, 3.4), wall(1.5, 1.6, 3.4, 6.4), wall(-2, 5, 6.4, 6.5), wall(2.2, 2.3, -2, 2),
    box(-2, -1.1, -1.2, 0.8, 0, 0.8, "kanapa"), ...table(-0.6, 0.3, -1.6, -0.9), ...chair(0.7, -1.2), box(3.6, 5, 4.6, 6.4, 0.12, 0.5, "łóżko")], seeker: { x: 2.4, z: 5.4 } },
  "człowiek w pokoju obok": { boxes: [wall(-2.1, 5.1, -2.1, -2), wall(-2.1, -2, -2, 2.4), wall(-2, 5, 2.4, 2.5), wall(5, 5.1, -2, 2.4), wall(2, 2.1, -2, 0.2), wall(2, 2.1, 1.0, 2.4), box(-2, -1.1, -1, 1, 0, 0.8, "kanapa"), ...table(-0.4, 0.5, 1.2, 2.0), ...chair(0.05, 0.95), box(4.2, 5, -2, -0.6, 0, 1.9, "szafa")], seeker: { x: 3.4, z: 1.6 } },
  "człowiek za szafą w tym samym pokoju": { boxes: [...room(-2, 3, -2, 2.6), box(1.0, 1.4, 0.4, 2.6, 0, 2, "szafa"), box(-2, -1.1, -1, 1, 0, 0.8, "kanapa"), ...table(-0.5, 0.4, 1.3, 2.0)], seeker: { x: 2.2, z: 2.0 } },
};
