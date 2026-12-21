// Testy logiki robota w Node: komendy, skan na syntetycznej scenie, zachowania.
import assert from "node:assert/strict";
import { parseIntent, floorScan, Brain, DEFAULTS, CLS } from "../js/brain.js";

let fails = 0;
const t = (name, fn) => { try { fn(); console.log("ok  ", name); } catch (e) { fails++; console.log("FAIL", name, "\n     ", e.message); } };

/* --- komendy --- */
t("komendy po polsku", () => {
  const cases = {
    "Chodź do mnie": "come", "chodz tu": "come", "idź szukaj kota": "chase", "Goń kota!": "chase",
    "szukaj mnie": "find", "gdzie jesteś": "find", "Chowaj się": "hide", "schowaj sie": "hide",
    "STOP": "stop", "stój": "stop", "jedź prosto": "forward", "w lewo": "left", "skręć w prawo": "right",
    "do tyłu": "back", "obróć się": "turn", "stój, kot!": "stop", "dzień dobry": null,
  };
  for (const [txt, want] of Object.entries(cases)) assert.equal(parseIntent(txt), want, txt);
});

/* --- syntetyczna scena: podłoga + ściana --- */
// Renderuje mapę głębi (z wzdłuż osi kamery) dla kamery na wysokości camH, pochylonej o tiltDeg w górę.
function render({ w = 120, h = 160, camH = 0.15, tiltDeg = 15, vfovDeg = 65, wall = 1.2, wallSide = "all", box = null }) {
  const th = tiltDeg * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
  const f = h / 2 / Math.tan(vfovDeg * Math.PI / 360);
  const depth = new Float32Array(w * h);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    // kierunek promienia w układzie kamery (z=1), potem w świecie: F (przód), D (dół), X (prawo)
    const x = (u + 0.5 - w / 2) / f, y = (v + 0.5 - h / 2) / f, z = 1;
    const F = z * c + y * s, D = -z * s + y * c, X = x;
    let tBest = Infinity;
    if (D > 1e-6) tBest = Math.min(tBest, camH / D);                       // podłoga
    const wallHere = wallSide === "all" || (wallSide === "left" && X < 0) || (wallSide === "right" && X > 0);
    if (wall && F > 1e-6 && wallHere) {
      const tw = wall / F; const Xw = X * tw;
      if ((wallSide === "all") || (wallSide === "left" && Xw < 0) || (wallSide === "right" && Xw > 0)) tBest = Math.min(tBest, tw);
    }
    if (box && F > 1e-6) { // pudełko 20 cm wysokie na odległości box.d, szerokie |X|<box.half
      const tb = box.d / F, Xb = X * tb, hb = camH - D * tb;
      if (Math.abs(Xb) < box.half && hb >= 0 && hb <= 0.2) tBest = Math.min(tBest, tb);
    }
    depth[v * w + u] = Number.isFinite(tBest) ? tBest * z : 10;               // z-głębia = t * z
  }
  let lo = Infinity, hi = 0; for (const d of depth) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
  const gray = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) gray[i * 4] = Math.round((depth[i] - lo) / (hi - lo) * 255);
  return { gray, w, h, range: [lo, hi] };
}

const cfg = { ...DEFAULTS, camHeight: 0.15, tiltDeg: 15, vfovDeg: 65 };
t("ściana 1.2 m na wprost", () => {
  const r = render({ wall: 1.2 });
  const s = floorScan(r.gray, r.w, r.h, r.range, cfg, 2);
  assert.ok(Math.abs(s.front - 1.2) < 0.15, `front=${s.front.toFixed(2)}`);
  assert.ok(s.floorPts > 50, "widzi podłogę");
});
t("ściana 0.4 m = przeszkoda blisko", () => {
  const r = render({ wall: 0.4 });
  const s = floorScan(r.gray, r.w, r.h, r.range, cfg, 2);
  assert.ok(s.front < DEFAULTS.stopDist, `front=${s.front.toFixed(2)}`);
});
t("sama podłoga, ściana daleko (4 m) = wolno", () => {
  const r = render({ wall: 4 });
  const s = floorScan(r.gray, r.w, r.h, r.range, cfg, 2);
  assert.ok(s.front > 2, `front=${s.front.toFixed(2)}`);
});
t("pudełko 20 cm na 0.8 m", () => {
  const r = render({ wall: 4, box: { d: 0.8, half: 0.15 } });
  const s = floorScan(r.gray, r.w, r.h, r.range, cfg, 2);
  assert.ok(Math.abs(s.front - 0.8) < 0.15, `front=${s.front.toFixed(2)}`);
});
t("ściana po lewej -> wolniej po lewej", () => {
  const r = render({ wall: 0.6, wallSide: "left" });
  const s = floorScan(r.gray, r.w, r.h, r.range, cfg, 2);
  assert.ok(s.rightFree > s.leftFree, `L=${s.leftFree.toFixed(2)} R=${s.rightFree.toFixed(2)}`);
  assert.ok(s.freestAngle > 0, "najwolniej w prawo");
});
t("zły kąt pochylenia o 5° nie psuje odległości bardzo", () => {
  const r = render({ wall: 1.2, tiltDeg: 20 });
  const s = floorScan(r.gray, r.w, r.h, r.range, { ...cfg, tiltDeg: 15 }, 2);
  assert.ok(Math.abs(s.front - 1.2) < 0.35, `front=${s.front.toFixed(2)}`);
});

/* --- zachowania --- */
const free = { front: 3, leftFree: 3, rightFree: 3, freestAngle: 0 };
t("chodź: osoba po prawej -> obrót w prawo, potem prosto, potem Jestem", () => {
  const b = new Brain(); b.command("come", 0);
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: 0.6, h: 0.3 }], scan: free }, 100).move, "turnRight");
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: 0.05, h: 0.4 }], scan: free }, 200).move, "forward");
  const r = b.update({ dets: [{ cls: CLS.person, cx: 0.0, h: 0.85 }], scan: free }, 300);
  assert.equal(r.move, "stop"); assert.equal(r.say, "Jestem!"); assert.equal(b.state, "idle");
});
t("chodź: przeszkoda -> skręt w wolniejszą stronę", () => {
  const b = new Brain(); b.command("come", 0);
  const r = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.3 }], scan: { front: 0.3, leftFree: 0.5, rightFree: 2 } }, 100);
  assert.equal(r.move, "turnRight");
});
t("szukaj mnie: obrót, pauza po 45°, znalezienie", () => {
  const b = new Brain(); b.command("find", 0, 0);
  assert.equal(b.update({ dets: [], scan: free, yaw: 0 }, 100).move, "turnRight");
  assert.equal(b.update({ dets: [], scan: free, yaw: -50 }, 600).move, "stop");    // 45° -> pauza
  assert.equal(b.update({ dets: [], scan: free, yaw: -50 }, 1000).move, "stop");
  assert.equal(b.update({ dets: [], scan: free, yaw: -50 }, 1600).move, "turnRight"); // po pauzie dalej
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: -0.1, h: 0.3 }], scan: free, yaw: -60 }, 1700).move, "forward");
});
t("goń kota: ignoruje ludzi, kot dogoniony", () => {
  const b = new Brain(); b.command("chase", 0);
  const r1 = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.5 }], scan: free }, 100);
  assert.notEqual(r1.move, "forward", "nie jedzie do człowieka");
  const r2 = b.update({ dets: [{ cls: CLS.cat, cx: 0.0, h: 0.5 }], scan: free }, 200);
  assert.equal(r2.say, "Mam cię, kocie!");
});
t("goń kota: limit 30 s", () => {
  const b = new Brain(); b.command("chase", 0);
  const r = b.update({ dets: [], scan: free }, 31000);
  assert.equal(r.say, "Kot uciekł.");
});
t("chowaj się: odwrót, jazda, schowany przy przeszkodzie", () => {
  const b = new Brain(); b.command("hide", 0, 0);
  assert.match(b.update({ dets: [{ cls: CLS.person, cx: 0.3, h: 0.4 }], scan: free, yaw: 0 }, 100).move, /turn/);
  assert.match(b.update({ dets: [], scan: free, yaw: 130 }, 1500).move, /forward|slow/);
  const r = b.update({ dets: [], scan: { ...free, front: 0.3 }, yaw: 130 }, 3000);
  assert.equal(r.say, "Schowany…"); assert.equal(b.state, "hidden");
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.7 }], scan: free }, 4000).say, "Znalazłeś mnie!");
});
t("ręcznie: w lewo kończy się po 45°", () => {
  const b = new Brain(); b.command("left", 0, 10);
  assert.equal(b.update({ dets: [], scan: free, yaw: 30 }, 100).move, "turnLeft");
  assert.equal(b.update({ dets: [], scan: free, yaw: 56 }, 200).move, "stop");
});
t("ręcznie: prosto zatrzymuje się przed przeszkodą", () => {
  const b = new Brain(); b.command("forward", 0);
  const r = b.update({ dets: [], scan: { ...free, front: 0.3 } }, 100);
  assert.equal(r.move, "stop"); assert.equal(r.say, "Przeszkoda.");
});
t("stop przerywa wszystko", () => {
  const b = new Brain(); b.command("chase", 0); b.command("stop", 10);
  assert.equal(b.update({ dets: [{ cls: CLS.cat, cx: 0, h: 0.2 }], scan: free }, 20).move, "stop");
});

console.log(fails ? `\n${fails} testów nie przeszło` : "\nwszystkie testy OK");
process.exit(fails ? 1 : 0);
