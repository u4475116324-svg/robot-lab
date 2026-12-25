// Nagrywanie krótkich dźwięków i odtwarzanie ich różnymi głosami. Nagrania zostają w telefonie (IndexedDB), nic nie jest wysyłane.
import { ac } from "./sounds.js?v=0.14.0";
export const VOICES = { normal: { icon: "🙂", rate: 1 }, cat: { icon: "🐱", rate: 1.55 }, bear: { icon: "🐻", rate: 0.68 }, back: { icon: "⏪", rate: 1, reverse: true } };
export const MAX_REC_MS = 8000;

// przytnij ciszę na początku i końcu, wyrównaj głośność; reverse: od tyłu. Zwraca nową tablicę próbek
export function tidy(x, rate, { reverse = false } = {}) {
  let peak = 0; for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i])); if (peak < 0.004) return new Float32Array(0);
  const thr = Math.max(0.01, peak * 0.06), pad = Math.round(rate * 0.06); let a = 0, b = x.length - 1; while (a < b && Math.abs(x[a]) < thr) a++; while (b > a && Math.abs(x[b]) < thr) b--;
  const o = Float32Array.from(x.subarray(Math.max(0, a - pad), Math.min(x.length, b + pad))), g = Math.min(8, 0.9 / peak); for (let i = 0; i < o.length; i++) o[i] *= g; return reverse ? o.reverse() : o;
}

export class Recorder {
  constructor() { this.rec = null; this.stream = null; }
  get busy() { return !!this.rec; }
  // nagrywa do stop() albo MAX_REC_MS; zwraca Blob
  async record() {
    if (this.rec) return null; const st = this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    return new Promise((ok, bad) => {
      const parts = [], r = this.rec = new MediaRecorder(st), end = () => { clearTimeout(this.tm); st.getTracks().forEach((t) => t.stop()); this.rec = this.stream = null; };
      r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); }; r.onstop = () => { const type = r.mimeType; end(); ok(new Blob(parts, { type })); }; r.onerror = (e) => { end(); bad(e.error || new Error("nagrywanie")); };
      r.start(); this.tm = setTimeout(() => this.stop(), MAX_REC_MS);
    });
  }
  stop() { if (this.rec && this.rec.state !== "inactive") this.rec.stop(); }
}

let playing = null;
export function stopPlay() { if (playing) { try { playing.stop(); } catch {} playing = null; } }
// odtwarza nagranie wybranym głosem; zwraca czas trwania w ms (0 = cisza w nagraniu)
export async function play(blob, voice = "normal") {
  const a = ac(), v = VOICES[voice] || VOICES.normal, d = await a.decodeAudioData(await blob.arrayBuffer()), x = tidy(d.getChannelData(0), d.sampleRate, { reverse: v.reverse }); if (!x.length) return 0;
  stopPlay(); const buf = a.createBuffer(1, x.length, d.sampleRate); buf.copyToChannel(x, 0); const n = playing = a.createBufferSource(); n.buffer = buf; n.playbackRate.value = v.rate; n.connect(a.destination); n.onended = () => { if (playing === n) playing = null; }; n.start(); return (x.length / d.sampleRate / v.rate) * 1000;
}

const db = () => new Promise((ok, bad) => { const r = indexedDB.open("robot-sounds", 1); r.onupgradeneeded = () => r.result.createObjectStore("s", { keyPath: "id" }); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
const tx = async (mode, f) => { const d = await db(); try { return await new Promise((ok, bad) => { const t = d.transaction("s", mode), q = f(t.objectStore("s")); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => bad(t.error); }); } finally { d.close(); } };
export const Sounds = { all: () => tx("readonly", (s) => s.getAll()), put: (o) => tx("readwrite", (s) => s.put(o)), del: (id) => tx("readwrite", (s) => s.delete(id)) };
