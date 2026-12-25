// Kocie dźwięki robione na bieżąco w przeglądarce (Web Audio) – bez plików, nic nie trzeba pobierać.
let ctx = null;
export function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}
function noiseBuffer(a, sec) {
  const b = a.createBuffer(1, Math.ceil(a.sampleRate * sec), a.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
const env = (g, t, a, peak, hold, rel) => {
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a);
  g.gain.setValueAtTime(peak, t + a + hold); g.gain.exponentialRampToValueAtTime(0.0001, t + a + hold + rel);
};

// „miau”: ton piłokształtny przez dwa filtry („formanty”), wysokość i barwa: mi → a → u
export function meow({ pitch = 1, sad = false, len = 0.7 } = {}) {
  const a = ac(), t = a.currentTime, o = a.createOscillator(), f1 = a.createBiquadFilter(), f2 = a.createBiquadFilter(), g = a.createGain(), m = a.createGain();
  o.type = "sawtooth";
  const p0 = 520 * pitch, p1 = (sad ? 640 : 820) * pitch, p2 = (sad ? 380 : 470) * pitch;
  o.frequency.setValueAtTime(p0, t); o.frequency.exponentialRampToValueAtTime(p1, t + len * 0.35); o.frequency.exponentialRampToValueAtTime(p2, t + len);
  for (const [f, q, a0, a1, a2] of [[f1, 6, 900, 1700, 800], [f2, 8, 2200, 2900, 1600]]) {
    f.type = "bandpass"; f.Q.value = q;
    f.frequency.setValueAtTime(a0, t); f.frequency.linearRampToValueAtTime(a1, t + len * 0.4); f.frequency.linearRampToValueAtTime(a2, t + len);
  }
  env(g, t, 0.06, 0.5, len * 0.55, len * 0.4);
  m.gain.value = 0.9;
  o.connect(f1); o.connect(f2); f1.connect(g); f2.connect(g); g.connect(m); m.connect(a.destination);
  o.start(t); o.stop(t + len + 0.1);
}

// „mrrr”: krótki trel w górę (pytające „mrr?”)
export function chirp() {
  const a = ac(), t = a.currentTime, o = a.createOscillator(), lfo = a.createOscillator(), lg = a.createGain(), g = a.createGain(), f = a.createBiquadFilter();
  o.type = "triangle"; o.frequency.setValueAtTime(420, t); o.frequency.exponentialRampToValueAtTime(900, t + 0.35);
  lfo.frequency.value = 32; lg.gain.value = 0.35; lfo.connect(lg); lg.connect(g.gain);
  f.type = "lowpass"; f.frequency.value = 2500;
  env(g, t, 0.03, 0.45, 0.25, 0.12);
  o.connect(f); f.connect(g); g.connect(a.destination);
  o.start(t); lfo.start(t); o.stop(t + 0.5); lfo.stop(t + 0.5);
}

// mruczenie: niski szum „pulsujący” ok. 25 razy na sekundę
export function purr(sec = 1.6) {
  const a = ac(), t = a.currentTime, n = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain(), am = a.createGain(), lfo = a.createOscillator(), lg = a.createGain();
  n.buffer = noiseBuffer(a, sec + 0.2); f.type = "lowpass"; f.frequency.value = 260; f.Q.value = 3;
  lfo.frequency.value = 24; lg.gain.value = 0.5; am.gain.value = 0.5; lfo.connect(lg); lg.connect(am.gain);
  env(g, t, 0.15, 1.4, sec - 0.4, 0.25);
  n.connect(f); f.connect(am); am.connect(g); g.connect(a.destination);
  n.start(t); lfo.start(t); n.stop(t + sec + 0.1); lfo.stop(t + sec + 0.1);
}

// warczenie (zabawowe, krótkie): niski ton + szum z drżeniem
export function growl(sec = 1.0) {
  const a = ac(), t = a.currentTime, o = a.createOscillator(), n = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain(), am = a.createGain(), lfo = a.createOscillator(), lg = a.createGain(), ng = a.createGain();
  o.type = "sawtooth"; o.frequency.setValueAtTime(85, t); o.frequency.linearRampToValueAtTime(110, t + sec * 0.6); o.frequency.linearRampToValueAtTime(80, t + sec);
  n.buffer = noiseBuffer(a, sec + 0.2); ng.gain.value = 0.25;
  f.type = "lowpass"; f.frequency.value = 650; f.Q.value = 2;
  lfo.frequency.value = 28; lg.gain.value = 0.4; am.gain.value = 0.6; lfo.connect(lg); lg.connect(am.gain);
  env(g, t, 0.1, 0.6, sec - 0.3, 0.2);
  o.connect(f); n.connect(ng); ng.connect(f); f.connect(am); am.connect(g); g.connect(a.destination);
  o.start(t); n.start(t); lfo.start(t); o.stop(t + sec + 0.1); n.stop(t + sec + 0.1); lfo.stop(t + sec + 0.1);
}

// „bip bip” – robotyczny akcent do żartów
export function beep() {
  const a = ac(), t = a.currentTime;
  for (const [dt, fr] of [[0, 880], [0.16, 1320]]) {
    const o = a.createOscillator(), g = a.createGain(); o.type = "square"; o.frequency.value = fr;
    env(g, t + dt, 0.01, 0.15, 0.07, 0.04); o.connect(g); g.connect(a.destination); o.start(t + dt); o.stop(t + dt + 0.15);
  }
}
export function unlockAudio() { try { ac(); } catch {} }
// krótkie melodyjki i odgłosy do zabaw: [opóźnienie s, częstotliwość Hz, długość s]
function notes(list, type = "triangle", vol = 0.3) { const a = ac(), t = a.currentTime; for (const [dt, fr, len] of list) { const o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.value = fr; env(g, t + dt, 0.01, vol, len * 0.5, len * 0.5); o.connect(g); g.connect(a.destination); o.start(t + dt); o.stop(t + dt + len + 0.1); } }
export function giggle() { notes([[0, 900, 0.07], [0.11, 1050, 0.07], [0.22, 920, 0.07], [0.33, 1120, 0.09]]); }
export function ding() { notes([[0, 1175, 0.12], [0.1, 1568, 0.35]]); }
export function fanfare() { notes([[0, 523, 0.14], [0.15, 659, 0.14], [0.3, 784, 0.14], [0.45, 1047, 0.3], [0.8, 784, 0.12], [0.93, 1047, 0.5]], "triangle", 0.4); }
export function munch() { const a = ac(), t = a.currentTime; for (let i = 0; i < 5; i++) { const n = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain(); n.buffer = noiseBuffer(a, 0.12); f.type = "bandpass"; f.frequency.value = 700 + (i % 2) * 500; f.Q.value = 1.5; env(g, t + 0.3 + i * 0.26, 0.01, 0.7, 0.03, 0.06); n.connect(f); f.connect(g); g.connect(a.destination); n.start(t + 0.3 + i * 0.26); } }
// prosta, wesoła muzyczka do „taniec-stop”: gra w kółko, dopóki nie wywołasz stopMusic()
let musicT = 0, musicG = null;
export function startMusic() {
  stopMusic(); const a = ac(), G = musicG = a.createGain(); G.gain.value = 0.35; G.connect(a.destination);
  const mel = [0, 4, 7, 4, 9, 7, 4, 2, 0, 4, 7, 12, 11, 7, 9, 7], bass = [0, 7, 5, 7], base = [262, 294, 330][Math.floor(Math.random() * 3)], step = 0.19 + Math.random() * 0.06; let i = 0, t = a.currentTime + 0.05;
  const tone = (fr, at, len, type, v) => { const o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.value = fr; env(g, at, 0.01, v, len * 0.4, len * 0.5); o.connect(g); g.connect(G); o.start(at); o.stop(at + len + 0.05); };
  const fill = () => { while (t < a.currentTime + 0.6) { tone(base * 2 ** (mel[i % 16] / 12), t, step, "triangle", 0.5); if (i % 4 === 0) tone(base / 2 * 2 ** (bass[(i >> 2) % 4] / 12), t, step * 2, "square", 0.16); i++; t += step; } };
  fill(); musicT = setInterval(fill, 200);
}
export function stopMusic() { clearInterval(musicT); musicT = 0; if (musicG) { try { musicG.gain.value = 0; musicG.disconnect(); } catch {} musicG = null; } }
