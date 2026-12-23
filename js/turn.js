// Obrót z opóźnieniem. Zmierzone w logach: po komendzie robot rusza dopiero po chwili, a po „stop” obraca się dalej (w AR ok. 0,4 s, czyli 35–60°;
// bez AR ok. 0,15 s). Model pamięta wysłane komendy i liczy, o ile robot jeszcze się obróci (lead), więc można puścić silniki wcześniej
// i dawkować małe kąty krótkim impulsem. Prędkość obrotu i opóźnienie poprawia sam po każdym obrocie.
const duty = (x) => (Math.abs(x) < 0.005 ? 0 : Math.sign(x) * (0.25 + 0.75 * Math.min(1, Math.abs(x))));   // jak w programie Pico (MIN_START 25%)
const wrap = (a) => ((a + 180) % 360 + 360) % 360 - 180;
export class TurnModel {
  // k: °/s przy pełnej mocy obu kół w przeciwne strony; tau: czyste opóźnienie (s); lag: rozpędzanie i hamowanie (s); scale: ustawiona prędkość obrotów / 40
  constructor({ k = 355, tau = 0.05, lag = 0.1, scale = 1, minPulse = 40 } = {}) { Object.assign(this, { k, tau, lag, scale, minPulse }); this.q = [{ t: -1e9, u: 0 }]; this.f = 0; this.t = null; this.sum = 0; this.acc = 0; this.ep = null; this.restT = 0; this.pulseEnd = -1e9; }
  // wysłana komenda (moce kół po przeliczeniu ustawień); pulse: ms, po których aplikacja sama wyśle stop
  command(now, l, r, pulse = 0) {
    while (this.q.length > 1 && this.q[this.q.length - 1].t >= now) this.q.pop();   // nowa komenda kasuje zaplanowany koniec impulsu
    const u = (duty(r) - duty(l)) / 2, last = this.q[this.q.length - 1]; if (Math.abs(last.u - u) > 1e-6) this.q.push({ t: now, u, arc: l * r > 0 });
    if (pulse) { this.q.push({ t: now + pulse, u: 0 }); this.pulseEnd = now + pulse; } else this.pulseEnd = -1e9;
    while (this.q.length > 2 && this.q[1].t < now - 1500) this.q.shift();
  }
  u(t) { let v = 0; for (const e of this.q) { if (e.t > t) break; v = e.u; } return v; }
  area(a, b) { let s = 0; for (let i = 0; i < this.q.length; i++) { const t0 = Math.max(a, this.q[i].t), t1 = Math.min(b, i + 1 < this.q.length ? this.q[i + 1].t : b); if (t1 > t0) s += this.q[i].u * (t1 - t0) / 1000; } return s; }
  // wołać w każdej klatce: yaw w ° (w lewo +)
  observe(now, yaw) {
    if (this.t == null || now - this.t > 1000 || now < this.t) { this.t = now; this.y = yaw; this.f = 0; this.ep = null; return; }
    for (let t = this.t; t < now; ) { const d = Math.min(10, now - t); t += d; this.f += (this.u(t - this.tau * 1000) - this.f) * Math.min(1, d / 1000 / Math.max(0.02, this.lag)); this.sum += this.f * d / 1000; }
    this.acc += wrap(yaw - this.y); this.y = yaw; this.t = now;
    const L = this.lead(now), moving = Math.abs(L) > 1.5 || Math.abs(this.u(now)) > 0;
    if (moving) {
      this.restT = 0; if (!this.ep) this.ep = { a: this.acc, s: this.sum, arc: false, stop: null };
      const e = this.ep; if (this.q.some((c) => c.arc && c.t > now - 600)) e.arc = true;
      if (Math.abs(this.u(now)) > 0) e.stop = null; else if (!e.stop) e.stop = { a: this.acc, L };
    } else if (this.ep) {
      if (!this.restT) this.restT = now;
      if (now - this.restT > 120) this.learn();
    }
  }
  learn() {
    const e = this.ep, real = this.acc - e.a, pred = this.k * (this.sum - e.s); this.ep = null; this.last = { real, pred }; if (e.arc || Math.abs(pred) < 4) return;
    const q = real / pred;
    if (Math.abs(pred) < 25) { if (q < 0.4) this.minPulse = Math.min(160, this.minPulse + 20); else if (q > 0.7 && this.minPulse > 40) this.minPulse -= 4; }   // za krótki impuls nie rusza robota z miejsca
    if (Math.abs(pred) > 15 && q > 0.4 && q < 2.2) this.k = Math.max(120, Math.min(900, this.k * (1 + 0.3 * (q - 1))));
    if (e.stop && Math.abs(e.stop.L) > 10) { const r = (this.acc - e.stop.a) / e.stop.L; if (r > 0.2 && r < 3) this.tau = Math.max(0, Math.min(0.5, this.tau + 0.25 * (r / Math.max(0.4, Math.min(2.2, q)) - 1) * (this.tau + this.lag))); }
  }
  // o ile stopni robot jeszcze się obróci, jeśli od teraz (albo po zaplanowanym impulsie) silniki staną; + = w lewo
  lead(now) { return this.k * (this.area(now - this.tau * 1000, Math.max(now, this.pulseEnd)) + this.lag * this.f); }
  settled(now) { return now > this.pulseEnd && Math.abs(this.u(now)) < 1e-6 && Math.abs(this.lead(now)) < 2; }
  rate(w) { return this.k * duty(w * this.scale); }   // °/s dla mocy w z tabeli ruchów
}
