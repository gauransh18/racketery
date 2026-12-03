// Phone controller: reads gyro/accelerometer, detects swings locally, streams racket orientation.
import { fromDeviceOrientation, mul, normalize, IDENTITY, facingFrom, gameFrame } from '/shared/quat.js';
import { AxisMapper, Fusion, bodyRate } from '/shared/motion.js';

const $ = (id) => document.getElementById(id);
const SLOT_COLORS = ['#ff6b4a', '#3fb6ff'];

// ---------- persistent identity ----------
const store = {
  get pid() {
    let v = localStorage.getItem('rk.pid');
    if (!v) { v = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('rk.pid', v); }
    return v;
  },
  get name() { return localStorage.getItem('rk.name') || ''; },
  set name(v) { localStorage.setItem('rk.name', v); },
  get hand() { return localStorage.getItem('rk.hand') || 'R'; },
  set hand(v) { localStorage.setItem('rk.hand', v); },
  get sens() { return Number(localStorage.getItem('rk.sens') || 1); },
  set sens(v) { localStorage.setItem('rk.sens', String(v)); },
};

// ---------- join screen ----------
const hashCode = (location.hash.slice(1) || new URLSearchParams(location.search).get('room') || '').toUpperCase();
$('code').value = hashCode;
$('name').value = store.name;
let hand = store.hand;
function renderHand() {
  document.querySelectorAll('[data-hand]').forEach((b) => b.classList.toggle('on', b.dataset.hand === hand));
}
renderHand();
document.querySelectorAll('[data-hand]').forEach((b) => b.addEventListener('click', () => {
  hand = b.dataset.hand; store.hand = hand; renderHand();
  send({ t: 'cfg', hand });
}));

$('go').addEventListener('click', () => {
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) { $('joinMsg').textContent = 'Enter the 4-letter code shown on the game screen.'; return; }
  store.name = $('name').value.trim() || 'Player';
  // iOS: both permission prompts must be requested synchronously inside the tap.
  const asks = [];
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') asks.push(DeviceMotionEvent.requestPermission());
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') asks.push(DeviceOrientationEvent.requestPermission());
  Promise.all(asks).then((res) => {
    if (res.some((r) => r !== 'granted')) {
      $('joinMsg').textContent = 'Motion access was denied. Close the tab, reopen it, and allow motion access.';
      return;
    }
    startSensors();
    requestWakeLock();
    enterPlay(code);
  }).catch((e) => {
    $('joinMsg').textContent = window.isSecureContext
      ? 'Could not get motion access: ' + e.message
      : 'This page must be opened over https:// for motion sensors.';
  });
});

// ---------- networking ----------
let ws = null, roomCode = '', slot = -1, reconnectTimer = 0;
function sendWs(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

// ---------- direct link to the screen (WebRTC) ----------
// The server only introduces us; after that, messages go phone -> screen over the local network.
// 'fast' channel: unordered, no retransmits (racket orientation, newest wins).
// 'ctl' channel: reliable (swings, buttons, pings). If the link can't form, everything stays on the server route.
const SID = Math.random().toString(36).slice(2, 8); // per page load, lets the screen drop duplicate swings
let msgSeq = 0;
let pc = null, dcCtl = null, dcFast = null, rtcRetry = 0;
let oriViaServer = false, lastOriWs = 0; // online matches need our racket on the server too
const direct = () => dcCtl && dcCtl.readyState === 'open';

function send(msg) {
  if (msg.t === 'ori') {
    if (dcFast && dcFast.readyState === 'open') dcFast.send(JSON.stringify(msg)); else sendWs(msg);
    const now = performance.now();
    if (oriViaServer && direct() && now - lastOriWs >= 33) { lastOriWs = now; sendWs(msg); }
    return;
  }
  if (msg.t === 'swing' || msg.t === 'btn') {
    // Rare and important: send both ways. Online matches read the server copy; the screen drops the duplicate.
    msg.sid = SID; msg.id = ++msgSeq;
    if (direct()) dcCtl.send(JSON.stringify(msg));
    sendWs(msg);
    return;
  }
  if (direct()) dcCtl.send(JSON.stringify(msg)); else sendWs(msg);
}

function closeRtc() {
  clearTimeout(rtcRetry);
  if (pc) { pc.onconnectionstatechange = null; pc.close(); }
  pc = dcCtl = dcFast = null;
  renderNet();
}

function startRtc() {
  closeRtc();
  if (typeof window.RTCPeerConnection !== 'function' || slot < 0) return; // stay on the server route
  try {
    pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
  } catch { pc = null; return; }
  dcCtl = pc.createDataChannel('ctl');
  dcFast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });
  dcCtl.onmessage = (e) => onMsg(JSON.parse(e.data));
  dcCtl.onopen = dcCtl.onclose = renderNet;
  pc.onicecandidate = (e) => { if (e.candidate) sendWs({ t: 'rtc', cand: e.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => {
    const st = pc && pc.connectionState;
    if (st === 'failed' || st === 'closed') { closeRtc(); rtcRetry = setTimeout(startRtc, 8000); } // stay on server route meanwhile
    renderNet();
  };
  pc.createOffer()
    .then((o) => pc.setLocalDescription(o))
    .then(() => sendWs({ t: 'rtc', sdp: pc.localDescription.toJSON() }))
    .catch(() => closeRtc());
}

function onRtc(m) {
  if (!pc) return;
  if (m.sdp) pc.setRemoteDescription(m.sdp).catch(() => closeRtc());
  if (m.cand) pc.addIceCandidate(m.cand).catch(() => {});
}

function renderNet() {
  if (slot < 0) return;
  setNet(direct() ? `P${slot + 1} · direct` : `P${slot + 1} · via server`, 'ok');
}

function enterPlay(code) {
  roomCode = code;
  $('join').classList.remove('active');
  $('play').classList.add('active');
  $('pname').textContent = store.name;
  history.replaceState(null, '', '/c#' + code);
  connect();
}

function setNet(text, cls) { const n = $('net'); n.textContent = text; n.className = 'pill ' + (cls || ''); }

function connect() {
  clearTimeout(reconnectTimer);
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  setNet('connecting…');
  ws.onopen = () => sendWs({ t: 'join', code: roomCode, pid: store.pid, name: store.name });
  ws.onmessage = (e) => onMsg(JSON.parse(e.data));
  ws.onclose = () => {
    setNet('reconnecting…', 'bad');
    reconnectTimer = setTimeout(connect, 1500);
  };
}

function onMsg(m) {
  switch (m.t) {
    case 'joined':
      slot = m.slot;
      document.documentElement.style.setProperty('--me', SLOT_COLORS[slot] || SLOT_COLORS[0]);
      renderNet();
      send({ t: 'cfg', hand, name: store.name });
      if (calib) send({ t: 'calib' });
      startRtc();
      break;
    case 'rtc':
      onRtc(m);
      break;
    case 'route':
      oriViaServer = !!m.oriViaServer;
      break;
    case 'error':
      setNet('error', 'bad');
      $('status').textContent = m.reason;
      ws.onclose = null; ws.close();
      setTimeout(() => { $('play').classList.remove('active'); $('join').classList.add('active'); $('joinMsg').textContent = m.reason; }, 1200);
      break;
    case 'host:gone':
      closeRtc();
      setNet('screen disconnected', 'bad');
      break;
    case 'status':
      $('status').textContent = m.text;
      break;
    case 'ping':
      // srv: the server measures our lag for online play, so answer on the path it asked on.
      (m.srv ? sendWs : send)({ t: 'pong', ts: m.ts, srv: m.srv });
      break;
    case 'timing':
      showTiming(m.result, m.ms);
      break;
    case 'haptic':
      if (navigator.vibrate) navigator.vibrate(m.ms || 30);
      document.body.classList.remove('flash'); void document.body.offsetWidth; document.body.classList.add('flash');
      break;
  }
}

// ---------- sensors ----------
let qRaw = null;     // device -> earth
// Calibration only fixes which way "toward the screen" is (yaw). Tilt always comes from real
// gravity, so the racket's angle matches the phone's angle no matter how you held it to calibrate.
let calib = null;    // earth -> game frame rotation (set from the facing direction)
let rateScale = 1;   // 1 if deg/s, 57.3 if a browser reports rad/s
let hasGyro = false;
let strongAccelCount = 0, maxRate = 0;

// Tracking: orientation events are smoothed and arrive at ~60 Hz; the gyro is faster and
// lag-free. Once we know how this browser labels gyro axes, the gyro drives the racket
// and orientation events only correct drift.
const savedMap = (() => { try { return JSON.parse(localStorage.getItem('rk.axismap')); } catch { return null; } })();
const mapper = new AxisMapper(savedMap);
const fusion = new Fusion();
let qOri = null, lastOri = null, lastOriT = 0;
let lastRaw = null, lastMotionT = 0;
let wBody = [0, 0, 0];           // device-frame angular velocity, rad/s
let lastSent = 0, sentCount = 0, sendRate = 0;

function screenAngle() {
  return (screen.orientation && screen.orientation.angle) || window.orientation || 0;
}

function startSensors() {
  window.addEventListener('deviceorientation', onOrientation);
  window.addEventListener('devicemotion', onMotion);
  setInterval(() => { sendRate = sentCount; sentCount = 0; renderSensorInfo(); }, 1000);
  // Safety net: if the gyro keeps disagreeing with orientation, the learned axis mapping is wrong. Relearn.
  setInterval(() => {
    if (mapper.map && fusion.snaps >= 5) { mapper.reset(); localStorage.removeItem('rk.axismap'); qRaw = qOri; }
    fusion.snaps = 0;
  }, 20000);
}

function onOrientation(e) {
  if (e.alpha == null && e.beta == null) return;
  const now = performance.now();
  qOri = fromDeviceOrientation(e.alpha, e.beta, e.gamma, screenAngle());
  if (lastOri) {
    const ref = bodyRate(lastOri, qOri, (now - lastOriT) / 1000);
    if (lastRaw && !mapper.map && mapper.add(lastRaw, ref)) localStorage.setItem('rk.axismap', JSON.stringify(mapper.map));
    if (!mapper.map) wBody = ref;
  }
  lastOri = qOri; lastOriT = now;
  fusion.orientation(qOri);
  qRaw = mapper.map ? fusion.q : qOri;
  // Auto-calibrate on the first sample so the racket and aim are sane before the user taps Calibrate.
  if (!calib) { calib = gameFrame(facingFrom(qRaw)); send({ t: 'calib' }); }
  streamOrientation(now);
}

// Gyro step: called from onMotion with this browser's raw rotationRate converted to rad/s.
function onGyro(raw, now) {
  lastRaw = raw;
  const dt = lastMotionT ? (now - lastMotionT) / 1000 : 0;
  lastMotionT = now;
  if (!mapper.map) return;
  wBody = mapper.apply(raw);
  fusion.gyro(wBody, dt);
  if (fusion.q) { qRaw = fusion.q; streamOrientation(now); }
}

function renderSensorInfo() {
  const mode = !qRaw ? 'waiting for sensors' : mapper.map ? 'gyro-fused (fast)' : hasGyro ? 'orientation only — wave the phone around to unlock gyro tracking' : 'orientation only';
  $('sensorInfo').textContent = `Tracking: ${mode} · ${sendRate} updates/s · gyro ${hasGyro ? 'yes' : 'no'}${rateScale !== 1 ? ' (rad/s fix)' : ''}`;
}

function relQuat() {
  if (!qRaw) return IDENTITY;
  return calib ? normalize(mul(calib, qRaw)) : qRaw; // device -> game frame
}

// Send on every sensor update (capped ~120 Hz) with angular velocity so the screen can predict ahead.
function streamOrientation(now = performance.now()) {
  if (!qRaw || slot < 0 || now - lastSent < 8) return;
  lastSent = now;
  sentCount++;
  const q = relQuat();
  // ts: the phone's own clock at the sensor sample, so the screen can place it exactly in time
  // (cricket judges bat contact from these, not from when the message happens to arrive).
  send({ t: 'ori', q: q.map((v) => Math.round(v * 1e4) / 1e4), w: wBody.map((v) => Math.round(v * 100) / 100), ts: Math.round(now * 10) / 10 });
}

$('calib').addEventListener('click', () => {
  if (!qRaw) { $('status').textContent = 'No orientation data yet. Move the phone a little and try again.'; return; }
  calib = gameFrame(facingFrom(qRaw));
  send({ t: 'calib' });
  $('status').textContent = 'Calibrated. The racket now copies your phone. If it ever points sideways while you face the screen, tap Calibrate again.';
  if (!localStorage.getItem('rk.swingChecked')) startSwingCheck(); // first time only
  if (navigator.vibrate) navigator.vibrate(20);
});
$('start').addEventListener('click', () => send({ t: 'btn', id: 'start' }));
$('tapSwing').addEventListener('click', () => emitSwing(0.6, [0, 0, 0]));

const sens = $('sens');
sens.value = store.sens;
$('sensOut').textContent = Number(sens.value).toFixed(1) + '×';
sens.addEventListener('input', () => { store.sens = sens.value; $('sensOut').textContent = Number(sens.value).toFixed(1) + '×'; });

// Swing detection on full-rate local samples. Fires at the peak of angular speed,
// which is roughly the moment of racket-shuttle contact in a real swing.
const START = 260;  // deg/s to arm a swing
const FULL = 1500;  // deg/s counted as max power
const COOLDOWN = 320;
let armed = false, peak = 0, peakAxis = [0, 0, 0], lastSwing = 0;

function onMotion(e) {
  const rr = e.rotationRate;
  const acc = e.acceleration && e.acceleration.x != null ? e.acceleration : null;
  const accG = e.accelerationIncludingGravity;
  const aMag = acc ? Math.hypot(acc.x, acc.y, acc.z) : accG ? Math.abs(Math.hypot(accG.x, accG.y, accG.z) - 9.81) : 0;

  let mag;
  let axis = [0, 0, 0];
  if (rr && rr.alpha != null) {
    hasGyro = true;
    // Unit sanity: some old Android builds report rad/s.
    const raw = Math.hypot(rr.alpha, rr.beta, rr.gamma);
    if (aMag > 14) { strongAccelCount++; maxRate = Math.max(maxRate, raw); }
    if (strongAccelCount > 6 && maxRate < 25 && rateScale === 1) rateScale = 180 / Math.PI;
    mag = raw * rateScale;
    axis = [rr.beta * rateScale, rr.gamma * rateScale, rr.alpha * rateScale]; // device x, y, z
    const k = rateScale * Math.PI / 180;
    onGyro([rr.alpha * k, rr.beta * k, rr.gamma * k], performance.now());
  } else {
    mag = aMag * 60; // accelerometer-only fallback, rough mapping
  }
  const now = performance.now();
  if (checkSample(mag, now)) { traceSample(mag * Number(sens.value)); return; } // swing check owns the swings
  mag *= Number(sens.value);
  traceSample(mag);

  if (now - lastSwing < COOLDOWN) return;
  if (!armed) {
    if (mag > START) { armed = true; peak = mag; peakAxis = axis; }
    return;
  }
  if (mag > peak) { peak = mag; peakAxis = axis; return; }
  if (mag < peak * 0.85) {
    armed = false;
    lastSwing = now;
    const power = Math.max(0, Math.min(1, (peak - START) / (FULL - START)));
    emitSwing(power, peakAxis);
  }
}

function emitSwing(power, axis) {
  traceMark();
  send({ t: 'swing', power: Math.round(power * 100) / 100, axis: axis.map(Math.round), q: relQuat() });
  showPower(power);
}

let peakDecay = 0;
function showPower(p) {
  $('meterFill').style.width = (p * 100).toFixed(0) + '%';
  $('meterPeak').style.left = `calc(${(p * 100).toFixed(0)}% - 2px)`;
  $('meterLabel').textContent = p > 0.75 ? `Smash power ${(p * 100) | 0}%` : p > 0.35 ? `Clear power ${(p * 100) | 0}%` : `Soft touch ${(p * 100) | 0}%`;
  clearTimeout(peakDecay);
  peakDecay = setTimeout(() => ($('meterFill').style.width = '0%'), 500);
}

// ---------- swing check ----------
// Three normal swings set the sensitivity so a normal swing lands mid-range and a hard one smashes.
// Removes guesswork about thresholds: strong and gentle swingers both get the full power range.
const CHECK_SWINGS = 3;
const CHECK_TARGET = START + 0.55 * (FULL - START); // a normal swing should read ~55% power
let check = null;

function startSwingCheck() {
  check = { peaks: [], armed: false, peak: 0, last: performance.now() };
  $('status').textContent = `Swing check: give ${CHECK_SWINGS} normal swings, like hitting a clear.`;
}

// raw: angular speed (deg/s) before sensitivity. Returns true while a check is running.
function checkSample(raw, now) {
  if (!check) return false;
  if (now - check.last < COOLDOWN) return true;
  if (!check.armed) { if (raw > 150) { check.armed = true; check.peak = raw; } return true; }
  if (raw > check.peak) { check.peak = raw; return true; }
  if (raw < check.peak * 0.85) {
    check.armed = false;
    check.last = now;
    check.peaks.push(check.peak);
    traceMark();
    if (navigator.vibrate) navigator.vibrate(25);
    if (check.peaks.length < CHECK_SWINGS) {
      $('status').textContent = `Swing check: ${check.peaks.length}/${CHECK_SWINGS} ✓ keep going.`;
    } else finishSwingCheck();
  }
  return true;
}

function finishSwingCheck() {
  const sorted = check.peaks.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  check = null;
  if (median < 220) {
    $('status').textContent = 'Those were very small. Try fuller swings, from the shoulder.';
    setTimeout(startSwingCheck, 1800);
    return;
  }
  const v = Math.max(0.5, Math.min(2.5, CHECK_TARGET / median));
  sens.value = v.toFixed(1);
  store.sens = sens.value;
  $('sensOut').textContent = Number(sens.value).toFixed(1) + '×';
  localStorage.setItem('rk.swingChecked', '1');
  $('status').textContent = `Done: sensitivity ${Number(sens.value).toFixed(1)}×. A normal swing is a clear; swing harder to smash, softer for drops.`;
  if (navigator.vibrate) navigator.vibrate([20, 40, 20]);
}
$('recheck').addEventListener('click', startSwingCheck);

// ---------- timing feedback ----------
const TIMING = {
  perfect: ['PERFECT', '#ffcf3f', [15, 40, 15]],
  'early-hit': ['Early', '#f4f1e8', null],
  'late-hit': ['Late', '#f4f1e8', null],
  early: ['Too early', '#ff8f7a', null],
  late: ['Too late', '#ff8f7a', null],
  missed: ['No swing detected', '#ff8f7a', [60]],
  // Cricket: where the ball met the bat.
  'cr-middle': ['MIDDLED', '#ffcf3f', [15, 40, 15]],
  'cr-edge': ['Edge', '#f4f1e8', [25]],
  'cr-back': ['Back of the bat', '#ff8f7a', [50]],
  'cr-toe': ['Off the toe', '#f4f1e8', [25]],
  'cr-handle': ['Off the handle', '#f4f1e8', [25]],
  'cr-missed': ['Played and missed', '#ff8f7a', [60]],
  'cr-left': ['Left alone', '#f4f1e8', null],
};
function showTiming(result, ms) {
  const [label, color, buzz] = TIMING[result] || [result, '#f4f1e8', null];
  const el = $('feedback');
  el.innerHTML = label + (result === 'perfect' || result === 'missed' || ms == null ? '' : `<small>${ms > 0 ? '+' : ''}${ms} ms</small>`);
  el.style.color = color;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  if (buzz && navigator.vibrate) navigator.vibrate(buzz);
}

// ---------- live motion trace ----------
// Rolling graph of swing speed with the trigger threshold, so players can see how their swing registers.
const TRACE_SECS = 2.5;
const trace = [];  // {t, v}
const marks = [];  // t of each sent swing
function traceSample(v) { trace.push({ t: performance.now(), v }); }
function traceMark() { marks.push(performance.now()); }
function drawTrace() {
  const c = $('trace');
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const now = performance.now(), t0 = now - TRACE_SECS * 1000;
  while (trace.length && trace[0].t < t0) trace.shift();
  while (marks.length && marks[0] < t0) marks.shift();
  const vmax = FULL * 1.15;
  const y = (v) => h - 4 - Math.min(1, v / vmax) * (h - 8);
  const x = (t) => ((t - t0) / (TRACE_SECS * 1000)) * w;
  g.strokeStyle = '#9c9bc0'; g.setLineDash([4, 4]); g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, y(START)); g.lineTo(w, y(START)); g.stroke();
  g.setLineDash([]);
  g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--me').trim() || '#ff6b4a';
  g.lineWidth = 2;
  g.beginPath();
  trace.forEach((s, i) => (i ? g.lineTo(x(s.t), y(s.v)) : g.moveTo(x(s.t), y(s.v))));
  g.stroke();
  g.fillStyle = '#ffcf3f';
  for (const m of marks) { g.beginPath(); g.arc(x(m), 8, 4, 0, Math.PI * 2); g.fill(); }
  requestAnimationFrame(drawTrace);
}
requestAnimationFrame(drawTrace);

// ---------- keep the phone awake ----------
let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!wakeLock && slot >= 0) requestWakeLock();
    if (roomCode && (!ws || ws.readyState > 1)) connect();
  }
});
