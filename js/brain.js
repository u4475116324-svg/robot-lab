// Mózg robota: czysta logika bez DOM – komendy, skan przeszkód z głębi, zachowania, jazda po mapie.
// Ten sam plik pójdzie na robota z silnikami; zmienia się tylko to, kto wykonuje ruch.

export const DEFAULTS = {
  camHeight: 0.15, tiltDeg: 15, vfovDeg: 65, obstacleMaxH: 0.6,
  stopDist: 0.45, slowDist: 0.9, rays: 31,
  personNear: 0.8, catNear: 0.45, conf: 0.35,
  useMind: true,          // pytaj VLM, gdy szukanie / chowanie utknie
  confirmHits: 3,         // tyle wykryć celu w ciągu 1,5 s, zanim robot uzna, że naprawdę go widzi
  personNearDist: 0.7,    // m – „jestem przy tobie” (gdy znamy położenie celu w pokoju)
  catNearDist: 0.45,      // m – „mam cię, kocie”
  hideOpenNear: 0.14,     // chowanie: podłoga do tej części kadru = mebel tuż przed robotem (dojechał)
  hideOpenMax: 0.3,       // chowanie: patrząc w stronę szukającego podłoga kończy się niżej = coś zasłania (schowany)
  mpsFull: 0.6,           // m/s przy pełnej mocy – do zgrubnej odometrii bez mapy
};
export const CLS = { person: 0, cat: 15 };

/* ------------------------- meble do chowania się ------------------------- */
// detekcja YOLO (COCO): numer klasy -> [nazwa, waga kryjówki]
export const FURN_COCO = { 56: ["krzesło", 0.5], 57: ["kanapa", 1], 58: ["roślina", 0.4], 59: ["łóżko", 1], 60: ["stół", 0.8] };
// segmentacja SegFormer (ADE20K): nazwa klasy -> [nazwa po polsku, waga kryjówki]
export const FURN_SEG = {
  bed: ["łóżko", 1], sofa: ["kanapa", 1], armchair: ["fotel", 0.9], curtain: ["zasłona", 0.8], table: ["stół", 0.8], "coffee table": ["stolik", 0.8],
  desk: ["biurko", 0.8], "kitchen island": ["wyspa", 0.7], cabinet: ["szafka", 0.7], wardrobe: ["szafa", 0.7], "chest of drawers": ["komoda", 0.7],
  bookcase: ["regał", 0.6], box: ["pudło", 0.6], ottoman: ["pufa", 0.6], blanket: ["koc", 0.6], door: ["drzwi", 0.5], chair: ["krzesło", 0.5],
  shelf: ["półka", 0.5], counter: ["blat", 0.5], bench: ["ławka", 0.5], "swivel chair": ["krzesło", 0.4], stool: ["stołek", 0.4], plant: ["roślina", 0.4],
  cushion: ["poduszka", 0.4], pillow: ["poduszka", 0.4], basket: ["kosz", 0.4], refrigerator: ["lodówka", 0.3],
};
// Streszczenie mapy klas z segmentacji (lw × lh, wiersze od góry):
//  open – jaka część wysokości kadru (pas środkowy) to ciągła podłoga od dołu: mało = przeszkoda tuż przed robotem,
//  furn – plamy mebli: nazwa, środek w poziomie cx (-1…1), powierzchnia (część kadru), dół plamy bot (0…1), szerokość w.
export function segSummary(cls, lw, lh, labels, floorIds) {
  const cols = [], x0 = Math.floor(lw * 0.35), x1 = Math.max(x0 + 1, Math.ceil(lw * 0.65)), skip = Math.floor(lh * 0.2);
  for (let x = x0; x < x1; x++) {
    let y = lh - 1; while (y >= lh - 1 - skip && !floorIds.has(cls[y * lw + x])) y--;   // dół kadru bywa zasłonięty (obudowa, kabel)
    if (y < lh - 1 - skip) { cols.push(0); continue; }
    let top = y, gap = 0;
    for (; y >= 0; y--) { if (floorIds.has(cls[y * lw + x])) { top = y; gap = 0; } else if (++gap > 2) break; }
    cols.push((lh - top) / lh);
  }
  cols.sort((a, b) => a - b);
  const open = cols[Math.floor(cols.length / 2)] || 0;
  const acc = new Map(), N = lw * lh;
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
    const name = labels[cls[y * lw + x]]; if (!FURN_SEG[name]) continue;
    let a = acc.get(name); if (!a) acc.set(name, (a = { n: 0, sx: 0, maxY: 0, minX: lw, maxX: 0 }));
    a.n++; a.sx += x; if (y > a.maxY) a.maxY = y; if (x < a.minX) a.minX = x; if (x > a.maxX) a.maxX = x;
  }
  const furn = [];
  for (const [name, a] of acc) if (a.n / N >= 0.03) furn.push({ name, pl: FURN_SEG[name][0], cx: +((a.sx / a.n / lw) * 2 - 1).toFixed(2), area: +(a.n / N).toFixed(3), bot: +((a.maxY + 1) / lh).toFixed(2), w: +((a.maxX - a.minX + 1) / lw).toFixed(2) });
  furn.sort((a, b) => b.area - a.area);
  return { open: +open.toFixed(2), furn: furn.slice(0, 5) };
}

/* ------------------------- komendy głosowe ------------------------- */

export function normalize(text) {
  return String(text).toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

// Zwraca { intent, arg } albo null. Kolejność reguł ma znaczenie.
export function parseCommand(text) {
  const n = normalize(text);
  if (!n) return null;
  if (/\b(stop|stoj|zatrzymaj|czekaj|koniec|dosc|starczy|halt)\b/.test(n)) return { intent: "stop" };
  let m = n.match(/\b(?:to jest|tu jest|tutaj jest|zapamietaj(?: to)?(?: jako)?|nazwij to(?: jako)?)\s+(.+)$/);
  if (m) return { intent: "remember", arg: m[1].trim() };
  m = n.match(/\b(?:jedz|idz|pojedz|podjedz|wracaj|wroc|jedziemy|zawiez sie)\s+(?:do|na|w|we)\s+(.+)$/);
  if (m && !/\bkot/.test(m[1]) && !/\b(mnie|nas)\b/.test(m[1])) return { intent: "goto", arg: m[1].trim() };
  // ekran: mordka kota (przed „kot”, bo „tryb kota” to nie gonienie)
  if (/(mordk|minke|minka|buzk|wygas|zgas|wylacz ekran|tryb kota|spij ekran)/.test(n)) return { intent: "face" };
  if (/(pokaz ekran|wlacz ekran|obudz|zapal ekran)/.test(n)) return { intent: "screen" };
  // zabawa i rozmowa (przed „kot”: „dobry kotek”, „zły kot” to nie gonienie)
  if (/(co umiesz|co potrafisz|jakie komendy|\bpomoc\b)/.test(n)) return { intent: "help" };
  if (/(jak sie nazywasz|jak masz na imie|kim jestes|twoje imie)/.test(n)) return { intent: "name" };
  if (/(zatancz|tancz|taniec|potancz)/.test(n)) return { intent: "dance" };
  if (/(zakrec sie|krec sie|zakrec|w kolko|baczek)/.test(n)) return { intent: /\bprawo\b/.test(n) ? "spinRight" : "spin" };
  if (/(sztuczk)/.test(n)) return { intent: "trick" };
  if (/(miau|zamiaucz|pomiaucz)/.test(n)) return { intent: "meow" };
  if (/(mrucz|zamrucz)/.test(n)) return { intent: "purr" };
  if (/(warcz|zawarcz|groznie|zly kot)/.test(n)) return { intent: "growl" };
  if (/(brawo|dobry robot|dobry kotek|dobry kot|grzeczny|super robot|kocham cie|dobra robota|madry)/.test(n)) return { intent: "praise" };
  if (/(nie wolno|zly robot|niegrzeczny|\bfuj\b)/.test(n)) return { intent: "scold" };
  if (/(zart|smiesznego|rozsmiesz)/.test(n)) return { intent: "joke" };
  if (/\b(spij|idz spac|dobranoc|spac)\b/.test(n)) return { intent: "sleep" };
  if (/\b(czesc|hej|siema|dzien dobry|witaj|przywitaj)\b/.test(n)) return { intent: "greet" };
  if (/\bkot/.test(n)) return { intent: "chase" };
  if (/(co widzisz|co tam jest|co jest przed|rozejrzyj|popatrz|opisz)/.test(n)) return { intent: "look" };
  if (/(gdzie jestes|gdzie teraz jestes)/.test(n)) return { intent: "where" };
  if (/(chowaj|schowaj|ukryj|uciekaj)/.test(n)) return { intent: "hide" };
  if (/(szukaj|znajdz)/.test(n)) return { intent: "find" };
  if (/(chodz|do mnie|przyjdz|przyjedz|podjedz|tutaj|\btu\b)/.test(n)) return { intent: "come" };
  if (/(obroc|odwroc|zawroc|dookola)/.test(n)) return { intent: /\bprawo\b/.test(n) ? "right90" : /\blewo\b/.test(n) ? "left90" : "turn" };
  if (/(do tylu|cofnij|wstecz|tyl\b)/.test(n)) return { intent: "back" };
  if (/\blewo\b/.test(n)) return { intent: "left" };
  if (/\bprawo\b/.test(n)) return { intent: "right" };
  if (/(prosto|naprzod|do przodu|jedz\b)/.test(n)) return { intent: "forward" };
  return null;
}
export const parseIntent = (text) => (parseCommand(text) || {}).intent || null;

// Typowe komendy do porównania „na ucho” (gdy rozpoznawanie mowy przekręci słowo: „szukam nie”, „sukaj mnie”…)
const COMMAND_PHRASES = ["stop", "stój", "chodź", "chodź do mnie", "przyjedź", "szukaj mnie", "znajdź mnie", "goń kota", "szukaj kota",
  "chowaj się", "schowaj się", "jedź prosto", "do przodu", "do tyłu", "cofnij się", "w lewo", "w prawo", "obróć się", "obróć się w lewo",
  "obróć się w prawo", "zawróć", "zatańcz", "zakręć się", "kręć się w prawo", "kręć się w lewo", "cześć", "miau", "mrucz", "opowiedz żart",
  "pokaż mordkę", "pokaż ekran", "obudź się", "śpij", "gdzie jesteś", "co widzisz", "dobry robot", "brawo", "nie wolno",
  "jak się nazywasz", "co umiesz", "zrób sztuczkę"];
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) { cur[0] = i; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); [prev, cur] = [cur, prev]; }
  return prev[n];
}
// names – słowa, którymi woła się robota („robik”, „robot”, „kotek”) – pomijane przy porównaniu
export function fuzzyCommand(text, names = []) {
  const skip = new Set(["robot", "robocie", "kotek", "kotku", "kici", ...names.map(normalize)]);
  const words = normalize(text).split(" ").filter((w) => w && !skip.has(w));
  if (!words.length || words.length > 5) return null;
  const t = words.join(" ");
  let best = null;
  for (const ph of COMMAND_PHRASES) {
    const p = normalize(ph), sim = 1 - lev(t, p) / Math.max(t.length, p.length);
    if (!best || sim > best.sim) best = { ph, sim };
  }
  if (!best || best.sim < 0.72) return null;
  const cmd = parseCommand(best.ph);
  return cmd ? { ...cmd, fuzzy: best.ph, sim: +best.sim.toFixed(2) } : null;
}
// komenda z tekstu: najpierw reguły, potem porównanie „na ucho”
export function matchCommand(text, names = []) { return parseCommand(text) || fuzzyCommand(text, names); }

/* ------------------------- skan przeszkód z mapy głębi (tryb kamery) ------------------------- */

// gray: RGBA (colormap "gray", depthViz "metric"); szarość liniowo w [min, max] metrów.
export function floorScan(gray, w, h, range, cfg = DEFAULTS, step = 4) {
  const [lo, hi] = range, k = (hi - lo) / 255;
  const th = (cfg.tiltDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const f = h / 2 / Math.tan((cfg.vfovDeg * Math.PI) / 360), cx = w / 2, cy = h / 2;
  const hfov = 2 * Math.atan(w / 2 / f), n = cfg.rays;
  const rays = new Float32Array(n).fill(Infinity), floorFar = new Float32Array(n);
  let floorPts = 0, obstPts = 0;
  for (let v = 0; v < h; v += step) for (let u = 0; u < w; u += step) {
    const d = lo + gray[(v * w + u) * 4] * k; if (!(d > 0.05)) continue;
    const X = ((u - cx) / f) * d, Y = ((v - cy) / f) * d;
    const F = d * c + Y * s, D = -d * s + Y * c; if (F <= 0.02) continue;
    const height = cfg.camHeight - D, dist = Math.hypot(X, F), tol = Math.max(0.05, 0.06 * dist);
    let bin = Math.round(((Math.atan2(X, F) / (hfov / 2) + 1) / 2) * (n - 1)); bin = Math.max(0, Math.min(n - 1, bin));
    if (height > tol && height < cfg.obstacleMaxH) { obstPts++; if (dist < rays[bin]) rays[bin] = dist; }
    else if (Math.abs(height) <= tol) { floorPts++; if (dist > floorFar[bin]) floorFar[bin] = dist; }
  }
  return summarizeScan(rays, floorFar, hfov, floorPts, obstPts);
}

// Skan z punktów 3D (tryb ARCore): punkty przeszkód w świecie -> promienie względem robota.
export function scanFromPoints(obst, pose, hfov, n = DEFAULTS.rays) {
  const rays = new Float32Array(n).fill(Infinity), floorFar = new Float32Array(n);
  const fx = Math.sin(pose.heading), fz = -Math.cos(pose.heading), rx = -fz, rz = fx;
  for (let i = 0; i < obst.length; i += 2) {
    const dx = obst[i] - pose.x, dz = obst[i + 1] - pose.z;
    const F = dx * fx + dz * fz, X = dx * rx + dz * rz; if (F <= 0.02) continue;
    const a = Math.atan2(X, F); if (Math.abs(a) > hfov / 2) continue;
    const bin = Math.max(0, Math.min(n - 1, Math.round(((a / (hfov / 2) + 1) / 2) * (n - 1))));
    const d = Math.hypot(X, F); if (d < rays[bin]) rays[bin] = d;
  }
  return summarizeScan(rays, floorFar, hfov, 0, obst.length / 2);
}

export function summarizeScan(rays, floorFar, hfov, floorPts = 0, obstPts = 0) {
  const n = rays.length, angOf = (i) => ((i / (n - 1)) * 2 - 1) * (hfov / 2), cap = (x) => Math.min(x, 3);
  let front = Infinity, left = 0, right = 0, nl = 0, nr = 0;
  for (let i = 0; i < n; i++) {
    const a = angOf(i);
    if (Math.abs(a) < (15 * Math.PI) / 180) front = Math.min(front, rays[i]);
    if (a < 0) { left += cap(rays[i]); nl++; } else if (a > 0) { right += cap(rays[i]); nr++; }
  }
  let bestI = Math.floor(n / 2), best = -1;
  for (let i = 2; i < n - 2; i++) { let sum = 0; for (let j = -2; j <= 2; j++) sum += cap(rays[i + j]); if (sum > best) { best = sum; bestI = i; } }
  return { rays, floorFar, hfov, front, leftFree: nl ? left / nl : 0, rightFree: nr ? right / nr : 0, freestAngle: angOf(bestI), floorPts, obstPts };
}

/* ------------------------- ruchy ------------------------- */

export const MOVES = {
  stop:         { l: 0,    r: 0,    label: "STOP",          cue: "stop",          arrow: "■" },
  forward:      { l: 0.6,  r: 0.6,  label: "PROSTO",        cue: "prosto",        arrow: "↑" },
  slow:         { l: 0.35, r: 0.35, label: "POWOLI PROSTO", cue: "powoli",        arrow: "↑" },
  forwardLeft:  { l: 0.3,  r: 0.6,  label: "LEKKO W LEWO",  cue: "lekko w lewo",  arrow: "↖" },
  forwardRight: { l: 0.6,  r: 0.3,  label: "LEKKO W PRAWO", cue: "lekko w prawo", arrow: "↗" },
  turnLeft:     { l: -0.4, r: 0.4,  label: "OBRÓĆ W LEWO",  cue: "obrót w lewo",  arrow: "↺" },
  turnRight:    { l: 0.4,  r: -0.4, label: "OBRÓĆ W PRAWO", cue: "obrót w prawo", arrow: "↻" },
  // wolny obrót: rozglądanie się i celowanie (detekcja ma czas zobaczyć, robot nie „przelatuje” obok celu)
  turnLeftSlow: { l: -0.22, r: 0.22, label: "POWOLI W LEWO", cue: "powoli w lewo", arrow: "↺" },
  turnRightSlow:{ l: 0.22, r: -0.22, label: "POWOLI W PRAWO", cue: "powoli w prawo", arrow: "↻" },
  back:         { l: -0.4, r: -0.4, label: "DO TYŁU",       cue: "do tyłu",       arrow: "↓" },
};
export const STATE_NAMES = {
  idle: "czekam", come: "jadę do ciebie", find: "szukam cię", chase: "gonię kota",
  hide: "chowam się", hidden: "schowany", trick: "sztuczka", manual: "ruch ręczny", goto: "jadę do miejsca",
};

/* ------------------------- zachowania ------------------------- */

// sztuczki: krótkie ruchy w miejscu (ruch, ms); „forward” tylko gdy z przodu wolno
export const TRICKS = {
  dance:  [["turnLeft", 350], ["turnRight", 350], ["turnLeft", 350], ["turnRight", 350], ["back", 300], ["forward", 300], ["turnLeft", 1200], ["stop", 200]],
  spin:   [["turnLeft", 2600], ["stop", 200]],
  spinRight: [["turnRight", 2600], ["stop", 200]],
  wiggle: [["turnLeft", 220], ["turnRight", 440], ["turnLeft", 220], ["stop", 100]],
  greet:  [["turnLeft", 200], ["turnRight", 400], ["turnLeft", 200], ["back", 200], ["forward", 200], ["stop", 100]],
  tilt:   [["turnRight", 180], ["stop", 400], ["turnLeft", 180], ["stop", 100]],
};
// rozglądanie: obrót o 30° (wolno), potem postój 1,2 s – detekcja dostaje kilka ostrych klatek z bezruchu
const wrapDeg = (a) => { a = ((a + 180) % 360 + 360) % 360 - 180; return a; };
const SEEN_MS = 1200, SEARCH_STEP = 30, SEARCH_PAUSE = 1200, MIND_TIMEOUT = 45000;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class Brain {
  constructor(cfg = {}, map = null) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.map = map;            // GridMap albo null (tryb bez mapy)
    this.reset("idle", 0, 0);
    this.lastSide = 1;
  }
  setConfig(cfg) { Object.assign(this.cfg, cfg); }
  setMap(map) { this.map = map; }

  reset(state, now, yaw) {
    this.state = state; this.sub = null; this.t0 = this.phaseT = now; this.yawStart = yaw;
    this.searched = 0; this.target = null; this.hits = []; this.visited = []; this.mindAsked = false; this.mindResult = null;
    this.goal = null; this.path = null; this.planT = -1e9; this.noPath = 0; this.progress = null; this.seg = null; this.pathLeft = null; this.blockedGoto = 0; this.cont = null;
    this.legs = 0; this.mindDir = 0; this.final = null; this.holdT = 0; this.ignoreUntil = 0; this.hz = null;
  }
  // zdarzenia do logu (np. znalezione kryjówki) – aplikacja je odbiera i zapisuje
  drainEvents() { const e = this.events || []; this.events = []; return e; }
  ev(type, data) { (this.events || (this.events = [])).push({ ev: type, ...data }); }

  // Komenda głosowa. Zwraca zdanie robota.
  command(intent, now, yaw = 0) {
    const go = (state, sub, say) => { this.reset(state, now, yaw); this.sub = sub; return say; };
    switch (intent) {
      case "stop": return go("idle", null, "Stoję.");
      case "come": return go("come", null, "Już jadę!");
      case "find": return go("find", null, "Szukam cię!");
      case "chase": return go("chase", null, "Gonię kota!");
      case "hide": return go("hide", "turnAway", "Chowam się!");
      case "forward": return go("manual", "forward", "Jadę prosto.");
      case "back": return go("manual", "back", "Cofam.");
      case "left": return go("manual", "left", "W lewo.");
      case "right": return go("manual", "right", "W prawo.");
      case "turn": return go("manual", "turn", "Obracam się.");
      case "left90": return go("manual", "left90", "Obracam się w lewo.");
      case "right90": return go("manual", "right90", "Obracam się w prawo.");
      case "spinRight": this.startTrick("spinRight", now, yaw); return null;
      case "dance": case "spin": case "wiggle": case "greet": case "tilt": this.startTrick(intent, now, yaw); return null;
      default: return null;
    }
  }

  startTrick(name, now, yaw = 0) { this.reset("trick", now, yaw); this.seq = (TRICKS[name] || TRICKS.wiggle).map((x) => x.slice()); this.seqI = 0; this.seqT = now; }

  // Jazda do miejsca z mapy. opts: { arriveSay, finalState }
  goto(place, now, yaw = 0, opts = {}) {
    this.reset("goto", now, yaw);
    this.goal = { x: place.x, z: place.z, name: place.name };
    this.final = { say: opts.arriveSay || `Jestem: ${place.name}.`, state: opts.finalState || "idle" };
    return opts.startSay || `Jadę: ${place.name}.`;
  }

  // Wynik z VLM: { visible: bool, direction: "left"|"center"|"right"|"none" }
  setMindResult(res) { this.mindResult = res || { visible: false, direction: "none" }; }

  /* inp: { dets, scan, yaw (° CCW), pose? {x, z, heading (rad, + w prawo)} } */
  update(inp, now) {
    let need = null;
    this.detail = null; this.motor = null;
    this.prevOut = this.lastOut || null;
    const out = (move, say = null, done = false) => {
      this.lastOut = { move, motors: this.motor };
      if (!say && this.navSay) { say = this.navSay; } this.navSay = null;
      if (done) { const fs = this.final && this.final.state; this.state = fs || (this.state === "hide" ? "hidden" : "idle"); this.sub = null; this.final = null; }
      return { move, say, state: this.state, sub: this.sub, need, goal: this.goal, path: this.path, detail: this.detail || null, motors: this.motor || null };
    };
    this._need = (n) => (need = n);
    const cfg = this.cfg, scan = inp.scan, yaw = inp.yaw || 0; this.lastYaw = yaw;
    const front = scan ? scan.front : Infinity;
    const ctx = { now, inp, scan, yaw, blocked: front < cfg.stopDist, slowZone: front < cfg.slowDist, out,
      freerTurn: () => (scan && scan.rightFree > scan.leftFree ? "turnRight" : "turnLeft") };

    // cel: ten sam obiekt (numer ze śledzenia), jeśli jest; inaczej największy z właściwej klasy
    const wantCls = this.state === "chase" ? CLS.cat : CLS.person;
    const list = (inp.dets || []).filter((d) => d.cls === wantCls);
    let cand = this.target && this.target.id != null ? list.find((d) => d.id === this.target.id) : null;
    if (!cand) cand = list.sort((a, b) => b.h - a.h)[0];
    // potwierdzenie: pojedyncza pomyłka detekcji (poduszka = kot) nie uruchamia zachowania
    this.hits = (this.hits || []).filter((t) => now - t < 1500);
    const fresh = inp.detsFresh !== false;
    if (cand && fresh) {
      this.hits.push(now);
      if (this.hits.length >= cfg.confirmHits || (this.target && now - this.target.t < SEEN_MS)) {
        // położenie w pokoju (w) – z tej detekcji albo zapamiętane z poprzedniej tego samego celu
        const w = cand.w || (this.target && this.target.w && (cand.id == null || cand.id === this.target.id) ? this.target.w : null);
        // kierunek celu względem świata (°, jak yaw): obrót z chwili zrobienia klatki minus położenie w kadrze
        const bearing = cand.yaw != null && inp.yawOk !== false ?   // kierunek z obrotu tylko przy prawdziwym żyroskopie
          cand.yaw - cand.cx * (cfg.hfovDeg || 51) / 2 : null;
        this.target = { ...cand, w, bearing, t: now }; this.lastSide = cand.cx < 0 ? -1 : 1;
      }
    }
    const visible = this.target && now - this.target.t < SEEN_MS ? this.target : null;
    const tour = !!(this.map && inp.pose);

    switch (this.state) {
      case "idle": case "hidden": {
        if (this.state === "hidden" && (inp.dets || []).some((d) => d.cls === CLS.person && d.h > 0.6)) { this.state = "idle"; return out("stop", "Znalazłeś mnie!"); }
        return out("stop");
      }
      case "come": case "find": case "chase": {
        const limit = (this.state === "chase" ? 30000 : 60000) * (tour ? 6 : 1);
        if (now - this.t0 > limit) return out("stop", this.state === "chase" ? "Kot uciekł." : "Nie mogę cię znaleźć.", true);
        const near = this.state === "chase" ? cfg.catNear : cfg.personNear;
        const nearDist = this.state === "chase" ? cfg.catNearDist : cfg.personNearDist;
        const done = this.state === "chase" ? "Mam cię, kocie!" : "Jestem!";
        const pose = inp.pose;
        // „blisko” z obrazu: ramka wysoka ORAZ jej dół (stopy, łapy) sięga dolnej krawędzi kadru.
        // Sama wysokość ramki myliła: z dołu, z kamerą lekko w górę, stojący człowiek wypełnia kadr już z ok. 1,5 m.
        const isNear = (v, k = 1) => v.h >= near * k && (v.bot == null || v.bot >= (this.state === "chase" ? 0.9 : 0.94) - (1 - k) * 0.3);
        // pierwsze trafienie detekcji podczas szukania: od razu stop i przyjrzyj się (do 1,5 s), zamiast obracać się dalej
        if (!visible && cand && !(this.ignoreUntil > now)) {
          if (!this.holdT) this.holdT = now;
          if (now - this.holdT < 1500) { this.detail = "chyba coś widzę"; return out("stop"); }
          this.ignoreUntil = now + 3000; this.holdT = 0;   // nie potwierdziło się (np. poduszka) – szukamy dalej
        } else if (!cand || visible) this.holdT = 0;
        if (visible && pose && visible.w) {
          // znamy położenie celu w pokoju: kierujemy się według pozycji ARCore (co klatkę), nie tylko według ramki
          this.sub = "approach";
          const r = this.steerTo(visible.w, ctx, 1.0);
          if (r.dist <= nearDist || (visible.dist == null && isNear(visible))) return out("stop", done, true);
          if (ctx.blocked && Math.abs(r.err) < 0.5) return r.dist < nearDist * 1.6 ? out("stop", done, true) : out(ctx.freerTurn());
          return out(r.move);
        }
        if (visible) {
          this.sub = "approach";
          if (isNear(visible)) return out("stop", done, true);
          // błąd kierunku: z zapamiętanego kierunku celu i bieżącego obrotu (żyroskop) – nie przeskakuje celu,
          // bo obrót kończy się, gdy robot faktycznie na niego patrzy, a nie gdy przyjdzie następna detekcja
          const half = (cfg.hfovDeg || 51) / 2;
          const err = visible.bearing != null ? Math.max(-2, Math.min(2, -wrapDeg(visible.bearing - yaw) / half)) : visible.cx;   // + = w prawo
          // cel daleko z boku: wolny obrót w miejscu; inaczej jazda z łagodnym skrętem proporcjonalnym do błędu
          if (Math.abs(err) > 0.5) return out(err < 0 ? "turnLeftSlow" : "turnRightSlow");
          if (ctx.blocked) return isNear(visible, 0.7) ? out("stop", done, true) : out(ctx.freerTurn());
          let v = ctx.slowZone ? 0.3 : 0.5; v *= 1 - Math.min(0.7, Math.abs(err));
          const w = Math.max(-0.18, Math.min(0.18, err * 0.25));
          this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) };
          return out(Math.abs(err) < 0.15 ? (ctx.slowZone ? "slow" : "forward") : err < 0 ? "forwardLeft" : "forwardRight");
        }
        // cel zniknął z kadru: najpierw jedź tam, gdzie go ostatnio widziałeś (do 5 s), potem szukaj
        if (pose && this.target && this.target.w && now - this.target.t < 5000) {
          this.sub = "toLastSeen";
          const r = this.steerTo(this.target.w, ctx, 0.8);
          if (r.dist < 0.4 || (ctx.blocked && Math.abs(r.err) < 0.5)) { this.target.w = null; this.sub = null; return out("stop"); }
          return out(r.move);
        }
        if (this.target && now - this.target.t < 4000 && (this.sub === "approach" || this.sub === "reacquire")) {
          if (this.sub !== "reacquire") { this.sub = "reacquire"; this.phaseT = now; this.yawStart = ctx.yaw; }
          const el = now - this.phaseT;
          if (this.target.bearing != null) {
            // znamy kierunek: obróć się dokładnie tam, gdzie był, i chwilę jedź w tę stronę (czekając na detekcję)
            const e = -wrapDeg(this.target.bearing - yaw);
            if (el < 3000) { this.detail = "gdzie jesteś?"; if (Math.abs(e) > 8) return out(e > 0 ? "turnRightSlow" : "turnLeftSlow"); return out(ctx.blocked ? "stop" : "slow"); }
          } else if (Math.abs(ctx.yaw - this.yawStart) < 40 && el < 2500) { this.detail = "gdzie jesteś?"; return out(this.lastSide < 0 ? "turnLeftSlow" : "turnRightSlow"); }
        }
        if (this.sub === "approach" || this.sub === "toLastSeen" || this.sub === "reacquire") this.sub = null;   // zgubiony cel -> szukamy dalej
        return this.search(ctx, tour);
      }
      case "hide": return tour ? this.hide(ctx, tour) : this.hideLocal(ctx);
      case "goto": {
        if (!tour) return out("stop", "Nie mam mapy – włącz tryb z mapą.", true);
        if (now - this.t0 > 120000) return out("stop", "Nie mogę tam dojechać.", true);
        const r = this.navTo(this.goal, ctx);
        if (r === "arrived") return out("stop", this.final.say, true);
        if (r === "noPath") return out("stop", "Nie znam drogi.", true);
        return out(r);
      }
      case "trick": {
        while (this.seq && this.seqI < this.seq.length && now - this.seqT >= this.seq[this.seqI][1]) { this.seqT += this.seq[this.seqI][1]; this.seqI++; }
        if (!this.seq || this.seqI >= this.seq.length) return out("stop", null, true);
        const m = this.seq[this.seqI][0];
        return out(m === "forward" && ctx.slowZone ? "stop" : m);
      }
      case "manual": {
        const el = now - this.phaseT, turned = Math.abs(yaw - this.yawStart);
        switch (this.sub) {
          case "forward": if (el > 1500 || ctx.blocked) return out("stop", ctx.blocked ? "Przeszkoda." : null, true); return out(ctx.slowZone ? "slow" : "forward");
          case "back": if (el > 1000) return out("stop", null, true); return out("back");
          case "left": if (turned >= 45 || el > 4000) return out("stop", null, true); return out("turnLeft");
          case "right": if (turned >= 45 || el > 4000) return out("stop", null, true); return out("turnRight");
          case "turn": if (turned >= 180 || el > 8000) return out("stop", null, true); return out("turnLeft");
          case "left90": if (turned >= 90 || el > 5000) return out("stop", null, true); return out("turnLeft");
          case "right90": if (turned >= 90 || el > 5000) return out("stop", null, true); return out("turnRight");
        }
        return out("stop", null, true);
      }
    }
    return out("stop");
  }

  /* ---------- rozglądanie się: obrót po 45° z pauzą; zwraca ruch albo "done" po pełnym obrocie ---------- */
  look(ctx) {
    const { now, yaw, out } = ctx;
    if (this.sub !== "look" && this.sub !== "pause") { this.sub = "look"; this.phaseT = now; this.yawStart = yaw; this.searched = 0; }
    const dir = this.lastSide < 0 ? "turnLeftSlow" : "turnRightSlow", el = now - this.phaseT;
    if (this.sub === "look") {
      if (Math.abs(yaw - this.yawStart) >= SEARCH_STEP || el > 4000) { this.searched += SEARCH_STEP; this.sub = "pause"; this.phaseT = now; return out("stop"); }
      return out(dir);
    }
    if (el < SEARCH_PAUSE) return out("stop");
    if (this.searched >= 360) return "done";
    this.sub = "look"; this.phaseT = now; this.yawStart = yaw; return out(dir);
  }

  // pyta VLM (raz na przystanek); zwraca ruch, dopóki czeka, albo wynik
  askMind(ctx, task) {
    const { now, out } = ctx;
    if (this.sub !== "askMind") { this.sub = "askMind"; this.phaseT = now; this.mindResult = null; this._need({ task }); return out("stop", "Hmm… popatrzę uważniej."); }
    if (this.mindResult) { const r = this.mindResult; this.mindResult = null; return { result: r }; }
    if (now - this.phaseT > MIND_TIMEOUT) return { result: { visible: false, direction: "none" } };
    this._need({ task, waiting: true });
    return out("stop");
  }

  /* ---------- szukanie po całym mieszkaniu ---------- */
  search(ctx, tour) {
    const { now, inp, out } = ctx;
    // 1) rozejrzyj się na przystanku
    if (!this.sub || this.sub === "look" || this.sub === "pause") {
      const r = this.look(ctx); if (r !== "done") return r;
      if (tour) this.visited.push({ x: inp.pose.x, z: inp.pose.z });
      this.sub = this.cfg.useMind && !this.mindAsked ? "toMind" : "next";
    }
    // 2) zapytaj VLM, czy widać cel albo gdzie warto szukać
    if (this.sub === "toMind" || this.sub === "askMind") {
      const r = this.askMind(ctx, this.state === "chase" ? "find_cat" : "find_person");
      if (!r.result) return r;
      this.mindAsked = true;
      const d = r.result.direction;
      if (d === "left" || d === "right") { this.lastSide = d === "left" ? -1 : 1; this.sub = "mindTurn"; this.phaseT = now; this.yawStart = ctx.yaw; this.mindDir = d === "left" ? -1 : 1; }
      else if (d === "center" && r.result.visible) { this.sub = "mindGo"; this.phaseT = now; }
      else this.sub = "next";
    }
    if (this.sub === "mindTurn") {
      if (Math.abs(ctx.yaw - this.yawStart) < 35 && now - this.phaseT < 3000) return out(this.mindDir < 0 ? "turnLeft" : "turnRight");
      this.sub = "mindGo"; this.phaseT = now;
    }
    if (this.sub === "mindGo") {        // podjedź kawałek w podpowiedzianą stronę, rozejrzyj się raz, potem dalej
      if (now - this.phaseT < 2500 && !ctx.blocked) return out(ctx.slowZone ? "slow" : "forward");
      this.sub = "lookAfterMind"; this.phaseT = now; this.yawStart = ctx.yaw; this.searched = 0;
      return out("stop");
    }
    if (this.sub === "lookAfterMind" || this.sub === "pauseAfterMind") {
      // krótki rozgląd ±90°; VLM nie bywa pewny (mówił „kot”, a kota nie było), więc bez potwierdzenia YOLO jedziemy dalej
      const el = now - this.phaseT, dir = this.lastSide < 0 ? "turnLeft" : "turnRight";
      if (Math.abs(ctx.yaw - this.yawStart) < 90 && el < 5000) return out(dir);
      this.sub = "next";
    }
    // 3) jedź do następnego miejsca
    if (this.sub === "next") {
      this.mindAsked = false;
      if (!tour) { this.sub = "explore"; this.phaseT = now; }
      else {
        const stop = this.pickStop(inp.pose);
        if (!stop) return out("stop", this.state === "chase" ? "Sprawdziłem wszystko. Kot dobrze się schował." : "Sprawdziłem całe mieszkanie i nie mogę cię znaleźć.", true);
        this.goal = stop; this.path = null; this.planT = -1e9; this.noPath = 0; this.progress = null; this.seg = null; this.pathLeft = null; this.blockedGoto = 0; this.cont = null; this.sub = "travel";
        if (stop.name) return out("stop", `Sprawdzę: ${stop.name}.`);
      }
    }
    if (this.sub === "travel") {
      const r = this.navTo(this.goal, ctx);
      if (r === "arrived" || r === "noPath") { this.visited.push({ x: this.goal.x, z: this.goal.z }); this.goal = null; this.path = null; this.sub = null; return out("stop"); }
      return out(r);
    }
    if (this.sub === "explore") {      // bez mapy: kawałek jazdy w wolną stronę i znowu rozglądanie
      if (now - this.phaseT > 2500 || ctx.blocked) { this.sub = null; return out(ctx.blocked ? ctx.freerTurn() : "stop"); }
      const a = ctx.scan ? ctx.scan.freestAngle : 0;
      return out(Math.abs(a) > 0.25 ? (a < 0 ? "forwardLeft" : "forwardRight") : "slow");
    }
    return out("stop");
  }

  // następny przystanek: niesprawdzone zapamiętane miejsca, potem granica niezbadanego terenu
  pickStop(pose) {
    const far = (p) => this.visited.every((v) => Math.hypot(v.x - p.x, v.z - p.z) > 1.0);
    const places = Object.entries(this.map.places).map(([name, p]) => ({ name, ...p, d: Math.hypot(p.x - pose.x, p.z - pose.z) }))
      .filter((p) => far(p)).sort((a, b) => a.d - b.d);
    for (const p of places) if (this.map.plan(pose, p)) return p;
    for (const f of this.map.frontiers(pose, { avoid: this.visited })) if (this.map.plan(pose, f)) return { x: f.x, z: f.z };
    return null;
  }

  /* ---------- chowanie się ---------- */
  hide(ctx, tour) {
    const { now, inp, yaw, out } = ctx;
    if (now - this.t0 > (tour ? 120000 : 45000)) return out("stop", "Schowany… chyba.", true);
    if (this.sub === "turnAway") {
      const personSeen = (inp.dets || []).some((d) => d.cls === CLS.person);
      if (Math.abs(yaw - this.yawStart) < 120 || personSeen) return out(this.lastSide > 0 ? "turnLeft" : "turnRight");
      if (tour) {
        const spot = this.pickHideSpot(inp.pose);
        if (spot) { this.goal = spot; this.path = null; this.planT = -1e9; this.noPath = 0; this.progress = null; this.seg = null; this.pathLeft = null; this.blockedGoto = 0; this.cont = null; this.sub = "travel";
          return out("stop", spot.name ? `Uciekam: ${spot.name}!` : "Uciekam!"); }
      }
      this.sub = "wander"; this.phaseT = now; this.legs = 0;
    }
    if (this.sub === "travel") {
      const r = this.navTo(this.goal, ctx);
      if (r === "arrived" || r === "noPath") {
        if (this.goal.isHideout) return out("stop", "Schowany…", true);
        this.sub = this.cfg.useMind ? "toMind" : "final"; this.phaseT = now;
      } else return out(r);
    }
    if (this.sub === "wander") {      // bez mapy: kilka odcinków jazdy w wolne strony
      const el = now - this.phaseT;
      if (this.legs >= 4) { this.sub = this.cfg.useMind ? "toMind" : "final"; this.phaseT = now; }
      else if (el > 3000 || ctx.blocked) { this.legs++; this.phaseT = now; this.yawStart = yaw; this.sub = "wanderTurn"; this.mindDir = ctx.freerTurn() === "turnLeft" ? -1 : 1; return out("stop"); }
      else { const a = ctx.scan ? ctx.scan.freestAngle : 0; return out(Math.abs(a) > 0.25 ? (a < 0 ? "forwardLeft" : "forwardRight") : (ctx.slowZone ? "slow" : "forward")); }
    }
    if (this.sub === "wanderTurn") {
      if (Math.abs(yaw - this.yawStart) < 70 && now - this.phaseT < 3000) return out(this.mindDir < 0 ? "turnLeft" : "turnRight");
      this.sub = "wander"; this.phaseT = now;
      return out("stop");
    }
    if (this.sub === "toMind" || this.sub === "askMind") {
      const r = this.askMind(ctx, "hide"); if (!r.result) return r;
      const d = r.result.direction;
      this.mindDir = d === "left" ? -1 : d === "right" ? 1 : 0;
      this.sub = "final"; this.phaseT = now; this.yawStart = yaw;
    }
    if (this.sub === "final") {        // podjedź pod mebel / do przeszkody i zostań
      const el = now - this.phaseT;
      if (this.mindDir && Math.abs(yaw - this.yawStart) < 35 && el < 3000) return out(this.mindDir < 0 ? "turnLeft" : "turnRight");
      if ((ctx.scan && ctx.scan.front < 0.3) || el > 7000) return out("stop", "Schowany…", true);
      const a = ctx.scan ? ctx.scan.freestAngle : 0;
      return out(this.mindDir ? "slow" : Math.abs(a) > 0.25 ? (a < 0 ? "forwardLeft" : "forwardRight") : "slow");
    }
    return out("stop");
  }

  /* ---------- chowanie się bez mapy ----------
     1. odwróć się od szukającego, 2. rozejrzyj się (3 kierunki) i zbierz meble z detekcji i segmentacji,
     3. jedź do najlepszego mebla, 4. obróć się w stronę szukającego i sprawdź, czy coś zasłania widok
     (blisko kończąca się podłoga, nikogo w kadrze); jeśli nie – objedź mebel kawałek i sprawdź znowu. */
  hideLocal(ctx) {
    const { now, inp, yaw, out } = ctx, cfg = this.cfg, half = (cfg.hfovDeg || 51) / 2;
    let hz = this.hz;
    if (!hz) {
      hz = this.hz = { odo: { x: 0, z: 0 }, lastT: now, tries: 0, cands: [], pauseT: 0, seeker: null, seekerDet: false };
      this.setSeeker(inp, yaw); this.sub = "turnAway"; this.phaseT = now;
      this.ev("hide-start", { seeker: { ...hz.seeker }, fromDet: hz.seekerDet });
    }
    // zgrubna odometria: ostatnie polecenie silników × czas, kierunek z żyroskopu
    const dt = Math.min(0.3, (now - hz.lastT) / 1000); hz.lastT = now;
    const m = this.prevOut ? this.prevOut.motors || MOVES[this.prevOut.move] || MOVES.stop : MOVES.stop;
    const p = ((m.l + m.r) / 2) * (cfg.driveScale || 0.5);
    const sp = Math.abs(p) < 0.02 ? 0 : Math.sign(p) * cfg.mpsFull * (0.25 + 0.75 * Math.min(1, Math.abs(p)));
    const yr = (yaw * Math.PI) / 180; hz.odo.x -= Math.sin(yr) * sp * dt; hz.odo.z -= Math.cos(yr) * sp * dt;
    if (now - this.t0 < 3000 && inp.detsFresh !== false) this.setSeeker(inp, yaw, true);   // na starcie poprawiaj, gdzie stoi szukający
    const seekerB = () => this.bearingTo(hz.seeker), away = () => seekerB() + 180;
    const turnTo = (b, tol = 10, fast = false) => {
      const e = -wrapDeg(b - yaw); if (Math.abs(e) <= tol) return null;   // e > 0: cel po prawej
      const big = fast && Math.abs(e) > 45;
      return e > 0 ? (big ? "turnRight" : "turnRightSlow") : (big ? "turnLeft" : "turnLeftSlow");
    };
    const finish = (say) => { this.ev("hide-end", { say, odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], tries: hz.tries }); return out("stop", say, true); };
    if (now - this.t0 > 60000) return finish("Schowany… chyba.");

    if (this.sub === "turnAway") {
      this.detail = "odwracam się";
      const mv = turnTo(away(), 15, true);
      if (mv && now - this.phaseT < 5000) return out(mv);
      this.sub = "scout"; this.phaseT = now; hz.scoutI = 0; hz.scoutBase = away(); hz.pauseT = 0;
    }
    if (this.sub === "scout") {        // rozejrzyj się: prosto (od szukającego), 50° w lewo, 50° w prawo
      const offs = [0, 50, -50];
      this.detail = "szukam kryjówki";
      if (hz.scoutI < offs.length) {
        if (!hz.pauseT) { const mv = turnTo(hz.scoutBase + offs[hz.scoutI], 8); if (mv && now - this.phaseT < 4000) return out(mv); hz.pauseT = now; }
        if (now - hz.pauseT > 300) this.collect(inp, hz.pauseT + 250);
        if (now - hz.pauseT < 1200) return out("stop");
        hz.pauseT = 0; hz.scoutI++; this.phaseT = now; return out("stop");
      }
      const best = this.pickCand(away(), seekerB());
      this.ev("hide-scout", { cands: hz.cands.map((c) => [c.pl, Math.round(c.bearing), +c.score.toFixed(2), c.src]), pick: best ? best.pl : null });
      hz.cands = [];
      if (best) { hz.spot = { ...best, seenT: now, close: false }; this.sub = "go"; this.phaseT = now; return out("stop", `Kryjówka: ${best.pl}!`); }
      this.sub = "explore"; this.phaseT = now; hz.exploreB = away();
      return out("stop");
    }
    if (this.sub === "go") {           // jazda do mebla, kierunek z żyroskopu, poprawiany, gdy mebel znów widać
      const sp2 = hz.spot; this.detail = `jadę: ${sp2.pl}`;
      this.trackSpot(inp, sp2, now);
      const el = now - this.phaseT, seg = inp.seg && inp.segFresh ? inp.seg : null;
      if (seg && seg.open < cfg.hideOpenNear && Math.abs(wrapDeg(sp2.bearing - yaw)) < half) sp2.close = true;
      if (sp2.close || ctx.blocked || el > 18000 || (el > 6000 && now - sp2.seenT > 6000)) {
        // mebel ok. 0,7 m przed robotem (środek); bok objazdu: wolniejsza strona wg skanu
        const r0 = (yaw * Math.PI) / 180;
        hz.F = { x: hz.odo.x - Math.sin(r0) * 0.7, z: hz.odo.z - Math.cos(r0) * 0.7 };
        hz.side = ctx.scan && ctx.scan.rightFree > ctx.scan.leftFree ? -1 : 1;
        const infront = Math.abs(wrapDeg(yaw - away())) < 60;   // mebel leży „od szukającego” = stoję przed nim, na widoku
        this.ev("hide-arrived", { spot: sp2.pl, why: sp2.close ? "blisko" : ctx.blocked ? "przeszkoda" : "czas", odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], F: [+hz.F.x.toFixed(2), +hz.F.z.toFixed(2)], seeker: [hz.seeker.x, hz.seeker.z], infront });
        if (infront) { this.startBehind(1.1); this.phaseT = now; return out("stop", `Chowam się za: ${sp2.pl}!`); }
        this.sub = "check"; this.phaseT = now; hz.pauseT = 0; return out("stop");
      }
      return out(this.driveToward(sp2.bearing, ctx, 0.45));
    }
    if (this.sub === "explore") {      // nie widać mebli: jedź od szukającego, potem sprawdź
      this.detail = "szukam zakamarka";
      if (ctx.blocked || now - this.phaseT > 3500) { this.sub = "check"; this.phaseT = now; hz.pauseT = 0; return out("stop"); }
      return out(this.driveToward(hz.exploreB, ctx, 0.35));
    }
    if (this.sub === "check") {        // obróć się w stronę szukającego i popatrz
      this.detail = "czy mnie widać?";
      if (!hz.pauseT) { const mv = turnTo(seekerB(), 10); if (mv && now - this.phaseT < 5000) return out(mv); hz.pauseT = now; hz.personSeen = 0; }
      const el = now - hz.pauseT, since = hz.pauseT + 200;
      if (el > 300 && inp.detsFresh !== false && (inp.dets || []).some((d) => d.cls === CLS.person && d.h > 0.15 && (d.bot == null || d.bot > 0.7))) hz.personSeen++;   // widać nogi = otwarty widok
      const seg = inp.seg && inp.seg.t >= since ? inp.seg : null;
      if (el < 1000 || (!seg && el < (inp.segOn ? 2500 : 1200))) return out("stop");   // ok. 3 klatki detekcji na człowieka
      const open = seg ? seg.open : null, front = ctx.scan ? ctx.scan.front : Infinity;
      // zasłonięte: podłoga kończy się nisko (mebel/ściana tuż przed robotem); albo trochę dalej, jeśli wcześniej
      // naprawdę widziałem szukającego, a teraz – patrząc tam, gdzie stoi – nie widzę go wcale
      const strong = seg ? open < cfg.hideOpenMax : front < 0.8, weak = seg ? open < cfg.hideOpenMax * 1.5 : front < 1.6;
      const hidden = hz.personSeen === 0 && (strong || (weak && hz.seekerDet));
      this.ev("hide-check", { open, front: Number.isFinite(front) ? +front.toFixed(2) : null, person: hz.personSeen, strong, weak, hidden, try: hz.tries, odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], seekerB: Math.round(seekerB()), yaw: Math.round(yaw) });
      if (hidden) return finish("Schowany…");
      if (++hz.tries > 4) return finish("Schowany… chyba.");
      if (hz.F && hz.tries <= 2) {   // jest mebel: objedź go na drugą stronę (od szukającego); za drugim razem drugim bokiem i dalej
        if (hz.tries === 2) hz.side = -hz.side;
        this.startBehind(hz.tries === 2 ? 1.3 : 1.1); this.phaseT = now; return out("stop", "Hmm, tu mnie widać…");
      }
      // widać mnie: przejedź kawałek w bok i od szukającego (objeżdżanie mebla), co drugi raz rozejrzyj się od nowa
      if (!hz.side) hz.side = ctx.scan && ctx.scan.leftFree > ctx.scan.rightFree ? 1 : -1;   // +1 = w lewo od kierunku „od szukającego”
      if (hz.tries === 3) { hz.F = null; this.sub = "scout"; this.phaseT = now; hz.scoutI = 0; hz.scoutBase = away(); hz.pauseT = 0; return out("stop", "Hmm, tu mnie widać…"); }
      this.sub = "around"; this.phaseT = now; hz.aroundB = away() + hz.side * 55; hz.pauseT = 0;
      return out("stop", "Hmm, tu mnie widać…");
    }
    if (this.sub === "behind") {       // objazd mebla po punktach z odometrii: obok mebla -> za róg -> za mebel
      this.detail = "za mebel";
      const w = hz.wps[hz.wi], el = now - this.phaseT, d = Math.hypot(w.x - hz.odo.x, w.z - hz.odo.z);
      if (!hz.wpT) hz.wpT = 2500 + Math.min(7000, (d / 0.12) * 1000);   // limit czasu wg odległości (gdyby robot jechał wolniej, niż zakładam)
      if (d < 0.15 || el > hz.wpT || (ctx.blocked && el > 500)) {
        hz.wpT = 0;
        hz.wi++; this.phaseT = now;
        if (hz.wi >= hz.wps.length) { this.sub = "check"; hz.pauseT = 0; }
        return out("stop");
      }
      return out(this.driveToward(this.bearingTo(w), ctx, 0.35));
    }
    if (this.sub === "around") {
      this.detail = "objeżdżam";
      const el = now - this.phaseT;
      if (ctx.blocked && el > 300) hz.aroundB += hz.side * 30;   // ściana/mebel: skręcaj dalej w tę samą stronę
      if (el > 2500) { this.sub = "check"; this.phaseT = now; hz.pauseT = 0; return out("stop"); }
      return out(this.driveToward(hz.aroundB, ctx, 0.35));
    }
    return out("stop");
  }
  // punkty objazdu mebla F tak, żeby stanął między robotem a szukającym: obok, za róg, za środek (D m za środkiem mebla)
  startBehind(D) {
    const hz = this.hz, S = hz.seeker, F = hz.F;
    let ux = F.x - S.x, uz = F.z - S.z; const n = Math.hypot(ux, uz) || 1; ux /= n; uz /= n;
    const lx = uz * hz.side, lz = -ux * hz.side;   // bok (side +1 = w lewo patrząc od szukającego)
    hz.wps = [
      { x: F.x + lx * 0.85, z: F.z + lz * 0.85 },
      { x: F.x + ux * D + lx * 0.6, z: F.z + uz * D + lz * 0.6 },
      { x: F.x + ux * D, z: F.z + uz * D },
    ];
    hz.wi = 0; this.sub = "behind";
    this.ev("hide-behind", { side: hz.side, D, wps: hz.wps.map((p) => [+p.x.toFixed(2), +p.z.toFixed(2)]) });
  }
  // gdzie stoi szukający: z największego człowieka w kadrze (kierunek + odległość z wysokości ramki), inaczej ~1,5 m przed robotem
  setSeeker(inp, yaw, onlyDet = false) {
    const hz = this.hz, half = (this.cfg.hfovDeg || 51) / 2;
    const ps = (inp.dets || []).filter((d) => d.cls === CLS.person).sort((a, b) => b.h - a.h)[0];
    let b = yaw, dist = 1.5;
    if (ps) { b = (ps.yaw != null && inp.yawOk !== false ? ps.yaw : yaw) - ps.cx * half; dist = Math.max(0.6, Math.min(5, 1.2 / Math.max(0.1, ps.h))); }
    else if (onlyDet) return;
    const r = (b * Math.PI) / 180;
    hz.seeker = { x: +(hz.odo.x - Math.sin(r) * dist).toFixed(2), z: +(hz.odo.z - Math.cos(r) * dist).toFixed(2) }; hz.seekerDet = !!ps;
  }
  // kierunek (° jak yaw) z bieżącej pozycji odometrii do punktu
  bearingTo(pt) {
    const o = this.hz.odo, dx = pt.x - o.x, dz = pt.z - o.z;
    const b = (Math.atan2(-dx, -dz) * 180) / Math.PI, y = this.lastYaw || 0;
    return y + wrapDeg(b - y);
  }
  // meble widoczne w tej chwili (świeże wyniki) -> kandydaci na kryjówkę; ten sam kierunek (±20°) = ten sam kandydat
  collect(inp, since) {
    const hz = this.hz, half = (this.cfg.hfovDeg || 51) / 2, add = (c) => {
      const o = hz.cands.find((q) => Math.abs(wrapDeg(q.bearing - c.bearing)) < 20);
      if (!o) hz.cands.push(c); else if (c.score > o.score) Object.assign(o, c);
    };
    if (inp.detsFresh !== false) for (const d of inp.dets || []) {
      const f = FURN_COCO[d.cls]; if (!f || d.yaw == null) continue;
      add({ pl: f[0], cls: d.cls, bearing: d.yaw - d.cx * half, score: f[1] * (0.4 + Math.min(1, d.h)), src: "det" });
    }
    if (inp.seg && inp.segFresh && inp.seg.t >= since && inp.seg.yaw != null)
      for (const f of inp.seg.furn || []) add({ pl: f.pl, name: f.name, bearing: inp.seg.yaw - f.cx * half, score: (FURN_SEG[f.name] || ["", 0.4])[1] * (0.4 + Math.min(1, f.area * 2.5)), src: "seg" });
  }
  // najlepszy kandydat: duży, dobry mebel, w stronę „od szukającego”; nic w stronę szukającego (±70°)
  pickCand(awayB, seekB) {
    let best = null, bs = 0.25;
    for (const c of this.hz.cands) {
      if (Math.abs(wrapDeg(c.bearing - seekB)) < 70) continue;
      const sc = c.score * (1 - 0.5 * Math.min(1, Math.abs(wrapDeg(c.bearing - awayB)) / 120));
      if (sc > bs) { bs = sc; best = { ...c, score: sc }; }
    }
    return best;
  }
  // w czasie jazdy: ten sam mebel znów widoczny -> popraw kierunek; jego dół przy dolnej krawędzi kadru -> dojechałem
  trackSpot(inp, s, now) {
    const half = (this.cfg.hfovDeg || 51) / 2, near = (b) => Math.abs(wrapDeg(b - s.bearing)) < 25;
    if (inp.detsFresh !== false) for (const d of inp.dets || []) {
      const f = FURN_COCO[d.cls]; if (!f || d.yaw == null || (s.cls != null && d.cls !== s.cls)) continue;
      const b = d.yaw - d.cx * half; if (!near(b)) continue;
      s.bearing += 0.5 * wrapDeg(b - s.bearing); s.seenT = now; if (d.bot >= 0.97 && d.h >= 0.55) s.close = true;
    }
    if (inp.seg && inp.segFresh && inp.seg.yaw != null) for (const f of inp.seg.furn || []) {
      if (s.name && f.name !== s.name && f.pl !== s.pl) continue;
      const b = inp.seg.yaw - f.cx * half; if (!near(b)) continue;
      s.bearing += 0.5 * wrapDeg(b - s.bearing); s.seenT = now; if (f.bot >= 0.95 && f.area >= 0.35) s.close = true;
    }
  }
  // jazda w kierunku b (° jak yaw): duży błąd – wolny obrót w miejscu, mały – łagodny łuk (dokładne moce kół)
  driveToward(b, ctx, vMax = 0.35) {
    const half = (this.cfg.hfovDeg || 51) / 2, err = Math.max(-2, Math.min(2, -wrapDeg(b - ctx.yaw) / half));
    if (Math.abs(err) > 0.5) return err < 0 ? "turnLeftSlow" : "turnRightSlow";
    if (ctx.blocked) return "stop";
    const v = (ctx.slowZone ? 0.28 : vMax) * (1 - Math.min(0.6, Math.abs(err))), w = Math.max(-0.15, Math.min(0.15, err * 0.25));
    this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) };
    return Math.abs(err) < 0.15 ? "slow" : err < 0 ? "forwardLeft" : "forwardRight";
  }

  // kryjówka: zapamiętana „kryjówka”, inny pokój niż obecny (najdalszy), albo daleki skraj mapy
  pickHideSpot(pose) {
    const hideout = this.map.findPlace("kryjowka");
    if (hideout && this.map.plan(pose, hideout)) return { ...hideout, isHideout: true };
    const here = this.map.nearestPlace(pose.x, pose.z);
    const rooms = Object.entries(this.map.places).map(([name, p]) => ({ name, ...p, d: Math.hypot(p.x - pose.x, p.z - pose.z) }))
      .filter((p) => p.d > 1.5 && (!here || p.name !== here.name || here.dist > 1.5)).sort((a, b) => b.d - a.d);
    for (const p of rooms) if (this.map.plan(pose, p)) return p;
    const fr = this.map.frontiers(pose, { minDist: 2, max: 20 }).sort((a, b) => b.d - a.d);
    for (const f of fr) if (this.map.plan(pose, f)) return { x: f.x, z: f.z };
    return null;
  }

  // przeszkoda przed robotem w odległości f: tymczasowo na mapę (pas ±half), żeby planer ją ominął
  stampAhead(pose, f, half = 0.3) {
    const h = pose.heading, sx = Math.sin(h), sz = -Math.cos(h), px = Math.cos(h), pz = Math.sin(h);
    const put = this.map.addTmpObstacle ? (x, z) => this.map.addTmpObstacle(x, z, 100) : (x, z) => this.map.addObstacle(x, z, 60);
    for (let o = -half; o <= half + 1e-3; o += 0.05) for (const extra of [0, 0.05]) put(pose.x + sx * (f + extra) + px * o, pose.z + sz * (f + extra) + pz * o);
  }

  /* ---------- jazda ciągła: decyzja w każdej klatce, płynne skręcanie po trasie ----------
     ARCore (pozycja) + trasa z mapy + bieżąca głębia (hamowanie) + sprawdzanie drogi w tle (segmentacja/głębia YOLO);
     gdy przez 12 s nie ma postępu – pytamy większy model (VLM), którędy jest wolno. */
  navCont(goal, ctx) {
    const { now, inp } = ctx, pose = inp.pose, cfg = this.cfg;
    const dist = Math.hypot(goal.x - pose.x, goal.z - pose.z);
    if (dist < 0.35) { this.cont = null; return "arrived"; }
    const c = this.cont || (this.cont = { planT: -1e9, checkT: -1e9, stampT: -1e9, best: null, progT: now, stuckN: 0, reqPose: {} });
    // manewr ratunkowy (po radzie modelu albo po zablokowaniu): krótki ruch, potem nowa trasa
    if (c.escape) { if (now < c.escape.until) { this.detail = c.escape.label; return c.escape.move; } c.escape = null; c.planT = -1e9; }
    // czekamy na radę większego modelu
    if (c.askingMind) {
      if (this.mindResult) {
        const d = this.mindResult.direction; this.mindResult = null; c.askingMind = false; c.progT = now; c.best = null;
        const E = { left: ["turnLeft", 1300], right: ["turnRight", 1300], back: ["back", 1200], center: ["slow", 1200] }, e = E[d] || ["back", 1000];
        c.escape = { move: e[0], until: now + e[1], label: "rada umysłu" }; return e[0];
      }
      if (now - c.mindT > MIND_TIMEOUT) { c.askingMind = false; c.escape = { move: "back", until: now + 1000, label: "cofam" }; return "back"; }
      this._need({ task: "stuck", waiting: true }); this.detail = "zastanawiam się"; return "stop";
    }
    if (inp.scan && inp.scan.blind) { this.detail = "nic nie widzę"; return "stop"; }
    // trasa liczona co 1,5 s (albo od razu po przeszkodzie)
    if (now - c.planT > 1500 || !this.path) {
      c.planT = now; const p = this.map.plan(pose, goal);
      if (!p) { if (++this.noPath >= 4) return "noPath"; return "stop"; }
      this.noPath = 0; this.path = p.slice(1);
      let L = 0, a = pose; for (const q of this.path) { L += Math.hypot(q.x - a.x, q.z - a.z); a = q; } this.pathLeft = L;
    }
    // postęp; 12 s bez postępu = utknął -> większy model (albo cofnięcie)
    const togo = this.pathLeft != null ? Math.min(this.pathLeft, dist + 3) : dist;
    if (c.best == null || togo < c.best - 0.15) { c.best = togo; c.progT = now; }
    if (now - c.progT > 12000) {
      c.progT = now; c.best = null;
      if (++c.stuckN > 4) return "noPath";
      if (cfg.useMind) { c.askingMind = true; c.mindT = now; this.mindResult = null; this._need({ task: "stuck" }); this.navSay = "Utknąłem. Zastanowię się…"; return "stop"; }
      c.escape = { move: "back", until: now + 1000, label: "cofam" }; return "back";
    }
    // punkt na trasie ok. 0,5 m przed robotem (pościg za punktem – płynne łuki zamiast „obróć się – jedź”)
    let tgt = this.path.length ? this.path[this.path.length - 1] : goal, acc = 0, prev = pose;
    for (const q of this.path) { const d = Math.hypot(q.x - prev.x, q.z - prev.z); if (acc + d >= 0.5) { const k = (0.5 - acc) / d; tgt = { x: prev.x + (q.x - prev.x) * k, z: prev.z + (q.z - prev.z) * k }; break; } acc += d; prev = q; }
    const err = wrap(Math.atan2(tgt.x - pose.x, -(tgt.z - pose.z)) - pose.heading);
    // przeszkoda tuż przed nami (głębia ARCore, ostrożna pamięć): zapamiętaj, krótki obrót w wolniejszą stronę, nowa trasa
    if (ctx.blocked && Math.abs(err) < 0.9) {
      if (now - c.stampT > 1500) { c.stampT = now; this.blockedN = (this.blockedN || 0) + 1; this.stampAhead(pose, Math.max(0.2, Math.min(inp.scan.front, 1))); }
      c.planT = -1e9; c.escape = { move: ctx.freerTurn(), until: now + 600, label: "omijam" }; return "stop";
    }
    // sprawdzanie drogi w tle (segmentacja + głębia YOLO) co ok. 1,2 s – ogranicza prędkość
    if (cfg.pathCheck && now - c.checkT > 1200 && !this.checkReq) {
      c.checkT = now; const id = (this.checkSeq = (this.checkSeq || 0) + 1); this.checkReq = { id }; c.reqPose[id] = { x: pose.x, z: pose.z, h: pose.heading };
    }
    let v = 0.6;
    const cr = this.checkRes, rp = cr && c.reqPose[cr.id];
    if (rp && Math.abs(wrap(pose.heading - rp.h)) < 0.35) {
      const f = cr.free - Math.hypot(pose.x - rp.x, pose.z - rp.z);   // pomniejszone o drogę od zdjęcia
      if (f < 0.35 && Math.abs(err) < 0.9) {
        if (now - c.stampT > 1500) { c.stampT = now; this.blockedN = (this.blockedN || 0) + 1; this.stampAhead(pose, Math.max(0.2, f)); }
        this.checkRes = null; c.planT = -1e9; return "stop";
      }
      if (f < 0.9) v = Math.min(v, 0.25 + 0.35 * (f - 0.35) / 0.55);
    }
    const front = inp.scan ? inp.scan.front : Infinity;
    if (front < cfg.slowDist) v = Math.min(v, 0.25 + 0.35 * Math.max(0, front - cfg.stopDist) / (cfg.slowDist - cfg.stopDist));
    if (dist < 0.6) v = Math.min(v, 0.35);
    this.detail = `${dist.toFixed(1).replace(".", ",")} m`;
    // duży kąt: obrót w miejscu; mały: łuk (prawe koło wolniej = w prawo)
    if (Math.abs(err) > 0.9) { const t = err > 0 ? "turnRight" : "turnLeft"; this.motor = { l: err > 0 ? 0.45 : -0.45, r: err > 0 ? -0.45 : 0.45 }; return t; }
    const w = Math.max(-0.35, Math.min(0.35, err * 0.6)); v *= 1 - Math.min(0.6, Math.abs(err));
    this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) };
    return Math.abs(err) < 0.15 ? (v < 0.4 ? "slow" : "forward") : err > 0 ? "forwardRight" : "forwardLeft";
  }

  // wynik sprawdzenia drogi przed krokiem (z aplikacji): { id, free (m), why }
  setPathCheck(r) { this.checkRes = r; }

  // kierowanie do punktu w pokoju według pozycji; zwraca ruch, błąd kąta i odległość
  steerTo(w, ctx, slowBelow = 1.0) {
    const pose = ctx.inp.pose, dx = w.x - pose.x, dz = w.z - pose.z, dist = Math.hypot(dx, dz);
    const err = wrap(Math.atan2(dx, -dz) - pose.heading);
    let move;
    if (Math.abs(err) > 1.2) move = err > 0 ? "turnRight" : "turnLeft";
    else if (Math.abs(err) > 0.45) move = err > 0 ? "turnRightSlow" : "turnLeftSlow";
    else if (Math.abs(err) > 0.15) move = err > 0 ? "forwardRight" : "forwardLeft";
    else move = ctx.slowZone || dist < slowBelow ? "slow" : "forward";
    return { move, err, dist };
  }

  /* ---------- jazda do punktu po trasie z mapy: odcinkami ----------
     obróć się w miejscu w stronę następnego punktu trasy -> jedź prosto (do ~1,2 m) -> krótki postój -> sprawdź trasę.
     W trakcie odcinka decyzja się nie zmienia (bez „szarpania”); przerywa go tylko przeszkoda albo duży zjazd z kursu. */
  navTo(goal, ctx) {
    if (this.cfg.navMode === "continuous") return this.navCont(goal, ctx);
    const { now, inp } = ctx, pose = inp.pose;
    const dist = Math.hypot(goal.x - pose.x, goal.z - pose.z);
    if (dist < 0.35) { this.seg = null; return "arrived"; }
    // brak postępu przez 60 s albo kilkanaście przeszkód po drodze = utknął (postęp liczony długością trasy – objazd to też postęp)
    if ((this.blockedGoto || 0) > 12) return "noPath";
    const togo = this.pathLeft != null ? this.pathLeft : dist;
    if (!this.progress || togo < this.progress.best - 0.2) this.progress = { best: togo, t: now };
    else if (now - this.progress.t > 60000) return "noPath";
    const seg = this.seg;
    if (seg && seg.phase === "pause") { if (now - seg.t < 500) return "stop"; this.seg = null; }
    if (!this.seg) {
      // nowy odcinek: trasa liczona tylko tutaj
      const p = this.map.plan(pose, goal);
      if (!p) { if (++this.noPath >= 4) return "noPath"; this.seg = { phase: "pause", t: now }; return "stop"; }
      this.noPath = 0; this.path = p.slice(1);
      { let L = 0, a = pose; for (const q of this.path) { L += Math.hypot(q.x - a.x, q.z - a.z); a = q; } this.pathLeft = L; }
      while (this.path.length > 1 && Math.hypot(this.path[0].x - pose.x, this.path[0].z - pose.z) < 0.3) this.path.shift();
      const tgt = this.path.length ? this.path[0] : goal;
      const d = Math.hypot(tgt.x - pose.x, tgt.z - pose.z);
      this.seg = { phase: "turn", tgt, len: Math.min(d, 1.2), t: now, start: null, stamped: false };
    }
    const s = this.seg, tg = s.tgt;
    const errTo = () => wrap(Math.atan2(tg.x - pose.x, -(tg.z - pose.z)) - pose.heading);
    // głębia nic nie mówi (kamera za blisko mebla, zasłonięta): stoimy, nie jedziemy „na ślepo”
    if (inp.scan && inp.scan.blind) { this.detail = "nic nie widzę"; return "stop"; }
    if (s.phase === "turn") {
      const err = errTo();
      if (Math.abs(err) < 0.12) {
        if (this.cfg.pathCheck) { s.phase = "check"; s.checkId = this.checkSeq = (this.checkSeq || 0) + 1; this.checkReq = { id: s.checkId }; this.checkRes = null; s.t = now; }
        else { s.phase = "drive"; s.start = { x: pose.x, z: pose.z }; }
      }
      else { this.detail = `${Math.round(Math.abs(err) * 57.3)}°`; return err > 0 ? "turnRight" : "turnLeft"; }
    }
    if (s.phase === "check") {
      // stoimy i czekamy na analizę obrazu w kierunku jazdy (segmentacja + głębia): ile jest naprawdę wolnej drogi
      const r = this.checkRes && this.checkRes.id === s.checkId ? this.checkRes : null;
      if (!r && now - s.t < 4000) { this.detail = "sprawdzam drogę"; return "stop"; }
      const free = r ? r.free : 0.6;                       // brak wyniku w 4 s: krótki, ostrożny krok
      if (free < 0.35) {
        // coś stoi tuż przed nami: zapamiętaj (tymczasowo) i policz trasę na nowo
        this.blockedN = (this.blockedN || 0) + 1; this.blockedGoto = (this.blockedGoto || 0) + 1;
        const h = pose.heading, sx = Math.sin(h), sz = -Math.cos(h), px = Math.cos(h), pz = Math.sin(h), f = Math.max(0.2, free);
        const put = this.map.addTmpObstacle ? (x, z) => this.map.addTmpObstacle(x, z, 100) : (x, z) => this.map.addObstacle(x, z, 60);
        for (let o = -0.3; o <= 0.3001; o += 0.05) for (const extra of [0, 0.05]) put(pose.x + sx * (f + extra) + px * o, pose.z + sz * (f + extra) + pz * o);
        this.seg = { phase: "pause", t: now }; return "stop";
      }
      s.len = Math.min(s.len, free - 0.2); s.phase = "drive"; s.start = { x: pose.x, z: pose.z };
    }
    // jazda prosto
    const went = Math.hypot(pose.x - s.start.x, pose.z - s.start.z), left = s.len - went, err = errTo();
    if (ctx.blocked) {
      // przeszkoda, której nie ma na mapie: zapamiętaj ją (raz, tymczasowo) i policz nową trasę
      if (!s.stamped) {
        s.stamped = true; this.blockedN = (this.blockedN || 0) + 1;
        const f = inp.scan && inp.scan.front > 0 ? Math.min(inp.scan.front, 1) : 0.35, h = pose.heading;
        const sx = Math.sin(h), sz = -Math.cos(h), px = Math.cos(h), pz = Math.sin(h);
        const put = this.map.addTmpObstacle ? (x, z) => this.map.addTmpObstacle(x, z, 100) : (x, z) => this.map.addObstacle(x, z, 60);
        for (let o = -0.2; o <= 0.2001; o += 0.05) for (const extra of [0, 0.05]) put(pose.x + sx * (f + extra) + px * o, pose.z + sz * (f + extra) + pz * o);
      }
      this.seg = { phase: "pause", t: now }; return "stop";
    }
    if (left <= 0.05 || (went > 0.25 && Math.abs(err) > 0.5)) { this.seg = { phase: "pause", t: now }; return "stop"; }
    this.detail = `${Math.max(0, left).toFixed(1).replace(".", ",")} m`;
    if (Math.abs(err) > 0.25) return err > 0 ? "forwardRight" : "forwardLeft";   // tylko wyraźny zjazd z kursu
    return ctx.slowZone || left < 0.3 ? "slow" : "forward";
  }
}
