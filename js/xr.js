// Sesja ARCore (WebXR): pozycja telefonu, obraz z kamery do YOLO/VLM, głębia ARCore jako punkty 3D.

export async function arSupported() {
  try { return !!navigator.xr && (await navigator.xr.isSessionSupported("immersive-ar")); } catch { return false; }
}

export class ARSession {
  // root: element z interfejsem pokazywany na obrazie AR; onFrame(api) wołane co klatkę
  constructor({ root, onFrame, onEnd }) { this.root = root; this.onFrame = onFrame; this.onEnd = onEnd; this.flipY = true; }

  async start() {
    const s = await navigator.xr.requestSession("immersive-ar", {
      requiredFeatures: ["local", "camera-access"],
      optionalFeatures: ["depth-sensing", "dom-overlay"],
      domOverlay: { root: this.root },
      depthSensing: { usagePreference: ["cpu-optimized"], dataFormatPreference: ["luminance-alpha", "float32"] },
    });
    this.session = s;
    this.hasOverlay = !!s.domOverlayState;
    this.hasDepth = !!s.depthUsage;
    const canvas = document.createElement("canvas");
    const gl = (this.gl = canvas.getContext("webgl2", { xrCompatible: true, alpha: true }));
    s.updateRenderState({ baseLayer: new XRWebGLLayer(s, gl) });
    this.binding = new XRWebGLBinding(s, gl);
    this.ref = await s.requestReferenceSpace("local");
    this.initGl();
    this.frames = 0; this.lost = 0;
    s.addEventListener("end", () => { this.session = null; this.onEnd && this.onEnd(); });
    s.requestAnimationFrame((t, f) => this.loop(t, f));
  }
  end() { try { this.session && this.session.end(); } catch {} }

  initGl() {
    const gl = this.gl;
    const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const p = (this.prog = gl.createProgram());
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
      out vec2 uv; void main(){ vec2 q = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2)); uv = q; gl_Position = vec4(q*2.0-1.0, 0.0, 1.0); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
      precision mediump float; in vec2 uv; uniform sampler2D tex; uniform int flipY; out vec4 o;
      void main(){ vec2 t = flipY == 1 ? vec2(uv.x, 1.0 - uv.y) : uv; o = texture(tex, t); }`));
    gl.linkProgram(p);
    this.locTex = gl.getUniformLocation(p, "tex"); this.locFlip = gl.getUniformLocation(p, "flipY");
    this.vao = gl.createVertexArray();
    this.fbos = {}; this.fbo = null; this.ow = 0; this.oh = 0;
  }
  ensureFbo(cw, ch, maxSide) {
    const gl = this.gl, sc = Math.min(1, maxSide / Math.max(cw, ch));
    const w = Math.round(cw * sc), h = Math.round(ch * sc), key = w + "x" + h;
    let f = this.fbos[key];
    if (!f) {
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      f = this.fbos[key] = { fbo, w, h, pixels: new Uint8ClampedArray(w * h * 4) };
    }
    this.fbo = f.fbo; this.ow = f.w; this.oh = f.h; this.pixels = f.pixels;
  }

  loop(t, frame) {
    const s = this.session; if (!s) return;
    s.requestAnimationFrame((t2, f2) => this.loop(t2, f2));
    this.frames++;
    const gl = this.gl, pose = frame.getViewerPose(this.ref);
    const lost = !pose || pose.emulatedPosition;
    if (lost) this.lost++;
    let api = { t, lost, pose: null, grabImage: () => null, sampleDepth: () => null, hfov: 1.0 };
    if (pose) {
      const view = pose.views[0], m = view.transform.matrix, P = view.projectionMatrix;
      const fx = -m[8], fz = -m[10];
      api.pose = { x: m[12], y: m[13], z: m[14], heading: Math.atan2(fx, -fz) };
      api.hfov = 2 * Math.atan(1 / P[0]);
      api.viewSnapshot = () => ({ m: Float32Array.from(m), P: Float32Array.from(P) });
      let diCache;
      // głębia ARCore w punkcie (u, v) widoku – tylko w trakcie tej klatki
      api.depthAt = (u, v) => {
        if (!this.hasDepth) return 0;
        if (diCache === undefined) { try { diCache = frame.getDepthInformation(view) || null; } catch { diCache = null; } }
        if (!diCache) return 0;
        try { return diCache.getDepthInMeters(u, v); } catch { return 0; }
      };
      api.grabImage = (maxSide = 640) => {
        if (!view.camera) return null;
        const tex = this.binding.getCameraImage(view.camera);
        this.ensureFbo(view.camera.width, view.camera.height, maxSide);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, this.ow, this.oh);
        gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(this.locTex, 0); gl.uniform1i(this.locFlip, this.flipY ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, 0, this.ow, this.oh, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
        return new ImageData(new Uint8ClampedArray(this.pixels), this.ow, this.oh);
      };
      // Głębia ARCore -> punkty 3D w świecie [x, y, z, ...] z siatki cols x rows
      // skip(u, v): pomija próbki (np. w ramkach ludzi i kotów – to ruchome przeszkody, nie ściany)
      api.sampleDepth = (cols = 40, rows = 30, skip = null) => {
        if (!this.hasDepth) return null;
        let di; try { di = frame.getDepthInformation(view); } catch { return null; }
        if (!di) return null;
        const out = new Float32Array(cols * rows * 3); let k = 0;
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          const u = (c + 0.5) / cols, v = (r + 0.5) / rows;
          if (skip && skip(u, v)) continue;
          let d; try { d = di.getDepthInMeters(u, v); } catch { d = 0; }
          if (!(d > 0.1 && d < 8)) continue;
          const xn = 2 * u - 1, yn = 1 - 2 * v;
          const xv = ((xn - P[8]) / P[0]) * d, yv = ((yn - P[9]) / P[5]) * d, zv = -d;
          out[k++] = m[0] * xv + m[4] * yv + m[8] * zv + m[12];
          out[k++] = m[1] * xv + m[5] * yv + m[9] * zv + m[13];
          out[k++] = m[2] * xv + m[6] * yv + m[10] * zv + m[14];
        }
        return out.subarray(0, k);
      };
    }
    try { this.onFrame && this.onFrame(api); } catch (e) { console.error(e); }
    const bl = s.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, bl.framebuffer); gl.viewport(0, 0, bl.framebufferWidth, bl.framebufferHeight);
    gl.clearColor(lost ? 0.6 : 0, 0, 0, lost ? 0.3 : 0); gl.clear(gl.COLOR_BUFFER_BIT);
  }
}

// Podział punktów głębi na podłogę i przeszkody; szacuje wysokość podłogi (histogram).
export function classifyPoints(pts, camY, state, { camHeight = 0.15, maxH = 0.5, cam = null, maxDist = 2.5 } = {}) {
  // histogram wysokości poniżej kamery, koszyki 2 cm, do 2 m (robot: ~15 cm, mapowanie z ręki: ~1–1,4 m)
  const NB = 100, bins = new Uint16Array(NB);
  for (let i = 1; i < pts.length; i += 3) { const dy = camY - pts[i]; if (dy > 0.02 && dy < 2) bins[Math.min(NB - 1, Math.floor(dy / 0.02))]++; }
  // podłoga = najniższe wyraźne skupisko (blat stołu czy siedzisko też bywają liczne, ale są wyżej niż podłoga)
  let maxN = 0; for (let b = 0; b < NB; b++) maxN = Math.max(maxN, bins[b] + (bins[b + 1] || 0));
  let best = -1, bestN = 0;
  for (let b = NB - 1; b >= 0; b--) { const v = bins[b] + (bins[b + 1] || 0); if (v >= Math.max(16, 0.4 * maxN)) { best = bins[b + 1] > bins[b] ? b + 1 : b; bestN = v; break; } }
  const strong = best >= 0 && bestN > 25, measured = best >= 0 && bestN > 15 ? camY - (best + 0.5) * 0.02 : camY - camHeight;
  // wyraźna podłoga w kadrze -> szybkie dopasowanie (telefon zmienia wysokość), słaba -> powoli
  const a = strong ? 0.5 : 0.1;
  state.floorY = state.floorY == null ? measured : state.floorY * (1 - a) + measured * a;
  const floor = [], obst = [], cand = [];
  for (let i = 0; i < pts.length; i += 3) {
    const h = pts[i + 1] - state.floorY;
    const dist = cam ? Math.hypot(pts[i] - cam.x, pts[i + 2] - cam.z) : 1, far = dist > maxDist;
    // podłoga z zapasem na szum (płytki odbijają światło, głębia „faluje”)
    const tol = Math.max(0.045, 0.03 * dist);
    if (Math.abs(h) < tol) { if (!far) floor.push(pts[i], pts[i + 2]); }
    // przeszkoda dopiero od ok. 8 cm (bliżej) do 11 cm (2,5 m); dywan, kartka, kabel na płasko to „ani to, ani to”
    else if (h > tol + 0.035 && h < maxH) { obst.push(pts[i], pts[i + 2]); if (!far) cand.push(pts[i], pts[i + 2], h); }
  }
  // do mapy tylko przeszkody potwierdzone przez kilka punktów w tym samym miejscu (10 cm), na różnych wysokościach
  // – pojedyncze „wyskoki” głębi (odblaski) odpadają, prawdziwy mebel czy ściana daje cały słupek punktów
  const cells = new Map();
  for (let i = 0; i < cand.length; i += 3) {
    const key = Math.floor(cand[i] / 0.1) * 100003 + Math.floor(cand[i + 1] / 0.1);
    const c = cells.get(key); if (c) { c.n++; c.lo = Math.min(c.lo, cand[i + 2]); c.hi = Math.max(c.hi, cand[i + 2]); } else cells.set(key, { n: 1, lo: cand[i + 2], hi: cand[i + 2] });
  }
  const near = [];
  for (let i = 0; i < cand.length; i += 3) {
    const c = cells.get(Math.floor(cand[i] / 0.1) * 100003 + Math.floor(cand[i + 1] / 0.1));
    if (c.n >= 3 || (c.n >= 2 && c.hi - c.lo > 0.03)) near.push(cand[i], cand[i + 1]);
  }
  // obst – wszystkie przeszkody (do skanu), near – tylko bliskie i potwierdzone (do mapy)
  return { floor, obst, near, floorY: state.floorY };
}

// Mapa głębi z modelu (szarość liniowa w [lo, hi] m) -> punkty 3D w świecie, z widoku z chwili zrobienia klatki.
// scale: poprawka skali względem ARCore (mediana stosunku), skip(u, v): pomija np. ramki ludzi.
export function unprojectDepthMap(gray, w, h, range, view, { cols = 64, rows = 48, scale = 1, skip = null, maxD = 6 } = {}) {
  const [lo, hi] = range, k = (hi - lo) / 255, { m, P } = view;
  const out = new Float32Array(cols * rows * 3); let n = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const u = (c + 0.5) / cols, v = (r + 0.5) / rows;
    if (skip && skip(u, v)) continue;
    const px = Math.min(w - 1, Math.floor(u * w)), py = Math.min(h - 1, Math.floor(v * h));
    const d = (lo + gray[(py * w + px) * 4] * k) * scale;
    if (!(d > 0.1 && d < maxD)) continue;
    const xn = 2 * u - 1, yn = 1 - 2 * v;
    const xv = ((xn - P[8]) / P[0]) * d, yv = ((yn - P[9]) / P[5]) * d, zv = -d;
    out[n++] = m[0] * xv + m[4] * yv + m[8] * zv + m[12];
    out[n++] = m[1] * xv + m[5] * yv + m[9] * zv + m[13];
    out[n++] = m[2] * xv + m[6] * yv + m[10] * zv + m[14];
  }
  return out.subarray(0, n);
}

// Skala modelu względem ARCore: mediana dAR / dModel w tych samych punktach obrazu.
export function depthScale(arSamples, gray, w, h, range) {
  const [lo, hi] = range, k = (hi - lo) / 255, ratios = [];
  for (const [u, v, dAR] of arSamples) {
    if (!(dAR > 0.2 && dAR < 4)) continue;
    const px = Math.min(w - 1, Math.floor(u * w)), py = Math.min(h - 1, Math.floor(v * h));
    const dm = lo + gray[(py * w + px) * 4] * k;
    if (dm > 0.1) ratios.push(dAR / dm);
  }
  if (ratios.length < 30) return null;
  ratios.sort((a, b) => a - b);
  return ratios[Math.floor(ratios.length / 2)];
}

// Jeden punkt obrazu (u, v) z głębią d -> świat, z widoku z chwili zrobienia klatki.
export function unprojectPoint(u, v, d, view) {
  const { m, P } = view, xn = 2 * u - 1, yn = 1 - 2 * v;
  const xv = ((xn - P[8]) / P[0]) * d, yv = ((yn - P[9]) / P[5]) * d, zv = -d;
  return { x: m[0] * xv + m[4] * yv + m[8] * zv + m[12], y: m[1] * xv + m[5] * yv + m[9] * zv + m[13], z: m[2] * xv + m[6] * yv + m[10] * zv + m[14] };
}
// Pochylenie i pionowy kąt widzenia z macierzy ARCore (dla floorFit / floorScan).
export function viewAngles({ m, P }) { return { tiltDeg: (Math.asin(Math.max(-1, Math.min(1, -m[9]))) * 180) / Math.PI, vfovDeg: (2 * Math.atan(1 / P[5]) * 180) / Math.PI }; }
// Gdzie stoi człowiek / kot z ramki b (u, v znormalizowane): promień przez dół ramki przecina podłogę camH pod kamerą; gdy dół ucięty kadrem –
// najwyżej tak daleko, jak podłoga na dole kadru. ARCore przy samej podłodze podawał 5–40 m do kogoś metr dalej. Zwraca { d, x, z } albo null.
export function boxGround(b, view, camH) {
  const { m, P } = view, u = (b.x1 + b.x2) / 2, cut = b.y2 > 0.96, v = cut ? 1 : b.y2, xv = (2 * u - 1 - P[8]) / P[0], yv = (1 - 2 * v - P[9]) / P[5];
  const wx = m[0] * xv + m[4] * yv - m[8], wy = m[1] * xv + m[5] * yv - m[9], wz = m[2] * xv + m[6] * yv - m[10], L = Math.hypot(wx, wz); if (!(wy < -0.035 * L)) return null;
  const t = Math.min(-camH / wy, 5 / L); return { d: L * t, x: m[12] + wx * t, z: m[14] + wz * t, cut };
}
// Punkty z floorScan (w prawo, w przód, wysokość) -> świat [x, y, z, ...] dla widoku; floorY: wysokość podłogi w układzie ARCore.
export function localToWorld(pts, { m }, floorY, skip = null) {
  const l = Math.hypot(m[8], m[10]) || 1, fx = -m[8] / l, fz = -m[10] / l, out = new Float32Array(pts.length); let n = 0;
  for (let i = 0; i < pts.length; i += 3) { const X = pts[i], F = pts[i + 1]; if (skip && skip(X, F)) continue; out[n++] = m[12] + fx * F - fz * X; out[n++] = floorY + pts[i + 2]; out[n++] = m[14] + fz * F + fx * X; }
  return out.subarray(0, n);
}
// Głębia obiektu: mediana próbek ARCore w środkowej części ramki (u, v znormalizowane).
export function boxDepth(samples, b) {
  const mx = (b.x2 - b.x1) * 0.25, my = (b.y2 - b.y1) * 0.25, ds = [];
  for (const [u, v, d] of samples) if (d > 0.15 && u >= b.x1 + mx && u <= b.x2 - mx && v >= b.y1 + my && v <= b.y2 - my) ds.push(d);
  if (ds.length < 2) return 0;
  ds.sort((a, c) => a - c); return ds[Math.floor(ds.length / 2)];
}

// Poprawka pozycji ARCore: obrót th wokół początku + przesunięcie (tx, tz) w płaszczyźnie podłogi.
// Pozwala skleić mapę po „skoku” ARCore (np. po przewróceniu) i korygować powolny dryf dopasowaniem skanu.
export class PoseFix {
  constructor() { this.th = 0; this.tx = 0; this.tz = 0; }
  pt(x, z) { const c = Math.cos(this.th), s = Math.sin(this.th); return { x: c * x - s * z + this.tx, z: s * x + c * z + this.tz }; }
  pose(p) { const q = this.pt(p.x, p.z); return { x: q.x, y: p.y, z: q.z, heading: wrapA(p.heading + this.th) }; }
  // punkty [x, y, z, ...] -> nowa tablica w układzie mapy
  pts3(a) {
    if (!a || (!this.th && !this.tx && !this.tz)) return a;
    const c = Math.cos(this.th), s = Math.sin(this.th), o = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += 3) { const x = a[i], z = a[i + 2]; o[i] = c * x - s * z + this.tx; o[i + 1] = a[i + 1]; o[i + 2] = s * x + c * z + this.tz; }
    return o;
  }
  // po skoku: surowa pozycja raw ma odpowiadać poprzedniej poprawionej pozycji fixedPrev
  anchor(raw, fixedPrev) {
    this.th = wrapA(fixedPrev.heading - raw.heading);
    const c = Math.cos(this.th), s = Math.sin(this.th);
    this.tx = fixedPrev.x - (c * raw.x - s * raw.z); this.tz = fixedPrev.z - (s * raw.x + c * raw.z);
  }
  // po „locie”: przesuwamy tak, by obecna pozycja wypadła w ostatniej dobrej, ale OBROTU NIE ZMIENIAMY –
  // obrót liczy żyroskop i jest dobry nawet wtedy, gdy pozycja ucieka (człowiek mógł się w tym czasie obrócić)
  anchorPos(raw, good) {
    const c = Math.cos(this.th), s = Math.sin(this.th);
    this.tx = good.x - (c * raw.x - s * raw.z); this.tz = good.z - (s * raw.x + c * raw.z);
  }
  // wynik dopasowania skanu (obrót dth wokół (cx, cz) + przesunięcie) dołożony do poprawki; k – jaka część
  apply(m, cx, cz, k = 1) {
    const dth = m.dth * k, dx = m.dx * k, dz = m.dz * k, c = Math.cos(dth), s = Math.sin(dth);
    const ox = this.tx - cx, oz = this.tz - cz;
    this.th = wrapA(this.th + dth); this.tx = c * ox - s * oz + cx + dx; this.tz = s * ox + c * oz + cz + dz;
  }
}
function wrapA(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

// Strażnik pozycji. Rozróżnia:
//  - "reloc": skok pozycji zaraz po utracie śledzenia – ARCore odnalazł się sam i poprawił pozycję (ufamy mu),
//  - "jump": pojedynczy skok bez utraty śledzenia – też zwykle poprawka ARCore (ufamy, tylko krótka pauza mapy),
//  - "start"/"end": „lot” – pozycja przez dłuższą chwilę szybsza niż idzie człowiek (np. drzwi przed kamerą);
//    to błąd, który trzeba skleić z ostatnią dobrą pozycją.
// Pozycja robota na silnikach. Kamera 25 cm nad podłogą często nie widzi nic charakterystycznego i ARCore „odjeżdża” nawet stojącemu robotowi
// (w logu ponad 1 m/s, razem dziesiątki metrów). Kierunek liczy z żyroskopu i jest dobry. Dlatego: kierunek z ARCore, a droga z komend silników.
// Gdy ktoś robota podniesie (silniki stoją, a zmienia się pochylenie, przechył albo kierunek), pozycję przez ten czas podaje ARCore – z ręki widzi dobrze.
const wheel = (x) => (Math.abs(x) < 0.005 ? 0 : Math.sign(x) * (0.25 + 0.75 * Math.min(1, Math.abs(x))));   // jak w programie Pico
export class RobotPose {   // camF (m): kamera tyle przed osią kół – przy obrocie w miejscu zatacza łuk
  constructor({ mps = 0.6, tau = 0.12, lag = 0.15, camF = 0 } = {}) { Object.assign(this, { mps, tau, lag, camF }); this.q = [[-1e9, 0]]; this.v = 0; this.onT = -1e9; this.carried = false; this.flips = 0; this.cut = 0; this.way = 0; this.rest = null; this.quiet = []; }
  motors(now, l, r) { const u = (wheel(l) + wheel(r)) / 2; if (Math.abs(this.q[this.q.length - 1][1] - u) > 1e-6) this.q.push([now, u]); if (l || r) this.onT = now; while (this.q.length > 2 && this.q[1][0] < now - 1500) this.q.shift(); }
  // prev: poprzednia pozycja na mapie, cand: co mówi ARCore, att: { tilt, roll } w °, k: nauczona poprawka prędkości
  next(prev, cand, now, dt, att = null, k = 1) {
    let h = cand.heading; if (Math.abs(wrapA(h - prev.heading)) > Math.max(0.45, 7 * dt)) { h = prev.heading; this.flips++; }
    if (att) this.hand(now, att, h);
    if (this.carried) { const dx = cand.x - prev.x, dz = cand.z - prev.z, d = Math.hypot(dx, dz), m = Math.min(1, (2.5 * dt) / Math.max(1e-6, d)); return { x: prev.x + dx * m, y: cand.y, z: prev.z + dz * m, heading: h }; }
    const cf = this.camF; let x = prev.x - Math.sin(prev.heading) * cf, z = prev.z + Math.cos(prev.heading) * cf;   // oś kół
    for (let t = now - dt * 1000; t < now; ) { const d = Math.min(10, now - t); t += d; let u = 0; for (const e of this.q) { if (e[0] > t - this.tau * 1000) break; u = e[1]; } this.v += (u - this.v) * Math.min(1, d / 1000 / this.lag); const s = this.v * this.mps * k * d / 1000; x += Math.sin(h) * s; z -= Math.cos(h) * s; this.way += Math.abs(s); }
    x += Math.sin(h) * cf; z -= Math.cos(h) * cf; this.cut += Math.hypot(cand.x - x, cand.z - z); return { x, y: cand.y, z, heading: h };
  }
  hand(now, { tilt, roll }, h) {
    const still = now - this.onT > 900; if (!still) { this.quiet = []; this.rest = null; if (this.carried) this.carried = false; return; }
    this.quiet.push([now, tilt, roll, h]); while (this.quiet.length > 2 && now - this.quiet[1][0] >= 1000) this.quiet.shift();
    if (!this.rest) { this.rest = { tilt, roll, h }; return; }
    const o = this.quiet[0], calm = now - o[0] > 900 && this.quiet.every((q) => Math.abs(q[1] - tilt) < 2.5 && Math.abs(q[2] - roll) < 2.5 && Math.abs(wrapA(q[3] - h)) < 0.05);
    if (!this.carried) { if (Math.abs(tilt - this.rest.tilt) > 8 || Math.abs(roll - this.rest.roll) > 8 || Math.abs(wrapA(h - this.rest.h)) > 0.45) this.carried = true; }
    else if (calm && Math.abs(tilt) < 25 && Math.abs(roll) < 12) { this.carried = false; this.rest = { tilt, roll, h }; }
  }
}
// pochylenie i przechył telefonu (°) z macierzy widoku ARCore
export function viewAttitude({ m }) { const c = (a) => Math.max(-1, Math.min(1, a)); return { tilt: (Math.asin(c(-m[9])) * 180) / Math.PI, roll: (Math.asin(c(m[1])) * 180) / Math.PI }; }
export class PoseGuard {
  constructor({ maxSpeed = 1.8, maxStep = 0.3, calmSpeed = 0.8, calmMs = 1000 } = {}) {
    Object.assign(this, { maxSpeed, maxStep, calmSpeed, calmMs }); this.hist = []; this.prev = null; this.active = false; this.since = 0; this.calmSince = 0; this.lostAt = -1e9;
  }
  update(raw, now, lost = false) {
    if (lost) this.lostAt = now;
    this.step = this.prev ? Math.hypot(raw.x - this.prev.x, raw.z - this.prev.z) : 0;
    this.turn = this.prev && raw.heading != null ? Math.abs(wrapA(raw.heading - this.prev.h)) : 0;
    this.prev = { x: raw.x, z: raw.z, h: raw.heading };
    // pojedynczy skok (pozycji albo obrotu o >40° w klatce): nie liczymy go do prędkości – okno zaczyna się od nowa
    if (!this.active && (this.step > this.maxStep || this.turn > 0.7)) {
      this.hist = [{ t: now, x: raw.x, z: raw.z }]; this.speed = 0;
      return now - this.lostAt < 3000 ? "reloc" : "jump";
    }
    this.hist.push({ t: now, x: raw.x, z: raw.z }); while (this.hist.length && now - this.hist[0].t > 600) this.hist.shift();
    const h0 = this.hist[0], dt = (now - h0.t) / 1000;
    this.speed = dt > 0.3 ? Math.hypot(raw.x - h0.x, raw.z - h0.z) / dt : 0;
    if (!this.active) {
      if (this.speed > this.maxSpeed) { this.active = true; this.since = now; this.calmSince = 0; return "start"; }
      return null;
    }
    if (this.speed < this.calmSpeed && this.step < 0.1 && this.turn < 0.3 && !lost) { if (!this.calmSince) this.calmSince = now; } else this.calmSince = 0;
    if (this.calmSince && now - this.calmSince >= this.calmMs) { this.active = false; this.hist = []; return "end"; }
    return null;
  }
}

// Czy po zgubieniu wolno znów wpisywać na mapę? Na podstawie dopasowania widoku do mapy (matchScan):
//  "new" – widok w większości poza znaną mapą (nowe miejsce, nie ma z czym się kłócić),
//  "ok"  – widok zgadza się z mapą bez poprawki,
//  "fix" – zgadza się po poprawce (wynik nie na krawędzi zakresu),
//  "wait" – kłóci się z mapą: nie mapujemy, żeby nie nadpisać dobrej mapy złą pozycją.
export function judgeView(m, edge = false) {
  if (!m) return "wait";
  if (m.known < 0.3 * m.n) return "new";
  if (m.score0 >= 0.25 * m.n) return "ok";
  // poprawka tylko przy wyraźnym, jednoznacznym dopasowaniu (najlepsze miejsce dużo lepsze od drugiego)
  const clear = m.second == null || m.score - m.second >= 0.08 * m.n;
  if (!edge && clear && m.score - m.score0 > Math.max(3, 0.2 * m.n) && m.score > 0.45 * m.n) return "fix";
  return "wait";
}

// Sprawdzenie drogi przed krokiem: ile metrów na wprost jest naprawdę wolne w pasie szerokości robota.
// cls – klasy z segmentacji (siatka lw x lh, wiersz 0 = góra obrazu), view – {m, P} z chwili zdjęcia, floorY – wysokość podłogi.
// Piksele podłogi/dywanu pomijamy zawsze (kartka, odblask, dywan to nie przeszkoda). Dla pozostałych:
//  a) gdzie ich promień trafia w podłogę w pasie robota – tam stoi podstawa przeszkody,
//  b) depthAt(u, v) (głębia w metrach) – punkt na wysokości robota w pasie (np. kanapa na nóżkach, widziana „nad” podłogą).
// Wynik: wolna odległość (trzeci najbliższy kandydat, żeby pojedynczy błędny piksel nie blokował) i powód.
export function freeAhead(cls, lw, lh, view, floorY, { floorIds, depthAt = null, halfW = 0.2, robotH = 0.25, minH = 0.06, maxD = 2.5 } = {}) {
  const { m, P } = view, cx = m[12], cy = m[13], cz = m[14];
  let fx = -m[8], fz = -m[10]; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
  const rx = -fz, rz = fx;
  const segC = [], depC = [];
  for (let j = 0; j < lh; j++) for (let i = 0; i < lw; i++) {
    if (floorIds.has(cls[j * lw + i])) continue;
    const u = (i + 0.5) / lw, v = (j + 0.5) / lh, xn = 2 * u - 1, yn = 1 - 2 * v;
    const dvx = (xn - P[8]) / P[0], dvy = (yn - P[9]) / P[5];
    const wx = m[0] * dvx + m[4] * dvy - m[8], wy = m[1] * dvx + m[5] * dvy - m[9], wz = m[2] * dvx + m[6] * dvy - m[10];
    if (wy < -1e-4 && floorY < cy) {
      const t = (floorY - cy) / wy, ox = wx * t, oz = wz * t;
      const fwd = ox * fx + oz * fz, lat = ox * rx + oz * rz;
      if (fwd > 0.05 && fwd < maxD && Math.abs(lat) < halfW) segC.push(fwd);
    }
    if (depthAt) {
      const d = depthAt(u, v);
      if (d > 0.1 && d < maxD + 1) {
        const ox = wx * d, oy = wy * d, oz = wz * d, h = cy + oy - floorY;
        const fwd = ox * fx + oz * fz, lat = ox * rx + oz * rz;
        if (h > minH && h < robotH && fwd > 0.05 && fwd < maxD && Math.abs(lat) < halfW) depC.push(fwd);
      }
    }
  }
  const third = (a) => (a.length >= 3 ? a.sort((x, y) => x - y)[2] : Infinity);
  const a = third(segC), b = third(depC);
  return { free: Math.min(maxD, a, b), why: a <= b ? (a < Infinity ? "seg" : null) : "depth", nSeg: segC.length, nDepth: depC.length };
}
