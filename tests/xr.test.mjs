import assert from "node:assert/strict";
import { classifyPoints, unprojectDepthMap, depthScale, unprojectPoint, boxDepth } from "../js/xr.js";
import { scanFromPoints } from "../js/brain.js";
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
console.log(fails ? `\n${fails} nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
