import assert from "node:assert/strict";
import { classifyPoints, unprojectDepthMap, depthScale, unprojectPoint, boxDepth, PoseFix, PoseGuard, judgeView, freeAhead, viewAngles, boxGround, localToWorld } from "../js/xr.js";
import { GridMap } from "../js/map.js";
import { scanFromPoints, floorFit, floorScan, Brain, CLS } from "../js/brain.js";
import { World, room as walls, box } from "./sim3d.mjs";
let fails = 0; const t = (n, f) => { try { f(); console.log("ok  ", n); } catch (e) { fails++; console.log("FAIL", n, "\n     ", e.message); } };
t("głębia ARCore: podłoga i ściana 1 m przed robotem", () => {
  const camY = 1.0, pts = [];
  for (let x = -0.5; x <= 0.5; x += 0.05) for (let z = -0.95; z <= -0.3; z += 0.05) pts.push(x, camY - 0.15 + (Math.random() - 0.5) * 0.01, z);   // podłoga
  for (let x = -0.5; x <= 0.5; x += 0.05) for (let h = 0; h <= 0.5; h += 0.05) pts.push(x, camY - 0.15 + h, -1.0);                         // ściana
  const st = {}; let r;
  for (let i = 0; i < 30; i++) r = classifyPoints(new Float32Array(pts), camY, st, { camHeight: 0.15 });
  assert.ok(Math.abs(r.floorY - (camY - 0.15)) < 0.03, "podłoga na " + r.floorY.toFixed(3));
  assert.ok(r.obst.length / 2 > 50, "przeszkody: " + r.obst.length / 2);
  const s = scanFromPoints(new Float32Array(r.obst), { x: 0, z: 0, heading: 0 }, 1.0);
  assert.ok(Math.abs(s.front - 1) < 0.1, "front=" + s.front.toFixed(2));
});
t("model głębi -> punkty w świecie + skala względem ARCore", () => {
  // kamera w (1, 0.15, 3), patrzy w -z; ściana 2 m przed nią; mapa głębi stała 2 m (szarość 128 w zakresie 1..3)
  const w = 32, h = 24, gray = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) gray[i * 4] = 128;
  const m = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 1,0.15,3,1]), P = new Float32Array(16); P[0] = 1.5; P[5] = 1.2;
  const pts = unprojectDepthMap(gray, w, h, [1, 3], { m, P }, { cols: 8, rows: 6 });
  assert.equal(pts.length, 8 * 6 * 3);
  for (let i = 0; i < pts.length; i += 3) assert.ok(Math.abs(pts[i + 2] - (3 - 2.004)) < 0.02, "z=" + pts[i + 2]);
  const ar = []; for (let k = 0; k < 40; k++) ar.push([Math.random(), Math.random(), 2.4]);
  assert.ok(Math.abs(depthScale(ar, gray, w, h, [1, 3]) - 1.2) < 0.01, "skala 1.2");
});
t("położenie obiektu z ramki + głębi ARCore", () => {
  const samples = []; for (let r = 0; r < 12; r++) for (let c = 0; c < 16; c++) { const u = (c + .5) / 16, v = (r + .5) / 12; samples.push([u, v, u > 0.4 && u < 0.6 ? 1.5 : 3]); }
  const d = boxDepth(samples, { x1: 0.4, x2: 0.6, y1: 0.3, y2: 0.8 });
  assert.ok(Math.abs(d - 1.5) < 0.01, "głębia w ramce " + d);
  const m = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0.15,0,1]), P = new Float32Array(16); P[0] = 1.5; P[5] = 1.2;
  const p = unprojectPoint(0.5, 0.5, 1.5, { m, P });
  assert.ok(Math.abs(p.z + 1.5) < 0.01 && Math.abs(p.x) < 0.01, JSON.stringify(p));
});
// pokój 4 x 3 m ze ścianami, szafką i wnęką; skan = punkty ścian widoczne z pozycji (promienie)
function room() {
  const segs = [[-2,-2, 2,-2],[2,-2, 2,1],[2,1, -2,1],[-2,1, -2,-2],[0.8,-2, 0.8,-1.4],[0.8,-1.4, 1.4,-1.4],[-2,-0.6, -1.4,-0.6],[-1.4,-0.6,-1.4,0.2]];
  const hit = (ox, oz, dx, dz) => { let best = 1e9;
    for (const [x1,z1,x2,z2] of segs) { const ex = x2-x1, ez = z2-z1, den = dx*ez - dz*ex; if (Math.abs(den) < 1e-9) continue;
      const t = ((x1-ox)*ez - (z1-oz)*ex) / den, u = ((x1-ox)*dz - (z1-oz)*dx) / den; if (t > 0.05 && u >= 0 && u <= 1) best = Math.min(best, t); }
    return best; };
  const scan = (p, fov = 1.1, rays = 90, maxD = 2.5) => { const out = [];
    for (let k = 0; k < rays; k++) { const a = p.heading - fov/2 + fov*k/(rays-1), dx = Math.sin(a), dz = -Math.cos(a), d = hit(p.x, p.z, dx, dz);
      if (d <= maxD) out.push(p.x + dx*d, p.z + dz*d); }
    return out; };
  return { scan };
}
t("dopasowanie skanu: po skoku ARCore robot odnajduje się na mapie", () => {
  const R = room(), map = new GridMap();
  // mapa z objazdu: skany z wielu pozycji
  for (let a = 0; a < 6.28; a += 0.2) for (const [x, z] of [[0,0],[-0.5,-0.8],[1,0],[-0.8,0.5]]) {
    const pts = R.scan({ x, z, heading: a }); for (let i = 0; i < pts.length; i += 2) for (let r = 0; r < 4; r++) map.addObstacle(pts[i], pts[i+1], 12);
  }
  for (let z = -1.9; z < 0.9; z += 0.05) for (let x = -1.9; x < 1.9; x += 0.05) if (map.occ[map.cell(x, z)] <= 0) map.addFree(x, z, 60);   // znana podłoga
  // prawdziwa pozycja po przewróceniu: przesunięta i obrócona względem tej sprzed skoku
  const before = { x: 0, z: 0, heading: 0.3 }, truth = { x: 0.25, z: -0.2, heading: 0.3 + 0.26 };
  // ARCore po resecie: zupełnie inny układ (surowa pozycja), poprawka zakotwiczona na pozycji sprzed skoku
  const fix = new PoseFix(), raw = { x: 5.1, z: 2.9, heading: -2.9 };
  fix.anchor(raw, before);
  const est = fix.pose(raw);
  assert.ok(Math.abs(est.x - before.x) < 1e-6 && Math.abs(est.heading - before.heading) < 1e-6, "kotwica");
  // skan widziany naprawdę z pozycji truth, ale wpisany według est -> źle; dopasowanie ma to poprawić
  const local = R.scan(truth), seen = [];
  for (let i = 0; i < local.length; i += 2) {   // punkty w układzie robota -> układ według est
    const dx = local[i] - truth.x, dz = local[i+1] - truth.z, a = est.heading - truth.heading, c = Math.cos(a), s = Math.sin(a);
    seen.push(est.x + c*dx - s*dz, est.z + s*dx + c*dz);
  }
  const m = map.matchScan(seen, est.x, est.z, { maxXY: 0.6, maxTh: 0.42, stepTh: 0.052 });
  assert.equal(judgeView(m, false), "fix", JSON.stringify(m));
  fix.apply(m, est.x, est.z, 1);
  const p = fix.pose(raw);
  assert.ok(Math.hypot(p.x - truth.x, p.z - truth.z) < 0.12, "pozycja " + p.x.toFixed(2) + "," + p.z.toFixed(2));
  assert.ok(Math.abs(p.heading - truth.heading) < 0.07, "kierunek " + p.heading.toFixed(2) + " vs " + truth.heading.toFixed(2));
});
t("dopasowanie skanu: bez błędu nic nie zmienia", () => {
  const R = room(), map = new GridMap();
  for (let a = 0; a < 6.28; a += 0.2) { const pts = R.scan({ x: 0, z: 0, heading: a }); for (let i = 0; i < pts.length; i += 2) map.addObstacle(pts[i], pts[i+1], 40); }
  const m = map.matchScan(R.scan({ x: 0, z: 0, heading: 0.5 }), 0, 0);
  assert.ok(!(m.score - m.score0 > Math.max(3, 0.12 * m.n)), "nie powinno poprawiać: " + JSON.stringify(m));
});
t("dywan, kartka i pojedynczy odblask nie są przeszkodami na mapie", () => {
  const pts = [], st = {};
  // podłoga na wysokości 0, kamera 0,15 m; siatka punktów podłogi 0,3–2 m przed robotem
  for (let z = 0.3; z < 2; z += 0.05) for (let x = -0.6; x <= 0.6; x += 0.05) pts.push(x, 0, -z);
  for (let z = 0.8; z < 1.4; z += 0.05) for (let x = -0.3; x <= 0.3; x += 0.05) pts.push(x, 0.015, -z);   // dywan 1,5 cm
  pts.push(0.5, 0.07, -1.0);                                                                             // odblask: jeden punkt 7 cm
  for (let y = 0.02; y < 0.4; y += 0.04) for (let x = -0.2; x <= 0.2; x += 0.05) pts.push(x, y, -1.8);   // szafka 1,8 m
  const r = classifyPoints(new Float32Array(pts), 0.15, st, { camHeight: 0.15, cam: { x: 0, y: 0.15, z: 0 } });
  const nearZ = []; for (let i = 1; i < r.near.length; i += 2) nearZ.push(r.near[i]);
  assert.ok(nearZ.length > 5 && nearZ.every((z) => z < -1.7), "na mapę trafia tylko szafka: " + nearZ.map((z) => z.toFixed(2)).join(","));
});
t("podłoga widziana z wysokości ręki (1,2 m), stół nie myli podłogi", () => {
  const pts = [], st = {};
  for (let z = 0.5; z < 3; z += 0.05) for (let x = -0.8; x <= 0.8; x += 0.05) pts.push(x, 0, -z);            // podłoga
  for (let z = 1.0; z < 1.8; z += 0.04) for (let x = -0.4; x <= 0.4; x += 0.04) pts.push(x, 0.75, -z);       // blat stołu 75 cm
  for (let y = 0.02; y < 0.45; y += 0.04) for (let x = -0.3; x <= 0.3; x += 0.05) pts.push(x, y, -2.2);      // kanapa 2,2 m
  const r = classifyPoints(new Float32Array(pts), 1.2, st, { camHeight: 1.0, cam: { x: 0, y: 1.2, z: 0 } });
  assert.ok(Math.abs(r.floorY) < 0.03, "podłoga " + r.floorY);
  const nz = []; for (let i = 1; i < r.near.length; i += 2) nz.push(r.near[i]);
  assert.ok(nz.length > 5 && nz.every((z) => z < -2.1), "przeszkoda tylko kanapa (stół wyżej niż 50 cm – robot przejedzie pod nim)");
});
t("strażnik pozycji: spacer OK, „lot” wykryty i zakończony, skoki po utracie śledzenia = poprawka ARCore", () => {
  const g = new PoseGuard(); let t = 0, x = 0, ev = [];
  const step = (dx, n, h = 0, lost = false) => { for (let i = 0; i < n; i++) { t += 50; x += dx; const e = g.update({ x, z: 0, heading: h }, t, lost); if (e) ev.push(e); } };
  step(0.06, 100);            // 1,2 m/s – szybki marsz
  assert.deepEqual(ev, [], "spacer bez alarmu");
  step(0.2, 30);              // 4 m/s przez 1,5 s – ARCore „leci”
  assert.deepEqual(ev, ["start"]);
  step(0, 10); assert.equal(ev.length, 1, "jeszcze nie spokojnie (za krótko)");
  step(0.01, 30);             // uspokojone
  assert.deepEqual(ev, ["start", "end"]);
  // utrata śledzenia (pozycja stoi), potem ARCore odnajduje się i skacze o 0,9 m – to poprawka, nie „lot”
  ev = []; step(0, 20, 0, true); x += 0.9; step(0, 1); step(0.03, 20);
  assert.deepEqual(ev, ["reloc"], JSON.stringify(ev));
  // pojedynczy skok bez utraty śledzenia – poprawka ARCore („jump”), bez alarmu „lotu”
  ev = []; t += 5000; x += 0.5; step(0, 1); step(0.03, 20);
  assert.deepEqual(ev, ["jump"], JSON.stringify(ev));
});
t("po „locie” sklejamy tylko pozycję – obrót zrobiony w tym czasie zostaje", () => {
  const fix = new PoseFix();
  // przed błędem: robot w (1, -2), patrzy na wprost; w trakcie błędu człowiek obrócił się o 90° w prawo
  const good = { x: 1, z: -2, heading: 0 }, raw = { x: 4.7, z: 0.3, heading: Math.PI / 2 };
  fix.anchorPos(raw, good);
  const p = fix.pose(raw);
  assert.ok(Math.abs(p.x - 1) < 1e-6 && Math.abs(p.z + 2) < 1e-6, "pozycja sklejona");
  assert.ok(Math.abs(p.heading - Math.PI / 2) < 1e-6, "obrót z żyroskopu zachowany: " + p.heading.toFixed(2));
});
t("ocena widoku po zgubieniu: nowe miejsce / zgodny / poprawiony / kłóci się z mapą", () => {
  assert.equal(judgeView({ n: 100, known: 10, score0: -5, score: 0 }), "new");
  assert.equal(judgeView({ n: 100, known: 80, score0: 40, score: 42 }), "ok");
  assert.equal(judgeView({ n: 100, known: 80, score0: -20, score: 55, second: 30 }), "fix");
  assert.equal(judgeView({ n: 100, known: 80, score0: -20, score: 55, second: 50 }), "wait", "dwuznaczne");
  assert.equal(judgeView({ n: 100, known: 80, score0: -20, score: 55, second: 30 }, true), "wait", "wynik na krawędzi zakresu = niepewny");
  assert.equal(judgeView({ n: 100, known: 80, score0: -30, score: -10 }), "wait");
});
t("obrócony o 90° widok w znanym pokoju: dopasowanie go nie „naprawia” na siłę, mapowanie czeka", () => {
  const R = room(), map = new GridMap();
  for (let a = 0; a < 6.28; a += 0.2) for (const [x, z] of [[0,0],[-0.5,-0.8],[1,0]]) { const pts = R.scan({ x, z, heading: a }); for (let i = 0; i < pts.length; i += 2) map.addObstacle(pts[i], pts[i+1], 40); }
  for (let z = -1.9; z < 0.9; z += 0.05) for (let x = -1.9; x < 1.9; x += 0.05) if (map.occ[map.cell(x, z)] <= 0) map.addFree(x, z, 60);   // znana podłoga
  // prawdziwy widok z (1, 0) patrząc w prawo (ściana 1 m), wpisany tak, jakby robot patrzył na wprost (błąd 90°)
  const P0 = { x: 1, z: 0 }, local = R.scan({ ...P0, heading: Math.PI / 2 }), seen = [];
  for (let i = 0; i < local.length; i += 2) { const dx = local[i] - P0.x, dz = local[i + 1] - P0.z; seen.push(P0.x + dz, P0.z - dx); }   // obrót o -90°
  const o1 = { maxXY: 0.6, maxTh: 0.42, stepTh: 0.052 };
  const m = map.matchScan(seen, P0.x, P0.z, o1);
  const edge = Math.abs(m.dx) > o1.maxXY - 1e-6 || Math.abs(m.dz) > o1.maxXY - 1e-6 || Math.abs(m.dth) > o1.maxTh - o1.stepTh / 2;
  assert.equal(judgeView(m, edge), "wait", JSON.stringify({ ...m, edge }));
});
// kamera 15 cm nad podłogą, patrzy prosto przed siebie (-z), pionowy kadr; siatka klas 40 x 60
function fakeView() {
  const m = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0.15,0,1]), P = new Float32Array(16);
  P[0] = 1 / Math.tan(0.35); P[5] = 1 / Math.tan(0.55);   // ok. 40° x 63°
  return { m, P };
}
// do testu: dla piksela (u, v) – gdzie promień trafia w świat złożony z podłogi i przeszkody (pionowy prostokąt)
function castScene(view, u, v, box) {
  const { m, P } = view, xn = 2 * u - 1, yn = 1 - 2 * v, dx = (xn - P[8]) / P[0], dy = (yn - P[9]) / P[5];
  // przeszkoda: płaszczyzna z = -box.d, x w [x1, x2], wysokość y w [y1, y2]
  const t = box.d; const hx = dx * t, hy = 0.15 + dy * t;
  if (hx >= box.x1 && hx <= box.x2 && hy >= box.y1 && hy <= box.y2) return { cls: box.cls, d: t };
  if (dy < 0) { const tf = 0.15 / -dy; return { cls: 3, d: tf }; }   // podłoga (klasa 3)
  return { cls: 0, d: 6 };                                            // ściana daleko
}
function makeScene(box) {
  const view = fakeView(), lw = 40, lh = 60, cls = new Uint8Array(lw * lh), dep = new Float32Array(lw * lh);
  for (let j = 0; j < lh; j++) for (let i = 0; i < lw; i++) { const r = castScene(view, (i + 0.5) / lw, (j + 0.5) / lh, box); cls[j * lw + i] = r.cls; dep[j * lw + i] = r.d; }
  const depthAt = (u, v) => dep[Math.min(lh - 1, Math.floor(v * lh)) * lw + Math.min(lw - 1, Math.floor(u * lw))];
  return { view, lw, lh, cls, depthAt };
}
const FLOOR = new Set([3, 28]);
t("sprawdzenie drogi: pudełko na podłodze 0,8 m przed robotem", () => {
  const S = makeScene({ d: 0.8, x1: -0.15, x2: 0.15, y1: 0, y2: 0.2, cls: 41 });
  const r = freeAhead(S.cls, S.lw, S.lh, S.view, 0, { floorIds: FLOOR, depthAt: S.depthAt });
  assert.ok(Math.abs(r.free - 0.8) < 0.12, JSON.stringify(r));
});
t("sprawdzenie drogi: kanapa na nóżkach (prześwit 12 cm) 0,6 m przed robotem – podłoga pod nią nie myli", () => {
  const S = makeScene({ d: 0.6, x1: -0.8, x2: 0.8, y1: 0.12, y2: 0.45, cls: 23 });
  const r = freeAhead(S.cls, S.lw, S.lh, S.view, 0, { floorIds: FLOOR, depthAt: S.depthAt, robotH: 0.25 });
  assert.ok(Math.abs(r.free - 0.6) < 0.1 && r.why === "depth", JSON.stringify(r));
  const noDepth = freeAhead(S.cls, S.lw, S.lh, S.view, 0, { floorIds: FLOOR });
  assert.ok(noDepth.free > 1.5, "sama segmentacja widzi tylko podłogę pod kanapą: " + JSON.stringify(noDepth));
});
t("sprawdzenie drogi: stół wysoko (blat 70 cm) – robot pod nim przejedzie; sama podłoga – wolne", () => {
  const S = makeScene({ d: 0.7, x1: -0.6, x2: 0.6, y1: 0.68, y2: 0.75, cls: 15 });
  const r = freeAhead(S.cls, S.lw, S.lh, S.view, 0, { floorIds: FLOOR, depthAt: S.depthAt, robotH: 0.25 });
  assert.ok(r.free > 2, JSON.stringify(r));
});
t("sprawdzenie drogi: przeszkoda z boku poza pasem robota nie blokuje", () => {
  const S = makeScene({ d: 0.7, x1: 0.35, x2: 0.7, y1: 0, y2: 0.4, cls: 10 });
  const r = freeAhead(S.cls, S.lw, S.lh, S.view, 0, { floorIds: FLOOR, depthAt: S.depthAt });
  assert.ok(r.free > 2, JSON.stringify(r));
});
// widok ARCore: kamera w (x, h, z), patrzy w kierunku heading (rad, + w prawo), tilt° w górę, pionowy kąt widzenia 65°, kadr 3:4
const arView = (x, h, z, heading, tilt) => { const c = Math.cos(tilt * Math.PI / 180), s = Math.sin(tilt * Math.PI / 180), sh = Math.sin(heading), ch = Math.cos(heading), f = [sh * c, s, -ch * c], r = [ch, 0, sh], u = [-sh * s, c, ch * s], P = new Float32Array(16); P[5] = 1 / Math.tan(32.5 * Math.PI / 180); P[0] = P[5] / 0.75; return { m: Float32Array.from([...r, 0, ...u, 0, -f[0], -f[1], -f[2], 0, x, h, z, 1]), P }; };
t("AR: pochylenie i kąt widzenia z macierzy widoku", () => { const a = viewAngles(arView(0, 0, 0, 0.7, 5)); assert.ok(Math.abs(a.tiltDeg - 5) < 0.01 && Math.abs(a.vfovDeg - 65) < 0.01, JSON.stringify(a)); });
t("AR: odległość człowieka ze stóp na podłodze (nie z głębi ARCore)", () => {
  for (const d of [0.6, 1, 1.8, 3]) { const h = 0.4, T = Math.tan(32.5 * Math.PI / 180), y = (H) => 0.5 - Math.tan(Math.atan2(H - 0.25, d) - 5 * Math.PI / 180) / T / 2, g = boxGround({ x1: 0.4, x2: 0.6, y1: Math.max(0, y(1.2)), y2: y(0) }, arView(2, 7, 3, h, 5), 0.25); assert.ok(g && Math.abs(g.d / d - 1) < 0.02, `${d} -> ${g && g.d}`); assert.ok(Math.hypot(g.x - (2 + Math.sin(h) * d), g.z - (3 - Math.cos(h) * d)) < 0.05); }
  assert.ok(boxGround({ x1: 0.2, x2: 0.8, y1: 0, y2: 1 }, arView(0, 0, 0, 0, 5), 0.25).d < 0.55, "stopy pod kadrem = tuż obok"); assert.equal(boxGround({ x1: 0.4, x2: 0.6, y1: 0.1, y2: 0.4 }, arView(0, 0, 0, 0, 5), 0.25), null);
});
t("AR: model głębi z poprawką z podłogi trafia na mapę w dobrym miejscu, mimo ściskania odległości", () => {
  for (let seed = 1; seed < 6; seed++) { const W = new World({ boxes: [...walls(-3, 3, -4, 3), box(-0.4, 0.4, -1.4, -1, 0, 0.8)], seeker: { x: 9, z: 9 }, real: true, seed }), f = W.frame(), v = arView(0, 0.25, 0, 0, 5), c = { ...viewAngles(v), camHeight: 0.25, rays: 31, obstacleMaxH: 0.3 }, s = floorScan(f.gray, f.w, f.h, f.range, { ...c, depthFit: floorFit(f.gray, f.w, f.h, f.range, c) }), p = localToWorld(s.pts, v, 0), k = classifyPoints(p, 0.25, { floorY: 0 }, { camHeight: 0.25, cam: { x: 0, y: 0.25, z: 0 } });
    assert.ok(Math.abs(s.front - 1) < 0.2, "front " + s.front); let n = 0, ok = 0; for (let i = 0; i < k.near.length; i += 2) if (Math.abs(k.near[i]) < 0.3) { n++; if (Math.abs(k.near[i + 1] + 1) < 0.2) ok++; } assert.ok(n > 10 && ok / n > 0.9, `${ok}/${n}`); }
});
t("AR, sytuacja z logu: ARCore mówi „13 m”, a człowiek stoi tuż przed robotem -> stop i „Jestem!”, bez najechania", () => {
  for (const mode of ["gd", "stary"]) { const W = new World({ boxes: walls(-3, 3, -4, 3), seeker: { x: 0, z: -2.5 }, real: true }), b = new Brain({ useMind: false, camHeight: 0.25, tiltDeg: 5, vfovDeg: 65, hfovDeg: 51.1, stopDist: 0.35, slowDist: 0.8 }), free = { front: Infinity, leftFree: 3, rightFree: 3, unsure: true }, MV = { forward: [0.6, 0.6], slow: [0.35, 0.35], stop: [0, 0], forwardLeft: [0.3, 0.6], forwardRight: [0.6, 0.3] }; b.setMap(new GridMap()); b.command("come", 0, 0); let say = "", t = 0;
    for (; t < 30000 && b.state === "come"; t += 50) { const p = { x: W.r.x, z: W.r.z, heading: -W.r.yaw * Math.PI / 180 }, D = Math.hypot(W.r.x, W.r.z + 2.5), dets = W.dets().map((d) => ({ ...d, dist: mode === "gd" ? D : 13, w: { x: 0, z: mode === "gd" ? -2.5 : W.r.z - 13 }, ...(mode === "gd" ? { gd: D } : {}) })), r = b.update({ dets, scan: free, yaw: W.r.yaw, pose: p }, t); if (r.say) say = r.say; const m = r.motors || { l: (MV[r.move] || [0, 0])[0], r: (MV[r.move] || [0, 0])[1] }; if (t === 5000 && mode === "gd") assert.equal(r.move === "forward", false, "nic nie mierzy odległości -> jedzie powoli"); W.step(m, 0.05); }
    assert.equal(say, "Jestem!", mode + " " + t); const D = Math.hypot(W.r.x, W.r.z + 2.5); assert.ok(D > 0.4 && D < 1, `${mode}: stanął ${D.toFixed(2)} m od człowieka`); assert.equal(W.bumps, 0); }
});
console.log(fails ? `\n${fails} nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
