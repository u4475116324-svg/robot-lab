// Chowanie się bez ARCore: geometria kamery, skala głębi, mapa okolicy i całe przebiegi w symulowanym mieszkaniu 3D.
import assert from "node:assert/strict";
import { Brain, CLS, floorScan, floorScale, personDist } from "../js/brain.js";
import { HideMap, corridorFront } from "../js/hidemap.js";
import { World, runCommand, SCENES, room, box, chair, table } from "./sim3d.mjs";
let fails = 0;
const t = (name, fn) => { try { fn(); console.log("ok  ", name); } catch (e) { fails++; console.log("FAIL", name, "\n     ", e.message); } };
const cfg = { camHeight: 0.19, tiltDeg: 20.8, vfovDeg: 65, rays: 31, obstacleMaxH: 0.23, hfovDeg: 51.1 };
const at = (boxes, start = { x: 0, z: 0, yaw: 0 }, o = {}) => new World({ boxes, seeker: { x: 9, z: 9 }, start, noise: 0.01, ...o });
const scanOf = (W, c = {}) => { const f = W.frame(); return floorScan(f.gray, f.w, f.h, f.range, { ...cfg, depthScale: W.scale, ...c }, 1); };

t("odległość człowieka z logu robota: stopy przy 0,91 kadru, kamera 20,8° w górę -> ok. 1,5 m (nie 17 cm)", () => {
  const d = personDist({ h: 0.6, bot: 0.91 }, cfg); assert.ok(d > 1.3 && d < 1.9, d);
  const far = personDist({ h: 0.85, bot: 1 }, cfg); assert.ok(far > 0.9 && far < 2.5, "ze stopami poza kadrem, po głowie: " + far);
});
t("skala głębi z podłogi: odzyskuje prawdziwą skalę, a patrząc z bliska w ścianę nie zgaduje", () => {
  for (const scale of [0.35, 0.55, 1.1]) { const f = at(room(-3, 3, -4, 3), undefined, { scale }).frame(), s = floorScale(f.gray, f.w, f.h, f.range, cfg, 1); assert.ok(Math.abs(s / scale - 1) < 0.08, `${scale} -> ${s}`); }
  const f = at(room(-3, 3, -0.6, 3)).frame(); assert.equal(floorScale(f.gray, f.w, f.h, f.range, cfg, 1), null);
});
t("wysokość robota 20 cm: pod blat stołu wjedzie, niskie łóżko i szafka to przeszkoda", () => {
  const tab = scanOf(at([...room(-3, 3, -4, 3), box(-1, 1, -2, -1, 0.7, 0.74)])); assert.ok(tab.front > 2, "blat nie blokuje: " + tab.front);
  const bed = scanOf(at([...room(-3, 3, -4, 3), box(-1, 1, -2, -1, 0.12, 0.5)])); assert.ok(Math.abs(bed.front - 1) < 0.15, "łóżko z prześwitem 12 cm: " + bed.front);
  const low = scanOf(at([...room(-3, 3, -4, 3), box(-1, 1, -2, -1, 0.26, 0.5)])); assert.ok(low.front > 1.8, "łóżko z prześwitem 26 cm nie blokuje: " + low.front);
});
t("odwrócony znak pochylenia (stary błąd) nie widziałby szafki 0,5 m przed robotem", () => {
  const W = at([...room(-3, 3, -4, 3), box(-0.4, 0.4, -1, -0.5, 0, 0.22)]);
  assert.ok(Math.abs(scanOf(W).front - 0.5) < 0.1); assert.ok(!(scanOf(W, { tiltDeg: -20.8 }).front < 0.8));
});
t("pas przed robotem: noga krzesła na wprost blokuje, obok – nie", () => {
  const f = (x) => corridorFront(scanOf(at([...room(-3, 3, -4, 3), box(x - 0.02, x + 0.02, -0.5, -0.46, 0, 0.45)])).pts, 0.12, 0.23);
  assert.ok(f(0) < 0.6, f(0)); assert.ok(f(0.22) > 1, f(0.22));
});
t("mapa: cień za kanapą jest kryjówką, środek pokoju nie; człowiek nie jest zasłoną", () => {
  const W = at(SCENES["kanapa w pokoju"].boxes, { x: 0, z: 0, yaw: 180 }), m = new HideMap({}), S = { x: 0, z: -1.4 };
  for (const yaw of [80, 130, 180, 230, 280]) { W.r.yaw = yaw; for (let i = 0; i < 3; i++) m.integrate(scanOf(W).pts, 0, 0, yaw, 51.1, { seeker: S }); }
  assert.ok(m.hiddenFrac(-0.4, 2.6, S, 1.55) > 0.9); assert.ok(m.hiddenFrac(1.2, 1.0, S, 1.55) < 0.3);
  const b = m.best({ x: 0, z: 0 }, S); assert.ok(b && b.hidden >= 0.6 && b.z > 1.6, JSON.stringify(b && [b.x, b.z, b.hidden]));
});
for (const n of ["kanapa w pokoju", "drzwi na korytarz", "fotel w rogu"]) t("cały przebieg: " + n + " -> naprawdę schowany", () => {
  const W = new World({ ...SCENES[n], seed: 1 }), R = runCommand(W, "hide");
  assert.equal(R.says.at(-1), "Schowany…", R.says.join(" | ")); assert.ok(W.hiddenTruth() >= 0.6, "zasłonięty: " + W.hiddenTruth()); assert.equal(W.bumps, 0); assert.ok(R.t < 45, R.t);
});
t("robot 1,4× szybszy, niż zakładam: sam poprawia prędkość i dojeżdża", () => { const W = new World({ ...SCENES["drzwi na korytarz"], speedK: 1.4 }), R = runCommand(W, "hide"); assert.ok(R.b.speedK > 1.2, R.b.speedK); assert.ok(W.hiddenTruth() >= 0.6); });
t("pusty pokój: nie kłamie, że się schował", () => { const W = new World({ boxes: room(-1.8, 1.8, -2, 2.2), seeker: { x: 0, z: -1.4 } }), R = runCommand(W, "hide"); assert.equal(R.says.at(-1), "Nie mam się gdzie schować!", R.says.join(" | ")); });
t("po schowaniu: człowiek podchodzi -> „Znalazłeś mnie!”", () => {
  const W = new World({ ...SCENES["kanapa w pokoju"] }), R = runCommand(W, "hide");
  assert.equal(R.b.state, "hidden"); assert.equal(R.b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.9, bot: 1 }], scan: null, yaw: 0 }, 1e6).say, "Znalazłeś mnie!");
});
t("szukanie dalej działa w pokojach z meblami", () => { for (const n of ["stół i krzesła", "fotel w rogu"]) { const W = new World({ ...SCENES[n], start: { x: 0.3, z: 0.4, yaw: 180 } }), R = runCommand(W, "find", { maxS: 60 }); assert.equal(R.says.at(-1), "Jestem!"); assert.equal(W.bumps, 0); } });
t("bez głębi (model nie działa) kończy uczciwie, nie krąży bez końca", () => { const b = new Brain({ ...cfg, useMind: false }); b.command("hide", 0, 0); let s = [], y = 0, T = 0; for (; T < 90000 && b.state === "hide"; T += 50) { const r = b.update({ dets: [], scan: null, yaw: y }, T); if (/Left/.test(r.move)) y += 5; if (/Right/.test(r.move)) y -= 5; if (r.say) s.push(r.say); } assert.equal(b.state, "hidden"); assert.ok(T < 60000, T); });
void table; void chair;
console.log(fails ? `\n${fails} testów nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
