// Pozy z 17 punktów YOLO pose (układ COCO) i gra „Kotek mówi”. Czysta logika bez DOM i bez modelu.
// Punkt: [x, y, pewność] w pikselach obrazu, y rośnie w dół. Lewa/prawa = strona człowieka.
const P = { nose: 0, sl: 5, sr: 6, el: 7, er: 8, wl: 9, wr: 10, hl: 11, hr: 12, kl: 13, kr: 14 }, OK = 0.4;
export const SKELETON = [[5, 6], [5, 7], [7, 9], [6, 8], [8, 10], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [0, 5], [0, 6]];

// Jakie pozy przyjmuje jedna osoba: zbiór nazw. „arms” = widać ręce, więc brak pozy to naprawdę brak pozy.
export function poses(k) {
  const out = new Set(), q = (n) => (k[P[n]] && k[P[n]][2] >= OK ? k[P[n]] : null), sl = q("sl"), sr = q("sr"); if (!sl || !sr) return { set: out, arms: false };
  const S = [(sl[0] + sr[0]) / 2, (sl[1] + sr[1]) / 2], hl = q("hl"), hr = q("hr"), hip = hl && hr ? [(hl[0] + hr[0]) / 2, (hl[1] + hr[1]) / 2] : hl || hr, w = Math.abs(sl[0] - sr[0]);
  const T = Math.max(hip ? hip[1] - S[1] : 0, w * 1.15, 1), nose = q("nose"), ny = nose ? nose[1] : S[1] - 0.45 * T, d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) / T;   // T: długość tułowia = miara osoby
  const arm = (s, e, h, side) => {   // side: +1, gdy ta ręka jest w obrazie po prawej
    const W = q("w" + s), E = q("e" + s), H = q("h" + s), sh = s === "l" ? sl : sr;
    if (!W) return E && E[1] < sh[1] - 0.25 * T ? "up" : null;   // dłoń wyszła górą za kadr
    if (W[1] < ny - 0.3 * T) return "up";
    if (nose && d(W, [nose[0], nose[1]]) < 0.62 && W[1] < S[1] - 0.12 * T && E && (E[0] - W[0]) * side > 0.08 * T) return "head";
    if ((W[0] - sh[0]) * side > 0.62 * T && Math.abs(W[1] - sh[1]) < 0.42 * T) return "side";
    if (H && E && d(W, H) < 0.42 && (E[0] - W[0]) * side > 0.12 * T) return "hip";
    return "down";
  };
  const right = sl[0] >= sr[0] ? 1 : -1, a = arm("l", 0, 0, right), b = arm("r", 0, 0, -right), both = (x) => a === x && b === x;
  if (both("up")) out.add("up"); else if ((a === "up") !== (b === "up")) out.add("one");
  if (both("side")) out.add("side"); if (both("head")) out.add("head"); if (both("hip")) out.add("hip");
  const kl = q("kl"), kr = q("kr"), kn = kl && kr ? (kl[1] + kr[1]) / 2 : null; if (hip && kn != null && kn - hip[1] < 0.42 * T) out.add("squat");
  return { set: out, arms: a != null && b != null, legs: hip != null && kn != null };
}

// Czy osoba robi konkretną, zamówioną pozę: łagodniej niż przy zgadywaniu, bo wiemy, czego szukać (dzieci robią pozy niedbale, a punkty drżą).
export function fits(k, move) {
  if (poses(k).set.has(move)) return true;
  const q = (n) => (k[P[n]] && k[P[n]][2] >= 0.25 ? k[P[n]] : null), sl = q("sl"), sr = q("sr"); if (!sl || !sr) return false;
  const S = [(sl[0] + sr[0]) / 2, (sl[1] + sr[1]) / 2], hl = q("hl"), hr = q("hr"), hy = hl && hr ? (hl[1] + hr[1]) / 2 : (hl || hr || [0, 0])[1], w = Math.abs(sl[0] - sr[0]), T = Math.max(hy ? hy - S[1] : 0, w * 1.15, 1), nose = q("nose"), ny = nose ? nose[1] : S[1] - 0.45 * T, nx = nose ? nose[0] : S[0], right = sl[0] >= sr[0] ? 1 : -1;
  const arm = (s, side) => { const W = q("w" + s), E = q("e" + s), sh = s === "l" ? sl : sr, H = q("h" + s); return {
    up: W ? W[1] < ny - 0.05 * T && (!E || W[1] < E[1]) : !!E && E[1] < sh[1] - 0.1 * T, low: W ? W[1] > S[1] - 0.05 * T : !E || E[1] > sh[1],
    side: !!W && (W[0] - sh[0]) * side > 0.45 * T && Math.abs(W[1] - sh[1]) < 0.6 * T, head: !!W && Math.hypot(W[0] - nx, W[1] - ny + 0.15 * T) < 0.8 * T && W[1] < S[1] - 0.05 * T && (!E || (E[0] - sh[0]) * side > 0),
    hip: !!W && !!E && W[1] > S[1] + 0.35 * T && (E[0] - W[0]) * side > 0.05 * T && (E[0] - sh[0]) * side > 0.1 * T && (!H || Math.hypot(W[0] - H[0], W[1] - H[1]) < 0.65 * T) }; };
  const a = arm("l", right), b = arm("r", -right);
  if (move === "one") return (a.up && b.low) || (b.up && a.low);
  if (move === "squat") { const kl = q("kl"), kr = q("kr"); return !!hy && !!(kl || kr) && (kl && kr ? (kl[1] + kr[1]) / 2 : (kl || kr)[1]) - hy < 0.62 * T; }
  return a[move] && b[move];
}

export const MOVES = {
  up:    { say: "ręce do góry", icon: "🙌", name: "ręce w górze" },
  one:   { say: "jedna ręka do góry", icon: "🙋", name: "jedna ręka w górze" },
  side:  { say: "ręce na boki, jak samolot", icon: "✈️", name: "samolot" },
  head:  { say: "ręce na głowę", icon: "🙆", name: "ręce na głowie" },
  hip:   { say: "ręce na biodra", icon: "🕺", name: "ręce na biodrach" },
  squat: { say: "przysiad", icon: "🐸", name: "przysiad", legs: true },
};
const pick = (a, rnd) => a[Math.floor(rnd() * a.length) % a.length];

/* Ciało kotka na mordce: łokieć i łapka lewej strony ekranu (prawa = lustro względem x = 150), dy: o ile obniża się głowa z tułowiem, knee: kolano. */
export const BODY = { shoulder: [116, 204], hip: [130, 292], foot: [118, 366],
  down: { e: [92, 246], h: [84, 290] }, up: { e: [58, 160], h: [16, 34] }, side: { e: [66, 200], h: [14, 196] }, head: { e: [30, 128], h: [66, 58] }, hip_: { e: [62, 250], h: [118, 278] }, squat: { e: [80, 282], h: [72, 318], dy: 42, knee: [84, 336] } };
// stawy kotka w danej pozie: { l: {e, h}, r: {e, h}, dy, knee }
export function bodyFor(name) {
  const m = ([x, y]) => [300 - x, y], q = BODY[name === "hip" ? "hip_" : name] || BODY.down, one = name === "one", L = one ? BODY.up : q, R = one ? BODY.down : q;
  return { l: { e: L.e, h: L.h }, r: { e: m(R.e), h: m(R.h) }, dy: q.dy || 0, knee: q.knee || [122, 330] };
}

/* Kotek mówi: po „Kotek mówi: …” trzeba zrobić ruch, bez tych słów – nie wolno.
   intro -> ask (mówi polecenie i patrzy) -> note (wynik) -> znów ask; po 10 poleceniach koniec z liczbą gwiazdek. */
export class KotekMowi {
  constructor({ rnd = Math.random, now = 0, voice = false } = {}) {
    Object.assign(this, { rnd, voice, t0: now, round: 0, rounds: 10, stars: 0, empty: 0, over: false, last: null, trick: false, tricks: 0, people: [], seenT: now });
    this.set("intro", now, 7000); this.out = [{ mood: "happy", ms: 6000, sound: "chirp", say: "Kotek mówi! Stańcie dwa, trzy metry ode mnie. Róbcie to, co każę, ale tylko gdy powiem: kotek mówi." }];
  }
  set(phase, now, ms) { this.phase = phase; this.at = now; this.until = now + ms; this.hits = 0; this.heardT = 0; }
  take() { const o = this.out; this.out = []; return o; }
  touch() { return false; }
  frame() {}
  // wynik modelu: lista osób, każda to 17 punktów
  persons(list, now) {
    this.people = list.map(poses); const see = this.people.filter((p) => p.arms); if (see.length) this.seenT = now;
    if (this.over || this.phase !== "ask" || !this.heardT || now - this.heardT < 350) return;   // dopiero gdy polecenie wybrzmiało
    const m = this.move, does = list.filter((k, i) => this.people[i].arms || m === "squat" ? (this.trick ? this.people[i].set.has(m) : fits(k, m)) : fits(k, m) && !this.trick).length; this.does = does;
    if (this.trick) { if (does) this.hits++; else this.hits = 0; if (this.hits >= 2) this.note(now, { mood: "surprised", sound: "giggle", say: pick(["Mam was! Nie powiedziałem: kotek mówi!", "Ha! Nabrałem was!"], this.rnd) }); return; }
    if (does && does >= see.length / 2) this.hits++;   // wystarczy połowa osób: ktoś dorosły w tle nie psuje zabawy
    else if (!does) this.hits = 0;
    if (this.hits >= 2) { this.stars++; this.note(now, { mood: "love", sound: "ding", star: true, say: pick(["Brawo!", "Super!", "Świetnie!"], this.rnd) }); }
  }
  note(now, r) { this.set("note", now, 2600); this.out.push({ pose: r.star ? "up" : "down", ms: 2400, ...r }); }
  tick(now, { speaking = false } = {}) {
    if (this.over) return this.take();
    if (this.phase === "ask" && !this.heardT && (this.voice ? now > this.at + 500 && (!speaking || now > this.at + 7000) : now > this.at + 1200)) { this.heardT = now; this.until = now + (this.trick ? 2600 : Math.max(3500, 6000 - 250 * this.round)); }
    if (this.phase === "ask" && !this.heardT) return this.take();
    if (now < this.until || (speaking && now < this.until + 6000)) return this.take();
    if (this.phase === "ask") {
      if (now - this.seenT > 3000) { if (++this.empty >= 3) return this.end({ mood: "sad", ms: 2500, sound: "meow", say: "Nikogo nie widzę. Kończę zabawę." }); this.round--; this.note(now, { mood: "confused", sound: "chirp", say: "Nie widzę waszych rąk. Odsuńcie się trochę." }); this.until += 1500; return this.take(); }
      this.empty = 0;
      if (this.trick) { this.stars++; this.note(now, { mood: "happy", sound: "ding", star: true, say: pick(["Dobrze! Nie daliście się nabrać.", "Czujni jesteście!"], this.rnd) }); } else this.note(now, { mood: "sad", sound: "meow", say: "Za wolno! Spróbujmy jeszcze raz." });
      return this.take();
    }
    if (this.round >= this.rounds) return this.end({ mood: "love", ms: 6000, sound: "fanfare", win: true, say: `Koniec! Macie ${this.stars} ${this.stars === 1 ? "gwiazdkę" : this.stars > 1 && this.stars < 5 ? "gwiazdki" : "gwiazdek"} na ${this.rounds}.` });
    // następne polecenie: inne niż ostatnio i takie, którego nikt już nie robi; przysiad tylko, gdy widać nogi
    const busy = new Set(this.people.flatMap((p) => [...p.set])), legs = this.people.length > 0 && this.people.every((p) => p.legs);
    const C = Object.keys(MOVES).filter((m) => m !== this.last && !busy.has(m) && (!MOVES[m].legs || legs)); this.move = this.last = pick(C.length ? C : ["up", "side"], this.rnd);
    this.trick = this.round > 1 && this.tricks < 2 && this.rnd() < 0.4; this.tricks = this.trick ? this.tricks + 1 : 0; this.round++;
    const M = MOVES[this.move]; this.set("ask", now, 1e9); this.out.push({ mood: null, ms: 0, pose: this.move, big: M.icon, say: (this.trick ? "" : "Kotek mówi: ") + (this.trick ? M.say[0].toUpperCase() + M.say.slice(1) : M.say) + "!" });
    return this.take();
  }
  end(r) { this.over = true; this.out.push({ ...r, end: true }); return this.take(); }
}
