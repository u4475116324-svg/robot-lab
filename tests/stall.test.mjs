// „Silniki pracują, a robot stoi”: rozpoznanie z żyroskopu i obrazu oraz reakcja robota.
import assert from "node:assert/strict";
import { StallGuard, imageShift, rotateView } from "../js/stall.js";
import { Brain, CLS } from "../js/brain.js";
import { World, SCENES } from "./sim3d.mjs";
let fails = 0;
const t = (name, fn) => { try { fn(); console.log("ok  ", name); } catch (e) { fails++; console.log("FAIL", name, "\n     ", e.message); } };
const F = { l: 0.2, r: 0.2 }, free = { front: 3, leftFree: 3, rightFree: 2, freestAngle: 0 };
// jazda W prosto z prędkością mps (0 = zablokowany), kręcenie się yawRate°/s; zwraca czas alarmu albo null
function drive(scene, start, mps, { yawRate = 0, m = F, ms = 5000, walk = 0 } = {}) {
  const W = new World({ ...SCENES[scene], start }), g = new StallGuard(); g.tilt = W.tilt;
  for (let T = 0; T < ms + 1500; T += 50) {
    const on = T >= 1500, y = W.r.yaw * Math.PI / 180;
    if (on) { W.r.yaw += yawRate * 0.05; W.r.x -= Math.sin(y) * mps * 0.05; W.r.z -= Math.cos(y) * mps * 0.05; } if (walk) W.seeker = { x: W.seeker.x + walk * 0.05, z: W.seeker.z };
    if (T % 150 === 0) g.frame(W.image(), 48, 64, T, W.r.yaw);
    const r = g.update(T, on ? m : { l: 0, r: 0 }, W.r.yaw); if (r) return { t: T - 1500, kind: r };
  } return null;
}
t("zablokowany przy jeździe prosto: alarm w ok. 1–2 s", () => { for (const sc of Object.keys(SCENES)) { const a = drive(sc, { x: 0, z: 0.2, yaw: 160 }, 0); assert.ok(a && a.kind === "drive" && a.t < 2500, sc + " " + JSON.stringify(a)); } });
t("zablokowany, ale lekko się kręci, a obok ktoś przechodzi: też alarm", () => { const a = drive("kanapa w pokoju", { x: 0, z: 0, yaw: 30 }, 0, { yawRate: 4, walk: 0.3 }); assert.ok(a && a.t < 3000, JSON.stringify(a)); });
t("normalna jazda (także wolna) nie wywołuje alarmu", () => { for (const sc of ["kanapa w pokoju", "drzwi na korytarz", "fotel w rogu"]) for (const v of [0.15, 0.25]) assert.equal(drive(sc, { x: 0.9, z: -0.9, yaw: 180 }, v, { ms: 6000 }), null, sc + " " + v); });
t("postój bez pracy silników nie jest utknięciem", () => assert.equal(drive("kanapa w pokoju", { x: 0, z: 0, yaw: 180 }, 0, { m: { l: 0, r: 0 } }), null));
t("obrót w miejscu: kąt stoi = alarm, kąt się zmienia = nie", () => { const m = { l: -0.15, r: 0.15 }; const a = drive("kanapa w pokoju", { x: 0, z: 0, yaw: 0 }, 0, { m }); assert.ok(a && a.kind === "turn" && a.t < 1500); assert.equal(drive("kanapa w pokoju", { x: 0, z: 0, yaw: 0 }, 0, { m, yawRate: 60 }), null); });
t("korekta obrotu: po obrocie o 6° bez jazdy obraz się zgadza", () => { const A = [], B = []; for (let k = 0; k < 8; k++) { const W = new World({ ...SCENES["fotel w rogu"], start: { x: 0, z: 0, yaw: 45 * k } }), a = W.image(1); W.r.yaw += 6; const b = W.image(1), n = imageShift(a, b, 48, 64), r = imageShift(rotateView(a, 48, 64, 6, W.tilt), b, 48, 64); if (n != null) A.push(n); if (r != null) B.push(r); } const med = (x) => x.sort((p, q) => p - q)[x.length >> 1]; assert.ok(med(A) > 0.25, med(A)); assert.ok(med(B) < 0.2, med(B)); });
t("ciemno / gładka ściana: nie zgaduje", () => assert.equal(imageShift(new Float32Array(48 * 64).fill(20), new Float32Array(48 * 64).fill(21), 48, 64), null));
t("reakcja: stop, cofnięcie, obrót w wolniejszą stronę i dalej; trzeci raz = „Utknąłem!”", () => {
  const b = new Brain({ useMind: false }); b.command("find", 0, 0); const mv = []; let T = 0, said = [];
  for (let i = 0; i < 400 && b.state === "find"; i++) { T += 50; const r = b.update({ dets: [], scan: free, yaw: i * 3, stalled: T === 2000 || T === 6000 || T === 10000 ? "drive" : null }, T); mv.push(r.move); if (r.say) said.push(r.say); }
  assert.deepEqual([mv[39], mv[44], mv[54]], ["stop", "back", "turnLeftSlow"]); assert.ok(said.includes("Utknąłem!"), said.join()); assert.equal(b.state, "idle"); assert.ok(T <= 10000);
});
t("ręczne „do przodu” i sztuczki: po prostu stop", () => { for (const c of ["forward", "dance"]) { const b = new Brain(); b.command(c, 0, 0); const r = b.update({ dets: [], scan: free, stalled: "drive" }, 100); assert.equal(r.move, "stop"); assert.equal(b.state, "idle"); } });
t("oparł się o człowieka, do którego jechał = „Jestem!”", () => { const b = new Brain({ confirmHits: 1 }); b.command("come", 0, 0); const d = [{ cls: CLS.person, cx: 0, h: 0.68, bot: 0.9 }]; b.update({ dets: d, scan: free }, 50); assert.equal(b.update({ dets: d, scan: free, stalled: "drive" }, 100).say, "Jestem!"); });
console.log(fails ? `\n${fails} testów nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
