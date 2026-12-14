// Hand Synth (web) — camera + MediaPipe hand tracking → chord → Web Audio.
import { FilesetResolver, HandLandmarker } from "./vendor/mediapipe/vision_bundle.mjs";
import * as E from "./engine.js?v=5";
import { Synth } from "./audio.js?v=5";

const $ = (id) => document.getElementById(id);
const COL = { cyan: "#00dcff", yellow: "#ffd700", orange: "#ff8c00", accent: "#3caaff", dim: "#787d82", off: "#3c4046" };
const CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const PALM_ON = 0.4, PALM_HOLD = 4;

// ── persisted state ──
const LS_CAL = "handsynth.cal", LS_SET = "handsynth.settings", LS_DIST = "handsynth.dist";
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let CAL = load(LS_CAL, {});
E.setDistRange(load(LS_DIST, null));
const S = Object.assign({ snd: 0, vol: 70, mute: false, octave: 4, transpose: 0, instr: 0,
  smooth: false, mirror: true, swap: false, vib: true, dist: true }, load(LS_SET, {}));
const saveSettings = () => { try { localStorage.setItem(LS_SET, JSON.stringify(S)); } catch {} };

const synth = new Synth();
synth.snd = S.snd; synth.vol = S.vol; synth.mute = S.mute;
const identity = new E.HandIdentity();
const voicer = new E.Voicer();
const thumbPrev = { Left: 0, Right: 0 };
let toastTimer = null;
const toast = (msg) => { const t = $("toast"); t.textContent = msg; t.classList.remove("hidden"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), 2500); };
const dcal = new E.DistCalibrator((r) => {
  E.setDistRange(r); try { localStorage.setItem(LS_DIST, JSON.stringify(r)); } catch {}
  toast("Distance range saved");
});
const cal = new E.Calibrator((res) => {
  CAL = res; try { localStorage.setItem(LS_CAL, JSON.stringify(res)); } catch {}
  thumbPrev.Left = thumbPrev.Right = 0; toast("Calibrated — saved");
});

// ── chord state (same debounce as Python) ──
let current = null, cand = "init", candN = 0, notes = [], lastVkey = null, flat = false, flatN = 0;
let landmarker = null, video = $("video"), lastVideoTime = -1, fps = 0, lastT = performance.now();
const key = (ch) => (ch === "init" ? "init" : ch ? ch.join(",") : "none");

// ── actions (buttons + Mac keys) ──
function action(k) {
  if (k.startsWith("snd")) { S.snd = +k[3]; synth.setSound(S.snd); }
  else if (k === "oct-") S.octave = Math.max(2, S.octave - 1);
  else if (k === "oct+") S.octave = Math.min(6, S.octave + 1);
  else if (k === "vol-") { S.vol = Math.max(0, S.vol - 10); synth.setVolume(S.vol); }
  else if (k === "vol+") { S.vol = Math.min(100, S.vol + 10); synth.setVolume(S.vol); }
  else if (k === "mute") { S.mute = !S.mute; synth.setMute(S.mute); }
  else if (k === "tr-") S.transpose = Math.max(-12, S.transpose - 1);
  else if (k === "tr+") S.transpose = Math.min(12, S.transpose + 1);
  else if (k.startsWith("instr")) S.instr = k === "instr" ? (S.instr + 1) % E.INSTRUMENTS.length : +k.slice(5);
  else if (k === "smooth") S.smooth = !S.smooth;
  else if (k === "mirror") S.mirror = !S.mirror;
  else if (k === "swap") S.swap = !S.swap;
  else if (k === "vib") { S.vib = !S.vib; if (!S.vib) synth.setVibrato(0); }
  else if (k === "dist") { S.dist = !S.dist; if (!S.dist) synth.setExpression(1); }
  else if (k === "help") $("chart").classList.toggle("hidden");
  else if (k === "calibrate") { $("panel").classList.remove("open"); dcal.cancel(); cal.start(); }
  else if (k === "caldist") { $("panel").classList.remove("open"); cal.cancel(); S.dist = true; dcal.start(); }
  else if (k === "resetdist") { try { localStorage.removeItem(LS_DIST); } catch {} E.setDistRange(null); toast("Distance range reset"); }
  else if (k === "reload") location.reload();
  saveSettings(); renderPanel(); revoice(true);
}
const KEYMAP = { "1": "snd0", "2": "snd1", "3": "snd2", "4": "snd3", "[": "oct-", "]": "oct+", "-": "vol-", "=": "vol+",
  m: "mute", h: "help", s: "swap", f: "mirror", r: "reload", v: "smooth", c: "calibrate", ",": "tr-", ".": "tr+", n: "instr" };
addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "Escape") { $("chart").classList.add("hidden"); $("panel").classList.remove("open"); if (cal.active) cal.cancel(); if (dcal.active) dcal.cancel(); return; }
  const a = KEYMAP[e.key]; if (a) { e.preventDefault(); action(a); }
});

// ── panel ──
E.SOUNDS.forEach(([n], i) => { const b = document.createElement("button"); b.textContent = n; b.dataset.act = "snd" + i; $("sounds").append(b); });
E.INSTRUMENTS.forEach(([n], i) => { const b = document.createElement("button"); b.textContent = n; b.dataset.act = "instr" + i; $("instrs").append(b); });
document.addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b) action(b.dataset.act); });
$("gearBtn").onclick = () => $("panel").classList.toggle("open");
$("panelClose").onclick = () => $("panel").classList.remove("open");
$("chartBtn").onclick = () => action("help");
$("chart").onclick = () => $("chart").classList.add("hidden");
$("calCancel").onclick = () => { cal.cancel(); dcal.cancel(); };
$("stage").addEventListener("pointerdown", (e) => { if (!e.target.closest("button")) $("panel").classList.remove("open"); });

function renderPanel() {
  document.querySelectorAll("#sounds button").forEach((b, i) => b.classList.toggle("on", i === S.snd));
  document.querySelectorAll("#instrs button").forEach((b, i) => b.classList.toggle("on", i === S.instr));
  $("octVal").textContent = S.octave;
  $("volBar").style.width = S.vol + "%";
  const t = S.transpose;
  $("trVal").textContent = t ? (t > 0 ? "+" : "") + t : "0"; $("trVal").className = "big " + (t ? "orange" : "");
  $("trKey").textContent = t ? "key " + E.NICE_NAMES[((t % 12) + 12) % 12] : "";
  document.querySelectorAll(".tog").forEach((b) => b.classList.toggle("on", !!S[b.dataset.act]));
  $("mutedTag").classList.toggle("hidden", !S.mute);
}

// ── chord chart ──
const mini = (p, col) => `<div class="mini">${[...p].map((c) => `<i style="height:${c === "1" ? 100 : 30}%;${c === "1" ? "background:" + col : ""}"></i>`).join("")}</div>`;
$("rootRows").innerHTML = [["00000", "fist = silence"], ["01000", "C"], ["01100", "D"], ["01110", "E"], ["01111", "F"], ["11111", "G"],
  ["10001", "A  (thumb+pinky)"], ["11000", "B  (thumb+index)"]].map(([p, l]) => `<div class="crow">${mini(p, COL.cyan)}<span>${l}</span></div>`).join("");
$("typeRows").innerHTML = [["00000", "fist / no hand = major"], ["01000", "minor  m"], ["01100", "diminished  dim"], ["01110", "augmented  aug"],
  ["01111", "major 7th  maj7"], ["11111", "dominant 7th  7"], ["10001", "minor 7th  m7"], ["11000", "sus4"], ["10000", "sus2  (thumb)"],
  ["01001", "power chord  5"]].map(([p, l]) => `<div class="crow">${mini(p, COL.yellow)}<span>${l}</span></div>`).join("");

// ── hand cards ──
function handCard(el, title, col, fing, badge, meter) {
  const H = [30, 48, 56, 50, 38];
  const bars = [..."TIMRP"].map((n, i) => {
    const on = fing && fing[i] === "1";
    return `<i class="${on ? "up" : ""}" style="height:${on ? H[i] : 16}px;${on ? "background:" + col : ""}">${n}</i>`;
  }).join("");
  const b = badge ? `<span class="badge ${badge === "back ♭" ? "flat" : ""}">${badge}</span>` : "";
  const m = meter ? `<div class="meter"><span>${meter[0]}</span>${meter[2] ? '<b class="tick">far</b>' : ""}<div><div style="width:${Math.round(meter[1] * 100)}%;background:${col}"></div></div>${meter[2] ? '<b class="tick">near</b>' : ""}</div>` : "";
  const html = `<div class="hd"><span style="color:${col}">${title}</span>${b}</div><div class="fingers">${bars}${fing ? "" : '<div class="ns">not seen</div>'}</div>${m}`;
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

// ── keyboard ──
if (!CanvasRenderingContext2D.prototype.roundRect)
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h) { this.rect(x, y, w, h); };
const kc = $("keys"), kx = kc.getContext("2d");
function drawKeyboard(notes, octave, chord) {
  const dpr = devicePixelRatio || 1, W = kc.clientWidth, H = kc.clientHeight;
  if (kc.width !== Math.round(W * dpr) || kc.height !== Math.round(H * dpr)) { kc.width = Math.round(W * dpr); kc.height = Math.round(H * dpr); }
  kx.setTransform(dpr, 0, 0, dpr, 0, 0); kx.clearRect(0, 0, W, H);
  const sp = chord ? E.spell(chord) : {}, nm = (pc) => sp[pc] ?? E.NICE_NAMES[pc];
  const top = Math.min(22, H * 0.22), h = H - top - 2, y0 = top;
  const lo = 36 + 12 * (octave - 4), hi = lo + 48;
  const whites = []; for (let n = lo; n <= hi; n++) if ([0, 2, 4, 5, 7, 9, 11].includes(n % 12)) whites.push(n);
  const kw = W / whites.length, bass = notes.length ? notes[0] : null, pos = {};
  const fill = (n, base) => (n === bass ? COL.orange : notes.includes(n) ? COL.accent : base);
  whites.forEach((n, i) => {
    const x = i * kw; pos[n] = x;
    kx.fillStyle = fill(n, "#ebebeb"); kx.beginPath(); kx.roundRect(x + 1, y0, kw - 2, h, [0, 0, 5, 5]); kx.fill();
    if (n % 12 === 0 && kw > 14) { kx.fillStyle = "#5a5a5a"; kx.font = `${Math.min(11, kw * 0.45)}px -apple-system,sans-serif`; kx.textAlign = "center"; kx.fillText("C" + (n / 12 - 1), x + kw / 2, y0 + h - 6); }
  });
  for (let n = lo; n < hi; n++) if ([1, 3, 6, 8, 10].includes(n % 12)) {
    const x = pos[n - 1] + kw * 0.68;
    kx.fillStyle = fill(n, "#1e1e1e"); kx.beginPath(); kx.roundRect(x, y0, kw * 0.62, h * 0.6, [0, 0, 3, 3]); kx.fill();
  }
  kx.font = `700 ${Math.min(15, top * 0.75)}px -apple-system,sans-serif`; kx.textAlign = "center";
  for (const n of notes) if (n >= lo && n <= hi) {
    const xx = n in pos ? pos[n] + kw / 2 : pos[n - 1] + kw;
    kx.fillStyle = n === bass ? COL.orange : COL.accent; kx.fillText(nm(n % 12), xx, top - 5);
  }
}

// ── camera canvas ──
const cc = $("cam"), cx = cc.getContext("2d");
function drawCam(hands) {
  const dpr = devicePixelRatio || 1, W = cc.clientWidth, H = cc.clientHeight;
  if (cc.width !== Math.round(W * dpr) || cc.height !== Math.round(H * dpr)) { cc.width = Math.round(W * dpr); cc.height = Math.round(H * dpr); }
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cx.fillStyle = "#121418"; cx.fillRect(0, 0, W, H);
  const vw = video.videoWidth, vh = video.videoHeight; if (!vw) return;
  const sc = Math.max(W / vw, H / vh), dw = vw * sc, dh = vh * sc, ox = (W - dw) / 2, oy = (H - dh) / 2;
  cx.save();
  if (S.mirror) { cx.translate(W, 0); cx.scale(-1, 1); }
  cx.drawImage(video, ox, oy, dw, dh);
  cx.restore();
  const mx = (x) => (S.mirror ? W - (ox + x * dw) : ox + x * dw), my = (y) => oy + y * dh;
  cx.lineCap = "round";
  for (const { lm, col, label } of hands) {
    const pts = lm.map(([x, y]) => [mx(x), my(y)]);
    cx.strokeStyle = col; cx.lineWidth = 4;
    cx.beginPath(); for (const [a, b] of CONN) { cx.moveTo(...pts[a]); cx.lineTo(...pts[b]); } cx.stroke();
    cx.fillStyle = "#fff"; for (const [x, y] of pts) { cx.beginPath(); cx.arc(x, y, 4, 0, 7); cx.fill(); }
    if (label) {
      cx.font = "700 15px -apple-system,sans-serif"; cx.textAlign = "center"; cx.fillStyle = col;
      cx.shadowColor = "#000"; cx.shadowBlur = 4; cx.fillText(label, pts[0][0], Math.min(H - 6, pts[0][1] + 26)); cx.shadowBlur = 0;
    }
  }
}

// ── calibration banner ──
function drawCal(now) {
  const c = cal.active ? cal : dcal.active ? dcal : null;
  $("calBanner").classList.toggle("hidden", !c);
  $("chordCard").classList.toggle("hidden", !!c);
  if (!c) return;
  const steps = c === cal ? E.CAL_STEPS : dcal.steps(S.swap ? "LEFT" : "RIGHT");
  const [, instr, need] = steps[c.i];
  $("calDots").innerHTML = steps.map((_, j) => `<i class="${j <= c.i ? "on" : ""}"></i>`).join("");
  $("calStep").textContent = `${c === cal ? "CALIBRATION" : "DISTANCE"}  step ${c.i + 1}/${steps.length}`;
  $("calInstr").textContent = instr;
  const st = $("calStatus"), bar = $("calBar").firstChild;
  const waitTxt = c === cal ? `waiting for ${need} hand${need > 1 ? "s" : ""}…` : `waiting for your ${S.swap ? "left" : "right"} hand…`;
  if (c.msg && c.phase !== "capture") {
    st.textContent = c.msg + (c.phase === "ready" ? ` · retrying in ${Math.max(0, c.READY - (now - c.t)).toFixed(1)}` : "");
    st.className = "small warn"; bar.style.width = "0"; }
  else if (c.phase === "wait") { st.textContent = waitTxt; st.className = "small"; bar.style.width = "0"; }
  else if (c.phase === "ready") { st.textContent = `get ready… ${Math.max(0, c.READY - (now - c.t)).toFixed(1)}`; st.className = "small ready"; bar.style.width = "0"; }
  else { st.textContent = "hold still"; st.className = "small"; bar.style.width = Math.min(100, ((now - c.t) / c.CAPTURE) * 100) + "%"; }
}

// ── chord → notes ──
function revoice(force) {
  const sounding = E.transposeChord(current, S.transpose);
  const vkey = [key(sounding), S.octave, S.smooth, S.transpose].join("|");
  if (vkey !== lastVkey || force) {
    if (vkey !== lastVkey) {
      lastVkey = vkey;
      const nn = voicer.voice(sounding, S.octave + Math.trunc(S.transpose / 12), S.smooth);
      if (nn.join() !== notes.join()) { notes = nn; synth.setNotes(notes); }
    }
  }
  return sounding;
}

let flatShown = false, fl = null, fr = null, exprGain = 1, vibDepth = 0, distPos = 1;
const shake = new E.ShakeMeter();
let lastErr = "";
function frame() {
  try { frameBody(); }
  catch (e) {
    const m = (e && (e.message || e.name)) || String(e);
    if (m !== lastErr) { lastErr = m; console.error(e); showErr("Frame error: " + m); }
  }
  requestAnimationFrame(frame);
}
function frameBody() {
  const nowMs = performance.now(), now = nowMs / 1000;
  let hands = [];
  if (landmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const res = landmarker.detectForVideo(video, nowMs);
    const aspect = video.videoHeight / video.videoWidth;
    const entries = (res.landmarks || []).map((l) => E.toEntry(l, aspect));
    const rootHand = S.swap ? "Left" : "Right";
    fl = null; fr = null; let typeP = null, rootP = null;
    let rootEntry = null;
    if (cal.active) {
      cal.update(entries, now);
      hands = entries.map((e) => ({ lm: e.lm, col: "#ffffff", label: "" }));
    } else {
      const byLm = new Map(entries.map((e) => [e.lm, e]));
      const ident = identity.identify(entries.map((e) => e.lm), now, CAL);
      for (const [hand, lm] of Object.entries(ident)) {
        const f = E.fingersUp(lm, byLm.get(lm).P, hand, CAL, thumbPrev);
        if (hand === rootHand) { fl = f; rootEntry = [lm, hand]; rootP = byLm.get(lm).P; hands.push({ lm, col: COL.cyan, label: hand.toUpperCase() + " root" }); }
        else { fr = f; typeP = byLm.get(lm).P; hands.push({ lm, col: COL.yellow, label: hand.toUpperCase() + " type" }); }
      }
    }
    // expression: right(root) hand distance → volume, left(type) hand shake → vibrato
    const sz = rootEntry ? E.palmSize(rootP) : null;
    if (sz != null) { exprGain += (E.distanceGain(sz) - exprGain) * 0.3; distPos += (E.distancePos(sz) - distPos) * 0.3; }
    dcal.update(sz, now);
    if (S.dist) synth.setExpression(exprGain);
    if (typeP) vibDepth = shake.update(typeP, now); else { shake.reset(); vibDepth = shake.decay(); }
    if (S.vib) synth.setVibrato(vibDepth);
    if (rootEntry) {
      const c = E.palmDir(rootEntry[0], rootEntry[1], CAL);
      const target = c < -PALM_ON ? true : c > PALM_ON ? false : flat;
      if (target !== flat) { if (++flatN >= PALM_HOLD) { flat = target; flatN = 0; } } else flatN = 0;
    }
    const want = cal.active ? null : E.decide(fl, fr, flat);
    if (key(want) === key(cand)) candN++; else { cand = want; candN = 1; }
    if (key(want) !== key(current) && candN >= (want === null ? 3 : 2)) current = want;
    fps = 0.9 * fps + 0.1 * (1000 / Math.max(nowMs - lastT, 1)); lastT = nowMs;
    flatShown = !!rootEntry;
    drawCam(hands); lastHands = hands;
  } else drawCam(lastHands);
  const sounding = revoice(false);
  drawCal(now);

  // HUD
  const [iname, ishift] = E.INSTRUMENTS[S.instr];
  const name = E.chordName(sounding, ishift);
  const cn = $("chordName"); if (cn.textContent !== name) cn.textContent = name; cn.classList.toggle("on", !!sounding);
  const info = [];
  if (ishift) info.push(`written for ${iname} instrument` + (sounding ? `  (sounds ${E.chordName(sounding)})` : ""));
  if (S.transpose) info.push(`transposed ${S.transpose > 0 ? "+" : ""}${S.transpose}`);
  const it = info.join("  ·  "); if ($("chordInfo").textContent !== it) $("chordInfo").textContent = it;
  $("namesTag").textContent = ishift ? iname + " NAMES" : "";
  $("fps").textContent = landmarker ? fps.toFixed(1) + " fps " + delegateUsed + (camLabel ? " · " + camLabel : "") : "";
  // the root hand's card sits on the side of the screen where that hand shows up
  const rootName = S.swap ? "LEFT" : "RIGHT", typeName = S.swap ? "RIGHT" : "LEFT";
  const rightOnScreenRight = S.mirror;                     // raw feed: right hand is on screen-left unless mirrored
  const rootOnRight = (rootName === "RIGHT") === rightOnScreenRight;
  handCard(rootOnRight ? $("handR") : $("handL"), rootName + " · root", COL.cyan, fl, fl ? (flat ? "back ♭" : "palm") : null,
    S.dist ? ["🔊", distPos, true] : null);
  handCard(rootOnRight ? $("handL") : $("handR"), typeName + " · type", COL.yellow, fr, null, S.vib ? ["〰", vibDepth] : null);
  drawKeyboard(notes, S.octave, sounding);
}
let lastHands = [];

// ── startup ──
function showErr(m) { const b = $("errBar"); b.textContent = m; b.classList.remove("hidden"); }
const status = (m) => { $("startStatus").textContent = m; };
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + " timed out")), ms))]);
const ua = navigator.userAgent;
const isAppleWebKit = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  || (/Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS/.test(ua));
const q = new URLSearchParams(location.search);
// MediaPipe's GPU (WebGL) path is unreliable on Safari/iOS, so use the CPU (WASM) path there. Override: ?gpu=1 / ?cpu=1
const DELEGATE = q.has("gpu") ? "GPU" : q.has("cpu") ? "CPU" : isAppleWebKit ? "CPU" : "GPU";
let delegateUsed = DELEGATE, camLabel = "";

async function loadModel() {
  const fileset = await FilesetResolver.forVisionTasks(new URL("./vendor/mediapipe/wasm", import.meta.url).href);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL("./models/hand_landmarker.task", import.meta.url).href, delegate },
    runningMode: "VIDEO", numHands: 2,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  if (DELEGATE === "GPU") {
    try { return await HandLandmarker.createFromOptions(fileset, opts("GPU")); }
    catch (e) { console.warn("GPU delegate failed, using CPU", e); }
  }
  delegateUsed = "CPU";
  return await HandLandmarker.createFromOptions(fileset, opts("CPU"));
}
status("Loading hand model…");
const modelP = loadModel().then((m) => { $("startBtn").disabled = false; $("startBtn").textContent = "Tap to start"; status(""); return m; })
  .catch((e) => { $("startErr").textContent = "Couldn't load the hand model: " + (e.message || e); throw e; });

let starting = false;
$("startBtn").onclick = async () => {
  if (starting) return; starting = true;
  $("startErr").textContent = "";
  let step = "";
  try {
    step = "starting sound"; status("Starting sound…");
    await withTimeout(synth.start(), 4000, "Sound start").catch((e) => console.warn(e));   // sound problems mustn't block the camera
    step = "opening the camera"; status("Opening camera…");
    // Insist on the FRONT (selfie) camera — a plain "user" hint lets iPhones pick the back camera.
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { exact: "user" }, ...size } }); }
    catch (e) {
      if (e.name === "NotAllowedError") throw e;
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "user", ...size } });
    }
    const track = stream.getVideoTracks()[0], fm = track.getSettings().facingMode;
    camLabel = fm === "environment" ? "BACK cam" : "";
    if (fm === "environment") showErr("This is the back camera — the front camera couldn't be opened.");
    step = "starting the video"; status("Starting video…");
    video.muted = true; video.playsInline = true; video.srcObject = stream;
    await withTimeout(video.play(), 6000, "Video start");
    await withTimeout(new Promise((r) => (video.videoWidth ? r() : video.addEventListener("loadedmetadata", r, { once: true }))), 6000, "Video size");
    step = "loading the hand tracker"; status("Starting hand tracker…");
    landmarker = await withTimeout(modelP, 30000, "Hand tracker");
    step = "first detection"; status("Testing hand tracker…");
    landmarker.detectForVideo(video, performance.now());     // warm-up here, so a failure shows a message
    $("start").classList.add("hidden");
    $("fps").title = delegateUsed;
    if (!CAL.Left || !CAL.Right) cal.start();              // first run: calibrate (Skip to use defaults)
    if (synth.ctx && synth.ctx.state !== "running") synth.ctx.resume().catch(() => {});
    synth.setNotes(notes);
  } catch (e) {
    console.error(e);
    status("");
    $("startErr").textContent = `Stuck while ${step}: ` + (e.name === "NotAllowedError"
      ? "camera blocked — allow camera access for this site in Settings › Safari › Camera." : (e.message || e));
  } finally { starting = false; }
};

// coming back to the tab/app: iOS suspends audio, so ask for a tap if needed
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { synth.setNotes([]); notes = []; lastVkey = null; }
  else if (synth.ctx && synth.ctx.state !== "running") synth.ctx.resume().catch(() => {});
});
addEventListener("pointerdown", () => { if (synth.ctx && synth.ctx.state !== "running") synth.ctx.resume(); });

renderPanel();
requestAnimationFrame(frame);
window.handSynth = { S, synth, get notes() { return notes; }, get current() { return current; }, get cal() { return cal; } };
