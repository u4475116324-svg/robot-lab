// Robot v0.4: telefon jako mózg, człowiek (na razie) jako silniki.
import { Brain, DEFAULTS, MOVES, STATE_NAMES, CLS, parseIntent, floorScan } from "./brain.js";

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
const LITERT_WASM = "https://cdn.jsdelivr.net/npm/@litertjs/core@2.6.0/wasm/";
const VERSION = "0.4.1";

// stan współdzielony (zadeklarowany na początku, bo używają go wszystkie części)
const sensors = { yaw: 0, tiltDeg: null, up: [0, 1, 0], gyroHz: 0, source: "brak" };
const logBuf = [];
const t0 = performance.now();

/* ---------- błędy na ekranie ---------- */
const errors = [];
function showErr(msg) {
  const box = $("#errBox"); box.hidden = false;
  box.textContent += (box.textContent ? "\n" : "") + "Błąd: " + msg; errors.push(String(msg)); log("error", { msg: String(msg) });
}
window.addEventListener("error", (e) => showErr(e.message || e));
window.addEventListener("unhandledrejection", (e) => showErr((e.reason && (e.reason.message || e.reason)) || "nieznany"));

/* ---------- ustawienia ---------- */
const SETTINGS_KEY = "robot-settings-v1";
const settings = Object.assign({
  camHeightCm: 15, tiltAuto: true, tiltDeg: DEFAULTS.tiltDeg, vfovDeg: DEFAULTS.vfovDeg,
  stopDist: DEFAULTS.stopDist, conf: DEFAULTS.conf, personNear: DEFAULTS.personNear, catNear: DEFAULTS.catNear,
  cues: true, voice: true, det: "yolo26n-320.tflite", depth: "yolo26n-depth-384.tflite", res: "640x480",
}, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"));
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

const FIELDS = [
  ["camHeightCm", "number"], ["tiltAuto", "checkbox"], ["tiltDeg", "number"], ["vfovDeg", "number"],
  ["stopDist", "number"], ["conf", "number"], ["personNear", "number"], ["catNear", "number"],
  ["cues", "checkbox"], ["voice", "checkbox"], ["det", "select"], ["depth", "select"], ["res", "select"],
];
function bindSettings() {
  for (const [key, type] of FIELDS) {
    const el = $("#set-" + key); if (!el) continue;
    if (type === "checkbox") el.checked = !!settings[key]; else el.value = settings[key];
    el.onchange = () => {
      settings[key] = type === "checkbox" ? el.checked : type === "number" ? Number(el.value) : el.value;
      saveSettings(); applyBrainConfig();
    };
  }
}
function brainConfig() {
  return {
    camHeight: settings.camHeightCm / 100,
    tiltDeg: settings.tiltAuto && sensors.tiltDeg != null ? sensors.tiltDeg : settings.tiltDeg,
    vfovDeg: settings.vfovDeg, stopDist: settings.stopDist, slowDist: Math.max(settings.stopDist * 2, 0.8),
    conf: settings.conf, personNear: settings.personNear, catNear: settings.catNear,
  };
}
const brain = new Brain(brainConfig());
function applyBrainConfig() { brain.setConfig(brainConfig()); }

/* ---------- log ---------- */
function log(type, data) {
  logBuf.push({ t: Math.round(performance.now() - t0), type, ...data });
  if (logBuf.length > 30000) logBuf.splice(0, 5000);
}
function downloadLog() {
  const blob = new Blob([JSON.stringify({ version: VERSION, ua: navigator.userAgent, settings, events: logBuf })], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `robot-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- czujniki: obrót (żyroskop) i pochylenie (grawitacja) ---------- */
function startSensors() {
  // 1) Generic Sensor API (Gyroscope + GravitySensor). Chrome potrafi odmówić (NotAllowedError) –
  // 2) wtedy przechodzimy na zdarzenie devicemotion, które działa bez pytania.
  let gotGyro = false, gotGrav = false;
  const setUp = (v) => {
    const n = Math.hypot(...v) || 1; sensors.up = v.map((x) => x / n);
    sensors.tiltDeg = (Math.atan2(-sensors.up[2], sensors.up[1]) * 180) / Math.PI;
  };
  try {
    const Grav = window.GravitySensor || window.Accelerometer;
    if (Grav) {
      const g = new Grav({ frequency: 30 }); let lp = null;
      g.addEventListener("reading", () => {
        let v = [g.x, g.y, g.z];
        if (!window.GravitySensor) { lp = lp ? lp.map((x, i) => x * 0.9 + v[i] * 0.1) : v; v = lp; }
        gotGrav = true; setUp(v);
      });
      g.addEventListener("error", (e) => log("sensor-error", { what: "gravity", err: e.error.name }));
      g.start();
    }
  } catch (e) { log("sensor-error", { what: "gravity", err: e.message }); }
  try {
    if (window.Gyroscope) {
      const gy = new Gyroscope({ frequency: 60 }); let last = null, n = 0, tS = performance.now();
      gy.addEventListener("reading", () => {
        const t = gy.timestamp;
        if (last != null) { const dt = (t - last) / 1000, u = sensors.up; sensors.yaw += ((gy.x * u[0] + gy.y * u[1] + gy.z * u[2]) * dt * 180) / Math.PI; }
        last = t; n++; gotGyro = true; sensors.gyroHz = (n * 1000) / (performance.now() - tS); sensors.source = "żyroskop";
      });
      gy.addEventListener("error", (e) => log("sensor-error", { what: "gyro", err: e.error.name }));
      gy.start();
    }
  } catch (e) { log("sensor-error", { what: "gyro", err: e.message }); }
  // zapas: devicemotion (prędkość obrotu w °/s i przyspieszenie z grawitacją)
  let lastT = null, lp2 = null;
  window.addEventListener("devicemotion", (e) => {
    const a = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!gotGrav && a && a.x != null) { const v = [a.x, a.y, a.z]; lp2 = lp2 ? lp2.map((x, i) => x * 0.9 + v[i] * 0.1) : v; setUp(lp2); }
    const now = performance.now();
    if (!gotGyro && r && r.alpha != null && lastT != null) {
      const dt = Math.min(0.2, (now - lastT) / 1000), u = sensors.up;
      // alpha = wokół osi z, beta = wokół x, gamma = wokół y (°/s)
      sensors.yaw += (r.beta * u[0] + r.gamma * u[1] + r.alpha * u[2]) * dt;
      sensors.source = "devicemotion";
    }
    lastT = now;
  });
  setTimeout(() => log("sensors", { source: sensors.source, gyro: gotGyro, gravity: gotGrav, tilt: sensors.tiltDeg }), 2000);
}

/* ---------- głos robota i polecenia dla człowieka ---------- */
let plVoice = null, lastCueAt = 0, lastCue = "";
function loadVoice() {
  const pick = () => { plVoice = speechSynthesis.getVoices().find((v) => (v.lang || "").toLowerCase().startsWith("pl")) || null; };
  if ("speechSynthesis" in window) { pick(); try { speechSynthesis.addEventListener("voiceschanged", pick); } catch {} }
}
function speak(text, { priority = false } = {}) {
  if (!("speechSynthesis" in window) || !text) return;
  if (priority) speechSynthesis.cancel(); else if (speechSynthesis.speaking) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = "pl-PL"; if (plVoice) u.voice = plVoice; u.rate = 1.1;
  speechSynthesis.speak(u);
}
function say(text) {           // zdanie robota
  if (!text) return;
  $("#sayLine").textContent = "🤖 " + text; log("say", { text });
  if (settings.voice) speak(text, { priority: true });
}
function cue(move) {           // krótkie polecenie ruchu dla człowieka
  const m = MOVES[move]; if (!m || !settings.cues) return;
  const now = performance.now();
  if (m.cue === lastCue && now - lastCueAt < 4000) return;
  if (now - lastCueAt < 900) return;
  lastCue = m.cue; lastCueAt = now; speak(m.cue);
}

/* ---------- rozpoznawanie mowy ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, continuous = false;
function startListening(cont = false) {
  if (!SR) { say("Nie mam rozpoznawania mowy w tej przeglądarce."); return; }
  continuous = cont;
  if (listening) return;
  rec = new SR(); rec.lang = "pl-PL"; rec.interimResults = false; rec.continuous = cont; rec.maxAlternatives = 3;
  rec.onresult = (e) => {
    const res = e.results[e.results.length - 1];
    if (speechSynthesis.speaking) return;                       // nie słuchaj samego siebie
    let intent = null, heard = res[0].transcript;
    for (let i = 0; i < res.length && !intent; i++) { intent = parseIntent(res[i].transcript); if (intent) heard = res[i].transcript; }
    $("#heard").textContent = `„${heard}”` + (intent ? ` → ${intent}` : " (nie rozumiem)");
    log("heard", { text: heard, intent, conf: +(res[0].confidence || 0).toFixed(2) });
    if (intent) doCommand(intent); else if (!continuous) say("Nie rozumiem.");
  };
  rec.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") log("sr-error", { err: e.error }); };
  rec.onend = () => { listening = false; updateMicUi(); if (continuous) setTimeout(() => startListening(true), 250); };
  try { rec.start(); listening = true; } catch (e) { log("sr-error", { err: e.message }); }
  updateMicUi();
}
function stopListening() { continuous = false; try { rec && rec.stop(); } catch {} listening = false; updateMicUi(); }
function updateMicUi() {
  $("#btnMic").textContent = listening ? (continuous ? "🎙 słucham ciągle…" : "🎙 słucham…") : "🎤 Powiedz komendę";
  $("#btnMic").classList.toggle("on", listening);
}

/* ---------- komendy ---------- */
function doCommand(intent) {
  const reply = brain.command(intent, performance.now(), sensors.yaw);
  log("command", { intent });
  say(reply);
}

/* ---------- Pico przez Web Serial (na później) ---------- */
let serialWriter = null, lastSerial = 0;
async function connectPico() {
  if (!("serial" in navigator)) { say("Ta przeglądarka nie ma Web Serial."); return; }
  try {
    const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x2e8a }] });
    await port.open({ baudRate: 115200 });
    serialWriter = port.writable.getWriter();
    $("#picoState").textContent = "Pico: połączone"; log("pico", { state: "connected" });
  } catch (e) { $("#picoState").textContent = "Pico: " + e.message; }
}
function sendMotors(move) {
  if (!serialWriter) return;
  const now = performance.now(); if (now - lastSerial < 50) return; lastSerial = now;
  const m = MOVES[move] || MOVES.stop;
  serialWriter.write(new TextEncoder().encode(`M ${Math.round(m.l * 100)} ${Math.round(m.r * 100)}\n`)).catch(() => {});
}

/* ---------- modele i kamera ---------- */
let YOLO = null;
async function getYolo() { if (!YOLO) YOLO = (await import("../vendor/ultralytics-yolo/dist/index.js")).YOLO; return YOLO; }
function timed(p, ms, what) { return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: brak odpowiedzi w ${ms / 1000} s`)), ms))]); }
async function loadModel(file) { const Y = await getYolo(); return timed(Y.load("models/" + file, { litertWasmUrl: LITERT_WASM }), 120000, "wczytanie " + file); }

let manifest = { det: [], depth: [] };
async function loadManifest() {
  manifest = await (await fetch("models/manifest.json", { cache: "no-cache" })).json();
  for (const kind of ["det", "depth"]) {
    const el = $("#set-" + kind);
    el.innerHTML = manifest[kind].map((v) => `<option value="${v.file}">${v.label}</option>`).join("");
    if (!manifest[kind].some((v) => v.file === settings[kind])) settings[kind] = manifest[kind][0].file;
  }
}

const video = $("#cam");
let stream = null;
async function startCamera() {
  const [w, h] = settings.res.split("x").map(Number);
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: w }, height: { ideal: h } }, audio: false });
  video.srcObject = stream; await video.play();
  for (let i = 0; i < 40 && !video.videoWidth; i++) await sleep(50);
}

/* ---------- główna pętla ---------- */
let running = false, wakeLock = null, det = null, depth = null;
let lastScan = null, lastScanAt = 0, lastDets = [], lastBoxes = [], srcW = 1, srcH = 1;
let fps = 0, detMs = 0, depthMs = 0;

async function startRobot() {
  if (running) return;
  $("#btnStart").disabled = true; $("#status").textContent = "Wczytuję modele…";
  try {
    det = await loadModel(settings.det);
    depth = await loadModel(settings.depth);
    $("#status").textContent = "Uruchamiam kamerę…";
    await startCamera();
  } catch (e) { $("#status").textContent = "Błąd: " + (e.message || e); $("#btnStart").disabled = false; return; }
  startSensors();
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
  running = true; $("#btnStop").disabled = false;
  $("#status").textContent = `detekcja: ${det.device}, głębia: ${depth.device}`;
  log("start", { det: settings.det, depth: settings.depth, detDevice: det.device, depthDevice: depth.device, cam: `${video.videoWidth}x${video.videoHeight}` });
  say("Cześć! Jestem gotowy.");
  drawLoop();
  let cycle = 0, secStart = performance.now(), secN = 0;
  while (running) {
    const tc = performance.now();
    let bmp;
    try { bmp = await createImageBitmap(video); } catch { await nextFrame(); continue; }
    try {
      const r = await det.predict(bmp, { conf: settings.conf, classes: [CLS.person, CLS.cat] });
      detMs = r.speed.inference; srcW = r.width || bmp.width; srcH = r.height || bmp.height;
      lastBoxes = r.boxes;
      lastDets = r.boxes.map((b) => ({ cls: b.cls, conf: b.conf, cx: ((b.x1 + b.x2) / 2 / srcW) * 2 - 1, h: (b.y2 - b.y1) / srcH }));
      if (cycle % 2 === 0) {
        const d = await depth.predict(bmp, { colormap: "gray", depthViz: "metric" });
        depthMs = d.speed.inference;
        if (d.depth_range && d.depth.length === d.width * d.height * 4) {
          applyBrainConfig();
          lastScan = floorScan(d.depth, d.width, d.height, d.depth_range, brain.cfg);
          lastScanAt = performance.now();
        }
      }
    } catch (e) { showErr("liczenie: " + (e.message || e)); bmp.close(); break; }
    bmp.close();
    const now = performance.now();
    const scan = now - lastScanAt < 1500 ? lastScan : null;
    const res = brain.update({ dets: lastDets, scan, yaw: sensors.yaw }, now);
    if (res.say) say(res.say);
    showMove(res.move, res.state, res.sub);
    cue(res.move);
    sendMotors(res.move);
    log("cycle", {
      state: res.state, sub: res.sub, move: res.move, front: scan ? +scan.front.toFixed(2) : null,
      dets: lastDets.map((d) => [d.cls, +d.cx.toFixed(2), +d.h.toFixed(2)]),
      yaw: +sensors.yaw.toFixed(1), tilt: sensors.tiltDeg != null ? +sensors.tiltDeg.toFixed(1) : null,
      ms: Math.round(now - tc),
    });
    cycle++; secN++;
    if (now - secStart > 1000) { fps = (secN * 1000) / (now - secStart); secN = 0; secStart = now; updateStats(); }
    await nextFrame();
  }
  stopRobot();
}
function stopRobot() {
  running = false;
  try { wakeLock?.release(); } catch {} wakeLock = null;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  try { det && det.free(); depth && depth.free(); } catch {} det = depth = null;
  showMove("stop", "idle", null); sendMotors("stop");
  $("#btnStart").disabled = false; $("#btnStop").disabled = true; $("#status").textContent = "zatrzymany";
  log("stop", {});
}

/* ---------- wyświetlanie ---------- */
let shownMove = null;
function showMove(move, state, sub) {
  const m = MOVES[move] || MOVES.stop;
  if (move !== shownMove) {
    $("#arrow").textContent = m.arrow; $("#moveLabel").textContent = m.label;
    $("#moveBox").className = "move " + (move === "stop" ? "stop" : move.startsWith("turn") ? "turn" : "go");
    shownMove = move;
  }
  $("#stateLine").textContent = (STATE_NAMES[state] || state) + (sub ? ` · ${sub}` : "");
}
function updateStats() {
  $("#stFps").textContent = fps.toFixed(1);
  $("#stDet").textContent = Math.round(detMs);
  $("#stDepth").textContent = Math.round(depthMs);
  $("#stFront").textContent = lastScan && Number.isFinite(lastScan.front) ? lastScan.front.toFixed(2) + " m" : "wolno";
  $("#stTilt").textContent = sensors.tiltDeg != null ? Math.round(sensors.tiltDeg) + "°" : "–";
  $("#stYaw").textContent = Math.round(sensors.yaw) + "°"; $("#stYaw").title = sensors.source;
}
function drawLoop() {
  const ov = $("#ov"), ctx = ov.getContext("2d");
  const radar = $("#radar"), rc = radar.getContext("2d");
  const step = () => {
    if (!running) { ctx.clearRect(0, 0, ov.width, ov.height); return; }
    if (video.videoWidth && ov.width !== video.videoWidth) { ov.width = video.videoWidth; ov.height = video.videoHeight; }
    ctx.clearRect(0, 0, ov.width, ov.height);
    const sx = ov.width / srcW, sy = ov.height / srcH;
    ctx.lineWidth = Math.max(2, ov.width / 160); ctx.font = `${Math.max(14, ov.width / 22)}px system-ui`;
    for (const b of lastBoxes) {
      const col = b.cls === CLS.person ? "#3ddc84" : "#ffb020";
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.strokeRect(b.x1 * sx, b.y1 * sy, (b.x2 - b.x1) * sx, (b.y2 - b.y1) * sy);
      ctx.fillText(`${b.cls === CLS.person ? "człowiek" : "kot"} ${Math.round(b.conf * 100)}%`, b.x1 * sx + 4, Math.max(18, b.y1 * sy - 6));
    }
    drawRadar(rc, radar.width, radar.height);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function drawRadar(c, W, H) {
  c.clearRect(0, 0, W, H);
  const maxR = 3, ox = W / 2, oy = H - 12, s = (H - 24) / maxR;
  c.strokeStyle = "#1f242b"; c.fillStyle = "#8a93a0"; c.font = "12px system-ui"; c.lineWidth = 1;
  for (let r = 1; r <= maxR; r++) { c.beginPath(); c.arc(ox, oy, r * s, Math.PI, 2 * Math.PI); c.stroke(); c.fillText(r + " m", ox + 4, oy - r * s + 12); }
  c.strokeStyle = "rgba(255,92,92,.7)"; c.beginPath(); c.arc(ox, oy, brain.cfg.stopDist * s, Math.PI, 2 * Math.PI); c.stroke();
  const scan = lastScan;
  if (scan) {
    const n = scan.rays.length, half = scan.hfov / 2, dA = scan.hfov / (n - 1);
    for (let i = 0; i < n; i++) {
      const a = (i / (n - 1)) * 2 * half - half, d = Math.min(scan.rays[i], maxR);
      const col = scan.rays[i] < brain.cfg.stopDist ? "rgba(255,92,92,.75)" : scan.rays[i] < brain.cfg.slowDist ? "rgba(255,176,32,.6)" : "rgba(77,163,255,.35)";
      c.fillStyle = col; c.beginPath(); c.moveTo(ox, oy);
      c.arc(ox, oy, d * s, -Math.PI / 2 + a - dA / 2, -Math.PI / 2 + a + dA / 2); c.closePath(); c.fill();
    }
    for (const d of lastDets) {
      const a = d.cx * half;
      c.strokeStyle = d.cls === CLS.person ? "#3ddc84" : "#ffb020"; c.lineWidth = 3;
      c.beginPath(); c.moveTo(ox, oy); c.lineTo(ox + Math.sin(a) * maxR * s, oy - Math.cos(a) * maxR * s); c.stroke();
    }
  }
  c.fillStyle = "#fff"; c.beginPath(); c.arc(ox, oy, 6, 0, 7); c.fill();
}

/* ---------- start ---------- */
$("#btnStart").onclick = startRobot;
$("#btnStop").onclick = () => { running = false; };
$("#btnMic").onclick = () => (listening ? stopListening() : startListening(false));
$("#chkCont").onchange = (e) => (e.target.checked ? startListening(true) : stopListening());
document.querySelectorAll("[data-cmd]").forEach((b) => (b.onclick = () => doCommand(b.dataset.cmd)));
$("#btnLog").onclick = downloadLog;
$("#btnPico").onclick = connectPico;
$("#ver").textContent = "v" + VERSION;
loadVoice();
loadManifest().then(bindSettings).catch((e) => showErr("manifest: " + e.message));
