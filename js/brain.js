// Mózg robota: czysta logika bez DOM – rozpoznawanie komend, skan przeszkód z mapy głębi, zachowania.
// Ten sam plik pójdzie później na robota z silnikami; zmienia się tylko to, kto wykonuje ruch.

export const DEFAULTS = {
  camHeight: 0.15,     // m, wysokość kamery nad podłogą
  tiltDeg: 15,         // pochylenie kamery w górę (nadpisywane z czujnika, jeśli auto)
  vfovDeg: 65,         // pionowe pole widzenia kamery w pionie telefonu
  obstacleMaxH: 0.6,   // m, wyżej niż to robotowi nie przeszkadza (blat stołu itp.)
  stopDist: 0.45,      // m, bliżej – nie jedź prosto
  slowDist: 0.9,       // m, bliżej – zwolnij
  rays: 31,            // promieni skanu w poziomym polu widzenia
  personNear: 0.8,     // wysokość ramki osoby (część kadru) = „jestem przy tobie”
  catNear: 0.45,       // wysokość ramki kota = „dogoniłem”
  conf: 0.35,          // próg pewności detekcji
};

export const CLS = { person: 0, cat: 15 };

/* ------------------------- komendy głosowe ------------------------- */

export function normalize(text) {
  return String(text).toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

// Kolejność ma znaczenie: stop zawsze wygrywa, „kot” przed „szukaj”.
const RULES = [
  ["stop", /\b(stop|stoj|zatrzymaj|czekaj|koniec|dosc|starczy|halt)\b/],
  ["chase", /\bkot/],
  ["hide", /(chowaj|schowaj|ukryj|uciekaj)/],
  ["find", /(szukaj|znajdz|gdzie jestem|gdzie jestes)/],
  ["come", /(chodz|do mnie|przyjdz|przyjedz|podjedz|tutaj|\btu\b)/],
  ["turn", /(obroc|odwroc|zawroc|dookola)/],
  ["back", /(do tylu|cofnij|wstecz|tyl\b)/],
  ["left", /\blewo\b/],
  ["right", /\bprawo\b/],
  ["forward", /(prosto|naprzod|do przodu|jedz\b)/],
];

export function parseIntent(text) {
  const n = normalize(text);
  if (!n) return null;
  for (const [intent, re] of RULES) if (re.test(n)) return intent;
  return null;
}

/* ------------------------- skan przeszkód ------------------------- */

// gray: RGBA z biblioteki (colormap "gray", depthViz "metric"); wartość szarości liniowo w [min, max] metrów.
// Zwraca odległość do najbliższej przeszkody (m, w poziomie) dla każdego promienia oraz pomocnicze miary.
export function floorScan(gray, w, h, range, cfg = DEFAULTS, step = 4) {
  const [lo, hi] = range;
  const k = (hi - lo) / 255;
  const th = (cfg.tiltDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const f = h / 2 / Math.tan((cfg.vfovDeg * Math.PI) / 360);
  const cx = w / 2, cy = h / 2;
  const hfov = 2 * Math.atan(w / 2 / f);
  const n = cfg.rays;
  const rays = new Float32Array(n).fill(Infinity);
  const floorFar = new Float32Array(n);        // najdalsza widoczna podłoga w promieniu
  let floorPts = 0, obstPts = 0;
  for (let v = 0; v < h; v += step) {
    for (let u = 0; u < w; u += step) {
      const d = lo + gray[(v * w + u) * 4] * k;   // głębia wzdłuż osi kamery
      if (!(d > 0.05)) continue;
      const X = ((u - cx) / f) * d, Y = ((v - cy) / f) * d;
      const F = d * c + Y * s;                     // do przodu (poziomo)
      const D = -d * s + Y * c;                    // w dół
      if (F <= 0.02) continue;
      const height = cfg.camHeight - D;            // wysokość punktu nad podłogą
      const dist = Math.hypot(X, F);
      const tol = Math.max(0.05, 0.06 * dist);     // błąd głębi rośnie z odległością
      const ang = Math.atan2(X, F);
      let bin = Math.round(((ang / (hfov / 2) + 1) / 2) * (n - 1));
      if (bin < 0) bin = 0; else if (bin >= n) bin = n - 1;
      if (height > tol && height < cfg.obstacleMaxH) {
        obstPts++;
        if (dist < rays[bin]) rays[bin] = dist;
      } else if (Math.abs(height) <= tol) {
        floorPts++;
        if (dist > floorFar[bin]) floorFar[bin] = dist;
      }
    }
  }
  return summarizeScan(rays, floorFar, hfov, floorPts, obstPts);
}

export function summarizeScan(rays, floorFar, hfov, floorPts = 0, obstPts = 0) {
  const n = rays.length;
  const angOf = (i) => ((i / (n - 1)) * 2 - 1) * (hfov / 2);
  const cap = (x) => Math.min(x, 3);
  let front = Infinity, left = 0, right = 0, nl = 0, nr = 0;
  for (let i = 0; i < n; i++) {
    const a = angOf(i);
    if (Math.abs(a) < (15 * Math.PI) / 180) front = Math.min(front, rays[i]);
    if (a < 0) { left += cap(rays[i]); nl++; } else if (a > 0) { right += cap(rays[i]); nr++; }
  }
  // najbardziej wolny kierunek (średnia z 5 sąsiednich promieni)
  let bestI = Math.floor(n / 2), best = -1;
  for (let i = 2; i < n - 2; i++) {
    let sum = 0; for (let j = -2; j <= 2; j++) sum += cap(rays[i + j]);
    if (sum > best) { best = sum; bestI = i; }
  }
  return {
    rays, floorFar, hfov, front,
    leftFree: nl ? left / nl : 0, rightFree: nr ? right / nr : 0,
    freestAngle: angOf(bestI), floorPts, obstPts,
  };
}

/* ------------------------- ruchy ------------------------- */

// l, r = prędkości kół (-1..1); label = polecenie dla człowieka; cue = krótka komenda głosowa.
export const MOVES = {
  stop:         { l: 0,    r: 0,    label: "STOP",            cue: "stop",          arrow: "■" },
  forward:      { l: 0.6,  r: 0.6,  label: "PROSTO",          cue: "prosto",        arrow: "↑" },
  slow:         { l: 0.35, r: 0.35, label: "POWOLI PROSTO",   cue: "powoli",        arrow: "↑" },
  forwardLeft:  { l: 0.3,  r: 0.6,  label: "LEKKO W LEWO",    cue: "lekko w lewo",  arrow: "↖" },
  forwardRight: { l: 0.6,  r: 0.3,  label: "LEKKO W PRAWO",   cue: "lekko w prawo", arrow: "↗" },
  turnLeft:     { l: -0.4, r: 0.4,  label: "OBRÓĆ W LEWO",    cue: "obrót w lewo",  arrow: "↺" },
  turnRight:    { l: 0.4,  r: -0.4, label: "OBRÓĆ W PRAWO",   cue: "obrót w prawo", arrow: "↻" },
  back:         { l: -0.4, r: -0.4, label: "DO TYŁU",         cue: "do tyłu",       arrow: "↓" },
};

export const STATE_NAMES = {
  idle: "czekam", come: "jadę do ciebie", find: "szukam cię", chase: "gonię kota",
  hide: "chowam się", hidden: "schowany", manual: "ruch ręczny",
};

/* ------------------------- zachowania ------------------------- */

const SEEN_MS = 800;        // tyle pamiętamy cel po zniknięciu z kadru
const SEARCH_STEP = 45;     // stopni obrotu na krok szukania
const SEARCH_PAUSE = 900;   // ms postoju, żeby detekcja zdążyła spojrzeć

export class Brain {
  constructor(cfg = {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.state = "idle";
    this.sub = null;
    this.target = null;      // ostatnio widziany cel {cx, h, t}
    this.lastSide = 1;       // -1 lewo, 1 prawo – gdzie cel był ostatnio
    this.t0 = 0;
    this.phaseT = 0;
    this.yawStart = 0;
    this.searched = 0;
    this.lastMove = "stop";
  }

  setConfig(cfg) { Object.assign(this.cfg, cfg); }

  // Komenda z głosu. Zwraca zdanie, które robot powinien powiedzieć.
  command(intent, now, yaw = 0) {
    const go = (state, sub, say) => {
      this.state = state; this.sub = sub; this.t0 = this.phaseT = now; this.yawStart = yaw; this.searched = 0;
      if (state !== "manual") this.target = null;
      return say;
    };
    switch (intent) {
      case "stop": return go("idle", null, "Stoję.");
      case "come": return go("come", "approach", "Już jadę!");
      case "find": return go("find", "search", "Szukam cię!");
      case "chase": return go("chase", "approach", "Gonię kota!");
      case "hide": return go("hide", "turnAway", "Chowam się!");
      case "forward": return go("manual", "forward", "Jadę prosto.");
      case "back": return go("manual", "back", "Cofam.");
      case "left": return go("manual", "left", "W lewo.");
      case "right": return go("manual", "right", "W prawo.");
      case "turn": return go("manual", "turn", "Obracam się.");
      default: return null;
    }
  }

  // inp: { dets: [{cls, cx(-1..1), h(0..1), conf}], scan: wynik floorScan albo null, yaw: stopnie (CCW +) }
  update(inp, now) {
    const out = (move, say = null, done = false) => {
      if (done) { this.state = this.state === "hide" ? "hidden" : "idle"; this.sub = null; }
      this.lastMove = move;
      return { move, say, state: this.state, sub: this.sub };
    };
    const cfg = this.cfg, scan = inp.scan, yaw = inp.yaw || 0;
    const front = scan ? scan.front : Infinity;
    const blocked = front < cfg.stopDist, slowZone = front < cfg.slowDist;
    const turnedDeg = Math.abs(yaw - this.yawStart);
    const freerTurn = () => (scan && scan.rightFree > scan.leftFree ? "turnRight" : "turnLeft");

    // cel dla bieżącego stanu
    const wantCls = this.state === "chase" ? CLS.cat : CLS.person;
    const cand = (inp.dets || []).filter((d) => d.cls === wantCls).sort((a, b) => b.h - a.h)[0];
    if (cand) { this.target = { ...cand, t: now }; this.lastSide = cand.cx < 0 ? -1 : 1; }
    const visible = this.target && now - this.target.t < SEEN_MS ? this.target : null;

    switch (this.state) {
      case "idle":
      case "hidden": {
        if (this.state === "hidden") {
          const p = (inp.dets || []).find((d) => d.cls === CLS.person && d.h > 0.6);
          if (p) { this.state = "idle"; return out("stop", "Znalazłeś mnie!"); }
        }
        return out("stop");
      }

      case "come":
      case "find":
      case "chase": {
        const limit = this.state === "chase" ? 30000 : 60000;
        if (now - this.t0 > limit) {
          return out("stop", this.state === "chase" ? "Kot uciekł." : "Nie mogę cię znaleźć.", true);
        }
        if (visible) {
          this.sub = "approach";
          const near = this.state === "chase" ? cfg.catNear : cfg.personNear;
          if (visible.h >= near) {
            return out("stop", this.state === "chase" ? "Mam cię, kocie!" : "Jestem!", true);
          }
          const err = visible.cx;
          if (Math.abs(err) > 0.35) return out(err < 0 ? "turnLeft" : "turnRight");
          if (blocked) {
            if (visible.h >= near * 0.7) return out("stop", this.state === "chase" ? "Mam cię, kocie!" : "Jestem!", true);
            return out(freerTurn());
          }
          if (Math.abs(err) > 0.12) return out(err < 0 ? "forwardLeft" : "forwardRight");
          return out(slowZone ? "slow" : "forward");
        }
        return this.search(now, yaw, scan, blocked, out);
      }

      case "hide": {
        if (now - this.t0 > 20000) return out("stop", null, true);
        if (this.sub === "turnAway") {
          // odwróć się od człowieka: obracaj, aż minie 120° i nikogo nie widać
          const personSeen = (inp.dets || []).some((d) => d.cls === CLS.person);
          if (turnedDeg < 120 || personSeen) return out(this.lastSide > 0 ? "turnLeft" : "turnRight");
          this.sub = "go"; this.phaseT = now;
        }
        if (this.sub === "go") {
          if (front < 0.35 || now - this.phaseT > 8000) return out("stop", "Schowany…", true);
          if (!scan) return out("slow");
          const a = scan.freestAngle;
          if (blocked) return out(freerTurn());
          if (Math.abs(a) > 0.25) return out(a < 0 ? "forwardLeft" : "forwardRight");
          return out(slowZone ? "slow" : "forward");
        }
        return out("stop");
      }

      case "manual": {
        const el = now - this.phaseT;
        switch (this.sub) {
          case "forward": if (el > 1500 || blocked) return out("stop", blocked ? "Przeszkoda." : null, true); return out(slowZone ? "slow" : "forward");
          case "back": if (el > 1000) return out("stop", null, true); return out("back");
          case "left": if (turnedDeg >= 45 || el > 4000) return out("stop", null, true); return out("turnLeft");
          case "right": if (turnedDeg >= 45 || el > 4000) return out("stop", null, true); return out("turnRight");
          case "turn": if (turnedDeg >= 180 || el > 8000) return out("stop", null, true); return out("turnLeft");
        }
        return out("stop", null, true);
      }
    }
    return out("stop");
  }

  // Szukanie: obrót po 45° z pauzą (żeby wolna detekcja zdążyła), po pełnym obrocie krótki przejazd.
  search(now, yaw, scan, blocked, out) {
    if (this.sub !== "search" && this.sub !== "pause" && this.sub !== "explore") {
      this.sub = "search"; this.phaseT = now; this.yawStart = yaw;
    }
    const dir = this.lastSide < 0 ? "turnLeft" : "turnRight";
    const el = now - this.phaseT;
    if (this.sub === "search") {
      if (Math.abs(yaw - this.yawStart) >= SEARCH_STEP || el > 3000) {
        this.searched += SEARCH_STEP; this.sub = "pause"; this.phaseT = now;
        return out("stop");
      }
      return out(dir);
    }
    if (this.sub === "pause") {
      if (el < SEARCH_PAUSE) return out("stop");
      if (this.searched >= 360) { this.sub = "explore"; this.phaseT = now; this.searched = 0; }
      else { this.sub = "search"; this.phaseT = now; this.yawStart = yaw; return out(dir); }
    }
    if (this.sub === "explore") {
      if (el > 2000 || blocked) {
        this.sub = "search"; this.phaseT = now; this.yawStart = yaw;
        return out(blocked ? (scan && scan.rightFree > scan.leftFree ? "turnRight" : "turnLeft") : "stop");
      }
      return out("slow");
    }
    return out("stop");
  }
}
