import assert from "node:assert/strict";
import { classifyPoints } from "../js/xr.js";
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
console.log(fails ? `\n${fails} nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
