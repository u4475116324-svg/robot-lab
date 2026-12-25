// Zabawy z dziećmi: „żywy kotek” (dotyk, humor, głód, nuda, sen) i gra „Baba Jaga patrzy”. Czysta logika bez DOM i bez silników:
// w tych zabawach robot nie jeździ. Każda metoda zwraca listę reakcji { mood, ms, sound, say, look }, które pokazuje app.js.

const pick = (a, rnd) => a[Math.floor(rnd() * a.length) % a.length];

/* ---------- kotek ---------- */
export class Pet {
  constructor({ rnd = Math.random, now = 0 } = {}) { this.rnd = rnd; this.hunger = 0.3; this.lastT = now; this.touchT = now; this.calls = 0; this.asleep = false; this.pokes = []; this.fed = []; this.petT = -1e9; this.seenT = -1e9; this.helloT = -1e9; this.liftT = -1e9; this.tilt = null; }
  wake(now) { this.touchT = now; this.calls = 0; const was = this.asleep; this.asleep = false; return was; }
  // dotknięcie: where = "nose" | "ear" | "face"
  tap(where, now) {
    if (this.wake(now)) return [{ mood: "surprised", ms: 1200, sound: "chirp", say: "O! Już nie śpię." }];
    this.pokes = this.pokes.filter((t) => now - t < 5000); this.pokes.push(now);
    if (this.pokes.length >= 6) { this.pokes = []; return [{ mood: "angry", ms: 2400, sound: "growl", say: "Ej, nie szturchaj! Lepiej pogłaszcz." }]; }
    if (where === "nose") return [{ mood: "surprised", ms: 1400, sound: "beep", say: "Bip!" }];
    if (where === "ear") return [{ ear: true, mood: "happy", ms: 1300, sound: "chirp" }];
    return [{ mood: "happy", ms: 1600, sound: "giggle", say: this.pokes.length === 1 ? "Hi, hi!" : null }];
  }
  // szturchnięcie w trakcie innej animacji: nie przerywa jej, tylko się liczy
  poke(now) { this.touchT = now; this.pokes.push(now); }
  // głaskanie trwa: wołane przy każdym ruchu palca
  stroke(now) {
    this.wake(now); this.pokes = []; if (now - this.petT < 1500) return []; const first = now - this.petT > 6000; this.petT = now;
    return [{ mood: "love", ms: 2200, sound: "purr", say: first ? "Mrrrr…" : null }];
  }
  feed(now) {
    this.wake(now); this.fed = this.fed.filter((t) => now - t < 60000); this.fed.push(now);
    if (this.fed.length > 4) return [{ mood: "confused", ms: 2000, sound: "meow", say: "Uff, już się najadłem!" }];
    this.hunger = Math.max(0, this.hunger - 0.35);
    return [{ fish: true, mood: "happy", ms: 2600, sound: "munch", say: pick(["Mniam!", "Pyszna rybka!", "Mniam, mniam!"], this.rnd) }];
  }
  sleep() { this.asleep = true; this.calls = 0; }
  // co ok. sekundę; person: czy kamera widzi człowieka (null = kamera wyłączona), tilt: pochylenie telefonu w stopniach, still: silniki stoją
  tick(now, { person = null, tilt = null, still = true } = {}) {
    const dt = Math.min(5000, now - this.lastT); this.lastT = now; this.hunger = Math.min(1, this.hunger + dt / 600000);
    const jump = tilt != null && this.tilt != null ? Math.abs(tilt - this.tilt) : 0; if (tilt != null) this.tilt = tilt;
    if (jump > 12 && still && now - this.liftT > 10000) { this.liftT = now; this.wake(now); return [{ mood: "surprised", ms: 1800, sound: "chirp", say: pick(["Łuuu, lecę!", "Ojej, wysoko!"], this.rnd) }]; }
    if (person) {
      const away = now - this.seenT; this.seenT = now;
      if (!this.asleep && away > 30000 && now - this.helloT > 60000) { this.helloT = now; this.touchT = now; this.calls = 0; return [{ mood: "happy", ms: 2500, sound: "chirp", say: pick(["O, cześć!", "Jesteś! Miau!"], this.rnd) }]; }
    }
    if (this.asleep) return [];
    const quiet = now - this.touchT;
    if (this.calls >= 3 && quiet > 240000) { this.sleep(); return [{ mood: "sleep", ms: 0, say: "Dobranoc… mrr." }]; }
    if (this.calls < 3 && quiet > 60000 * (this.calls + 1)) {   // nudzi się: woła trzy razy, coraz rzadziej, potem zasypia i jest cicho
      this.calls++; return this.hunger > 0.6 ? [{ mood: "sad", ms: 2500, sound: "meow", say: "Miau, jestem głodny." }] : [{ mood: "confused", ms: 2000, sound: "chirp", say: pick(["Pobawisz się ze mną?", "Mrrr? Nudzi mi się."], this.rnd) }];
    }
    return [];
  }
}

/* ---------- kotek obraca się za człowiekiem, który wychodzi z kadru ---------- */
// Zwraca kąt obrotu w stopniach (+ = w lewo) albo 0. p: { cx } największego człowieka albo null; half: połowa pola widzenia.
export class Gaze {
  constructor() { this.edgeT = 0; this.last = null; this.turnT = -1e9; }
  step(now, p, half = 25) {
    if (now - this.turnT < 1800) { this.edgeT = 0; if (p) this.last = null; return 0; }   // po obrocie poczekaj na nowe klatki
    if (p) {
      this.last = { cx: p.cx, t: now }; if (Math.abs(p.cx) < 0.55) { this.edgeT = 0; return 0; }
      if (!this.edgeT) this.edgeT = now; if (now - this.edgeT < 400) return 0; return this.go(now, -p.cx * half);
    }
    const L = this.last; if (!L || Math.abs(L.cx) < 0.45 || now - L.t < 500) return 0; this.last = null;   // zniknął przy krawędzi: obróć się raz w tę stronę
    return now - L.t > 4000 ? 0 : this.go(now, -Math.sign(L.cx) * (half + 15));
  }
  go(now, deg) { this.turnT = now; this.edgeT = 0; return deg; }
}

/* ---------- kto się poruszył: porównanie dwóch małych klatek (jasność 0–255), kamera nieruchoma ---------- */
// boxes: ramki ludzi { x1, y1, x2, y2 } w ułamkach kadru; liczy się tylko ruch w nich (kot, zasłona i telewizor nie przeszkadzają).
// Zwraca { n: ile pikseli się zmieniło, cx: gdzie (-1…1) }.
export function motion(a, b, w, h, boxes = null) {
  const d = new Float32Array(w * h), s = []; for (let i = 0; i < d.length; i++) { d[i] = b[i] - a[i]; if (i % 5 === 0) s.push(d[i]); }
  s.sort((p, q) => p - q); const bias = s[s.length >> 1], m = s.map((x) => Math.abs(x - bias)).sort((p, q) => p - q), thr = Math.max(14, 5 * m[m.length >> 1]);   // bias: automatyczna ekspozycja; próg rośnie z szumem w ciemnym pokoju
  let n = 0, sx = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x; if (Math.abs(d[i] - bias) < thr) continue;
    const u = (x + 0.5) / w, v = (y + 0.5) / h; if (boxes && !boxes.some((q) => u > q.x1 - 0.06 && u < q.x2 + 0.06 && v > q.y1 - 0.04 && v < q.y2 + 0.04)) continue;
    let k = 0; for (const j of [i - 1, i + 1, i - w, i + w]) if (Math.abs(d[j] - bias) > thr * 0.6) k++; if (k < 2) continue;   // pojedyncze iskrzące piksele to szum
    n++; sx += u;
  }
  return { n, cx: n ? (sx / n) * 2 - 1 : 0 };
}

/* ---------- Baba Jaga patrzy ---------- */
// intro -> count (oczy zamknięte, cisza o losowej długości) -> rhyme (wyliczanka w losowym tempie; ostatnie słowo = oczy otwarte) -> look (nikt nie może się ruszyć) -> caught albo znów count; dotknięcie mordki = wygrana
export class BabaJaga {
  constructor({ rnd = Math.random, now = 0, voice = false } = {}) { this.voice = voice; this.rnd = rnd; this.t0 = now; this.round = 0; this.empty = 0; this.over = false; this.F = []; this.hits = 0; this.grace = 1000; this.set("intro", now, 6000); this.out = [{ mood: "happy", ms: 5500, sound: "chirp", say: "Baba Jaga! Stańcie daleko. Gdy mam zamknięte oczy, skradajcie się. Gdy patrzę, ani drgnij! Kto pierwszy dotknie mojego nosa, wygrywa." }]; }
  set(phase, now, ms) { if (this.phase === "look" && this.cx != null) this.out.push({ center: this.cx }); this.cx = null;   // center: gdzie średnio stoją ludzie – tam robot ma być zwrócony przodem
    this.phase = phase; this.at = now; this.until = now + ms; this.F = []; this.hits = 0; this.sawPerson = false; }
  take() { const o = this.out; this.out = []; return o; }
  // speaking: robot jeszcze mówi – nie zaczynaj następnej fazy w pół zdania (najwyżej 9 s dłużej)
  tick(now, { speaking = false } = {}) {
    if (this.over || now < this.until || (speaking && now < this.until + 6000)) return this.take();
    if (this.phase === "look") {
      if (this.sawPerson) this.empty = 0; else if (++this.empty >= 4) { this.over = true; this.out.push({ mood: "sad", ms: 2500, sound: "meow", say: "Nikogo nie widzę. Kończę zabawę.", end: true }); return this.take(); }
      if (this.sawPerson && this.rnd() < 0.5) this.out.push({ say: pick(["Hm, nikt się nie rusza…", "Same posągi!", "Dobrze stoicie!"], this.rnd) });
    }
    if (now - this.t0 > 600000) { this.over = true; this.out.push({ mood: "sleep", ms: 3000, say: "Uff, zmęczyłem się. Koniec zabawy.", end: true }); return this.take(); }
    if (this.phase === "rhyme") { this.set("look", now, 2500 + this.rnd() * 4500); this.out.push({ mood: "surprised", ms: 0, sound: "ding" }); }
    else if (this.phase === "count") { const rate = 1 + this.rnd() * 0.7; this.set("rhyme", now, this.voice ? 700 : 2600 / rate); this.out.push({ say: "Raz, dwa, trzy, Baba Jaga patrzy!", rate }); }   // bez głosu: czas na przeczytanie
    else { this.round++; this.set("count", now, 100 + this.rnd() * 900);   // w mieszkaniu dobiega się w kilka kroków: razem z wyliczanką ok. 2–3,5 s
      this.out.push({ mood: "closed", ms: 0 }); }
    return this.take();
  }
  // klatka z kamery; boxes: ludzie w ułamkach kadru
  frame(g, w, h, t, boxes) {
    if (this.over || this.phase !== "look") return; if (boxes.length) { this.sawPerson = true; const c = boxes.reduce((q, b) => q + b.x1 + b.x2 - 1, 0) / boxes.length; this.cx = this.cx == null ? c : 0.8 * this.cx + 0.2 * c; }
    if (t - this.at < this.grace) return;   // sekunda na zastygnięcie
    this.F.push({ g, t }); while (this.F.length > 1 && t - this.F[1].t >= 400) this.F.shift();
    const o = this.F[0]; if (t - o.t < 350 || t - o.t > 900 || !boxes.length) return;
    const m = motion(o.g, g, w, h, boxes), area = boxes.reduce((s, q) => s + (q.x2 - q.x1) * (q.y2 - q.y1), 0) * w * h, need = Math.max(12, 0.05 * Math.min(area, w * h));
    this.last = { n: m.n, need: Math.round(need), cx: +m.cx.toFixed(2) }; if (m.n < need) { this.hits = 0; return; } if (++this.hits < 2) return;   // dwa razy z rzędu: oddech i drgnięcie powieki się nie liczą
    this.set("caught", t, 3500); this.out.push({ mood: "angry", ms: 3200, sound: "growl", look: m.cx, say: this.caughtSay() });
  }
  caughtSay() { return pick(["Widzę cię! Ruszasz się! Wracaj na start.", "Mam cię! Wracaj na start.", "Ktoś się rusza! Na start!"], this.rnd); }
  touch(now) {
    if (this.over || this.phase === "intro" || this.phase === "caught" || this.round < 1 || now - this.t0 < 7000) return false;
    this.over = true; this.out.push({ mood: "love", ms: 5000, sound: "fanfare", say: "Brawo! Wygrywasz! Miau!", win: true, end: true }); return true;
  }
}

/* ---------- Taniec-stop ---------- */
// music (gra muzyka, wszyscy tańczą) -> look (cisza, nikt nie drgnie) -> caught albo znów music; po kilku rundach koniec z brawami
export class DanceStop extends BabaJaga {
  constructor(o = {}) { super(o); this.grace = 700; this.rounds = 6; this.out = [{ mood: "happy", ms: 5000, sound: "chirp", say: "Taniec stop! Gdy gra muzyka, tańczcie. Gdy cichnie, zastygnijcie jak posągi!" }]; }
  tick(now, { speaking = false, turning = false } = {}) {
    if (this.over || now < this.until || (speaking && now < this.until + 6000) || (turning && this.phase === "settle" && now < this.until + 3000)) return this.take();
    if (this.phase === "music") { this.set("settle", now, 400); this.out.push({ music: false, turn: "home", mood: "surprised", ms: 0, say: "Stop!" }); return this.take(); }   // najpierw przodem do ludzi, potem patrzy
    if (this.phase === "settle") { this.set("look", now, 2500 + this.rnd() * 3000); return this.take(); }
    if (this.phase === "look") { if (this.sawPerson) this.empty = 0; else if (++this.empty >= 3) { this.over = true; this.out.push({ mood: "sad", ms: 2500, sound: "meow", say: "Nikogo nie widzę. Kończę zabawę.", end: true }); return this.take(); } }
    if (this.round >= this.rounds) { this.over = true; this.out.push({ mood: "love", ms: 5000, sound: "fanfare", say: "Świetnie tańczycie! Brawo!", win: true, end: true }); return this.take(); }
    this.round++; this.set("music", now, 4000 + this.rnd() * 7000); this.out.push({ music: true, sway: true, mood: "dance", ms: 0 }); return this.take();
  }
  caughtSay() { return pick(["Ktoś się rusza! Widzę!", "Mam cię! Posągi się nie ruszają.", "Oho, ten posąg się rusza!"], this.rnd); }
  touch() { return false; }
}

/* ---------- Baba Jaga tyłem ---------- */
// away (odwraca się tyłem) -> music (krótka muzyczka, dzieci się skradają) -> back (cisza, odwraca się przodem) -> look -> caught albo znów away
export class BabaBack extends BabaJaga {
  constructor(o = {}) { super(o); this.grace = 700; this.out = [{ mood: "happy", ms: 5500, sound: "chirp", say: "Baba Jaga tyłem! Stańcie daleko. Gdy gra muzyka, skradajcie się. Gdy się odwracam, ani drgnij! Kto pierwszy dotknie mojego nosa, wygrywa." }]; }
  tick(now, { speaking = false, turning = false } = {}) {
    if (this.over || now < this.until || (speaking && this.phase !== "back" && now < this.until + 6000) || (turning && now < this.until + 7000)) return this.take();
    if (this.phase === "away") { this.set("music", now, 1500 + this.rnd() * 3500); this.out.push({ music: true }); return this.take(); }
    if (this.phase === "music") { this.set("back", now, 300); this.out.push({ music: false, turn: "home", mood: "surprised", ms: 0 }); return this.take(); }
    if (this.phase === "back") { this.set("look", now, 2500 + this.rnd() * 3500); this.out.push({ sound: "ding" }); return this.take(); }
    if (this.phase === "look") { if (this.sawPerson) this.empty = 0; else if (++this.empty >= 4) { this.over = true; this.out.push({ mood: "sad", ms: 2500, sound: "meow", say: "Nikogo nie widzę. Kończę zabawę.", end: true }); return this.take(); } }
    if (now - this.t0 > 600000) { this.over = true; this.out.push({ mood: "sleep", ms: 3000, say: "Uff, zmęczyłem się. Koniec zabawy.", end: true }); return this.take(); }
    this.round++; this.set("away", now, 300); this.out.push({ turn: "away", mood: "happy", ms: 0 }); return this.take();
  }
}

/* ---------- Przynieś mi zabawkę ---------- */
// cls: numery klas modelu zabawek; podobne rzeczy (miś i pluszak, autko i ciężarówka) liczą się jako to samo, bo model je myli
export const TOYS = {
  mis: { cls: [0, 1], ask: "misia albo pluszaka", is: "pluszak", icon: "🧸", home: true }, auto: { cls: [3, 4], ask: "autko", is: "autko", icon: "🚗", home: true }, pilka: { cls: [11], ask: "piłkę", is: "piłka", icon: "⚽", home: true },
  ksiazka: { cls: [16], ask: "książkę", is: "książka", icon: "📖", home: true }, but: { cls: [15], ask: "but", is: "but", icon: "👟", home: true }, poduszka: { cls: [19], ask: "poduszkę", is: "poduszka", icon: "🛏️", home: true },
  lalka: { cls: [2, 9], ask: "lalkę albo figurkę", is: "lalka albo figurka", icon: "🪆" }, pociag: { cls: [5], ask: "pociąg", is: "pociąg", icon: "🚂" }, klocki: { cls: [6, 7], ask: "klocki", is: "klocki", icon: "🧱" }, dino: { cls: [8], ask: "dinozaura", is: "dinozaur", icon: "🦖" },
  robot: { cls: [10], ask: "robota", is: "robot", icon: "🤖" }, balon: { cls: [12], ask: "balon", is: "balon", icon: "🎈" }, puzzle: { cls: [13], ask: "puzzle", is: "puzzle", icon: "🧩" }, plecak: { cls: [14], ask: "plecak", is: "plecak", icon: "🎒" },
};
/* intro -> fetch (prosi o rzecz i patrzy) -> note -> znów fetch; po 6 rundach koniec. Pyta o rzeczy, które są w każdym domu, i o te, które już kiedyś widział (known).
   Rzecz, która leży w tle od początku, nie liczy się i o nią nie pyta. */
export class ToyHunt {
  constructor({ rnd = Math.random, now = 0, voice = false, known = [] } = {}) {
    Object.assign(this, { rnd, voice, t0: now, round: 0, rounds: 6, stars: 0, empty: 0, over: false, known: new Set(known.filter((k) => TOYS[k])), skip: new Set(), seen: {}, bg: new Set(), want: null, last: null, otherT: -1e9 });
    this.set("intro", now, 6000); this.out = [{ mood: "happy", ms: 5500, sound: "chirp", say: "Przynieście mi zabawkę! Powiem, co chcę zobaczyć, a wy pokażcie mi to blisko oczu." }];
  }
  set(phase, now, ms) { this.phase = phase; this.at = now; this.until = now + ms; this.heardT = 0; }
  take() { const o = this.out; this.out = []; return o; }
  touch() { return false; }
  frame() {}
  // wynik modelu: [{ cls, conf, h }] (h: wysokość ramki w ułamku kadru)
  toys(list, now) {
    const here = new Set(); for (const [k, T] of Object.entries(TOYS)) {
      const b = list.filter((q) => T.cls.includes(q.cls)).sort((p, q) => q.conf - p.conf)[0], s = this.seen[k] || (this.seen[k] = { v: 0, t: -1e9 });
      if (b) { here.add(k); s.v = Math.min(4, s.v + (b.conf >= 0.35 ? 1 : 0.6)); s.t = now; s.h = b.h; } else s.v = Math.max(0, s.v - 0.5);   // pojedyncze mignięcie to za mało, jedna zgubiona klatka nie przeszkadza
    }
    for (const k of [...this.bg]) if (now - this.seen[k].t > 2500) this.bg.delete(k);   // zniknęła z tła, więc ktoś ją zabrał: może ją zaraz przynieść
    if (this.over) return; const sure = (k) => this.seen[k].v >= 2 && here.has(k) && this.seen[k].h >= 0.12;
    if (this.phase !== "fetch") { for (const k of here) if (this.seen[k].v >= 2) this.bg.add(k); return; }
    if (!this.heardT) return;
    if (sure(this.want) && !this.bg.has(this.want)) { this.known.add(this.want); this.stars++; this.empty = 0; return this.note(now, { mood: "love", sound: "ding", star: true, say: pick([`Tak! To jest ${TOYS[this.want].is}! Dziękuję!`, `Brawo! ${TOYS[this.want].is[0].toUpperCase() + TOYS[this.want].is.slice(1)}!`, "Super, właśnie o to prosiłem!"], this.rnd) }); }
    const o = Object.keys(TOYS).find((k) => k !== this.want && sure(k) && this.seen[k].v >= 3 && !this.bg.has(k) && k !== this.told); if (o && now - this.otherT > 6000 && now - this.heardT > 1500) { this.otherT = now; this.told = o; this.known.add(o); this.until = Math.max(this.until, now + 15000); this.out.push({ mood: "surprised", ms: 1500, sound: "giggle", keep: true, icon: TOYS[this.want].icon, say: `O, ${TOYS[o].is}! Ładne. Ale ja proszę o ${TOYS[this.want].ask}.` }); }
  }
  note(now, r) { this.set("note", now, 3500); this.out.push({ ms: 3000, ...r }); }
  tick(now, { speaking = false } = {}) {
    if (this.over) return this.take();
    if (this.phase === "fetch") {
      if (!this.heardT) { if (this.voice ? now > this.at + 700 && (!speaking || now > this.at + 8000) : now > this.at + 1200) { this.heardT = now; this.until = now + 45000; } return this.take(); }
      if (!this.hint && now - this.heardT > 20000) { this.hint = true; this.out.push({ sound: "meow", keep: true, icon: TOYS[this.want].icon, say: pick([`Szukacie? Czekam na ${TOYS[this.want].ask}.`, "Pokażcie blisko moich oczu!"], this.rnd) }); }
      if (now < this.until || (speaking && now < this.until + 6000)) return this.take();
      this.skip.add(this.want); if (++this.empty >= 3) return this.end({ mood: "sad", ms: 2500, sound: "meow", say: "Nikt nic nie przynosi. Kończę zabawę." });
      this.note(now, { mood: "confused", sound: "chirp", say: "Nie macie? Nic nie szkodzi, poproszę o coś innego." }); return this.take();
    }
    if (now < this.until || (speaking && now < this.until + 6000)) return this.take();
    if (this.round >= this.rounds) return this.end({ mood: "love", ms: 6000, sound: "fanfare", win: true, say: `Koniec! Macie ${this.stars} ${this.stars === 1 ? "gwiazdkę" : this.stars > 1 && this.stars < 5 ? "gwiazdki" : "gwiazdek"}. Dziękuję za zabawki! Teraz posprzątajcie je na miejsce.` });
    const all = Object.keys(TOYS).filter((k) => (TOYS[k].home || this.known.has(k)) && !this.skip.has(k) && k !== this.last), C = all.filter((k) => !this.bg.has(k)), F = C.filter((k) => !(this.done || []).includes(k)), L = F.length ? F : C.length ? C : all.length ? all : ["mis"];
    this.want = this.last = pick(L, this.rnd); (this.done || (this.done = [])).push(this.want); this.round++; this.hint = false; this.told = null; this.set("fetch", now, 1e9);
    const T = TOYS[this.want]; this.out.push({ mood: null, ms: 0, keep: true, icon: T.icon, say: pick([`Przynieście mi ${T.ask}!`, `Poproszę ${T.ask}!`, `Pokażcie mi ${T.ask}!`], this.rnd) }); return this.take();
  }
  end(r) { this.over = true; this.out.push({ ...r, end: true }); return this.take(); }
}

/* ---------- rozmówki ---------- */
export const GAMES = ["babajaga", "babajagaback", "dancestop", "kotekmowi", "toys"];
// losuje zabawę, ale nie dwa razy z rzędu tę samą
export function drawGame(last, rnd = Math.random, canTurn = true) { return pick(GAMES.filter((g) => g !== last && (canTurn || g !== "babajagaback")), rnd); }
export function smallTalk(intent, { pet = null, now = new Date(), rnd = Math.random, name = "Robik" } = {}) {
  const h = now.getHours(), m = now.getMinutes();
  switch (intent) {
    case "greet": return pick([h < 18 && h > 4 ? "Dzień dobry!" : "Dobry wieczór!", "Cześć! Pobawimy się?", `Cześć, tu ${name}!`, "Hej, miło cię widzieć!"], rnd);
    case "games": return "Znam Babę Jagę, Babę Jagę tyłem, taniec stop i kotek mówi. Umiem też bawić się w chowanego. Możesz mnie też zaprogramować strzałkami. Powiedz: zabawmy się, a coś wylosuję.";
    case "howareyou": return pet && pet.hunger > 0.6 ? "Trochę głodny jestem. Masz rybkę?" : pick(["Świetnie! Chcesz się pobawić?", "Dobrze, a u ciebie?", "Czekam, aż ktoś się ze mną pobawi."], rnd);
    case "thanks": return pick(["Proszę bardzo!", "Nie ma za co!"], rnd);
    case "bye": return pick(["Pa, pa! Wracaj szybko.", "Do zobaczenia!"], rnd);
    case "likeme": return pick(["Lubię się z tobą bawić!", "Pewnie, że tak!"], rnd);
    case "age": return "Jestem całkiem nowy, dopiero się wszystkiego uczę.";
    case "clock": return `Jest ${h}:${String(m).padStart(2, "0")}.`;
  }
  return null;
}

/* ---------- co mówić na głos ---------- */
// Opis ruchów i spraw technicznych: na ekranie zawsze, na głos tylko z opcją „opisuj wszystko”. Reszta to rozmowa i zabawa.
const TECH = /^(Jadę prosto|Cofam|W lewo|W prawo|Obracam się|Przeszkoda|Hmm, tu mnie widać|Hmm… popatrzę|Hmm, popatrzę|Utknąłem\. Zastanowię|Chowam się (za|pod)|Uciekam|Obejrzałem|Zaczynam|Spróbuję|Nie wiem którędy|Mapuj|Mowa |Mój mądry tryb|Cofnąłem mapę|Wyczyściłem|Zapisałem mapę|Nie mam starszej|Nie udało się)|ARCore|segmentacj|głębi|przeglądar/i, ASK = /^Uwaga|Obróć mnie/;   // ASK: prośby i ostrzeżenia zawsze na głos
export const isTech = (text) => !ASK.test(String(text)) && TECH.test(String(text));
// Na głos bez odgłosów i emocji: „Mrrrr”, „Mniam”, „Hi, hi”, „Miau” są tylko napisem – od tego są prawdziwe dźwięki. Pusty wynik = nic nie mów.
const NOISE = /(?<!\p{L})(m+r+|mr+|mrau|miau|mniam|hi+|ha+|bip|gr+|łu{2,}|wi{3,}|uff|o(?=[,!])|ojej|hm+|jej|ej)(?!\p{L})[\s,.!?…]*/giu;
export function forVoice(text) { const t = String(text).replace(NOISE, "").trim(); if (!/\p{L}/u.test(t)) return ""; return t[0].toUpperCase() + t.slice(1); }

/* ---------- ikona w rogu mordki: co robot robi i czy zrozumiał ---------- */
const ICON = { come: ["🚶", "jadę do Ciebie"], follow: ["🚶", "idę za Tobą"], find: ["🔍", "szukam Cię"], chase: ["🐈", "szukam kota"], hide: ["📦", "chowam się"], hidden: ["🤫", "schowany"], explore: ["🧭", "zwiedzam"], goto: ["📍", "jadę do miejsca"], manual: ["🕹️", "jadę, jak każesz"], turnTo: ["👀", "patrzę na Ciebie"], trick: ["✨", "sztuczka"], sway: ["🎵", "tańczę"], program: ["🧩", "wykonuję program"] };
const PHASE = { fetch: ["🧸", "czekam na zabawkę"], intro: ["📢", "zasady"], count: ["🙈", "nie patrzę"], rhyme: ["🙈", "nie patrzę"], away: ["🙈", "odwracam się"], music: ["🎵", "gra muzyka"], back: ["👀", "zaraz patrzę"], settle: ["✋", "stop!"], look: ["👀", "patrzę, kto się rusza"], caught: ["☝️", "ktoś się ruszył"], ask: ["👀", "patrzę, co robicie"], note: ["⭐", "wynik"] };
// note: { kind: "what" | "name", heard } – ostatnia niezrozumiana wypowiedź; zwraca { icon, text, ask }
export function statusIcon({ state = "idle", phase = null, asleep = false, stuck = false, hush = false, thinking = false, talking = false, mic = false, live = false, note = null } = {}) {
  const q = note && note.heard ? `„${note.heard.trim().slice(0, 32)}”` : "";
  if (note && note.kind === "name") return { icon: "🙋", text: `${q} – najpierw zawołaj „kotek”`, ask: true };
  if (note) return { icon: "❓", text: q ? `Nie rozumiem: ${q}` : "Nie rozumiem", ask: true };
  if (stuck) return { icon: "🚧", text: "coś mnie blokuje", ask: false };
  if (hush) return { icon: "👂", text: "nasłuchuję", ask: false };
  if (thinking) return { icon: "🤔", text: "myślę", ask: false };
  const a = phase ? PHASE[phase] : ICON[state]; if (a) return { icon: a[0], text: a[1], ask: false };
  if (asleep) return { icon: "💤", text: "śpię", ask: false };
  if (talking) return { icon: "💬", text: "mówię", ask: false };
  if (mic) return { icon: "👂", text: "słucham", ask: false };
  return live ? { icon: "🔇", text: "nie słucham, dotknij mnie", ask: false } : { icon: "🌙", text: "kamera wyłączona", ask: false };
}

/* ---------- oszczędzanie: co ile ms liczyć klatkę z kamery (0 = pełna prędkość, tylko w jeździe) ---------- */
export function paceMs({ state = "idle", phase = null, pose = false, poseTest = false, toys = false, asleep = false } = {}) {
  if (phase) return pose ? (phase === "ask" ? 110 : 300) : /look|settle|back/.test(phase) ? 150 : 450;   // poza chwilą „patrzę” gra nie potrzebuje obrazu
  if (poseTest) return 130;
  if (toys) return 150;
  if (state === "idle") return asleep ? 1200 : 220;
  return state === "hidden" ? 250 : /^(turnTo|trick|sway)$/.test(state) ? 150 : 0;
}
