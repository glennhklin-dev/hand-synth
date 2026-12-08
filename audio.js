// Web Audio version of the Python synth: per-note oscillators + ADSR → one-pole lowpass → gain → soft clip.
import { SOUNDS } from "./engine.js?v=3";

const mtof = (n) => 440 * 2 ** ((n - 69) / 12);

export class Synth {
  constructor() {
    this.ctx = null; this.voices = new Map(); this.snd = 0; this.vol = 70; this.mute = false;
  }

  /** Must be called from a tap/click (iOS rule). */
  async start() {
    if (!this.ctx) {
      // iPhone silent switch: ask for the "playback" audio session so Web Audio isn't muted.
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: "interactive" });
      const c = this.ctx;
      this.bus = c.createGain();
      this.expr = c.createGain();                          // distance volume (1 = full)
      this.lfo = c.createOscillator(); this.lfo.frequency.value = 5.5;
      this.vibDepth = c.createGain(); this.vibDepth.gain.value = 0;   // in cents
      this.lfo.connect(this.vibDepth); this.lfo.start();
      this.out = c.createGain();
      this.pre = c.createGain(); this.pre.gain.value = 1 / 3;   // shaper input domain is ±1 → covers ±3
      this.shaper = c.createWaveShaper();
      const N = 2049, curve = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const y = ((i / (N - 1)) * 2 - 1) * 3;
        curve[i] = Math.max(-1, Math.min(1, (y * (27 + y * y)) / (27 + 9 * y * y)));
      }
      this.shaper.curve = curve;
      this.out.connect(this.pre).connect(this.shaper).connect(c.destination);
      this.waves = this._makeWaves();
      this._buildFilter();
      this._applyGain(true);
      this._silentLoop();
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
  }

  // Older iOS: playing an <audio> element switches the audio session to "playback" (ignores silent switch).
  _silentLoop() {
    if (navigator.audioSession) return;
    const sr = 8000, n = sr / 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
    const a = document.createElement("audio");
    a.src = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    a.loop = true; a.setAttribute("playsinline", ""); a.play().catch(() => {});
    this.silent = a;
  }

  _makeWaves() {
    const c = this.ctx, mk = (re, im) => c.createPeriodicWave(Float32Array.from(re), Float32Array.from(im), { disableNormalization: true });
    const H = 32;
    // Organ: sin + .5 sin2 + .3 sin3 + .15 sin4, × 0.6
    const organ = mk(new Array(5).fill(0), [0, 0.6, 0.3, 0.18, 0.09]);
    // Piano: triangle (4|ph-.5|-1) + .35 sin(2·) ; triangle = (8/π²) Σ cos(kθ)/k² (odd k)
    const pre = new Array(H).fill(0), pim = new Array(H).fill(0);
    for (let k = 1; k < H; k += 2) pre[k] = 8 / (Math.PI * Math.PI * k * k);
    pim[2] = 0.35;
    const piano = mk(pre, pim);
    // Chip: square ±0.7 → (4·0.7/π) Σ sin(kθ)/k (odd k)
    const sre = new Array(H).fill(0), sim = new Array(H).fill(0);
    for (let k = 1; k < H; k += 2) sim[k] = (4 * 0.7) / (Math.PI * k);
    const chip = mk(sre, sim);
    return [null, organ, piano, chip];
  }

  _buildFilter() {
    // Same one-pole lowpass as the Python (y += k·(x − y)), exact coefficients.
    const k = 1 - Math.exp((-2 * Math.PI * SOUNDS[this.snd][5]) / this.ctx.sampleRate);
    const f = this.ctx.createIIRFilter([k], [1, -(1 - k)]);
    if (this.filter) { this.bus.disconnect(); this.filter.disconnect(); }
    this.bus.connect(f).connect(this.expr).connect(this.out);
    this.filter = f;
  }

  _applyGain(instant) {
    if (!this.ctx) return;
    const g = this.mute ? 0 : SOUNDS[this.snd][6] * 0.22 * (this.vol / 100) ** 2;
    const p = this.out.gain, t = this.ctx.currentTime;
    p.cancelScheduledValues(t);
    if (instant) p.setValueAtTime(g, t); else p.setTargetAtTime(g, t, 0.02);
  }

  setSound(i) {
    if (i === this.snd) return;
    this.snd = i;
    if (!this.ctx) return;
    this._buildFilter(); this._applyGain();
    const held = [...this.voices.entries()].filter(([, v]) => v.gate).map(([n]) => n);
    for (const n of [...this.voices.keys()]) this._kill(n);   // rebuild held notes with the new sound
    this.setNotes(held);
  }
  /** depth 0..1 → up to ±45 cents, rate 5–6.5 Hz (deeper = a bit faster, like a player). */
  setVibrato(depth) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.vibDepth.gain.setTargetAtTime(45 * depth, t, 0.08);
    this.lfo.frequency.setTargetAtTime(5 + 1.5 * depth, t, 0.2);
  }
  /** g 0..1, smoothed so it never clicks */
  setExpression(g) { if (this.ctx) this.expr.gain.setTargetAtTime(g, this.ctx.currentTime, 0.06); }
  setVolume(v) { this.vol = v; this._applyGain(); }
  setMute(m) { this.mute = m; this._applyGain(); }

  _newVoice(n) {
    const c = this.ctx, f = mtof(n), env = c.createGain(); env.gain.value = 0;
    const oscs = [];
    if (this.snd === 0) {               // Pad: two saws, second detuned ×1.006, averaged
      for (const mul of [1, 1.006]) {
        const o = c.createOscillator(), g = c.createGain();
        o.type = "sawtooth"; o.frequency.value = f * mul; g.gain.value = 0.5; this.vibDepth.connect(o.detune);
        o.connect(g).connect(env); oscs.push(o);
      }
    } else {
      const o = c.createOscillator(); o.setPeriodicWave(this.waves[this.snd]); o.frequency.value = f; this.vibDepth.connect(o.detune);
      o.connect(env); oscs.push(o);
    }
    env.connect(this.bus);
    oscs.forEach((o) => o.start());
    return { env, oscs, gate: false, stopTimer: null };
  }

  _hold(p, t) {
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
    else { const v = p.value; p.cancelScheduledValues(t); p.setValueAtTime(v, t); }
  }

  _attack(v) {
    const [, att, dec, sus] = SOUNDS[this.snd], p = v.env.gain, t = this.ctx.currentTime;
    this._hold(p, t);
    // Python: exponential approach toward 1.15 with time-constant `att`, until it reaches 1.0
    const e0 = Math.min(p.value, 0.999), tHit = att * Math.log((1.15 - e0) / 0.15);
    p.setTargetAtTime(1.15, t, Math.max(att, 1e-4));
    p.setValueAtTime(1.0, t + tHit);
    if (dec > 0) p.setTargetAtTime(sus, t + tHit, dec);
    v.gate = true;
    if (v.stopTimer) { clearTimeout(v.stopTimer); v.stopTimer = null; }
  }

  _release(n, v) {
    const rel = SOUNDS[this.snd][4], p = v.env.gain, t = this.ctx.currentTime;
    this._hold(p, t);
    p.setTargetAtTime(0, t, rel);
    v.gate = false;
    v.stopTimer = setTimeout(() => this._kill(n), (rel * 9.2 + 0.1) * 1000);   // ≈ −80 dB
  }

  _kill(n) {
    const v = this.voices.get(n); if (!v) return;
    if (v.stopTimer) clearTimeout(v.stopTimer);
    v.oscs.forEach((o) => { try { o.stop(); this.vibDepth.disconnect(o.detune); } catch {} });
    v.env.disconnect(); this.voices.delete(n);
  }

  /** Same semantics as the Python set_notes(): held notes keep ringing, new ones attack, gone ones release. */
  setNotes(notes) {
    if (!this.ctx) return;
    for (const [n, v] of this.voices) if (v.gate && !notes.includes(n)) this._release(n, v);
    for (const n of notes) {
      let v = this.voices.get(n);
      if (!v) { v = this._newVoice(n); this.voices.set(n, v); }
      if (!v.gate) this._attack(v);
    }
  }
}
