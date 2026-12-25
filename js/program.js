// „Zaprogramuj kotka”: klocki programu, trasa do narysowania i notatki „zapamiętaj, że…”. Czysta logika bez DOM i silników.
export const CELL = 0.3, MAX_STEPS = 24;   // jedna strzałka w przód = 30 cm
export const BLOCKS = {
  F: { icon: "⬆️", name: "do przodu 30 cm" }, L: { icon: "⬅️", name: "skręt w lewo" }, R: { icon: "➡️", name: "skręt w prawo" },
  U: { icon: "↩️", name: "zawróć" }, W: { icon: "💫", name: "kręć się" }, M: { icon: "🔊", name: "odezwij się" },
};
export const cleanSteps = (a) => (Array.isArray(a) ? a : []).filter((s) => BLOCKS[s]).slice(0, MAX_STEPS);
// punkty trasy z góry: start (0, 0) przodem do góry; zwraca [{x, y, h}] po każdym kroku (h w stopniach, + = w lewo)
export function route(steps) { let x = 0, y = 0, h = 0; const P = [{ x, y, h }]; for (const s of steps) { if (s === "F") { x -= Math.sin((h * Math.PI) / 180) * CELL; y += Math.cos((h * Math.PI) / 180) * CELL; } else if (s === "L") h += 90; else if (s === "R") h -= 90; else if (s === "U") h += 180; P.push({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, h }); } return P; }

/* ---------- notatki: tylko to, o co ktoś poprosił („zapamiętaj, że…”) ---------- */
const plain = (s) => String(s).toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
export class Notes {
  constructor(list = []) { this.list = (Array.isArray(list) ? list : []).filter((n) => n && n.text).slice(-50); }
  add(text, t = Date.now()) { const s = String(text || "").trim().replace(/[.\s]+$/, ""); if (s.length < 2) return null; const n = { text: s.slice(0, 200), t }; this.list = this.list.filter((q) => plain(q.text) !== plain(s)); this.list.push(n); if (this.list.length > 50) this.list.shift(); return n; }
  removeLast() { return this.list.pop() || null; }
  // query: „o babci” – pasują notatki z podobnym słowem (ten sam początek, bo po polsku końcówki się zmieniają)
  find(query = "") { const w = plain(query).split(" ").filter((q) => q.length > 2); if (!w.length) return this.list.slice(-3); const st = w.map((q) => q.slice(0, Math.max(3, q.length - (q.length > 6 ? 3 : 2)))); return this.list.filter((n) => plain(n.text).split(" ").some((q) => st.some((s) => q.startsWith(s)))).slice(-3); }
  say(query = "") { const f = this.find(query); if (!this.list.length) return "Jeszcze nic nie zapamiętałem. Powiedz: kotek, zapamiętaj, że, i dalej co chcesz."; if (!f.length) return "O tym nic nie pamiętam."; return "Pamiętam: " + f.map((n) => n.text).join(". ") + "."; }
}
