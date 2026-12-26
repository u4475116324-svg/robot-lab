// Mózg robota: czysta logika bez DOM – komendy, skan przeszkód z głębi, zachowania, jazda po mapie.
// Ten sam plik pójdzie na robota z silnikami; zmienia się tylko to, kto wykonuje ruch.

import { StartPlan, planPoints } from "./relocate.js?v=0.16.0";
import { HomeView, isHome } from "./homeview.js?v=0.16.0";
import { HideMap, eyeLineCovered, corridorFront, gapAim } from "./hidemap.js?v=0.16.0";

export const DEFAULTS = {
  camHeight: 0.15, tiltDeg: 15, vfovDeg: 65, obstacleMaxH: 0.6,
  stopDist: 0.45, slowDist: 0.9, rays: 31,
  personNear: 0.8, catNear: 0.45, conf: 0.35,
  useMind: true,          // pytaj VLM, gdy szukanie / chowanie utknie
  confirmHits: 3,         // tyle wykryć celu w ciągu 1,5 s, zanim robot uzna, że naprawdę go widzi
  personNearDist: 0.7,    // m – „jestem przy tobie” (gdy znamy położenie celu w pokoju)
  catNearDist: 0.45,      // m – „mam cię, kocie”
  robotW: 0.17,           // m – szerokość robota (z kołami)
  camFwd: 0,              // m – kamera tyle przed osią kół; robot obraca się wokół osi, nie wokół kamery
  robotH: 0.2,            // m – wysokość robota z telefonem: co wisi wyżej (blat, siedzisko), pod tym przejedzie
  hideStop: 0.22,         // m – przy chowaniu podjeżdża bliżej mebli niż zwykle
  turnLead: 0.08,         // s – o tyle wcześniej puszcza obrót
  under: false,           // czy wjeżdżać pod krzesła i stoły (cienkich nóg kamera prawie nie widzi)
  mpsFull: 0.6,           // m/s przy pełnej mocy – do zgrubnej odometrii bez mapy
};
export const CLS = { person: 0, cat: 15 };

// detekcja YOLO (COCO): numer klasy -> nazwa. Tylko do nazwania kryjówki – o tym, gdzie się da schować, decyduje mapa z głębi.
export const FURN_COCO = { 56: "krzesło", 57: "kanapa", 58: "roślina", 59: "łóżko", 60: "stół", 72: "lodówka" };
/* ------------------------- komendy głosowe ------------------------- */

export function normalize(text) {
  return String(text).toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

// Zwraca { intent, arg } albo null. Kolejność reguł ma znaczenie.
export function parseCommand(text) {
  // „kotek”, „kici kici”, „kot”, „robot” na początku to wołanie, a nie temat („kotek, cześć” to nie „goń kota”)
  const n = normalize(text).replace(/^(?:(?:hej|ej) (?=ki|ko|ro))?(?:(?:kici|kicia|kiciu|kicius|kotek|kotku|koteczku|koteczek|kot|robot|robocie|robocik|robociku)(?: |$))+/, "");
  if (!n) return null;
  if (/^(?:(?:zagrajmy|zabawmy sie|pobawmy sie|bawimy sie) w )?(?:taniec|tanca) stop$/.test(n)) return { intent: "dancestop" };
  if (/\b(stop|stopp|stopuj|stoj|stojj|stan|zatrzymaj|czekaj|poczekaj|przestan|koniec|dosc|starczy|wystarczy|halt|hamuj)\b/.test(n)) return { intent: "stop" };
  // „zapamiętaj, że…” (notatka, treść z oryginalnego tekstu) – nie mylić z „zapamiętaj: kuchnia” (miejsce)
  if (/^zapamietaj(?: (?:ze|sobie|cos|to))*$/.test(n)) return { intent: "note", arg: null };
  { const r = String(text).match(/zapami[eę]taj(?:cie)?(?: sobie)?[,:]? (?:[żz]e(?:by)?) (.+)$/i); if (r) return { intent: "note", arg: r[1].trim() }; }
  if (/^(?:zapomnij|usun) (?:to|ostatni\w*)/.test(n)) return { intent: "forgetnote" };
  { const r = n.match(/\b(?:co (?:pamietasz|zapamietales|mialem pamietac|mielismy pamietac)|przypomnij(?: mi| nam)?|co (?:ci )?(?:mowilem|mowilam|mowilismy))\b(?: co| o| ze)?\s*(.*)$/); if (r) return { intent: "recall", arg: r[1].trim() || null }; }
  if (/(zaprogramuj|programuj|programowani|ukladamy program|strzalki)/.test(n)) return { intent: "program" };
  if (/(nagraj|nagrywa|powtorz po mnie|papug)/.test(n)) return { intent: "record" };
  if (/(odtworz|pusc nagranie|zagraj nagranie)/.test(n)) return { intent: "playrec" };
  if (/\b(?:jedz|idz|pojedz|przejedz|wjedz|jedziemy|znajdz|szukaj)\b.*\b(?:inn\w+|drugi\w*|nastepn\w+|sasiedni\w*|kolejn\w+) (?:pokoj\w*|pomieszczeni\w*)/.test(n) || /\b(?:wyjedz|wyjdz) (?:z|stad)/.test(n) || /\b(?:przejedz|jedz|wyjedz|znajdz)\b.*\bdrzwi/.test(n)) return { intent: "room" };
  if (/\b(?:zwiedz\w*|obejrzyj|poznaj|zmapuj)(?: \w+)? pokoj\b/.test(n)) return { intent: "exploreroom" };
  let m = n.match(/\b(?:to jest|tu jest|tutaj jest|zapamietaj(?: to)?(?: jako)?|nazwij to(?: jako)?)\s+(.+)$/);
  if (m) return { intent: "remember", arg: m[1].trim() };
  m = n.match(/\b(?:jedz|idz|pojedz|podjedz|wracaj|wroc|jedziemy|zawiez sie)\s+(?:do|na|w|we)\s+(.+)$/);
  if (m && !/\bkot/.test(m[1]) && !/\b(mnie|nas)\b/.test(m[1])) return { intent: "goto", arg: m[1].trim() };
  // ekran: mordka kota (przed „kot”, bo „tryb kota” to nie gonienie)
  if (/(mordk|minke|minka|buzk|wygas|zgas|wylacz ekran|tryb kota|spij ekran)/.test(n)) return { intent: "face" };
  if (/(pokaz ekran|wlacz ekran|obudz|zapal ekran)/.test(n)) return { intent: "screen" };
  if (/(bab\w* jag|babajag)/.test(n) && /(tyl|odwroc|odwraca|muzyk)/.test(n)) return { intent: "babajagaback" };
  if (/(bab\w* jag|babajag)/.test(n)) return { intent: "babajaga" };
  if (/(kotek mowi|kotek powiedzial|^mowi$|szymon mowi|simon)/.test(normalize(text))) return { intent: "kotekmowi" };
  if (/(taniec stop|tanca stop|tanczymy|stop taniec|potanczymy)/.test(n)) return { intent: "dancestop" };
  if (/\b(?:zabawk\w*|zabawek)\b/.test(n) && !/\b(?:zostaw|posprzataj)/.test(n)) return { intent: "toys" };
  if (/(jakie|jakies|co|ktore|w co)\b.*\b(zabaw\w*|gry|gier|sie bawic|zagrac)/.test(n) && /(znasz|umiesz|potrafisz|masz)/.test(n)) return { intent: "games" };
  if (/(zabaw|pobaw|bawimy|bawic|zagraj|zagramy|pogramy|chce(?:my)? grac|wylosuj)/.test(n)) return { intent: "play" };
  if (/(co slychac|jak sie masz|jak sie czujesz|jak leci|co robisz|co tam)/.test(n)) return { intent: "howareyou" };
  if (/\b(dziekuje|dzieki|dziekujemy)\b/.test(n)) return { intent: "thanks" };
  if (/(\bpa\b|\bpapa\b|do widzenia|na razie|do zobaczenia)/.test(n)) return { intent: "bye" };
  if (/(lubisz mnie|kochasz mnie|lubisz sie|jestes moim)/.test(n)) return { intent: "likeme" };
  if (/(ile masz lat|kiedy sie urodziles)/.test(n)) return { intent: "age" };
  if (/(ktora (?:jest )?godzina|ktora godzin)/.test(n)) return { intent: "clock" };
  if (/(nakarm|jedzenie|rybk|glodny|smacznego)/.test(n)) return { intent: "feed" };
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
  if (/\b(czesc|hej|siema|dzien dobry|dobry wieczor|czolem|witaj|przywitaj)\b/.test(n)) return { intent: "greet" };
  if (/\bkot/.test(n)) return { intent: "chase" };
  if (/(zwiedz|zwiedzaj|eksploruj|poznaj (?:mieszkanie|dom|pokoj)|obejrzyj (?:mieszkanie|dom)|zrob mape|zmapuj|mapuj|rozejrzyj sie po)/.test(n)) return { intent: "explore" };
  if (/(co widzisz|co tam jest|co jest przed|rozejrzyj|popatrz|opisz)/.test(n)) return { intent: "look" };
  if (/(gdzie jestes|gdzie teraz jestes)/.test(n)) return { intent: "where" };
  if (/(chowaj|schowaj|ukryj|uciekaj)/.test(n)) return { intent: "hide" };
  if (/(szukaj|znajdz)/.test(n)) return { intent: "find" };
  if (/(chodz|za mna|podazaj|do mnie|przyjdz|przyjedz|podjedz|tutaj|\btu\b)/.test(n)) return { intent: "come" };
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
  "jak się nazywasz", "co umiesz", "zrób sztuczkę", "jedź do innego pokoju", "wyjedź z pokoju", "zwiedź pokój", "baba jaga", "zaprogramujmy kotka", "co pamiętasz", "powtórz po mnie", "baba jaga tyłem", "zagrajmy w kotek mówi", "zabawmy się", "w co się bawimy", "jakie znasz zabawy", "taniec stop", "przynieś zabawkę", "co słychać", "dziękuję", "dzień dobry", "która godzina", "nakarm kotka"];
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

// gray: RGBA (colormap "gray", depthViz "metric"); szarość liniowo w [min, max] metrów modelu.
// cfg.tiltDeg: + = kamera patrzy w górę; cfg.depthFit: { a, b } z floorFit (1/głębia modelu = a + b/prawdziwa głębia); bez niego cfg.depthScale.
export function floorScan(gray, w, h, range, cfg = DEFAULTS, step = 4) {
  const hfov = 2 * Math.atan(w / 2 / (h / 2 / Math.tan((cfg.vfovDeg * Math.PI) / 360))), sc = cfg.depthFit ? fitPoints(gray, w, h, range, cfg) : null, pts = sc ? sc.pts : depthPoints(gray, w, h, range, cfg, step);
  return scanPts(pts, sc ? sc.weak : [], hfov, cfg, sc ? 2 : step > 2 ? 3 : 1);
}
// ten sam skan z gotowych punktów (np. połączonych z segmentacją podłogi)
export function scanPts(pts, weak, hfov, cfg = DEFAULTS, minN = 2) {
  const n = cfg.rays, near = Array.from({ length: n }, () => []), rays = new Float32Array(n).fill(Infinity), floorFar = new Float32Array(n);
  let floorPts = 0, obstPts = 0;
  for (let i = 0; i < pts.length; i += 3) {
    const X = pts[i], F = pts[i + 1], height = pts[i + 2], dist = Math.hypot(X, F), tol = Math.max(0.05, 0.07 * dist);
    const bin = Math.max(0, Math.min(n - 1, Math.round(((Math.atan2(X, F) / (hfov / 2) + 1) / 2) * (n - 1))));
    if (height > tol && height < cfg.obstacleMaxH) { obstPts++; near[bin].push(dist); }
    else if (Math.abs(height) <= tol) { floorPts++; if (dist > floorFar[bin]) floorFar[bin] = dist; }
  }
  for (let b = 0; b < n; b++) if (near[b].length >= minN) rays[b] = near[b].sort((p, q) => p - q)[minN - 1];   // pojedynczy zły piksel to nie przeszkoda
  return { ...summarizeScan(rays, floorFar, hfov, floorPts, obstPts), pts, weak };
}

/* Model głębi z kamery 20 cm nad podłogą dobrze widzi, co jest bliżej, a co dalej, ale ściska odległości: podłoga 0,5 m przed robotem
   wychodzi mu na 2–3 m, a ściana 4 m dalej – na 3–6 m. Zmierzone na obrazach o znanej głębi: 1/model = a + b/prawda, z a i b innymi w każdej
   klatce. Podłoga daje oba: wysokość i pochylenie kamery mówią, jak daleko jest w każdym wierszu obrazu. */
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
function depthGrid(gray, w, h, range, cfg) {   // siatka 64 wierszy: D = 1/głębia modelu, G = 1/głębia podłogi w tym wierszu
  const [lo, hi] = range, k = (hi - lo) / 255, gh = 64, gw = Math.round((gh * w) / h), th = (cfg.tiltDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th), f = gh / 2 / Math.tan((cfg.vfovDeg * Math.PI) / 360);
  const D = new Float32Array(gw * gh), G = new Float32Array(gh), S = Math.min(3, Math.max(1, Math.floor(h / gh)));
  for (let v = 0; v < gh; v++) for (let u = 0; u < gw; u++) { let a = 0; for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) a += gray[(Math.floor(((v + (i + 0.5) / S) * h) / gh) * w + Math.floor(((u + (j + 0.5) / S) * w) / gw)) * 4]; D[v * gw + u] = 1 / Math.max(0.05, lo + (a / S / S) * k); }
  for (let v = 0; v < gh; v++) G[v] = (((v + 0.5 - gh / 2) / f) * c - s) / cfg.camHeight;
  return { D, G, gw, gh, f, c, s, dG: c / (f * cfg.camHeight) };
}
// Prosta podłogi w 1/głębi: kandydaci z odcinków kolumn, wygrywa ta, na której od dołu kadru leży najwięcej pikseli. null = podłogi nie widać.
export function floorFit(gray, w, h, range, cfg = DEFAULTS) {
  const { D, G, gw, gh, dG } = depthGrid(gray, w, h, range, cfg), G0 = G[gh - 1]; let top = gh - 1; while (top > 0 && G[top - 1] > 0.45) top--;   // podłoga do ok. 2,2 m
  const n = gh - top; if (n < 6) return null;
  const ok = (a, b) => b > 0 && (b * G0) / (a + b * G0) >= 0.12 && a > -0.1 * (a + b * G0);
  const score = (a, b, keep) => {
    let sc = 0, cols = 0; const tol = 1.6 * dG * b + 0.004 * (a + b * G0);
    for (let u = 0; u < gw; u++) {
      let r = 0, miss = 0, last = gh;
      for (let v = gh - 1; v >= top; v--) { const e = D[v * gw + u] - a - b * G[v]; if (Math.abs(e) < tol) { r++; last = v; } else { if (e < -2 * tol) sc -= 0.5; if (++miss > 2) break; } }
      if (r >= 5) { sc += r; cols++; if (keep) for (let v = gh - 1; v >= last; v--) if (Math.abs(D[v * gw + u] - a - b * G[v]) < tol) keep.push(G[v], D[v * gw + u]); }
    }
    return [sc, cols];
  };
  let best = null;
  for (let u = 0; u < gw; u += 2) for (const L of [5, 8, 12, 18]) for (const o of [0, 2, 4]) {
    const v0 = gh - 1 - o, v1 = v0 - L; if (v1 < top) continue; const b = (D[v0 * gw + u] - D[v1 * gw + u]) / (G[v0] - G[v1]), a = D[v0 * gw + u] - b * G[v0]; if (!ok(a, b)) continue;
    const [sc, cols] = score(a, b); if (cols >= gw * 0.14 && (!best || sc > best.sc)) best = { a, b, sc, cols };
  }
  for (let it = 0; best && it < 3; it++) {   // poprawka najmniejszymi kwadratami
    const K = []; score(best.a, best.b, K); let x = 0, y = 0, xx = 0, xy = 0; for (let i = 0; i < K.length; i += 2) { x += K[i]; y += K[i + 1]; xx += K[i] * K[i]; xy += K[i] * K[i + 1]; }
    const N = K.length / 2, b = (N * xy - x * y) / (N * xx - x * x), a = (y - b * x) / N; if (!ok(a, b)) break; const [sc, cols] = score(a, b); if (sc < best.sc * 0.9) break; best = { a, b, sc, cols };
  }
  return best && { a: best.a, b: best.b, cols: best.cols / gw };
}
// Punkty 3D z klatki, gdy znamy prostą podłogi. Rzecz stojąca na podłodze dostaje odległość z miejsca, w którym podłoga się urywa (geometria,
// nie model); to, co wyżej w tej samej kolumnie i tak samo daleko, stoi razem z nią. Reszta: odwrócony wzór 1/model = a + b/prawda.
const FAR_INV = 0.36, FREE_INV = 0.62;   // 1/2,8 m: dalej jeden wiersz obrazu to już pół metra błędu; 1/1,6 m dla rzeczy, których styku z podłogą nie widać
function fitPoints(gray, w, h, range, cfg) {
  const { D, G, gw, gh, f, c, s, dG } = depthGrid(gray, w, h, range, cfg), { a, b } = cfg.depthFit, b1 = b * dG, G0 = G[gh - 1], raw = (u, v) => (D[v * gw + u] - a - b * G[v]) / b1;
  const o0 = Array.from({ length: gw }, (_, u) => med([1, 2, 3, 4, 5].map((k) => raw(u, gh - k)))), I = new Float32Array(gw * gh), kind = new Uint8Array(gw * gh);   // I: 1/głębia; kind: 1 podłoga, 2 stoi na podłodze, 3 reszta
  for (let u = 0; u < gw; u++) {
    const off = Math.max(-2.5, Math.min(1.5, med(o0.slice(Math.max(0, u - 5), u + 6)))), d = (v) => D[v * gw + u], row = (v) => raw(u, v) - off, slope = (v, L) => (d(v) - d(v - L)) / L / b1;   // slope: 1 = biegnie jak podłoga, 0 = pionowa ściana, <0 = coś bliżej
    const inv = (v) => G[v] + row(v) * dG; let hit = -1;
    for (let v = gh - 1; v > 8 && G[v] > 0.3; v--) { const e = row(v); if ((e > 1.5 * (G[v] < 0.8 ? 1.6 : 1) && slope(v, 4) < 0.45 && row(v - 1) > e - 0.3) || (G[v] > 0.45 && slope(v, 7) < 0.22 && slope(v, 3) < 0.32)) { hit = v; break; } }
    let v0 = gh, g = 0;   // v0: pierwszy wiersz (od dołu) rzeczy stojącej w kolumnie; stoi już na dole kadru = bliżej niż widać podłogę, więc „stop”
    if (hit >= 0) {
      let v = hit; while (v < gh - 1 && slope(v + 1, 4) < 0.6 && row(v + 1) > 0.3) v++;   // cofnij się do wiersza, w którym podłoga przestała biec
      const e = row(v); g = v >= gh - 1 ? Math.max(G0 > 1.6 ? 2.9 : G0 * 1.1, Math.min(G0 * 2.2, G0 + e * dG)) : Math.max(G[v] - dG, Math.min(G[v] - 0.3 * dG, (inv(v - 2) + inv(v - 3) + inv(v - 4)) / 3));   // styk: tam, gdzie prosta podłogi przecina poziom ściany (dokładniej niż jeden wiersz)
      if (v < gh - 1 && row(v - 2) > 6) g = Math.max(g, inv(v - 2) * 0.95);   // skok: dolna krawędź wisi nad podłogą (niskie łóżko), stoi bliżej niż podłoga pod nią
      v0 = v;
    }
    for (let v = gh - 1; v >= 0; v--) {
      const i = v * gw + u;
      if (v > v0 || (v0 === gh && G[v] > 0.3)) { I[i] = G[v]; kind[i] = 1; continue; }
      if (v0 < gh) { const x = inv(v), j = i + gw; if (v === v0 || (kind[j] === 2 && Math.abs(D[i] - D[j]) < 2.2 * b1 && x > g * 0.45)) { I[i] = g; kind[i] = 2; continue; } }
      I[i] = inv(v); kind[i] = 3;
    }
  }
  // blat i siedzisko między nogami: ta sama rzecz co w sąsiedniej kolumnie, więc ta sama odległość
  for (let v = 0; v < gh; v++) for (const dir of [1, -1]) { let last = 0, dd = 0, n = 0; for (let k = 0; k < gw; k++) { const i = v * gw + (dir > 0 ? k : gw - 1 - k); if (kind[i] === 2) { last = I[i]; dd = D[i]; n = 0; continue; } if (last && kind[i] >= 3 && ++n <= 16 && Math.abs(D[i] / dd - 1) < 0.05) { I[i] = Math.max(I[i], last); kind[i] = 4; dd = D[i]; } else last = 0; } }
  // weak: rzeczy bez widocznego styku z podłogą dalej niż 1,6 m (np. blat stołu, którego nóg jeszcze nie widać) – tylko „lepiej tu nie jechać”
  const out = new Float32Array(gw * gh * 3), weak = []; let n = 0;
  for (let v = 0; v < gh; v++) for (let u = 0; u < gw; u++) {
    const i = v * gw + u, z = 1 / I[i]; if (!(I[i] > (kind[i] === 1 ? 0.3 : FAR_INV) && I[i] < 12)) continue;
    if (kind[i] === 3 && u && u < gw - 1 && Math.min(I[i - 1], I[i + 1]) * 1.1 < I[i] && I[i] * 1.1 < Math.max(I[i - 1], I[i + 1])) continue;   // rozmyta krawędź
    const Y = (v + 0.5 - gh / 2) / f, F = z * (c + Y * s); if (F <= 0.02) continue;
    if (kind[i] === 3 && I[i] < FREE_INV) { const h = cfg.camHeight + z * (s - Y * c); if (h > cfg.obstacleMaxH && h < 1.1) weak.push(((u + 0.5 - gw / 2) / f) * z, F); continue; }
    out[n++] = ((u + 0.5 - gw / 2) / f) * z; out[n++] = F; out[n++] = kind[i] === 1 ? 0 : cfg.camHeight + z * (s - Y * c);
  }
  const pts = out.subarray(0, n); pts.minF = 1 / G0;   // najbliższa podłoga w kadrze: rzecz „bliżej niż minF” zasłania dół obrazu i jej odległości nie da się zmierzyć
  return { pts, weak };
}

// Mapa głębi -> punkty względem robota: trójki (w prawo, w przód, wysokość nad podłogą) w metrach.
export function depthPoints(gray, w, h, range, cfg = DEFAULTS, step = 4) {
  const [lo, hi] = range, k = (hi - lo) / 255, sc = cfg.depthScale || 1, th = (cfg.tiltDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const f = h / 2 / Math.tan((cfg.vfovDeg * Math.PI) / 360), cx = w / 2, cy = h / 2, out = new Float32Array(Math.ceil(h / step) * Math.ceil(w / step) * 3);
  let n = 0;
  for (let v = 0; v < h; v += step) for (let u = 0; u < w; u += step) {
    const d = (lo + gray[(v * w + u) * 4] * k) * sc; if (!(d > 0.05)) continue;
    if (u >= step && u + step < w) {   // rozmyta krawędź: punkt „w powietrzu” między bliższą a dalszą rzeczą – pomiń
      const a = (lo + gray[(v * w + u - step) * 4] * k) * sc, b = (lo + gray[(v * w + u + step) * 4] * k) * sc; if (Math.min(a, b) * 1.1 < d && d * 1.1 < Math.max(a, b)) continue;
    }
    const Y = ((v + 0.5 - cy) / f) * d, F = d * c + Y * s; if (F <= 0.02) continue;
    out[n++] = ((u + 0.5 - cx) / f) * d; out[n++] = F; out[n++] = cfg.camHeight + d * s - Y * c;
  }
  return out.subarray(0, n);
}

// Każda klatka dostaje własne a, b; bez podłogi w kadrze – pożyczone z klatki sprzed chwili w podobnym kierunku.
// sure = false: zgadywane (ostatnie znane albo typowe), taka klatka nie rysuje mapy.
export class FitTracker {
  constructor(prior = { a: 0.15, b: 0.16 }) { this.prior = prior; this.near = null; }
  next(x, yaw, t) {
    if (x) { this.near = { a: x.a, b: x.b, yaw, t }; return { fit: x, sure: true }; }
    const n = this.near; return n && t - n.t < 1500 && Math.abs(yaw - n.yaw) < 12 ? { fit: n, sure: true } : { fit: n || this.prior, sure: false };
  }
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
export const STATE_NAMES = { follow: "idę za Tobą", turnTo: "obracam się", sway: "tańczę", program: "wykonuję program",
  idle: "czekam", come: "jadę do ciebie", find: "szukam cię", chase: "gonię kota",
  hide: "chowam się", hidden: "schowany", trick: "sztuczka", manual: "ruch ręczny", goto: "jadę do miejsca", explore: "zwiedzam",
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
// Odległość do człowieka z ramki i pochylenia kamery: stopy na podłodze, a gdy ucięte dołem kadru – czubek głowy (~1,7 m).
export function personDist(d, cfg) {
  if (d.gd) return Math.max(0.3, Math.min(6, d.gd));   // policzone dokładnie z widoku ARCore
  const t = Math.tan(((cfg.vfovDeg || 65) * Math.PI) / 360), tilt = ((cfg.tiltDeg || 0) * Math.PI) / 180, elev = (y) => tilt - Math.atan((2 * y - 1) * t);   // y: 0 góra … 1 dół kadru
  if (d.bot != null && d.bot < 0.96) { const e = -elev(d.bot); if (e > 0.035) return Math.max(0.5, Math.min(4, cfg.camHeight / Math.tan(e))); }
  const top = d.bot != null ? d.bot - d.h : 1 - d.h, eb = -elev(1), cut = d.bot != null && eb > 0.035 ? Math.max(0.35, cfg.camHeight / Math.tan(eb)) : 9;   // stopy pod dolną krawędzią: bliżej niż podłoga na dole kadru
  if (top > 0.02) { const e = elev(top); if (e > 0.17) return Math.max(0.35, Math.min(4, cut, (1.7 - cfg.camHeight) / Math.tan(e))); }
  return Math.min(cut, top <= 0.02 ? 0.9 : 1.5);
}
const wrapDeg = (a) => { a = ((a + 180) % 360 + 360) % 360 - 180; return a; };
const cfgF = (c) => c.camFwd || 0;
const SEEN_MS = 1200, SEARCH_STEP = 38, SEARCH_PAUSE = 1200, MIND_TIMEOUT = 45000;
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
    if (state !== "come") this.follow = null; this.followN = 0;
    this.state = state; this.sub = null; this.t0 = this.phaseT = now; this.yawStart = yaw;
    this.searched = 0; this.target = null; this.hits = []; this.visited = []; this.mindAsked = false; this.mindResult = null;
    this.goal = null; this.path = null; this.planT = -1e9; this.noPath = 0; this.progress = null; this.seg = null; this.pathLeft = null; this.blockedGoto = 0; this.cont = null;
    this.room = null; this.av = null; this.hc = null; this.legs = 0; this.mindDir = 0; this.final = null; this.holdT = 0; this.ignoreUntil = 0; this.hz = null; this.local = null; this.spin = false; this.poseFix = null; this.hiddenAt = 0; this.rehides = 0; this.farN = 0; this.un = null; this.stalls = []; this.rounds = 0; this.lookN = 0;
  }
  // zdarzenia do logu (np. znalezione kryjówki) – aplikacja je odbiera i zapisuje
  drainEvents() { const e = this.events || []; this.events = []; return e; }
  ev(type, data) { (this.events || (this.events = [])).push({ ev: type, ...data }); }

  // Komenda głosowa. Zwraca zdanie robota.
  command(intent, now, yaw = 0) {
    const go = (state, sub, say) => { this.reset(state, now, yaw); this.sub = sub; return say; };
    switch (intent) {
      case "stop": return go("idle", null, "Stoję.");
      case "come": this.follow = now; return go("come", null, "Już jadę!");   // follow: po dojechaniu idzie dalej za człowiekiem, aż usłyszy „stop”
      case "find": return go("find", null, "Szukam cię!");
      case "chase": return go("chase", null, "Gonię kota!");
      case "hide": return go("hide", "turnAway", "Chowam się!");
      case "explore": return go("explore", null, "Idę zwiedzać!");
      case "exploreroom": { const r = go("explore", null, "Obejrzę ten pokój."); this.room = "stay"; return r; }   // bez wyjeżdżania przez drzwi
      case "room": { const r = go("explore", null, "Szukam przejścia do innego pokoju."); this.room = "other"; return r; }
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

  // obróć się w miejscu o deg stopni (+ = w lewo); tylko z Pico, bez jazdy
  turnBy(deg, now, yaw = 0, ms = 2600) { this.reset("turnTo", now, yaw); this.turnB = yaw + deg; this.turnMs = ms; }
  // kołysanie w miejscu wokół kierunku home (°), żeby przód został zwrócony do ludzi
  startSway(home, now, yaw = 0) { this.reset("sway", now, yaw); this.turnB = home; }
  // program ze strzałek: steps z program.js; robot jedzie dokładnie tak, jak ułożono, i niczego sam nie omija
  startProgram(steps, now, yaw = 0) { this.reset("program", now, yaw); this.local = true; this.pg = { steps: [...steps], i: 0, on: -1, head: yaw, t: now, turnEnd: now, from: null, fail: null, done: false }; }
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
    this.detail = null; this.motor = null; this.pulse = 0; this.hold = false;
    this.prevOut = this.lastOut || null;
    const out = (move, say = null, done = false) => {
      // ostatnia bramka, wspólna dla wszystkich zachowań: w człowieka, który stoi tuż przed robotem, nigdy nie jedzie
      if (!done && (this.motor ? this.motor.l + this.motor.r > 0.05 : /^(forward|slow)/.test(move)) && this.personAhead(inp)) { move = "stop"; this.motor = null; this.pulse = 0; this.detail = "ktoś stoi mi na drodze"; if (this.state !== "idle" && !(now - this.sorryT < 15000)) { this.sorryT = now; say = say || "Stoisz mi na drodze."; } }
      if (this.turn && !this.motor && (move === "forwardLeft" || move === "forwardRight")) { const w = move === "forwardRight" ? 0.1 : -0.1; this.motor = { l: 0.42 + w, r: 0.42 - w }; }   // z tabeli ruchów taki „lekki skręt” kręcił robotem o 70–100° na sekundę
      this.lastOut = { move, motors: this.motor };
      if (!say && this.navSay) { say = this.navSay; } this.navSay = null;
      if (done && this.state === "come" && this.follow != null && say === "Jestem!") {   // dojechał: czeka przy człowieku i rusza, gdy ten odejdzie
        if (this.followN++) say = null; this.state = "follow"; this.sub = "wait"; this.awayT = this.lostT = 0; done = false;
      }
      if (done) { const fs = this.final && this.final.state; this.state = fs || (this.state === "hide" ? "hidden" : "idle"); this.sub = null; this.final = null; }
      return { move, say, pulse: this.pulse, hold: this.hold, state: this.state, sub: this.sub, need, goal: this.goal, path: this.path, detail: this.detail || null, motors: this.motor || null };
    };
    this._need = (n) => (need = n);
    if (this.turn && !inp.stalled && inp.yawOk !== false && this.turnJam(inp, now)) inp = { ...inp, stalled: "turn" };
    if (this.hushT > now && this.state !== "idle" && this.state !== "hidden") { this.detail = "nasłuchuję"; return out("stop"); }   // ktoś coś powiedział: silniki cicho, żeby dało się usłyszeć „stop”
    // prędkość obrotu i kąt, na którym robot naprawdę stanie (silniki i opóźnienie: w logu przestrzeliwał o 8–17°)
    { const y = inp.yaw || 0, p = this.yawP; if (p && now > p.t && now - p.t < 400) { const r = (y - p.y) / ((now - p.t) / 1000); this.yawRate = 0.5 * (this.yawRate || 0) + 0.5 * Math.max(-300, Math.min(300, r)); } else this.yawRate = 0; this.yawP = { y, t: now }; }
    // kierunek, w którym robot stanie, gdy teraz puści silniki; decyzje o skręcaniu liczą się od niego (this.turn: model z opóźnieniem, gdy jest Pico)
    const T = this.turn; if (T) T.observe(now, inp.yaw || 0);
    const lead = T ? T.lead(now) : (this.cfg.turnLead || 0) * (this.yawRate || 0), yawLead = (inp.yaw || 0) + lead; this.yawLead = yawLead; this.now = now;
    this.poseLead = inp.pose ? (T ? { ...inp.pose, heading: inp.pose.heading - (lead * Math.PI) / 180 } : inp.pose) : null;
    const cfg = this.cfg, scan = inp.scan, yaw = inp.yaw || 0; this.lastYaw = yaw;
    const front = scan ? scan.front : Infinity;
    const ctx = { now, inp, scan, yaw, blocked: front < cfg.stopDist, slowZone: front < cfg.slowDist || !!(scan && scan.unsure), out,   // unsure: nic nie mierzy odległości – jedź powoli
     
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
    // Na silnikach i z modelem głębi robot jedzie według mapy z głębi, tak samo jak bez AR (mapa zasłon, omijanie, zwiedzanie). Mapa pokojów z ARCore
    // zostaje do „jedź do kuchni”, a przy szukaniu – gdy zna kilka nazwanych miejsc, które warto sprawdzić.
    if (this.local == null && (tour || !this.map)) this.local = !this.map || (!!cfg.localNav && !(this.state === "hide" && this.map.findPlace("kryjowka")) && !(/find|chase/.test(this.state) && Object.keys(this.map.places).length > 1));
    const loc = !!this.local, hideL = this.state === "hide" && loc;
    if (this.state !== "idle" && this.state !== "hidden" && !hideL) { const r = this.unstick(ctx, visible); if (r) return r; }
    switch (this.state) {
      case "idle": case "hidden": {
        if (this.state === "hidden") {
          const d = (inp.dets || []).filter((q) => q.cls === CLS.person && q.h > 0.15).sort((a, b) => b.h - a.h)[0];
          if (d && (d.h > 0.6 || personDist(d, cfg) < 1.3)) { this.state = "idle"; return out("stop", "Znalazłeś mnie!"); }
          // widzi człowieka z daleka, czyli jego też widać: zaraz po schowaniu poszukaj lepszego miejsca (najwyżej 2 razy)
          if (d && inp.detsFresh !== false && this.hz && this.hiddenAt && now - this.hiddenAt < 25000 && (this.rehides || 0) < 2) { if (++this.farN >= 5) { const hz = this.hz; this.farN = 0; this.rehides = (this.rehides || 0) + 1; this.state = "hide"; this.t0 = now; hz.lastT = now; hz.lastC = null; this.setSeeker(inp, yaw); hz.personSeen = 5; hz.map.markExposed(hz.odo.x, hz.odo.z); hz.tries = Math.min(hz.tries, 3); hz.scoutI = 0; hz.scouts = 0; hz.pauseT = 0; hz.lookI = 0; this.sub = "scout"; this.phaseT = now; return out("stop", "Oj, stąd mnie widać!"); } }
          else if (inp.detsFresh !== false) this.farN = 0;
        }
        return out("stop");
      }
      case "follow": {   // stoi przy człowieku, patrzy na niego; odejdzie dalej albo zniknie = jedzie za nim
        this.detail = "idę za Tobą"; const go = () => { const { target, hits, follow, followN, lastSide, stalls } = this; this.reset("come", now, yaw); Object.assign(this, { target, hits, follow, followN, lastSide, stalls }); return out("stop"); };
        if (now - this.follow > 900000) { this.state = "idle"; this.sub = null; return out("stop", "Odpocznę chwilę. Zawołaj mnie."); }
        if (!visible) { if (!this.lostT) this.lostT = now; return now - this.lostT > 2000 ? go() : out("stop"); }
        this.lostT = 0; const far = visible.bot != null && visible.bot < 0.955 ? personDist(visible, cfg) > cfg.personNearDist + 0.4 : visible.h < 0.5;   // zapas: nie rusza na każde drgnięcie
        if (!far) this.awayT = 0; else { if (!this.awayT) this.awayT = now; if (now - this.awayT > 500) return go(); }
        const e = visible.bearing != null ? -wrapDeg(visible.bearing - yawLead) : visible.cx * (cfg.hfovDeg || 51) / 2; if (Math.abs(e) > 18) this.facing = true; else if (Math.abs(e) < 7) this.facing = false;
        if (this.facing) { const mv = visible.bearing != null ? this.turnToB(visible.bearing, 7) : e > 0 ? "turnRightSlow" : "turnLeftSlow"; if (mv) return out(mv); this.facing = false; }
        return out("stop");
      }
      case "sway": { const mv = this.turnToB(this.turnB + (Math.floor((now - this.t0) / 900) % 2 ? 14 : -14), 6); return out(mv || "stop"); }
      case "program": return this.runProgram(ctx);
      case "turnTo": {   // obrót w miejscu w stronę this.turnB (zabawy)
        const mv = now - this.t0 < this.turnMs ? this.turnToB(this.turnB, 8) : null; if (mv) return out(mv); this.state = "idle"; return out("stop");
      }
      case "come": case "find": case "chase": {
        if (!this.map || loc) this.navTick(ctx);
        const limit = this.state === "come" && this.followN ? 60000 : tour ? (this.state === "chase" ? 180000 : 360000) : 300000;
        if (now - this.t0 > limit) return out("stop", this.state === "chase" ? "Kot uciekł." : "Nie mogę cię znaleźć.", true);
        const near = this.state === "chase" ? cfg.catNear : cfg.personNear;
        const nearDist = this.state === "chase" ? cfg.catNearDist : cfg.personNearDist;
        const done = this.state === "chase" ? "Mam cię, kocie!" : "Jestem!";
        const pose = inp.pose;
        // „blisko” z obrazu: ramka wysoka ORAZ jej dół (stopy, łapy) sięga dolnej krawędzi kadru.
        // Sama wysokość ramki myliła: z dołu, z kamerą lekko w górę, stojący człowiek wypełnia kadr już z ok. 1,5 m.
        // gdy widać stopy, liczy się odległość w metrach, a nie wielkość ramki (robot stawał za daleko)
        const isNear = (v, k = 1) => this.state !== "chase" && v.bot != null && v.h > 0.35 && (v.bot < 0.955 || personDist(v, cfg) <= cfg.personNearDist / k) ? personDist(v, cfg) <= cfg.personNearDist / k : v.h >= near * k && (v.bot == null || v.bot >= (this.state === "chase" ? 0.9 : 0.94) - (1 - k) * 0.3);
        // pierwsze trafienie detekcji podczas szukania: od razu stop i przyjrzyj się (do 1,5 s), zamiast obracać się dalej
        if (!visible && cand && !(this.ignoreUntil > now)) {
          if (!this.holdT) this.holdT = now;
          if (now - this.holdT < 1500) { this.detail = "chyba coś widzę"; return out("stop"); }
          this.ignoreUntil = now + 3000; this.holdT = 0;   // nie potwierdziło się (np. poduszka) – szukamy dalej
        } else if (!cand || visible) this.holdT = 0;
        if (visible && pose && visible.w && !(loc && this.map)) {
          // znamy położenie celu w pokoju: kierujemy się według pozycji ARCore (co klatkę), nie tylko według ramki
          this.sub = "approach";
          const r = this.steerTo(visible.w, ctx, 1.0);
          if (r.dist <= nearDist || isNear(visible)) return out("stop", done, true);   // z obrazu też: ARCore przy podłodze potrafi podać 13 m do kogoś, kto stoi tuż obok
          if (ctx.blocked && Math.abs(r.err) < 0.5) return r.dist < nearDist * 1.6 ? out("stop", done, true) : out(ctx.freerTurn());
          return out(r.move);
        }
        if (visible) {
          this.sub = "approach";
          if (isNear(visible)) return out("stop", done, true);
          // błąd kierunku: z zapamiętanego kierunku celu i bieżącego obrotu (żyroskop) – nie przeskakuje celu,
          // bo obrót kończy się, gdy robot faktycznie na niego patrzy, a nie gdy przyjdzie następna detekcja
          const half = (cfg.hfovDeg || 51) / 2;
          const err = visible.bearing != null ? Math.max(-2, Math.min(2, -wrapDeg(visible.bearing - yawLead) / half)) : visible.cx;   // + = w prawo
          // prosto się nie da (futryna, stół na skos)? jedź trasą po mapie z głębi
          if (this.hz && (!this.map || loc) && visible.bearing != null && visible.bot != null && this.state !== "chase") {
            const hz = this.hz, d = personDist(visible, cfg), a = (visible.bearing * Math.PI) / 180, rad = cfg.robotW / 2 + 0.02;
            if (inp.detsFresh !== false || !hz.tgt) hz.tgt = { x: hz.odo.x - Math.sin(a) * d, z: hz.odo.z - Math.cos(a) * d };
            if (d > 0.9 && !hz.map.straightClear(hz.odo, hz.tgt, rad)) {
              if (!hz.rt || now - hz.rtT > 700) { hz.rt = hz.map.route(hz.odo, hz.tgt, { radius: rad, under: cfg.under }); hz.rtT = now; }
              if (hz.rt && hz.rt.path.length > 3) { this.detail = "objeżdżam"; const mv = this.followPath(hz.rt, ctx, 0.45); if (mv !== "arrived" && mv !== "replan") return out(mv); hz.rt = null; return out("stop"); }
            } else hz.rt = null;
          }
          // cel daleko z boku: wolny obrót w miejscu; inaczej jazda z łagodnym skrętem proporcjonalnym do błędu
          if (Math.abs(err) > 0.5) return out(err < 0 ? "turnLeftSlow" : "turnRightSlow");
          if (ctx.blocked) return isNear(visible, 0.7) ? out("stop", done, true) : out(ctx.freerTurn());
          let v = ctx.slowZone ? 0.3 : 0.5; v *= 1 - Math.min(0.7, Math.abs(err));
          const w = Math.max(-0.18, Math.min(0.18, err * 0.25));
          this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) };
          return out(Math.abs(err) < 0.15 ? (ctx.slowZone ? "slow" : "forward") : err < 0 ? "forwardLeft" : "forwardRight");
        }
        // cel zniknął z kadru: najpierw jedź tam, gdzie go ostatnio widziałeś (do 5 s), potem szukaj
        if (pose && !(loc && this.map) && this.target && this.target.w && now - this.target.t < 5000) {
          this.sub = "toLastSeen";
          const r = this.steerTo(this.target.w, ctx, 0.8);
          if (r.dist < 0.4 || (ctx.blocked && Math.abs(r.err) < 0.5)) { this.target.w = null; this.sub = null; return out("stop"); }
          return out(r.move);
        }
        if (this.target && now - this.target.t < 4000 && (this.sub === "approach" || this.sub === "reacquire")) {
          if (this.sub !== "reacquire") { this.sub = "reacquire"; this.phaseT = now; this.yawStart = ctx.yaw; }
          const el = now - this.phaseT;
          if (this.hz && this.hz.rt && now - this.target.t < 3500) { const mv = this.followPath(this.hz.rt, ctx, 0.45); if (mv !== "arrived" && mv !== "replan") { this.detail = "objeżdżam"; return out(mv); } this.hz.rt = null; }
          if (this.target.bearing != null) {
            // znamy kierunek: obróć się dokładnie tam, gdzie był, i chwilę jedź w tę stronę (czekając na detekcję)
            const e = -wrapDeg(this.target.bearing - this.yawLead);
            if (el < 3000) { this.detail = "gdzie jesteś?"; if (Math.abs(e) > 8) return out(e > 0 ? "turnRightSlow" : "turnLeftSlow"); return out(ctx.blocked ? "stop" : "slow"); }
          } else if (Math.abs(this.yawLead - this.yawStart) < 40 && el < 2500) { this.detail = "gdzie jesteś?"; return out(this.lastSide < 0 ? "turnLeftSlow" : "turnRightSlow"); }
        }
        if (this.sub === "approach" || this.sub === "toLastSeen" || this.sub === "reacquire") this.sub = null;   // zgubiony cel -> szukamy dalej
        return loc ? this.exploreLocal(ctx) : tour ? this.search(ctx, tour) : out("stop");
      }
      case "explore": {
        if (tour && !loc) return out("stop", "Do zwiedzania potrzebuję modelu głębi i połączonego Pico.", true);
        this.navTick(ctx); if (this.room === "other") { const D = this.throughDoor(now); if (D && this.sub !== "enter") { this.hz.enter = D; this.sub = "enter"; this.phaseT = now; this.enterYaw = null; } if (this.sub === "enter") return this.enterRoom(ctx); }
        if (now - this.t0 > (this.room === "other" ? 420000 : 900000)) return this.goHome(ctx);
        if (this.av) { const mv = this.avoid(ctx); if (mv === "replan") return this.afterAvoid(ctx); if (mv) return out(mv); }
        return this.sub === "home" ? this.goHome(ctx) : this.exploreLocal(ctx);
      }
      case "hide": return hideL ? this.hideLocal(ctx) : tour ? this.hide(ctx, tour) : out("stop");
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
        const el = now - this.phaseT, turned = Math.abs(this.yawLead - this.yawStart);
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
    if (this.sub !== "look" && this.sub !== "pause") { this.sub = "look"; this.phaseT = now; this.yawStart = yaw; this.searched = 0; this.lookStep = 0; }
    const dir = this.lastSide < 0 ? "turnLeftSlow" : "turnRightSlow", el = now - this.phaseT; if (ctx.inp.detsFresh !== false) this.lookN++;
    if (this.sub === "look") {
      const stepBy = this.lookStep || SEARCH_STEP; if (Math.abs(this.yawLead - this.yawStart) >= stepBy || el > 4000 + 25 * (stepBy - SEARCH_STEP)) { this.searched += Math.max(stepBy, Math.min(stepBy + 22, Math.abs(this.yawLead - this.yawStart))); this.lookStep = 0; this.sub = "pause"; this.phaseT = now; this.lookN = 0; return out("stop"); }
      return out(dir);
    }
    const hz = this.hz, quick = this.state === "explore" && hz && this.local !== false && hz.lastDepth;   // zwiedzanie: wystarczy jeden pomiar zrobiony już na postoju
    if (quick ? el < 1500 && !(hz.lastDepth.t > this.phaseT + 200 && hz.lastDepth.sure !== false) : el < SEARCH_PAUSE && !(el > 600 && this.lookN >= 5)) return out("stop");   // co najmniej kilka świeżych detekcji na postoju
    if (this.searched >= 360) return "done";
    if (quick && this.visited.length) {   // kierunki, które już są na mapie, mija bez stawania; gdy nie ma nic nowego, kończy
      const sg = dir === "turnLeftSlow" ? 1 : -1, cf = cfgF(this.cfg), a = (yaw * Math.PI) / 180, X = hz.odo.x - Math.sin(a) * cf, Z = hz.odo.z - Math.cos(a) * cf; let k = SEARCH_STEP; while (this.searched + k < 360 && !hz.map.unseen(X, Z, yaw + sg * k)) k += SEARCH_STEP / 2; if (this.searched + k >= 360) return "done"; this.lookStep = k;
    }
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
      this.sub = "next";   // jedź oglądać dalej; duży model pytany dopiero, gdy nie ma już dokąd jechać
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
      if (Math.abs(this.yawLead - this.yawStart) < 35 && now - this.phaseT < 3000) return out(this.mindDir < 0 ? "turnLeft" : "turnRight");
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
      if (Math.abs(this.yawLead - this.yawStart) < 90 && el < 5000) return out(dir);
      this.sub = "next";
    }
    // 3) jedź do następnego miejsca
    if (this.sub === "next") {
      if (!tour) { this.sub = "explore"; this.phaseT = now; }
      else {
        const stop = this.pickStop(inp.pose);
        if (!stop && this.cfg.useMind && !this.mindAsked) { this.sub = "toMind"; return out("stop"); }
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
      if (Math.abs(this.yawLead - this.yawStart) < 120 || personSeen) return out(this.lastSide > 0 ? "turnLeft" : "turnRight");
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
        this.sub = "final"; this.phaseT = now; this.mindDir = 0; this.yawStart = yaw; this.finalMax = r === "arrived" ? 2500 : 7000;   // bez pytania dużego modelu: 15 s liczenia, zawsze ta sama odpowiedź, a ARCore gubił w tym czasie pozycję
      } else return out(r);
    }
    if (this.sub === "wander") {      // bez mapy: kilka odcinków jazdy w wolne strony
      const el = now - this.phaseT;
      if (this.legs >= 4) { this.sub = this.cfg.useMind && !this.map ? "toMind" : "final"; this.phaseT = now; }
      else if (el > 3000 || ctx.blocked) { this.legs++; this.phaseT = now; this.yawStart = yaw; this.sub = "wanderTurn"; this.mindDir = ctx.freerTurn() === "turnLeft" ? -1 : 1; return out("stop"); }
      else { const a = ctx.scan ? ctx.scan.freestAngle : 0; return out(Math.abs(a) > 0.25 ? (a < 0 ? "forwardLeft" : "forwardRight") : (ctx.slowZone ? "slow" : "forward")); }
    }
    if (this.sub === "wanderTurn") {
      if (Math.abs(this.yawLead - this.yawStart) < 70 && now - this.phaseT < 3000) return out(this.mindDir < 0 ? "turnLeft" : "turnRight");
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
      if (this.mindDir && Math.abs(this.yawLead - this.yawStart) < 35 && el < 3000) return out(this.mindDir < 0 ? "turnLeft" : "turnRight");
      if ((ctx.scan && ctx.scan.front < 0.3) || el > (this.finalMax || 7000)) return out("stop", "Schowany…", true);
      const a = ctx.scan ? ctx.scan.freestAngle : 0;
      return out(this.mindDir ? "slow" : Math.abs(a) > 0.25 ? (a < 0 ? "forwardLeft" : "forwardRight") : "slow");
    }
    return out("stop");
  }

  // obrót krótkimi impulsami, który nic nie daje: każdy impuls jest za krótki dla strażnika silników, więc liczą się razem
  turnJam(inp, now) {
    const Q = this.turnQ = (this.turnQ || []).filter((q) => now - q.t < 4000), o = this.lastOut, y = inp.yaw || 0; Q.push({ t: now, y, on: o && /^turn/.test(o.move) && !this.un ? 1 : 0 });
    if (now - Q[0].t < 3400) return false; let on = 0, a = Infinity, b = -Infinity; for (let i = 1; i < Q.length; i++) { on += Q[i - 1].on * (Q[i].t - Q[i - 1].t); a = Math.min(a, Q[i].y); b = Math.max(b, Q[i].y); }
    if (on < 900 || b - a > 4) return false; this.turnQ = []; return true;
  }
  /* ---------- program ze strzałek ----------
     Przeszkoda: człowiek – czeka, aż odejdzie; ściana albo mebel – staje i kończy, z zaznaczonym krokiem do poprawienia. */
  runProgram(ctx) {
    const { now, yaw, inp, out } = ctx, cfg = this.cfg, hz = this.navTick(ctx), g = this.pg, s = g.steps[g.i]; this.detail = `krok ${Math.min(g.i + 1, g.steps.length)} z ${g.steps.length}`;
    const fail = (why, say) => { g.fail = g.i; g.why = why; this.ev("program", { fail: g.i, why, of: g.steps.length }); return out("stop", say, true); }, next = () => { g.i++; return out("stop"); };
    if (g.jam) { if (g.jam === "drive" && now - g.back < 550) return out("back"); return fail("jam", "Coś mnie zablokowało. Popraw program."); }   // cofa się tylko tam, skąd przed chwilą przyjechał
    if (!s) { g.done = true; this.ev("program", { done: g.steps.length }); return out("stop", "Udało się! Dojechałem.", true); }
    if (g.on !== g.i) { g.on = g.i; g.t = now; g.spin = 0; g.block = 0; if (s === "L") g.head += 90; else if (s === "R") g.head -= 90; else if (s === "U") g.head += 180; if (s !== "F" || !g.from) g.from = s === "F" ? { x: hz.odo.x, z: hz.odo.z } : null; }
    if (s === "M") return now - g.t > (g.wait || 1300) ? next() : out("stop");
    if (s !== "F") {   // obroty
      if (now - g.t > (s === "W" ? 20000 : 9000)) return fail("turn", "Nie mogę się obrócić.");
      const mv = this.turnToB(g.head + (s === "W" ? 90 * Math.min(4, g.spin + 1) : 0), 5); if (mv) return out(mv);
      if (s === "W" && ++g.spin < 4) return out("stop"); g.turnEnd = now; return next();
    }
    if (!hz.lastDepth || hz.lastDepth.t < g.turnEnd + 120) { this.detail = "patrzę, czy droga wolna"; return now - g.t > 12000 ? fail("blind", "Nie widzę drogi. Spróbuj jeszcze raz.") : out("stop"); }   // pomiar sprzed obrotu nic nie mówi o nowym kierunku
    const a = (g.head * Math.PI) / 180, d = -(hz.odo.x - g.from.x) * Math.sin(a) - (hz.odo.z - g.from.z) * Math.cos(a), more = g.steps[g.i + 1] === "F";
    if (d >= 0.3 - (more ? 0 : 0.02)) { if (!more) return next(); g.from = { x: g.from.x - 0.3 * Math.sin(a), z: g.from.z - 0.3 * Math.cos(a) }; g.i++; g.on = g.i; g.t = now; }   // kilka strzałek w przód: jedzie płynnie, bez stawania
    if (hz.gap < cfg.hideStop + 0.04) {
      if ((inp.dets || []).some((q) => q.cls === CLS.person && q.h > 0.4 && Math.abs(q.cx) < 0.6)) g.whoT = now; const who = now - (g.whoT || -1e9) < 2500; if (!g.block || who !== g.who) g.block = now; g.who = who; if (who) { if (!(now - this.sorryT < 15000)) { this.sorryT = now; return out("stop", "Stoisz mi na drodze."); } this.detail = "czekam, aż ktoś odejdzie"; }
      return now - g.block > (who ? 12000 : 900) ? fail(who ? "person" : "wall", who ? "Ktoś ciągle stoi mi na drodze." : "Ojej, tu jest przeszkoda! Popraw program.") : out("stop");
    }
    g.block = 0; if (now - g.t > 12000) return fail("slow", "Nie mogę dojechać dalej.");
    return out(this.driveToward(g.head, { ...ctx, blocked: false, slowZone: hz.gap < 0.6 }, 0.42));
  }
  /* ---------- utknięcie: silniki pracują, a robot się nie rusza (inp.stalled: "drive" | "turn", patrz stall.js) ----------
     Stop, kawałek do tyłu i inna droga; przy trzecim razie w 25 s poddaje się i staje na dobre. */
  unstick(ctx, visible = null) {
    const { now, inp, out } = ctx;
    if (inp.stalled && !this.un) {
      this.stalls = this.stalls.filter((t) => now - t < 25000); this.stalls.push(now);
      this.ev("stall", { gap: this.hz && Number.isFinite(this.hz.gap) ? +this.hz.gap.toFixed(2) : null, kind: inp.stalled, state: this.state, sub: this.sub, n: this.stalls.length });
      if (this.state === "manual" || this.state === "trick") return out("stop", "Coś mnie blokuje.", true);
      if (this.state === "program") { this.pg.jam = inp.stalled; this.pg.back = now; return null; }
      if (visible && this.state !== "hide" && visible.h > 0.6 && inp.stalled === "drive" && (this.state === "chase" || visible.bot == null || personDist(visible, this.cfg) < 1.1)) return out("stop", this.state === "chase" ? "Mam cię, kocie!" : "Jestem!", true);   // oparł się o cel
      if (this.hz && this.sub === "check" && inp.stalled !== "drive") this.hz.jam = true;   // w kryjówce nie da się obrócić: nie próbuj dalej, oceń z mapy
      if (this.tour() && (inp.stalled === "drive" || inp.pushed) && this.stalls.length < 6) { this.unmoved({ since: inp.stillFrom || now - 1100, push: 0, straight: inp.stalled === "drive" }, now, ctx.yaw); return null; }   // zwiedzanie: zapamiętaj „tędy nie” i objedź
      if (this.stalls.length >= (this.tour() ? 6 : inp.stalled === "drive" ? 3 : 5)) { this.state = "idle"; this.sub = null; this.final = null; return out("stop", "Utknąłem!"); }
      this.un = { t: now, kind: inp.stalled, blind: inp.stalled === "drive" && !!(this.hz && this.hz.frontAt) && this.hz.gap > 0.5, dir: ctx.freerTurn() === "turnLeft" ? "turnLeftSlow" : "turnRightSlow" };
      if (this.hz && (this.state === "hide" || this.local)) {   // odometria liczyła jazdę, której nie było: cofnij ją i zapisz przeszkodę na mapie
        const hz = this.hz; if (inp.stalled === "drive") { const q = hz.hist.find((a) => now - a.t <= 1100); if (q) { this.shiftOdo(q.x - hz.odo.x, q.z - hz.odo.z); hz.speedK = this.speedK = q.k; } hz.moved = 0; hz.map.stamp(hz.odo.x, hz.odo.z, ctx.yaw, Math.max(this.cfg.robotW / 2, (this.cfg.camFwd || 0) + 0.07) + 0.04, hz.gap > 0.5 ? 0.6 : 0.16); }   // na stałe; kamera widziała wolną drogę, a robot stanął = pewnie szyba albo lustro: cały szeroki pas zamknięty
        hz.blockT = hz.backT = 0; if (this.map && inp.pose && inp.stalled === "drive") this.stampAhead(inp.pose, 0.18, hz.gap > 0.5 ? 0.5 : 0.12);
      } else if (this.map && inp.pose && inp.stalled === "drive") { this.stampAhead(inp.pose, 0.18, 0.12); this.path = null; this.planT = -1e9; this.seg = null; }
    }
    if (!this.un) return null;
    const el = now - this.un.t; this.detail = "coś mnie blokuje";
    if (el < 150) return out("stop");
    // zablokowany obrót: raz w tył, raz kawałek w przód – nos albo ogon zahacza o mebel
    if (this.un.kind !== "drive" && this.stalls.length % 2 === 0) { if (el < 750) return out(ctx.scan && ctx.scan.front < 0.22 ? "back" : "slow"); }
    else if (el < (this.un.kind === "drive" ? (this.un.blind ? 1100 : 650) : 800)) return out("back");   // blind: szyba – cofnij się dalej (tędy przyjechał), żeby nos nie zahaczał przy obrocie
    if (el < (this.un.blind ? 1700 : 1250) && this.un.kind === "drive" && (!this.map || this.local) && this.state !== "hide") return out(this.un.dir);
    this.un = null; if (this.hz) this.hz.planT = -1e9;
    return out("stop");
  }

  /* ---------- chowanie się bez ARCore ----------
     1. rozejrzyj się dookoła (5 kierunków) i zbuduj z głębi małą mapę okolicy,
     2. wybierz miejsce, w którym robot się mieści, a coś zasłania go przed oczami szukającego (mebel, ściana, róg),
        albo – gdy takiego nie ma – chociaż pod czymś (krzesło, stół),
     3. jedź tam, po drodze poprawiając mapę i wybór, 4. spójrz w stronę szukającego i sprawdź, czy naprawdę coś zasłania. */
  hideLocal(ctx) {
    const { now, inp, yaw, out } = ctx, cfg = this.cfg, first = !this.hz, hz = this.navTick(ctx);
    if (first) {
      this.setSeeker(inp, yaw); this.sub = "scout"; this.phaseT = now;
      const side = ctx.scan && ctx.scan.rightFree > ctx.scan.leftFree ? 1 : -1;   // w którą stronę zacząć obrót
      hz.offs = [100, 50, 0, -50, -100].map((a) => a * side);
      this.ev("hide-start", { seeker: { ...hz.seeker }, fromDet: hz.seekerDet });
    }
    if (inp.detsFresh !== false) this.setSeeker(inp, yaw, true);   // szukający się rusza – poprawiaj, gdzie jest
    const seekerB = () => this.bearingTo(hz.seeker), away = () => seekerB() + 180;
    const turnTo = (b, tol = 10) => this.turnToB(b, tol);
    const odo = () => [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)];
    const finish = (say) => { this.ev("hide-end", { say, odo: odo(), tries: hz.tries, speedK: +hz.speedK.toFixed(2), aligned: hz.aligned, sec: Math.round((now - this.t0) / 1000), map: hz.map.ascii(hz.odo, hz.seeker, hz.spot) }); return out("stop", say, true); };
    const plan = () => {
      hz.planT = now; hz.planN = hz.depthN; hz.spot = hz.map.best(hz.odo, this.sub === "go" && hz.goSeeker ? hz.goSeeker : (hz.goSeeker = { ...hz.seeker }), { keep: hz.spot, stay: this.sub === "go" ? 0.2 : 0.12, radius: cfg.robotW / 2 + 0.02, only: hz.only, under: cfg.under }); return hz.spot;
    };
    const good = (s) => s && (s.hidden >= 0.6 || s.under);
    // nic mnie nie zasłoni: ostatnia deska ratunku – chociaż pod krzesło czy stół, jeśli jest w pobliżu
    const giveUp = () => {
      if (!hz.retreated && hz.trail.length > 6) {   // utknął w ciasnym miejscu? wycofaj się raz własnym śladem i poszukaj jeszcze raz
        const T = hz.trail, i = T.findLastIndex((q) => Math.hypot(q.x - hz.odo.x, q.z - hz.odo.z) > 0.7); if (i >= 0) { hz.retreated = true; hz.tries = Math.min(hz.tries, 3); hz.map.soften(hz.odo.x, hz.odo.z); hz.spot = { x: T[i].x, z: T[i].z, path: T.slice(i).reverse() }; this.sub = "retreat"; this.phaseT = now; this.ev("hide-retreat", { odo: odo(), to: [+T[i].x.toFixed(2), +T[i].z.toFixed(2)] }); return out("stop"); }
      }
      if (!cfg.under) return finish("Nie mam się gdzie schować!");
      hz.only = "under"; const s = plan(); this.logSpot("hide-last", s);
      if (!s) return finish("Nie mam się gdzie schować!");
      if (Math.hypot(s.x - hz.odo.x, s.z - hz.odo.z) < 0.25) return finish("Schowany… chyba.");
      hz.last = true; this.sub = "go"; this.phaseT = now; return out("stop", this.spotSay(s));
    };
    if (now - this.t0 > 110000) return finish(hz.map.hiddenFrac(hz.odo.x, hz.odo.z, hz.seeker, 1.55) >= 0.6 ? "Schowany… chyba." : "Nie mam się gdzie schować!");
    { const was = !!this.un, r = this.unstick(ctx); if (r) return r; if (was) hz.planN = -1; }

    if (this.sub === "scout") {        // obrót z 5 przystankami; na każdym czekaj na 2 ostre klatki głębi
      this.detail = "szukam kryjówki";
      if (hz.scoutI < hz.offs.length) {
        if (!hz.pauseT) { const mv = turnTo(away() + hz.offs[hz.scoutI], 10); if (mv && now - this.phaseT < 5000) return out(mv); hz.pauseT = now; hz.pauseN = hz.depthN; }
        const el = now - hz.pauseT;
        if (el < 400 || (hz.depthN - hz.pauseN < 3 && el < 1600)) return out("stop");
        hz.pauseT = 0; hz.scoutI++; this.phaseT = now; return out("stop");
      }
      hz.scouts++;
      // podłogi prawie nie było widać: lepsza mapa z przybliżoną skalą niż żadna
      if (hz.sureN < 5) for (const [D, h, o] of hz.later) hz.map.integrate(D.pts, h.x, h.z, D.yaw, cfg.hfovDeg || 51, o);
      this.ev("hide-floor", { sure: hz.sureN, guess: hz.later.length }); hz.later = [];
      const s = plan(); this.logSpot("hide-plan", s);
      if (good(s)) { this.sub = "go"; this.phaseT = now; return out("stop", this.spotSay(s)); }
      if (hz.scouts >= 3 || !s) return giveUp();
      this.sub = "explore"; this.phaseT = now; return out("stop");   // stąd nic nie widać: odjedź dalej i rozejrzyj się znowu
    }
    if (this.sub === "go" || this.sub === "explore") {
      if (hz.planN !== hz.depthN && now - hz.planT > 500) {   // nowa głębia: mapa mogła się zmienić
        const old = hz.spot, s = plan();
        if (!s && hz.last) return finish("Nie mam się gdzie schować!");
        if (!s) { this.sub = "check"; this.phaseT = now; hz.pauseT = 0; return out("stop"); }
        if (this.sub === "explore" && good(s)) { this.logSpot("hide-plan", s); this.sub = "go"; this.phaseT = now; return out("stop", this.spotSay(s)); }
        if (good(s)) hz.weak = 0;
        // jedna słabsza klatka nie przekreśla kryjówki: rezygnuj, gdy naprawdę odsłonięta albo słaba kilka razy z rzędu
        if (this.sub === "go" && !good(s) && (s.hidden < 0.4 || (hz.weak = (hz.weak || 0) + 1) >= 4)) {
          hz.weak = 0; this.logSpot("hide-lost", s); hz.scoutI = 0; hz.pauseT = 0; this.sub = hz.scouts >= 3 ? "check" : "scout"; this.phaseT = now; return out("stop"); }
        if (old && Math.hypot(old.x - s.x, old.z - s.z) > 0.4) this.logSpot("hide-replan", s);
      }
      if (!hz.spot && !plan()) return giveUp();
      const s = hz.spot, el = now - this.phaseT; this.detail = this.sub === "go" ? "jadę do kryjówki" : "szukam zakamarka";
      const mv = this.followPath(s, ctx);
      if (mv === "arrived" || el > 30000) {
        this.ev("hide-arrived", { odo: odo(), d: +Math.hypot(s.x - hz.odo.x, s.z - hz.odo.z).toFixed(2) });
        if (hz.last) return finish("Schowany… chyba.");
        this.sub = this.sub === "go" ? "check" : "scout"; hz.scoutI = 0; this.phaseT = now; hz.pauseT = 0; return out("stop");
      }
      if (mv === "replan") { plan(); return out("stop"); }
      return out(mv);
    }
    if (this.sub === "retreat") {   // zakleszczony: wróć kawałek własnym śladem i rozejrzyj się stamtąd
      this.detail = "wycofuję się"; const el = now - this.phaseT; if (el < 700) return out("back"); const s = hz.spot, mv = el > 9000 || !s ? "arrived" : this.followPath(s, ctx, 0.3);
      if (mv === "arrived" || mv === "replan") { hz.spot = null; this.sub = "scout"; hz.scoutI = 0; hz.scouts = 0; hz.pauseT = 0; this.phaseT = now; return out("stop"); } return out(mv);
    }
    if (this.sub === "check") {        // obróć się w stronę szukającego, popatrz dłużej, potem zerknij w lewo i w prawo
      this.detail = "czy mnie widać?";
      const tight = hz.jam || hz.map.clearance(hz.odo.x, hz.odo.z) < 0.14;   // tak ciasno, że nos zahaczy o mebel: nie obracaj się, oceń z mapy
      if (tight && !hz.lookI && Math.abs(wrapDeg(seekerB() - yaw)) > 25) {
        hz.jam = false;
        const h = hz.map.hiddenFrac(hz.odo.x, hz.odo.z, hz.seeker, 1.55); this.ev("hide-check", { cov: +h.toFixed(2), person: 0, hidden: h >= 0.6, tight: true, try: hz.tries, odo: odo() });
        if (h >= 0.6) { this.hiddenAt = now; return finish("Schowany…"); } hz.map.markExposed(hz.odo.x, hz.odo.z); if (++hz.tries >= 6) return giveUp(); const s = plan(); if (!good(s)) return giveUp(); this.sub = "go"; this.phaseT = now; return out("stop");
      }
      const looks = [0, 38, -38], li = hz.lookI || 0;
      if (!hz.pauseT) { const mv = turnTo(seekerB() + looks[li], 8); if (mv && now - this.phaseT < 6000) return out(mv); hz.pauseT = now; hz.pauseN = hz.depthN; if (!li) { hz.personSeen = 0; hz.covs = []; } }
      const el = now - hz.pauseT;
      if (el > 350 && inp.detsFresh !== false && (inp.dets || []).some((d) => d.cls === CLS.person && d.h > 0.15)) hz.personSeen++;
      const D = hz.lastDepth, dist = Math.hypot(hz.seeker.x - hz.odo.x, hz.seeker.z - hz.odo.z);
      if (!li && inp.depthFresh && el > 350 && D) { const c = eyeLineCovered(D.pts, -wrapDeg(seekerB() - D.yaw), dist, cfg.camHeight); if (c != null) hz.covs.push(c); }
      if (hz.personSeen < 2 && (el < (li ? 900 : 1700) || (!li && hz.covs.length < 2 && el < 3000))) return out("stop");
      const cov = hz.covs.length ? [...hz.covs].sort((a, b) => a - b)[(hz.covs.length - 1) >> 1] : null;
      if (hz.personSeen < 2 && cov != null && cov >= 0.6 && li < 2 && !tight) { hz.lookI = li + 1; hz.pauseT = 0; this.phaseT = now; return out("stop"); }   // na wprost zasłonięty: zerknij jeszcze na boki
      hz.lookI = 0; if (hz.personSeen < 2) hz.personSeen = 0;   // jedno pojedyncze wykrycie to za mało
      const hidden = hz.personSeen === 0 && cov != null && cov >= 0.6, under = !!(hz.spot && hz.spot.under);
      this.ev("hide-check", { cov: cov == null ? null : +cov.toFixed(2), person: hz.personSeen, hidden, under, try: hz.tries, odo: odo(), dist: +dist.toFixed(2), seekerB: Math.round(seekerB()), yaw: Math.round(yaw) });
      if (hidden) this.hiddenAt = now;
      if (hidden) return finish(under ? "Schowany… chyba." : "Schowany…");   // pod stołem czy krzesłem zwykle coś jednak wystaje
      hz.map.markExposed(hz.odo.x, hz.odo.z, (hz.personSeen ? 0.22 : 0.13) + 0.06 * hz.tries);   // widziałem człowieka: parę centymetrów dalej też mnie widać if (hz.personSeen) hz.map.clearLine(hz.odo.x, hz.odo.z, hz.seeker);
      if (under) hz.only = "behind";   // pod krzesłem widać – sprawdź jeszcze, czy jest coś, co zasłania naprawdę
      if (++hz.tries >= 5) return giveUp();
      const s = plan(); this.logSpot("hide-plan", s);
      if (good(s)) { this.sub = "go"; this.phaseT = now; return out("stop", "Hmm, tu mnie widać…"); }
      if (hz.scouts >= 3) return giveUp();
      this.sub = "scout"; hz.scoutI = 0; hz.pauseT = 0; this.phaseT = now; return out("stop", "Hmm, tu mnie widać…");
    }
    return out("stop");
  }
  /* ---------- nawigacja bez ARCore: zgrubna odometria + mapa z głębi (wspólna dla chowania i szukania) ---------- */
  navTick(ctx) {
    const { now, inp, yaw } = ctx, cfg = this.cfg;
    if (!this.hz) this.hz = { map: new HideMap({ size: this.state === "explore" ? 16 : 10, robotH: cfg.robotH, camH: cfg.camHeight }), trail: [], lastC: null, blocks: 0, odo: { x: 0, z: 0 }, hist: [], lastT: now, tries: 0, pauseT: 0, seeker: null, seekerDet: false, scoutI: 0, scouts: 0, spot: null, stuckN: 0, wanders: 0, planT: -1e9, depthN: 0, blockT: 0, backT: 0, front: Infinity, gap: Infinity, moved: 0, tgt: null, rt: null, rtT: 0, later: [], sureN: 0, speedK: this.speedK || 1, aligned: 0 };
    const hz = this.hz; hz.map.wide = this.state === "explore" && !inp.pose;
    // odometria: ostatnie polecenie silników × czas, kierunek z żyroskopu
    const dt = Math.min(0.3, (now - hz.lastT) / 1000); hz.lastT = now;
    const m = this.prevOut ? this.prevOut.motors || MOVES[this.prevOut.move] || MOVES.stop : MOVES.stop;
    const p = ((m.l + m.r) / 2) * (cfg.driveScale || 0.5);
    const sp = Math.abs(p) < 0.02 ? 0 : Math.sign(p) * cfg.mpsFull * hz.speedK * (0.25 + 0.75 * Math.min(1, Math.abs(p))); hz.moved += Math.abs(sp) * dt; this.speedK = hz.speedK;
    const yr = (yaw * Math.PI) / 180, cf = cfg.camFwd || 0;
    if (cfg.localNav && inp.pose) {   // AR: tę samą pozycję ma mapa pokoju – przesunięcie bierzemy z aplikacji, a poprawki oddajemy (poseFix)
      const c = { x: inp.pose.x + Math.sin(yr) * cf, z: inp.pose.z + Math.cos(yr) * cf }; if (hz.lastC) { hz.odo.x += c.x - hz.lastC.x; hz.odo.z += c.z - hz.lastC.z; } hz.lastC = c;
    } else { hz.odo.x -= Math.sin(yr) * sp * dt; hz.odo.z -= Math.cos(yr) * sp * dt; }
    { const T = hz.trail, l = T[T.length - 1]; if (!l || Math.hypot(l.x - hz.odo.x, l.z - hz.odo.z) > 0.1) { T.push({ x: hz.odo.x, z: hz.odo.z }); if (T.length > 900) T.shift(); } }   // ślad: tędy na pewno da się wrócić
    const camAt = (h, y) => ({ x: h.x - Math.sin((y * Math.PI) / 180) * cf, z: h.z - Math.cos((y * Math.PI) / 180) * cf });
    hz.hist.push({ t: now, x: hz.odo.x, z: hz.odo.z, yaw, k: hz.speedK }); if (hz.hist.length > 260) hz.hist.shift();
    if (hz.map.bans.length) hz.map.bans = hz.map.bans.filter((q) => q.until > now);
    if (inp.unmoved) this.unmoved(inp.unmoved, now, yaw);
    if (inp.view && this.state === "explore" && !inp.pose && !this.visited.length && this.sub === "pause" && inp.view.t > this.phaseT + 250) { if (!hz.home) hz.home = new HomeView({ tilt: cfg.tiltDeg, vfov: cfg.vfovDeg }); hz.home.add(inp.view.g, inp.view.yaw); }   // pierwszy przystanek = start: zapamiętaj, jak wygląda
    if (inp.view) hz.view = inp.view;
    if (inp.detsFresh !== false) this.addFurniture(inp);
    // nowa klatka głębi -> mapa (z miejsca i kierunku z chwili zdjęcia; w szybkim obrocie obraz jest rozmazany – pomijamy)
    if (inp.depthFresh && inp.depth && !(inp.depth.rate > 60)) {
      const D = inp.depth, h = hz.hist.reduce((a, q) => (Math.abs(q.t - D.t) < Math.abs(a.t - D.t) ? q : a), hz.hist[0]);
      if (D.sure !== false && hz.depthN > 6 && hz.moved > 0.12) {   // w drodze: popraw przejechaną odległość wg mapy i naucz się prawdziwej prędkości
        const cp = camAt(h, D.yaw); let sh = hz.map.align(D.pts, cp.x, cp.z, D.yaw); const pr = hz.shPrev; hz.shPrev = sh;
        if (sh) sh = pr && pr * sh > 0 && Math.abs(sh) > 0.07 ? Math.sign(sh) * Math.min(Math.abs(sh), Math.abs(pr)) : null;   // przesunięcie musi się powtórzyć w dwóch pomiarach
        if (sh != null) {
          const a = (D.yaw * Math.PI) / 180, k = 0.6 * sh; hz.odo.x -= Math.sin(a) * k; hz.odo.z -= Math.cos(a) * k; this.shiftOdo(-Math.sin(a) * k, -Math.cos(a) * k, true); for (const q of hz.hist) { q.x -= Math.sin(a) * k; q.z -= Math.cos(a) * k; }
          hz.speedK = Math.max(0.7, Math.min(1.5, hz.speedK * (1 + 0.2 * Math.max(-0.4, Math.min(0.4, sh / Math.max(0.3, hz.moved)))))); hz.moved = 0; hz.aligned++;
        }
      }
      const o = { seeker: hz.seekerDet ? hz.seeker : null, people: D.people || [], weak: D.weak || [] }; hz.depthN++; hz.lastDepth = D;
      const cp = camAt(h, D.yaw); if (D.sure !== false) { hz.map.integrate(D.pts, cp.x, cp.z, D.yaw, cfg.hfovDeg || 51, o); hz.sureN++; } else if ((this.sub === "scout" || this.sub === "pause") && hz.later.length < 40) hz.later.push([D, cp, o]);
      // pod krzesła i stoły nie wjeżdżam: liczy się też to, co wisi nad podłogą (blat, siedzisko) – chyba że już pod czymś stoję
      hz.front = this.nearFront(corridorFront(D.pts, cfg.robotW / 2 + 0.02, !cfg.under && !hz.map.isUnder(hz.odo.x, hz.odo.z) ? 1.0 : cfg.robotH + 0.03), D.pts.minF || 0, cp, D.yaw);
      if (cfg.preciseHome && this.state === "explore" && !inp.pose && D.sure !== false && !(D.rate > 25)) {   // dokładny powrót: pomiary z rozglądania przy starcie i z ostatniego rozglądania
        const S = { pts: D.pts, x: cp.x, z: cp.z, yaw: D.yaw }; if (!this.visited.length && (hz.startS || (hz.startS = [])).length < 24 && !(this.sub !== "pause" && this.sub !== "look")) hz.startS.push(S); if (this.hc && this.hc.S && this.hc.at && D.t > this.hc.at + 150) this.hc.S.push(S);
      }
      hz.frontAt = { x: h.x, z: h.z };
      if (D.people && D.people.length) {   // ludzi nie ma na mapie; przez chwilę pamiętamy, gdzie stali, żeby nie zawadzić bokiem przy omijaniu
        const a = (D.yaw * Math.PI) / 180, S = Math.sin(a), C = Math.cos(a), G = new Map(); for (let k = 0; k < D.pts.length; k += 3) { const X = D.pts[k], F = D.pts[k + 1], hh = D.pts[k + 2]; if (hh < 0.08 || hh > 0.6 || F > 1.6 || F < 0.1) continue; const az = (Math.atan2(X, F) * 180) / Math.PI; if (!D.people.some((q) => Math.abs(az - q.az) < q.half + 2)) continue; const x = cp.x - S * F + C * X, z = cp.z - C * F - S * X; G.set(Math.round(x / 0.05) + "," + Math.round(z / 0.05), [x, z]); }
        if (G.size) { hz.men = { t: now, p: [...G.values()] }; const c = hz.men.p.reduce((q, v) => [q[0] + v[0] / hz.men.p.length, q[1] + v[1] / hz.men.p.length], [0, 0]); hz.menAt = (hz.menAt || []).filter((q) => now - q.t < 60000); if (!hz.menAt.some((q) => Math.hypot(q.x - c[0], q.z - c[1]) < 0.3 && (q.t = now))) hz.menAt.push({ x: c[0], z: c[1], t: now });
          for (const q of hz.map.bans) if (q.man && Math.hypot(q.x - c[0], q.z - c[1]) < 0.7) q.until = Math.max(q.until, now + 45000); }   // dopóki go widać, zakaz obok niego trwa
      }
    }
    if (hz.frontAt && hz.front < 1.5) { const a = (hz.lastDepth.yaw * Math.PI) / 180; hz.gap = Math.max(0.05, hz.front - Math.max(0, -(hz.odo.x - hz.frontAt.x) * Math.sin(a) - (hz.odo.z - hz.frontAt.z) * Math.cos(a))); } else hz.gap = hz.front;   // od zdjęcia minęło ok. 0,4 s: odejmij to, co robot już przejechał
    if (this.personAhead(inp)) hz.gap = Math.min(hz.gap, 0.12);
    return hz;
  }
  // Rzecz, która sięga dolnej krawędzi obrazu, daje zawsze to samo „0,34 m”, choćby robot już się o nią opierał. Liczy się wtedy ostatnia prawdziwa
  // odległość minus przejechana droga, a gdy jej nie było (ktoś wszedł w drogę, obrót przy ścianie) – „tuż przede mną”.
  nearFront(raw, minF, at, yaw) {
    const hz = this.hz, C = hz.clear; if (!(raw < minF * 0.97)) { hz.clear = raw < 0.85 ? { d: raw, x: at.x, z: at.z, yaw } : null; return raw; }
    if (!C || Math.abs(wrapDeg(C.yaw - yaw)) > 14) { hz.clear = null; const m = hz.map.ahead(at.x, at.z, yaw, this.cfg.robotW / 2); return Math.min(raw, m < 0.7 ? Math.max(0.05, m - 0.03) : 0.15); }   // mebel, który mapa zna: odległość z mapy; coś nowego (człowiek): stop
    const a = (C.yaw * Math.PI) / 180; return Math.max(0.05, Math.min(raw, C.d + (at.x - C.x) * Math.sin(a) + (at.z - C.z) * Math.cos(a)));
  }
  // człowiek stoi tuż przed robotem: stóp już nie widać, a zajmuje prawie cały kadr
  personAhead(inp) { return (inp.dets || []).some((d) => d.cls === CLS.person && d.h > 0.55 && d.bot != null && d.bot >= 0.94 && Math.abs(d.cx) < 0.55); }
  // obrót o err° (+ = w prawo, liczone od przewidywanego kierunku): ruch | null, gdy robot już patrzy, gdzie trzeba, i stoi.
  // Blisko celu: jeden impuls o policzonej długości i czekanie, aż robot się uspokoi – zamiast „w lewo, w prawo, w lewo”.
  rot(err, { tol = 5 } = {}) {
    const T = this.turn, a = Math.abs(err), now = this.now, quiet = T.settled(now), slow = a < 60, rate = T.rate(slow ? 0.22 : 0.4), wait = () => { this.hold = true; return "stop"; };
    if (a <= tol) return quiet ? null : wait();
    if (!quiet && (now < T.pulseEnd || Math.abs(T.u(now)) < 1e-6 || (T.u(now) > 0) === (err > 0))) return wait();   // impuls trwa, robot dojeżdża albo już przestrzelił: poczekaj na prawdziwy wynik
    const need = (a / rate) * 1000; if (need < 0.6 * T.minPulse) return quiet ? null : wait();   // mniejszego kroku robot nie zrobi
    if (need <= 110) this.pulse = Math.round(Math.max(T.minPulse, need));
    return err > 0 ? (slow ? "turnRightSlow" : "turnRight") : slow ? "turnLeftSlow" : "turnLeft";
  }
  // poprawka pozycji robota: w AR trafia też do aplikacji (mapa pokoju korzysta z tej samej pozycji); done: odo już poprawione
  shiftOdo(dx, dz, done = false) { const hz = this.hz; if (!done) { hz.odo.x += dx; hz.odo.z += dz; } if (hz.lastC) { hz.lastC.x += dx; hz.lastC.z += dz; const f = this.poseFix || { x: 0, z: 0 }; this.poseFix = { x: f.x + dx, z: f.z + dz }; } }
  takePoseFix() { const f = this.poseFix; this.poseFix = null; return f; }
  turnToB(b, tol = 10) {
    if (this.turn) return this.rot(-wrapDeg(b - this.yawLead), { tol: Math.min(tol, 7) });
    const e = -wrapDeg(b - this.yawLead); if (Math.abs(e) <= tol) return null;   // e > 0: cel po prawej
    const big = Math.abs(e) > 60;
    return e > 0 ? (big ? "turnRight" : "turnRightSlow") : (big ? "turnLeft" : "turnLeftSlow");
  }
  // jazda po trasie s.path: ruch | "arrived" | "replan" (zatrzymał się przed czymś, czego mapa nie znała: dopisuje przeszkodę i cofa)
  followPath(s, ctx, v = 0.42) {
    const { now, yaw } = ctx, hz = this.hz, cfg = this.cfg;
    if (hz.backT) { if (hz.depthN !== hz.backN && hz.gap > 0.5) { hz.backT = 0; return "stop"; } if (now - hz.backT < 450) return "back"; hz.backT = 0; return "replan"; }   // nowy pomiar mówi, że jednak wolno: nie cofaj się
    if (Math.hypot(s.x - hz.odo.x, s.z - hz.odo.z) < 0.08) return "arrived";
    // człowiek tuż przed robotem: powiedz raz i szukaj objazdu
    if (this.tour() && hz.men && now - hz.men.t < 1500 && !(now - hz.avT < 4000) && hz.men.p.some((q) => Math.hypot(q[0] - hz.odo.x, q[1] - hz.odo.z) < 0.3)) { this.sorry(now); this.av = { step: "think", t: now, n: hz.depthN, g: [], man: true }; return "stop"; }
    const b = this.bearingTo(this.pathTarget(s.path, 0.25)), err = Math.abs(wrapDeg(b - yaw));
    if (this.tour() && hz.map.snug) { const mv = this.lineUp(s, ctx); if (mv) return mv; }
    // W pasie robota coś stoi, ale obok jest wolno (róg kanapy, noga stołu, wjazd w wąskie przejście)? Skręć o kilka stopni w wolny pas,
    // zamiast stawać i dopisywać na mapie ścianę w poprzek przejścia.
    const D = hz.lastDepth, half = cfg.robotW / 2 + 0.015, pass = !cfg.under && !hz.map.isUnder(hz.odo.x, hz.odo.z) ? 1.0 : cfg.robotH + 0.03;
    const stuckHere = hz.map.bans.some((q) => Math.hypot(q.x - hz.odo.x, q.z - hz.odo.z) < q.r + 0.42);   // tu już raz nie wyszło: jedź trasą z mapy, nie wciskaj się
    if (this.turn && D && now - D.t < 900 && err < 35 && hz.gap < 0.55 && !stuckHere) {
      const want = wrapDeg(b - D.yaw), g = gapAim(D.pts, { want, half, pass, camF: cfg.camFwd || 0, need: 0.55 }); hz.aim = g;
      if (g && Math.abs(g.a - want) < 32 && !(hz.gap < 0.16)) { hz.blockT = 0; this.detail = "przeciskam się"; return this.driveToward(D.yaw + g.a, { ...ctx, blocked: false, slowZone: true }, 0.3); }
    }
    if (this.tour() && hz.gap < cfg.hideStop && D && Math.abs(wrapDeg(yaw - D.yaw)) > 13) {   // pomiar sprzed obrotu mówi o innym kierunku: zapytaj mapę, a gdy i ona mówi „blisko”, poczekaj na świeży
      const f = yaw * Math.PI / 180, a = hz.map.ahead(hz.odo.x - Math.sin(f) * (cfg.camFwd || 0), hz.odo.z - Math.cos(f) * (cfg.camFwd || 0), yaw, cfg.robotW / 2); if (err < 28) return a > 0.3 ? this.driveToward(b, { ...ctx, blocked: false, slowZone: true }, 0.3) : "stop";
    }
    if (this.tour() && hz.gap < cfg.hideStop && err < 28) { const man = this.personAhead(ctx.inp); if (man) this.sorry(now); this.av = { step: "think", t: now, n: hz.depthN, g: [], man }; return "stop"; }
    if (hz.gap < cfg.hideStop && err < 28) {
      if (!hz.blockT) { hz.blockT = now; hz.blockN = hz.depthN; }
      const man = this.personAhead(ctx.inp); if (man) hz.manT = now;
      if (man && !(now - this.sorryT < 15000)) { this.sorryT = now; this.navSay = "Stoisz mi na drodze."; }
      if (hz.manT && now - hz.manT < 1500 && now - hz.blockT < 8000) return "stop";   // przed człowiekiem czeka, zamiast cofać się i podjeżdżać od nowa
      if (now - hz.blockT > 700 && hz.depthN - hz.blockN >= 2) {   // pierwszy raz: cofnij się i policz trasę z tego, co naprawdę widać; dopiero drugi raz w tym miejscu dopisz przeszkodę
        const near = hz.blockP && Math.hypot(hz.blockP.x - hz.odo.x, hz.blockP.z - hz.odo.z) < 0.5; hz.blockP = { x: hz.odo.x, z: hz.odo.z };
        if (near) hz.map.stamp(hz.odo.x, hz.odo.z, yaw, (cfg.camFwd || 0) + Math.max(0.18, hz.gap)); hz.blockT = 0; hz.backT = now; hz.backN = hz.depthN;
      }
      return "stop";
    }
    hz.blockT = 0;
    return this.driveToward(b, { ...ctx, blocked: false }, v);
  }

  /* ---------- szukanie bez ARCore: rozejrzyj się, pojedź tam, gdzie jeszcze nie patrzyłem (drzwi, następny pokój), i znowu ----------
     Duży model językowy pytany najwyżej raz, dopiero gdy nie ma już dokąd jechać. */
  exploreLocal(ctx) {
    const { now, out } = ctx, hz = this.hz, cfg = this.cfg;
    if (!this.sub || this.sub === "look" || this.sub === "pause") {
      this.detail = "rozglądam się";
      const r = this.look(ctx); if (r !== "done") return r;
      this.visited.push({ x: hz.odo.x, z: hz.odo.z }); this.sub = "next";
      if (hz.sureN - (hz.sureMark || 0) < 5) for (const [D, h, o] of hz.later) hz.map.integrate(D.pts, h.x, h.z, D.yaw, cfg.hfovDeg || 51, o);   // podłogi prawie nie widać: mapa z przybliżoną skalą
      hz.later = []; hz.sureMark = hz.sureN;
    }
    if (this.sub === "toMind" || this.sub === "askMind") {
      const r = this.askMind(ctx, this.state === "chase" ? "find_cat" : "find_person"); if (!r.result) return r;
      this.mindAsked = true; const d = r.result.direction;
      if (d === "left" || d === "right") this.lastSide = d === "left" ? -1 : 1;
      hz.map.forget(); this.visited = []; this.sub = null; return out("stop");
    }
    const plan = () => { hz.planT = now; hz.planN = hz.depthN; if (this.room) { this.findDoors(); if (this.room === "other") { const s = this.doorSpot(); if (s) { hz.trusting = false; return (hz.spot = s); } } } const o = { gates: this.room === "stay" ? (hz.doors || []).filter((d) => d.w >= 0.66) : null, visited: this.visited, radius: this.roomy(), under: cfg.under, yaw: ctx.yaw, keep: hz.spot, sure: this.state === "explore" ? 1.9 : 0 }; const go = this.sub === "travel"; hz.spot = go && hz.trusting ? null : hz.map.frontier(hz.odo, o); if (hz.spot) hz.trusting = false; else if (hz.trusting && go || (!go && (hz.trustN = (hz.trustN || 0) + 1) <= 3)) { hz.spot = hz.map.frontier(hz.odo, { ...o, sure: 0, trust: 1.3 }); hz.trusting = !!hz.spot; } return hz.spot; };
    if (this.sub === "next") {
      hz.spot = null; const s = hz.map.snug && (hz.snugN = (hz.snugN || 0) + 1) > 4 ? (hz.spot = null) : plan();   // wąskich miejsc sprawdza najwyżej kilka
      this.ev("explore", { odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], goal: s ? [+s.x.toFixed(2), +s.z.toFixed(2)] : null, len: s ? +s.len.toFixed(1) : null, stops: this.visited.length, sure: hz.sureN, of: hz.depthN, ...(this.visited.length % 3 === 1 || !s ? { map: hz.map.ascii(hz.odo, null, s) } : {}) });
      if (s) { this.sub = "travel"; this.phaseT = now; return out("stop"); }
      if (this.state === "explore" && this.tour() && !hz.map.snug) {   // szerokie drogi się skończyły: teraz sprawdź węższe przejazdy (przy stołach i między meblami)
        hz.map.snug = true; hz.map.bans = hz.map.bans.filter((q) => q.man || q.n !== 1); this.visited = this.visited.filter((v) => !v.gave); const w = plan(); this.ev("narrow", { goal: w ? [+w.x.toFixed(2), +w.z.toFixed(2)] : null }); if (w) { this.sub = "travel"; this.phaseT = now; return out("stop"); }
      }
      // mapa pusta albo robot „zamurowany” błędami głębi: kawałek jazdy w wolną stronę i rozejrzyj się stamtąd (kilka razy)
      const tour2 = this.state === "explore";   // zwiedzanie: mapy nie zapominamy, na koniec wracamy
      if (tour2 && hz.wanders < 2) { hz.wanders++; hz.map.soften(hz.odo.x, hz.odo.z, 0.8); if (plan()) { this.sub = "travel"; this.phaseT = now; return out("stop"); } if (hz.map.freeArea() < 1.5) { this.sub = "wander"; this.phaseT = now; return out("stop"); } }
      if (tour2 && this.room === "other") { this.ev("explore-end", { area: +hz.map.freeArea().toFixed(0), stops: this.visited.length, home: null, sec: Math.round((now - this.t0) / 1000), map: hz.map.ascii(hz.odo, null, null) }); return out("stop", "Nie widzę przejścia do innego pokoju.", true); }
      if (tour2) return this.goHome(ctx);
      if (hz.wanders < 5 && (hz.wanders < this.visited.length - 3 || hz.map.freeArea() < 1.2)) { hz.wanders++; hz.map.forget(); this.sub = "wander"; this.phaseT = now; return out("stop"); }
      // obejrzałem wszystko, co widzę: raz zapytaj duży model, potem drugie okrążenie od nowa, potem koniec
      if (cfg.useMind && !this.mindAsked) { this.sub = "toMind"; return out("stop"); }
      if (this.rounds++ < 1) { hz.map.forget(); this.visited = []; this.sub = null; return out("stop"); }
      return out("stop", this.state === "chase" ? "Kot dobrze się schował." : "Sprawdziłem wszędzie i nie mogę cię znaleźć.", true);
    }
    if (this.sub === "wander") {
      this.detail = "jadę kawałek dalej"; const el = now - this.phaseT, tight = ctx.blocked || hz.gap < cfg.hideStop;
      if (el > 4000 || (tight && el > 1500)) { this.sub = null; return out("stop"); }
      if (tight) return out(ctx.freerTurn() === "turnLeft" ? "turnLeftSlow" : "turnRightSlow");
      const a = ctx.scan ? ctx.scan.freestAngle : 0; return out(Math.abs(a) > 0.25 ? (a < 0 ? "forwardLeft" : "forwardRight") : "slow");
    }
    if (this.sub === "travel") {
      this.detail = "jadę sprawdzić dalej";
      if (hz.planN !== hz.depthN && now - hz.planT > 900) plan();
      const s = hz.spot; if (!s || now - this.phaseT > 25000) { this.sub = null; return out("stop"); }
      const mv = this.followPath(s, ctx, 0.5);
      if (mv === "arrived" && !s.door && this.state === "explore" && (hz.hops = (hz.hops || 0) + 1) < 4) { this.visited.push({ x: hz.odo.x, z: hz.odo.z }); hz.spot = null; if (plan()) { this.phaseT = now; this.ev("hop", { odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], goal: [+hz.spot.x.toFixed(2), +hz.spot.z.toFixed(2)] }); return out("stop"); } }   // wiadomo, dokąd dalej: jedź od razu, bez kręcenia się dookoła
      if (mv === "arrived") { hz.hops = 0; if (s.door) s.door.tries = (s.door.tries || 0) + 1; if (s.door && s.door.tries > 2) s.door.bad = true; this.sub = null; return out("stop"); }
      if (mv === "replan") { if (++hz.stuckN > 3) { hz.stuckN = 0; if (s.door) s.door.bad = true; this.visited.push({ x: s.x, z: s.z }); this.sub = null; } else plan(); return out("stop"); }
      return out(mv);
    }
    this.sub = null; return out("stop");
  }

  // przejścia (drzwi) z mapy; stare zostają z pamięcią, które się nie udały
  findDoors() { const hz = this.hz, L = hz.map.doors(), old = hz.doors || []; for (const d of L) { const o = old.find((q) => Math.hypot(q.x - d.x, q.z - d.z) < 0.45); if (o) { d.bad = o.bad; d.tries = o.tries; } else this.ev("door", { at: [+d.x.toFixed(2), +d.z.toFixed(2)], w: +d.w.toFixed(2) }); } hz.doors = [...L, ...old.filter((o) => !L.some((d) => Math.hypot(o.x - d.x, o.z - d.z) < 0.45) && hz.map.passable(o))]; return hz.doors; }
  // trasa przez najbliższe przejście: punkt 0,8 m za drzwiami, po drugiej stronie niż miejsce startu (nie robot: w progu cel przeskakiwałby tam i z powrotem)
  doorSpot() {
    const hz = this.hz, R = hz.odo, cfg = this.cfg; let best = null;
    for (const d of hz.doors || []) {
      if (d.bad) continue; const S = hz.trail[0] || R, a0 = (S.x - d.x) * d.nx + (S.z - d.z) * d.nz; if (Math.abs(a0) < 0.25) continue; const side = a0 > 0 ? -1 : 1;
      for (const L of [0.8, 0.6]) { const s = hz.map.route(R, { x: d.x + d.nx * side * L, z: d.z + d.nz * side * L }, { radius: cfg.robotW / 2 + 0.02, under: cfg.under }); if (!s || ((s.x - d.x) * d.nx + (s.z - d.z) * d.nz) * side < 0.45) continue; let len = 0; for (let i = 1; i < s.path.length; i++) len += Math.hypot(s.path[i].x - s.path[i - 1].x, s.path[i].z - s.path[i - 1].z); if (!best || len < best.len) best = { ...s, len, hidden: 0, door: d }; break; }
    }
    return best;
  }
  // czy robot przejechał już przez któreś przejście i jest co najmniej 0,5 m za nim
  throughDoor(now) {
    const hz = this.hz, T = hz.trail, R = hz.odo; if (!hz.doors || now - (hz.thruT || 0) < 300) return null; hz.thruT = now;
    for (const d of hz.doors) { if (d.bad) continue; const al = (p) => (p.x - d.x) * d.nx + (p.z - d.z) * d.nz, la = (p) => Math.abs((p.x - d.x) * d.nz - (p.z - d.z) * d.nx), a = al(R); if (Math.abs(a) < 0.5) continue; for (let i = T.length - 1; i > 0; i--) if (al(T[i]) * al(T[i - 1]) <= 0 && la(T[i]) < d.w / 2 + 0.1) { if (al(T[0]) * a < 0) return d; break; } }
    return null;
  }

  // przejechał próg: rozejrzyj się i sprawdź na mapie, czy to naprawdę osobne miejsce; jeśli jest objazd albo to ciasna wnęka, szukaj dalej
  enterRoom(ctx) {
    const { now, out } = ctx, hz = this.hz, D = hz.enter; this.detail = "patrzę, czy to inny pokój";
    if (this.enterYaw == null) { this.enterYaw = 1; this.searched = 0; this.sub = "look"; this.phaseT = now; this.yawStart = ctx.yaw; hz.enterSub = "look"; } else this.sub = hz.enterSub;
    const r = this.look(ctx); hz.enterSub = this.sub; this.sub = "enter"; if (r !== "done") return r;
    const m2 = hz.map.beyond(D, hz.odo, hz.trail[0]), ok = m2 >= 1.8; this.ev("room", { ok, m2: +m2.toFixed(1), door: [+D.x.toFixed(2), +D.z.toFixed(2)], w: +D.w.toFixed(2), sec: Math.round((now - this.t0) / 1000), map: hz.map.ascii(hz.odo, null, D) });
    if (ok) return out("stop", "Jestem w innym pokoju!", true);
    D.bad = true; this.visited.push({ x: hz.odo.x, z: hz.odo.z }); this.sub = "next"; return out("stop");
  }
  /* ---------- przeszkoda na drodze (zwiedzanie bez AR): stań i popatrz, zapamiętaj „tędy nie”, zerknij na boki, objedź ---------- */
  tour() { return !!(this.hz && this.hz.map.wide); }
  // silniki pchały, a obraz stoi: robot się o coś oparł. Cofnij licznik drogi do miejsca sprzed pchnięcia i potraktuj to jak przeszkodę, której nie widać.
  unmoved(u, now, yaw) {
    const hz = this.hz, q = hz.hist.find((h) => h.t >= u.since) || hz.hist[0]; if (!q) return; const d = Math.hypot(q.x - hz.odo.x, q.z - hz.odo.z); this.shiftOdo(q.x - hz.odo.x, q.z - hz.odo.z); for (const h of hz.hist) if (h.t > u.since) { h.x = q.x; h.z = q.z; } hz.moved = 0;
    this.ev("unmoved", { push: Math.round(u.push), back: +d.toFixed(2), gap: Number.isFinite(hz.gap) ? +hz.gap.toFixed(2) : null }); if (!this.tour() || this.un) return;
    if (this.av && this.av.step === "back") return;
    // z przodu wolno, a koła stoją: pewnie próg albo brzeg dywanu. Raz w danym miejscu: cofnij się i weź rozpęd.
    const K = hz.kicks || (hz.kicks = []), here = K.some((k) => Math.hypot(k.x - hz.odo.x, k.z - hz.odo.z) < 0.6); if (this.av && this.av.step === "kick") hz.kickFail = (hz.kickFail || 0) + 1;
    const man = (hz.menAt || []).some((q) => now - q.t < 60000 && Math.hypot(q.x - hz.odo.x, q.z - hz.odo.z) < 1.6) || hz.map.bans.some((q) => q.man);   // przy ludziach nigdy nie bierze rozpędu
    if (u.straight !== false && !man && hz.gap > 0.6 && !here && (hz.kickFail || 0) < 2) { K.push({ x: hz.odo.x, z: hz.odo.z }); this.ev("kick", {}); this.av = { step: "run", t: now, yaw }; return; }
    this.av = { step: "ban", t: now, yaw, hit: true };
  }
  // zapas planowania trasy: zwykle 2 cm z każdej strony; gdy zostały już tylko wąskie przejazdy – bez zapasu (także w drodze powrotnej, żeby umiał stamtąd wyjechać)
  roomy() { return this.cfg.robotW / 2 + (this.hz && this.hz.map.snug ? 0 : 0.02); }
  avoid(ctx) {
    const { now, yaw } = ctx, hz = this.hz, cfg = this.cfg, A = this.av, D = hz.lastDepth, F = [-Math.sin((yaw * Math.PI) / 180), -Math.cos((yaw * Math.PI) / 180)];
    if (A.step === "run") { this.detail = "cofam się, żeby wziąć rozpęd"; if (now - A.t < 650) return "back"; if (now - A.t < 850) return "stop"; A.step = "kick"; A.t = now; }
    if (A.step === "kick") {
      this.detail = "biorę rozpęd"; if (now - A.t > 1200 && ctx.inp.still) { this.unmoved({ since: ctx.inp.still, push: 0 }, now, yaw); if (this.av && this.av.step === "ban") return "stop"; }   // rozpęd nic nie dał: tędy nie
      if (now - A.t > 1200 || hz.gap < 0.3) { this.av = null; hz.avT = now; return null; }
      const e = -wrapDeg(A.yaw - this.yawLead), w = Math.max(-0.1, Math.min(0.1, e * 0.01)); this.motor = { l: +(0.85 + w).toFixed(2), r: +(0.85 - w).toFixed(2) }; return "slow";
    }
    if (A.step === "think") {   // spokojnie: trzy świeże pomiary na postoju, zamiast decyzji z jednego
      this.detail = "coś stoi na drodze, przyglądam się"; if (hz.depthN !== A.n) { A.n = hz.depthN; if (D.t > A.t + 150) A.g.push(hz.gap); }
      const G = A.g, n = G.length, clear = n >= 2 && G.slice(-2).every((g) => g > 0.6), shut = n >= 2 && G.every((g) => g < 0.3);
      if (n < 3 && !clear && !shut && now - A.t < 2600) return "stop";   // zgodne dwa pomiary wystarczą, przy sprzecznych potrzebny trzeci
      if (A.g.length >= 2 && A.g.slice(-2).every((g) => g > 0.45) && !A.man) { this.av = null; this.ev("avoid", { why: "pomyłka", g: A.g.map((g) => (Number.isFinite(g) ? +g.toFixed(2) : null)) }); return null; }   // jednak wolne
      A.step = "ban";
    }
    if (A.step === "ban") {
      const near = [hz.odo.x + F[0] * 0.38, hz.odo.z + F[1] * 0.38];   // droga powrotna przez ciasne miejsce, którym już raz przejechał: nie zamykaj jej, tylko cofnij się i ustaw na wprost jeszcze raz
      if (this.sub === "home" && hz.map.snug && !A.man && !A.hit && (hz.retry = hz.retry || 0) < 4 && hz.trail.some((q) => Math.hypot(q.x - near[0], q.z - near[1]) < 0.3)) { hz.retry++; hz.lined = []; hz.line = null; hz.lineT = 0; hz.spot = null; this.av = null; hz.avT = now; hz.backT = now; hz.backN = hz.depthN; this.ev("avoid", { why: "jeszcze raz", n: hz.retry, odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)] }); return "back"; }
      const men = hz.men && now - hz.men.t < 3000 ? hz.men.p.filter((q) => Math.hypot(q[0] - hz.odo.x, q[1] - hz.odo.z) < 1.1) : []; let b;
      if ((A.man || men.length) && !A.hit) {   // człowiek: zakaz tam, gdzie go widać, ale tylko na chwilę – pewnie się przesunie
        const P = men.length ? men : [[hz.odo.x + F[0] * 0.4, hz.odo.z + F[1] * 0.4]], cx = P.reduce((s, q) => s + q[0], 0) / P.length, cz = P.reduce((s, q) => s + q[1], 0) / P.length; b = hz.map.ban(cx, cz, Math.min(0.4, Math.max(0.2, ...P.map((q) => Math.hypot(q[0] - cx, q[1] - cz) + 0.04))), now + 45000, true);
      } else { const d = (cfg.camFwd || 0) + (A.hit ? 0.17 : Math.max(0.2, Math.min(0.4, Number.isFinite(hz.gap) ? hz.gap + 0.08 : 0.3))); b = hz.map.ban(hz.odo.x + F[0] * d, hz.odo.z + F[1] * d, 0.13, now + 150000); const again = A.hit && (hz.hitP || []).some((q) => Math.hypot(q.x - b.x, q.z - b.z) < 0.75); if (A.hit) (hz.hitP || (hz.hitP = [])).push({ x: b.x, z: b.z }); if (A.hit) for (const o of again ? [-0.7, -0.46, -0.22, 0.22, 0.46, 0.7] : [-0.22, 0.22]) hz.map.bans.push({ x: hz.odo.x + F[0] * d - F[1] * o, z: hz.odo.z + F[1] * d + F[0] * o, r: 0.12, until: now + (again ? 150000 : 60000), man: false, n: 0 }); }   // kamera tego nie widziała, więc nie wiadomo, jak szerokie: na minutę zamknij też boki, a po drugim stuknięciu obok (szyba) cały szeroki pas
      this.ev("avoid", { why: A.hit ? "oparł się" : b.man ? "człowiek" : "przeszkoda", at: [+b.x.toFixed(2), +b.z.toFixed(2)], r: +b.r.toFixed(2), n: b.n, odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)] });
      A.step = "back"; A.t = now; A.yaw0 = yaw;
    }
    if (A.step === "back") {   // miejsce na obrót
      this.detail = "cofam się kawałek"; if (now - A.t < (A.hit ? 700 : 500)) return "back";
      const P = hz.peekP; if (P && now - P.t < 12000 && Math.hypot(P.x - hz.odo.x, P.z - hz.odo.z) < 0.35) return this.avoided(now); hz.peekP = { t: now, x: hz.odo.x, z: hz.odo.z };
      A.step = "peek"; A.i = 0; A.at = 0; const goal = this.sub === "home" ? { x: 0, z: 0 } : hz.spot, r = goal && hz.map.route(hz.odo, goal, { radius: this.roomy(), under: cfg.under }), ok = r && r.path.length > 4 && Math.hypot(r.x - goal.x, r.z - goal.z) < 0.5, rel = ok ? wrapDeg(this.bearingTo(this.pathTarget(r.path, 0.45)) - yaw) : null;
      if (ok && hz.map.seenPath(r.path)) { this.ev("detour", { rel: Math.round(rel), len: +r.path.reduce((q, p, i) => q + (i ? Math.hypot(p.x - r.path[i - 1].x, p.z - r.path[i - 1].z) : 0), 0).toFixed(1) }); return this.avoided(now); }   // mapa zna już objazd: jedź, bez zerkania na boki
      const s = rel != null && Math.abs(rel) > 12 ? Math.sign(rel) : ctx.freerTurn() === "turnLeft" ? 1 : -1; A.side = [s * (rel != null ? Math.max(40, Math.min(90, Math.abs(rel))) : 45)]; if (hz.map.unseen(hz.odo.x, hz.odo.z, yaw - s * 50, 1.2)) A.side.push(-s * 45);   // druga strona tylko, gdy jeszcze jej nie widział
    }
    this.detail = "szukam objazdu"; const mv = A.at ? null : this.turnToB(A.yaw0 + A.side[A.i], 9); if (mv && now - A.t < 9000) return mv; if (!A.at) A.at = now;
    if (D.t < A.at + 120 && now - A.at < 1500) return "stop";
    if (A.i === 0 && A.side.length > 1 && !(hz.gap > 0.75)) { A.i = 1; A.at = 0; A.t = now; return "stop"; }   // po tej stronie ciasno: zerknij też na drugą
    return this.avoided(now);
  }
  sorry(now) { if (!(now - this.sorryT < 15000)) { this.sorryT = now; this.navSay = "Stoisz mi na drodze."; } }
  avoided(now) { this.av = null; this.hz.avT = now; return "replan"; }
  // po ominięciu: nowa trasa; ten sam cel zablokowany trzeci raz = odpuść go
  afterAvoid(ctx) {
    const { now, out } = ctx, hz = this.hz, s = hz.spot; hz.blockT = hz.backT = 0; hz.planT = -1e9; hz.planN = -1; hz.spot = null; if (this.sub === "home") { hz.homeN++; return out("stop"); }
    if (s) { const G = hz.goalF || (hz.goalF = []), o = G.find((q) => Math.hypot(q.x - s.x, q.z - s.z) < 0.6); if (o) o.n++; else G.push({ x: s.x, z: s.z, n: 1 }); if (o && o.n >= 3) { this.visited.push({ x: s.x, z: s.z, gave: !hz.map.snug }); if (s.door) s.door.bad = true; o.n = 0; this.ev("giveup", { goal: [+s.x.toFixed(2), +s.z.toFixed(2)] }); } }
    if (this.sub === "travel") this.phaseT = Math.max(this.phaseT, now - 12000); return out("stop");
  }
  lookFine(ctx) { this.hz.hunt = null; this.hz.fine = this.hz.fine || { k: 0, t: ctx.now, top: null }; this.hc = { i: 0, v: [], yaw0: ctx.yaw, at: 0, t: ctx.now, n: 6, S: [] }; }
  // Dokładny powrót: po rozejrzeniu się przykłada nowe pomiary do układu przeszkód zapamiętanego przy starcie (relocate.js), poprawia licznik,
  // podjeżdża i potwierdza wzrokiem. Gdy widok nie pasuje, próbuje następnego możliwego miejsca (najwyżej trzy).
  fineHome(ctx, end) {
    const { now, out } = ctx, hz = this.hz, H = hz.fine, cfg = this.cfg, L = hz.lastLook; this.detail = "ustalam, gdzie dokładnie jest start";
    if (L && L !== H.seen) {
      H.seen = L; H.go = null; const P0 = [], P = []; for (const q of hz.startS) planPoints(q.pts, q.x, q.z, q.yaw, P0); for (const q of L.S || []) planPoints(q.pts, q.x, q.z, q.yaw, P); const plan = H.plan || (H.plan = new StartPlan(P0)), m = P.length > 300 ? plan.match(P, H.top ? 0.8 : 2.4) : null, off = m ? Math.hypot(m.dx, m.dz) : 9;
      this.ev("relocate", { look: +L.m.toFixed(2), ...(m ? { dx: +m.dx.toFixed(2), dz: +m.dz.toFixed(2), s: +m.s.toFixed(2), gap: +m.gap.toFixed(2) } : {}), odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], k: H.k });
      const sureLook = L.m >= 0.62, near = Math.hypot(hz.odo.x + (m ? m.dx : 0), hz.odo.z + (m ? m.dz : 0));
      if (m && m.s > 0.25 && ((H.top && off < 0.45 && L.m > 0.42) || (L.ok && off < 1))) {   // drugie rozejrzenie się potwierdza: ostatnia mała poprawka
        this.shiftOdo(m.dx, m.dz); if (near < 0.22 || H.last) return end("Koniec zwiedzania, jestem dokładnie na starcie."); H.last = true; H.go = { t: now }; this.startMap();
      } else if (H.last || (H.top && sureLook)) return end("Koniec zwiedzania, jestem na starcie.");
      else {
        if (!H.top) { H.top = m ? m.top.filter((q) => q.s > 0.2).slice(0, 3) : []; H.used = { dx: 0, dz: 0 }; }
        const c = H.top[H.k++]; if (!c || now - H.t > 150000) return end(L.ok ? "Koniec zwiedzania, jestem na starcie." : "Koniec zwiedzania, jestem chyba blisko startu.");
        this.shiftOdo(c.dx - H.used.dx, c.dz - H.used.dz); H.used = c; H.go = { t: now }; this.startMap();
      }
    }
    if (!H.go) { this.lookFine(ctx); return out("stop"); }
    const d = Math.hypot(hz.odo.x, hz.odo.z); if (d < 0.12 || now - H.go.t > 25000) { if (H.last) return end("Koniec zwiedzania, jestem dokładnie na starcie."); this.lookFine(ctx); return out("stop"); }
    if (!H.go.path || now - H.go.pt > 1500) { H.go.pt = now; const r = hz.map.route(hz.odo, { x: 0, z: 0 }, { radius: this.roomy(), under: cfg.under }); H.go.path = r && Math.hypot(r.x, r.z) < 0.25 ? r : { x: 0, z: 0, path: [{ x: hz.odo.x, z: hz.odo.z }, { x: 0, z: 0 }] }; }
    const mv = this.followPath(H.go.path, ctx, 0.36); if (mv === "replan") { H.go.path = null; return out("stop"); } if (mv === "arrived") { if (H.last) return end("Koniec zwiedzania, jestem dokładnie na starcie."); this.lookFine(ctx); return out("stop"); } return out(mv);
  }
  // mapa okolicy startu z pomiarów zrobionych na początku (stara mapa jest przesunięta o błąd licznika)
  startMap() { const hz = this.hz; hz.map.forget(); for (const q of hz.startS) hz.map.integrate(q.pts, q.x, q.z, q.yaw, this.cfg.hfovDeg || 51); hz.trail = [{ x: hz.odo.x, z: hz.odo.z }]; hz.spot = null; hz.doors = []; hz.lastC = null; }
  // czy to start? Spójrz w cztery strony i porównaj z tym, co widział na początku. "yes" | "no" | ruch
  homeCheck(ctx) {
    const { now, yaw } = ctx, hz = this.hz, C = this.hc; this.detail = "poznaję, czy to start"; hz.hcT = now;
    if (!C.at) { const mv = this.turnToB(C.yaw0 + (360 / (C.n || 4)) * C.i, 9); if (mv && now - C.t < 5000) return mv; C.at = now; }
    if (C.S && !(hz.lastDepth.t > C.at + 150) && now - C.at < 1300) return "stop";
    if (hz.view && hz.view.t > C.at + 200) { const c = hz.home.match(hz.view.g, hz.view.yaw); if (c != null) C.v.push(c); } else if (now - C.at < 1200) return "stop";
    if (++C.i < (C.n || 4)) { C.at = 0; C.t = now; return "stop"; }
    const ok = isHome(C.v); this.ev("home-look", { ok, v: C.v.map((x) => +x.toFixed(2)), odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], yaw: Math.round(yaw) }); this.hc = null; hz.lastLook = { ok, m: C.v.length ? C.v.reduce((q, x) => q + x, 0) / C.v.length : 0, S: C.S || null }; return ok ? "yes" : "no";
  }
  // droga własnym śladem do P: najkrótsza po punktach, w których robot już był (skróty, gdy ślad się przecina)
  trailPath(P) {
    const T = this.hz.trail, n = T.length, o = this.hz.odo; if (n < 2) return null; const D = new Float32Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), done = new Uint8Array(n); let s = n - 1, bd = 9, e = 0, be = 9;
    for (let i = 0; i < n; i++) { const a = Math.hypot(T[i].x - o.x, T[i].z - o.z), b = Math.hypot(T[i].x - P.x, T[i].z - P.z); if (a <= bd) { bd = a; s = i; } if (b < be) { be = b; e = i; } } D[s] = 0; for (let i = 0; i < n; i++) if (i !== s && this.hz.map.banned(T[i].x, T[i].z, this.cfg.robotW / 2)) done[i] = 1;
    for (;;) { let k = -1; for (let i = 0; i < n; i++) if (!done[i] && D[i] < Infinity && (k < 0 || D[i] < D[k])) k = i; if (k < 0 || k === e) break; done[k] = 1; for (let i = 0; i < n; i++) if (!done[i]) { const d = Math.hypot(T[i].x - T[k].x, T[i].z - T[k].z); if ((Math.abs(i - k) === 1 || d < 0.22) && D[k] + d < D[i]) { D[i] = D[k] + d; from[i] = k; } } }
    if (!(D[e] < Infinity)) return null; const path = []; for (let k = e; k >= 0; k = from[k]) path.push({ x: T[k].x, z: T[k].z }); path.reverse(); return { x: T[e].x, z: T[e].z, path };
  }
  // koniec zwiedzania: wróć na start, w razie potrzeby kilkoma odcinkami, i powiedz, ile obejrzałeś
  goHome(ctx) {
    const { now, out } = ctx, hz = this.hz, cfg = this.cfg, d = Math.hypot(hz.odo.x, hz.odo.z), area = () => hz.map.freeArea().toFixed(0), end = (t) => { this.ev("explore-end", { area: +area(), stops: this.visited.length, home: +d.toFixed(2), sec: Math.round((now - this.t0) / 1000), map: hz.map.ascii(hz.odo, null, null) }); return out("stop", t, true); };
    if (this.sub !== "home") { this.sub = "home"; this.phaseT = now; hz.spot = null; hz.homeN = 0; if (hz.map.snug) hz.map.bans = hz.map.bans.filter((q) => q.man || (hz.hitP || []).some((h) => Math.hypot(h.x - q.x, h.z - q.z) < 0.35) || !hz.trail.some((t) => Math.hypot(t.x - q.x, t.z - q.z) < q.r + 0.05));   // tędy już przejechał, więc się da; zostają zakazy po oparciu się o coś i przy ludziach
      return out("stop", `Obejrzałem ${area()} metrów podłogi. Wracam.`); }
    const fine = cfg.preciseHome && hz.startS && hz.startS.length >= 5 && this.tour();
    if (this.hc) { const r = this.homeCheck(ctx); if (r !== "yes" && r !== "no") return out(r); if (fine) return this.fineHome(ctx, end); if (r === "yes") { this.shiftOdo(-hz.odo.x, -hz.odo.z); return end("Koniec zwiedzania, jestem na starcie."); } if (hz.homeEnd) return end("Koniec zwiedzania. Nie znalazłem drogi na start."); return out("stop"); }
    if (hz.fine) return this.fineHome(ctx, end);
    this.detail = "wracam na start"; if (d < 0.3) { if (!fine) return end("Koniec zwiedzania, jestem na starcie."); this.lookFine(ctx); return out("stop"); }   // dokładny powrót: sprawdź, czy to na pewno tu
    // licznik drogi może się mylić: gdy widok jest bardzo podobny do startu, sprawdź to w czterech kierunkach
    if (hz.home && hz.home.ref.length >= 5 && hz.view && hz.view !== hz.viewSeen && d < 3.5 && !this.av) { hz.viewSeen = hz.view; const c = hz.home.match(hz.view.g, hz.view.yaw); if (c > 0.82) { if (!(now - (hz.hcT || -1e9) < 12000)) { if (fine) { this.lookFine(ctx); return out("stop"); } this.hc = { i: 0, v: [], yaw0: ctx.yaw, at: 0, t: now }; return out("stop"); } } }
    if (now - this.phaseT > (fine && !hz.fine ? 60000 : 120000) || hz.homeN > (this.tour() ? 9 : 14)) { if (fine && !hz.fine) { this.lookFine(ctx); return out("stop"); } if (hz.home && hz.home.ref.length >= 5 && !hz.homeEnd) { hz.homeEnd = true; this.hc = { i: 0, v: [], yaw0: ctx.yaw, at: 0, t: now }; return out("stop"); } return end("Koniec zwiedzania. Nie znalazłem drogi na start."); }
    if (!hz.spot || (now - hz.planT > 1500 && !hz.onTrail)) {   // najpierw trasa z mapy; gdy mapa mówi „zamknięte”, wróć własnym śladem – tam na pewno się mieścił
      const r = { radius: this.roomy(), under: cfg.under }; hz.planT = now; hz.spot = hz.homeN < 6 ? hz.map.toward(hz.odo, { x: 0, z: 0 }, r) : null; hz.onTrail = false;
      if (!hz.spot || (d < 3.5 && Math.hypot(hz.spot.x, hz.spot.z) > 0.4)) { const t = this.trailPath({ x: 0, z: 0 }); if (t && t.path.length > 1) { hz.spot = t; hz.onTrail = true; } }
      if (!hz.spot && hz.map.bans.some((q) => q.man)) { this.detail = "nie mam objazdu, czekam"; return out("stop"); }   // jedyną drogę zajmuje człowiek
      if (!hz.spot) { hz.homeN++; return out("stop"); }
    }
    const mv = this.followPath(hz.spot, ctx, 0.5); if (mv === "arrived" || mv === "replan") { hz.spot = null; hz.homeN++; return out("stop"); } return out(mv);
  }
  spotSay(s) { const n = this.hz.map.nameFor(s, this.hz.seeker); return s.hidden < 0.6 && s.under ? `Chowam się pod: ${n || "tym czymś"}!` : n ? `Chowam się za: ${n}!` : "Chowam się za rogiem!"; }
  logSpot(type, s) { const hz = this.hz; this.ev(type, { spot: s ? [+s.x.toFixed(2), +s.z.toFixed(2)] : null, ...(s ? { hidden: s.hidden, under: s.under, len: +s.len.toFixed(1), unknown: s.unknown, score: +s.score.toFixed(2), name: hz.map.nameFor(s, hz.seeker) } : {}), odo: [+hz.odo.x.toFixed(2), +hz.odo.z.toFixed(2)], seeker: [hz.seeker.x, hz.seeker.z], depthN: hz.depthN }); }
  // Ciasne miejsce na trasie: najpierw stań na wprost niego, 40 cm przed wejściem, i obróć się w osi przejazdu. Wjazd pod kątem kończył się na krawędzi mebla.
  lineUp(s, ctx) {
    const { now, yaw } = ctx, hz = this.hz, m = hz.map, o = hz.odo, half = this.cfg.robotW / 2, to = (x, z) => this.bearingTo({ x: o.x + x, z: o.z + z }); let L = hz.line;
    if (L && now - L.t > 12000) L = hz.line = null;
    if (!L) {
      if (hz.lineT && now - hz.lineT < 300) return null; hz.lineT = now;
      const P = s.path; let q = null, len = 0, bi = 0, bd = 9; P.forEach((p, i) => { const d = Math.hypot(p.x - o.x, p.z - o.z); if (d < bd) { bd = d; bi = i; } });
      for (let i = bi + 1; i < P.length && len < 1.1; i++) { len += Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z); if (len < 0.2) continue; const c = m.clearance(P[i].x, P[i].z, 0.25); if (c < 0.2 && (!q || c < q.c - 0.02)) q = { c, i }; }
      if (!q || (hz.lined || []).some((k) => now - k.t < 15000 && Math.hypot(k.x - P[q.i].x, k.z - P[q.i].z) < 0.35)) return null;
      const A = P[Math.max(0, q.i - 4)], B = P[Math.min(P.length - 1, q.i + 4)], base = Math.atan2(B.x - A.x, B.z - A.z); let b = null;
      for (let a = -40; a <= 40; a += 5) for (const k of [-0.06, -0.03, 0, 0.03, 0.06]) { const f = base + a * Math.PI / 180, ux = Math.sin(f), uz = Math.cos(f), x = P[q.i].x + uz * k, z = P[q.i].z - ux * k; let c = 9; for (let e = -0.35; e <= 0.36; e += 0.07) c = Math.min(c, m.clearance(x + ux * e, z + uz * e, 0.25)); const v = c - Math.abs(a) * 0.0004; if (!b || v > b.v) b = { v, x, z, ux, uz }; }   // oś, w której po obu stronach zostaje najwięcej miejsca
      const off = [0, 0.05, -0.05, 0.08, -0.08][hz.retry || 0] || 0; b.x += b.uz * off; b.z -= b.ux * off;   // mapa myli się o kilka centymetrów: każda następna próba trochę obok poprzedniej
      const side = Math.abs((o.x - b.x) * b.uz - (o.z - b.z) * b.ux), along = (b.x - o.x) * b.ux + (b.z - o.z) * b.uz; (hz.lined || (hz.lined = [])).push({ x: b.x, z: b.z, t: now });
      if (along < 0.15) return null; if ((side < 0.05 && Math.abs(wrapDeg(to(b.ux, b.uz) - yaw)) < 12)) { L = hz.line = { t: now, x: o.x, z: o.z, ux: b.ux, uz: b.uz, gx: b.x, gz: b.z, step: "go" }; return "stop"; }   // już na wprost
      for (const D of [0.45, 0.38, 0.55, 0.3]) { const x = b.x - b.ux * D, z = b.z - b.uz * D, d = Math.hypot(x - o.x, z - o.z); if (m.clearance(x, z, 0.25) < half + 0.02 || (d > 0.1 && m.ahead(o.x, o.z, to(x - o.x, z - o.z), half, d) < d)) continue; L = hz.line = { t: now, x, z, ux: b.ux, uz: b.uz, gx: b.x, gz: b.z, step: "to" }; this.ev("line-up", { gap: [+b.x.toFixed(2), +b.z.toFixed(2)], from: [+x.toFixed(2), +z.toFixed(2)] }); break; }
      if (!L) return null;
    }
    if (L.step === "go") {   // prosto po osi, aż do wyjazdu po drugiej stronie; co mniej niż 28 cm przed nosem – normalna ocena przeszkody
      const al = (o.x - L.gx) * L.ux + (o.z - L.gz) * L.uz; if (al > 0.3 || hz.gap < 0.28) { hz.line = null; return null; }
      this.detail = "przejeżdżam przez wąskie"; return this.driveToward(to(L.gx + L.ux * (al + 0.35) - o.x, L.gz + L.uz * (al + 0.35) - o.z), { ...ctx, blocked: false, slowZone: true }, 0.3);
    }
    this.detail = "ustawiam się na wprost przejazdu"; const d = Math.hypot(L.x - o.x, L.z - o.z);
    if (L.step === "to") { if (d < 0.07 || (L.d != null && d > L.d + 0.04)) L.step = "turn"; else { L.d = Math.min(L.d ?? 9, d); const b = to(L.x - o.x, L.z - o.z); return hz.gap < 0.16 && Math.abs(wrapDeg(b - yaw)) < 28 ? ((L.step = "turn"), "stop") : this.driveToward(b, { ...ctx, blocked: false, slowZone: true }, 0.3); } }
    const mv = this.turnToB(to(L.ux, L.uz), 5); if (mv) return mv; L.step = "go"; hz.lined.at(-1).t = now; return "stop";
  }
  // punkt na trasie ok. look metrów przed robotem
  pathTarget(path, look) {
    const o = this.hz.odo; let bi = 0, bd = Infinity;
    path.forEach((q, i) => { const d = Math.hypot(q.x - o.x, q.z - o.z); if (d < bd) { bd = d; bi = i; } });
    for (let i = bi; i < path.length; i++) if (Math.hypot(path[i].x - o.x, path[i].z - o.z) >= look) return path[i];
    return path[path.length - 1];
  }
  // gdzie stoi szukający: z największego człowieka w kadrze (kierunek + odległość z położenia stóp albo głowy), inaczej ~1,5 m przed robotem
  setSeeker(inp, yaw, onlyDet = false) {
    const hz = this.hz, cfg = this.cfg, half = (cfg.hfovDeg || 51) / 2;
    const ps = (inp.dets || []).filter((d) => d.cls === CLS.person).sort((a, b) => b.h - a.h)[0];
    if (!ps && onlyDet) return;
    const b = ps ? (ps.yaw != null && inp.yawOk !== false ? ps.yaw : yaw) - ps.cx * half : yaw, dist = ps ? personDist(ps, cfg) : 1.5, r = (b * Math.PI) / 180;
    const S = { x: hz.odo.x - Math.sin(r) * dist, z: hz.odo.z - Math.cos(r) * dist }, err = ps ? 0.12 + 0.07 * dist * dist : 1.5;   // z daleka odległość jest zgadywana dużo gorzej
    // ten sam kierunek co dotąd: uśrednij wg pewności (raz dobrze zmierzone z bliska nie psuje się z daleka); inny kierunek = szukający się przeniósł
    if (hz.seeker && hz.seekerDet && Math.abs(wrapDeg(b - this.bearingTo(hz.seeker))) < 15 && Math.hypot(S.x - hz.seeker.x, S.z - hz.seeker.z) < 1.5) {
      const w = Math.max(0.02, Math.min(0.5, hz.seekerErr ** 2 / (hz.seekerErr ** 2 + err ** 2)));
      S.x = hz.seeker.x + w * (S.x - hz.seeker.x); S.z = hz.seeker.z + w * (S.z - hz.seeker.z); hz.seekerErr = Math.max(0.12, Math.min(hz.seekerErr, err));
    } else hz.seekerErr = err;
    hz.seeker = { x: +S.x.toFixed(2), z: +S.z.toFixed(2) }; hz.seekerDet = !!ps;
  }
  // kierunek (° jak yaw) z bieżącej pozycji odometrii do punktu
  bearingTo(pt) {
    const o = this.hz.odo, dx = pt.x - o.x, dz = pt.z - o.z;
    const b = (Math.atan2(-dx, -dz) * 180) / Math.PI, y = this.lastYaw || 0;
    return y + wrapDeg(b - y);
  }
  // meble z detekcji -> nazwy na mapie („Chowam się za: kanapa!”)
  addFurniture(inp) {
    const hz = this.hz, half = (this.cfg.hfovDeg || 51) / 2;
    for (const d of inp.dets || []) if (FURN_COCO[d.cls] && d.yaw != null && Math.abs(d.cx) < 0.8) hz.map.addLabel(FURN_COCO[d.cls], hz.odo.x, hz.odo.z, d.yaw - d.cx * half);
  }
  // jazda w kierunku b (° jak yaw): duży błąd – wolny obrót w miejscu, mały – łagodny łuk (dokładne moce kół)
  // Łuk zawadza kołem o rzecz z boku, której już nie widać (noga krzesła, człowiek)? Jedź prosto, aż ją miniesz. Tylko prostuje łuk, nigdy nie zatrzymuje.
  sideSafe(w, yaw) {
    const hz = this.hz; if (!hz || Math.abs(w) < 0.02) return w; const P = [], o = hz.odo, m = hz.map, r = m.res;
    for (let x = o.x - 0.45; x <= o.x + 0.45; x += r) for (let z = o.z - 0.45; z <= o.z + 0.45; z += r) { const c = m.cell(x, z); if (c >= 0 && (m.occ[c] > 35 || (m.over[c] > 10 && m.hi[c] < 1.2))) P.push([m.origin + (c % m.n + 0.5) * r, m.origin + (Math.floor(c / m.n) + 0.5) * r]); }
    if (hz.men && this.now - hz.men.t < 9000) for (const q of hz.men.p) if (Math.abs(q[0] - o.x) < 0.5 && Math.abs(q[1] - o.z) < 0.5) P.push(q);
    if (!P.length) return w; const R = this.cfg.robotW / 2 + 0.02, touch = (k) => { let x = o.x, z = o.z, y = yaw; for (let s = 0.04; s <= 0.32; s += 0.04) { y -= k * 0.04; const a = (y * Math.PI) / 180; x -= Math.sin(a) * 0.04; z -= Math.cos(a) * 0.04; const nx = x - Math.sin(a) * 0.075, nz = z - Math.cos(a) * 0.075; if (P.some((q) => Math.hypot(q[0] - x, q[1] - z) < R || Math.hypot(q[0] - nx, q[1] - nz) < R * 0.65)) return s; } return Infinity; };
    const arc = touch((w / 0.12) * 170); if (arc === Infinity) return w; for (const f of [0.5, 0]) if (touch((w / 0.12) * 170 * f) > arc + 0.05) return w * f; return w;
  }
  driveToward(b, ctx, vMax = 0.35) {
    if (this.turn) {   // najpierw obrót w miejscu do końca, potem jazda z łagodną poprawką – w logu przełączał się między nimi co 0,1 s i prawie nie jechał
      const e = -wrapDeg(b - this.yawLead);
      if (this.spin || Math.abs(e) > 28) { const mv = this.rot(e, { tol: 8 }); if (mv) { this.spin = true; return mv; } this.spin = false; }
      if (ctx.blocked) return "stop";
      const v = (ctx.slowZone ? 0.28 : vMax) * (1 - Math.min(0.4, Math.abs(e) / 70)), tour = !!(this.hz && this.hz.map.wide), W = tour ? 0.2 : 0.12, w0 = Math.max(-W, Math.min(W, e * (tour ? 0.011 : 0.009))), w = tour ? this.sideSafe(w0, ctx.yaw) : w0;   // zwiedzanie: mocniejsza poprawka, żeby nie ścinał zakrętów przy nogach stołu
      this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) }; return "slow";
    }
    const half = (this.cfg.hfovDeg || 51) / 2, err = Math.max(-2, Math.min(2, -wrapDeg(b - this.yawLead) / half));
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
        const ms = this.turn ? this.turnMs(60) : 1300, E = { left: ["turnLeft", ms], right: ["turnRight", ms], back: ["back", 1200], center: ["slow", 1200] }, e = E[d] || ["back", 1000];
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
    const err = wrap(Math.atan2(tgt.x - pose.x, -(tgt.z - pose.z)) - (this.poseLead || pose).heading);
    // przeszkoda tuż przed nami (głębia ARCore, ostrożna pamięć): zapamiętaj, krótki obrót w wolniejszą stronę, nowa trasa
    if (ctx.blocked && Math.abs(err) < 0.9) {
      if (now - c.stampT > 1500) { c.stampT = now; this.blockedN = (this.blockedN || 0) + 1; this.stampAhead(pose, Math.max(0.2, Math.min(inp.scan.front, 1))); }
      c.planT = -1e9; c.escape = { move: ctx.freerTurn(), until: now + (this.turn ? this.turnMs(40) : 600), label: "omijam" }; return "stop";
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

  turnMs(deg) { return Math.round((deg / this.turn.rate(0.4)) * 1000); }   // jak długo włączyć silniki, żeby obrócić się o deg°
  // kierowanie do punktu w pokoju według pozycji; zwraca ruch, błąd kąta i odległość
  steerTo(w, ctx, slowBelow = 1.0) {
    const pose = ctx.inp.pose, dx = w.x - pose.x, dz = w.z - pose.z, dist = Math.hypot(dx, dz);
    const err = wrap(Math.atan2(dx, -dz) - (this.poseLead || pose).heading);
    let move;
    if (Math.abs(err) > 1.2) move = err > 0 ? "turnRight" : "turnLeft";
    else if (Math.abs(err) > 0.45) move = err > 0 ? "turnRightSlow" : "turnLeftSlow";
    else if (Math.abs(err) > 0.15) move = err > 0 ? "forwardRight" : "forwardLeft";
    else move = ctx.slowZone || dist < slowBelow ? "slow" : "forward";
    if (this.turn && Math.abs(err) <= 0.45) { const v = ctx.slowZone || dist < slowBelow ? 0.35 : 0.55, w = Math.max(-0.13, Math.min(0.13, err * 0.35)); this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) }; }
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
    const errTo = () => wrap(Math.atan2(tg.x - pose.x, -(tg.z - pose.z)) - (this.poseLead || pose).heading);
    // głębia nic nie mówi (kamera za blisko mebla, zasłonięta): stoimy, nie jedziemy „na ślepo”
    if (inp.scan && inp.scan.blind) { this.detail = "nic nie widzę"; return "stop"; }
    if (s.phase === "turn") {
      const err = errTo(), mv = this.turn ? this.rot(err * 57.3, { tol: 6 }) : Math.abs(err) < 0.12 ? null : err > 0 ? "turnRight" : "turnLeft";   // z modelem: dopiero gdy stoi i patrzy, gdzie trzeba (zdjęcie w obrocie sprawdzało inny kierunek)
      if (!mv) {
        if (this.cfg.pathCheck) { s.phase = "check"; s.checkId = this.checkSeq = (this.checkSeq || 0) + 1; this.checkReq = { id: s.checkId }; this.checkRes = null; s.t = now; }
        else { s.phase = "drive"; s.start = { x: pose.x, z: pose.z }; }
      }
      else { this.detail = `${Math.round(Math.abs(err) * 57.3)}°`; return mv; }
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
    if (this.turn) {   // łagodna poprawka kursu: tym mocniej, im większy błąd, zamiast skręcania na stałe
      const v = ctx.slowZone || left < 0.3 ? 0.35 : 0.6, w = Math.max(-0.15, Math.min(0.15, err * 0.35)); this.motor = { l: +(v + w).toFixed(2), r: +(v - w).toFixed(2) }; return v < 0.5 ? "slow" : "forward";
    }
    if (Math.abs(err) > 0.25) return err > 0 ? "forwardRight" : "forwardLeft";   // tylko wyraźny zjazd z kursu
    return ctx.slowZone || left < 0.3 ? "slow" : "forward";
  }
}
