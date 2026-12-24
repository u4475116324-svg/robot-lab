// Chowanie się bez ARCore: geometria kamery, skala głębi, mapa okolicy i całe przebiegi w symulowanym mieszkaniu 3D.
import assert from "node:assert/strict";
import { Brain, CLS, floorScan, floorFit, FitTracker, personDist } from "../js/brain.js";
import { HideMap, corridorFront } from "../js/hidemap.js";
import { World, runCommand, SCENES, FLATS, room, box, chair, table } from "./sim3d.mjs";
let fails = 0;
const t = (name, fn) => { try { fn(); console.log("ok  ", name); } catch (e) { fails++; console.log("FAIL", name, "\n     ", e.message); } };
const cfg = { camHeight: 0.25, tiltDeg: 5, vfovDeg: 65, rays: 31, robotH: 0.28, obstacleMaxH: 0.31, hfovDeg: 51.1 }, old = { ...cfg, camHeight: 0.19, tiltDeg: 20.8 };   // old: poprzedni uchwyt (kamera niżej, mocno w górę)
const at = (boxes, start = { x: 0, z: 0, yaw: 0 }, o = {}) => new World({ boxes, seeker: { x: 9, z: 9 }, start, noise: 0.01, camF: 0, ...o });
const scanF = (f, c) => floorScan(f.gray, f.w, f.h, f.range, { ...c, depthFit: floorFit(f.gray, f.w, f.h, f.range, c) || new FitTracker().prior });
const scanOf = (W, c = {}) => scanF(W.frame(), { ...cfg, tiltDeg: W.tilt, camHeight: W.camH, ...c });

t("odległość człowieka z logu robota: stopy przy 0,91 kadru, kamera 20,8° w górę -> ok. 1,5 m (nie 17 cm)", () => {
  const d = personDist({ h: 0.6, bot: 0.91 }, old); assert.ok(d > 1.3 && d < 1.9, d);
  const far = personDist({ h: 0.85, bot: 1 }, old); assert.ok(far > 0.85 && far < 2.5, "ze stopami poza kadrem, po głowie: " + far);
});
t("odległości z podłogi: odwraca ściskanie modelu (1/model = a + b/prawda), a patrząc z bliska w ścianę nie zgaduje", () => {
  for (const real of [false, true]) for (let seed = 1; seed < 7; seed++) { const W = at(room(-3, 3, -4, 3), undefined, { real, seed }), f = W.frame(), s = floorFit(f.gray, f.w, f.h, f.range, cfg), k = W.lastFit; assert.ok(s, "brak podłogi, seed " + seed); assert.ok(Math.abs(s.b / k.b - 1) < 0.2 && Math.abs(s.a - k.a) < 0.2 * k.b + 0.02, JSON.stringify([s, k])); }
  const f = at(room(-3, 3, -0.4, 3), undefined).frame(); assert.equal(floorFit(f.gray, f.w, f.h, f.range, cfg), null);
});
t("szafka 0,5 / 0,7 / 1 / 1,4 m przed robotem i ściana 4 m dalej: dobra odległość mimo ściskania", () => {
  for (const z of [0.5, 0.7, 1, 1.4]) for (let seed = 1; seed < 6; seed++) { const W = at([...room(-3, 3, -4, 3), box(-0.5, 0.5, -z - 0.4, -z, 0, 0.8)], undefined, { real: true, seed }), s = scanOf(W); assert.ok(z < 0.6 ? s.front > 0.25 && s.front < 0.62 : Math.abs(s.front / z - 1) < 0.25, `${z} m -> ${s.front}, seed ${seed}`); }
  for (let seed = 1; seed < 8; seed++) { const s = scanOf(at(room(-3, 3, -4, 3), undefined, { real: true, seed })); assert.ok(s.front > 2, `pusty pokój: ${s.front}, seed ${seed}`); }
});
t("przed samą ścianą (podłogi nie widać) nie myśli, że ma wolną drogę", () => { for (const z of [0.25, 0.35, 0.45]) for (let seed = 1; seed < 5; seed++) { const s = scanOf(at(room(-3, 3, -z, 3), undefined, { real: true, seed })); assert.ok(s.front < 0.6, `${z} -> ${s.front}`); } });
t("wysokość robota 28 cm: pod blat stołu wjedzie, niskie łóżko i szafka to przeszkoda", () => {
  const tab = scanOf(at([...room(-3, 3, -4, 3), box(-1, 1, -2, -1, 0.7, 0.74)])); assert.ok(tab.front > 2, "blat nie blokuje: " + tab.front);
  const bed = scanOf(at([...room(-3, 3, -4, 3), box(-1, 1, -2, -1, 0.12, 0.5)])); assert.ok(Math.abs(bed.front - 1) < 0.15, "łóżko z prześwitem 12 cm: " + bed.front);
  const low = scanOf(at([...room(-3, 3, -4, 3), box(-1, 1, -2, -1, 0.36, 0.6)])); assert.ok(low.front > 1.8, "łóżko z prześwitem 36 cm nie blokuje: " + low.front);
});
t("poprzedni uchwyt (20,8° w górę): podłogi przed robotem nie widać, więc szafka 0,5 m dalej to „stop albo bardzo blisko”", () => { for (let seed = 1; seed < 5; seed++) { const s = scanOf(at([...room(-3, 3, -4, 3), box(-0.6, 0.6, -1, -0.5, 0, 0.8)], undefined, { tilt: 20.8, camH: 0.19, real: true, seed })); assert.ok(s.front < 0.95, s.front); } });
t("pas przed robotem: noga krzesła na wprost blokuje, obok – nie", () => {
  const f = (x) => corridorFront(scanOf(at([...room(-3, 3, -4, 3), box(x - 0.02, x + 0.02, -0.5, -0.46, 0, 0.45)])).pts, 0.12, 0.23);
  assert.ok(f(0) < 0.6, f(0)); assert.ok(f(0.22) > 1, f(0.22));
});
t("mapa: cień za kanapą jest kryjówką, środek pokoju nie; człowiek nie jest zasłoną", () => {
  const W = at(SCENES["kanapa w pokoju"].boxes, { x: 0, z: 0, yaw: 180 }), m = new HideMap({ robotH: 0.28, camH: 0.25 }), S = { x: 0, z: -1.4 };
  for (const yaw of [80, 130, 180, 230, 280]) { W.r.yaw = yaw; for (let i = 0; i < 3; i++) m.integrate(scanOf(W).pts, 0, 0, yaw, 51.1, { seeker: S }); }
  assert.ok(m.hiddenFrac(-0.4, 2.6, S, 1.55) > 0.9); assert.ok(m.hiddenFrac(1.2, 1.0, S, 1.55) < 0.3);
  const b = m.best({ x: 0, z: 0 }, S); assert.ok(b && b.hidden >= 0.6 && b.z > 1.6, JSON.stringify(b && [b.x, b.z, b.hidden]));
});
for (const n of ["kanapa w pokoju", "drzwi na korytarz", "fotel w rogu"]) t("cały przebieg: " + n + " -> naprawdę schowany", () => {
  const W = new World({ ...SCENES[n], seed: 1 }), R = runCommand(W, "hide");
  assert.equal(R.says.at(-1), "Schowany…", R.says.join(" | ")); assert.ok(W.hiddenTruth() >= 0.6, "zasłonięty: " + W.hiddenTruth()); assert.equal(W.bumps, 0); assert.ok(R.t < 45, R.t);
});
t("robot 1,4× szybszy, niż zakładam: uczy się prawdziwej prędkości; przy zwykłej prędkości nic nie psuje", () => { const K = (sp) => ["drzwi na korytarz", "fotel i stół", "kanapa w pokoju"].map((n) => runCommand(new World({ ...SCENES[n], real: true, seed: 2, speedK: sp }), "hide").b.speedK), a = K(1.4), b = K(1); const m = (q) => q.reduce((x, y) => x + y) / q.length; assert.ok(m(a) > 1.05, a.join(" ")); assert.ok(Math.abs(m(b) - 1) < 0.1 && Math.max(...b) < 1.3, b.join(" ")); });
t("pusty pokój: nie kłamie, że się schował", () => { const W = new World({ boxes: room(-1.8, 1.8, -2, 2.2), seeker: { x: 0, z: -1.4 } }), R = runCommand(W, "hide"); assert.equal(R.says.at(-1), "Nie mam się gdzie schować!", R.says.join(" | ")); });
t("po schowaniu: człowiek podchodzi -> „Znalazłeś mnie!”", () => {
  const W = new World({ ...SCENES["kanapa w pokoju"] }), R = runCommand(W, "hide");
  assert.equal(R.b.state, "hidden"); assert.equal(R.b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.9, bot: 1 }], scan: null, yaw: 0 }, 1e6).say, "Znalazłeś mnie!");
});
t("po schowaniu widzi człowieka z daleka (więc sam jest widoczny): szuka lepszego miejsca, najwyżej 2 razy", () => {
  const W = new World({ ...SCENES["kanapa w pokoju"], real: true }), R = runCommand(W, "hide"), b = R.b; assert.equal(b.state, "hidden", R.says.join(" | ")); let s = null, T = R.t * 1000; for (let i = 0; i < 20 && b.state === "hidden"; i++) { T += 150; s = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.4, bot: 0.62, yaw: W.r.yaw }], scan: null, yaw: W.r.yaw }, T).say || s; } assert.equal(b.state, "hide"); assert.equal(s, "Oj, stąd mnie widać!");
});
t("szukanie dalej działa w pokojach z meblami", () => { for (const n of ["stół i krzesła", "fotel w rogu"]) { const W = new World({ ...SCENES[n], start: { x: 0.3, z: 0.4, yaw: 180 } }), R = runCommand(W, "find", { maxS: 60 }); assert.equal(R.says.at(-1), "Jestem!"); assert.equal(W.bumps, 0); } });
t("bez głębi (model nie działa) kończy uczciwie, nie krąży bez końca", () => { const b = new Brain({ ...cfg, useMind: false }); b.command("hide", 0, 0); let s = [], y = 0, T = 0; for (; T < 90000 && b.state === "hide"; T += 50) { const r = b.update({ dets: [], scan: null, yaw: y }, T); if (/Left/.test(r.move)) y += 5; if (/Right/.test(r.move)) y -= 5; if (r.say) s.push(r.say); } assert.equal(b.state, "hidden"); assert.ok(T < 60000, T); });
// warunki z prawdziwego logu (real): skala głębi pływa 0,25–0,6 z widokiem, cienkie nogi znikają, obrót szybszy i z bezwładnością
t("poprawka pożyczana między klatkami w podobnym kierunku", () => {
  const k = new FitTracker(), P = { a: 0.1, b: 0.2 }; assert.equal(k.next(null, 0, 0).sure, false); k.next(P, 0, 100);
  const q = k.next(null, 8, 600); assert.ok(q.sure && q.fit.b === 0.2); assert.equal(k.next(null, 60, 700).sure, false); assert.equal(k.next(null, 0, 5000).sure, false);
});
t("wjeżdża w przejście 45 cm między stołem a kanapą", () => {
  const boxes = SCENES["salon: stół 45 cm od kanapy"].boxes, W = at(boxes, { x: -0.87, z: -0.3, yaw: 180 }), m = new HideMap({ robotH: 0.28, camH: 0.25 }), c5 = cfg;
  for (const [x, z, y] of [[-0.87, -0.9, 180], [-0.87, -0.9, 200], [-0.87, -0.9, 160], [-0.87, -0.3, 180], [-0.87, -0.3, 200], [-0.87, -0.3, 160]]) { W.r = { x, z, yaw: y }; for (let i = 0; i < 3; i++) { const f = W.frame(); m.integrate(scanF(f, c5).pts, x, z, y, 51.1); } }
  const s = m.route({ x: -0.87, z: -0.3 }, { x: -0.87, z: 1.7 }, { radius: 0.12, under: false }); assert.ok(s && Math.abs(s.z - 1.7) < 0.35, JSON.stringify(s && [s.x, s.z])); assert.ok(s.path.every((p) => p.x > -1.1 && p.x < -0.65), "jedzie przejściem, a nie dookoła");
});
t("krzesła i stoły omija w całości, a z opcją „wjeżdżaj pod” – nie", () => {
  const W = at([...room(-2, 2, -3, 2), ...table(-0.6, 0.6, -1.8, -0.9)], undefined), m = new HideMap({ robotH: 0.28, camH: 0.25 }); for (let i = 0; i < 4; i++) { const f = W.frame(); m.integrate(scanF(f, cfg).pts, 0, 0, 0, 51.1); }
  const go = (under) => m.route({ x: 0, z: 0 }, { x: 0, z: -2.3 }, { under }), inside = (s) => s && s.path.some((p) => Math.abs(p.x) < 0.45 && p.z < -1.05 && p.z > -1.65);
  assert.ok(inside(go(true))); assert.ok(!inside(go(false)));
});
for (const n of ["kanapa w pokoju", "drzwi na korytarz", "stół i krzesła"]) t("prawdziwe warunki z logu: " + n + " -> schowany (min. 2 z 3 prób), bez kłamstwa", () => { let ok = 0; const say = []; for (const seed of [1, 2, 3]) { const W = new World({ ...SCENES[n], real: true, seed }), R = runCommand(W, "hide"), h = W.hiddenTruth(); if (h >= 0.5) ok++; say.push(R.says.at(-1) + " " + h.toFixed(2)); } assert.ok(ok >= 2, say.join(" | ")); });
for (const n of Object.keys(FLATS)) t("szukanie zwiedza mieszkanie: " + n, () => { const W = new World({ ...FLATS[n], real: true, seed: 1, start: { x: 0, z: -0.3, yaw: 80 } }), R = runCommand(W, "find", { maxS: 200 }); assert.equal(R.says.at(-1), "Jestem!", R.says.join(" | ")); assert.ok(Math.hypot(W.r.x - W.seeker.x, W.r.z - W.seeker.z) < 1); });
t("przejście 45 cm między stołem a kanapą: wjeżdża i się nie klinuje", () => { let inN = 0, hid = 0; for (const seed of [1, 2, 3]) { const W = new World({ ...SCENES["salon: stół 45 cm od kanapy"], real: true, seed }), R = runCommand(W, "hide", { maxS: 130 }); if (W.path.some((p) => p[0] < -0.6 && p[0] > -1.1 && p[1] > 0.8)) inN++; if (W.hiddenTruth() >= 0.5) hid++; assert.notEqual(R.says.at(-1), "Utknąłem!"); } assert.ok(inN >= 1, "przejechał " + inN); assert.ok(hid >= 2, "schowany " + hid); });
t("zwiedzanie: ogląda całe mieszkanie i wraca na start", () => { for (const n of ["człowiek w pokoju obok", "człowiek w sypialni"]) { const W = new World({ ...FLATS[n], seeker: { x: 30, z: 30 }, real: true, seed: 1, start: { x: 0, z: -0.3, yaw: 80 } }), R = runCommand(W, "explore", { maxS: 600 }), e = R.evs.find((q) => q.ev === "explore-end"); assert.ok(e, "nie skończył: " + R.says.join(" | ")); console.log("     ", n + ":", e.area, "m², przystanków", e.stops, "czas", Math.round(R.t), "s, od startu", Math.hypot(W.r.x, W.r.z + 0.3).toFixed(2), "m, stuknięcia", W.bumps, "|", R.says.at(-1)); assert.ok(Math.hypot(W.r.x, W.r.z + 0.3) < 0.9, "nie wrócił"); assert.ok(W.path.some((p) => p[0] > 2.3), "nie wszedł do drugiego pokoju"); } });
t("człowiek wchodzi w drogę przy zwiedzaniu: robot nigdy na niego nie najeżdża", () => { for (const seed of [1, 3]) { const W = new World({ ...FLATS["człowiek w pokoju obok"], seeker: { x: 0.1, z: -1 }, real: true, seed, start: { x: 0, z: -0.3, yaw: 0 } }); let n = 0; const R = runCommand(W, "explore", { maxS: 90, onStep: () => { if (++n % 80 === 0) { const y = W.r.yaw * Math.PI / 180; W.seeker = { x: W.r.x - Math.sin(y) * 0.55, z: W.r.z - Math.cos(y) * 0.55 }; } } }); assert.equal(W.bumps, 0); assert.ok(R.says.includes("Stoisz mi na drodze."), R.says.join(" | ")); } });
t("rzecz zasłaniająca dół kadru: „0,34 m” to nie pomiar, liczy się ostatnia prawdziwa odległość minus przejechana droga", () => { const b = new Brain({ ...cfg }); b.hz = { clear: null, map: new HideMap({}) }; const at = (z) => ({ x: 0, z });
  assert.equal(b.nearFront(0.34, 0.45, at(0), 0), 0.15); assert.equal(b.nearFront(0.6, 0.45, at(0), 0), 0.6); assert.ok(Math.abs(b.nearFront(0.34, 0.45, at(-0.3), 0) - 0.3) < 1e-6); assert.ok(Math.abs(b.nearFront(0.34, 0.45, at(-0.4), 0) - 0.2) < 1e-6); assert.equal(b.nearFront(0.34, 0.45, at(-0.4), 40), 0.15); assert.equal(b.nearFront(Infinity, 0.45, at(0), 0), Infinity); });
t("szyba, której kamera nie widzi: po uderzeniu zamyka cały pas i nie próbuje w tym samym miejscu bez końca", () => { const w = (a, b, c, d) => box(a, b, c, d, 0, 2.5, "ściana"), B = [w(-2.1, -2, -2, 2), w(2, 2.1, -2, 2), w(-2, 2, 2, 2.1), w(-2, -0.8, -2.1, -2), w(0.8, 2, -2.1, -2), box(-0.8, 0.8, -2.06, -2, 0, 2.4, "szyba"), w(-2, 2, -4.6, -4.5), w(-2.1, -2, -4.5, -2), w(2, 2.1, -4.5, -2), box(-1.9, -1, -1, 0.4, 0, 0.8, "kanapa")];
  for (const seed of [1, 2, 3]) { const W = new World({ boxes: B, seeker: { x: 30, z: 30 }, real: true, seed, start: { x: 0, z: 0.5, yaw: 0 } }), R = runCommand(W, "explore", { maxS: 150 }), n = R.evs.filter((e) => e.ev === "stall" && e.kind === "drive").length; assert.ok(n <= 4, "uderzeń " + n); } });
t("„chodź” = idzie za człowiekiem: rusza za nim, gdy ten odejdzie, „Jestem!” mówi raz, nie najeżdża, „stop” kończy", () => {
  for (const seed of [1, 2]) { const W = new World({ boxes: room(-3, 3, -3, 3), seeker: { x: 0, z: -1.8 }, real: true, seed }), P = [[1.6, -1.8], [1.6, 1.2], [-1.4, 1.2]]; let k = 0, T0 = 0, near = 0; const st = [];
    // człowiek czeka 4 s, potem idzie 0,5 m/s do następnego punktu
    const R = runCommand(W, "come", { maxS: 90, follow: true, onStep: (b, r, t) => { const s = W.seeker, d = Math.hypot(W.r.x - s.x, W.r.z - s.z); if (b.state === "follow" && d < 1.3) { if (!T0) { T0 = t; near++; st.push(d.toFixed(2)); } } if (T0 && t - T0 > 4000 && k < P.length) { const [x, z] = P[k], L = Math.hypot(x - s.x, z - s.z); if (L < 0.03) { k++; T0 = 0; } else { const q = Math.min(L, 0.025) / L; W.seeker = { x: s.x + (x - s.x) * q, z: s.z + (z - s.z) * q }; } } } });
    assert.ok(near >= 3, "doszedł do człowieka " + near + " razy, " + R.b.state + " " + R.says.join(" | ")); assert.equal(R.says.filter((q) => q === "Jestem!").length, 1); assert.ok(W.bumps < 20, "stuknięcia " + W.bumps); R.b.command("stop", 1e6, 0); assert.equal(R.b.state, "idle"); assert.equal(R.b.follow, null); }
});
t("obrót w stronę tego, kto się ruszył: właściwy kąt, w miejscu, i koniec", () => { for (const deg of [20, -20, 40, -12]) { const W = new World({ boxes: room(-3, 3, -3, 3), seeker: { x: 9, z: 9 }, real: true }); let on = false; const R = runCommand(W, "find", { maxS: 8, follow: true, onStep: (b, r, t) => { if (!on) { on = true; b.turnBy(deg, t, W.r.yaw); } } }), y = W.r.yaw; assert.equal(R.b.state, "idle"); assert.ok(Math.abs(y - deg) < 12, deg + " -> " + y.toFixed(0)); assert.ok(Math.hypot(W.r.x, W.r.z) < 0.03); assert.ok(R.t < 4); } });
t("Baba Jaga tyłem: obrót o ok. 180° i z powrotem w to samo miejsce; kołysanie trzyma przód", () => { for (const seed of [1, 2]) { const W = new World({ boxes: room(-3, 3, -3, 3), seeker: { x: 9, z: 9 }, real: true, seed }); let st = 0, away = 0, home = 0, sway = 0; runCommand(W, "find", { maxS: 25, follow: true, onStep: (b, r, t) => { const y = W.r.yaw; if (!st) { st = 1; b.turnBy(176, t, y, 7000); } else if (st === 1 && b.state === "idle") { st = 2; away = y; b.turnBy(((0 - y + 180) % 360 + 360) % 360 - 180, t, y, 7000); } else if (st === 2 && b.state === "idle") { st = 3; home = y; b.startSway(0, t, y); } else if (st === 3) sway = Math.max(sway, Math.abs(((y + 180) % 360 + 360) % 360 - 180)); b.st = st; } }); const w = (a) => Math.abs(((a + 180) % 360 + 360) % 360 - 180); assert.equal(st, 3); assert.ok(w(away) > 160, "tył " + away); assert.ok(w(home) < 14, "przód " + home); assert.ok(sway < 32, "kołysanie " + sway); assert.ok(Math.hypot(W.r.x, W.r.z) < 0.05); } });
t("szukanie: duży model pytany najwyżej raz i dopiero, gdy nie ma dokąd jechać", () => {
  const W = new World({ boxes: room(-1.5, 1.5, -1.5, 1.5), seeker: { x: 9, z: 9 } }), asks = []; const R = runCommand(W, "find", { maxS: 200, cfg: { useMind: true }, onStep: (b, r, T) => { if (r.need && !r.need.waiting) { asks.push(T); b.setMindResult({ visible: false, direction: "none" }); } } });
  assert.ok(asks.length <= 1, "pytań: " + asks.length); assert.match(R.says.at(-1), /nie mogę cię znaleźć/);
});
console.log(fails ? `\n${fails} testów nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
