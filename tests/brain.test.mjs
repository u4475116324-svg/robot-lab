// Testy logiki robota w Node: komendy, skan na syntetycznej scenie, zachowania.
import assert from "node:assert/strict";
import { parseIntent, parseCommand, matchCommand, floorScan, scanFromPoints, Brain, DEFAULTS, CLS, segSummary } from "../js/brain.js";
import { GridMap } from "../js/map.js";

let fails = 0;
const t = (name, fn) => { try { fn(); console.log("ok  ", name); } catch (e) { fails++; console.log("FAIL", name, "\n     ", e.message); } };

/* --- komendy --- */
t("komendy po polsku", () => {
  const cases = {
    "Chodź do mnie": "come", "chodz tu": "come", "idź szukaj kota": "chase", "Goń kota!": "chase",
    "szukaj mnie": "find", "gdzie jesteś": "where", "co widzisz?": "look", "Chowaj się": "hide", "schowaj sie": "hide",
    "STOP": "stop", "stój": "stop", "jedź prosto": "forward", "w lewo": "left", "skręć w prawo": "right",
    "do tyłu": "back", "obróć się": "turn", "stój, kot!": "stop", "dzień dobry": "greet", "jak tam pogoda": null,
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
  const b = new Brain({ confirmHits: 1 }); b.command("come", 0);
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: 0.75, h: 0.3 }], scan: free }, 100).move, "turnRightSlow");
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: 0.05, h: 0.4 }], scan: free }, 200).move, "forward");
  const r = b.update({ dets: [{ cls: CLS.person, cx: 0.0, h: 0.85 }], scan: free }, 300);
  assert.equal(r.move, "stop"); assert.equal(r.say, "Jestem!"); assert.equal(b.state, "idle");
});
t("chodź: przeszkoda -> skręt w wolniejszą stronę", () => {
  const b = new Brain({ confirmHits: 1 }); b.command("come", 0);
  const r = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.3 }], scan: { front: 0.3, leftFree: 0.5, rightFree: 2 } }, 100);
  assert.equal(r.move, "turnRight");
});
t("szukaj mnie: wolny obrót, pauza po 30°, znalezienie", () => {
  const b = new Brain({ confirmHits: 1, useMind: false }); b.command("find", 0, 0);
  assert.equal(b.update({ dets: [], scan: free, yaw: 0 }, 100).move, "turnRightSlow");
  assert.equal(b.update({ dets: [], scan: free, yaw: -32 }, 600).move, "stop");    // 30° -> pauza
  assert.equal(b.update({ dets: [], scan: free, yaw: -32 }, 1500).move, "stop");   // pauza 1,2 s
  assert.equal(b.update({ dets: [], scan: free, yaw: -32 }, 1900).move, "turnRightSlow"); // po pauzie dalej
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: -0.1, h: 0.3 }], scan: free, yaw: -60 }, 1700).move, "forward");
});
t("goń kota: ignoruje ludzi, kot dogoniony", () => {
  const b = new Brain({ confirmHits: 1 }); b.command("chase", 0);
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
t("chowaj się bez mapy: najpierw odwrót od szukającego, potem jazda; po schowaniu „Znalazłeś mnie!”", () => {
  const b = new Brain({ useMind: false }); b.command("hide", 0, 0);
  assert.match(b.update({ dets: [{ cls: CLS.person, cx: 0.3, h: 0.4 }], scan: free, yaw: 0 }, 100).move, /turn/);
  let t = 100, yaw = 0, r, drove = false;
  for (let i = 0; i < 1200 && b.state === "hide"; i++) {   // bez mebli: eksploracja od szukającego i sprawdzanie
    t += 50; if (r) { if (/Left/.test(r.move)) yaw += 5; if (/Right/.test(r.move)) yaw -= 5; if (/forward|slow/.test(r.move)) drove = true; }
    const front = b.sub === "check" ? 0.5 : 3;   // patrząc na szukającego: przeszkoda blisko = zasłania
    r = b.update({ dets: [], detsFresh: i % 5 === 0, scan: { ...free, front }, yaw }, t);
  }
  assert.equal(b.state, "hidden", "stan=" + b.state + " sub=" + b.sub);
  assert.ok(drove, "jechał");
  assert.equal(b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.7 }], scan: free }, t + 100).say, "Znalazłeś mnie!");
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
  const b = new Brain({ confirmHits: 1 }); b.command("chase", 0); b.command("stop", 10);
  assert.equal(b.update({ dets: [{ cls: CLS.cat, cx: 0, h: 0.2 }], scan: free }, 20).move, "stop");
});


/* --- nowe komendy --- */
t("komendy z miejscem", () => {
  assert.deepEqual(parseCommand("to jest kuchnia"), { intent: "remember", arg: "kuchnia" });
  assert.deepEqual(parseCommand("Zapamiętaj to jako kryjówka"), { intent: "remember", arg: "kryjowka" });
  assert.deepEqual(parseCommand("jedź do kuchni"), { intent: "goto", arg: "kuchni" });
  assert.deepEqual(parseCommand("wracaj do bazy"), { intent: "goto", arg: "bazy" });
  assert.equal(parseCommand("jedź do kota").intent, "chase");
  assert.equal(parseCommand("podjedź do mnie").intent, "come");
});

/* --- mapa --- */
function roomMap() {
  // dwa pokoje 3x3 m rozdzielone ścianą z = -3 z drzwiami w x ∈ [0.5, 1.3]; podłoga znana jako wolna
  const m = new GridMap(20, 0.05);
  for (let x = -1.5; x <= 1.5; x += 0.05) for (let z = -6; z <= 1; z += 0.05) m.addFree(x, z, 50);
  for (let x = -1.5; x <= 1.5; x += 0.025) if (!(x > 0.5 && x < 1.3)) for (let k = 0; k < 4; k++) m.addObstacle(x, -3, 40);
  for (let z = -6; z <= 1; z += 0.025) { m.addObstacle(-1.55, z, 100); m.addObstacle(1.55, z, 100); }
  return m;
}
t("mapa: trasa przez drzwi", () => {
  const m = roomMap();
  const p = m.plan({ x: -1, z: 0 }, { x: -1, z: -5 });
  assert.ok(p && p.length >= 3, "jest trasa");
  assert.ok(p.some((q) => Math.abs(q.z + 3) < 0.4 && q.x > 0.4 && q.x < 1.4), "przechodzi przez drzwi: " + JSON.stringify(p));
});
t("mapa: nazwy miejsc z odmianą", () => {
  const m = new GridMap(); m.setPlace("kuchnia", 1, 1); m.setPlace("baza", 0, 0); m.setPlace("sypialnia", 3, 3);
  assert.equal(m.findPlace("kuchni").name, "kuchnia");
  assert.equal(m.findPlace("bazy").name, "baza");
  assert.equal(m.findPlace("sypialni").name, "sypialnia");
  assert.equal(m.findPlace("łazienki"), null);
  const back = GridMap.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
  assert.equal(back.findPlace("kuchni").x, 1);
});
t("mapa: granica niezbadanego terenu", () => {
  const m = new GridMap(); for (let x = -1; x <= 1; x += 0.05) for (let z = -1; z <= 1; z += 0.05) m.addFree(x, z, 50);
  const f = m.frontiers({ x: 0, z: 0 }, { minDist: 0.5 });
  assert.ok(f.length > 0 && f.every((p) => Math.max(Math.abs(p.x), Math.abs(p.z)) > 0.6), "na skraju");
});

/* --- jazda po mapie (symulacja ruchu) --- */
function simulate(b, pose, steps, { dets = () => [], scanFn = () => free, mind = null } = {}) {
  let t = 0, r, says = [];
  for (let i = 0; i < steps; i++) {
    t += 200;
    r = b.update({ dets: dets(pose), scan: scanFn(pose), yaw: -pose.heading * 180 / Math.PI, pose: { ...pose } }, t);
    if (r.say) says.push(r.say);
    if (r.need && !r.need.waiting && mind) setTimeout0(() => b.setMindResult(mind(pose)));
    flushTimers();
    const m = r.move, sp = { forward: 0.06, slow: 0.04, forwardLeft: 0.04, forwardRight: 0.04 }[m] || 0;
    if (/Left/.test(m)) pose.heading -= m === "turnLeft" ? 0.2 : 0.06;
    if (/Right/.test(m)) pose.heading += m === "turnRight" ? 0.2 : 0.06;
    pose.x += Math.sin(pose.heading) * sp; pose.z -= Math.cos(pose.heading) * sp;
    if (b.state === "idle" || b.state === "hidden") break;
  }
  return { t, says, r };
}
let timers = []; const setTimeout0 = (f) => timers.push(f); const flushTimers = () => { const q = timers; timers = []; q.forEach((f) => f()); };

t("jedź do kuchni w drugim pokoju", () => {
  const m = roomMap(); m.setPlace("kuchnia", -1, -5);
  const b = new Brain({}, m), pose = { x: -1, z: 0, heading: 0 };
  b.goto(m.findPlace("kuchni"), 0, 0);
  const { says } = simulate(b, pose, 1500);
  assert.ok(Math.hypot(pose.x + 1, pose.z + 5) < 0.5, `dojechał? pose=${pose.x.toFixed(2)},${pose.z.toFixed(2)}`);
  assert.ok(says.includes("Jestem: kuchnia."), says.join(" | "));
});
t("szukaj mnie po mieszkaniu: sprawdza drugi pokój i znajduje", () => {
  const m = roomMap(); m.setPlace("salon", 0, 0); m.setPlace("sypialnia", -0.5, -5);
  const b = new Brain({ useMind: false }, m), pose = { x: 0, z: 0, heading: 0 };
  b.command("find", 0, 0);
  const person = { x: -1, z: -5.6 };
  const dets = (p) => { // osoba widoczna, gdy jest w tym samym pokoju i w polu widzenia
    if (p.z > -3) return [];
    const a = Math.atan2(person.x - p.x, -(person.z - p.z)) - p.heading, w = Math.atan2(Math.sin(a), Math.cos(a));
    const d = Math.hypot(person.x - p.x, person.z - p.z);
    return Math.abs(w) < 0.45 ? [{ cls: CLS.person, cx: w / 0.45, h: Math.min(1, 0.5 / d) }] : [];
  };
  const { says } = simulate(b, pose, 4000, { dets });
  assert.ok(says.some((s) => /Sprawdzę: sypialnia/.test(s)), says.join(" | "));
  assert.ok(says.includes("Jestem!"), says.join(" | "));
});
t("szukanie pyta VLM po obrocie i skręca tam, gdzie wskazał", () => {
  const b = new Brain({ useMind: true }), pose = { x: 0, z: 0, heading: 0 };
  b.command("find", 0, 0);
  let asked = 0;
  const { says } = simulate(b, pose, 400, { mind: () => { asked++; return { visible: true, direction: "left" }; } });
  assert.ok(asked >= 1, "zapytał VLM");
  assert.ok(says.includes("Hmm… popatrzę uważniej."), says.join(" | "));
});
t("chowaj się z mapą: ucieka do innego pokoju", () => {
  const m = roomMap(); m.setPlace("salon", 0, 0); m.setPlace("sypialnia", -0.5, -5);
  const b = new Brain({ useMind: false }, m), pose = { x: 0, z: 0, heading: 0 };
  b.command("hide", 0, 0);
  const { says } = simulate(b, pose, 3000, { scanFn: (p) => ({ ...free, front: p.z < -4.8 ? 0.25 : 3 }) });
  assert.ok(says.some((s) => /Uciekam: sypialnia/.test(s)), says.join(" | "));
  assert.ok(pose.z < -3.5, "jest w drugim pokoju: z=" + pose.z.toFixed(2));
  assert.equal(b.state, "hidden");
});
t("skan z punktów 3D: przeszkoda na wprost 1 m", () => {
  const pts = new Float32Array([0, -1, 0.1, -1, -0.1, -1]);
  const s = scanFromPoints(pts, { x: 0, z: 0, heading: 0 }, 1.0);
  assert.ok(Math.abs(s.front - 1) < 0.05, "front=" + s.front);
  const s2 = scanFromPoints(pts, { x: 0, z: 0, heading: Math.PI / 2 }, 1.0);
  assert.equal(s2.front, Infinity, "po obrocie w prawo nie widzi");
});

t("pojedyncza pomyłka detekcji nie uruchamia pościgu", () => {
  const b = new Brain({ useMind: false }); b.command("chase", 0);
  const r1 = b.update({ dets: [{ cls: CLS.cat, cx: 0, h: 0.3 }], scan: free }, 100);
  assert.notEqual(r1.sub, "approach", "po jednej klatce jeszcze nie jedzie do „kota”");
  b.update({ dets: [{ cls: CLS.cat, cx: 0, h: 0.3 }], scan: free }, 300);
  const r3 = b.update({ dets: [{ cls: CLS.cat, cx: 0, h: 0.3 }], scan: free }, 500);
  assert.equal(r3.sub, "approach", "po trzech klatkach – tak");
});
t("trzyma się tego samego celu (numer śledzenia)", () => {
  const b = new Brain({ confirmHits: 1 }); b.command("come", 0);
  b.update({ dets: [{ cls: CLS.person, id: 7, cx: 0.5, h: 0.3 }], scan: free }, 100);
  const r = b.update({ dets: [{ cls: CLS.person, id: 7, cx: 0.5, h: 0.3 }, { cls: CLS.person, id: 9, cx: -0.6, h: 0.5 }], scan: free }, 200);
  assert.match(r.move, /Right/, "nadal skręca do osoby nr 7, choć nr 9 jest większa");
});

t("fałszywa „ściana” w poprzek przejechanej drogi nie blokuje trasy (ślad)", () => {
  const m = roomMap();
  for (let x = -9.9; x <= 9.9; x += 0.025) if (Math.abs(x) > 1.5) for (let k = 0; k < 4; k++) m.addObstacle(x, -3, 40);  // ściana przez całe mieszkanie
  for (let x = 0.5; x <= 1.3; x += 0.025) for (let k = 0; k < 6; k++) m.addObstacle(x, -3, 40);   // szum zamyka drzwi
  assert.equal(m.planOnce({ x: -1, z: 0 }, { x: -1, z: -5 }), null, "bez śladu – brak trasy (jak w logu)");
  for (let z = 0; z >= -5; z -= 0.1) m.addTrail(z > -2.5 || z < -3.5 ? -1 : 0.9, z);              // robot tamtędy przejechał
  for (let x = -1; x <= 0.9; x += 0.1) { m.addTrail(x, -2.5); m.addTrail(x, -3.5); }
  assert.ok(m.plan({ x: -1, z: 0 }, { x: -1, z: -5 }), "ze śladem – trasa jest");
});
t("VLM mówi „kot po prawej”, YOLO kota nie widzi -> robot jedzie sprawdzić inny pokój", () => {
  const m = roomMap(); m.setPlace("salon", 0, 0); m.setPlace("sypialnia", -0.5, -5);
  const b = new Brain({ useMind: true }, m), pose = { x: 0, z: 0, heading: 0 };
  b.command("chase", 0);
  let asked = 0;
  const { says } = simulate(b, pose, 2500, { mind: () => { asked++; return { visible: true, direction: "right" }; } });
  assert.ok(says.some((x) => /Sprawdzę: sypialnia/.test(x)), "pojechał do sypialni: " + says.join(" | "));
  assert.ok(asked <= b.visited.length + 1, `najwyżej jedno pytanie na przystanek (pytań: ${asked}, przystanków: ${b.visited.length})`);
});


t("cel z położeniem w pokoju: kierowanie według pozycji, płynnie między detekcjami", () => {
  const b = new Brain({ confirmHits: 1, useMind: false }), pose = { x: 0, z: 0, heading: 0 };
  b.command("chase", 0);
  const cat = { x: 1.5, z: -2 };   // kot z przodu po prawej
  // detekcja tylko co 5. krok (wolne YOLO), decyzje co krok
  const det = (p, i) => i % 5 ? [] : [{ cls: CLS.cat, cx: 0.3, h: 0.2, w: { ...cat } }];
  let t = 0, i = 0, r, says = [];
  for (; i < 300 && b.state === "chase"; i++) {
    t += 100; r = b.update({ dets: det(pose, i), scan: free, yaw: 0, pose: { ...pose } }, t);
    if (r.say) says.push(r.say);
    const m = r.move, sp = { forward: 0.06, slow: 0.04, forwardLeft: 0.04, forwardRight: 0.04 }[m] || 0;
    if (/Left/.test(m)) pose.heading -= m === "turnLeft" ? 0.2 : 0.06;
    if (/Right/.test(m)) pose.heading += m === "turnRight" ? 0.2 : 0.06;
    pose.x += Math.sin(pose.heading) * sp; pose.z -= Math.cos(pose.heading) * sp;
  }
  assert.ok(says.includes("Mam cię, kocie!"), says.join(" | "));
  assert.ok(Math.hypot(pose.x - cat.x, pose.z - cat.z) < 0.6, "dojechał do kota: " + pose.x.toFixed(2) + "," + pose.z.toFixed(2));
});
t("cel zniknął: najpierw jedzie tam, gdzie go widział, potem szuka", () => {
  const b = new Brain({ confirmHits: 1, useMind: false }), pose = { x: 0, z: 0, heading: 0 };
  b.command("find", 0);
  b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.3, w: { x: 0, z: -2 } }], scan: free, pose: { ...pose } }, 100);
  const r1 = b.update({ dets: [], scan: free, pose: { ...pose } }, 1500);      // zgubiony po 1,4 s
  assert.equal(r1.sub, "toLastSeen"); assert.match(r1.move, /forward|slow/);
  const r2 = b.update({ dets: [], scan: free, pose: { x: 0, z: -1.8, heading: 0 } }, 3000);  // dojechał na miejsce
  const r3 = b.update({ dets: [], scan: free, pose: { x: 0, z: -1.8, heading: 0 } }, 3100);
  assert.notEqual(r3.sub, "toLastSeen", "po dojeździe – szukanie");
});

t("ściana, której nie ma na mapie: robot ją zapamiętuje i objeżdża przez przejście", () => {
  const map = new GridMap(), b = new Brain({ useMind: false }, map);
  map.setPlace("kuchnia", 0, -3);
  // znany tylko ślad z boku (przejście przy x = 1,2); prosto przez z = -1,5 jest ściana, której mapa nie zna
  for (let z = 0; z >= -3; z -= 0.15) map.addTrail(1.2, z);
  for (let x = 0; x <= 1.2; x += 0.15) { map.addTrail(x, 0); map.addTrail(x, -3); }
  // mapa „myśli”, że na wprost jest wolna podłoga (jak w logu: trasa szła prosto przez nieznaną ścianę)
  for (let z = 0; z >= -3; z -= 0.05) for (let x = -0.5; x <= 0.5; x += 0.05) map.addFree(x, z, 100);
  const wallZ = -1.5, inWall = (x) => x < 0.6;
  const scanFn = (p) => {   // odległość do ściany na wprost (tylko gdy jedzie w jej stronę)
    const sz = -Math.cos(p.heading), sx = Math.sin(p.heading);
    if (sz < -0.3 && p.z > wallZ) { const d = (p.z - wallZ) / -sz, hx = p.x + sx * d; if (inWall(hx) && d < 3) return { front: d, leftFree: 2, rightFree: 2, freestAngle: 0.8 }; }
    return free;
  };
  map.hand = true; const occBefore = map.occ.slice();
  b.goto(map.findPlace("kuchnia"), 0, 0);
  const pose = { x: 0, z: 0, heading: 0 }; let t = 0, says = [], moves = [];
  for (let i = 0; i < 1500 && b.state === "goto"; i++) {
    t += 200; const r = b.update({ dets: [], scan: scanFn(pose), pose: { ...pose } }, t); if (r.say) says.push(r.say); moves.push(r.move);
    const m = r.move, sp = { forward: 0.06, slow: 0.04, forwardLeft: 0.04, forwardRight: 0.04 }[m] || 0;
    if (/Left/.test(m)) pose.heading -= m === "turnLeft" ? 0.2 : 0.06;
    if (/Right/.test(m)) pose.heading += m === "turnRight" ? 0.2 : 0.06;
    const nx = pose.x + Math.sin(pose.heading) * sp, nz = pose.z - Math.cos(pose.heading) * sp;
    if (!(inWall(nx) && ((pose.z > wallZ) !== (nz > wallZ)))) { pose.x = nx; pose.z = nz; }   // przez ścianę nie przejedzie
  }
  assert.ok(says.some((s) => /Jestem/.test(s)), "dojechał: " + says.join(" | ") + " poz " + pose.x.toFixed(2) + "," + pose.z.toFixed(2));
  assert.ok(b.blockedN <= 4, "przeszkoda zapamiętana kilka razy, nie w każdej klatce: " + b.blockedN);
  assert.ok(map.occ.every((v, i) => v === occBefore[i]), "mapa z ręki nietknięta (przeszkoda tylko w warstwie tymczasowej)");
  // jazda odcinkami: nie ma naprzemiennego „lewo-prawo” (zmiana ruchu w przeciwną stronę zaraz po sobie)
  let flips = 0; for (let i = 2; i < moves.length; i++) if (/Left/.test(moves[i]) && /Right/.test(moves[i - 1]) || /Right/.test(moves[i]) && /Left/.test(moves[i - 1])) flips++;
  assert.ok(flips <= 2, "szarpanie lewo-prawo: " + flips);
});
t("bez głębi („nic nie widzę”) robot w trasie stoi; mocnej przeszkody nie zmaże widok podłogi pod meblem", () => {
  const map = new GridMap(), b = new Brain({ useMind: false }, map);
  for (let z = 0; z >= -3; z -= 0.05) for (let x = -0.5; x <= 0.5; x += 0.05) map.addFree(x, z, 100);
  map.setPlace("kuchnia", 0, -3); map.hand = true;
  b.goto(map.findPlace("kuchnia"), 0, 0);
  let r = b.update({ dets: [], scan: free, pose: { x: 0, z: 0, heading: 0 } }, 100);
  r = b.update({ dets: [], scan: { front: 0, leftFree: 0, rightFree: 0, blind: true }, pose: { x: 0, z: -0.5, heading: 0 } }, 300);
  assert.equal(r.move, "stop"); assert.equal(r.detail, "nic nie widzę");
  // przeszkoda przed robotem (zatrzymanie) -> kamera widzi pod meblem podłogę -> przeszkoda zostaje
  r = b.update({ dets: [], scan: { front: 0.3, leftFree: 1, rightFree: 1 }, pose: { x: 0, z: -0.5, heading: 0 } }, 500);
  const c = map.cell(0, -0.8); const before = map.tmp[c];
  for (let i = 0; i < 50; i++) map.addTmpFree(0, -0.8, 3);
  assert.ok(before >= 90 && map.tmp[c] === before, "przeszkoda została: " + before + " -> " + map.tmp[c]);
});
t("sprawdzanie drogi przed krokiem: robot jedzie tylko tyle, ile jest wolne, a przy przeszkodzie szuka objazdu", () => {
  const map = new GridMap(), b = new Brain({ useMind: false, pathCheck: true }, map);
  map.hand = true;
  for (let z = 0.3; z >= -3.2; z -= 0.05) for (let x = -0.6; x <= 1.5; x += 0.05) map.addFree(x, z, 100);
  map.setPlace("kuchnia", 0, -3);
  // prawdziwa przeszkoda (np. kanapa na nóżkach, ARCore jej nie widzi): z = -1,5, x < 0,6
  const wallZ = -1.5, inWall = (x) => x < 0.6;
  // jak freeAhead: pas szerokości robota (±0,2 m), nie tylko środek
  const trueFree = (p) => { const sz = -Math.cos(p.heading), sx = Math.sin(p.heading), px = Math.cos(p.heading), pz = Math.sin(p.heading);
    for (let d = 0.05; d < 2.5; d += 0.05) for (let o = -0.2; o <= 0.2001; o += 0.05) { const x = p.x + sx * d + px * o, z = p.z + sz * d + pz * o; if (Math.abs(z - wallZ) < 0.03 && inWall(x) && p.z > wallZ) return d; } return 2.5; };
  b.goto(map.findPlace("kuchnia"), 0, 0);
  const pose = { x: 0, z: 0, heading: 0 }; let t = 0, says = [], checks = 0, minGap = 9;
  for (let i = 0; i < 2000 && b.state === "goto"; i++) {
    t += 100; const r = b.update({ dets: [], scan: free, pose: { ...pose } }, t); if (r.say) says.push(r.say);
    if (b.checkReq) { const req = b.checkReq; b.checkReq = null; checks++; b.setPathCheck({ id: req.id, free: trueFree(pose) }); }
    const m = r.move, sp = { forward: 0.03, slow: 0.02, forwardLeft: 0.02, forwardRight: 0.02 }[m] || 0;
    if (/Left/.test(m)) pose.heading -= m === "turnLeft" ? 0.1 : 0.03;
    if (/Right/.test(m)) pose.heading += m === "turnRight" ? 0.1 : 0.03;
    const nx = pose.x + Math.sin(pose.heading) * sp, nz = pose.z - Math.cos(pose.heading) * sp;
    if (inWall(nx) && pose.z > wallZ && nz <= wallZ) throw new Error("wjechał w przeszkodę przy x=" + nx.toFixed(2));
    pose.x = nx; pose.z = nz; if (pose.z > wallZ && inWall(pose.x - 0.15)) minGap = Math.min(minGap, pose.z - wallZ);
  }
  assert.ok(says.some((s) => /Jestem/.test(s)), "dojechał: " + says.join(" | ") + " poz " + pose.x.toFixed(2) + "," + pose.z.toFixed(2));
  assert.ok(checks >= 2, "sprawdzał drogę przed krokami: " + checks);
  assert.ok(minGap > 0.1, "zatrzymał się przed przeszkodą (najbliżej " + minGap.toFixed(2) + " m)");
});
t("komendy mordki kota", () => {
  assert.equal(parseIntent("pokaż mordkę"), "face"); assert.equal(parseIntent("tryb kota"), "face"); assert.equal(parseIntent("wygaś ekran"), "face");
  assert.equal(parseIntent("pokaż ekran"), "screen"); assert.equal(parseIntent("goń kota"), "chase");
});
// symulacja napędu różnicowego: moce kół (motors) albo ruch z tabeli MOVES
function driveSim(pose, r, dt = 0.1) {
  const M = { stop: [0, 0], forward: [0.6, 0.6], slow: [0.35, 0.35], forwardLeft: [0.3, 0.6], forwardRight: [0.6, 0.3], turnLeft: [-0.4, 0.4], turnRight: [0.4, -0.4], back: [-0.4, -0.4] };
  const [l, rr] = r.motors ? [r.motors.l, r.motors.r] : M[r.move] || [0, 0];
  const v = ((l + rr) / 2) * 0.5, w = ((l - rr) / 2) * 2.5;   // 0,5 m/s i 2,5 rad/s przy pełnej mocy
  pose.heading += w * dt; pose.x += Math.sin(pose.heading) * v * dt; pose.z -= Math.cos(pose.heading) * v * dt;
}
t("jazda ciągła: płynnie po trasie z zakrętem, bez zatrzymywania się", () => {
  const map = new GridMap(), b = new Brain({ useMind: false, navMode: "continuous" }, map);
  map.hand = true;
  for (let z = 0.3; z >= -3.2; z -= 0.05) for (let x = -0.5; x <= 0.5; x += 0.05) map.addFree(x, z, 100);      // korytarz prosto
  for (let z = -2.5; z >= -3.2; z -= 0.05) for (let x = 0.5; x <= 2.5; x += 0.05) map.addFree(x, z, 100);      // potem w prawo
  for (let z = 0.3; z >= -2.5; z -= 0.05) for (let x = 0.55; x <= 2.5; x += 0.05) map.addObstacle(x, z, 100);  // ściana
  map.setPlace("kuchnia", 2.2, -2.85);
  b.goto(map.findPlace("kuchnia"), 0, 0);
  const pose = { x: 0, z: 0, heading: 0 }; let t = 0, says = [], stops = 0, steps = 0;
  for (let i = 0; i < 1500 && b.state === "goto"; i++) {
    t += 100; const r = b.update({ dets: [], scan: free, pose: { ...pose } }, t); if (r.say) says.push(r.say);
    if (r.move === "stop") stops++; steps++; driveSim(pose, r);
    if (pose.x > 0.6 && pose.z > -2.4) throw new Error("ściął róg przez ścianę: " + pose.x.toFixed(2) + "," + pose.z.toFixed(2));
  }
  assert.ok(says.some((s) => /Jestem/.test(s)), says.join(" | ") + " poz " + pose.x.toFixed(2) + "," + pose.z.toFixed(2));
  assert.ok(stops <= 2, "jechał płynnie, zatrzymań: " + stops + " na " + steps);
  assert.ok(steps * 0.1 < 25, "czas " + (steps * 0.1).toFixed(1) + " s");
});
t("jazda ciągła: ukryta przeszkoda wykryta sprawdzaniem w tle – objazd bez wjechania", () => {
  const map = new GridMap(), b = new Brain({ useMind: false, navMode: "continuous", pathCheck: true }, map);
  map.hand = true;
  for (let z = 0.3; z >= -3.2; z -= 0.05) for (let x = -0.6; x <= 1.5; x += 0.05) map.addFree(x, z, 100);
  map.setPlace("kuchnia", 0, -3);
  const wallZ = -1.5, inWall = (x) => x < 0.6;
  const trueFree = (p) => { const sz = -Math.cos(p.heading), sx = Math.sin(p.heading), px = Math.cos(p.heading), pz = Math.sin(p.heading);
    for (let d = 0.05; d < 2.5; d += 0.05) for (let o = -0.2; o <= 0.2001; o += 0.05) { const x = p.x + sx * d + px * o, z = p.z + sz * d + pz * o; if (Math.abs(z - wallZ) < 0.03 && inWall(x) && p.z > wallZ) return d; } return 2.5; };
  b.goto(map.findPlace("kuchnia"), 0, 0);
  const pose = { x: 0, z: 0, heading: 0 }; let t = 0, says = [], pending = null;
  for (let i = 0; i < 2500 && b.state === "goto"; i++) {
    t += 100; const r = b.update({ dets: [], scan: free, pose: { ...pose } }, t); if (r.say) says.push(r.say);
    if (pending) { b.setPathCheck({ id: pending.id, free: pending.free }); pending = null; }   // wynik przychodzi z opóźnieniem jednej klatki
    if (b.checkReq) { pending = { id: b.checkReq.id, free: trueFree(pose) }; b.checkReq = null; }
    const before = { ...pose }; driveSim(pose, r);
    if (inWall(pose.x - 0.12) && before.z > wallZ && pose.z <= wallZ + 0.05) throw new Error("wjechał w przeszkodę przy x=" + pose.x.toFixed(2));
  }
  assert.ok(says.some((s) => /Jestem/.test(s)), says.join(" | ") + " poz " + pose.x.toFixed(2) + "," + pose.z.toFixed(2));
});
t("jazda ciągła: utknął -> pyta większy model i wykonuje jego radę", () => {
  const map = new GridMap(), b = new Brain({ useMind: true, navMode: "continuous" }, map);
  map.hand = true;
  for (let z = 0.3; z >= -3.2; z -= 0.05) for (let x = -0.5; x <= 0.5; x += 0.05) map.addFree(x, z, 100);
  map.setPlace("kuchnia", 0, -3);
  b.goto(map.findPlace("kuchnia"), 0, 0);
  let t = 0, asked = null, says = [], after = [];
  for (let i = 0; i < 200; i++) {
    t += 100; const r = b.update({ dets: [], scan: free, pose: { x: 0, z: 0, heading: 0 } }, t);   // koła się ślizgają – brak postępu
    if (r.say) says.push(r.say);
    if (r.need && !r.need.waiting && !asked) { asked = { task: r.need.task, t }; }
    if (asked && t === asked.t + 2000) b.setMindResult({ visible: false, direction: "right" });
    if (asked && t > asked.t + 2000) after.push(r.move);
  }
  assert.ok(asked && asked.task === "stuck" && asked.t > 11000 && asked.t < 14000, JSON.stringify(asked));
  assert.ok(says.some((s) => /Utknąłem/.test(s)), says.join(" | "));
  assert.equal(after[0], "turnRight", "wykonał radę: " + after.slice(0, 3).join(","));
});
t("kierunek przy obrotach i porównanie „na ucho” przekręconych komend", () => {
  assert.equal(parseIntent("kręć się w prawo"), "spinRight"); assert.equal(parseIntent("zakręć się"), "spin");
  assert.equal(parseIntent("obróć się w prawo"), "right90"); assert.equal(parseIntent("obróć się w lewo"), "left90"); assert.equal(parseIntent("obróć się"), "turn");
  assert.equal(matchCommand("szukam nie").intent, "find"); assert.equal(matchCommand("sukaj mnie").intent, "find");
  assert.equal(matchCommand("Robik, szukaj mnie", ["Robik"]).intent, "find");
  assert.equal(matchCommand("jak tam w pracy"), null); assert.equal(matchCommand("no i co teraz"), null);
});
t("obrót o 90° w prawo kończy się po 90°", () => {
  const b = new Brain({}); b.command("right90", 0, 0);
  let r = b.update({ dets: [], scan: free, yaw: 0 }, 100); assert.equal(r.move, "turnRight");
  r = b.update({ dets: [], scan: free, yaw: -95 }, 1500); assert.equal(b.state, "idle");
});
t("mapa z zabawy: przeszkody bledną, wolna podłoga zostaje", () => {
  const m = new GridMap(); m.addObstacle(1, 1, 100); m.addFree(0, 0, 100);
  for (let i = 0; i < 30; i++) m.decayObstacles(0.97);
  assert.ok(m.occ[m.cell(1, 1)] < 45 && m.occ[m.cell(1, 1)] > 0, "przeszkoda zbladła: " + m.occ[m.cell(1, 1)]);
  assert.equal(m.occ[m.cell(0, 0)], -100);
});
t("szukanie: pierwsze trafienie = stop i potwierdzenie, potem jazda do człowieka", () => {
  const b = new Brain({ useMind: false }); b.command("find", 0, 0);
  let r = b.update({ dets: [], scan: free, yaw: 0 }, 100);
  assert.match(r.move, /turn/, "rozgląda się");
  const p = { cls: CLS.person, cx: 0.5, h: 0.4, bot: 0.8 };
  r = b.update({ dets: [p], scan: free, yaw: 10 }, 300); assert.equal(r.move, "stop", "pierwsze trafienie – stop");
  r = b.update({ dets: [p], scan: free, yaw: 10 }, 450); r = b.update({ dets: [p], scan: free, yaw: 10 }, 600);
  assert.equal(r.sub, "approach"); assert.match(r.move, /Right/, "potwierdzone – skręca do celu");
});
t("szukanie: fałszywe trafienie (raz) – po 1,5 s szuka dalej", () => {
  const b = new Brain({ useMind: false }); b.command("find", 0, 0);
  b.update({ dets: [], scan: free, yaw: 0 }, 100);
  let r = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.3, bot: 0.7 }], scan: free, yaw: 0 }, 200); assert.equal(r.move, "stop");
  for (let t = 300; t < 1700; t += 100) r = b.update({ dets: t < 600 ? [] : [], scan: free, yaw: 0 }, t);
  assert.notEqual(r.sub, "approach");
});
t("blisko = wysoka ramka i stopy przy dolnej krawędzi kadru", () => {
  const b = new Brain({ useMind: false, confirmHits: 1 }); b.command("come", 0, 0);
  let r = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.9, bot: 0.8 }], scan: free, yaw: 0 }, 100);
  assert.notEqual(r.say, "Jestem!", "stopy jeszcze w kadrze – dalej niż ~0,5 m"); assert.match(r.move, /forward|slow/);
  r = b.update({ dets: [{ cls: CLS.person, cx: 0, h: 0.95, bot: 0.99 }], scan: free, yaw: 0 }, 200);
  assert.equal(r.say, "Jestem!");
});
t("jazda do człowieka w kadrze: łagodny skręt (moce kół), nie mocny obrót", () => {
  const b = new Brain({ confirmHits: 1 }); b.command("come", 0);
  const r = b.update({ dets: [{ cls: CLS.person, cx: 0.4, h: 0.3, bot: 0.7 }], scan: free }, 100);
  assert.equal(r.move, "forwardRight"); assert.ok(r.motors && r.motors.l > r.motors.r && r.motors.r > 0, JSON.stringify(r.motors));
});
t("zgubiony na chwilę: wolno w stronę, gdzie był, zanim zacznie pełne szukanie", () => {
  const b = new Brain({ confirmHits: 1, useMind: false }); b.command("come", 0, 0);
  b.update({ dets: [{ cls: CLS.person, cx: 0.5, h: 0.3, bot: 0.7 }], scan: free, yaw: 0 }, 100);
  const r = b.update({ dets: [], scan: free, yaw: 0 }, 1500);   // zniknął z kadru
  assert.equal(r.sub, "reacquire"); assert.equal(r.move, "turnRightSlow");
});
t("szybko obracający się robot (jak w logu: ~170°/s) i opóźniona detekcja: dojeżdża bez gubienia celu", () => {
  const HFOV = 51, b = new Brain({ useMind: false, hfovDeg: HFOV, confirmHits: 3 });
  const person = { x: 1.2, z: -2.0 };   // z przodu po prawej, ok. 2,3 m
  const pose = { x: 0, z: 0, heading: -1.2 };   // robot patrzy mocno w lewo – musi się obrócić
  const M = { stop: [0, 0], forward: [0.6, 0.6], slow: [0.35, 0.35], forwardLeft: [0.3, 0.6], forwardRight: [0.6, 0.3], turnLeft: [-0.4, 0.4], turnRight: [0.4, -0.4], turnLeftSlow: [-0.22, 0.22], turnRightSlow: [0.22, -0.22], back: [-0.4, -0.4] };
  b.command("find", 0, 0);
  let t = 0, dets = [], pending = [], says = [], looksAfterFound = 0, found = false, prevSub = null;
  const see = (p) => { const dx = person.x - p.x, dz = person.z - p.z, d = Math.hypot(dx, dz), a = Math.atan2(dx, -dz) - p.heading, aw = Math.atan2(Math.sin(a), Math.cos(a)) * 180 / Math.PI;
    return Math.abs(aw) < HFOV / 2 ? [{ cls: CLS.person, cx: aw / (HFOV / 2), h: Math.min(1, 1.1 / d), bot: d < 0.55 ? 1 : 0.8 }] : []; };
  for (let i = 0; i < 1200 && b.state === "find"; i++) {
    t += 50;
    if (i % 5 === 0) pending.push({ at: t + 250, dets: see(pose).map((d) => ({ ...d, yaw: -pose.heading * 180 / Math.PI })) });   // klatka teraz, wynik za 250 ms
    let fresh = false; while (pending.length && pending[0].at <= t) { dets = pending.shift().dets; fresh = true; }
    const r = b.update({ dets, detsFresh: fresh, scan: free, yaw: -pose.heading * 180 / Math.PI }, t);
    if (r.say) says.push(r.say);
    if (r.sub === "approach") found = true;
    if (found && r.sub === "look" && prevSub !== "look") looksAfterFound++;
    prevSub = r.sub;
    const [l, rr] = r.motors ? [r.motors.l, r.motors.r] : M[r.move] || [0, 0];
    const v = (l + rr) / 2 * 0.65, w = (l - rr) / 2 * 7.4;   // 0,4 m/s przy 0,6 i ~170°/s przy obrocie 0,4
    pose.heading += w * 0.05; pose.x += Math.sin(pose.heading) * v * 0.05; pose.z -= Math.cos(pose.heading) * v * 0.05;
  }
  const d = Math.hypot(person.x - pose.x, person.z - pose.z);
  assert.ok(says.includes("Jestem!"), says.join(" | ") + ` (odległość ${d.toFixed(2)})`);
  assert.equal(looksAfterFound, 0, "po znalezieniu nie zaczynał szukać od nowa");
  assert.ok(d < 0.8, "dojechał blisko: " + d.toFixed(2));
});
// prosty świat 2D do chowania się: robot (x, z, yaw° w lewo), szukający, meble jako koła (rad); yaw 0 = patrzy w -z
function hideWorld({ seeker, furn }) {
  const HFOV = 51, half = HFOV / 2, wrap = (a) => ((a + 180) % 360 + 360) % 360 - 180;
  const r = { x: 0, z: 0, yaw: 0 };
  const rel = (o) => { const dx = o.x - r.x, dz = o.z - r.z, b = Math.atan2(-dx, -dz) * 180 / Math.PI; return { a: wrap(b - r.yaw), d: Math.hypot(dx, dz) }; };
  const segDist = (p, a, b) => { const vx = b.x - a.x, vz = b.z - a.z, L = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / L)); return Math.hypot(a.x + vx * t - p.x, a.z + vz * t - p.z); };
  const occluded = (p) => furn.some((f) => segDist(f, r, p) < f.rad && Math.hypot(f.x - p.x, f.z - p.z) > f.rad);
  const view = () => {
    const out = [];
    const ps = rel(seeker); if (Math.abs(ps.a) < half && !occluded(seeker)) out.push({ cls: CLS.person, cx: -ps.a / half, h: Math.min(1, 1.2 / ps.d), bot: 0.9, yaw: r.yaw });
    for (const f of furn) { const q = rel(f); if (Math.abs(q.a) < half) out.push({ cls: f.cls, cx: -q.a / half, h: Math.min(1, 0.6 / Math.max(0.1, q.d - f.rad)), bot: q.d - f.rad < 0.45 ? 0.98 : 0.8, yaw: r.yaw }); }
    return out;
  };
  // „front”: najbliższy brzeg mebla w pasie przed robotem
  const scan = () => { let fr = 3; for (const o of furn) { const q = rel(o), ang = Math.asin(Math.min(1, o.rad / Math.max(o.rad, q.d))) * 180 / Math.PI; if (Math.abs(q.a) < 12 + ang) fr = Math.min(fr, q.d - o.rad); } return { front: fr, leftFree: 3, rightFree: 2, freestAngle: 0 }; };
  const step = (res, dt) => {
    const M = { stop: [0, 0], forward: [0.6, 0.6], slow: [0.35, 0.35], forwardLeft: [0.3, 0.6], forwardRight: [0.6, 0.3], turnLeft: [-0.4, 0.4], turnRight: [0.4, -0.4], turnLeftSlow: [-0.22, 0.22], turnRightSlow: [0.22, -0.22], back: [-0.4, -0.4] };
    const [l, rr] = res.motors ? [res.motors.l, res.motors.r] : M[res.move] || [0, 0];
    const v = (l + rr) / 2 * 0.65, w = (rr - l) / 2 * 7.4 * 180 / Math.PI;   // w > 0 = w lewo
    r.yaw += w * dt; const y = r.yaw * Math.PI / 180, nx = r.x - Math.sin(y) * v * dt, nz = r.z - Math.cos(y) * v * dt;
    if (!furn.some((f) => Math.hypot(f.x - nx, f.z - nz) < f.rad + 0.12)) { r.x = nx; r.z = nz; }   // kolizja: nie wjeżdża w mebel
  };
  return { r, rel, view, scan, step, occluded, seeker };
}
function runHide(W, maxS = 70, onCycle = null) {
  const b = new Brain({ useMind: false, hfovDeg: 51, driveScale: 0.5 });
  let t = 0, dets = W.view(), says = [], evs = [];
  b.command("hide", 0, W.r.yaw);
  for (let i = 0; i < maxS * 20 && b.state === "hide"; i++) {
    t += 50; let fresh = false;
    if (i % 5 === 0) { dets = W.view(); fresh = true; }
    const res = b.update({ dets, detsFresh: fresh, segOn: false, scan: W.scan(), yaw: W.r.yaw }, t);
    if (res.say) says.push(res.say); evs.push(...b.drainEvents());
    if (onCycle) onCycle(res, b, t);
    W.step(res, 0.05);
  }
  return { b, says, evs, t };
}
t("chowanie bez mapy: odwraca się od szukającego, wybiera kanapę za sobą i do niej jedzie", () => {
  const W = hideWorld({ seeker: { x: 0, z: -1.5 }, furn: [{ cls: 57, x: 0.6, z: 2.4, rad: 0.45 }, { cls: 56, x: -0.3, z: -2.5, rad: 0.25 }] });
  let minD = 9;
  const { says, evs, b } = runHide(W, 70, () => { minD = Math.min(minD, W.rel({ x: 0.6, z: 2.4 }).d - 0.45); });
  const scout = evs.find((e) => e.ev === "hide-scout");
  assert.equal(scout && scout.pick, "kanapa", JSON.stringify(scout));
  assert.ok(says.includes("Kryjówka: kanapa!"), says.join(" | "));
  assert.ok(minD < 0.7, "dojechał do kanapy: " + minD.toFixed(2));
  assert.ok(evs.some((e) => e.ev === "hide-check"), "sprawdzał, czy go widać");
  assert.equal(b.state, "hidden");
  assert.ok(says.includes("Schowany…"), says.join(" | "));
  assert.ok(W.occluded(W.seeker), `kanapa zasłania szukającego (robot ${W.r.x.toFixed(2)}, ${W.r.z.toFixed(2)})`);
});
t("chowanie: sprawdzenie patrzy w stronę szukającego; zasłonięty widok = Schowany…", () => {
  // kanapa za robotem, a za kanapą (patrząc od szukającego) – szafka blisko robota zasłania widok, gdy patrzy na szukającego
  const W = hideWorld({ seeker: { x: 0, z: -1.5 }, furn: [{ cls: 57, x: 0, z: 2.0, rad: 0.45 }] });
  let off = null;
  const { says, evs } = runHide(W, 70, (res, b) => {
    if (b.sub === "check" && b.hz.pauseT && off == null) { const q = W.rel({ x: 0, z: -1.5 }); off = q.a; }   // kąt do szukającego w chwili patrzenia
  });
  assert.ok(evs.find((e) => e.ev === "hide-check"), "był check");
  assert.ok(off != null && Math.abs(off) < 25, "patrzy w stronę szukającego (odchyłka " + (off != null ? off.toFixed(0) : "?") + "°)");
  assert.ok(says.some((x) => /Schowany/.test(x)), says.join(" | "));
});
t("chowanie: gdy widok na szukającego jest zasłonięty, od razu „Schowany…”", () => {
  const b = new Brain({ useMind: false, hfovDeg: 51, driveScale: 0.5 });
  b.command("hide", 0, 0);
  let t2 = 0, said = [], yaw = 0;
  const step = (move) => { if (/Left/.test(move)) yaw += /Slow/.test(move) ? 4 : 8; if (/Right/.test(move)) yaw -= /Slow/.test(move) ? 4 : 8; };
  for (let i = 0; i < 1400 && b.state === "hide"; i++) {
    t2 += 50;
    // brak mebli: eksploracja; podczas sprawdzania (patrzy na szukającego) segmentacja: podłoga tylko 10% kadru
    const seg = { open: b.sub === "check" ? 0.1 : 0.5, furn: [], t: t2, yaw };
    const r = b.update({ dets: [], detsFresh: i % 5 === 0, seg, segFresh: true, segOn: true, scan: free, yaw }, t2);
    if (r.say) said.push(r.say); step(r.move);
  }
  assert.ok(said.includes("Schowany…"), said.join(" | "));
});
t("chowanie: widać szukającego (nogi w kadrze) = nie schowany, objeżdża i sprawdza znowu", () => {
  const b = new Brain({ useMind: false, hfovDeg: 51, driveScale: 0.5 });
  b.command("hide", 0, 0);
  let t2 = 0, said = [], yaw = 0, checks = 0;
  for (let i = 0; i < 1400 && b.state === "hide"; i++) {
    t2 += 50;
    const inCheck = b.sub === "check" && b.hz && b.hz.pauseT;
    const dets = inCheck ? [{ cls: CLS.person, cx: 0, h: 0.5, bot: 0.9, yaw }] : [];
    const seg = { open: 0.1, furn: [], t: t2, yaw };
    const r = b.update({ dets, detsFresh: i % 5 === 0, seg, segFresh: true, segOn: true, scan: free, yaw }, t2);
    if (r.say) said.push(r.say);
    for (const e of b.drainEvents()) if (e.ev === "hide-check") checks++;
    if (/Left/.test(r.move)) yaw += /Slow/.test(r.move) ? 4 : 8; if (/Right/.test(r.move)) yaw -= /Slow/.test(r.move) ? 4 : 8;
  }
  assert.ok(said.includes("Hmm, tu mnie widać…"), said.join(" | "));
  assert.ok(checks >= 3, "sprawdzał kilka razy: " + checks);
  assert.ok(said.includes("Schowany… chyba."), said.join(" | "));
});
t("segSummary: podłoga od dołu i plama kanapy z kierunkiem", () => {
  const lw = 20, lh = 20, cls = new Uint8Array(lw * lh), labels = ["wall", "floor", "sofa"];
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) cls[y * lw + x] = y >= 16 ? 1 : (x >= 12 && y >= 8 ? 2 : 0);
  const s1 = segSummary(cls, lw, lh, labels, new Set([1]));
  assert.equal(s1.open, 0.2);
  assert.equal(s1.furn[0].pl, "kanapa");
  assert.ok(s1.furn[0].cx > 0.3, "kanapa po prawej: " + s1.furn[0].cx);
  assert.equal(s1.furn[0].bot, 0.8);
});
console.log(fails ? `\n${fails} testów nie przeszło` : "\nwszystkie testy OK");
process.exit(fails ? 1 : 0);
