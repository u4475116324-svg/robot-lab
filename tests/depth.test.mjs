// Odległości na prawdziwych wynikach yolo26n-depth-384: 13 wyrenderowanych pokoi o dokładnie znanej głębi, kamera 22–25 cm nad podłogą.
// rays = prawda: odległość do najbliższej rzeczy na wysokości 4–23 cm w 31 kierunkach (9 = nic).
import assert from "node:assert/strict"; import fs from "node:fs";
import { floorFit, floorScan } from "../js/brain.js";
const F = JSON.parse(fs.readFileSync(new URL("./depth-frames.json", import.meta.url))); let near = 0, good = 0, close = 0, miss = 0, free = 0, ghost = 0, fails = 0;
for (const f of F) {
  const b = Buffer.from(f.z, "base64"), g = new Uint8ClampedArray(48 * 64 * 4); for (let i = 0; i < b.length; i++) g[i * 4] = b[i];
  const cfg = { camHeight: f.camHeight, tiltDeg: f.tiltDeg, vfovDeg: 65, rays: 31, obstacleMaxH: 0.23 }, fit = floorFit(g, 48, 64, f.range, cfg); assert.ok(fit, "nie widać podłogi: " + f.n);
  const s = floorScan(g, 48, 64, f.range, { ...cfg, depthFit: fit });
  f.rays.forEach((d, k) => { const e = s.rays[k]; if (d < 1.6) { near++; if (e < d * 0.7) close++; else if (e > d * 1.8) miss++; else if (e < d * 1.35) good++; } else { free++; if (e < 1.1) ghost++; } });
}
const t = (name, fn) => { try { fn(); console.log("ok  ", name); } catch (e) { fails++; console.log("FAIL", name, "\n     ", e.message); } }, pc = (a, b) => Math.round((100 * a) / b);
t(`rzeczy do 1,6 m: dobra odległość ${pc(good, near)}% (za blisko ${pc(close, near)}%, przegapione ${pc(miss, near)}%)`, () => { assert.ok(good / near > 0.85); assert.ok(close / near < 0.08); assert.ok(miss / near < 0.06); });
t(`wolna droga: fałszywa przeszkoda ${pc(ghost, free)}%`, () => assert.ok(ghost / free < 0.04));
console.log(fails ? `\n${fails} testów nie przeszło` : "\nwszystkie testy OK"); process.exit(fails ? 1 : 0);
