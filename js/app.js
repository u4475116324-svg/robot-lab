// Robot v0.5: telefon jako mózg, człowiek (na razie) jako silniki.
// Tryb „z mapą” = sesja ARCore (pozycja + głębia ARCore + YOLO na obrazie z AR + mapa mieszkania).
// Tryb „bez mapy” = zwykła kamera + model głębi (jak v0.4).
import { Brain, DEFAULTS, MOVES, STATE_NAMES, CLS, FURN_COCO, parseCommand, matchCommand, normalize, floorScan, floorFit, FitTracker, scanFromPoints, scanPts } from "./brain.js?v=0.16.0";
import { corridorFront } from "./hidemap.js?v=0.16.0";
import { GridMap } from "./map.js?v=0.16.0";
import { TurnModel } from "./turn.js?v=0.16.0";
import { ARSession, arSupported, classifyPoints, viewAngles, boxGround, localToWorld, unprojectPoint, boxDepth, PoseFix, PoseGuard, RobotPose, viewAttitude, judgeView, freeAhead } from "./xr.js?v=0.16.0";
import { Mind, toBrainResult, sayPolish } from "./mind.js?v=0.16.0";
import { meow, chirp, purr, growl, beep, giggle, ding, fanfare, munch, startMusic, stopMusic, unlockAudio } from "./sounds.js?v=0.16.0";
import { KotekMowi, bodyFor, BODY, fits as doesPose, poses, MOVES as POSES, SKELETON } from "./pose.js?v=0.16.0";
import { BLOCKS, MAX_STEPS, CELL, cleanSteps, route, Notes } from "./program.js?v=0.16.0";
import { Recorder, Sounds, VOICES, MAX_REC_MS, play as playRec, stopPlay } from "./recorder.js?v=0.16.0";
import { TiltFilter } from "./tilt.js?v=0.16.0";
import { floorEdge, groundAt, median, NOSE, segFit, fusePts, segTrust, settle } from "./floor.js?v=0.16.0";
import { Pet, Gaze, BabaJaga, BabaBack, DanceStop, drawGame, smallTalk, statusIcon, paceMs, isTech, forVoice, ToyHunt } from "./play.js?v=0.16.0";
import { StallGuard, NudgeCheck } from "./stall.js?v=0.16.0";
import { connectPico as openPicoLink } from "./picolink.js?v=0.16.0";

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
const LITERT_WASM = "https://cdn.jsdelivr.net/npm/@litertjs/core@2.6.0/wasm/";
const VERSION = "0.16.0";

// stan współdzielony
const sensors = { yaw: 0, rate: 0, tiltDeg: null, up: [0, 1, 0], gyroHz: 0, source: "brak" };
const logBuf = [];
const t0 = performance.now();

/* ---------- błędy ---------- */
function showErr(msg) {
  const box = $("#errBox"); box.hidden = false;
  box.textContent += (box.textContent ? "\n" : "") + "Błąd: " + msg; log("error", { msg: String(msg) });
}
window.addEventListener("error", (e) => showErr(e.message || e));
window.addEventListener("unhandledrejection", (e) => showErr((e.reason && (e.reason.message || e.reason)) || "nieznany"));

/* ---------- ustawienia ---------- */
const SETTINGS_KEY = "robot-settings-v1";
const settings = Object.assign({
  camHeightCm: 25, tiltAuto: true, tiltDeg: DEFAULTS.tiltDeg, vfovDeg: DEFAULTS.vfovDeg,
  stopDist: DEFAULTS.stopDist, conf: DEFAULTS.conf, personNear: DEFAULTS.personNear, catNear: DEFAULTS.catNear,
  confirmHits: DEFAULTS.confirmHits, cues: true, voice: true,
  det: "yolo26n-320.tflite", depth: "yolo26n-depth-384.tflite", res: "640x480", camera: "user",
  arDepthModel: true, maxWords: 5, preciseHome: false, poseOnFace: false, robotName: "Robik", needName: true, turnRateDps: 90, driveSpeed: 60, turnSpeed: 40, navMode: "segments", pathCheck: true, segSize: "256", robotHeightCm: 27, robotWidthCm: 17, camFwdCm: 6, stallGuard: true, goUnder: false, logDepth: false,
  useMind: true, mindModel: "450m", mindSize: "256", mindBackend: "local", mindUrl: "", mindKey: "", mindRemoteModel: "", flipY: true,
}, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"));
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
// 0.5.7: model głębi psuł mapę (skala względem ARCore skakała 0,3–0,6) – jednorazowo wyłączony; można włączyć w ustawieniach
if (!settings.mig083) { settings.arDepthModel = true; settings.mig083 = true; saveSettings(); }   // 0.8.3: odległości z modelu są już poprawne, a ARCore przy podłodze często nic nie widzi
// 0.6.8: mowa robota (zdania i polecenia ruchu) domyślnie wyłączona – tylko do testów; kocie dźwięki zostają
if (!settings.mig090) { settings.voice = true; settings.cues = false; settings.mig068 = settings.mig090 = true; saveSettings(); }   // 0.9.0: głos = rozmowa i zabawa; opis ruchów to osobna opcja
if (!settings.mig068) { settings.voice = false; settings.cues = false; settings.mig068 = true; saveSettings(); }
// 0.8.1: robot z telefonem ma ok. 20 cm, przednia kamera jest tuż pod czubkiem (wcześniej zakładałem 25 i 15 cm)
if (!settings.mig081) { if (settings.robotHeightCm === 25) settings.robotHeightCm = 20; if (settings.camHeightCm === 15) settings.camHeightCm = 19; settings.mig081 = true; saveSettings(); }
// 0.8.3: nowy uchwyt (5°) – z modelu 3D kamera wychodzi ok. 25 cm nad podłogą, a czubek telefonu ok. 27; od wysokości kamery zależą wszystkie odległości
if (!settings.mig083h) { if (settings.camHeightCm === 19) settings.camHeightCm = 25; if (settings.robotHeightCm === 20) settings.robotHeightCm = 27; settings.mig083h = true; saveSettings(); }
// 0.8.6: szerokość z kołami z modelu 3D to ok. 16 cm (20 było moim zgadywaniem i zamykało wąskie przejścia)
if (!settings.mig086) { if (settings.robotWidthCm === 20) settings.robotWidthCm = 17; settings.mig086 = true; saveSettings(); }
const FIELDS = [
  ["camHeightCm", "number"], ["tiltAuto", "checkbox"], ["tiltDeg", "number"], ["vfovDeg", "number"],
  ["stopDist", "number"], ["conf", "number"], ["personNear", "number"], ["catNear", "number"], ["confirmHits", "number"],
  ["cues", "checkbox"], ["voice", "checkbox"], ["det", "select"], ["depth", "select"], ["res", "select"], ["camera", "select"],
  ["useMind", "checkbox"], ["mindModel", "select"], ["mindSize", "select"], ["mindBackend", "select"],
  ["mindUrl", "text"], ["mindKey", "text"], ["mindRemoteModel", "text"], ["flipY", "checkbox"],
  ["arDepthModel", "checkbox"], ["maxWords", "number"], ["navMode", "select"], ["robotName", "text"], ["needName", "checkbox"], ["poseOnFace", "checkbox"], ["preciseHome", "checkbox"], ["turnRateDps", "number"], ["driveSpeed", "number"], ["turnSpeed", "number"], ["pathCheck", "checkbox"], ["segSize", "select"], ["robotHeightCm", "number"], ["robotWidthCm", "number"], ["camFwdCm", "number"], ["stallGuard", "checkbox"], ["goUnder", "checkbox"], ["logDepth", "checkbox"],
];
function bindSettings() {
  for (const [key, type] of FIELDS) {
    const el = $("#set-" + key); if (!el) continue;
    if (type === "checkbox") el.checked = !!settings[key]; else el.value = settings[key];
    el.onchange = () => {
      settings[key] = type === "checkbox" ? el.checked : type === "number" ? Number(el.value) : el.value;
      saveSettings(); applyBrainConfig();
      if (key === "flipY" && ar) ar.flipY = settings.flipY;
      if (key === "voice" || key === "cues") updateVoiceBtn();
    };
  }
}
// Model głębi z kamery przy podłodze ściska odległości (bliska podłoga „2 m”, ściana 4 m dalej „3 m”) – każda klatka dostaje własną
// poprawkę z podłogi, której odległość znamy z wysokości i pochylenia kamery (floorFit). Bez podłogi w kadrze: poprawka sprzed chwili.
const FIT_KEY = "robot-depth-fit", fits = new FitTracker(); try { const f = JSON.parse(localStorage.getItem(FIT_KEY)); if (f && f.b > 0) fits.prior = f; } catch {}
let floorSeen = 0, floorAll = 0, depthLogAt = 0, depthLogN = 0;
function frameFit(d, yaw, t, seg = null) {   // seg: poprawka z pikseli podłogi według segmentacji (pewniejsza)
  let x = floorFit(d.depth, d.width, d.height, d.depth_range, brain.cfg); const u = seg && seg(x); if (u && u.fit) x = { ...u.fit, cols: x ? x.cols : 0.3 }; const z = fits.next(x, yaw, t); floorAll++; if (x) floorSeen++;
  if (floorAll % 40 === 0) { log("floor", { seen: floorSeen, of: floorAll, a: +z.fit.a.toFixed(3), b: +z.fit.b.toFixed(3), tilt: sensors.tiltDeg && +sensors.tiltDeg.toFixed(1) }); if (x) localStorage.setItem(FIT_KEY, JSON.stringify({ a: x.a, b: x.b })); }
  return { ...z, floor: !!x };
}
// opcja: małe mapy głębi (36×48, bez zdjęć) w logu – do strojenia na prawdziwym mieszkaniu
function logDepthFrame(d, z, yaw) {
  const now = performance.now(); if (!settings.logDepth || now - depthLogAt < 700 || depthLogN > 350 || !(/hide|find|come|chase/.test(brain.state) || (segNav && brain.state === "explore"))) return;
  depthLogAt = now; depthLogN++; let b = ""; for (let y = 0; y < 48; y++) for (let x = 0; x < 36; x++) b += String.fromCharCode(d.depth[(Math.floor((y + 0.5) * d.height / 48) * d.width + Math.floor((x + 0.5) * d.width / 36)) * 4]);
  log("depth", { w: 36, h: 48, range: d.depth_range.map((v) => +v.toFixed(3)), a: +z.fit.a.toFixed(3), b: +z.fit.b.toFixed(3), sure: z.sure, yaw: +yaw.toFixed(1), tilt: +brain.cfg.tiltDeg.toFixed(1), z: btoa(b) });
}
function brainConfig() {
  return {
    camHeight: settings.camHeightCm / 100,
    tiltDeg: settings.tiltAuto && sensors.tiltDeg != null ? (frameTilt != null && running ? frameTilt : sensors.tiltDeg) : settings.tiltDeg,
    vfovDeg: settings.vfovDeg, stopDist: settings.stopDist, slowDist: Math.max(settings.stopDist * 2, 0.8),
    conf: settings.conf, personNear: settings.personNear, catNear: settings.catNear,
    confirmHits: settings.confirmHits, useMind: settings.useMind, preciseHome: settings.preciseHome, navMode: settings.navMode, driveScale: (settings.driveSpeed || 60) / 60,
    robotH: settings.robotHeightCm / 100, robotW: settings.robotWidthCm / 100, camFwd: (settings.camFwdCm || 0) / 100, under: !!settings.goUnder,
    obstacleMaxH: settings.robotHeightCm / 100 + 0.03,   // co wisi wyżej (blat, siedzisko krzesła), pod tym robot przejedzie
    // poziomy kąt widzenia (kadr pionowy 3:4): z pionowego kąta z ustawień
    hfovDeg: (2 * Math.atan(Math.tan(((settings.vfovDeg || 65) * Math.PI) / 360) * 0.75) * 180) / Math.PI,
  };
}
const brain = new Brain(brainConfig()), SPEED_KEY = "robot-speed-k2";   // k2: stara była uczona na ściśniętych odległościach (wychodziło 0,5)
brain.speedK = Number(localStorage.getItem(SPEED_KEY)) || 1;   // nauczona poprawka prędkości jazdy
function applyBrainConfig() { brain.setConfig(brainConfig()); }

/* ---------- dziennik na ekranie: co robi i dlaczego stoi ---------- */
let feedLast = "", feedN = 1;
function feed(text, warn = false) {
  const el = $("#feed"); if (!el || !text) return; const t = new Date().toTimeString().slice(0, 8);
  if (text === feedLast && el.firstChild) { el.firstChild.innerHTML = ""; feedN++; } else { feedN = 1; feedLast = text; if (el.firstChild && el.firstChild.className === "dim") el.textContent = ""; el.prepend(document.createElement("div")); }
  const d = el.firstChild, tm = document.createElement("time"); tm.textContent = t; d.className = warn ? "w" : ""; d.append(tm, text + (feedN > 1 ? ` (×${feedN})` : "")); while (el.childNodes.length > 40) el.lastChild.remove();
}
const m1 = (x) => Number(x).toFixed(1).replace(".", ","), spotTxt = (e) => (e.spot ? `${e.name ? e.name + ", " : ""}${m1(e.len)} m drogi, zasłoni mnie w ${Math.round(e.hidden * 100)}%` : "nic nie znalazłem");
function feedFrom(type, e) {
  switch (type) {
    case "say": return feed("🤖 " + e.text);
    case "command": return feed(`komenda: ${e.intent}${e.arg ? " " + e.arg : ""}`);
    case "stall": return feed(`silniki pracują, a robot ${e.kind === "turn" ? "się nie obraca" : "nie jedzie"} – cofam (${e.n}. raz)`, true);
    case "hide": switch (e.ev) {
      case "explore": return e.goal ? feed(`przystanek ${e.stops}: jadę obejrzeć miejsce ${m1(e.len)} m stąd`) : feed("nie widzę już nieznanych miejsc");
      case "avoid": return feed(e.why === "pomyłka" ? "jednak wolne, jadę dalej" : `${e.why}: tędy nie, szukam objazdu`);
      case "home-look": return feed(e.ok ? "poznaję to miejsce: tu zaczynałem" : "to nie wygląda jak start");
      case "relocate": return feed(e.s != null ? `dopasowanie do startu: poprawka ${m1(Math.hypot(e.dx, e.dz))} m` : "za mało widzę, żeby dopasować start");
      case "kick": return feed("koła stoją, a z przodu wolno: biorę rozpęd (próg albo dywan?)");
      case "detour": return feed("znam objazd z mapy");
      case "narrow": return feed("szerokie drogi obejrzane, sprawdzam węższe przejazdy");
      case "unmoved": return feed("silniki pracowały, a stoję: o coś się oparłem");
      case "giveup": return feed("tam się nie dostanę, wybieram inne miejsce");
      case "hop": return feed("wiem, dokąd dalej: jadę bez rozglądania");
      case "door": return feed(`widzę przejście szerokie na ${Math.round(e.w * 100)} cm`);
      case "room": return feed(e.ok ? `inny pokój: widzę ${m1(e.m2)} m² podłogi za progiem` : "to nie był inny pokój, szukam dalej");
      case "explore-end": return feed(`zwiedzanie: ${e.area} m² podłogi, ${e.stops} przystanków, ${Math.round(e.sec / 60)} min`);
      case "hide-retreat": return feed("za ciasno, wycofuję się swoim śladem", true);
      case "hide-start": return feed("rozglądam się za kryjówką");
      case "hide-floor": return feed(`rozejrzałem się: ${e.sure} dobrych pomiarów, ${e.guess} niepewnych`, e.sure < 5);
      case "hide-plan": return feed("kryjówka: " + spotTxt(e), !e.spot); case "hide-replan": return feed("lepsza kryjówka: " + spotTxt(e));
      case "hide-lost": return feed("ta kryjówka jednak nie zasłania, szukam innej", true);
      case "hide-arrived": return feed("dojechałem, sprawdzam, czy mnie widać");
      case "hide-check": return feed(e.hidden ? "nie widać mnie" : `widać mnie (${e.person ? "widzę człowieka" : "nic mnie nie zasłania"}), próba ${e.try + 1}`, !e.hidden);
    } return;
    case "path-check": return e.free < 0.6 ? feed(`droga zajęta: tylko ${m1(Math.max(0, e.free))} m (${e.why === "seg" ? "podłoga się kończy" : e.why === "depth" ? "coś stoi" : "?"})`, true) : undefined;
    case "track-lost": return feed("ARCore zgubił pozycję", true); case "track-ok": return e.ms > 400 ? feed(`ARCore wrócił po ${m1(e.ms / 1000)} s`) : undefined;
    case "pose-flip": return feed("odrzuciłem przeskok kierunku z ARCore", true);
    case "carried": return feed(e.on ? "ktoś mnie podniósł" : "stoję znowu na podłodze");
    case "why": return feed("stoję: " + e.why, true);
    case "mind": return feed(`duży model odpowiedział po ${m1(e.ms / 1000)} s`);
    case "det-hang": case "ar-frozen": case "no-pose": return feed(e.txt, true);
    case "det-error": case "frame-error": case "path-check-error": case "track-error": return feed("błąd: " + e.err, true);
    case "ar-end": return feed("koniec trybu AR");
  }
}
/* Strażnik zawieszenia: gdy robot ma zadanie, a od 3 s stoi – zapisz i pokaż dlaczego. */
let standAt = 0, whyAt = 0, whyLast = "", detAt = 0, checkAt = 0, lastArFrameAt = 0, noPoseAt = 0, noPoseStep = 0;
function whyStanding(now) {
  const T = brain.turn, d = lastRes && lastRes.detail;
  if (arRunning && now - lastArFrameAt > 1500) return `ARCore nie daje klatek od ${m1((now - lastArFrameAt) / 1000)} s`;
  if (arRunning && noPoseAt) return `ARCore nie zna pozycji od ${m1((now - noPoseAt) / 1000)} s (za blisko ściany, ciemno albo zasłonięta kamera)`;
  if (glitch) return "pozycja z ARCore uciekła, czekam, aż się uspokoi";
  if (mind.busy) return "duży model liczy";
  if (detBusy && now - detAt > 2500) return `detekcja liczy już ${m1((now - detAt) / 1000)} s`;
  if (checkBusy && now - checkAt > 2500) return `sprawdzanie drogi liczy już ${m1((now - checkAt) / 1000)} s`;
  if (now - lastScanAt > 1500) return `brak pomiaru odległości od ${m1((now - lastScanAt) / 1000)} s`;
  if (brain.hold && T && !T.settled(now)) return `czekam, aż przestanie się obracać (zostało ${Math.round(T.lead(now))}°)`;
  if (lastScan && lastScan.front < brain.cfg.stopDist) return `coś ${m1(lastScan.front)} m przede mną${d ? " · " + d : ""}`;
  return d || `czekam (${brain.state} · ${brain.sub || "-"}${brain.seg ? " · " + brain.seg.phase : ""})`;
}
setInterval(() => {
  const now = performance.now(), busy = (running || arRunning) && !handMode && !/^(idle|hidden)$/.test(brain.state);
  if (arRunning && lastArFrameAt && now - lastArFrameAt > 1500 && serialWriter && (lastMotors.l || lastMotors.r)) sendMotors("stop");
  if (detBusy && now - detAt > 8000) { detBusy = false; log("det-hang", { txt: "detekcja się zawiesiła, próbuję dalej", ms: Math.round(now - detAt) }); }
  if (checkBusy && now - checkAt > 8000) { checkBusy = false; log("det-hang", { txt: "sprawdzanie drogi się zawiesiło, próbuję dalej", ms: Math.round(now - checkAt) }); }
  const still = busy && (lastArFrameAt && arRunning && now - lastArFrameAt > 1500 || noPoseAt || !lastRes || lastRes.move === "stop"); if (!still) { standAt = 0; whyLast = ""; return; }
  if (!standAt) standAt = now; const why = whyStanding(now), kind = why.replace(/[\d,]+/g, "#");
  if (now - standAt > 3000 && (kind !== whyLast || now - whyAt > 5000)) {
    whyLast = kind; whyAt = now; const T = brain.turn, age = (x) => (x ? Math.round(now - x) : null);
    log("why", { why, stoi: Math.round(now - standAt), state: brain.state, sub: brain.sub, seg: brain.seg && brain.seg.phase, front: lastScan && Number.isFinite(lastScan.front) ? +lastScan.front.toFixed(2) : null, scan: age(lastScanAt), frame: age(lastArFrameAt), depth: lastDepthFrame ? age(lastDepthFrame.t) : null, det: detBusy ? age(detAt) : 0, check: checkBusy ? age(checkAt) : 0, noPose: age(noPoseAt), mind: !!mind.busy, turn: T ? { lead: Math.round(T.lead(now)), k: Math.round(T.k), tau: +T.tau.toFixed(2), min: T.minPulse } : null, hz: brain.hz ? { depthN: brain.hz.depthN, sureN: brain.hz.sureN, tries: brain.hz.tries } : null });
  }
}, 500);

/* ---------- log ---------- */
function log(type, data) { try { feedFrom(type, data || {}); } catch {} logBuf.push({ t: Math.round(performance.now() - t0), type, ...data }); if (logBuf.length > 30000) logBuf.splice(0, 5000); }
// log trzymamy też w telefonie (ostatnie 4000 zdarzeń), żeby przeładowanie strony go nie kasowało
const LOG_KEY = "robot-log-cur", LOG_PREV_KEY = "robot-log-prev";
try { const cur = localStorage.getItem(LOG_KEY); if (cur) localStorage.setItem(LOG_PREV_KEY, cur); localStorage.removeItem(LOG_KEY); } catch {}
setInterval(() => { try { if (logBuf.length > 3) localStorage.setItem(LOG_KEY, JSON.stringify({ version: VERSION, at: new Date().toISOString(), events: logBuf.slice(-4000) })); } catch {} }, 5000);
function downloadLog() {
  const safe = { ...settings, mindKey: settings.mindKey ? "***" : "" };
  let prev = null; try { prev = JSON.parse(localStorage.getItem(LOG_PREV_KEY) || "null"); } catch {}
  const m = map || loadMap();
  const blob = new Blob([JSON.stringify({ version: VERSION, ua: navigator.userAgent, settings: safe, events: logBuf, map: m ? m.toJSON() : null, previous: prev })], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `robot-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const tiltF = new TiltFilter(); let frameTilt = null, motorT = 0, pitchLog = 0;   // frameTilt: pochylenie z chwili zrobienia zdjęcia, które właśnie liczymy
const tiltFace = () => (!arRunning && settings.camera === "user" ? 1 : -1), tiltGyro = (degs) => tiltF.gyro(performance.now(), -tiltFace() * degs, performance.now() - motorT > 700);
/* ---------- czujniki (tryb bez mapy; w ARCore obrót bierzemy z pozycji) ---------- */
let dmBound = false;
function startSensors() {
  let gotGyro = false, gotGrav = false;
  const setUp = (v) => { const n = Math.hypot(...v) || 1; sensors.up = v.map((x) => x / n); 
    // pochylenie kamery, + = patrzy w górę. Przednia kamera patrzy w stronę ekranu (+z), tylna w przeciwną – znak jest odwrotny!
    const face = !arRunning && settings.camera === "user" ? 1 : -1;
    sensors.tiltDeg = (Math.atan2(face * sensors.up[2], sensors.up[1]) * 180) / Math.PI; tiltF.gravity(performance.now(), sensors.tiltDeg); };
  try {
    const Grav = window.GravitySensor || window.Accelerometer;
    if (Grav) {
      const g = new Grav({ frequency: 30 }); let lp = null;
      g.addEventListener("reading", () => { let v = [g.x, g.y, g.z]; if (!window.GravitySensor) { lp = lp ? lp.map((x, i) => x * 0.9 + v[i] * 0.1) : v; v = lp; } gotGrav = true; setUp(v); });
      g.addEventListener("error", (e) => log("sensor-error", { what: "gravity", err: e.error.name })); g.start();
    }
  } catch (e) { log("sensor-error", { what: "gravity", err: e.message }); }
  try {
    if (window.Gyroscope) {
      const gy = new Gyroscope({ frequency: 60 }); let last = null;
      gy.addEventListener("reading", () => { const t = gy.timestamp;
        if (last != null && !arRunning) { const dt = (t - last) / 1000, u = sensors.up, w = ((gy.x * u[0] + gy.y * u[1] + gy.z * u[2]) * 180) / Math.PI; sensors.yaw += w * dt; sensors.rate = Math.abs(w); tiltGyro((gy.x * 180) / Math.PI); }
        last = t; if (!gotGyro) $("#sensorWarn").hidden = true; gotGyro = true; sensors.source = "żyroskop"; });
      gy.addEventListener("error", (e) => log("sensor-error", { what: "gyro", err: e.error.name })); gy.start();
    }
  } catch (e) { log("sensor-error", { what: "gyro", err: e.message }); }
  let lastT = null, lp2 = null;
  if (dmBound) return; dmBound = true;   // ponowna próba (retrySensors) nie dokłada drugiego słuchacza
  window.addEventListener("devicemotion", (e) => {
    const a = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!gotGrav && a && a.x != null) { const v = [a.x, a.y, a.z]; lp2 = lp2 ? lp2.map((x, i) => x * 0.9 + v[i] * 0.1) : v; setUp(lp2); }
    const now = performance.now();
    if (!gotGyro && !arRunning && r && r.alpha != null && lastT != null) {
      const dt = Math.min(0.2, (now - lastT) / 1000), u = sensors.up;
      const w = r.beta * u[0] + r.gamma * u[1] + r.alpha * u[2]; sensors.yaw += w * dt; sensors.rate = Math.abs(w); tiltGyro(r.beta); if (sensors.source === "brak") $("#sensorWarn").hidden = true; sensors.source = "devicemotion";
    }
    lastT = now;
  });
  setTimeout(() => {
    log("sensors", { source: sensors.source, gyro: gotGyro, gravity: gotGrav, tilt: sensors.tiltDeg });
    // bez czujnika obrotu „rozglądanie się po 45°” nie wie, kiedy przestać – liczymy obrót z czasu i prosimy o zgodę
    if (sensors.source === "brak") {
      $("#sensorWarn").hidden = false;
      log("sensor-warning", { msg: "brak czujnika obrotu – obrót liczony z czasu", rate: settings.turnRateDps });
      // co mówi przeglądarka o zgodzie (Chrome nie pokazuje pytania o czujniki – ma tylko „zezwalaj / blokuj”)
      Promise.all(["gyroscope", "accelerometer"].map((n) => navigator.permissions?.query({ name: n }).then((r) => `${n}: ${r.state}`).catch(() => `${n}: ?`)))
        .then((st) => { $("#sensorState").textContent = "Stan zgody w przeglądarce: " + st.join(", "); log("sensor-permission", { st }); });
    }
  }, 2000);
}

/* ---------- głos robota ---------- */
let plVoice = null, lastCueAt = 0, lastCue = "", lastCueMove = "";
function loadVoice() {
  const pick = () => { plVoice = speechSynthesis.getVoices().find((v) => (v.lang || "").toLowerCase().startsWith("pl")) || null; };
  if ("speechSynthesis" in window) { pick(); try { speechSynthesis.addEventListener("voiceschanged", pick); } catch {} }
}
let talking = 0;   // numer trwającej wypowiedzi, 0 = cisza
function speak(text, { priority = false, rate = 1.1 } = {}) {
  text = text && forVoice(text); if (!("speechSynthesis" in window) || !text) return;
  if (priority) speechSynthesis.cancel(); else if (speechSynthesis.speaking) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = "pl-PL"; if (plVoice) u.voice = plVoice; u.rate = rate; const id = talking = (speak.n = (speak.n || 0) + 1);
  u.onend = u.onerror = () => { lastSpokeAt = performance.now(); if (talking === id) talking = 0; };
  lastSpokeAt = performance.now() + 5000;   // do końca wypowiedzi
  speechSynthesis.speak(u);
}
let lastSpokeAt = 0;
// szybki przełącznik na głównym ekranie: mowa robota (zdania + polecenia ruchu) wł./wył.
function updateVoiceBtn() { const on = settings.voice; $("#btnVoice").textContent = on ? "🔊 Mowa: wł." : "🔇 Mowa: wył."; $("#btnVoice").classList.toggle("on", on); }
function toggleVoice() {
  const on = !settings.voice; settings.voice = on; saveSettings();
  $("#set-voice").checked = on; updateVoiceBtn();
  if (!on) speechSynthesis.cancel(); else speak("Mowa włączona.", { priority: true });
}
function say(text) { if (!text) return; $("#sayLine").textContent = "🤖 " + text; log("say", { text }); if (settings.voice && (settings.cues || !isTech(text))) speak(text, { priority: true }); }
// „90°” -> „90 stopni”, „0,8 m” -> „0,8 metra” (do podpowiedzi głosem na początku kroku)
const sayDetail = (d) => !d ? "" : d.endsWith("°") ? ` ${parseInt(d)} stopni` : /^[\d,.]+ m$/.test(d) ? ` ${d.replace(" m", "")} metra` : `, ${d}`;
function cue(move, state, detail) {
  const m = MOVES[move]; if (!m || !settings.cues || !settings.voice) return;
  // jazda ciągła zmienia ruch co chwilę – głosem tylko obroty i stop, bez „prosto / lekko w lewo”
  if (settings.navMode === "continuous" && /^(forward|slow)/.test(move)) return;
  // w spoczynku robot milczy, a „stop” mówi tylko raz – inaczej co 4 s zagłuszał komendy (log: „echo”)
  if (state === "idle" || (move === "stop" && lastCue === m.cue)) { if (move === "stop") lastCue = m.cue; return; }
  const now = performance.now();
  if ((m.cue === lastCue && now - lastCueAt < 4000) || now - lastCueAt < 900) return;
  const text = m.cue + (move !== lastCueMove ? sayDetail(detail) : "");
  lastCue = m.cue; lastCueAt = now; lastCueMove = move; speak(text);
}

/* ---------- rozpoznawanie mowy ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, continuous = false, stopHeardAt = -1e9;
// robot niczym się nie zajmuje: stoi albo tylko obraca się w miejscu za człowiekiem / robi sztuczkę
const calm = () => /^(idle|hidden|turnTo|trick|sway)$/.test(brain.state);
const NOTES_KEY = "robot-notes"; let noteWait = 0;
const notes = new Notes((() => { try { return JSON.parse(localStorage.getItem(NOTES_KEY)); } catch { return []; } })());
function storeNotes() { try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes.list)); } catch {} drawNotes(); }
function saveNote(text) { const n = notes.add(text); if (!n) return say("Nie dosłyszałem. Spróbuj jeszcze raz."); storeNotes(); log("note", { n: notes.list.length }); say(`Zapamiętałem: ${n.text}.`); }
function drawNotes() {
  const el = $("#notesList"); el.textContent = notes.list.length ? "" : "Nic jeszcze nie zapamiętałem.";
  for (const n of [...notes.list].reverse()) { const row = document.createElement("div"), b = document.createElement("button"), t = document.createElement("span"); row.className = "noterow"; t.textContent = `${n.text} (${new Date(n.t).toLocaleDateString("pl-PL")})`; b.textContent = "🗑"; b.onclick = () => { notes.list = notes.list.filter((q) => q !== n); storeNotes(); }; row.append(t, b); el.append(row); }
}
const CHAT = new Set(["greet", "games", "play", "babajaga", "babajagaback", "dancestop", "kotekmowi", "toys", "howareyou", "thanks", "bye", "likeme", "age", "clock", "note", "recall", "program", "record", "playrec", "name", "help", "joke", "feed"]);
function startListening(cont = false) {
  if (!SR) { say("Nie mam rozpoznawania mowy w tej przeglądarce."); return; }
  continuous = cont; if (listening) return;
  rec = new SR(); rec.lang = "pl-PL"; rec.interimResults = true; rec.continuous = cont; rec.maxAlternatives = 3;
  rec.onresult = (e) => {
    const res = e.results[e.results.length - 1];
    // „stop” działa od razu, w połowie zdania – nie czeka, aż rozpoznawanie uzna wypowiedź za skończoną (przy pracujących silnikach trwa to sekundy)
    if (!res.isFinal) {
      const busy = brain.state !== "idle" && brain.state !== "hidden"; if (!busy) return;
      for (let i = 0; i < res.length; i++) { const c = parseCommand(res[i].transcript); if (c && c.intent === "stop") { stopHeardAt = performance.now(); log("heard", { text: res[i].transcript, intent: "stop", interim: true }); $("#heard").textContent = `„${res[i].transcript}” → stop`; doCommand("stop"); return; } }
      return;
    }
    if (performance.now() - stopHeardAt < 2500 && [...res].some((r) => (parseCommand(r.transcript) || {}).intent === "stop")) return;   // to samo „stop”, już wykonane
    if (performance.now() < noteWait && res[0].transcript.trim() && !speechSynthesis.speaking && performance.now() - lastSpokeAt > 600) {   // po „zapamiętaj”: następna wypowiedź to treść notatki
      noteWait = 0; const c = parseCommand(res[0].transcript); if (c && c.intent === "stop") return say("Dobrze, nic nie zapisuję."); return saveNote(res[0].transcript.replace(/^\s*[żz]e\s+/i, ""));
    }
    const names = [settings.robotName || ""].filter(Boolean);
    const alts = []; for (let i = 0; i < res.length; i++) alts.push(res[i].transcript);
    // komenda: reguły na wszystkich wersjach z rozpoznawania, dopiero potem porównanie „na ucho”
    let cmd = null, heard = alts[0];
    for (const a of alts) { cmd = parseCommand(a); if (cmd) { heard = a; break; } }
    if (!cmd) for (const a of alts) { cmd = matchCommand(a, names); if (cmd) { heard = a; break; } }
    const nHeard = normalize(heard), nName = normalize(settings.robotName || "");
    const addressed = /\b(robo[tc]|kotek|kotku|kotecz|kot\b|kici)/.test(nHeard) || (nName && nHeard.includes(nName));
    // nie słuchaj samego siebie (także echa tuż po wypowiedzi) – ale „stop” działa zawsze
    const isStop = cmd && cmd.intent === "stop";
    if (!isStop && (speechSynthesis.speaking || performance.now() - lastSpokeAt < 800)) { log("heard-ignored", { text: heard, why: "echo" }); return; }
    // słuchanie ciągłe przy innych domownikach: komenda tylko z imieniem („Robik, szukaj mnie”) – stop zawsze
    // gdy świeci mordka i robot stoi, na krótkie rozmówki („cześć”, „w co się bawimy”) odpowiada też bez wołania
    const chat = cmd && !cmd.fuzzy && faceOn && calm() && brain.state !== "hidden" && CHAT.has(cmd.intent) && heard.trim().split(/\s+/).length <= 5;
    if (continuous && settings.needName && !isStop && !addressed && !chat) {
      $("#heard").textContent = `„${heard}” (bez imienia – nie do mnie)`;
      log("heard-ignored", { text: heard, why: "no-name", alts }); if (cmd && !cmd.fuzzy) faceNote("name", heard);
      // w czasie jazdy silniki zagłuszają mowę i z „stop” wychodzi np. „zamieć”: na krótkie, niezrozumiałe słowo robot przystaje i nasłuchuje
      if (!cmd && heard.trim().split(/\s+/).length <= 2 && !calm()) { brain.hushT = performance.now() + 2500; sendMotors("stop"); log("hush", { text: heard }); faceNote("what", heard); }
      return;
    }
    // w trybie ciągłym rozmowa w pokoju nie może sterować robotem: tylko krótkie komendy (stop – zawsze)
    const words = heard.trim().split(/\s+/).length - (addressed ? 1 : 0);
    if (cmd && continuous && !isStop && cmd.intent !== "note" && words > (settings.maxWords || 5)) {
      $("#heard").textContent = `„${heard}” (za długie – to chyba rozmowa, nie komenda)`;
      log("heard-ignored", { text: heard, why: "long", words }); return;
    }
    $("#heard").textContent = `„${heard}”` + (cmd ? ` → ${cmd.intent}${cmd.arg ? " (" + cmd.arg + ")" : ""}${cmd.fuzzy ? ` (zrozumiałem jako „${cmd.fuzzy}”)` : ""}` : " (nie rozumiem)");
    log("heard", { text: heard, intent: cmd && cmd.intent, arg: cmd && cmd.arg, fuzzy: cmd && cmd.fuzzy, alts, conf: +(res[0].confidence || 0).toFixed(2) });
    if (cmd) doCommand(cmd.intent, cmd.arg);
    else if (!calm()) { brain.hushT = performance.now() + 2500; sendMotors("stop"); log("hush", { text: heard }); faceNote("what", heard); }   // w trakcie zadania: nie rozumiem = przystań i posłuchaj, nie przerywaj zadania miauczeniem
    else if (!continuous || addressed) { const only = nName ? nHeard.trim() === nName : false; if (!only && !/^(?:(?:hej|robo\S*|kot|kotek|kotku|kotecz\S*|kici\S*) ?)+$/.test(nHeard.trim())) faceNote("what", heard); reactConfused(nName ? nHeard.trim() === nName || /^(?:(?:hej|robo\S*|kot|kotek|kotku|kotecz\S*|kici\S*) ?)+$/.test(nHeard.trim()) : false); }
  };
  rec.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") log("sr-error", { err: e.error }); };
  rec.onspeechstart = () => { if (brain.state !== "idle" && brain.state !== "hidden") log("speech", { state: brain.state }); };
  rec.onend = () => { listening = false; updateMicUi(); if (continuous) setTimeout(() => startListening(true), 250); };
  try { rec.start(); listening = true; } catch (e) { log("sr-error", { err: e.message }); }
  updateMicUi();
}
function stopListening() { continuous = false; try { rec && rec.stop(); } catch {} listening = false; updateMicUi(); }
function updateMicUi() {
  $("#btnMic").textContent = listening ? (continuous ? "🎙 słucham ciągle…" : "🎙 słucham…") : "🎤 Powiedz komendę";
  $("#btnMic").classList.toggle("on", listening);
}

/* ---------- mapa ---------- */
const MAP_KEY = "robot-map-v1";
let map = null;
function loadMap() {
  try { const o = JSON.parse(localStorage.getItem(MAP_KEY) || "null"); if (o) return GridMap.fromJSON(o); } catch (e) { log("map-error", { err: e.message }); }
  return null;
}
const MAP_BACKUP_KEY = "robot-map-backup";
// kopia mapy sprzed zgubienia (można ją przywrócić także po zakończeniu sesji)
function backupMap(occ, trailN, why) {
  if (!map) return;
  try { const m = GridMap.fromJSON(map.toJSON()); if (occ) m.occ.set(occ); if (trailN != null) m.trail.length = Math.min(m.trail.length, trailN);
    localStorage.setItem(MAP_BACKUP_KEY, JSON.stringify({ at: new Date().toISOString(), why, map: m.toJSON() })); } catch (e) { log("map-error", { err: e.message }); }
}
const SESSION_MAP_KEY = "robot-map-session";   // mapa z zabawy bez przygotowanej mapy – osobno, nie nadpisuje głównej
function saveMap() { if (map) try { localStorage.setItem(map.session ? SESSION_MAP_KEY : MAP_KEY, JSON.stringify(map.toJSON())); } catch (e) { log("map-error", { err: e.message }); } }
function clearMap() {
  if (map && map.session && arRunning) { map = new GridMap(); map.session = true; map.setPlace("baza", 0, 0); brain.setMap(map); return say("Wyczyściłem mapę z tej zabawy."); }
  localStorage.removeItem(MAP_KEY); map = new GridMap(); map.setPlace("baza", 0, 0);
  brain.setMap(arRunning ? map : null); say("Wyczyściłem mapę.");
}

/* ---------- umysł (VLM) ---------- */
const mind = new Mind({ onStatus: (t) => ($("#mindState").textContent = t) });
async function ensureMind() {
  if (!settings.useMind) return false;
  if (settings.mindBackend === "openai") { mind.configureRemote({ url: settings.mindUrl, key: settings.mindKey, model: settings.mindRemoteModel }); return mind.ready; }
  if (!mind.ready) {
    try { await mind.loadLocal(settings.mindModel); }
    catch (e) { $("#mindState").textContent = "umysł: " + e.message.slice(0, 160); log("mind-error", { err: e.message }); return false; }
  }
  return true;
}
let lastImage = null;   // ostatnia klatka z AR (ImageData)
function frameCanvas() {
  const size = Number(settings.mindSize) || 256, c = $("#mindFrame");
  const src = lastImage && arRunning ? lastImage : null;
  const w0 = src ? src.width : video.videoWidth, h0 = src ? src.height : video.videoHeight;
  if (!w0) return null;
  const sc = size / Math.max(w0, h0), w = Math.max(32, Math.round((w0 * sc) / 32) * 32), h = Math.max(32, Math.round((h0 * sc) / 32) * 32);
  c.width = w; c.height = h; const ctx = c.getContext("2d");
  if (src) { const tmp = document.createElement("canvas"); tmp.width = src.width; tmp.height = src.height; tmp.getContext("2d").putImageData(src, 0, 0); ctx.drawImage(tmp, 0, 0, w, h); }
  else ctx.drawImage(video, 0, 0, w, h);
  return c;
}
let mindPending = false;
async function runMind(task, { forBrain = false } = {}) {
  if (mindPending) return null;
  mindPending = true;
  try {
    const ok = await ensureMind();
    if (!ok) { if (forBrain) brain.setMindResult(null); if (!forBrain) say("Mój mądry tryb jeszcze nie działa."); return null; }
    const c = frameCanvas(); if (!c) { if (forBrain) brain.setMindResult(null); return null; }
    const r = await mind.ask(task, c);
    log("mind", { task, ms: r.ms, text: r.text.slice(0, 200) });
    $("#mindState").textContent = `umysł (${(r.ms / 1000).toFixed(1)} s): ${r.text.slice(0, 100)}`;
    if (forBrain) brain.setMindResult(toBrainResult(task, r.json));
    say(sayPolish(task, r.json));
    return r;
  } catch (e) {
    log("mind-error", { err: e.message }); $("#mindState").textContent = "umysł: " + e.message;
    if (forBrain) brain.setMindResult(null); return null;
  } finally { mindPending = false; }
}

/* ---------- komendy ---------- */
function currentPose() { return arRunning && lastPose ? lastPose : null; }
const DRIVES = new Set(["come", "find", "chase", "hide", "explore", "exploreroom", "room", "goto", "forward", "back", "left", "right", "turn", "left90", "right90", "dance", "spin", "spinRight", "trick", "greet"]);
let laterCmd = null, segTried = false, segAsk = 0;   // segAsk: „stop”, dotyk albo inna komenda w czasie wczytywania modelu odwołuje jazdę
function doCommand(intent, arg) {
  log("command", { intent, arg }); segAsk++;
  if (game) { if (intent === "stop") { brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); endGame("Koniec zabawy."); } return; }   // w grze robot nie jeździ: działa tylko „stop” i dotyk
  if (intent === "babajaga" || intent === "babajagaback" || intent === "dancestop" || intent === "kotekmowi" || intent === "toys") return startGame(intent);
  if (intent === "play") return startGame(drawGame(lastGame, Math.random, canTurn()));
  if (intent === "note") { if (arg) saveNote(arg); else { noteWait = performance.now() + 12000; say("Słucham, co mam zapamiętać?"); } return; }
  if (intent === "recall") return say(notes.say(arg || ""));
  if (intent === "forgetnote") { const n = notes.removeLast(); storeNotes(); return say(n ? `Zapomniałem: ${n.text}.` : "Nic nie pamiętam."); }
  if (intent === "program") return openPanel("prog");
  if (intent === "record") { openPanel("rec"); return void recToggle(); }
  if (intent === "playrec") return void playLast("normal");
  if (intent === "feed") { if (!faceOn) showFace(true); return react(pet.feed(performance.now())); }
  // po zabawie z pozami głębia dopiero się wczytuje: bez niej robot nie widzi przeszkód, więc jazda poczeka
  if (intent === "stop") laterCmd = null; else if (running && !depth && DRIVES.has(intent)) { poseTest = wantPose = false; setToys(null); $("#btnPose").classList.remove("on"); $("#poseState").textContent = ""; laterCmd = { intent, arg, t: performance.now() }; return say("Chwileczkę, już się zbieram."); }
  if (floorTest && DRIVES.has(intent)) setFloorTest(false);
  // „do innego pokoju” i „zwiedź pokój” jeżdżą na segmentacji: najpierw wczytaj model, potem rusz (gdy się nie uda, jedź na samej głębi)
  if (running && !segNav && (intent === "room" || intent === "exploreroom" || intent === "explore") && !segTried) { segTried = true; const at = segAsk; say("Chwileczkę, przygotowuję się."); setSegNav(true).then(() => { if (running && at === segAsk) doCommand(intent, arg); }); return; }
  pet.wake(performance.now());
  if (map && map.clearTmp && intent !== "stop") map.clearTmp();
  if (intent === "face") { showFace(true); return; }
  if (intent === "screen") {
    if (sleeping) { sleeping = false; setMood("happy", 2500); chirp(); return say("Dzień dobry!"); }
    showFace(false); return say("Jestem.");
  }
  if (fun(intent)) return;
  if (handMode && !["remember", "stop", "where"].includes(intent)) return say("Teraz tylko mapuję. Powiedz na przykład: tu jest kuchnia.");
  const now = performance.now(), pose = currentPose();
  switch (intent) {
    case "remember": {
      if (!pose || !map) return say("Żeby zapamiętać miejsce, włącz tryb z mapą.");
      const name = String(arg || "").trim(); if (!name) return say("Jak nazwać to miejsce?");
      map.setPlace(name, pose.x, pose.z); saveMap(); return say(`Zapamiętałem: ${name}.`);
    }
    case "goto": {
      if (!pose || !map) return say("Żeby jeździć do miejsc, włącz tryb z mapą.");
      const place = map.findPlace(arg || "");
      if (!place) return say(`Nie znam miejsca: ${arg}.`);
      return say(brain.goto(place, now, sensors.yaw));
    }
    case "where": {
      if (!pose || !map) return say("Nie mam mapy, więc nie wiem.");
      const p = map.nearestPlace(pose.x, pose.z);
      return say(p ? (p.dist < 1.2 ? `Jestem przy: ${p.name}.` : `Jestem ${p.dist.toFixed(1).replace(".", ",")} metra od: ${p.name}.`) : "Nie znam tu jeszcze żadnych miejsc.");
    }
    case "look": {
      brain.command("stop", now, sensors.yaw);
      if (!settings.useMind) return say("Mądry tryb jest wyłączony.");
      say("Hmm, popatrzę…"); runMind("describe"); return;
    }
    default: {
      say(brain.command(intent, now, sensors.yaw));
      if (intent === "stop") { showMove("stop", "idle", null); sendMotors("stop"); }   // stop natychmiast, bez czekania na cykl
    }
  }
}

/* ---------- Pico przez Web Serial (na później) ---------- */
let serialWriter = null, lastSerial = 0, lastSerialKey = "", lastMotors = { l: 0, r: 0 };
const stall = new StallGuard();
async function connectPico() {
  try {
    const link = await openPicoLink(); serialWriter = link;
    // restart programu na Pico (Ctrl+C, Ctrl+D) – na wypadek, gdyby po Thonny został tryb poleceń
    await link.write(new Uint8Array([3])); await sleep(150); await link.write(new Uint8Array([4]));
    link.onDisconnect(() => { serialWriter = null; $("#picoState").textContent = "Pico: odłączone"; log("pico", { state: "disconnected" }); });
    link.readLoop(() => {}).catch(() => {});   // odbieramy odpowiedzi (inaczej bufor USB mógłby się zapchać)
    $("#picoState").textContent = `Pico: połączone (${link.kind === "usb" ? "USB" : "port"})`; log("pico", { state: "connected", kind: link.kind });
  } catch (e) { $("#picoState").textContent = "Pico: " + e.message; log("pico", { state: "error", err: e.message }); }
}
// pulse (ms): krótki obrót – po tylu ms sami wysyłamy stop, dokładniej niż klatka obrazu; hold: „stop” z czekania na koniec impulsu nie może go przerwać
let pulseTimer = 0, pulseUntil = 0;
function sendMotors(move, motors = null, { pulse = 0, hold = false } = {}) {
  if (!serialWriter) return;
  const now = performance.now(); if (hold && now < pulseUntil) return;
  if (pulseTimer) { clearTimeout(pulseTimer); pulseTimer = 0; pulseUntil = 0; }
  const key = move + (motors ? `${motors.l.toFixed(2)},${motors.r.toFixed(2)}` : "") + (pulse || ""); if (now - lastSerial < 45 && key === lastSerialKey && !pulse) return; lastSerial = now; lastSerialKey = key;
  const m0 = motors || MOVES[move] || MOVES.stop;   // jazda ciągła podaje dokładne moce kół
  // prędkość z ustawień: część „do przodu” i część „obrót” skalowane osobno (domyślnie 60 i 40 = jak w tabeli ruchów)
  const v = (m0.l + m0.r) / 2 * (settings.driveSpeed / 60), w = (m0.l - m0.r) / 2 * (settings.turnSpeed / 40);
  const m = { l: Math.max(-1, Math.min(1, v + w)), r: Math.max(-1, Math.min(1, v - w)) };
  lastMotors = m; if (brain.turn) brain.turn.command(now, m.l, m.r, pulse); leash.motors(now, m.l, m.r);
  serialWriter.write(new TextEncoder().encode(`M ${Math.round(m.l * 100)} ${Math.round(m.r * 100)}\n`)).catch(() => {});
  if (pulse) { pulseUntil = now + pulse; pulseTimer = setTimeout(() => { pulseTimer = 0; pulseUntil = 0; lastMotors = { l: 0, r: 0 }; lastSerialKey = "stop"; if (serialWriter) serialWriter.write(new TextEncoder().encode("M 0 0\n")).catch(() => {}); }, pulse); }
}
// model obrotu osobno dla trybu z ARCore i bez (inne opóźnienie); to, czego się nauczył, zostaje w telefonie
const TURN_KEY = "robot-turn-", TURN0 = { ar: { tau: 0.2, lag: 0.2 }, cam: { tau: 0.05, lag: 0.1 } };
let leash = new RobotPose(), leashAt = 0, leashLogAt = 0, turnMode = "", turnSavedAt = 0;
function useTurnModel(now) {
  const mode = !serialWriter ? "" : arRunning ? "ar" : "cam";
  if (mode !== turnMode) { turnMode = mode; let sv = {}; try { sv = JSON.parse(localStorage.getItem(TURN_KEY + mode)) || {}; } catch {} brain.turn = mode ? new TurnModel({ ...TURN0[mode], ...sv }) : null; }
  if (!brain.turn) return; const T = brain.turn; T.scale = settings.turnSpeed / 40;
  if (T.last && now - turnSavedAt > 3000) { turnSavedAt = now; log("turn-fit", { real: +T.last.real.toFixed(1), pred: +T.last.pred.toFixed(1), k: Math.round(T.k), tau: +T.tau.toFixed(3), min: T.minPulse }); T.last = null; localStorage.setItem(TURN_KEY + mode, JSON.stringify({ k: T.k, tau: T.tau, minPulse: T.minPulse })); }
}

/* ---------- modele ---------- */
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
// detekcja ze śledzeniem: obiekty dostają stały numer (id), więc robot trzyma się tego samego celu
let trackOk = true, camDetAt = -1e9;
async function detect(model, img) {
  // przy chowaniu się także meble – tylko po to, żeby nazwać kryjówkę
  const opts = { conf: settings.conf, classes: brain.state === "hide" ? [CLS.person, CLS.cat, ...Object.keys(FURN_COCO).map(Number)] : [CLS.person, CLS.cat] };
  if (trackOk && model.track) {
    try { return await model.track(img, { ...opts, tracker: "bytetrack.yaml" }); }
    catch (e) { trackOk = false; log("track-error", { err: e.message }); }
  }
  return model.predict(img, opts);
}
// cx: środek w poziomie (-1 lewo … 1 prawo), h: wysokość ramki, bot: dół ramki (1 = dolna krawędź obrazu – stopy „pod” kadrem = blisko)
const toDets = (boxes, W, H) => boxes.map((b) => ({ cls: b.cls, id: b.id, conf: b.conf, cx: ((b.x1 + b.x2) / 2 / W) * 2 - 1, h: (b.y2 - b.y1) / H, bot: b.y2 / H }));

/* ---------- wspólny krok decyzji ---------- */
let lastDets = [], lastBoxes = [], srcW = 1, srcH = 1, lastScan = null, lastScanAt = 0, lastPose = null;
let cycleLogN = 0;
let fps = 0, detMs = 0, depthMs = 0, secN = 0, secStart = performance.now(), lastRes = null;
function decide(now) {
  let scan = now - lastScanAt < 1500 ? lastScan : null;
  // w trybie z mapą brak świeżej głębi = „nie widzę” (stop), a nie „droga wolna”
  if (!scan && arRunning) scan = { front: 0, leftFree: 0, rightFree: 0, freestAngle: 0, blind: true };
  // brak żyroskopu (Chrome bez zgody na czujniki ruchu): obrót szacowany z czasu i komendy silników
  if (!arRunning && sensors.source === "brak") {
    const dt = Math.min(0.3, (now - (yawEstAt || now)) / 1000), k = { turnLeft: 1, turnRight: -1, turnLeftSlow: 0.55, turnRightSlow: -0.55, forwardLeft: 0.3, forwardRight: -0.3 }[lastMoveSent] || 0;
    sensors.yaw += k * settings.turnRateDps * (settings.turnSpeed / 40) * dt;
  }
  yawEstAt = now;
  const detsFresh = detSeq !== decidedSeq; decidedSeq = detSeq;
  const depthFresh = depthSeq !== decidedDepthSeq; decidedDepthSeq = depthSeq;
  // silniki pracują, a robot stoi? (tylko z podłączonym Pico – bez niego „jeździ” człowiek)
  let stalled = null; const unmoved = nudgeHit; nudgeHit = null; if (lastMotors.l || lastMotors.r) motorT = now;
  if (settings.stallGuard && serialWriter) {
    nudge.motors(now, lastMotors);
    stalled = stall.update(now, lastMotors, sensors.yaw, { gyro: arRunning || sensors.source !== "brak" });
  }
  useTurnModel(now); brain.cfg.localNav = arRunning && !!serialWriter && !handMode && !!arDepth && settings.arDepthModel;
  const res = brain.update({ dets: lastDets, detsFresh, stalled, stillFrom: stall.stillFrom, pushed: stall.pushed, still: stall.still, unmoved, view: viewNow && now - viewNow.t < 600 ? viewNow : null, depth: lastDepthFrame, depthFresh, yawOk: arRunning || sensors.source !== "brak", scan, yaw: sensors.yaw, pose: currentPose() }, now);
  // głębia liczy się tylko w jeździe, więc po ruszeniu z miejsca pierwszy pomiar przychodzi po chwili: bez niego nie jedź na ślepo
  if (running && !scan && (res.motors ? res.motors.l + res.motors.r > 0.05 : /^(forward|slow)/.test(res.move))) { res.move = "stop"; res.motors = null; res.pulse = 0; res.detail = "czekam na pomiar odległości"; brain.lastOut = { move: "stop", motors: null }; }
  lastMoveSent = res.move;
  lastRes = res;
  for (const e of brain.drainEvents()) { log(e.ev === "stall" ? "stall" : "hide", e.ev === "stall" ? { ...e, shift: stall.shift && +stall.shift.v.toFixed(2), thr: +stall.threshold.toFixed(2) } : e); if (e.ev === "hide-end" && e.aligned) localStorage.setItem(SPEED_KEY, String(e.speedK)); }
  if (res.say) say(res.say);
  if (res.need && !res.need.waiting) runMind(res.need.task, { forBrain: true });
  if (brain.checkReq) { pendingCheck = brain.checkReq; brain.checkReq = null; }
  showMove(res.move, res.state, res.sub, res.detail);
  if (faceOn) faceUpdate(res);
  if (res.say) {
    if (/Jestem!|Jestem:|Mam cię|Już wiem/.test(res.say)) setMood("happy", 2500);
    else if (/Znalazłeś mnie/.test(res.say)) { setMood("surprised", 1200); later(1200, () => setMood("happy", 2000)); }
    else if (/Utknąłem|Nie znam drogi|Nie mogę|zgubiłem/i.test(res.say)) setMood("confused", 3000);
  }
  cue(res.move, res.state, res.detail); sendMotors(res.move, res.motors, res);
  if (++cycleLogN % 3 === 0 || res.move !== lastLoggedMove || res.say) { lastLoggedMove = res.move; log("cycle", {
    state: res.state, sub: res.sub, move: res.move, seg: brain.seg ? brain.seg.phase : null, det: res.detail, ...(res.pulse ? { pulse: res.pulse } : {}), front: scan && !scan.blind ? +scan.front.toFixed(2) : null, rawFront: scan && scan.rawFront != null ? +scan.rawFront.toFixed(2) : null,
    dets: lastDets.map((d) => [d.cls, +d.cx.toFixed(2), +d.h.toFixed(2), d.id ?? null, d.dist ? +d.dist.toFixed(2) : null, d.bot != null ? +d.bot.toFixed(2) : null]), yaw: +sensors.yaw.toFixed(1),
    pose: lastPose && arRunning ? [+lastPose.x.toFixed(2), +lastPose.z.toFixed(2), +lastPose.heading.toFixed(2)] : null,
    tilt: sensors.tiltDeg != null ? +sensors.tiltDeg.toFixed(1) : null,
    ...(arRunning && arFront ? { mfront: +arFront.front.toFixed(2), msure: arFront.sure, unsure: !!(lastScan && lastScan.unsure) } : {}),
    ...(brain.hz && lastDepthFrame ? { sure: lastDepthFrame.sure } : {}), ...(brain.hz ? { hz: [+brain.hz.odo.x.toFixed(2), +brain.hz.odo.z.toFixed(2), brain.hz.depthN] } : {}),
    ...(stall.shift && !arRunning ? { shift: +stall.shift.v.toFixed(2) } : {}),
    fresh: detsFresh, bearing: brain.target && brain.target.bearing != null ? Math.round(brain.target.bearing) : null, motors: res.motors || null,
  }); }
  secN++;
  if (now - secStart > 1000) { fps = (secN * 1000) / (now - secStart); secN = 0; secStart = now; updateStats(); }
}

/* ---------- tryb bez mapy: kamera + model głębi ---------- */
const video = $("#cam");
let stream = null, running = false, wakeLock = null, det = null, depth = null;
async function startCamera() {
  const [w, h] = settings.res.split("x").map(Number);
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: settings.camera === "environment" ? "environment" : "user" }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 20, max: 30 } }, audio: false });
  video.srcObject = stream; await video.play();
  for (let i = 0; i < 40 && !video.videoWidth; i++) await sleep(50);
}
// mała szara klatka co ok. 0,13 s, niezależnie od wolniejszej detekcji: czy robot naprawdę się rusza, gdy silniki pracują
const nudge = new NudgeCheck(); let nudgeHit = null, viewNow = null;
setInterval(() => {
  const now = performance.now(); if (!running || !serialWriter || !settings.stallGuard || !smallCtx || !video.videoWidth || (now - motorT > 1600 && brain.state !== "explore") || document.hidden) return;
  smallCtx.drawImage(video, 0, 0, 48, 64); const px = smallCtx.getImageData(0, 0, 48, 64).data, g = new Float32Array(48 * 64); for (let i = 0; i < g.length; i++) g[i] = 0.3 * px[i * 4] + 0.6 * px[i * 4 + 1] + 0.1 * px[i * 4 + 2];
  const y = sensors.yaw; viewNow = { g, yaw: y, t: now }; stall.tilt = nudge.tilt = brain.cfg.tiltDeg; stall.vfov = nudge.vfov = settings.vfovDeg; stall.frame(g, 48, 64, now, y); nudgeHit = nudge.frame(g, 48, 64, now, y, stall.threshold) || nudgeHit;
  if (stall.shift && now - pitchLog > 1000) { pitchLog = now; const w = tiltF.swing(now - 1000); log("move", { v: +stall.shift.v.toFixed(3), noise: +stall.noise.toFixed(3), m: [+lastMotors.l.toFixed(2), +lastMotors.r.toFixed(2)], tilt: +(tiltF.v ?? 0).toFixed(1), grav: +(sensors.tiltDeg ?? 0).toFixed(1), ...(w ? { swing: +w.deg.toFixed(1), rate: Math.round(w.rate) } : {}) }); }
}, 130);
let lastRes0 = null;   // ostatni wynik detekcji (w zwiedzaniu z segmentacją liczony co drugą klatkę)
const smallCtx = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(48, 64).getContext("2d", { willReadFrequently: true }) : null;
async function startCameraMode() {
  if (running || arRunning) return;
  setButtons(true); $("#status").textContent = "Wczytuję modele…";
  try { det = await loadModel(settings.det); depth = await loadModel(settings.depth); $("#status").textContent = "Uruchamiam kamerę…"; await startCamera(); }
  catch (e) { $("#status").textContent = "Błąd: " + (e.message || e); setButtons(false); return; }
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
  running = true; brain.setMap(null); trackOk = true;
  $("#status").textContent = `bez mapy · detekcja: ${det.device}, głębia: ${depth.device}`;
  log("start", { mode: "camera", det: settings.det, depth: settings.depth, cam: `${video.videoWidth}x${video.videoHeight}` });
  say("Cześć! Jestem gotowy."); drawLoop();
  if (settings.useMind) ensureMind();
  // decyzje 20 razy na sekundę (obrót mierzy żyroskop), detekcja tylko aktualizuje cel, gdy przyjdzie nowy wynik
  const ctl = setInterval(() => { if (running) decide(performance.now()); }, 50);
  let cycle = 0;
  while (running) {
    let bmp; try { bmp = await createImageBitmap(video); } catch { await nextFrame(); continue; }
    const tAtGrab = performance.now(), rateAtGrab = sensors.rate, yawAtGrab = sensors.yaw; frameTilt = tiltF.at(tAtGrab - 50); const pitchRate = tiltF.swing(tAtGrab - 120)?.rate || 0;   // kierunek robota w chwili zrobienia klatki (wynik przyjdzie, gdy już się obróci)
    try {
      if (!mind.busy) {
        if (wantPose !== !!poseNet || wantToy !== toyLoaded) await swapModels();
        if (toyNet) {   // test zabawek: tylko rozpoznawanie, robot stoi
          const q = await toyNet.predict(bmp, { conf: 0.2 }); toyMs = q.speed.inference; srcW = q.width || bmp.width; srcH = q.height || bmp.height; lastToys = [...q.boxes]; lastBoxes = []; lastDets = []; detSeq++;
          if (game && game.toys) { game.toys(lastToys.map((b) => ({ cls: b.cls, conf: b.conf, h: (b.y2 - b.y1) / srcH })), performance.now()); react(game.take()); }
          if (lastToys.length && cycle % 6 === 0) log("toys", { m: toyLoaded, ms: Math.round(toyMs), d: lastToys.slice(0, 6).map((b) => [TOY_PL[b.cls], +b.conf.toFixed(2), Math.round(b.y2 - b.y1)]) });
          bmp.close(); cycle++; await sleep(Math.max(0, (game ? 250 : 150) - (performance.now() - tAtGrab))); await nextFrame(); continue;
        }
        const drives = !!depth && !game && !/^(idle|hidden|turnTo|sway)$/.test(brain.state), nav = segNav && segModel && drives;
        // w zwiedzaniu ludzi szukamy co drugą klatkę: szybciej przychodzi obraz podłogi
        const skip = nav && brain.state === "explore" && cycle % 2 === 1 && lastRes0, r = skip ? lastRes0 : await (poseNet ? poseNet.predict(bmp, { conf: 0.4 }) : detect(det, bmp)); lastRes0 = poseNet ? null : r;
        if (poseNet) { poseMs = r.speed.inference; lastPeople = (r.keypoints || []).map((k) => k.points); if (game && game.persons) { game.persons(lastPeople, performance.now()); react(game.take()); if (cycle % 5 === 0) log("pose", { n: lastPeople.length, ms: Math.round(poseMs), want: game.phase === "ask" ? game.move : null, ok: game.phase === "ask" ? lastPeople.map((k) => doesPose(k, game.move)) : null, p: lastPeople.map((k) => [...poses(k).set].join("+")), ...(cycle % 15 === 0 ? { k: lastPeople.slice(0, 2).map((k) => k.map((q) => [Math.round(q[0]), Math.round(q[1]), +q[2].toFixed(1)])) } : {}) }); } }
        if (!skip) { detMs = r.speed.inference; srcW = r.width || bmp.width; srcH = r.height || bmp.height; lastBoxes = r.boxes;
        lastDets = toDets(r.boxes, srcW, srcH).map((d) => ({ ...d, yaw: yawAtGrab })); detSeq++; camDetAt = tAtGrab; }
        if (!depth) { /* zabawa z pozami */ } else if ((cycle % 2 === 0 && !game && !/^(idle|hidden|turnTo|sway)$/.test(brain.state)) || nav || brain.state === "hide" || floorTest) {   // przy chowaniu głębia w każdym cyklu – z niej powstaje mapa
          const d = await depth.predict(bmp, { colormap: "gray", depthViz: "metric" }); depthMs = d.speed.inference;
          if (d.depth_range && d.depth.length === d.width * d.height * 4) {
            applyBrainConfig(); const q = nav && segNav ? await segFrame(bmp) : null; let use = null;
            const z = frameFit(d, yawAtGrab, tAtGrab, q && segNav ? (x) => (use = segFuse(q, d, x)) : null); brain.cfg.depthFit = z.fit; logDepthFrame(d, z, yawAtGrab);
            let sc = floorScan(d.depth, d.width, d.height, d.depth_range, brain.cfg); if (use) { q.dep = z.sure ? sc.front : null; q.bad = q.r.touch; settle(q.r, z.sure ? sc : null, q.cam, brain.cfg.robotW / 2 + 0.02, use.own); const F = fusePts(z.sure ? sc : null, q.r, q.cam); sc = scanPts(F.pts, F.weak, (brain.cfg.hfovDeg * Math.PI) / 180, brain.cfg); if (q.r.share > 0.04) z.sure = true; }
            if (q && segNav) segLog(q, z, !!use); const raw = sc.front;
            if (performance.now() - lastScanAt < 900) sc.front = Math.max(raw, prevRawFront);   // przeszkoda musi być w dwóch klatkach z rzędu
            prevRawFront = sc.rawFront = raw; lastScan = sc; lastScanAt = performance.now();
            const half = brain.cfg.hfovDeg / 2, people = r.boxes.filter((b) => b.cls === CLS.person || b.cls === CLS.cat).map((b) => ({ az: ((b.x1 + b.x2) / srcW - 1) * half, half: ((b.x2 - b.x1) / srcW) * half }));
            lastDepthFrame = { pts: sc.pts, weak: sc.weak, yaw: yawAtGrab, t: tAtGrab, rate: Math.max(rateAtGrab, pitchRate * 4), people, sure: z.sure }; depthSeq++;
          }
        }
      } else await sleep(100);   // VLM myśli – oddajemy mu GPU
      if (floorTest && segModel && !mind.busy) await floorStep(bmp);
    } catch (e) { if (running) showErr("liczenie: " + (e.message || e)); bmp.close(); break; }
    bmp.close(); cycle++;
    { const w = paceMs({ state: brain.state, phase: game && game.phase, pose: !!poseNet, poseTest, toys: floorTest, asleep: pet.asleep && faceOn }) - (performance.now() - tAtGrab); if (w > 4) await sleep(w); }   // odpoczynek między klatkami: telefon mniej się grzeje
    await nextFrame();
  }
  clearInterval(ctl);
  cleanup();
}

/* ---------- tryb z mapą: ARCore ---------- */
let arDepth = null, grabN = 0, depthModelN = 0, arFront = null, arFits = new FitTracker();   // arFront: odległość z modelu głębi { front, scan, t, x, z, h, sure }
// statystyki trybu mapy: klatki ARCore, detekcje i głębie na sekundę, opóźnienie od klatki do wyniku
const arStat = { frames: 0, det: 0, depth: 0, lat: [], t: performance.now(), out: { fps: 0, det: 0, depth: 0, lat: 0 } };
let depthSeq = 0, decidedDepthSeq = -1, lastDepthFrame = null, prevRawFront = 0, detSeq = 0, decidedSeq = -1, lastLoggedMove = "", playMode = false, lastOccDecay = 0, yawEstAt = 0, lastMoveSent = "stop", frontHist = [], lastTmpDecay = 0, verifying = false, verifySince = 0, verifyWarned = false, lastPoseLogAt = 0, trackWasLost = false, lostSince = 0, lastGoodPose = null, guard = new PoseGuard(), handMode = false, glitch = null, snaps = [], lastSnapAt = 0, lastLostAt = -1e9, fix = new PoseFix(), prevRaw = null, prevFixed = null, recoverUntil = 0, mapPauseUntil = 0, lastMatchAt = 0, fixStat = { jumps: 0, matches: 0 };
let arYawRate = 0, arYawAt = 0;
let ar = null, arRunning = false, arDet = null, detBusy = false, floorState = {}, lastDepthAt = 0, lastDecideAt = 0, lastMapDraw = 0, lastSave = 0;
async function startArMode(hand = false, play = false) {
  if (running || arRunning) return;
  handMode = hand === true; playMode = play === true && !handMode;
  if (!(await arSupported())) { say("Ten telefon albo przeglądarka nie obsługuje ARCore."); return; }
  setButtons(true); $("#status").textContent = "Wczytuję detekcję…";
  try {
    arDet = await loadModel(settings.det);
    const wantCheck = settings.pathCheck && !hand;
    if (settings.arDepthModel || wantCheck) { $("#status").textContent = "Wczytuję model głębi…"; arDepth = await loadModel(settings.depth); }
    segModel = null;
    if (wantCheck) {
      $("#status").textContent = "Wczytuję segmentację podłogi…";
      try { segModel = await loadSegModel(); } catch (e) { log("seg-error", { err: String(e.message || e).slice(0, 200) }); say("Nie udało się wczytać segmentacji – sprawdzam drogę samą głębią."); }
    }
    brain.cfg.pathCheck = wantCheck && !!(segModel || arDepth);
  } catch (e) { $("#status").textContent = "Błąd: " + (e.message || e); setButtons(false); return; }
  grabN = 0; arFront = null; arFits = new FitTracker(fits.prior); depthModelN = 0; frameErrs = new Set();
  map = playMode ? null : loadMap();
  const loaded = !!map;
  if (!map) map = new GridMap();
  if (playMode) map.session = true;   // nowa mapa tylko na tę zabawę
  if (!map.places.baza) map.setPlace("baza", 0, 0);
  brain.setMap(map); floorState = {}; trackOk = true;
  fix = new PoseFix(); prevRaw = prevFixed = null; recoverUntil = mapPauseUntil = 0; fixStat = { jumps: 0, matches: 0, glitches: 0 };
  verifying = false; guard = new PoseGuard(); leash = new RobotPose(); leashAt = 0; glitch = null; snaps = []; lastSnapAt = 0; lastGoodPose = null;
  ar = new ARSession({ root: $("#ui"), onFrame: onArFrame, onEnd: onArEnd });
  ar.flipY = settings.flipY;
  try { await ar.start(); }
  catch (e) { $("#status").textContent = "Nie udało się włączyć ARCore: " + (e.message || e); setButtons(false); try { arDet.free(); } catch {} arDet = null; return; }
  arRunning = true; noPoseAt = 0; lastArFrameAt = performance.now(); lastDepthFrame = null; document.documentElement.classList.add("ar");
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
  $("#status").textContent = `z mapą · głębia ARCore: ${ar.hasDepth ? "tak" : "NIE"} · model głębi: ${arDepth ? arDepth.device : "wył."} · detekcja: ${arDet.device}`;
  log("start", { mode: handMode ? "ar-hand" : playMode ? "ar-play" : "ar", det: settings.det, overlay: ar.hasOverlay, depth: ar.hasDepth, mapLoaded: loaded, handMap: map.hand, places: Object.keys(map.places) });
  if (playMode) {
    $("#status").textContent = `ARCore bez mapy · mapuję po drodze · głębia ARCore: ${ar.hasDepth ? "tak" : "NIE"} · detekcja: ${arDet.device}`;
    say("Zaczynam bez mapy. Będę mapować po drodze. Tu jest baza.");
  } else if (handMode) {
    $("#status").textContent = "MAPOWANIE Z RĘKI · telefon na wysokości pasa, kamera lekko w dół · idź powoli, obracaj się wolno · „tu jest kuchnia” zapisuje miejsce";
    say(loaded ? "Mapuję dalej z ręki. Startuję nad bazą." : "Mapuję z ręki. Tu jest baza. Idź powoli i patrz na podłogę przed sobą.");
  } else say(loaded ? (map.hand ? "Wczytałem mapę z ręki. Startuję z bazy, ustaw mnie tak jak na początku mapowania." : "Wczytałem mapę. Startuję z bazy.") : "Zaczynam nową mapę. Tu jest baza.");
  if (!ar.hasDepth) say("Uwaga: nie mam głębi z ARCore, więc nie widzę przeszkód.");
  if (settings.useMind) ensureMind();
}
/* ---------- sprawdzanie drogi przed krokiem: segmentacja podłogi (SegFormer-B0) + głębia YOLO ---------- */
let segModel = null, pendingCheck = null, checkBusy = false;
async function loadSegModel() {
  const TJS = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2");
  const id = "Xenova/segformer-b0-finetuned-ade-512-512"; let model = null, err = null;
  for (const dtype of ["fp16", "fp32"]) { try { model = await TJS.AutoModelForSemanticSegmentation.from_pretrained(id, { device: "webgpu", dtype }); break; } catch (e) { err = e; } }
  if (!model) throw err;
  const lab = model.config.id2label || {}, idOf = (n) => Number(Object.keys(lab).find((k) => lab[k] === n));
  return { TJS, model, labels: lab, floorIds: new Set([idOf("floor"), idOf("rug")].filter((x) => x >= 0)), ground: new Set(["floor", "rug", "earth", "road", "sidewalk", "path"].map(idOf).filter((x) => x >= 0)) };   // ground: z wysokości kota kafelki bywają „chodnikiem”, w domu to zawsze podłoga
}
// ImageData -> siatka klas (rozmiar zaokrąglony do wielokrotności 32, normalizacja ImageNet)
async function segment(img) {
  const W = Math.max(32, Math.round(img.width / 32) * 32), H = Math.max(32, Math.round(img.height / 32) * 32), N = W * H;
  const px = img.data, data = new Float32Array(3 * N), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let y = 0; y < H; y++) { const sy = Math.min(img.height - 1, Math.floor((y * img.height) / H));
    for (let x = 0; x < W; x++) { const sx = Math.min(img.width - 1, Math.floor((x * img.width) / W)), o = (sy * img.width + sx) * 4, i = y * W + x;
      for (let k = 0; k < 3; k++) data[k * N + i] = (px[o + k] / 255 - mean[k]) / std[k]; } }
  const out = await segModel.model({ pixel_values: new segModel.TJS.Tensor("float32", data, [1, 3, H, W]) });
  const [, C, lh, lw] = out.logits.dims, L = out.logits.data, M = lh * lw, cls = new Uint8Array(M);
  for (let i = 0; i < M; i++) { let b = 0, bv = -1e9; for (let k = 0; k < C; k++) { const v = L[k * M + i]; if (v > bv) { bv = v; b = k; } } cls[i] = b; }
  return { cls, lw, lh };
}
function drawCheck(sg, r) {
  const c = $("#thumb"); c.width = sg.lw; c.height = sg.lh; const ctx = c.getContext("2d"), im = ctx.createImageData(sg.lw, sg.lh);
  for (let i = 0; i < sg.cls.length; i++) im.data.set(segModel.floorIds.has(sg.cls[i]) ? [61, 220, 132, 255] : [120, 120, 120, 255], i * 4);
  ctx.putImageData(im, 0, 0); ctx.fillStyle = r.free < 0.35 ? "#ff5c5c" : "#fff"; ctx.font = "bold 9px sans-serif"; ctx.fillText(`${r.free.toFixed(1)} m`, 2, 10);
}
// ustawienia kamery z widoku ARCore: pochylenie i kąt widzenia dokładnie z tej klatki, wysokość z ustawień
function arCfg(view) { const a = viewAngles(view); return { ...brain.cfg, ...a, camHeight: settings.camHeightCm / 100, hfovDeg: (2 * Math.atan(1 / view.P[0]) * 180) / Math.PI, depthFit: null }; }
function startPathCheck(f, req) {
  checkBusy = true; const t0 = checkAt = performance.now();
  const imgS = segModel ? f.grabImage(Number(settings.segSize) || 256) : null, imgD = arDepth ? f.grabImage(384) : null;
  const snap = f.viewSnapshot(), cols = 20, rows = 15, samples = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const u = (c + 0.5) / cols, v = (r + 0.5) / rows; samples.push([u, v, f.depthAt(u, v)]); }
  let floorY = floorState.floorY != null ? floorState.floorY : snap.m[13] - settings.camHeightCm / 100;
  (async () => {
    let depthAt = null, scale = null;
    if (imgD) {
      const d = await arDepth.predict(imgD, { colormap: "gray", depthViz: "metric" });
      if (d.depth_range && d.depth.length === d.width * d.height * 4) {
        const z = arFits.next(floorFit(d.depth, d.width, d.height, d.depth_range, arCfg(snap)), sensors.yaw, performance.now()); scale = z.fit.b; if (z.sure) floorY = snap.m[13] - settings.camHeightCm / 100;
        const [lo, hi] = d.depth_range, k = (hi - lo) / 255, w = d.width, h = d.height, g = d.depth;
        depthAt = (u, v) => 1 / Math.max(0.15, (1 / Math.max(0.05, lo + g[(Math.min(h - 1, Math.floor(v * h)) * w + Math.min(w - 1, Math.floor(u * w))) * 4] * k) - z.fit.a) / z.fit.b);
      }
    }
    if (!depthAt) depthAt = (u, v) => samples[Math.min(rows - 1, Math.floor(v * rows)) * cols + Math.min(cols - 1, Math.floor(u * cols))][2];   // zapas: głębia ARCore
    const sg = segModel ? await segment(imgS) : null;
    const floorIds = segModel ? segModel.floorIds : new Set();
    const r = sg ? freeAhead(sg.cls, sg.lw, sg.lh, snap, floorY, { floorIds, depthAt, robotH: settings.robotHeightCm / 100 + 0.03 })
                 : { free: 2.5, why: null };
    if (!sg) { // bez segmentacji: tylko głębia w pasie robota (bez ignorowania podłogi – słabsze)
      const cls = new Uint8Array(rows * cols).fill(255);
      Object.assign(r, freeAhead(cls, cols, rows, snap, floorY, { floorIds: new Set(), depthAt, robotH: settings.robotHeightCm / 100 + 0.03, minH: 0.08 }));
    }
    brain.setPathCheck({ id: req.id, free: r.free, why: r.why });
    if (sg) drawCheck(sg, r);
    log("path-check", { free: +r.free.toFixed(2), why: r.why, nSeg: r.nSeg, nDepth: r.nDepth, scale: scale && +scale.toFixed(2), ms: Math.round(performance.now() - t0) });
  })().catch((e) => { log("path-check-error", { err: e.message }); brain.setPathCheck({ id: req.id, free: 0.6, why: "error" }); }).finally(() => { checkBusy = false; });
}
/* ---------- zabawa: dźwięki, miny, sztuczki ---------- */
let sleeping = false, missN = 0;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const sayText = (t) => { $("#sayLine").textContent = "🐱 " + t; log("say", { text: t, sound: true }); };   // bez czytania na głos (jest dźwięk)
const later = (ms, f) => setTimeout(f, ms);
const JOKES = [
  "Wiesz, dlaczego jestem taki szybki? Bo baterie jem na śniadanie!",
  "Kot mówi miau, pies mówi hau, a robot mówi… bip bip!",
  "Co robi robot w łóżku? Ładuje się!",
  "Raz próbowałem złapać własny ogon. Okazało się, że to kabel!",
  "Mówią, że koty mają dziewięć żyć. Ja mam cztery baterie. Też nieźle!",
  "Dlaczego robot nie lubi kąpieli? Bo woda i prąd to nie są przyjaciele!",
  "Mój ulubiony taniec? Robo-boogie! Bzz, bzz!",
  "Jak nazywa się robot, który dużo śpi? Drzemkobot!",
];
function trick(name) { if (running || arRunning) brain.command(name, performance.now(), sensors.yaw); }
// zwraca true, jeśli to była komenda zabawowa
function fun(intent) {
  const name = settings.robotName || "Robik";
  switch (intent) {
    case "greet": chirp(); setMood("happy", 2500); trick("greet"); pet.seenT = pet.helloT = performance.now(); later(500, () => say(smallTalk("greet", { name }))); return true;
    case "games": case "howareyou": case "thanks": case "bye": case "likeme": case "age": case "clock": chirp(); setMood("happy", 2500); later(500, () => say(smallTalk(intent, { pet, name }))); return true;
    case "dance": beep(); setMood("dance", 4500); trick("dance"); say("Patrz, tańczę!"); return true;
    case "spin": setMood("happy", 3000); trick("spin"); say("Wiiii!"); return true;
    case "trick": return fun(pick(["dance", "spin", "meow", "greet"]));
    case "meow": meow({ pitch: 0.9 + Math.random() * 0.3 }); setMood("happy", 1500); sayText("Miau!"); return true;
    case "purr": purr(); setMood("love", 2500); sayText("Mrrrrr…"); return true;
    case "growl": growl(0.9); setMood("angry", 1500); trick("wiggle"); sayText("Grrrr!"); later(1600, () => { chirp(); setMood("happy", 1500); sayText("Żartowałem! Mrr."); }); return true;
    case "praise": purr(1.4); setMood("love", 3000); later(1400, () => say(pick(["Mrrr, dziękuję!", "Jej! Jestem dobrym kotkiem!", "Miło mi!"]))); return true;
    case "scold": meow({ sad: true, pitch: 0.85, len: 0.9 }); setMood("sad", 3500); later(1000, () => say("Przepraszam…")); return true;
    case "joke": beep(); setMood("happy", 4000); later(400, () => say(pick(JOKES))); return true;
    case "name": chirp(); setMood("happy", 2000); later(400, () => say(`Jestem ${name}, robo-kot! Miau!`)); return true;
    case "help": say("Umiem: chodź, szukaj mnie, goń kota, chowaj się, jedź do kuchni, zatańcz, zakręć się, miau, opowiedz żart, pobawić się, pokaż mordkę i stop."); return true;
    case "sleep":
      brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop");
      showFace(true); sleeping = true; pet.sleep(); setMood("sleep", 0); purr(1.2); sayText("Dobranoc… mrr."); return true;
  }
  return false;
}
// nie zrozumiał: miauknięcie, przechylona głowa albo krótkie warknięcie (dla żartu); co trzeci raz podpowiedź
function reactConfused(onlyName) {
  if (game) return;
  if (onlyName) { chirp(); setMood("surprised", 1500); say("Mrrr? Słucham!"); return; }
  missN++;
  const r = Math.random();
  if (r < 0.5) { meow({ pitch: 1.1 }); setMood("confused", 2500); trick("wiggle"); sayText("Miau? Nie rozumiem."); }
  else if (r < 0.85) { chirp(); setMood("confused", 2500); trick("tilt"); sayText("Mrrr?"); }
  else { growl(0.6); setMood("angry", 900); later(900, () => { chirp(); setMood("confused", 1800); sayText("Grr… żartowałem. Co mówiłeś?"); }); }
  if (missN % 3 === 0) later(1500, () => say("Powiedz na przykład: chodź, szukaj mnie albo zatańcz."));
}
// mina na mordce: happy, love, sleep, confused, surprised, sad, angry, dance; ms = 0 – na stałe
let moodTimer = null, animUntil = 0, animMood = null;   // do animUntil trwa animacja: dotyk jej nie przerywa
function setMood(mood, ms) {
  animMood = mood; animUntil = mood && ms > 0 ? performance.now() + ms : 0;
  const f = $("#face"); f.className = f.className.replace(/\bmood-\S+/g, "").trim();
  if (mood) f.classList.add("mood-" + mood);
  clearTimeout(moodTimer);
  if (ms > 0) moodTimer = setTimeout(() => setMood(sleeping ? "sleep" : null, 0), ms);
  if (!faceOn && mood) { const E = { happy: "😸", love: "😻", sleep: "😴", confused: "🙀", surprised: "😮", sad: "😿", angry: "😾", dance: "💃" }; if (E[mood]) $("#heard").textContent = E[mood] + " " + $("#heard").textContent.replace(/^\S+ (?=„)/, ""); }
}

/* ---------- mordka kota: czarny ekran (AMOLED prawie nie świeci), dwie kropki-oczy i „ω” ---------- */
let faceOn = false, faceLook = 0, faceLookT = 0, blinkTimer = null;
function showFace(on) {
  faceOn = on; $("#face").hidden = !on; document.documentElement.classList.toggle("face", on);
  if (!on) { sleeping = false; pet.wake(performance.now()); setMood(null, 0); $("#faceMsg").textContent = ""; }
  log("face", { on });
  if (on) {
    navigator.wakeLock?.request("screen").then((w) => { if (!wakeLock) wakeLock = w; }).catch(() => {});
    $("#faceHint").style.opacity = 1; setTimeout(() => ($("#faceHint").style.opacity = 0), 3000);
    scheduleBlink();
  } else clearTimeout(blinkTimer);
}
function scheduleBlink() {
  clearTimeout(blinkTimer);
  blinkTimer = setTimeout(() => {
    if (!faceOn) return;
    const eyes = $("#faceEyes"); eyes.classList.add("blink"); setTimeout(() => eyes.classList.remove("blink"), 160);
    if (Math.random() < 0.35) {   // czasem drgnie jedno ucho
      const ear = $(Math.random() < 0.5 ? "#face .ear.l" : "#face .ear.r"); ear.classList.add("twitch"); setTimeout(() => ear.classList.remove("twitch"), 400);
    }
    if (Math.random() < 0.25) setTimeout(() => { eyes.classList.add("blink"); setTimeout(() => eyes.classList.remove("blink"), 140); }, 320);   // czasem podwójne mrugnięcie
    scheduleBlink();
  }, 2500 + Math.random() * 3500);
}
/* ---------- zabawy na mordce: kotek reaguje na dotyk, „Baba Jaga patrzy” (logika w play.js) ---------- */
const pet = new Pet({ now: performance.now() }), gaze = new Gaze(), SOUNDS = { chirp, giggle, ding, fanfare, munch, beep, purr: () => purr(1.6), growl: () => growl(0.8), meow: () => meow({ pitch: 1.05 }) };
let lastGame = null, game = null, gameLook = null, playTimer = 0;
let note = null, noteT = 0, statKey = "";
function faceNote(kind, heard) { note = { kind, heard }; noteT = performance.now(); }
function showStatus(now) {
  if (note && now - noteT > 4500) note = null;
  const r = statusIcon({ state: brain.state, phase: game && game.phase, asleep: pet.asleep, stuck: !!brain.un, hush: brain.hushT > now && !calm(), thinking: !!mind.busy, talking: !!talking, mic: listening, live: running || arRunning, note });
  const key = r.icon + r.text; if (key === statKey) return; statKey = key; $("#faceIcon").textContent = r.icon; $("#faceStatText").textContent = r.text; $("#faceStat").classList.toggle("ask", r.ask);
}
let gameHome = 0;   // kierunek (°), w którym stoją gracze
const canTurn = () => !!serialWriter && running && sensors.source !== "brak", wrap180 = (a) => ((a + 180) % 360 + 360) % 360 - 180;
function react(list) {
  for (const r of list) {
    if (r.music !== undefined) { if (r.music) { startMusic(); if (r.sway && canTurn()) brain.startSway(gameHome, performance.now(), sensors.yaw); } else { stopMusic(); brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); } }
    if (r.sound) { try { SOUNDS[r.sound](); } catch {} }
    if (r.mood !== undefined) setMood(r.mood, r.ms);
    if (r.pose) setBody(r.pose);
    if (r.music !== undefined) danceBody(r.music);
    if (r.star && game) $("#faceStars").textContent = "⭐".repeat(game.stars);
    if (r.center != null && Math.abs(r.center) > 0.3) gameHome = sensors.yaw - r.center * brain.cfg.hfovDeg / 2;   // ludzie stoją z boku kadru: następnym razem stań przodem do nich
    if (r.turn && canTurn()) { const deg = wrap180(gameHome + (r.turn === "away" ? 176 : 0) - sensors.yaw); if (Math.abs(deg) > 6) brain.turnBy(deg, performance.now(), sensors.yaw, r.turn === "away" || Math.abs(deg) > 60 ? 7000 : 2600); }
    // obróć się do tego, kto się ruszył (w miejscu, powoli; tylko gdy mierzymy kąt, inaczej kręciłby się na ślepo)
    if (r.look != null && canTurn() && Math.abs(r.look) > 0.2) { const deg = -r.look * brain.cfg.hfovDeg / 2; brain.turnBy(deg, performance.now(), sensors.yaw); log("game", { ev: "turn", deg: Math.round(deg) }); }
    if (r.look != null) { gameLook = r.look; later(3200, () => { gameLook = null; }); }
    if (r.fish) { const f = $("#faceFish"); f.classList.remove("eat"); void f.getBoundingClientRect(); f.classList.add("eat"); }
    if (r.ear) { const e = $(Math.random() < 0.5 ? "#face .ear.l" : "#face .ear.r"); e.classList.add("twitch"); later(400, () => e.classList.remove("twitch")); }
    if (r.say) { $("#sayLine").textContent = "🤖 " + r.say; $("#faceMsg").textContent = r.say + (r.icon ? " " + r.icon : ""); clearTimeout(react.t); if (!r.keep) react.t = later(5000, () => { $("#faceMsg").textContent = ""; }); log("say", { text: r.say, play: true }); if (settings.voice) speak(r.say, { priority: true, ...(r.rate ? { rate: r.rate } : {}) }); }
    if (r.end) finishGame(r.win ? 5000 : 2500, !!r.win);
  }
  sleeping = pet.asleep;
}
// model pozy tylko na czas zabawy, która go potrzebuje; wtedy głębia znika z pamięci, a po zabawie wraca (zamienia pętla kamery między klatkami)
const POSE_FILE = "yolo26n-pose-320.tflite";
let poseNet = null, wantPose = false, poseErr = null, poseTest = false, lastPeople = [], poseMs = 0;
let toyNet = null, toyLoaded = null, wantToy = null, lastToys = [], toyMs = 0;
const TOY_PL = ["miś", "pluszak", "lalka", "autko", "ciężarówka", "pociąg", "klocki lego", "klocki", "dinozaur", "figurka", "robot", "piłka", "balon", "puzzle", "plecak", "but", "książka", "kubek", "butelka", "poduszka", "człowiek", "kot"];
function setToys(file) { wantToy = file; $("#btnToy").classList.toggle("on", file === "toys-n-480.tflite"); $("#btnToyS").classList.toggle("on", file === "toys-s-480.tflite"); if (!file) { $("#toyState").textContent = ""; lastToys = []; } }
async function swapModels() {
  const t0 = performance.now();
  if (toyLoaded !== wantToy) {
    try { toyNet && toyNet.free(); } catch {} toyNet = null; toyLoaded = null;
    if (wantToy) { try { depth && depth.free(); } catch {} depth = null; lastScan = null; lastDepthFrame = null; const f = wantToy; $("#toyState").textContent = "wczytuję model zabawek…"; try { toyNet = await loadModel(f); toyLoaded = f; log("models", { toys: f, dev: toyNet.device, ms: Math.round(performance.now() - t0) }); } catch (e) { setToys(null); showErr("model zabawek: " + (e.message || e)); } }
  }
  if (wantToy) return;
  if (wantPose) {
    try { depth && depth.free(); } catch {} depth = null; lastScan = null; lastDepthFrame = null;
    try { poseNet = await loadModel(POSE_FILE); log("models", { pose: poseNet.device, ms: Math.round(performance.now() - t0) }); }
    catch (e) { poseErr = String(e.message || e); wantPose = false; log("models", { err: poseErr }); }
  }
  if (!wantPose) {
    try { poseNet && poseNet.free(); } catch {} poseNet = null; lastPeople = [];
    if (!depth) { const t1 = performance.now(); depth = await loadModel(settings.depth); log("models", { depth: depth.device, ms: Math.round(performance.now() - t1) }); }
    if (laterCmd) { const c = laterCmd; laterCmd = null; if (performance.now() - c.t < 30000) doCommand(c.intent, c.arg); }
  }
}
// zabawa z zabawkami: model wybrany ostatnio w teście (domyślnie szybki); lista zabawek, które robot już widział w tym domu
const TOYFILE_KEY = "robot-toy-model", TOYS_KEY = "robot-toys-seen"; const toyFile = () => (localStorage.getItem(TOYFILE_KEY) === "toys-s-480.tflite" ? "toys-s-480.tflite" : "toys-n-480.tflite"), knownToys = () => { try { return JSON.parse(localStorage.getItem(TOYS_KEY)) || []; } catch { return []; } };
async function useToys() { const f = toyFile(); setToys(f); for (let i = 0; i < 900 && toyLoaded !== f && wantToy === f && running; i++) await sleep(100); return toyLoaded === f; }
async function usePose() { wantPose = true; poseErr = null; for (let i = 0; i < 900 && !poseNet && !poseErr && running; i++) await sleep(100); return !!poseNet; }
// ciało kotka: łapki płynnie przechodzą do nowej pozy (ok. 0,3 s)
let bodyNow = null, bodyTo = null, bodyRaf = 0, danceT = 0;
function drawBody(b) {
  const f = (q) => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`, m = ([x, y]) => [300 - x, y], S = BODY.shoulder, up = (q) => [q[0], q[1] + b.dy], hip = up(BODY.hip);
  $("#catUp").setAttribute("transform", `translate(0 ${b.dy.toFixed(1)})`);
  for (const [n, s, a] of [["l", up(S), b.l], ["r", m(up(S)), b.r]]) { $("#arm-" + n).setAttribute("d", `M${f(s)} Q${f(a.e)} ${f(a.h)}`); $("#paw-" + n).setAttribute("cx", a.h[0]); $("#paw-" + n).setAttribute("cy", a.h[1]); }
  $("#leg-l").setAttribute("d", `M${f(hip)} Q${f(b.knee)} ${f(BODY.foot)}`); $("#leg-r").setAttribute("d", `M${f(m(hip))} Q${f(m(b.knee))} ${f(m(BODY.foot))}`);
}
function setBody(name) {
  bodyTo = bodyFor(name); if (!bodyNow) bodyNow = structuredClone(bodyFor("down")); cancelAnimationFrame(bodyRaf); let last = performance.now();
  const step = (t) => {
    const k = 1 - Math.exp(-Math.max(1, t - last) / 80); last = t; let far = 0; const go = (a, b) => { for (const i of [0, 1]) { far = Math.max(far, Math.abs(b[i] - a[i])); a[i] += (b[i] - a[i]) * k; } };
    for (const s of ["l", "r"]) { go(bodyNow[s].e, bodyTo[s].e); go(bodyNow[s].h, bodyTo[s].h); } go(bodyNow.knee, bodyTo.knee); far = Math.max(far, Math.abs(bodyTo.dy - bodyNow.dy)); bodyNow.dy += (bodyTo.dy - bodyNow.dy) * k;
    drawBody(bodyNow); if (far > 0.5) bodyRaf = requestAnimationFrame(step);
  }; bodyRaf = requestAnimationFrame(step);
}
function showBody(on) { $("#face").classList.toggle("body", on); $("#faceSvg").setAttribute("viewBox", on ? "-6 -14 312 396" : "0 -10 300 230"); if (on) { bodyNow = null; setBody("down"); } else { danceBody(false); cancelAnimationFrame(bodyRaf); $("#catUp").removeAttribute("transform"); } }
// taniec: co pół sekundy inna poza; gdy muzyka cichnie, kotek zastyga razem z dziećmi
function danceBody(on) { clearInterval(danceT); if (!on || !$("#face").classList.contains("body")) return; let i = 0; const D = ["up", "side", "hip", "one", "head", "squat"]; const f = () => { let n; do n = Math.floor(Math.random() * D.length); while (n === i); i = n; setBody(D[i]); }; f(); danceT = setInterval(f, 520); }
// „tak Was widzę”: mały podgląd w rogu mordki – obraz jak w lustrze, szkielety i rozpoznana poza
const poseName = (k) => { const q = poses(k), n = [...q.set]; return n.length ? { icon: POSES[n[0]].icon, text: n.map((x) => POSES[x].name).join(" + ") } : q.arms ? { icon: "🧍", text: "zwykle stoi" } : { icon: "👐", text: "nie widzę rąk – odsuń się" }; };
function showSeen() {
  const on = settings.poseOnFace && !!poseNet && !!game && !!game.persons, box = $("#poseSee"); if (box.hidden === on) box.hidden = !on; if (!on || !video.videoWidth) return;
  const c = $("#poseCam"), x = c.getContext("2d"), W = c.width, H = c.height; x.save(); x.translate(W, 0); x.scale(-1, 1); x.globalAlpha = 0.55; x.drawImage(video, 0, 0, W, H); x.globalAlpha = 1; x.lineCap = "round"; x.lineWidth = 5;
  const ask = game.phase === "ask" && game.heardT; for (const k of lastPeople) { x.strokeStyle = ask && doesPose(k, game.move) ? "#3ddc84" : "#ffd479"; x.beginPath(); for (const [a, b] of SKELETON) if (k[a][2] > 0.3 && k[b][2] > 0.3) { x.moveTo(k[a][0] / srcW * W, k[a][1] / srcH * H); x.lineTo(k[b][0] / srcW * W, k[b][1] / srcH * H); } x.stroke(); } x.restore();
  const big = [...lastPeople].sort((a, b) => Math.abs(b[5][0] - b[6][0]) - Math.abs(a[5][0] - a[6][0]))[0], n = big ? poseName(big) : { icon: "🔍", text: "nikogo nie widzę" }, good = ask && big && doesPose(big, game.move);
  $("#poseIcon").textContent = good ? POSES[game.move].icon : n.icon; $("#poseText").textContent = good ? "tak!" : n.text; $("#poseInfo").classList.toggle("good", !!good);
}
// główny ekran: w miejscu mapki głębi szkielet, duża ikona rozpoznanej pozy, a w grze także zamówiona i wynik
function drawPosePanel(x, W, H) {
  x.fillStyle = "#0b0f14"; x.fillRect(0, 0, W, H); const u = H / srcH, w = srcW * u, ask = game && game.persons && game.phase === "ask", big = [...lastPeople].sort((a, b) => Math.abs(b[5][0] - b[6][0]) - Math.abs(a[5][0] - a[6][0]))[0];
  x.save(); x.lineWidth = 4; x.lineCap = "round";
  for (const k of lastPeople) { x.strokeStyle = ask && doesPose(k, game.move) ? "#3ddc84" : "#ffd479"; x.beginPath(); for (const [a, b] of SKELETON) if (k[a][2] > 0.3 && k[b][2] > 0.3) { x.moveTo(k[a][0] * u, k[a][1] * u); x.lineTo(k[b][0] * u, k[b][1] * u); } x.stroke(); }
  x.restore(); x.textAlign = "center"; const cx = w + (W - w) / 2, n = big ? poseName(big) : { icon: "🔍", text: "nikogo" }, line = (t, y, size, col) => { x.fillStyle = col; x.font = `${size}px system-ui`; x.fillText(t, cx, y, W - w - 6); };
  line(ask ? "widzę" : "rozpoznaję", 18, 13, "#8ba0b8"); line(n.icon, 66, 42, "#fff"); line(n.text, 86, 13, "#ffd479");
  if (ask) { line(game.trick ? "podstęp – nie robić" : "ma być", 112, 13, "#8ba0b8"); line(POSES[game.move].icon, 160, 42, "#fff"); const ok = big && doesPose(big, game.move); line(ok ? "ZALICZONE" : "jeszcze nie", 184, 15, ok ? "#3ddc84" : "#ff8a80"); }
  x.textAlign = "start";
}
/* ---------- test podłogi: odległość z głębi i z segmentacji obok siebie, bez wpływu na jazdę ---------- */
const FLOOR_PL = { wall: "ściana", sofa: "kanapa", chair: "krzesło", armchair: "fotel", table: "stół", cabinet: "szafka", door: "drzwi", bed: "łóżko", "windowpane": "okno", person: "człowiek", cushion: "poduszka", curtain: "zasłona", wardrobe: "szafa", shelf: "półka" };
let floorTest = false, floorBusy = false, floorRes = null, floorTake = null, floorRows = [];
async function setFloorTest(on) {
  if (!on) { floorTest = false; floorTake = null; floorRes = null; $("#btnFloor").classList.remove("on"); $("#floorBox").hidden = true; return; }
  if (floorBusy) return; if (!running) return say("Najpierw naciśnij Start bez mapy."); if (game || !calm()) return say("Najpierw mnie zatrzymaj.");
  setToys(null); if (poseTest) { poseTest = wantPose = false; $("#btnPose").classList.remove("on"); $("#poseState").textContent = ""; }
  floorBusy = true; $("#floorBox").hidden = false; $("#floorState").textContent = "wczytuję model podłogi (za pierwszym razem trzeba go pobrać)…";
  try { if (!segModel) { const m = await loadSegModel(); if (!running) { m.model.dispose(); return; } segModel = m; } floorTest = true; $("#btnFloor").classList.add("on"); log("floor-test", { on: true, size: settings.segSize }); }
  catch (e) { $("#floorState").textContent = "Nie udało się wczytać modelu podłogi: " + (e.message || e); log("seg-error", { err: String(e.message || e).slice(0, 200) }); } finally { floorBusy = false; }
}
/* ---------- jazda z segmentacją (test): podłoga z segmentacji + wysokości z głębi, decyzje jak dotąd ---------- */
let segNav = false, segBusy = false, segT = 0, segMs = 0, segRes = null, segBad = 0, segN = 0;
async function setSegNav(on) {
  if (!on) { segNav = false; segRes = null; lastScan = null; lastDepthFrame = null; $("#btnSeg").classList.remove("on"); $("#segState").textContent = ""; log("seg-nav", { on: false }); return false; }
  if (segNav) return true; if (segBusy) return false; if (!running) { say("Najpierw naciśnij Start bez mapy."); return false; }
  segBusy = true; $("#segState").textContent = "wczytuję model podłogi (za pierwszym razem trzeba go pobrać)…";
  try { if (!segModel) { const m = await loadSegModel(); if (!running) { m.model.dispose(); return false; } segModel = m; } segNav = true; segBad = segN = 0; $("#btnSeg").classList.add("on"); $("#segState").textContent = "jazda z segmentacją włączona"; log("seg-nav", { on: true, size: settings.segSize }); return true; }
  catch (e) { $("#segState").textContent = "Nie udało się wczytać modelu podłogi: " + (e.message || e); log("seg-error", { err: String(e.message || e).slice(0, 200) }); return false; } finally { segBusy = false; }
}
let segCtx = null;
async function segFrame(bmp) {   // klatka -> { sg, r, cam }
  const H = Number(settings.segSize) || 256, W = Math.round((H * 0.75) / 32) * 32; if (!segCtx || segCtx.canvas.width !== W || segCtx.canvas.height !== H) segCtx = new OffscreenCanvas(W, H).getContext("2d", { willReadFrequently: true });
  segCtx.drawImage(bmp, 0, 0, W, H); const t0 = performance.now(), sg = await segment(segCtx.getImageData(0, 0, W, H)), cam = { camHeight: brain.cfg.camHeight, tiltDeg: brain.cfg.tiltDeg, vfovDeg: brain.cfg.vfovDeg, aspect: bmp.width / bmp.height };
  segMs = performance.now() - t0; return { sg, cam, r: floorEdge(sg.cls, sg.lw, sg.lh, segModel.ground, cam, brain.cfg.robotW / 2 + 0.02) };
}
// połącz z głębią: poprawka skali z pikseli podłogi, potem wspólne punkty; null = segmentacji nie można teraz wierzyć (zostaje sama głębia)
function segFuse(q, d, x) {
  segN++; if (!segTrust(q.r, x)) { segBad++; return null; } const f = segFit(d.depth, d.width, d.height, d.depth_range, q.sg.cls, q.sg.lw, q.sg.lh, segModel.ground, brain.cfg); return { fit: f, own: !!(x && x.cols > 0.3) };
}
function segLog(q, z, ok) {
  const now = performance.now(); segRes = { sg: q.sg, r: q.r, t: now }; const F = q.r.front; $("#segState").textContent = `podłoga ${Math.round(segMs)} ms, głębia ${Math.round(depthMs)} ms · ${!ok ? "nie widzę podłogi, jadę na samej głębi" : q.r.touch ? "coś tuż przede mną" : Number.isFinite(F) ? `wolne ${Math.max(0, F - NOSE).toFixed(1).replace(".", ",")} m` : "wolna droga"}`;
  if (now - segT < 700) return; segT = now; log("seg", { ok, front: Number.isFinite(F) ? +F.toFixed(2) : null, touch: q.r.touch, was: q.bad, fixed: q.r.fixed || 0, dep: q.dep != null && Number.isFinite(q.dep) ? +q.dep.toFixed(2) : null, share: +q.r.share.toFixed(2), ms: [Math.round(segMs), Math.round(depthMs)], sure: z.sure, a: +z.fit.a.toFixed(3), b: +z.fit.b.toFixed(3), tilt: +q.cam.tiltDeg.toFixed(1), yaw: Math.round(sensors.yaw), edge: q.r.cols.filter((_, i) => i % 2 === 0).map((c) => Math.round(c.v * 100)) });
}
$("#btnSeg").onclick = () => setSegNav(!segNav);
async function floorStep(bmp) {
  const { sg, cam, r } = await segFrame(bmp), ms = segMs, half = brain.cfg.robotW / 2 + 0.02, H = Number(settings.segSize) || 256; if (!floorTest) return;
  const D = lastDepthFrame, dep = D && performance.now() - D.t < 10000 ? corridorFront(D.pts, half, 1.0) : null, touchD = dep != null && D.pts.minF && dep < D.pts.minF * 0.97;
  // co stoi na wprost: najczęstsza klasa tuż nad krawędzią podłogi w środkowych kolumnach
  const cnt = {}; for (const q of r.cols) if (Math.abs(q.u - 0.5) < 0.15 && Number.isFinite(q.F)) { const j = Math.max(0, Math.min(sg.lh - 1, Math.round(q.v * sg.lh) - 2)), c = sg.cls[j * sg.lw + Math.floor(q.u * sg.lw)]; cnt[c] = (cnt[c] || 0) + 1; } const top = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0], what = top ? segModel.labels[top[0]] || "?" : null;
  floorRes = { sg, r, dep, touchD, what, ms }; const sh = (x, touch) => (x == null ? "brak" : touch ? "bardzo blisko (nie zmierzę)" : Number.isFinite(x) ? `${Math.max(0, Math.round((x - NOSE) * 100))} cm` : "wolno");
  $("#floorState").textContent = `od przodu robota: głębia ${sh(dep, touchD)} · podłoga ${sh(r.front, r.touch)}${what ? ` (${FLOOR_PL[what.split(";")[0]] || what.split(";")[0]})` : ""} · podłoga ${Math.round(ms)} ms, głębia ${Math.round(depthMs)} ms${r.minF ? ` · bliżej niż ${Math.max(0, Math.round((r.minF - NOSE) * 100))} cm podłogi nie widać` : ""}`;
  if (floorTake) {
    const k = floorTake; k.d.push(touchD ? 0 : dep); k.s.push(r.touch ? 0 : r.front); $("#floorInfo").textContent = `mierzę… ${k.d.length} z 6`;
    if (k.d.length >= 6) { floorTake = null; const d = median(k.d), f = median(k.s), cm = (x) => (x == null ? "–" : x === 0 ? "za blisko" : Number.isFinite(x) ? Math.round((x - NOSE) * 100) : "wolno");
      floorRows.push([k.what, k.cm, cm(d), cm(f)]); $("#floorInfo").textContent = "Zapisane. Przestaw robota i zmierz następną odległość."; drawFloorRows();
      log("floor-sample", { what: k.what, cm: k.cm, depth: d === Infinity ? "inf" : d && +d.toFixed(3), seg: f === Infinity ? "inf" : f && +f.toFixed(3), all: [k.d.map((x) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(2))), k.s.map((x) => (Number.isFinite(x) ? +x.toFixed(2) : null))], minF: r.minF && +r.minF.toFixed(2), tilt: +cam.tiltDeg.toFixed(1), h: cam.camHeight, share: +r.share.toFixed(2), cls: what, ms: [Math.round(ms), Math.round(depthMs)], size: H, edge: r.cols.filter((_, i) => i % 2 === 0).map((q) => +q.v.toFixed(2)) }); } }
}
function drawFloorRows() { const T = $("#floorTable"); T.textContent = ""; if (!floorRows.length) return; for (const row of [["co", "miarka", "głębia", "podłoga"], ...floorRows.slice(-12)]) { const tr = document.createElement("tr"); for (const x of row) { const td = document.createElement(row[0] === "co" ? "th" : "td"); td.textContent = x; tr.append(td); } T.append(tr); } }
$("#btnFloor").onclick = () => setFloorTest(!floorTest); for (const b of document.querySelectorAll("[data-cm]")) b.onclick = () => { if (!floorTest || floorTake) return; floorTake = { what: $("#floorWhat").value, cm: Number(b.dataset.cm), d: [], s: [] }; $("#floorInfo").textContent = "mierzę… 0 z 6"; };
async function startGame(kind = "babajaga") {
  if (game) return; if (arRunning || handMode) return say("Bawię się bez AR. Naciśnij Stop i zacznij od nowa.");
  brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); if (!faceOn) showFace(true);
  if (!running) { $("#faceMsg").textContent = "Chwileczkę, otwieram oczy…"; startCameraMode(); for (let i = 0; i < 600 && !running; i++) { await sleep(100); if (!running && i > 5 && !$("#btnStart").disabled) return; } await sleep(1200); }
  if (game || !running) return; const asked = segAsk;   // „stop” w czasie wczytywania odwołuje zabawę
  if (kind === "babajagaback" && !canTurn()) { kind = "babajaga"; log("game", { ev: "no-motors" }); }   // bez silników albo żyroskopu nie ma jak się odwrócić
  setToys(null); setFloorTest(false); closePanels();
  if (kind === "kotekmowi") {
    $("#faceMsg").textContent = "Chwileczkę, przygotowuję zabawę…"; poseTest = false;
    if (!(await usePose()) || game || asked !== segAsk) { const bad = !!poseErr; if (!game) wantPose = false; $("#faceMsg").textContent = ""; if (bad) say("Nie udało się wczytać tej zabawy."); return; }
  }
  if (kind === "toys") { $("#faceMsg").textContent = "Chwileczkę, przygotowuję zabawę…"; poseTest = wantPose = false; if (!(await useToys()) || game || asked !== segAsk) { if (!game) { setToys(null); $("#faceMsg").textContent = ""; if (running && asked === segAsk) say("Nie udało się wczytać tej zabawy."); } return; } }
  lastGame = kind; gameHome = sensors.yaw; game = new ({ toys: ToyHunt, kotekmowi: KotekMowi, dancestop: DanceStop, babajagaback: BabaBack }[kind] || BabaJaga)({ now: performance.now(), voice: settings.voice && "speechSynthesis" in window, known: knownToys() }); log("game", { ev: "start", kind }); $("#face").classList.add("playing"); showBody(kind === "kotekmowi" || kind === "dancestop"); react(game.take());
}
function finishGame(ms, win = false) { stopMusic(); if (/^(turnTo|trick|sway)$/.test(brain.state)) { brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); } log("game", { ev: "end", win, round: game && game.round, ...(game && game.toys ? { stars: game.stars, known: [...game.known] } : {}) }); if (game && game.toys) { localStorage.setItem(TOYS_KEY, JSON.stringify([...game.known])); setToys(null); } game = null; gameLook = null; wantPose = poseTest; later(ms, () => { if (!game) $("#faceStars").textContent = ""; }); danceBody(false); pet.wake(performance.now()); pet.helloT = pet.seenT = performance.now(); $("#face").classList.remove("playing"); later(ms, () => { if (!game) showBody(false); if (!game && faceOn) { setMood(null, 0); $("#faceMsg").textContent = win ? "Jeszcze raz? 🙈" : ""; } }); }
function endGame(text) { if (!game) return; finishGame(1500); if (text) react([{ mood: "happy", ms: 1500, say: text }]); }
// własna mała klatka prosto z kamery, 10 razy na sekundę – nie czeka na wolniejszą detekcję, która daje tylko ramki ludzi
const playCtx = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(48, 64).getContext("2d", { willReadFrequently: true }) : null;
function gameFrame(now) {
  if (!playCtx || !running || !video.videoWidth) return;
  playCtx.drawImage(video, 0, 0, 48, 64); const px = playCtx.getImageData(0, 0, 48, 64).data, g = new Float32Array(48 * 64);
  for (let i = 0; i < g.length; i++) g[i] = 0.3 * px[i * 4] + 0.6 * px[i * 4 + 1] + 0.1 * px[i * 4 + 2];
  game.frame(g, 48, 64, now, now - camDetAt < 2500 && camDetAt > game.at + 100 ? lastBoxes.filter((b) => b.cls === CLS.person).map((b) => ({ x1: b.x1 / srcW, x2: b.x2 / srcW, y1: b.y1 / srcH, y2: b.y2 / srcH })) : []);
  if (game.phase === "caught") log("game", { ev: "caught", round: game.round, ...game.last });
}
setInterval(() => {   // tempo zabaw: gra 10 razy na sekundę, kotek raz na sekundę
  const now = performance.now(); playTimer++; if (faceOn) { showStatus(now); showSeen(); }
  progTick();
  if (game) { const ph = game.phase; if (ph === "look") gameFrame(now); react(game.tick(now, { speaking: !!talking, turning: brain.state === "turnTo" })); if (game && game.phase !== ph && game.phase !== "caught") log("game", { ev: game.phase, round: game.round }); return; }
  if (faceOn && running && !pet.asleep && !talking && serialWriter && sensors.source !== "brak" && brain.state === "idle") {   // mordka: gdy człowiek wychodzi z kadru, obróć się za nim (w miejscu)
    const q = now - camDetAt < 1200 ? lastDets.filter((d) => d.cls === CLS.person && d.h > 0.25).sort((a, b) => b.h - a.h)[0] || null : null, deg = gaze.step(now, q, brain.cfg.hfovDeg / 2);
    if (deg) { brain.turnBy(deg, now, sensors.yaw); log("gaze", { deg: Math.round(deg), seen: !!q }); return; }
  }
  if (playTimer % 10 || !faceOn || now < animUntil || talking || brain.state !== "idle") return;
  const live = running || arRunning;
  react(pet.tick(now, { person: live ? lastDets.some((d) => d.cls === CLS.person && d.h > 0.3) : null, tilt: sensors.tiltDeg, still: !lastMotors.l && !lastMotors.r }));
}, 100);
{ // dotyk na mordce: krótkie dotknięcie, głaskanie (przesuwanie palca), a w grze – wygrana
  const F = $("#face"); let P = null; const btn = (e) => e.target.closest("button,#faceExit");
  F.addEventListener("pointerdown", (e) => { if (btn(e)) return; if (game) { const t = performance.now(); if (game.touch(t)) react(game.take()); return; } P = { x: e.clientX, y: e.clientY, way: 0, t: performance.now(), busy: !/^(idle|hidden|turnTo)$/.test(brain.state) }; });
  F.addEventListener("pointermove", (e) => { if (!P || P.busy || game) return; P.way += Math.hypot(e.clientX - P.x, e.clientY - P.y); P.x = e.clientX; P.y = e.clientY; if (P.way > 90 && (performance.now() > animUntil || animMood === "love")) react(pet.stroke(performance.now())); });
  const up = () => { if (!P) return; const q = P; P = null; if (q.busy || game || q.way > 40) return; if (performance.now() < animUntil) return pet.poke(performance.now());
    const r = $("#faceHead").getBoundingClientRect(), u = (q.x - r.left) / r.width, v = (q.y - r.top) / r.height; react(pet.tap(v < 0.25 && v > -0.2 ? "ear" : v > 0.6 && v < 1.15 && Math.abs(u - 0.5) < 0.25 ? "nose" : "face", performance.now())); };
  F.addEventListener("pointerup", up); F.addEventListener("pointercancel", () => { P = null; }); F.addEventListener("contextmenu", (e) => e.preventDefault());
  let hold = 0; const X = $("#faceExit"), off = () => { clearTimeout(hold); X.classList.remove("on"); };   // wyjście dla dorosłych: dwa dotknięcia dzieci robiły bez przerwy
  X.addEventListener("pointerdown", () => { X.classList.add("on"); hold = later(1500, () => { off(); showFace(false); }); }); for (const n of ["pointerup", "pointerleave", "pointercancel"]) X.addEventListener(n, off);
  $("#faceFeed").onclick = () => { if (!game && performance.now() > animUntil) react(pet.feed(performance.now())); }; $("#faceGame").onclick = $("#btnGame").onclick = () => startGame(); $("#faceBack").onclick = $("#btnBack").onclick = () => startGame("babajagaback"); $("#faceDance").onclick = $("#btnDance").onclick = () => startGame("dancestop"); $("#facePose").onclick = $("#btnPoseGame").onclick = () => startGame("kotekmowi"); $("#btnPose").onclick = () => { if (!running) return say("Najpierw naciśnij Start bez mapy."); if (game) return; setToys(null); poseTest = !poseTest; wantPose = poseTest; $("#btnPose").classList.toggle("on", poseTest); if (!poseTest) $("#poseState").textContent = ""; }; $("#faceStop").onclick = () => endGame("Koniec zabawy.");
}
/* ---------- panele dla dzieci: program ze strzałek i nagrywanie ---------- */
const PROG_KEY = "robot-program"; let steps = cleanSteps((() => { try { return JSON.parse(localStorage.getItem(PROG_KEY)); } catch { return []; } })()), progKey = "", progRun = null, progBusy = false;
function openPanel(id) { closePanels(); $("#" + id).hidden = false; if (id === "prog") { progKey = ""; drawProg(); } else drawSounds(); }
function closePanels() { $("#prog").hidden = $("#rec").hidden = true; recorder.stop(); }
function setSteps(a) { steps = cleanSteps(a); progRun = null; try { localStorage.setItem(PROG_KEY, JSON.stringify(steps)); } catch {} drawProg(); }
function drawProg() {
  const g = progRun, live = brain.state === "program", key = steps.join("") + "|" + (g ? [g.i, g.fail, g.done].join() : "") + live + progBusy; if (key === progKey) return; progKey = key;
  const el = $("#progList"); el.textContent = ""; steps.forEach((s, i) => { const c = document.createElement("button"); c.className = "chip" + (g ? (g.fail === i ? " bad" : i < g.i || g.done ? " ok" : live && i === g.i ? " now" : "") : ""); c.textContent = BLOCKS[s].icon; c.title = BLOCKS[s].name; c.onclick = () => { if (brain.state !== "program") setSteps(steps.filter((_, k) => k !== i)); }; el.append(c); });
  if (!steps.length) el.textContent = "Dotykaj strzałek, żeby ułożyć trasę 👇";
  $("#progGo").textContent = live || progBusy ? "⏹" : "▶️"; $("#progInfo").textContent = g && g.fail != null ? { wall: "Przeszkoda! Zmień czerwony klocek.", person: "Ktoś stał na drodze.", jam: "Coś mnie zablokowało przy czerwonym klocku." }[g.why] || "Nie udało się przy czerwonym klocku." : g && g.done ? "Udało się! 🎉" : `${steps.length} z ${MAX_STEPS} klocków · strzałka w górę = ${CELL * 100} cm`;
  // trasa z góry: kratka 30 cm, zielona kropka = start, kotek = koniec albo miejsce, w którym teraz jest
  const c = $("#progMap"), x = c.getContext("2d"), P = route(steps), W = c.width, H = c.height, xs = P.map((q) => q.x), ys = P.map((q) => q.y), sp = Math.max(1.2, Math.max(...xs) - Math.min(...xs) + 0.6, Math.max(...ys) - Math.min(...ys) + 0.6), k = Math.min(W, H) / sp, mx = (Math.max(...xs) + Math.min(...xs)) / 2, my = (Math.max(...ys) + Math.min(...ys)) / 2, at = (q) => [W / 2 + (q.x - mx) * k, H / 2 - (q.y - my) * k];
  x.clearRect(0, 0, W, H); x.strokeStyle = "#1b2430"; x.lineWidth = 1; for (let i = -40; i <= 40; i++) { const [a, b] = at({ x: (i + 0.5) * CELL, y: (i + 0.5) * CELL }); x.beginPath(); x.moveTo(a, 0); x.lineTo(a, H); x.moveTo(0, b); x.lineTo(W, b); x.stroke(); }
  x.strokeStyle = "#4da3ff"; x.lineWidth = 6; x.lineJoin = x.lineCap = "round"; x.beginPath(); P.forEach((q, i) => { const [a, b] = at(q); i ? x.lineTo(a, b) : x.moveTo(a, b); }); x.stroke();
  { const [a, b] = at(P[0]); x.fillStyle = "#3ddc84"; x.beginPath(); x.arc(a, b, 8, 0, 7); x.fill(); } const e = P[g && !g.done ? Math.min(g.fail != null ? g.fail : g.i, P.length - 1) : P.length - 1], [a, b] = at(e); x.save(); x.translate(a, b); x.rotate((-e.h * Math.PI) / 180); x.fillStyle = g && g.fail != null ? "#ff8a80" : "#ffd479"; x.beginPath(); x.moveTo(0, -16); x.lineTo(12, 12); x.lineTo(-12, 12); x.closePath(); x.fill(); x.restore();
}
async function runProg() {
  if (brain.state === "program") { brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); return drawProg(); }
  if (progBusy || game || !steps.length) return; if (arRunning || handMode) return say("Programowanie działa bez AR. Naciśnij Stop i zacznij od nowa.");
  progBusy = true; drawProg();
  try {
    if (!running) { $("#progInfo").textContent = "Chwileczkę, otwieram oczy…"; startCameraMode(); for (let i = 0; i < 600 && !running; i++) { await sleep(100); if (!running && i > 5 && !$("#btnStart").disabled) return; } }
    poseTest = wantPose = false; setToys(null); setFloorTest(false); for (let i = 0; i < 300 && running && !depth; i++) await sleep(100);   // jazda dopiero z działającą głębią
    if (!canTurn()) return say("Do programu potrzebuję silników i żyroskopu. Podłącz Pico."); if ($("#prog").hidden || !depth) return;
    brain.startProgram(steps, performance.now(), sensors.yaw); progRun = brain.pg; progRun.said = -1; pet.wake(performance.now()); log("program", { steps: steps.join("") });
  } finally { progBusy = false; progKey = ""; drawProg(); }
}
function progTick() {
  if (!progRun) return; const g = progRun;
  if (brain.state === "program" && g.steps[g.i] === "M" && g.on === g.i && g.said !== g.i) { g.said = g.i; g.wait = 1300; const q = lastSound; if (q) playRec(q, "cat").then((ms) => { if (ms) { g.wait = Math.min(9000, ms + 200); lastSpokeAt = performance.now() + ms; } else meow({ pitch: 1.05 }); }).catch(() => meow({ pitch: 1.05 })); else meow({ pitch: 1.05 }); }
  if (g.done && !g.party) { g.party = true; fanfare(); setMood("love", 4000); } if (g.fail != null && !g.party) { g.party = true; setMood("sad", 3000); } if (!$("#prog").hidden) drawProg();
}
for (const [k, b] of Object.entries(BLOCKS)) { const e = document.createElement("button"); e.textContent = b.icon; e.title = b.name; e.onclick = () => { if (brain.state !== "program" && steps.length < MAX_STEPS) { beep(); setSteps([...steps, k]); } }; $("#progPad").append(e); }
$("#progGo").onclick = runProg; $("#progUndo").onclick = () => { if (brain.state !== "program") setSteps(steps.slice(0, -1)); }; $("#progClear").onclick = () => { if (brain.state !== "program") setSteps([]); };

const recorder = new Recorder(); let lastSound = null, recT = 0;
async function recToggle() {
  if (recorder.busy) return recorder.stop(); stopPlay(); const cont = continuous; continuous = false; try { rec && rec.abort(); } catch {}   // mikrofon na Androidzie jest jeden: na czas nagrania rozpoznawanie mowy milknie
  try {
    try { speechSynthesis.cancel(); } catch {} for (let i = 0; i < 15 && listening; i++) await sleep(100);
    const p = recorder.record(), t0 = performance.now(); $("#recBtn").classList.add("on"); $("#recInfo").textContent = "Nagrywam… dotknij, żeby skończyć"; recT = setInterval(() => { $("#recBar").style.width = Math.min(100, ((performance.now() - t0) / MAX_REC_MS) * 100) + "%"; }, 100);
    const blob = await p; if (blob && blob.size > 500 && performance.now() - t0 > 400) { lastSound = blob; $("#recInfo").textContent = "Gotowe! Wybierz głos."; await playLast("cat"); } else $("#recInfo").textContent = "Za krótko. Spróbuj jeszcze raz.";
  } catch (e) { $("#recInfo").textContent = "Nie mogę nagrać: " + (e.name === "NotAllowedError" ? "zezwól stronie na mikrofon." : e.message || e); log("rec-error", { err: String(e.message || e) }); }
  finally { clearInterval(recT); $("#recBar").style.width = "0"; $("#recBtn").classList.remove("on"); if (cont) startListening(true); drawSounds(); }
}
async function playLast(voice, blob = lastSound) {
  if (!blob) return say("Nie mam jeszcze żadnego nagrania.");
  try { const ms = await playRec(blob, voice); if (!ms) { $("#recInfo").textContent = "Na nagraniu jest cisza."; return; } lastSpokeAt = performance.now() + ms; setMood("happy", ms); } catch (e) { $("#recInfo").textContent = "Nie mogę odtworzyć nagrania."; log("rec-error", { err: String(e.message || e) }); }
}
async function drawSounds() {
  const el = $("#recList"); let L = []; try { L = await Sounds.all(); } catch {} el.textContent = L.length ? "" : "Zapisane dźwięki pojawią się tutaj."; if (!lastSound && L.length) lastSound = L[L.length - 1].blob; $("#recPlay").hidden = $("#recSave").hidden = !lastSound;
  for (const o of L) { const b = document.createElement("button"); b.className = "chip big"; b.textContent = o.icon; let h = 0, held = false; b.onpointerdown = () => { held = false; h = later(900, async () => { held = true; await Sounds.del(o.id); if (lastSound === o.blob) lastSound = null; drawSounds(); }); }; b.onpointerup = b.onpointerleave = () => clearTimeout(h); b.onclick = () => { if (!held) { lastSound = o.blob; playLast(o.voice || "normal", o.blob); } }; el.append(b); }
}
let recVoice = "cat"; const SND_ICONS = ["🦁", "🐸", "🐵", "🐷", "🐔", "🐶", "🐼", "🦊", "🐙", "🦄", "🐝", "🐢"];
for (const [k, v] of Object.entries(VOICES)) { const e = document.createElement("button"); e.textContent = v.icon; e.onclick = () => { recVoice = k; playLast(k); }; $("#recPlay").append(e); }
$("#recBtn").onclick = recToggle; $("#recSave").onclick = async () => { if (!lastSound) return; const L = await Sounds.all().catch(() => []); if (L.length >= 12) { $("#recInfo").textContent = "Mam już 12 dźwięków. Przytrzymaj któryś, żeby go usunąć."; return; } const icon = SND_ICONS.find((i) => !L.some((o) => o.icon === i)) || "🔊"; try { await Sounds.put({ id: Date.now(), blob: lastSound, icon, voice: recVoice }); $("#recInfo").textContent = `Zapisane jako ${icon}`; } catch (e) { $("#recInfo").textContent = "Nie udało się zapisać."; } drawSounds(); };
for (const b of document.querySelectorAll("[data-panel]")) b.onclick = () => openPanel(b.dataset.panel); for (const b of document.querySelectorAll(".panelx")) b.onclick = () => { if (brain.state === "program") { brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); } closePanels(); };
$("#btnToy").onclick = () => toyTest("toys-n-480.tflite"); $("#btnToyS").onclick = () => toyTest("toys-s-480.tflite");
$("#btnToys").onclick = () => startGame("toys");
function toyTest(f) { if (!running) return say("Najpierw naciśnij Start bez mapy."); if (game || !calm()) return say("Najpierw mnie zatrzymaj."); if (poseTest) { poseTest = wantPose = false; $("#btnPose").classList.remove("on"); $("#poseState").textContent = ""; } if (wantToy !== f) localStorage.setItem(TOYFILE_KEY, f); setToys(wantToy === f ? null : f); }
drawNotes(); drawSounds();
// oczy patrzą na człowieka/kota, przy obrocie – w stronę obrotu; gdy coś widzi – większe oczy
function faceUpdate(res) {
  const now = performance.now();
  const seen = lastDets.filter((d) => d.cls === 0 || d.cls === 15).sort((a, b) => b.h - a.h)[0];
  let target = 0;
  if (seen) target = Math.max(-1, Math.min(1, seen.cx * 2));
  else if (/Left/.test(res.move)) target = -0.7;
  else if (/Right/.test(res.move)) target = 0.7;
  else if (now - faceLookT > 4000) { faceLookT = now; target = Math.random() < 0.5 ? 0 : (Math.random() - 0.5) * 1.2; }
  else target = faceLook;
  // przednia kamera i ekran są po tej samej stronie: prawa strona robota to lewa strona ekranu dla kogoś, kto na niego patrzy
  if (!arRunning && settings.camera !== "environment" && (seen || /Left|Right/.test(res.move))) target = -target;
  if (gameLook != null) target = Math.max(-1, Math.min(1, -gameLook * 2));
  faceLook += (target - faceLook) * 0.25;
  $("#faceEyes").style.transform = `translateX(${(faceLook * 18).toFixed(1)}px)`;
  $("#face").classList.toggle("seen", !!seen);
  $("#face").classList.toggle("sleepy", res.state === "hidden");
}
function wrapA(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
let frameErrs = new Set();
function onArFrame(f) {
  try { onArFrameInner(f); }
  catch (e) { if (!frameErrs.has(e.message)) { frameErrs.add(e.message); log("frame-error", { err: e.message }); } }
}
// ARCore w ogóle nie zna pozycji (sama ściana przed kamerą, ciemno): dawniej robot stał tak bez końca. Teraz: chwila czekania, potem krótko w tył
// (przodem już coś jest), na przemian z małym obrotem; po 12 s kończy zadanie i mówi dlaczego.
function noPoseTick(now) {
  if (!noPoseAt) { noPoseAt = now; noPoseStep = -1; log("track-lost", {}); }
  const el = now - noPoseAt, active = !handMode && !/^(idle|hidden)$/.test(brain.state); if (!active) return;
  if (!serialWriter || el < 1200) { sendMotors("stop"); showMove("stop", brain.state, brain.sub, "ARCore nic nie widzi"); return; }
  if (el > 12000) { const hid = brain.state === "hide"; log("no-pose", { txt: "ARCore nie odzyskał pozycji przez 12 s, kończę zadanie", state: brain.state }); brain.command("stop", now, sensors.yaw); sendMotors("stop"); showMove("stop", "idle", null, null); say(hid ? "Schowany… chyba. Kamera nic tu nie widzi." : "ARCore nic nie widzi. Obróć mnie albo włącz światło."); return; }
  const ph = (el - 1200) % 1800, step = Math.floor((el - 1200) / 1800); if (step !== noPoseStep) { noPoseStep = step; log("no-pose", { txt: step % 2 ? "ARCore nic nie widzi – obracam się kawałek" : "ARCore nic nie widzi – cofam kawałek", n: step }); }
  const mv = ph > 450 ? "stop" : step % 2 ? (ph < 220 ? "turnRight" : "stop") : "back"; sendMotors(mv); showMove(mv, brain.state, brain.sub, "ARCore nic nie widzi");
}
function onArFrameInner(f) {
  const now = performance.now();
  arStat.frames++; lastArFrameAt = now;
  if (!f.pose) return noPoseTick(now);
  if (noPoseAt) { log("track-ok", { ms: Math.round(now - noPoseAt) }); noPoseAt = 0; }
  // --- pilnowanie pozycji: skok ARCore (przewrócenie, utrata śledzenia) -> sklejamy układ i odnajdujemy się na mapie
  const raw = f.pose;
  if (f.lost) lastLostAt = now;
  // --- strażnik: pozycja nie może „lecieć” szybciej niż idzie człowiek (np. drzwi przesunięte przed kamerą)
  const onLeash = !!serialWriter && !handMode, dtL = Math.min(0.5, (now - (leashAt || now)) / 1000); leashAt = now;
  const ge = onLeash ? null : guard.update(raw, now, f.lost);
  if (onLeash && prevFixed) {   // robot na silnikach: kierunek z ARCore, droga z komend silników
    const fl = leash.flips, was = leash.carried; leash.camF = brain.cfg.camFwd || 0; { const pf = brain.takePoseFix(); if (pf) prevFixed = { ...prevFixed, x: prevFixed.x + pf.x, z: prevFixed.z + pf.z }; }   // poprawka z dopasowania do mapy
    fix.anchor(raw, leash.next(prevFixed, fix.pose(raw), now, dtL, f.viewSnapshot ? viewAttitude(f.viewSnapshot()) : null, brain.speedK || 1));
    if (leash.flips > fl) log("pose-flip", { n: leash.flips });
    if (leash.carried !== was) log("carried", { on: leash.carried });
    if (now - leashLogAt > 5000) { leashLogAt = now; log("odo", { arcoreOff: +leash.cut.toFixed(1), way: +leash.way.toFixed(2), k: +(brain.speedK || 1).toFixed(2) }); leash.cut = leash.way = 0; }
    f = { ...f, lost: false };
  }
  if (f.lost !== trackWasLost) { log(f.lost ? "track-lost" : "track-ok", trackWasLost ? { ms: Math.round(now - lostSince) } : {}); trackWasLost = f.lost; if (f.lost) lostSince = now; }
  if (ge === "reloc" || ge === "jump") {
    // ARCore sam poprawił pozycję (np. po chwilowej utracie śledzenia) – ufamy mu, ale zanim znów coś wpiszemy,
    // sprawdzamy, czy widok zgadza się z mapą (inaczej zła pozycja nadpisałaby dobrą mapę)
    const snap = snaps.find((q) => q.t < now - 2000) || snaps[snaps.length - 1];
    backupMap(snap && snap.occ, snap && snap.trailN, ge);
    mapPauseUntil = Math.max(mapPauseUntil, now + 500); verifying = true; verifySince = now; verifyWarned = false;
    log("pose-jump", { kind: ge, jump: +guard.step.toFixed(2), turn: +guard.turn.toFixed(2) });
  }
  if (ge === "start" && prevFixed) {
    glitch = { since: now, good: lastGoodPose || prevFixed };
    fixStat.glitches++; mapPauseUntil = Infinity;
    const snap = snaps.find((q) => q.t < now - 3000) || snaps[snaps.length - 1];   // mapa sprzed błędu
    if (snap) { map.occ.set(snap.occ); map.trail.length = Math.min(map.trail.length, snap.trailN); }
    backupMap(null, null, "lot");
    log("pose-glitch", { speed: +guard.speed.toFixed(2), jump: +guard.step.toFixed(2), restored: !!snap });
    say(handMode ? "Zgubiłem się. Stań na chwilę i spójrz spokojnie na ściany." : "Ojej, zgubiłem się. Odnajduję się na mapie.");
  } else if (ge === "end" && glitch) {
    // pozycja się uspokoiła: sklejamy z ostatnią dobrą pozycją i dopasowujemy widok do mapy
    fix.anchorPos(raw, glitch.good); fixStat.jumps++;   // tylko pozycja – obrót z żyroskopu zostaje
    log("pose-glitch-end", { ms: Math.round(now - glitch.since) });
    glitch = null; mapPauseUntil = now + 500; verifying = true; verifySince = now; verifyWarned = false;
  }
  if (glitch) {
    prevRaw = { ...raw };
    f = { ...f, lost: true };   // na czas błędu: nic na mapę, robot stoi
  }
  prevRaw = { ...raw };
  const pose = fix.pose(raw);
  prevFixed = pose;
  const mapOk = !f.lost && now > mapPauseUntil && !verifying;   // bez pewnej pozycji nic nie wpisujemy na mapę
  if (mapOk && !verifying) {
    lastGoodPose = pose;
    if (now - lastSnapAt > 2000) { lastSnapAt = now; snaps.unshift({ t: now, occ: map.occ.slice(), trailN: map.trail.length }); if (snaps.length > 6) snaps.pop(); }
  }
  // od tej chwili wszystko w układzie mapy (poprawiona pozycja)
  const rawSample = f.sampleDepth;
  f = { ...f, pose, sampleDepth: (c, r, sk) => fix.pts3(rawSample(c, r, sk)), rawPose: raw };
  { const y0 = sensors.yaw, dt = (now - arYawAt) / 1000; queueMicrotask(() => { if (dt > 0.005 && dt < 0.5) arYawRate = Math.abs(sensors.yaw - y0) / dt; }); arYawAt = now; }
  lastPose = pose; sensors.yaw += (wrapA(-pose.heading - (sensors.yaw * Math.PI) / 180) * 180) / Math.PI;   // bez przeskoku na ±180° (obroty „o 120°” kończyły się wtedy za wcześnie)
  if (mapOk && !(map.hand && !handMode)) map.addTrail(pose.x, pose.z);   // ślad przejazdu: miejsce pod robotem jest na pewno wolne
  // YOLO na obrazie z AR (gdy poprzednia detekcja skończona i VLM nie myśli)
  // ramki ludzi i kota (z zapasem) – tych miejsc nie wpisujemy na mapę jako przeszkód
  const boxesNorm = () => lastBoxes.map((b) => ({ x1: b.x1 / srcW - 0.05, x2: b.x2 / srcW + 0.05, y1: b.y1 / srcH - 0.05, y2: b.y2 / srcH + 0.05 }));
  if (pendingCheck && !checkBusy && !detBusy) { const req = pendingCheck; pendingCheck = null; startPathCheck(f, req); }
  if (!detBusy && !checkBusy && !mind.busy) {
    const grabAt = performance.now();   // opóźnienie liczone od zrobienia klatki (z kopiowaniem obrazu)
    // co 3. klatka także model głębi; wtedy klatka 384 px (jakość głębi), inaczej 320 px (tyle i tak bierze YOLO)
    const withDepth = !!arDepth && settings.arDepthModel && (grabN + 1) % (brain.state === "hide" ? 2 : 3) === 0;   // przy chowaniu częściej: z głębi powstaje mapa kryjówek
    const img = f.grabImage(withDepth ? 384 : 320);
    if (img) {
      lastImage = img; detBusy = true; detAt = performance.now(); grabN++;
      // pozycja kamery i głębia ARCore z TEJ chwili – wyniki przyjdą później, gdy robot już się przesunie
      const snap = f.viewSnapshot(), camAt = { x: f.pose.x, y: f.pose.y, z: f.pose.z };
      const fixAt = Object.assign(new PoseFix(), fix);   // poprawka z chwili zrobienia klatki
      const yawAtGrabAr = sensors.yaw, rateAtGrabAr = arYawRate;
      const arSamples = [];
      const gc = withDepth ? 20 : 16, gr = withDepth ? 15 : 12;
      for (let r = 0; r < gr; r++) for (let c = 0; c < gc; c++) { const u = (c + 0.5) / gc, v = (r + 0.5) / gr; arSamples.push([u, v, f.depthAt(u, v)]); }
      if (settings.stallGuard && serialWriter && !handMode) {   // mała szara klatka (środek kadru 3:4) do sprawdzania, czy robot naprawdę się rusza
        const ch = Math.min(img.height, Math.round(img.width * 4 / 3)), y0 = (img.height - ch) >> 1, g = new Float32Array(48 * 64), a = viewAngles(snap), D = img.data;
        for (let v = 0; v < 64; v++) for (let u = 0; u < 48; u++) { let q = 0; for (const [p, o] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) { const i = ((y0 + Math.floor((v + o) * ch / 64)) * img.width + Math.floor((u + p) * img.width / 48)) * 4; q += 0.3 * D[i] + 0.6 * D[i + 1] + 0.1 * D[i + 2]; } g[v * 48 + u] = q / 4; }
        stall.tilt = a.tiltDeg; stall.vfov = (2 * Math.atan(Math.tan((a.vfovDeg * Math.PI) / 360) * ch / img.height) * 180) / Math.PI; stall.frame(g, 48, 64, grabAt, yawAtGrabAr);
      }
      detect(arDet, img).then(async (r) => {
        arStat.det++; arStat.lat.push(performance.now() - grabAt);
        detMs = r.speed.inference; srcW = r.width || img.width; srcH = r.height || img.height; lastBoxes = r.boxes;
        // położenie celu w pokoju: głębia ARCore w środku ramki + pozycja z chwili zrobienia klatki
        detSeq++;
        lastDets = toDets(r.boxes, srcW, srcH).map((d, i) => {
          const b = r.boxes[i], nb = { x1: b.x1 / srcW, x2: b.x2 / srcW, y1: b.y1 / srcH, y2: b.y2 / srcH };
          const gr = boxGround(nb, snap, settings.camHeightCm / 100), dep = gr ? gr.d : boxDepth(arSamples, nb);   // stopy na podłodze; głębia ARCore tylko, gdy stóp nie da się ustalić
          if (!(dep > 0.1 && dep < 6)) return { ...d, yaw: yawAtGrabAr };
          const p = gr || unprojectPoint((nb.x1 + nb.x2) / 2, (nb.y1 + nb.y2) / 2, dep, snap), q = fixAt.pt(p.x, p.z);
          return { ...d, w: { x: q.x, z: q.z }, dist: dep, ...(gr ? { gd: gr.d } : {}), yaw: yawAtGrabAr };
        });
        drawThumb(img, r.boxes);
        if (withDepth) {
          const d = await arDepth.predict(img, { colormap: "gray", depthViz: "metric" });
          depthMs = d.speed.inference;
          if (d.depth_range && d.depth.length === d.width * d.height * 4) {
            const c = arCfg(snap), z = arFits.next(floorFit(d.depth, d.width, d.height, d.depth_range, c), yawAtGrabAr, grabAt), sc = floorScan(d.depth, d.width, d.height, d.depth_range, { ...c, depthFit: z.fit });
            const prev = arFront && grabAt - arFront.t < 900 ? arFront.raw : 0;   // przeszkoda musi być w dwóch klatkach z rzędu
            arFront = { front: Math.max(sc.front, prev), raw: sc.front, scan: sc, sure: z.sure, t: grabAt, ...fixAt.pt(snap.m[12], snap.m[14]), h: Math.atan2(-snap.m[8], snap.m[10]) + fixAt.th };
            Object.assign(brain.cfg, { hfovDeg: c.hfovDeg, vfovDeg: c.vfovDeg, tiltDeg: c.tiltDeg });   // prawdziwy kąt widzenia obrazu ARCore
            const hf = c.hfovDeg / 2; lastDepthFrame = { pts: sc.pts, weak: sc.weak, yaw: yawAtGrabAr, t: grabAt, rate: rateAtGrabAr, sure: z.sure, people: r.boxes.filter((b) => b.cls === CLS.person || b.cls === CLS.cat).map((b) => ({ az: ((b.x1 + b.x2) / srcW - 1) * hf, half: ((b.x2 - b.x1) / srcW) * hf })) }; depthSeq++;
            const fl = snap.m[13] - c.camHeight, half = (c.hfovDeg / 2) * Math.PI / 180, ppl = r.boxes.map((b) => [((b.x1 / srcW) * 2 - 1) * half - 0.06, ((b.x2 / srcW) * 2 - 1) * half + 0.06]);
            const pts = fixAt.pts3(localToWorld(sc.pts, snap, fl, (X, F) => { const az = Math.atan2(X, F); return ppl.some((p) => az > p[0] && az < p[1]) || Math.hypot(X, F) > 3; }));
            if (z.sure && !f.lost && !verifying && performance.now() > mapPauseUntil && ((serialWriter && !handMode) || (Math.abs(fixAt.th - fix.th) < 0.03 && Math.hypot(fixAt.tx - fix.tx, fixAt.tz - fix.tz) < 0.06))) mapUpdate(pts, camAt, false, { floorY: fl });
            depthModelN++; arStat.depth++;
          }
        }
      }).catch((e) => log("det-error", { err: e.message })).finally(() => { detBusy = false; });
    }
  }
  // głębia ARCore -> punkty -> mapa i skan
  if (now - lastDepthAt > 200) {
    lastDepthAt = now;
    // ludzie i koty to ruchome przeszkody: do skanu tak, na stałą mapę nie (inaczej nogi rysują „ściany”)
    const boxes = boxesNorm();
    const inBox = (u, v) => boxes.some((b) => u >= b.x1 && u <= b.x2 && v >= b.y1 && v <= b.y2);
    const all = f.sampleDepth(48, 36);
    if ((all && all.length) || arFront) {   // bez głębi ARCore wystarczy model
      const cam = { x: f.pose.x, y: f.pose.y, z: f.pose.z };
      const { obst, near } = classifyPoints(all || [], f.pose.y, floorState, { camHeight: settings.camHeightCm / 100, cam });
      lastScan = scanFromPoints(obst, f.pose, f.hfov); lastScanAt = now;
      // ostrożna pamięć: głębia z dołu „miga” (0,3 m -> 4 m w ułamku sekundy, np. gdy widzi pod meblem na nóżkach).
      // Bierzemy najmniejszą odległość z ostatniej ~1,2 s w tym samym kierunku, pomniejszoną o przejechaną drogę.
      frontHist.push({ t: now, front: lastScan.front, h: f.pose.heading, x: f.pose.x, z: f.pose.z });
      while (frontHist.length && now - frontHist[0].t > 1200) frontHist.shift();
      let eff = lastScan.front;
      for (const q of frontHist) if (Math.abs(wrapA(q.h - f.pose.heading)) < 0.25) eff = Math.min(eff, q.front - Math.hypot(f.pose.x - q.x, f.pose.z - q.z));
      const am = arFront && now - arFront.t < 1500 && Math.abs(wrapA(arFront.h - f.pose.heading)) < 0.25 ? arFront.front - Math.hypot(f.pose.x - arFront.x, f.pose.z - arFront.z) : null, rawF = lastScan.front;
      // model głębi (z podłogi) pewniejszy niż ARCore, który przy podłodze miga; ARCore może go tylko trochę skrócić
      const onlyModel = brain.cfg.localNav;   // na silnikach głębia ARCore (z ruchu kamery) jest tak samo zawodna jak jego pozycja
      if (am != null) { eff = onlyModel ? am : arFront.sure ? Math.min(am, Math.max(eff, am * 0.6)) : Math.min(am, eff); lastScan = { ...lastScan, rays: arFront.scan.rays, floorFar: arFront.scan.floorFar, hfov: arFront.scan.hfov, leftFree: arFront.scan.leftFree, rightFree: arFront.scan.rightFree, freestAngle: arFront.scan.freestAngle }; }
      lastScan = { ...lastScan, front: Math.max(0, eff), rawFront: rawF, unsure: am == null && !Number.isFinite(rawF) };
      let matched = false;
      // po zgubieniu: zanim znów coś wpiszemy, widok musi pasować do mapy (albo być nowym miejscem)
      if (verifying && !f.lost && now - lastMatchAt > 300) {
        lastMatchAt = now;
        if (near.length < 40) { /* za mało widać – czekamy */ }
        else {
          const atEdge = (m, o) => m && (Math.abs(m.dx) > o.maxXY - 1e-6 || Math.abs(m.dz) > o.maxXY - 1e-6 || Math.abs(m.dth) > o.maxTh - o.stepTh / 2);
          const o1 = { maxXY: 0.6, maxTh: 0.42, stepTh: 0.052 }, o2 = { maxXY: 1.4, stepXY: 0.1, maxTh: 0.9, stepTh: 0.087 };
          let m = map.matchScan(near, f.pose.x, f.pose.z, o1), edge = atEdge(m, o1);
          if (edge) { const m2 = map.matchScan(near, f.pose.x, f.pose.z, o2); if (m2) { m = m2; edge = atEdge(m2, o2); } }
          const v = judgeView(m, edge);
          log("verify", { v, n: m && m.n, known: m && m.known, score0: m && +m.score0.toFixed(1), score: m && +m.score.toFixed(1), dth: m && +(m.dth * 57.3).toFixed(1), dx: m && +m.dx.toFixed(2), dz: m && +m.dz.toFixed(2) });
          if (v === "fix") { fix.apply(m, f.pose.x, f.pose.z, 1); fixStat.matches++; }
          if (v !== "wait") {
            verifying = false; matched = v === "fix";
            if (v !== "new") say("Już wiem, gdzie jestem.");
          } else if (!verifyWarned && now - verifySince > 8000) {
            verifyWarned = true;
            say(handMode ? "To mi nie pasuje do mapy. Wróć w miejsce, które już zmapowałeś, i rozejrzyj się powoli." : "Nie pasuje mi to do mapy. Chwilę się rozejrzę.");
          }
        }
      }
      const recovering = verifying;
      if (mapOk && !recovering && !matched && !brain.cfg.localNav) mapUpdate(boxes.length ? f.sampleDepth(48, 36, inBox) : all, cam, true);
    }
  }
  if (handMode && now - lastPoseLogAt > 500) { lastPoseLogAt = now; log("pose", { p: [+pose.x.toFixed(2), +pose.z.toFixed(2), +pose.heading.toFixed(2)], lost: !!f.lost, raw: [+raw.x.toFixed(2), +raw.z.toFixed(2)] }); }
  if (glitch) { showMove("stop", brain.state, "zgubiony"); sendMotors("stop"); }
  else if (!handMode) decide(now);   // decyzja w każdej klatce ARCore (pozycja zmienia się płynnie, ruch też)
  if (now - lastMapDraw > 300) { lastMapDraw = now; const mc = $("#map"); if (brain.hz && /hide|hidden/.test(brain.state)) brain.hz.map.draw(mc.getContext("2d"), mc.width, mc.height, brain.hz.odo, sensors.yaw, { seeker: brain.hz.seeker, spot: brain.hz.spot });   // przy chowaniu: mapa kryjówek
    else { const hz = brain.state === "explore" && brain.hz, dx = hz ? f.pose.x - hz.odo.x : 0, dz = hz ? f.pose.z - hz.odo.z : 0; map.draw(mc.getContext("2d"), mc.width, mc.height, f.pose, { span: map.explored ? 10 : 6, path: hz ? (hz.spot && hz.spot.path || []).map((q) => ({ x: q.x + dx, z: q.z + dz })) : lastRes && lastRes.path }); } }
  if (now - lastTmpDecay > 1000) { lastTmpDecay = now; map.decayTmp(0.95); }
  if (brain.state === "explore") map.explored = true;
  if (map.session && !map.explored && now - lastOccDecay > 3000) { lastOccDecay = now; map.decayObstacles(0.97); }
  if (now - lastSave > 10000) { lastSave = now; saveMap(); }
}
// Punkty 3D -> mapa: podłoga i wszystko między kamerą a tym, co widać, jest wolne; bliskie przeszkody – zajęte.
function mapUpdate(pts, cam, fromAR, state = floorState) {
  if (!pts || !pts.length || !map) return;
  const { floor, near } = classifyPoints(pts, cam.y, state, { camHeight: (handMode ? 100 : settings.camHeightCm) / 100, cam });
  // robot jeździ po mapie zrobionej z ręki: mapy NIE zmienia; to, co widzi z dołu, trafia do warstwy tymczasowej
  if (map.hand && !handMode) {
    for (let i = 0; i < floor.length; i += 2) map.addTmpFree(floor[i], floor[i + 1], 3);
    for (let i = 0; i < near.length; i += 2) map.addTmpObstacle(near[i], near[i + 1], 15);
    return;
  }
  for (let i = 0; i < floor.length; i += 2) { map.addFree(floor[i], floor[i + 1], 6); map.carve(cam.x, cam.z, floor[i], floor[i + 1], 2); }
  for (let i = 0; i < near.length; i += 2) { map.addObstacle(near[i], near[i + 1], fromAR ? 12 : 8); if (i % 4 === 0) map.carve(cam.x, cam.z, near[i], near[i + 1], 2); }
}

function onArEnd() {
  arRunning = false; document.documentElement.classList.remove("ar", "slim"); noPoseAt = 0;
  if (handMode && map) { map.hand = true; saveMap(); say("Mapa z ręki zapisana. Teraz postaw mnie na bazie, przodem tak jak na początku."); }
  if (playMode && map) saveMap();   // tylko do logu – następna zabawa i tak zaczyna od zera
  handMode = false; playMode = false;
  log("ar-end", { frames: ar ? ar.frames : 0, lost: ar ? ar.lost : 0, blocked: brain.blockedN || 0, jumps: fixStat.jumps, matches: fixStat.matches, glitches: fixStat.glitches, depthModelFrames: depthModelN });
  cleanup();
}
function drawThumb(img, boxes) {
  const c = $("#thumb"); if (c.width !== img.width) { c.width = img.width; c.height = img.height; }
  const ctx = c.getContext("2d"); ctx.putImageData(img, 0, 0); ctx.lineWidth = 4;
  for (const b of boxes) { ctx.strokeStyle = b.cls === CLS.person ? "#3ddc84" : "#ffb020"; ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1); }
}

/* ---------- zatrzymanie ---------- */
// Stop tylko prosi pętlę o zakończenie; modele zwalniamy dopiero, gdy żadne obliczenie już nie trwa
// (zwolnienie modelu w trakcie predict kończy się błędem „null pointer passed to rust”).
function stopAll() {
  if (arRunning && ar) { ar.end(); return; }      // onArEnd -> cleanup
  if (running) { running = false; return; }       // pętla kamery sama wywoła cleanup
  cleanup();
}
async function cleanup() {
  running = false; wantPose = false; poseTest = false; setFloorTest(false); if (segNav) setSegNav(false); segTried = false; setToys(null); try { toyNet && toyNet.free(); } catch {} toyNet = null; toyLoaded = null; laterCmd = null; lastPeople = []; $("#poseState").textContent = ""; $("#btnPose").classList.remove("on"); try { poseNet && poseNet.free(); } catch {} poseNet = null;
  saveMap();
  try { wakeLock?.release(); } catch {} wakeLock = null;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  for (let i = 0; i < 50 && detBusy; i++) await sleep(50);     // poczekaj na trwającą detekcję w AR
  for (let i = 0; i < 50 && checkBusy; i++) await sleep(50);
  try { det && det.free(); depth && depth.free(); arDet && arDet.free(); arDepth && arDepth.free(); } catch {} det = depth = arDet = arDepth = null;
  try { segModel && segModel.model.dispose(); } catch {} segModel = null; pendingCheck = null; brain.cfg.pathCheck = false;
  brain.command("stop", performance.now(), sensors.yaw); showMove("stop", "idle", null); sendMotors("stop");
  setButtons(false); $("#status").textContent = "zatrzymany"; log("stop", {});
}
function setButtons(busy) { $("#btnStart").disabled = busy; $("#btnStartAr").disabled = busy || !arOk; $("#btnHandMap").disabled = busy || !arOk; $("#btnStartPlay").disabled = busy || !arOk; $("#btnStop").disabled = !busy; }

/* ---------- wyświetlanie ---------- */
let shownMove = null;
let shownDetail = null;
function showMove(move, state, sub, detail) {
  const m = MOVES[move] || MOVES.stop;
  if (move !== shownMove || detail !== shownDetail) {
    $("#arrow").textContent = m.arrow; $("#moveLabel").textContent = m.label + (detail ? ` · ${detail}` : "");
    $("#moveBox").className = "move " + (move === "stop" ? "stop" : move.startsWith("turn") ? "turn" : "go"); shownMove = move; shownDetail = detail;
  }
  $("#stateLine").textContent = (STATE_NAMES[state] || state) + (sub ? ` · ${sub}` : "");
}
function updateStats() {
  if (arRunning) {
    const now = performance.now(), dt = (now - arStat.t) / 1000;
    if (dt >= 1) {
      const lat = arStat.lat.length ? arStat.lat.reduce((a, b) => a + b, 0) / arStat.lat.length : 0;
      arStat.out = { fps: arStat.frames / dt, det: arStat.det / dt, depth: arStat.depth / dt, lat };
      arStat.frames = arStat.det = arStat.depth = 0; arStat.lat = []; arStat.t = now;
    }
    const o = arStat.out;
    setStat("stFps", o.fps.toFixed(0), "AR kl/s"); setStat("stDet", o.det.toFixed(1), "detekcja/s");
    setStat("stDepth", arDepth ? o.depth.toFixed(1) : "–", "głębia/s"); setStat("stTilt", Math.round(o.lat), "opóźn. ms");
    $("#stFront").textContent = lastScan && Number.isFinite(lastScan.front) ? lastScan.front.toFixed(2) + " m" : "wolno";
    $("#stYaw").textContent = Math.round(sensors.yaw) + "°";
    log("arstats", { fps: +o.fps.toFixed(1), det: +o.det.toFixed(2), depth: +o.depth.toFixed(2), lat: Math.round(o.lat), detMs: Math.round(detMs), depthMs: Math.round(depthMs) });
    return;
  }
  setStat("stFps", fps.toFixed(1), "cykli/s"); setStat("stDet", Math.round(detMs), "det ms");
  setStat("stDepth", Math.round(depthMs), "głębia ms"); setStat("stTilt", sensors.tiltDeg != null ? Math.round(sensors.tiltDeg) + "°" : "–", "pochyl.");
  // czy kamera widzi podłogę: od tego zależy, czy robot dobrze ocenia odległości
  const tl = sensors.tiltDeg, pct = floorAll > 10 ? Math.round((100 * floorSeen) / floorAll) : null;
  $("#status").textContent = "bez mapy" + (pct != null ? ` · podłogę widać w ${pct}% klatek` : "") + (settings.camera === "user" && tl != null && (tl > 11 || tl < -3) ? ` · ⚠ telefon patrzy ${Math.abs(Math.round(tl))}° w ${tl > 0 ? "górę" : "dół"}, ustaw 3–8° w górę` : "");
  $("#stFront").textContent = lastScan && Number.isFinite(lastScan.front) ? lastScan.front.toFixed(2) + " m" : "wolno";
  $("#stYaw").textContent = Math.round(sensors.yaw) + "°";
}
function setStat(id, value, label) { const el = $("#" + id); el.textContent = value; const sp = el.nextElementSibling; if (sp && sp.textContent !== label) sp.textContent = label; }
function drawLoop() {
  const ov = $("#ov"), ctx = ov.getContext("2d"), radar = $("#radar"), rc = radar.getContext("2d");
  let drawT = 0;
  const step = (t = 0) => {
    if (running && (faceOn || t - drawT < 66)) return requestAnimationFrame(step);   // 15 klatek/s wystarczy, a pod mordką nie ma czego rysować
    drawT = t; if (!running) { ctx.clearRect(0, 0, ov.width, ov.height); return; }
    if (video.videoWidth && ov.width !== video.videoWidth) { ov.width = video.videoWidth; ov.height = video.videoHeight; }
    ctx.clearRect(0, 0, ov.width, ov.height);
    const sx = ov.width / srcW, sy = ov.height / srcH;
    ctx.lineWidth = Math.max(2, ov.width / 160); ctx.font = `${Math.max(14, ov.width / 22)}px system-ui`;
    for (const b of lastBoxes) {
      const furn = FURN_COCO[b.cls], col = b.cls === CLS.person ? "#3ddc84" : furn ? "#4da3ff" : "#ffb020"; ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.strokeRect(b.x1 * sx, b.y1 * sy, (b.x2 - b.x1) * sx, (b.y2 - b.y1) * sy);
      ctx.fillText(`${b.cls === CLS.person ? "człowiek" : furn ? furn : "kot"}${b.id != null ? " #" + b.id : ""} ${Math.round(b.conf * 100)}%`, b.x1 * sx + 4, Math.max(18, b.y1 * sy - 6));
    }
    if (wantToy) {
      ctx.strokeStyle = ctx.fillStyle = "#ff9ff3"; for (const b of lastToys) { ctx.strokeRect(b.x1 * sx, b.y1 * sy, (b.x2 - b.x1) * sx, (b.y2 - b.y1) * sy); ctx.fillText(`${TOY_PL[b.cls]} ${Math.round(b.conf * 100)}%`, b.x1 * sx + 4, Math.max(18, b.y1 * sy - 6)); }
      if (toyNet) $("#toyState").textContent = `model ${Math.round(toyMs)} ms · ${lastToys.length ? lastToys.map((b) => `${TOY_PL[b.cls]} ${Math.round(b.conf * 100)}%`).join(", ") : "nic nie rozpoznaję"}`;
    }
    if (segNav && segRes && !floorTest && performance.now() - segRes.t < 2500) drawFloor(ctx, segRes, ov.width, ov.height);
    if (floorTest && floorRes) {   // zielone = podłoga według segmentacji, czerwona linia = gdzie się kończy, żółta = gdzie głębia widzi przeszkodę
      const { dep } = floorRes; drawFloor(ctx, floorRes, ov.width, ov.height);
      if (dep != null && Number.isFinite(dep)) { let y = null; const cam = { camHeight: brain.cfg.camHeight, tiltDeg: brain.cfg.tiltDeg, vfovDeg: brain.cfg.vfovDeg }; for (let v = 1; v > 0.4; v -= 0.005) { const g = groundAt(0.5, v, cam); if (g && g.F >= dep) { y = v; break; } } if (y != null) { ctx.strokeStyle = "#ffd479"; ctx.beginPath(); ctx.moveTo(ov.width * 0.25, y * ov.height); ctx.lineTo(ov.width * 0.75, y * ov.height); ctx.stroke(); } }
    }
    if (poseTest || poseNet) {   // test póz i „Kotek mówi”: szkielet, nazwa pozy i czas modelu na podglądzie
      ctx.strokeStyle = ctx.fillStyle = "#ffd479";
      for (const k of lastPeople) { ctx.beginPath(); for (const [a, b] of SKELETON) if (k[a][2] > 0.4 && k[b][2] > 0.4) { ctx.moveTo(k[a][0] * sx, k[a][1] * sy); ctx.lineTo(k[b][0] * sx, k[b][1] * sy); } ctx.stroke(); }
      const names = lastPeople.map((k) => { const q = poses(k), n = [...q.set].map((x) => POSES[x].name).join(" + "); return n || (q.arms ? "zwykle stoi" : "nie widzę rąk"); });
      names.forEach((n, i) => { const k = lastPeople[i]; ctx.fillText(n, Math.max(4, Math.min(k[5][0], k[6][0]) * sx - 20), Math.max(20, k[0][1] * sy - 40)); });
      const ask = game && game.persons ? (game.phase === "ask" ? `${game.trick ? "PODSTĘP (nie robić)" : "polecenie"}: ${POSES[game.move].name}${game.heardT ? "" : " (jeszcze mówi)"} · ` : "przerwa · ") : "";
      $("#poseState").textContent = poseNet ? `${ask}model pozy ${Math.round(poseMs)} ms · ${names.length ? names.join(" | ") : "nikogo nie widzę"}` : "wczytuję model pozy…";
    }
    if (poseNet) { drawPosePanel(rc, radar.width, radar.height); requestAnimationFrame(step); return; }   // głębi teraz nie ma: zamiast niej szkielet i rozpoznana poza
    drawRadar(rc, radar.width, radar.height); requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function drawFloor(ctx, { sg, r }, W, H) {
  const w = W / sg.lw, h = H / sg.lh; ctx.fillStyle = "rgba(61,220,132,.28)"; for (let j = 0; j < sg.lh; j++) for (let i = 0; i < sg.lw; i++) if (segModel && segModel.ground.has(sg.cls[j * sg.lw + i])) ctx.fillRect(i * w, j * h, w + 0.5, h + 0.5);
  ctx.strokeStyle = "#ff5c5c"; ctx.beginPath(); r.cols.forEach((q, i) => (i ? ctx.lineTo(q.u * W, q.v * H) : ctx.moveTo(q.u * W, q.v * H))); ctx.stroke();
}
function drawRadar(c, W, H) {
  // chowanie: zamiast radaru mapa okolicy z góry (biały = przeszkoda, niebieski = da się wjechać pod spód, czerwony = szukający, żółty = kryjówka)
  if (brain.hz && /hide|hidden|find|come|chase|explore/.test(brain.state) || (brain.hz && brain.state === "idle" && brain.hz.map.n > 250)) { brain.hz.map.draw(c, W, H, brain.hz.odo, sensors.yaw, { seeker: brain.hz.seeker, spot: brain.hz.spot, doors: brain.hz.doors, span: brain.hz.map.n > 250 ? 9 : 5 }); return; }
  c.clearRect(0, 0, W, H);
  const maxR = 3, ox = W / 2, oy = H - 12, s = (H - 24) / maxR;
  c.strokeStyle = "#1f242b"; c.fillStyle = "#8a93a0"; c.font = "12px system-ui"; c.lineWidth = 1;
  for (let r = 1; r <= maxR; r++) { c.beginPath(); c.arc(ox, oy, r * s, Math.PI, 2 * Math.PI); c.stroke(); c.fillText(r + " m", ox + 4, oy - r * s + 12); }
  c.strokeStyle = "rgba(255,92,92,.7)"; c.beginPath(); c.arc(ox, oy, brain.cfg.stopDist * s, Math.PI, 2 * Math.PI); c.stroke();
  const scan = lastScan; if (!scan) return;
  const n = scan.rays.length, half = scan.hfov / 2, dA = scan.hfov / (n - 1);
  for (let i = 0; i < n; i++) {
    const a = (i / (n - 1)) * 2 * half - half, d = Math.min(scan.rays[i], maxR);
    c.fillStyle = scan.rays[i] < brain.cfg.stopDist ? "rgba(255,92,92,.75)" : scan.rays[i] < brain.cfg.slowDist ? "rgba(255,176,32,.6)" : "rgba(77,163,255,.35)";
    c.beginPath(); c.moveTo(ox, oy); c.arc(ox, oy, d * s, -Math.PI / 2 + a - dA / 2, -Math.PI / 2 + a + dA / 2); c.closePath(); c.fill();
  }
  for (const d of lastDets) { const a = d.cx * half; c.strokeStyle = d.cls === CLS.person ? "#3ddc84" : "#ffb020"; c.lineWidth = 3;
    c.beginPath(); c.moveTo(ox, oy); c.lineTo(ox + Math.sin(a) * maxR * s, oy - Math.cos(a) * maxR * s); c.stroke(); }
  c.fillStyle = "#fff"; c.beginPath(); c.arc(ox, oy, 6, 0, 7); c.fill();
}

/* ---------- start ---------- */
let arOk = false;
$("#btnStart").onclick = startCameraMode;
// ponowna próba czujników po dotknięciu przycisku (np. po zmianie zgody w ustawieniach Chrome)
function retrySensors() { if (sensors.source === "brak") { try { startSensors(); } catch {} } }
["#btnStart", "#btnStartAr", "#btnStartPlay"].forEach((id) => $(id).addEventListener("click", retrySensors));
$("#btnStartAr").onclick = () => startArMode(false);
$("#btnHandMap").onclick = () => startArMode(true);
$("#btnSlim").onclick = () => document.documentElement.classList.toggle("slim");
$("#btnStartPlay").onclick = () => startArMode(false, true);
$("#btnStop").onclick = () => stopAll();
$("#btnMic").onclick = () => (listening ? stopListening() : startListening(false));
$("#chkCont").onchange = (e) => (e.target.checked ? startListening(true) : stopListening());
document.querySelectorAll("[data-cmd]").forEach((b) => (b.onclick = () => doCommand(b.dataset.cmd)));
$("#btnLog").onclick = downloadLog;
$("#btnPico").onclick = connectPico;
$("#btnClearMap").onclick = clearMap;
$("#btnRestoreMap").onclick = () => {
  if (arRunning || running) return say("Najpierw naciśnij Stop.");
  let b = null; try { b = JSON.parse(localStorage.getItem(MAP_BACKUP_KEY) || "null"); } catch {}
  if (!b || !b.map) return say("Nie mam zapasowej mapy.");
  const when = new Date(b.at).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
  if (!confirm(`Przywrócić mapę sprzed zgubienia z godziny ${when}? Obecna mapa zostanie zastąpiona.`)) return;
  localStorage.setItem(MAP_KEY, JSON.stringify(b.map)); map = GridMap.fromJSON(b.map); log("map-restore", { at: b.at, why: b.why });
  const mc = $("#map"); map.draw(mc.getContext("2d"), mc.width, mc.height, { x: 0, z: 0, heading: 0 }, {});
  say("Przywróciłem mapę sprzed zgubienia.");
};
// mapa ze zwiedzania -> główna mapa mieszkania (poprzednia zostaje jako zapasowa, „Przywróć mapę”)
$("#btnSaveMap").onclick = () => {
  if (!map || !arRunning) return say("Najpierw włącz tryb ARCore i powiedz: zwiedzaj.");
  let old = null; try { old = JSON.parse(localStorage.getItem(MAP_KEY) || "null"); } catch {}
  if (old && !confirm("Zapisać tę mapę jako mapę mieszkania? Poprzednia zostanie jako zapasowa.")) return;
  try { if (old) localStorage.setItem(MAP_BACKUP_KEY, JSON.stringify({ at: new Date().toISOString(), why: "zapis", map: old })); const o = map.toJSON(); o.hand = true; delete o.session; localStorage.setItem(MAP_KEY, JSON.stringify(o)); log("map-save", { places: Object.keys(map.places) }); say("Zapisałem mapę. Następnym razem postaw mnie na starcie, przodem tak samo, i włącz „Start z mapą”."); }
  catch (e) { log("map-error", { err: e.message }); say("Nie udało się zapisać mapy."); }
};
$("#btnUndoMap").onclick = () => {
  const snap = snaps.find((q) => q.t < performance.now() - 9000) || snaps[snaps.length - 1];
  if (!map || !snap) return say("Nie mam starszej wersji mapy.");
  map.occ.set(snap.occ); map.trail.length = Math.min(map.trail.length, snap.trailN); snaps = snaps.filter((q) => q.t <= snap.t);
  saveMap(); log("map-undo", {}); say("Cofnąłem mapę o kilka sekund.");
};
document.addEventListener("pointerdown", unlockAudio, { once: true });
// dotknięcie ekranu gdziekolwiek poza przyciskami zatrzymuje robota (także na mordce i w AR) – działa zawsze, nawet gdy nie słyszy
document.addEventListener("click", (e) => {
  if (segBusy && !(e.target.closest && e.target.closest("button"))) segAsk++;
  if (brain.state === "idle" || brain.state === "hidden" || (e.target.closest && e.target.closest("button,a,input,select,textarea,label,summary"))) return;
  log("tap-stop", { state: brain.state });
  if (game || brain.state === "turnTo" || (faceOn && brain.state === "trick")) { brain.command("stop", performance.now(), sensors.yaw); sendMotors("stop"); return; }   // w grze dotyk zatrzymuje tylko obrót, nie zabawę
  doCommand("stop");
}, true);
$("#btnVoice").onclick = toggleVoice; updateVoiceBtn();
$("#btnFace").onclick = () => showFace(true);
$("#btnRemember").onclick = () => { const n = prompt("Nazwa miejsca (np. kuchnia, kryjówka):"); if (n) doCommand("remember", n); };
$("#btnMindLoad").onclick = async () => { if (await ensureMind()) say("Mój mądry tryb jest gotowy."); };
$("#ver").textContent = $("#faceVer").textContent = "v" + VERSION;
// GitHub Pages pozwala przeglądarce trzymać starą stronę do 10 minut: zapytaj serwer o wersję i wczytaj nową od razu (tylko gdy nic nie działa)
async function checkVersion() {
  try {
    const t = await (await fetch("robot.html?t=" + Date.now(), { cache: "no-store" })).text(), v = (t.match(/app\.js\?v=([\d.]+)/) || [])[1];
    if (!v || v === VERSION || running || arRunning || $("#btnStart").disabled) return;
    if (new URLSearchParams(location.search).get("v") === v) { $("#ver").textContent = `v${VERSION} (na serwerze jest już ${v} – odśwież za chwilę)`; return; }   // już próbowałem: nie odświeżaj w kółko
    location.replace("robot.html?v=" + v);
  } catch {}
}
checkVersion(); document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
loadVoice(); startSensors();
loadManifest().then(bindSettings).catch((e) => showErr("manifest: " + e.message));
arSupported().then((ok) => { arOk = ok; $("#btnStartAr").disabled = !ok; $("#btnHandMap").disabled = !ok; $("#btnStartPlay").disabled = !ok; if (!ok) $("#btnStartAr").title = "brak ARCore w tej przeglądarce"; });
