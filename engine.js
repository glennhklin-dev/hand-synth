// Hand Synth — gesture → chord logic (straight port of hand_synth_cam.py; no DOM, no audio).

export const SOUNDS = [ // name, attack, decay, sustain, release (s), cutoff Hz, gain
  ["Pad", 0.20, 0.0, 1.0, 0.60, 1600, 1.0],
  ["Organ", 0.008, 0.0, 1.0, 0.06, 8000, 0.8],
  ["Piano", 0.003, 1.4, 0.0, 0.30, 3500, 1.1],
  ["Chip", 0.003, 0.4, 0.65, 0.05, 5000, 0.55],
];
export const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
export const NICE_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
export const INSTRUMENTS = [["Concert", 0], ["Bb", 2], ["Eb", 9], ["F", 7]];

// finger patterns are "TIMRP" bit strings (Thumb Index Middle Ring Pinky)
export const ROOT_PAT = { "01000": 0, "01100": 2, "01110": 4, "01111": 5, "11111": 7, "10001": 9, "11000": 11 };
export const CHORDS = {
  maj: ["", [0, 4, 7]], min: ["m", [0, 3, 7]], dim: ["dim", [0, 3, 6]],
  aug: ["aug", [0, 4, 8]], maj7: ["maj7", [0, 4, 7, 11]], dom7: ["7", [0, 4, 7, 10]],
  m7: ["m7", [0, 3, 7, 10]], sus4: ["sus4", [0, 5, 7]], sus2: ["sus2", [0, 2, 7]],
  pow: ["5", [0, 7, 12]],
};
export const TYPE_PAT = { "00000": "maj", "01000": "min", "01100": "dim", "01110": "aug", "01111": "maj7",
  "11111": "dom7", "10001": "m7", "11000": "sus4", "10000": "sus2", "01001": "pow" };
const TYPE_BY_COUNT = { 0: "maj", 1: "min", 2: "dim", 3: "aug", 4: "maj7", 5: "dom7" };

const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => sum(a) / a.length;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm3 = (v) => Math.hypot(v[0], v[1], v[2]);

/** MediaPipe landmarks → {lm: 21x[x,y] normalised, P: 21x[x,y,z] in one scale}. aspect = height/width. */
export function toEntry(lms, aspect = 360 / 640) {
  return {
    lm: lms.map((p) => [p.x, p.y]),
    P: lms.map((p) => [p.x * 640, p.y * 640 * aspect, p.z * 640]),
  };
}

/** How far out the thumb is: d(4,17)/d(2,17), 3D. ~0.8 tucked, ~1.4 out. */
export function thumbScore(P) {
  return norm3(sub(P[4], P[17])) / (norm3(sub(P[2], P[17])) + 1e-6);
}
/** Angle (deg) at the thumb IP joint: ~0 straight, 60+ curled. */
export function thumbBend(P) {
  const u = sub(P[3], P[2]), v = sub(P[4], P[3]);
  const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (norm3(u) * norm3(v) + 1e-6);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}

/** Returns "TIMRP" string. thumbPrev: {Left, Right} hysteresis memory (mutated). */
export function fingersUp(lm, P, hand, CAL, thumbPrev) {
  const d = (a, b) => Math.hypot(lm[a][0] - lm[b][0], lm[a][1] - lm[b][1]);
  const c = CAL[hand] || {};
  let thr, m;
  if ("thumb_open" in c) { thr = (c.thumb_open + c.thumb_fist) / 2; m = 0.15 * (c.thumb_open - c.thumb_fist); }
  else { thr = 1.2; m = 0.05; }
  const sc = thumbScore(P);
  let t;
  if (sc > thr + m && thumbBend(P) < 70) t = 1;
  else if (sc < thr - m) t = 0;
  else t = thumbPrev[hand] || 0;
  thumbPrev[hand] = t;
  let s = String(t);
  for (const [tip, pip] of [[8, 6], [12, 10], [16, 14], [20, 18]]) s += d(tip, 0) > d(pip, 0) * 1.08 ? "1" : "0";
  return s;
}

/** Sign of index-knuckle vs pinky-knuckle side, -1..1; flips when the hand turns over. */
export function chirality(lm) {
  const a = [lm[5][0] - lm[0][0], lm[5][1] - lm[0][1]], b = [lm[17][0] - lm[0][0], lm[17][1] - lm[0][1]];
  return (a[0] * b[1] - a[1] * b[0]) / (Math.hypot(...a) * Math.hypot(...b) + 1e-6);
}

/** >0 palm to camera, <0 back. Defaults are for an UNmirrored (raw) camera feed, which is what the browser gives. */
export function palmDir(lm, hand, CAL) {
  const c = chirality(lm), k = CAL[hand] || {};
  if ("palm" in k && "back" in k) {
    const mid = (k.palm + k.back) / 2, half = (k.palm - k.back) / 2;
    return (c - mid) / half;
  }
  return (hand === "Left" ? c : -c) / 0.5;
}

/** Which detected hand is your Left/Right, from screen position (+ recent history), not MediaPipe labels. */
export class HandIdentity {
  constructor() { this.last = {}; }
  identify(lmsList, now, CAL) {
    const rightHigh = CAL.right_high_x ?? false;     // raw browser feed: your right hand is at LOW x
    let items = lmsList.map((lm) => [lm, mean(lm.map((p) => p[0]))]);
    const out = {};
    if (items.length >= 2) {
      items = items.slice(0, 2).sort((a, b) => a[1] - b[1]);
      const [lo, hi] = items;
      if (rightHigh) { out.Right = hi[0]; out.Left = lo[0]; } else { out.Right = lo[0]; out.Left = hi[0]; }
    } else if (items.length === 1) {
      const [lm, x] = items[0];
      const recent = Object.entries(this.last).filter(([, [, t]]) => now - t < 1.0);
      let hand;
      if (recent.length) hand = recent.reduce((b, e) => (Math.abs(e[1][0] - x) < Math.abs(b[1][0] - x) ? e : b))[0];
      else hand = (x > 0.5) === rightHigh ? "Right" : "Left";
      out[hand] = lm;
    }
    for (const [h, lm] of Object.entries(out)) this.last[h] = [mean(lm.map((p) => p[0])), now];
    return out;
  }
}

export const CAL_STEPS = [ // key, instruction, hands needed
  ["right", "Raise only your RIGHT hand, palm facing the screen", 1],
  ["palm", "BOTH hands up, fingers spread, PALMS facing the screen", 2],
  ["back", "Now turn them over: BACKS of both hands to the screen", 2],
  ["fist", "Make two FISTS with your thumbs tucked in", 2],
];
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

export class Calibrator {
  constructor(onDone) { this.READY = 1.5; this.CAPTURE = 1.5; this.active = false; this.onDone = onDone; this.msg = ""; }
  start() { this.active = true; this.i = 0; this.res = {}; this.msg = ""; this._reset(); }
  cancel() { this.active = false; }
  _reset() { this.phase = "wait"; this.t = 0; this.samples = []; }
  /** entries: [{lm, P}], now in seconds */
  update(entries, now) {
    if (!this.active) return;
    const [key, , need] = CAL_STEPS[this.i];
    if (entries.length !== need) { this._reset(); return; }
    if (this.phase === "wait") { this.phase = "ready"; this.t = now; }
    if (this.phase === "ready" && now - this.t > this.READY) { this.phase = "capture"; this.t = now; this.samples = []; }
    if (this.phase !== "capture") return;
    if (key === "right") this.samples.push(mean(entries[0].lm.map((p) => p[0])));
    else {
      const ents = [...entries].sort((a, b) => mean(a.lm.map((p) => p[0])) - mean(b.lm.map((p) => p[0])));
      const rh = this.res.right_high_x ?? false;
      const named = rh ? { Right: ents[1], Left: ents[0] } : { Right: ents[0], Left: ents[1] };
      const s = {};
      for (const h of ["Left", "Right"]) s[h] = [chirality(named[h].lm), thumbScore(named[h].P)];
      this.samples.push(s);
    }
    if (now - this.t > this.CAPTURE) this._finish();
  }
  _finish() {
    const key = CAL_STEPS[this.i][0], r = this.res;
    if (key === "right") r.right_high_x = median(this.samples) > 0.5;
    else {
      for (const h of ["Left", "Right"]) {
        const c = median(this.samples.map((x) => x[h][0])), t = median(this.samples.map((x) => x[h][1]));
        const d = (r[h] = r[h] || {});
        if (key === "palm") { d.palm = c; d.thumb_open = t; }
        else if (key === "back") d.back = c;
        else d.thumb_fist = t;
      }
      let bad = [];
      if (key === "back") bad = ["Left", "Right"].filter((h) => Math.abs(r[h].palm - r[h].back) < 0.3);
      if (key === "fist") bad = ["Left", "Right"].filter((h) => r[h].thumb_open - r[h].thumb_fist < 0.15);
      if (bad.length) {
        this.msg = `${bad.join(" & ").toLowerCase()} hand didn't look different enough — let's redo that step`;
        this._reset(); return;
      }
    }
    this.msg = ""; this.i += 1; this._reset();
    if (this.i === CAL_STEPS.length) { this.active = false; this.onDone && this.onDone(r); }
  }
}

/** root/type: "TIMRP" strings or null. Returns [rootPc, chordKey, flat] or null (silence). */
export function decide(root, type, flat = false) {
  if (root == null || !root.includes("1")) return null;
  let r = ROOT_PAT[root];
  if (r === undefined) return null;
  if (flat) r = (r + 11) % 12;
  if (type == null) return [r, "maj", flat];
  return [r, TYPE_PAT[type] ?? TYPE_BY_COUNT[sum([...type].map(Number))] ?? "maj", flat];
}

export function transposeChord(ch, t) { return ch == null ? null : [(((ch[0] + t) % 12) + 12) % 12, ch[1], ch[2]]; }

/** Nearest-octave root in a ±9 window; optional smooth-voicing inversions. Returns MIDI notes, bass first. */
export class Voicer {
  constructor() { this.lastRoot = null; this.lastUpper = null; this.lastOct = null; }
  voice(ch, octave, smooth) {
    if (ch == null) return [];
    const center = 60 + 12 * (octave - 4), lo = center - 9, hi = center + 9;
    if (this.lastOct !== null && octave !== this.lastOct && this.lastRoot !== null) {
      this.lastRoot += 12 * (octave - this.lastOct); this.lastUpper = null;
    }
    this.lastOct = octave;
    const ref = this.lastRoot !== null ? this.lastRoot : center;
    const cands = [];
    for (let k = 0; k < 11; k++) { const r = ch[0] + 12 * k; if (r >= lo && r <= hi) cands.push(r); }
    let root = cands[0], bk = null;
    for (const r of cands) { const k = [Math.abs(r - ref), Math.abs(r - center)]; if (bk === null || k[0] < bk[0] || (k[0] === bk[0] && k[1] < bk[1])) { bk = k; root = r; } }
    const ivs = CHORDS[ch[1]][1];
    let upper = ivs.map((i) => root + i);
    if (smooth && this.lastUpper && this.lastUpper.length) {
      let best = null;
      for (let r = 0; r < ivs.length; r++) {
        const inv = [...upper.slice(r), ...upper.slice(0, r).map((t) => t + 12)];
        for (const sh of [-24, -12, 0, 12]) {
          const v = inv.map((t) => t + sh);
          if (Math.min(...v) <= root - 12 || Math.min(...v) < center - 7 || Math.max(...v) > center + 19) continue;
          const a = [...v].sort((x, y) => x - y), b = [...this.lastUpper].sort((x, y) => x - y);
          const cost = a.length === b.length ? sum(a.map((x, i) => Math.abs(x - b[i]))) : Math.abs(mean(a) - mean(b)) * a.length;
          const key = [cost, Math.abs(mean(v) - (center + 6))];
          if (best === null || key[0] < best[0][0] || (key[0] === best[0][0] && key[1] < best[0][1])) best = [key, v];
        }
      }
      if (best) upper = best[1];
    }
    this.lastRoot = root; this.lastUpper = upper;
    return [root - 12, ...[...upper].sort((x, y) => x - y)];
  }
}

const LETTERS = "CDEFGAB", LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
const LETTER_STEPS = { 0: 0, 2: 1, 7: 4, 9: 5 };
const accid = (diff) => (diff > 0 ? "#".repeat(diff) : "b".repeat(-diff));
const wrapDiff = (x) => { let d = ((x % 12) + 12) % 12; return d > 6 ? d - 12 : d; };

/** Chord name, letter-correct when written for a transposing instrument (Bm → C#m). */
export function chordName(ch, shift = 0) {
  if (ch == null) return "—";
  let root = (ch[2] ? FLAT_NAMES : NICE_NAMES)[ch[0]];
  if (shift) {
    const letter = LETTERS[(LETTERS.indexOf(root[0]) + LETTER_STEPS[shift]) % 7];
    root = letter + accid(wrapDiff(ch[0] + shift - LETTER_PC[LETTERS.indexOf(letter)]));
  }
  return root + CHORDS[ch[1]][0];
}

const DEG = { 0: 0, 2: 1, 3: 2, 4: 2, 5: 3, 6: 4, 7: 4, 8: 4, 10: 6, 11: 6, 12: 0 };
/** {pitch class: spelled name} for the chord's notes (A major → A C# E). */
export function spell(ch, shift = 0) {
  const root = chordName(ch, shift).slice(0, 2).replace(/[mdasu57]+$/, "");
  const rpc = (((ch[0] + shift) % 12) + 12) % 12, L = LETTERS.indexOf(root[0]), out = {};
  for (const iv of CHORDS[ch[1]][1]) {
    const letter = LETTERS[(L + DEG[iv]) % 7];
    out[(rpc + iv) % 12] = letter + accid(wrapDiff(rpc + iv - LETTER_PC[LETTERS.indexOf(letter)]));
  }
  return out;
}

// ── expression (web-only additions) ──
const PALM = [0, 5, 9, 13, 17];
/** Palm size as a fraction of image width (wrist↔knuckles); doesn't change when fingers open or close. */
export function palmSize(P) {
  const d = (a, b) => Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1]);
  return (d(0, 5) + d(0, 17) + d(5, 17)) / 3 / 640;
}
/** Distance → 0..1 loudness: far (palm 7% of width) = quiet, near (20%) = full. Log scale feels even. */
export const DIST_DEFAULT = { far: 0.07, near: 0.20 };
export const DIST = { ...DIST_DEFAULT, floor: 0.12 };
export function setDistRange(r) { Object.assign(DIST, r && r.near > r.far ? { near: r.near, far: r.far } : DIST_DEFAULT); }
/** 0..1 position of a palm size inside the near/far range (for the meter). */
export function distancePos(size) { return Math.max(0, Math.min(1, Math.log(size / DIST.far) / Math.log(DIST.near / DIST.far))); }
export function distanceGain(size) {
  const x = Math.log(size / DIST.far) / Math.log(DIST.near / DIST.far);
  const t = Math.max(0, Math.min(1, x));
  return DIST.floor + (1 - DIST.floor) * t * t;          // squared: more control at the quiet end
}
/** Tracks how hard a hand is shaking. Speed is measured in palm-sizes per second, so distance doesn't matter. */
export class ShakeMeter {
  constructor() { this.prev = null; this.energy = 0; }
  reset() { this.prev = null; }
  /** returns vibrato depth 0..1 */
  update(P, t) {
    const c = [0, 1].map((k) => PALM.reduce((s, i) => s + P[i][k], 0) / PALM.length);
    const size = palmSize(P) * 640;
    let v = 0;
    if (this.prev && t > this.prev.t) v = Math.hypot(c[0] - this.prev.c[0], c[1] - this.prev.c[1]) / size / (t - this.prev.t);
    this.prev = { c, t };
    v = Math.min(v, 20);                                   // ignore tracking jumps
    this.energy += (v - this.energy) * (v > this.energy ? 0.35 : 0.08);   // rise fast, fade slower
    return this.depth();
  }
  decay() { this.energy *= 0.9; return this.depth(); }
  depth() { return Math.max(0, Math.min(1, (this.energy - 1.2) / (6 - 1.2))); }   // <1.2 palms/s = normal movement
}

/** 2-step distance calibration for the root hand: near, then far. Same timing as the main calibration. */
export class DistCalibrator {
  constructor(onDone) { this.READY = 1.5; this.CAPTURE = 1.5; this.active = false; this.onDone = onDone; this.msg = ""; }
  steps(hand) {
    return [["near", `Hold your ${hand} hand CLOSE — as close as you'll play`, 1],
            ["far", `Now hold it FAR — as far away as you'll play`, 1]];
  }
  start() { this.active = true; this.i = 0; this.res = {}; this.msg = ""; this._reset(); }
  cancel() { this.active = false; }
  _reset() { this.phase = "wait"; this.t = 0; this.samples = []; }
  /** size: root-hand palm size, or null when that hand isn't seen */
  update(size, now) {
    if (!this.active) return;
    if (size == null) { this._reset(); return; }
    if (this.phase === "wait") { this.phase = "ready"; this.t = now; }
    if (this.phase === "ready" && now - this.t > this.READY) { this.phase = "capture"; this.t = now; this.samples = []; }
    if (this.phase !== "capture") return;
    this.samples.push(size);
    if (now - this.t > this.CAPTURE) {
      const key = this.i === 0 ? "near" : "far";
      this.res[key] = median(this.samples);
      if (key === "far" && this.res.far > this.res.near * 0.7) {
        this.msg = "far wasn't far enough from near — move your hand further back";
        this._reset(); return;
      }
      this.msg = ""; this.i += 1; this._reset();
      if (this.i === 2) { this.active = false; this.onDone && this.onDone(this.res); }
    }
  }
}
