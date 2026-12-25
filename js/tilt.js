// Pochylenie telefonu w chwili zrobienia zdjęcia. Uchwyt kołysze się przy ruszaniu i hamowaniu, a odległość na podłodze liczymy z kąta:
// 1° to ok. 7 cm na 1 m i 30 cm na 2 m. Żyroskop widzi szybkie kołysanie, czujnik grawitacji pilnuje, żeby wynik nie odpłynął
// (sam przy ruszaniu kłamie, bo przyspieszenie miesza mu się z grawitacją).
export class TiltFilter {
  constructor({ tau = 1.5, keep = 3000 } = {}) { this.tau = tau; this.keep = keep; this.reset(); }
  reset() { this.v = null; this.g = null; this.gT = 0; this.t = null; this.H = []; this.rate = 0; }
  gravity(t, deg) { this.g = deg; this.gT = t; if (this.v == null) { this.v = deg; this.t = t; } if (this.t == null || t - this.t > 300) { this.v = deg; this.t = t; this.push(t); } }   // bez żyroskopu: sama grawitacja
  // rate: °/s, + = kamera unosi się; calm: robot stoi albo jedzie równo (grawitacji można wtedy bardziej wierzyć)
  gyro(t, rate, calm = true) {
    if (this.v == null) return; const dt = Math.min(0.1, Math.max(0, (t - this.t) / 1000)); this.t = t; this.rate = rate; this.v += rate * dt; if (this.g != null && t - this.gT < 500) this.v += (this.g - this.v) * Math.min(1, dt / (calm ? this.tau : this.tau * 5)); this.push(t);
  }
  push(t) { this.H.push([t, this.v, this.rate]); while (this.H.length > 2 && t - this.H[0][0] > this.keep) this.H.shift(); }
  at(t) { const H = this.H; if (!H.length) return this.v; let b = H[H.length - 1]; for (let i = H.length - 1; i >= 0; i--) { if (Math.abs(H[i][0] - t) > Math.abs(b[0] - t)) break; b = H[i]; } return b[1]; }
  // największe odchylenie i prędkość kołysania od chwili t0
  swing(t0) { let lo = Infinity, hi = -Infinity, r = 0; for (const [t, v, w] of this.H) if (t >= t0) { lo = Math.min(lo, v); hi = Math.max(hi, v); r = Math.max(r, Math.abs(w)); } return hi >= lo ? { deg: hi - lo, rate: r } : null; }
}
