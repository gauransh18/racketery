// Host display: runs the match, renders it, relays phone input.
import * as THREE from 'three';
import { PHASE } from '/shared/sim.js';
import { createMatch, sportOf, tuneDefaults, targetsOf, defaultTarget, PROTOCOL } from '/shared/sports.js';
import { TABLE } from '/shared/tt/physics.js';
import { aimFromQuat } from '/shared/input.js';
import { createWorld } from './world.js';
import { makePlayer, makeShuttle, makeBall, setHand, setFirstPerson, setEquipment, headInWrist } from './models.js';
import { sfx, unlockAudio } from './audio.js';
import { OnlineClient } from '/shared/netclient.js';
import { PoseHistory } from '/shared/cricket/pose.js';
import { rotate, conj } from '/shared/quat.js';
import { createCricketView } from './cricket.js';
import { VideoChat } from './videochat.js';

const $ = (id) => document.getElementById(id);
const COLORS = [0xff6b4a, 0x3fb6ff];

// ---------------- state ----------------
const cfg = { mode: '1p', level: 'medium', target: 11, view: localStorage.getItem('rk.view') || 'third', layout: localStorage.getItem('rk.layout') || 'split', format: localStorage.getItem('rk.crFormat') || 'overs' };
const isSplit = () => cfg.mode === '2p' && cfg.layout === 'split'; // 2 players, one screen, each their own half
cfg.sport = sportOf(localStorage.getItem('rk.sport'));
// Feel settings are kept per sport: a badminton reach on a ping-pong table would make it trivial.
const tuneDefaultsFull = () => ({ ...tuneDefaults(cfg.sport), speed: 1, cue: true, shake: true });
const tuneKey = () => `rk.tune.${cfg.sport}`;
const tune = {};
function loadTune() {
  const saved = localStorage.getItem(tuneKey()) || (cfg.sport === 'badminton' ? localStorage.getItem('rk.tune') : null);
  for (const k of Object.keys(tune)) delete tune[k];
  Object.assign(tune, tuneDefaultsFull(), JSON.parse(saved || '{}'));
}
loadTune();
const simTune = () => ({ early: tune.early, late: tune.late, reach: tune.reach, perfect: tune.perfect });
const stats = { hits: 0, perfect: 0, early: 0, late: 0, missed: 0 };
const live = [{}, {}];               // per phone slot: last swing numbers, ori rate, rtt
// Input sources per server slot (phones), and keyboard toggles per game player.
const phones = [null, null];       // {name, hand, q: THREE.Quaternion, connected}
const keyboard = [false, false];
let match = createMatch(cfg.sport, { target: cfg.target });
let screen = 'lobby';               // lobby | game | over
let paused = false;
let hitStop = 0;
let lastPhase = null;
let me = 0;                          // which game player this screen controls (online: our side)

// Online: the server runs the match; we render a replica kept in step with the server clock.
const online = {
  client: new OnlineClient(cfg.sport),
  code: null, side: -1, target: 11,
  lobby: { names: [null, null], connected: [false, false], ready: [false, false], playing: false },
  remote: { q: new THREE.Quaternion(), w: new THREE.Vector3(), at: 0 }, // opponent's racket
  inputSlot: null, held: false,
};
const isOnline = () => cfg.mode === 'online';
const inOnlineGame = () => isOnline() && screen !== 'lobby' && online.code;
function sendNet(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
// Webcam video between the two big screens of an online match.
const cams = new VideoChat({ send: sendNet, box: $('cams'), self: $('camSelf'), peer: $('camPeer'), peerAudio: $('camAudio'),
  peerMic: $('camPeerMic'), camBtn: $('camBtn'), micBtn: $('micBtn'), status: $('camStatus') });
// V: camera, M: mic (online matches only; not while typing a match code).
addEventListener('keydown', (e) => {
  if (e.repeat || !cams.active || e.target instanceof HTMLInputElement) return;
  if (e.code === 'KeyV') cams.toggle('video');
  else if (e.code === 'KeyM') cams.toggle('audio');
});
const phoneScreen = matchMedia('(pointer: coarse), (max-width: 760px)'); // no webcam calls from a phone
function syncCams() {
  const opp = 1 - online.side, L = online.lobby;
  const code = isOnline() && !phoneScreen.matches ? online.code : null;
  cams.update({ code, side: online.side, peerUp: !!(code && L.names[opp] && L.connected[opp]) });
  $('camPeerName').textContent = (code && L.names[opp]) || 'Them';
}

// ---------------- world ----------------
const world = createWorld($('view'));
const players = COLORS.map((c, i) => {
  const p = makePlayer(c, i === 1 ? { hair: 0xf2d16b, skin: 0xc68a5e } : {});
  p.rotation.y = i === 0 ? 0 : Math.PI;
  world.scene.add(p);
  return p;
});
// Cricket has its own scene (a whole ground), bat and cameras; see cricket.js.
const cricket = createCricketView(world.renderer, world.scene.background);
const isCricket = () => cfg.sport === 'cricket';
const crHist = [new PoseHistory(), new PoseHistory()];   // per phone slot: timestamped bat poses
const crKb = { at: -9, aim: 0, loft: 0, block: false };   // keyboard batting swing
// Grip calibration per phone slot: bat = phone * grip. Captured on screen from your own stance,
// so however you hold the phone (tilted, twisted, turned) your stance becomes the upright bat.
const crGrip = [null, null];
const crCal = { slot: -1, still: 0, pending: -1, ref: null };
let crEpoch = 0;                                          // host ms at sim time 0 (cricket)
const crLag = () => (Number.isFinite(tune.lag) ? tune.lag : 0.04);
// The flying object: a shuttlecock or a ball, depending on the sport.
// Everything about how a sport looks and sounds on the big screen, in one table.
//   ball: model; hit: sound; ring: landing-mark size; scale2p: ball scale in the far side view;
//   restY: height below which the ball counts as lying still; bounceY: where bounce marks sit.
const VIEW = {
  badminton: { ball: makeShuttle(), hit: 'hit', ring: 1, scale2p: 1.7, restY: 0.001, bounceY: 0.01, bounceRing: 0.4,
    shots: { smash: 'SMASH!', clear: 'Clear', drop: 'Drop', net: 'Net shot', drive: 'Drive', lift: 'Lift' } },
  tabletennis: { ball: makeBall(0xfff7e8, 0.032, 1), hit: 'paddle', ring: 0.5, scale2p: 1.5, restY: 0.025, bounceY: TABLE.height + 0.003, bounceRing: 0.3,
    shots: { smash: 'SMASH!', drive: 'Topspin', block: 'Block', push: 'Push', lob: 'Lob' } },
  tennis: { ball: makeBall(0xd9f23a, 0.05, 1), hit: 'hit', ring: 0.8, scale2p: 1.6, restY: 0.04, bounceY: 0.01, bounceRing: 0.45,
    shots: { smash: 'SMASH!', drive: 'Topspin', volley: 'Volley', slice: 'Slice', drop: 'Drop shot', lob: 'Lob' } },
  pickleball: { ball: makeBall(0xf2e33a, 0.052, 1), hit: 'paddle', ring: 0.6, scale2p: 1.5, restY: 0.045, bounceY: 0.01, bounceRing: 0.4,
    shots: { smash: 'SMASH!', drive: 'Drive', volley: 'Volley', dink: 'Dink', lob: 'Lob' } },
  squash: { ball: makeBall(0x1b1b1f, 0.036, 1), hit: 'hit', ring: 0.6, scale2p: 1.4, restY: 0.025, bounceY: 0.01, bounceRing: 0.3,
    shots: { kill: 'KILL!', drive: 'Drive', drop: 'Drop', lob: 'Lob' } },
};
for (const v of Object.values(VIEW)) { v.ball.visible = false; world.scene.add(v.ball); }
const view = () => VIEW[cfg.sport] || VIEW.badminton;
let shuttle = VIEW.badminton.ball;
function applySport() {
  world.setSport(cfg.sport);
  players.forEach((p, i) => {
    setEquipment(p, cfg.sport);
    p.rotation.y = !match.facing || match.facing(i) > 0 ? 0 : Math.PI; // squash: both face the front wall
  });
  document.querySelector('#modeSeg [data-mode="online"]').hidden = isCricket(); // cricket is local only
  document.body.classList.toggle('cricket', isCricket());
  if (isCricket() && cfg.mode === 'online') document.querySelector('#modeSeg [data-mode="1p"]').click();
  modeLabels();
  for (const v of Object.values(VIEW)) v.ball.visible = false;
  shuttle = view().ball;
  document.querySelectorAll('#sportSeg button').forEach((b) => b.classList.toggle('on', b.dataset.sport === cfg.sport));
  buildTargetSeg();
}

// "Game to" choices differ per sport (tennis: games in the set).
function buildTargetSeg() {
  const opts = targetsOf(cfg.sport);
  if (!opts.includes(Number(cfg.target))) cfg.target = defaultTarget(cfg.sport);
  const seg = $('targetSeg');
  const unit = cfg.sport === 'tennis' ? ['game', 'games'] : isCricket() ? ['over', 'overs'] : null;
  seg.innerHTML = opts.map((t) => `<button data-target="${t}" class="${t === Number(cfg.target) ? 'on' : ''}">${t}${unit ? ' ' + unit[t === 1 ? 0 : 1] : ''}</button>`).join('');
  document.querySelector('#targetField .lbl').textContent = cfg.sport === 'tennis' ? 'Set to' : isCricket() ? 'Innings' : 'Game to';
}
// Mode names read differently for batting.
function modeLabels() {
  const L = isCricket() ? { '1p': '1 Player vs bowler', '2p': '2 Players (take turns)', practice: 'Nets' }
    : { '1p': '1 Player vs CPU', '2p': '2 Players', practice: 'Practice' };
  for (const [k, v] of Object.entries(L)) document.querySelector(`#modeSeg [data-mode="${k}"]`).textContent = v;
  document.querySelector('#levelField .lbl').textContent = isCricket() ? 'Bowler' : 'CPU level';
}
const racketQ = [new THREE.Quaternion(), new THREE.Quaternion()];

// ---------------- networking ----------------
// sessionStorage: two tabs on one machine must not fight over the same room.
let ws = null, roomCode = sessionStorage.getItem('rk.room') || null, info = null;

async function connect() {
  if (!info) info = await fetch('/api/info').then((r) => r.json()).catch(() => null);
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: 'host:create', code: roomCode }));
  ws.onmessage = (e) => onNet(JSON.parse(e.data));
  ws.onclose = () => setTimeout(connect, 1500);
}
function sendToWs(slot, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'to', slot, msg })); }
// Prefer the phone's direct link; fall back to the server relay.
function sendTo(slot, msg) {
  const r = rtc[slot];
  if (r && r.ctl && r.ctl.readyState === 'open') r.ctl.send(JSON.stringify(msg)); else sendToWs(slot, msg);
}

// ---------------- direct phone links (WebRTC) ----------------
// The phone offers; we answer through the server, then talk over the local network.
const rtc = [null, null]; // per phone slot: { pc, ctl, fast }
function closeRtc(slot) {
  const r = rtc[slot];
  if (r) { r.pc.onconnectionstatechange = null; r.pc.close(); }
  rtc[slot] = null;
}
function onRtc(slot, m) {
  if (m.sdp && m.sdp.type === 'offer') {
    closeRtc(slot); // phone reconnected: replace the old link
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
    const r = { pc, ctl: null, fast: null };
    rtc[slot] = r;
    pc.onicecandidate = (e) => { if (e.candidate) sendToWs(slot, { t: 'rtc', cand: e.candidate.toJSON() }); };
    pc.ondatachannel = (e) => {
      const ch = e.channel;
      if (ch.label === 'ctl') r.ctl = ch; else r.fast = ch;
      ch.onmessage = (ev) => { try { onPhone(slot, JSON.parse(ev.data)); } catch {} };
      ch.onopen = ch.onclose = () => refreshLobby();
    };
    pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState) && rtc[slot] === r) closeRtc(slot); refreshLobby(); };
    pc.setRemoteDescription(m.sdp)
      .then(() => pc.createAnswer())
      .then((a) => pc.setLocalDescription(a))
      .then(() => sendToWs(slot, { t: 'rtc', sdp: pc.localDescription.toJSON() }))
      .catch(() => closeRtc(slot));
  } else if (m.cand && rtc[slot]) {
    rtc[slot].pc.addIceCandidate(m.cand).catch(() => {});
  }
}
const isDirect = (slot) => !!(rtc[slot] && rtc[slot].ctl && rtc[slot].ctl.readyState === 'open');

// Swings and buttons arrive on both paths; act on each once.
const seenMsgs = [new Set(), new Set()];
function duplicate(slot, msg) {
  if (msg.id == null) return false;
  const key = `${msg.sid}:${msg.id}`, seen = seenMsgs[slot];
  if (seen.has(key)) return true;
  seen.add(key);
  if (seen.size > 64) seen.delete(seen.values().next().value);
  return false;
}

function onNet(m) {
  switch (m.t) {
    case 'room': {
      checkVersion(m.proto);
      // If we thought we were in an online match, the server re-seats us right after this.
      // If it doesn't (it restarted, e.g. during a deploy), that match is gone: say so.
      clearTimeout(seatCheck);
      if (online.code) seatCheck = setTimeout(() => {
        if (screen !== 'lobby') toLobby();
        leaveOnline();
        setOnlineStatus('The online match ended because the server restarted. Create or join a new one.', true);
      }, 2000);
      roomCode = m.code;
      sessionStorage.setItem('rk.room', roomCode);
      online.inputSlot = null; // resend which phone plays, after (re)connecting
      $('roomCode').textContent = roomCode;
      const base = info ? info.controllerBase : `https://${location.hostname}:8443/c`;
      const url = `${base}#${roomCode}`;
      $('joinUrl').textContent = url;
      $('joinUrl').href = url;
      $('phoneJoin').href = base;
      $('qr').src = `/api/qr.svg?d=${encodeURIComponent(url)}`;
      break;
    }
    case 'player:join':
      phones[m.slot] = {
        ...(phones[m.slot] || {}), name: m.name, hand: phones[m.slot]?.hand || 'R', connected: true,
        q: phones[m.slot]?.q || new THREE.Quaternion(), w: phones[m.slot]?.w || new THREE.Vector3(), at: 0,
      };
      sfx.click();
      crHist[m.slot] = new PoseHistory(); // a reloaded phone page restarts its clock
      routeSent = { slot: -1, on: null }; // a (re)joined phone starts without our routing hint
      refreshLobby();
      pushStatus();
      break;
    case 'player:leave':
      if (phones[m.slot]) phones[m.slot].connected = false;
      closeRtc(m.slot);
      refreshLobby();
      break;
    case 'from':
      if (m.msg && m.msg.t === 'rtc') onRtc(m.slot, m.msg);
      else onPhone(m.slot, m.msg);
      break;
    default:
      if (m.t.startsWith('online:')) onOnline(m);
  }
}

// ---------------- versions ----------------
// Right after a deploy, a page and the server can briefly run different versions. An old page
// reloads itself (once per version); an old server gets online play paused until it updates.
let serverOutdated = false;
let seatCheck = 0;
function checkVersion(proto) {
  if (serverOutdated) setOnlineStatus('');
  serverOutdated = false;
  if (proto === PROTOCOL) { sessionStorage.removeItem('rk.reloadedFor'); refreshLobby(); return; }
  if (typeof proto === 'number' && proto > PROTOCOL) {
    if (sessionStorage.getItem('rk.reloadedFor') !== String(proto)) {
      sessionStorage.setItem('rk.reloadedFor', String(proto));
      location.reload();
    }
    return;
  }
  serverOutdated = true; // server is older than this page: it is still updating
  refreshLobby();
}

// ---------------- online ----------------
function onOnline(m) {
  const now = performance.now();
  const c = online.client;
  switch (m.t) {
    case 'online:joined':
      clearTimeout(seatCheck);
      // A reload mid-match comes back in another mode; switch to Online so we don't leave the match.
      if (cfg.mode !== 'online') {
        cfg.mode = 'online';
        document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === 'online'));
      }
      online.code = m.code; online.side = m.side; online.target = m.target;
      if (m.sport) setSport(m.sport); // both screens must run the same game (never guess it)
      sessionStorage.setItem('rk.online', JSON.stringify({ code: m.code, token: m.token }));
      setOnlineStatus('');
      if (m.playing && screen === 'lobby') enterOnlineGame(online.lobby.names);
      refreshLobby();
      break;
    case 'online:error':
      setOnlineStatus(m.reason, true);
      break;
    case 'online:lobby':
      online.lobby = m;
      refreshLobby();
      if (screen === 'over') overOnlineText();
      break;
    case 'online:peer-left':
      if (screen !== 'lobby') { toLobby(); }
      setOnlineStatus('Your opponent left the match.', true);
      break;
    case 'online:pong':
      c.onPong(m.c, now);
      break;
    case 'online:start':
      if (m.sport) setSport(m.sport);
      online.lobby.names = m.names;
      enterOnlineGame(m.names);
      break;
    case 'online:snap':
      c.onSnap(m.s, m.paused, now);
      break;
    case 'online:ev':
      for (const e of m.ev) c.onEvent(e, now);
      if (screen !== 'lobby') handleEvents(m.ev);
      break;
    case 'online:ori':
      online.remote.q.set(m.q[0], m.q[1], m.q[2], m.q[3]);
      online.remote.w.set(m.w[0], m.w[1], m.w[2]);
      online.remote.at = now;
      break;
    case 'online:rtc':
      cams.onSignal(m.d);
      break;
  }
}

function setOnlineStatus(text, err = false) {
  $('onStatus').textContent = text;
  $('onStatus').classList.toggle('err', err);
}

function myName() {
  const s = slotForPlayer(me);
  return s >= 0 ? phones[s].name : 'Player';
}

$('onCreate').addEventListener('click', () => {
  sendNet({ t: 'online:create', name: myName(), target: Number(cfg.target), sport: cfg.sport });
  sfx.click();
});
$('onJoin').addEventListener('click', () => {
  const code = $('onCode').value.trim().toUpperCase();
  if (code.length < 4) { setOnlineStatus('Enter the code your friend sees.', true); return; }
  const saved = JSON.parse(sessionStorage.getItem('rk.online') || 'null');
  sendNet({ t: 'online:join', code, name: myName(), token: saved && saved.code === code ? saved.token : undefined });
  sfx.click();
});
$('onCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('onJoin').click(); });
$('onLeave').addEventListener('click', leaveOnline);
function leaveOnline() {
  sendNet({ t: 'online:leave' });
  online.code = null; online.side = -1;
  sessionStorage.removeItem('rk.online');
  setOnlineStatus('');
  refreshLobby();
}

function enterOnlineGame(names) {
  online.client.reset(cfg.sport);
  match = online.client.match;
  me = online.side;
  for (const pi of [0, 1]) {
    const mp = match.players[pi];
    mp.name = (names && names[pi]) || `P${pi + 1}`;
    mp.kind = pi === me ? playerKind(me) : 'remote';
  }
  beginGame({ practice: false, target: online.target, names: match.players.map((p) => p.name) });
}

// Ping for clock sync; tell the server which phone plays and whether play must hold.
setInterval(() => {
  if (!online.code) return;
  sendNet(online.client.pingMsg(performance.now()));
}, 500);
function syncOnlineInput() {
  if (!isOnline()) return;
  const slot = slotForPlayer(me);
  if (slot !== online.inputSlot) { online.inputSlot = slot; sendNet({ t: 'online:input', slot }); }
  const hold = inOnlineGame() && screen === 'game' && match.players[me].kind === 'phone' && slot < 0;
  if (hold !== online.held) { online.held = hold; sendNet({ t: 'online:hold', on: hold }); }
}

// Which game player a phone slot drives. In 1P mode any single phone is P1.
function playerForSlot(slot) {
  if (cfg.mode === '2p') return slot;
  const first = phones.findIndex((p) => p && p.connected);
  return slot === first ? me : -1;
}
function slotForPlayer(pi) {
  for (let s = 0; s < 2; s++) if (phones[s] && phones[s].connected && playerForSlot(s) === pi) return s;
  return -1;
}

function onPhone(slot, msg) {
  const ph = phones[slot];
  if (!ph || duplicate(slot, msg)) return;
  const pi = playerForSlot(slot);
  switch (msg.t) {
    case 'ori':
      ph.q.set(msg.q[0], msg.q[1], msg.q[2], msg.q[3]);
      if (msg.w) ph.w.set(msg.w[0], msg.w[1], msg.w[2]); else ph.w.set(0, 0, 0);
      ph.at = performance.now();
      live[slot].oriCount = (live[slot].oriCount || 0) + 1;
      // Cricket judges contact from these poses, placed on the host clock by the phone's own timestamp.
      // (An older phone page sends no ts: then arrival time is used, slightly less precise.)
      {
        const G = crGrip[slot], w0 = msg.w || [0, 0, 0];
        const qb = G ? qMul(msg.q, G) : msg.q, wb = G ? rotate(conj(G), w0) : w0; // body rates follow the grip
        crHist[slot].add(qb, wb, msg.ts ?? null, ph.at, Math.min(150, (live[slot].rtt || 0) / 2));
      }
      break;
    case 'pong':
      live[slot].rtt = Math.round(performance.now() - msg.ts);
      break;
    case 'cfg':
      if (msg.hand) ph.hand = msg.hand;
      if (msg.name) ph.name = msg.name;
      refreshLobby();
      break;
    case 'calib':
      // Cricket: tapping Calibrate on the phone opens the on-screen stance calibration.
      if (isCricket() && screen === 'game' && crGrip[slot]) crCalRequest(slot);
      break; // racket sports: orientation stays absolute (gravity-true); only the phone's yaw reference changed
    case 'swing':
      if (pi < 0 || screen !== 'game' || paused) break;
      if (isCricket()) { sfx.whoosh(); break; } // the bat's pose decides everything; no swing events
      live[slot].power = msg.power;
      live[slot].aim = aimFromQuat(msg.q);
      live[slot].swingAt = performance.now();
      // Online: the server already got this swing straight from the phone.
      // Local: judge it at the moment it happened, minus this phone's measured one-way delay
      // (tiny on a direct link, larger when it detours through a cloud server).
      if (!inOnlineGame()) {
        const oneWay = Math.min(0.25, (live[slot].rtt || 0) / 2000);
        match.swing(pi, msg.power, live[slot].aim, match.t - oneWay * tune.speed);
      }
      sfx.whoosh();
      break;
    case 'btn':
      if (msg.id === 'start' && !isOnline()) { // online: the server reads the phone's start itself
        if (screen === 'lobby' && !$('startBtn').disabled) startMatch();
        else if (screen === 'over') startMatch();
      }
      break;
  }
}

// ---------------- lobby ----------------
function segment(id, key, onChange) {
  const el = $(id);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    el.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    cfg[key] = b.dataset[key];
    sfx.click();
    onChange && onChange();
  });
}
segment('modeSeg', 'mode', () => { resetSlotRows(); refreshLobby(); });
segment('sportSeg', 'sport', () => setSport(cfg.sport, true));

// Switch sport: scenery, equipment, the feel settings for that sport, and an idle match to match.
function setSport(sport, fromUser = false) {
  sport = sportOf(sport);
  if (sport === cfg.sport && !fromUser && shuttle === (VIEW[sport] || VIEW.badminton).ball) return;
  if (fromUser && online.code) { leaveOnline(); setOnlineStatus('Left the online match to switch sport.', true); }
  cfg.sport = sport;
  localStorage.setItem('rk.sport', sport);
  loadTune();
  if (screen === 'lobby') match = createMatch(cfg.sport, { target: Number(cfg.target) });
  applySport();
  syncTuneUI();
  applyTune();
  if (screen === 'lobby') { cricket.setMode('lobby'); refreshLobby(); }
}
segment('levelSeg', 'level');
segment('formatSeg', 'format', () => localStorage.setItem('rk.crFormat', cfg.format));
document.querySelectorAll('#formatSeg button').forEach((b) => b.classList.toggle('on', b.dataset.format === cfg.format));
segment('viewSeg', 'view', () => localStorage.setItem('rk.view', cfg.view));
segment('layoutSeg', 'layout', () => { localStorage.setItem('rk.layout', cfg.layout); refreshLobby(); });
document.querySelectorAll('#layoutSeg button').forEach((b) => b.classList.toggle('on', b.dataset.layout === cfg.layout));
document.querySelectorAll('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === cfg.view));
segment('targetSeg', 'target');
document.querySelectorAll('[data-kb]').forEach((cb) => cb.addEventListener('change', () => {
  keyboard[Number(cb.dataset.kb)] = cb.checked;
  refreshLobby();
}));

function inputLabel(pi) {
  const s = slotForPlayer(pi);
  if (s >= 0) return { text: `${phones[s].name} · phone${phones[s].hand === 'L' ? ' (left hand)' : ''} · ${isDirect(s) ? 'direct link' : 'via server'}`, ok: true };
  if (keyboard[isOnline() ? 0 : pi]) return { text: 'Keyboard', ok: true };
  if (isCricket()) {
    if (cfg.mode !== '2p' && pi === 1) return { text: `Bowler (CPU, ${cfg.mode === 'practice' ? 'nets' : cfg.level})`, ok: true };
    const s0 = slotForPlayer(0);
    if (cfg.mode === '2p' && pi === 1 && (s0 >= 0 || keyboard[0])) return { text: `Shares P1's ${s0 >= 0 ? 'phone' : 'keyboard'} (pass it over at the innings break)`, ok: true };
  }
  if (cfg.mode === 'practice' && pi === 1) return { text: 'Practice partner (CPU)', ok: true };
  if (cfg.mode === '1p' && pi === 1) return { text: `CPU (${cfg.level})`, ok: true };
  const known = phones.find((p, s) => p && !p.connected && playerForSlot(s) === pi);
  return { text: known ? 'Phone disconnected…' : 'Scan the QR code', ok: false };
}

function refreshLobby() {
  const on = isOnline();
  if (!on && online.code) leaveOnline();
  syncCams();
  if (!inOnlineGame()) me = on && online.side >= 0 ? online.side : 0;
  $('onlineField').hidden = !on;
  $('onPick').hidden = !!online.code;
  $('onCreate').disabled = $('onJoin').disabled = serverOutdated;
  if (on && serverOutdated) setOnlineStatus('The game server is updating. Online play will be back in a minute.', true);
  $('onIn').hidden = !online.code;
  $('onCodeShow').textContent = online.code || '';
  $('levelField').style.display = cfg.mode === '1p' ? '' : 'none';
  syncOnlineInput();
  if (on) return refreshOnlineLobby();
  // 2P: split screen gives each player their own view; the classic side view has no view choice.
  $('viewField').style.display = cfg.mode === '2p' && !isSplit() && !isCricket() ? 'none' : '';
  $('layoutField').style.display = cfg.mode === '2p' && !isCricket() ? '' : 'none';
  $('targetField').style.display = cfg.mode === 'practice' ? 'none' : '';
  $('formatField').style.display = isCricket() && cfg.mode === '1p' ? '' : 'none';
  if (isCricket()) $('levelField').style.display = cfg.mode === 'practice' ? 'none' : '';
  $('startBtn').textContent = cfg.mode === 'practice' ? (isCricket() ? 'Start nets' : 'Start practice') : isCricket() ? 'Start innings' : 'Start match';
  let ready = true;
  for (const pi of [0, 1]) {
    const li = document.querySelector(`#slots li[data-slot="${pi}"]`);
    const lab = inputLabel(pi);
    li.querySelector('.st').textContent = lab.text;
    li.querySelector('.st').classList.toggle('ok', lab.ok);
    li.querySelector('.kb').style.visibility = cfg.mode !== '2p' && pi === 1 ? 'hidden' : '';
    if (!lab.ok) ready = false;
  }
  $('startBtn').disabled = !ready;
}

function refreshOnlineLobby() {
  $('viewField').style.display = '';
  $('targetField').style.display = online.code ? 'none' : '';
  const L = online.lobby, opp = 1 - (online.side >= 0 ? online.side : 0);
  const mine = inputLabel(me);
  const rows = document.querySelectorAll('#slots li');
  rows[0].querySelector('.who').textContent = 'You';
  rows[0].querySelector('.st').textContent = mine.text;
  rows[0].querySelector('.st').classList.toggle('ok', mine.ok);
  rows[0].querySelector('.kb').style.visibility = '';
  let oppText = 'Create a match or join one with a code';
  if (online.code) {
    oppText = !L.names[opp] ? `Waiting for a friend to join with code ${online.code}…`
      : !L.connected[opp] ? `${L.names[opp]} disconnected…`
      : L.ready[opp] ? `${L.names[opp]} is ready` : `${L.names[opp]} joined`;
  }
  rows[1].querySelector('.who').textContent = 'Them';
  rows[1].querySelector('.st').textContent = oppText;
  rows[1].querySelector('.st').classList.toggle('ok', !!(online.code && L.names[opp] && L.connected[opp]));
  rows[1].querySelector('.kb').style.visibility = 'hidden';
  const iAmReady = online.side >= 0 && L.ready[online.side];
  $('startBtn').textContent = iAmReady ? 'Ready ✓ waiting…' : 'Ready';
  $('startBtn').disabled = !(online.code && mine.ok && L.names[opp] && L.connected[opp]) || iAmReady;
  // Swatch colours follow the side we play.
  rows[0].querySelector('.sw').style.background = online.side === 1 ? 'var(--p1)' : 'var(--p0)';
  rows[1].querySelector('.sw').style.background = online.side === 1 ? 'var(--p0)' : 'var(--p1)';
  if (online.code && !$('onStatus').classList.contains('err')) {
    setOnlineStatus(info && info.publicUrl ? `Friend opens ${info.publicUrl} and joins with ${online.code}.` : `Your friend opens this game's address and joins with ${online.code}.`);
  }
}

function resetSlotRows() {
  const rows = document.querySelectorAll('#slots li');
  rows.forEach((r, i) => { r.querySelector('.who').textContent = `P${i + 1}`; r.querySelector('.sw').style.background = ''; });
}

$('startBtn').addEventListener('click', () => (isOnline() ? readyOnline() : startMatch()));
$('againBtn').addEventListener('click', () => (isOnline() ? readyOnline() : startMatch()));
function readyOnline() { sendNet({ t: 'online:ready', on: true }); unlockAudio(); sfx.click(); }
$('menuBtn').addEventListener('click', toLobby);
function exitToMenu() {
  if (screen === 'lobby') return;
  if (inOnlineGame()) { if (confirm('Leave the online match?')) { leaveOnline(); toLobby(); } return; }
  toLobby();
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') exitToMenu(); });
$('hudMenu').addEventListener('click', exitToMenu); // touch screens have no Esc key
addEventListener('pointerdown', unlockAudio);
addEventListener('keydown', unlockAudio);

function playerName(pi) {
  const s = slotForPlayer(pi);
  if (s >= 0) return phones[s].name;
  if (inOnlineGame()) return match.players[pi].name;
  if (cfg.mode === 'practice' && pi === 1) return 'Coach';
  if (cfg.mode === '1p' && pi === 1) return 'CPU';
  return `P${pi + 1}`;
}
function playerKind(pi) {
  if (isOnline() && pi !== me) return 'remote';
  if (cfg.mode !== '2p' && !isOnline() && pi === 1) return 'ai'; // 1P / practice: P2 is always the CPU
  if (slotForPlayer(pi) >= 0) return 'phone';
  if (keyboard[isOnline() ? 0 : pi]) return 'keyboard';
  return 'ai';
}

function startMatch() {
  if (screen === 'lobby' && $('startBtn').disabled) return;
  unlockAudio();
  if (isCricket()) return startCricket();
  const practice = cfg.mode === 'practice';
  match = createMatch(cfg.sport, { target: Number(cfg.target), practice, tune: simTune() });
  Object.assign(stats, { hits: 0, perfect: 0, early: 0, late: 0, missed: 0 });
  renderStats();
  for (const pi of [0, 1]) {
    const s = slotForPlayer(pi);
    const hand = s >= 0 ? phones[s].hand : 'R';
    const level = practice && pi === 1 ? 'feeder' : cfg.level;
    match.setPlayer(pi, { kind: playerKind(pi), level, name: playerName(pi), hand });
    setHand(players[pi], hand);
  }
  match.start();
  beginGame({ practice, target: Number(cfg.target), names: [playerName(0), playerName(1)] });
}

// View/HUD setup shared by local and online games.
function beginGame({ practice, target, names }) {
  screen = 'game';
  lastPhase = null;
  hitStop = 0;
  Object.assign(stats, { hits: 0, perfect: 0, early: 0, late: 0, missed: 0 });
  renderStats();
  const fp = (cfg.mode !== '2p' || isSplit()) && cfg.view === 'first';
  world.view.split = isSplit();
  world.rig.mode = cfg.mode === '2p' && !isSplit() ? '2p' : fp ? 'fp' : '1p';
  world.rig2.mode = isSplit() ? world.rig.mode : 'lobby';
  $('splitLine').hidden = !isSplit();
  for (const pi of [0, 1]) {
    const s = slotForPlayer(pi);
    setHand(players[pi], s >= 0 ? phones[s].hand : 'R'); // also resets first-person offsets
    setFirstPerson(players[pi], fp && pi === me);
  }
  $('scoreboard').hidden = practice;
  $('practiceStats').hidden = !practice;
  // Far side camera in classic 2P; narrower halves in split screen; tiny-looking in first person.
  shuttle.scale.setScalar(cfg.mode === '2p' && !isSplit() ? view().scale2p : cfg.view === 'first' ? 1.4 : isSplit() ? 1.2 : 1);
  players.forEach((p, i) => { p.rotation.y = match.facing(i) > 0 ? 0 : Math.PI; });
  $('lobby').hidden = true;
  $('over').hidden = true;
  $('hud').hidden = false;
  $('n0').textContent = names[0];
  $('n1').textContent = names[1];
  $('toLabel').textContent = match.scoreLabel();
  updateScore(false);
  syncTuneUI();
}

function toLobby() {
  screen = 'lobby';
  match = createMatch(cfg.sport, { target: Number(cfg.target) });
  cricket.setMode('lobby');
  $('crHud').hidden = true;
  $('crCalib').hidden = true;
  crCal.slot = -1; crCal.pending = -1;
  $('scoreboard').hidden = false;
  world.rig.mode = 'lobby';
  world.rig2.mode = 'lobby';
  world.view.split = false;
  $('splitLine').hidden = true;
  $('fpCue2').className = '';
  setFirstPerson(players[0], false);
  setFirstPerson(players[1], false);
  $('fpCue').className = '';
  $('lobby').hidden = false;
  $('over').hidden = true;
  $('hud').hidden = true;
  refreshLobby();
  pushStatus();
}

// ---------------- keyboard players ----------------
const keys = new Set();
addEventListener('keydown', (e) => {
  if (e.repeat) return;
  keys.add(e.code);
  if (screen !== 'game') return;
  if (isCricket()) return cricketKey(e);
  const bind = [
    { swing: 'Space', smash: 'KeyW', soft: 'KeyS', left: 'KeyA', right: 'KeyD' },
    { swing: 'Enter', smash: 'ArrowUp', soft: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' },
  ];
  for (const pi of [0, 1]) {
    // Online: P1 keys drive whichever side we play.
    const b = bind[inOnlineGame() ? (pi === me ? 0 : 1) : pi];
    if (e.code !== b.swing || match.players[pi].kind !== 'keyboard') continue;
    e.preventDefault();
    const power = keys.has(b.smash) ? 0.95 : keys.has(b.soft) ? 0.2 : 0.6;
    const aim = ((keys.has(b.right) ? 1 : 0) - (keys.has(b.left) ? 1 : 0)) * 0.85;
    if (inOnlineGame()) sendNet({ t: 'online:swing', power, aim, at: online.client.serverNow(performance.now()) });
    else match.swing(pi, power, aim);
    sfx.whoosh();
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));

// ---------------- HUD ----------------
let calloutTimer = 0;
function callout(text, color = '#fbf6ea') {
  const el = $('callout');
  el.textContent = text;
  el.style.color = color;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(calloutTimer);
  calloutTimer = setTimeout(() => el.classList.remove('show'), 1600);
}
function hint(text) { $('hint').textContent = text || ''; }

function updateScore(bump, who = -1) {
  $('toLabel').textContent = match.scoreLabel(); // tennis: 15 – 30 / Deuce / Adv
  $('s0').textContent = match.score[0];
  $('s1').textContent = match.score[1];
  $('sv0').classList.toggle('on', match.server === 0);
  $('sv1').classList.toggle('on', match.server === 1);
  if (bump && who >= 0) {
    const el = $('s' + who);
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  }
}

// Phone status lines + haptics
function pushStatus() {
  for (let s = 0; s < 2; s++) {
    if (!phones[s] || !phones[s].connected) continue;
    const pi = playerForSlot(s);
    let text;
    if (isCricket()) text = cricketStatus(s);
    else if (pi < 0) text = 'Spectating. 1-player mode uses the first phone.';
    else if (screen === 'lobby') text = 'Hold like a racket, screen facing you, tap Calibrate. Waiting for start…';
    else if (screen === 'over') text = match.winner === pi ? 'You win! Tap Start / Next for a rematch.' : 'Good game! Tap Start / Next for a rematch.';
    else if (match.practice) text = 'Practice: swing when the shuttle reaches you. Feedback shows here and on screen.';
    else if (match.phase === PHASE.SERVE) text = match.server === pi ? 'Your serve: swing! Soft = short serve, hard = long.' : 'Get ready to return.';
    else text = `Score ${match.score[pi]} – ${match.score[1 - pi]}`;
    sendTo(s, { t: 'status', text });
  }
}
function haptic(pi, ms) { const s = slotForPlayer(pi); if (s >= 0) sendTo(s, { t: 'haptic', ms }); }

function renderStats() {
  const total = stats.hits + stats.early + stats.late + stats.missed;
  const pct = total ? Math.round((stats.hits / total) * 100) : 0;
  $('practiceStats').innerHTML =
    `<div><span>Returned</span>${stats.hits}/${total} (${pct}%)</div>` +
    `<div><span>Perfect</span>${stats.perfect}</div>` +
    `<div><span>Too early</span>${stats.early}</div>` +
    `<div><span>Too late</span>${stats.late}</div>` +
    `<div><span>No swing</span>${stats.missed}</div>`;
}

const TIMING_TEXT = {
  perfect: ['PERFECT', '#ffcf3f'],
  'early-hit': ['Early', '#fbf6ea'],
  'late-hit': ['Late', '#fbf6ea'],
  early: ['Too early', '#ff8f7a'],
  late: ['Too late', '#ff8f7a'],
  missed: ['No swing detected', '#ff8f7a'],
};
function showTiming(e) {
  const [label, color] = TIMING_TEXT[e.result] || [e.result, '#fbf6ea'];
  // Split screen: each player's verdict appears under their own half.
  const el = $('timing' + (isSplit() && e.who === 1 ? '2' : ''));
  el.classList.toggle('half', isSplit());
  const ms = e.result === 'perfect' || e.result === 'missed' ? '' : `<small>${e.ms > 0 ? '+' : ''}${e.ms} ms</small>`;
  el.innerHTML = `${label}${ms}`;
  el.style.color = color;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  if (e.result === 'perfect' || e.result === 'early-hit' || e.result === 'late-hit') stats.hits++;
  if (e.result === 'perfect') stats.perfect++;
  if (e.result === 'early') stats.early++;
  if (e.result === 'late') stats.late++;
  if (e.result === 'missed') stats.missed++;
  if (e.replaces && stats[e.replaces] > 0) stats[e.replaces]--;
  renderStats();
  const s = slotForPlayer(e.who);
  if (s >= 0) { live[s].timing = `${e.result} ${e.ms > 0 ? '+' : ''}${e.ms}ms`; sendTo(s, { t: 'timing', result: e.result, ms: e.ms }); }
}

// Shot names live in VIEW[sport].shots.

function handleEvents(events) {
  for (const e of events) {
    switch (e.type) {
      case 'hit': {
        const big = e.shot === 'smash';
        if (big) { sfx.smash(); world.shake(0.55); if (!inOnlineGame()) hitStop = 0.07; world.puff(match.shuttle.p, 16, 0xffffff, 5); }
        else if (view().hit === 'paddle') { sfx.paddle(e.power); world.shake(0.04); world.puff(match.shuttle.p, 3, 0xffffff, 1.2); }
        else { sfx.hit(e.power); world.shake(0.08); world.puff(match.shuttle.p, 6, 0xffffff, 2.5); }
        haptic(e.who, big ? 70 : 35);
        if (big) callout('SMASH!', e.who === 0 ? '#ff6b4a' : '#3fb6ff');
        const names = view().shots;
        hint(names[e.shot] ? `${playerName(e.who)}: ${names[e.shot]}` : '');
        break;
      }
      case 'timing': if (!inOnlineGame() || e.who === me) showTiming(e); break;
      case 'net': sfx.net(); world.puff(match.shuttle.p, 5, 0xdedede, 1.5); break;
      case 'whiff': sfx.whoosh(); break;
      case 'land': sfx.land(e.in); world.landMark(e.x, e.z, e.in, 0.01, view().ring); world.puff([e.x, 0.05, e.z], 6, e.in ? 0x7dffa8 : 0xff5a4a, 2); break;
      case 'bounce': sfx.pock(); world.landMark(e.x, e.z, e.in !== false, view().bounceY, view().bounceRing); break;
      case 'wall': sfx.pock(); break;
      case 'fault': callout('FAULT', '#fbf6ea'); hint('Second serve'); break;
      case 'game': callout('GAME', e.winner === 0 ? '#ff6b4a' : '#3fb6ff'); break;
      case 'let': callout('LET', '#fbf6ea'); hint('Serve clipped the net: replay'); break;
      case 'point': {
        if (match.practice) {
          if (e.reason === 'out' || e.reason === 'into the net') callout(e.reason === 'out' ? 'OUT' : 'NET', '#fbf6ea');
          break;
        }
        const human = inOnlineGame() ? e.winner === me : match.players[e.winner].kind !== 'ai';
        sfx.point(cfg.mode === '2p' || human);
        const color = e.winner === 0 ? '#ff6b4a' : '#3fb6ff';
        const label = e.reason === 'out' ? 'OUT!' : e.reason === 'into the net' ? 'NET!' : e.reason === 'fault' ? 'FAULT' : e.reason === 'smash winner' ? 'KILLER!' : 'POINT!';
        callout(label, color);
        hint(`Point ${playerName(e.winner)}${e.rally > 4 ? ` · ${e.rally}-shot rally` : ''}`);
        updateScore(true, e.winner);
        haptic(e.winner, 25);
        const [a, b] = e.score, t = Number(cfg.target);
        if (cfg.sport !== 'tennis' && match.winner < 0 && (a >= t - 1 || b >= t - 1) && a !== b) setTimeout(() => callout('GAME POINT', '#ffcf3f'), 900);
        break;
      }
      case 'serve':
        updateScore(false);
        hint(inOnlineGame() ? (e.server === me ? 'Your serve: swing!' : `${playerName(e.server)} to serve`) : match.practice ? `Coach is feeding. Swing when the ${world.rig.mode === 'fp' ? 'screen edge glows' : 'ring lights up'}.` : match.players[e.server].kind === 'ai' ? `${playerName(e.server)} to serve` : `${playerName(e.server)}: swing to serve`);
        sfx.serveReady();
        break;
      case 'over':
        showOver();
        break;
    }
  }
  if (match.phase !== lastPhase) { lastPhase = match.phase; pushStatus(); }
}

function showOver() {
  screen = 'over';
  sfx.win();
  const w = match.winner;
  $('overTitle').textContent = `${playerName(w)} wins!`;
  $('overTitle').style.color = w === 0 ? '#ff6b4a' : '#3fb6ff';
  $('overScore').textContent = `${match.score[0]} – ${match.score[1]}`;
  $('overStats').textContent = cfg.mode === '1p' ? `vs CPU (${cfg.level})` : isOnline() ? 'Online match' : 'Local 2-player';
  $('againBtn').textContent = 'Rematch';
  $('againBtn').disabled = false;
  $('over').hidden = false;
  if (isOnline()) overOnlineText();
  hint('');
  pushStatus();
}

function overOnlineText() {
  const L = online.lobby, opp = 1 - online.side;
  $('againBtn').textContent = L.ready[online.side] ? 'Waiting…' : 'Rematch';
  $('againBtn').disabled = !!L.ready[online.side];
  $('overStats').textContent = L.ready[opp] ? `${L.names[opp]} wants a rematch` : 'Online match';
}

// Pause when a phone player drops mid-game.
// Online matches need our racket on the server too; tell the phone to copy it there.
let routeSent = { slot: -1, on: null };
function syncRoute() {
  const slot = slotForPlayer(me), on = !!inOnlineGame();
  if (slot >= 0 && (routeSent.slot !== slot || routeSent.on !== on)) { sendTo(slot, { t: 'route', oriViaServer: on }); routeSent = { slot, on }; }
}

function checkPause() {
  syncRoute();
  if (inOnlineGame()) {
    // The server pauses for everyone; we only report our own phone dropping (syncOnlineInput).
    syncOnlineInput();
    const L = online.lobby, opp = 1 - online.side;
    paused = screen === 'game' && online.client.paused && !!online.client.anchor;
    $('pauseBanner').hidden = !paused;
    if (paused) $('pauseBanner').textContent = !L.connected[opp] ? `${L.names[opp] || 'Opponent'} disconnected — waiting…`
      : online.held ? 'Your phone disconnected — reconnecting…' : 'Paused — waiting for the other player…';
    return;
  }
  if (screen !== 'game') { paused = false; return; }
  if (isCricket()) {
    const src = crSource(match.batter);
    paused = src.kind === 'phone-lost';
    $('pauseBanner').hidden = !paused;
    if (paused) $('pauseBanner').textContent = `${match.names[match.batter]}'s phone disconnected — reconnecting…`;
    return;
  }
  const missing = [0, 1].filter((pi) => match.players[pi].kind === 'phone' && slotForPlayer(pi) < 0);
  paused = missing.length > 0;
  $('pauseBanner').hidden = !paused;
  if (paused) $('pauseBanner').textContent = `${missing.map((pi) => `P${pi + 1}`).join(' & ')} phone disconnected — reconnecting…`;
}

// ---------------- render loop ----------------
const tmpQ = new THREE.Quaternion();
const axisX = new THREE.Vector3(1, 0, 0);
const axisY = new THREE.Vector3(0, 1, 0);
let last = performance.now();

// Dead-reckon the phone's pose forward by its angular velocity to hide network and frame delay.
// Capped so a stalled stream doesn't spin the racket away.
const PREDICT_MAX = 0.07;
const PHONE_SMOOTH = 55;               // 1/s; light jitter smoothing for phone-driven rackets
const SMOOTH_LEAD = 1 / PHONE_SMOOTH;  // predict this much further to cancel the smoothing's own delay
const _dq = new THREE.Quaternion(), _axis = new THREE.Vector3();
function predictPhone(ph, out) {
  out.copy(ph.q);
  const age = Math.min(PREDICT_MAX, Math.max(0, (performance.now() - ph.at) / 1000) + SMOOTH_LEAD);
  const wm = ph.w.length();
  if (wm * age > 1e-4) out.multiply(_dq.setFromAxisAngle(_axis.copy(ph.w).divideScalar(wm), wm * age));
  return out;
}

function animateRacket(pi, dt) {
  const mp = match.players[pi];
  const s = slotForPlayer(pi);
  const target = tmpQ;
  const remoteLive = mp.kind === 'remote' && performance.now() - online.remote.at < 500;
  if (remoteLive) {
    predictPhone(online.remote, target); // opponent's real racket, relayed by the server
  } else if (mp.kind === 'phone' || (screen === 'lobby' && s >= 0)) {
    const ph = phones[s >= 0 ? s : 0];
    if (ph) predictPhone(ph, target); else target.identity();
  } else {
    // Procedural swing: back over the shoulder, then whip through.
    const t = match.t - mp.lastSwingAnim;
    const ready = new THREE.Quaternion().setFromAxisAngle(axisX, 0.25);
    if (t >= 0 && t < 0.45) {
      const k = t / 0.45;
      const ang = k < 0.25 ? THREE.MathUtils.lerp(0.25, 1.4, k / 0.25) : THREE.MathUtils.lerp(1.4, -1.5, Math.min(1, (k - 0.25) / 0.35));
      target.setFromAxisAngle(axisX, ang).multiply(new THREE.Quaternion().setFromAxisAngle(axisY, -0.5 * Math.sin(k * Math.PI)));
    } else target.copy(ready);
  }
  // Phones: prediction already handles lag, so only a light touch of smoothing for jitter.
  const phoneDriven = remoteLive || mp.kind === 'phone' || (screen === 'lobby' && s >= 0);
  racketQ[pi].slerp(target, 1 - Math.exp(-dt * (phoneDriven ? PHONE_SMOOTH : 30)));
  placePaddle(pi, dt);
}

// The floating racket/paddle takes the phone's exact orientation. Its position rests at the
// player's racket hand, and reaches toward an incoming ball/shuttle so the head meets it on contact.
// Per sport: rest spot, where the hitting surface is relative to the grip, how far the arm reaches.
const RIG = {
  tabletennis: { rest: [0.28, 1.0, -0.32], fpRest: [0.26, 1.24, -0.52], head: 0.15, shoulder: [0.2, 1.3, 0], arm: 1.0, near: 1.25, ramp: 0.6, zMin: -1.6 },
  badminton: { rest: [0.3, 1.2, -0.3], fpRest: [0.3, 1.15, -0.55], head: 0.66, shoulder: [0.2, 1.45, 0], arm: 1.5, near: 2.0, ramp: 0.8, zMin: -3 },
  tennis: { rest: [0.35, 1.05, -0.3], fpRest: [0.32, 1.15, -0.55], shoulder: [0.2, 1.45, 0], arm: 1.6, near: 2.4, ramp: 1.0, zMin: -4 },
  pickleball: { rest: [0.3, 1.0, -0.3], fpRest: [0.3, 1.1, -0.5], shoulder: [0.2, 1.4, 0], arm: 1.2, near: 1.9, ramp: 0.8, zMin: -3 },
  squash: { rest: [0.32, 1.0, -0.3], fpRest: [0.3, 1.1, -0.52], shoulder: [0.2, 1.4, 0], arm: 1.4, near: 2.0, ramp: 0.8, zMin: -9 },
};
const _ball = new THREE.Vector3(), _blade = new THREE.Vector3(), _goal = new THREE.Vector3();
const paddleAt = [new THREE.Vector3(0.28, 1.0, -0.32), new THREE.Vector3(0.28, 1.0, -0.32)];
function placePaddle(pi, dt) {
  const g = players[pi], { paddleRig, wrist } = g.userData;
  wrist.quaternion.copy(racketQ[pi]);
  const mp = match.players[pi];
  const hs = mp.hand === 'L' ? -1 : 1;
  const R = RIG[cfg.sport] || RIG.badminton;
  // First person: rest it higher / further out so it sits in view (lower right).
  const fpMe = isSplit() ? world.rig.mode === 'fp' : world.rig.mode === 'fp' && pi === me;
  const [rx, ry, rz] = fpMe ? R.fpRest : R.rest;
  const rest = _goal.set(rx * hs, ry, rz);
  // Ball in this player's local frame (players at +z face -z; at -z they're turned around).
  const sp = inOnlineGame() ? online.client.shuttleDraw() : match.shuttle.p;
  const flip = match.facing(pi);
  // Aim slightly ahead of the ball by the follow's own lag, so the head arrives with it, not after.
  const sv = match.shuttle.v, LEAD = 0.035;
  _ball.set((sp[0] + sv[0] * LEAD - g.position.x) * flip, sp[1] + sv[1] * LEAD, (sp[2] + sv[2] * LEAD - g.position.z) * flip);
  const incoming = screen === 'game' && match.incomingFor(pi) && _ball.z > R.zMin;
  let w = 0;
  if (incoming) {
    const d = Math.hypot(_ball.x - rest.x, _ball.z - rest.z);
    w = Math.max(0, Math.min(1, (R.near - d) / R.ramp)); // 0 far away, 1 when close
  }
  if (w > 0) {
    // Put the centre of the head (not the grip) on it: head = wrist pivot + R * (0, head, -0.12),
    // where `head` is the head centre's height above the wrist pivot in the racket's own frame.
    _blade.set(0, headInWrist(g, cfg.sport), -0.12).applyQuaternion(racketQ[pi]).add(wrist.position);
    _ball.sub(_blade);
    // Stay within arm's reach of the shoulder.
    const sh = new THREE.Vector3(R.shoulder[0] * hs, R.shoulder[1], R.shoulder[2]);
    const off = _ball.clone().sub(sh);
    if (off.length() > R.arm) _ball.copy(sh).add(off.setLength(R.arm));
    rest.lerp(_ball, w);
  }
  paddleAt[pi].lerp(rest, 1 - Math.exp(-dt * (w > 0.5 ? 30 : w > 0 ? 16 : 8)));
  paddleRig.position.copy(paddleAt[pi]);
}

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  cams.place(screen === 'lobby', $('camSpot'));
  if (isCricket()) { cricketFrame(now, dt); requestAnimationFrame(frame); return; }

  checkPause();
  if (inOnlineGame()) {
    online.client.frame(now, dt); // replica follows the server clock; events arrive over the network
  } else if (screen === 'game' && !paused) {
    let simDt = dt;
    if (hitStop > 0) { hitStop -= dt; simDt = dt * 0.1; }
    handleEvents(match.update(simDt * tune.speed));
  } else if (screen === 'over' || screen === 'lobby') {
    match.update(dt); // keep players settling / idle
  }

  // Players
  for (const pi of [0, 1]) {
    const mp = match.players[pi];
    const g = players[pi];
    const [px, pz] = inOnlineGame() ? online.client.playerDraw(pi) : [mp.x, mp.z];
    g.position.set(px, 0, pz);
    const { body, legs, offArm } = g.userData;
    const run = mp.moving ? now / 1000 * 14 : 0;
    legs[0].rotation.x = mp.moving ? Math.sin(run) * 0.6 : legs[0].rotation.x * 0.85;
    legs[1].rotation.x = mp.moving ? -Math.sin(run) * 0.6 : legs[1].rotation.x * 0.85;
    body.position.y = mp.moving ? Math.abs(Math.sin(run)) * 0.06 : Math.sin(now / 600 + pi) * 0.012;
    offArm.rotation.x = mp.moving ? -Math.sin(run) * 0.5 : 0;
    animateRacket(pi, dt);
  }

  // Shuttle
  const sp = inOnlineGame() ? online.client.shuttleDraw() : match.shuttle.p;
  shuttle.position.set(sp[0], Math.max(sp[1], 0.03), sp[2]);
  const v = match.shuttle.v;
  const sv = Math.hypot(v[0], v[1], v[2]);
  if (cfg.sport !== 'badminton') {
    shuttle.rotation.x += sv * dt * 3; // a ball just spins along
  } else if (sv > 0.3) {
    // cork (local -y) leads along velocity
    shuttle.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), new THREE.Vector3(v[0] / sv, v[1] / sv, v[2] / sv));
  } else if (match.shuttle.held) {
    shuttle.quaternion.identity();
  } else if (sp[1] <= 0.001) {
    shuttle.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.2); // lying on its side
  }
  shuttle.visible = screen !== 'lobby';
  world.updateShuttleFx(dt, sp, match.shuttle.held, screen === 'game' && !match.shuttle.held && sp[1] > view().restY);

  updateCue(now);
  const focusFor = (pi) => ({
    me: { x: players[pi].position.x, z: players[pi].position.z, moving: match.players[pi].moving },
    side: match.facing(pi),
    shuttle: { x: sp[0], y: sp[1], z: sp[2] },
    shuttleLive: screen === 'game' && match.phase === PHASE.RALLY && !match.shuttle.held && sp[1] > 0.001, // dead balls don't steer the camera
  });
  // Split screen: player 1 on the left half, player 2 on the right, each behind their own racket.
  world.updateCamera(dt, focusFor(isSplit() && screen !== 'lobby' ? 0 : me), 0);
  if (world.view.split) world.updateCamera(dt, focusFor(1), 1);
  world.render();
  requestAnimationFrame(frame);
}

// ---------------- cricket ----------------
// The batter's input: their own phone, else (taking turns with one device) P1's phone/keyboard.
let crInputs = ['keyboard', 'keyboard'];
function crSource(pi) {
  const s = slotForPlayer(pi);
  if (s >= 0) return { kind: 'phone', slot: s };
  if (keyboard[pi]) return { kind: 'keyboard' };
  if (pi === 1 && cfg.mode === '2p') {
    const s0 = slotForPlayer(0);
    if (s0 >= 0) return { kind: 'phone', slot: s0 };
    if (keyboard[0]) return { kind: 'keyboard' };
  }
  return { kind: crInputs[pi] === 'phone' ? 'phone-lost' : 'keyboard' };
}

// Bat pose at a sim time. Phone: the measured history on the host clock. Keyboard: a scripted
// straight-bat swing (Space), aimed with A/D, lofted with W, a defensive push with S.
function crPoseAt(simT) {
  const src = crSource(match.batter);
  // The player swings at what they *see*, which reaches them `lag` after the frame is drawn.
  if (src.kind === 'phone') return crHist[src.slot].at(crEpoch + simT * 1000 + crLag() * 1000);
  if (src.kind === 'keyboard') return kbPose(simT);
  return null;
}
const qAxis = (ax, a) => { const s = Math.sin(a / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(a / 2)]; };
const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
function kbPose(t) {
  // Stance with a small backlift; the backlift rises as the bowler lets go.
  const rel = match.releaseT != null && match.phase !== 'ready' && match.phase !== 'runup' ? match.releaseT : null;
  const lift = (u) => (rel == null ? -0.25 : -0.25 - 0.75 * Math.min(1, Math.max(0, (u - rel) / 0.35)));
  let ang = lift(t), rate = 0;
  const since = t - crKb.at;
  if (rel != null && crKb.at >= rel - 0.5 && since >= 0) {
    const r = crKb.block ? 5 : 18, start = lift(crKb.at), end = crKb.block ? 0.12 : 1.7;
    ang = Math.min(end, start + since * r);
    rate = ang < end ? r : 0;
  }
  const yaw = -crKb.aim * 0.5;
  const q = qMul(qAxis([0, 1, 0], yaw), qAxis([1, 0, 0], ang + (crKb.loft ? 0.3 : 0)));
  return { q, w: [rate, 0, 0] };
}
function cricketKey(e) {
  if (e.code === 'KeyC') { const src = crSource(match.batter); if (src.kind === 'phone') crCalRequest(src.slot); return; }
  if (e.code !== 'Space' && e.code !== 'Enter') return;
  if (crSource(match.batter).kind !== 'keyboard') return;
  e.preventDefault();
  const k = (a, b) => keys.has(a) || keys.has(b);
  Object.assign(crKb, { at: match.t - crLag(), aim: (k('KeyD', 'ArrowRight') ? 1 : 0) - (k('KeyA', 'ArrowLeft') ? 1 : 0), loft: k('KeyW', 'ArrowUp'), block: k('KeyS', 'ArrowDown') });
  sfx.whoosh();
}

function startCricket() {
  const mode = cfg.mode === 'practice' ? 'nets' : cfg.mode === '2p' ? 'turns' : cfg.format === 'chase' ? 'chase' : 'overs';
  const names = [playerName(0), cfg.mode === '2p' ? playerName(1) : 'Bowler'];
  crInputs = [0, 1].map((pi) => (crSource(pi).kind === 'phone' ? 'phone' : 'keyboard'));
  const hands = [0, 1].map((pi) => { const src = crSource(pi); return src.kind === 'phone' ? phones[src.slot].hand || 'R' : 'R'; });
  match = createMatch('cricket', { target: Number(cfg.target), mode, level: cfg.level, hands, names, poseAt: crPoseAt, seed: (Math.random() * 2 ** 31) | 0 });
  match.start();
  Object.assign(crKb, { at: -9, aim: 0, loft: false, block: false });
  crCal.slot = -1; crCal.pending = -1;
  screen = 'game';
  lastPhase = null;
  cricket.setMode('bat', cfg.view === 'first');
  cricket.resetStumps();
  $('lobby').hidden = true; $('over').hidden = true; $('hud').hidden = false;
  $('scoreboard').hidden = true; $('practiceStats').hidden = true; $('splitLine').hidden = true;
  $('crHud').hidden = false;
  crLast = { speed: null };
  renderCrHud();
  hint(crSource(0).kind === 'keyboard' ? 'Space: swing · A/D: aim · W: loft · S: block' : 'Back of the phone = bat face. Watch the ball onto the bat.');
  pushStatus();
}

let crLast = { speed: null };
function renderCrHud() {
  const h = match.hud();
  $('crName').textContent = h.batter;
  $('crScore').textContent = h.score;
  $('crOvers').textContent = h.overs;
  $('crNeed').textContent = h.need || '';
  $('crNeed').hidden = !h.need;
  $('crLog').innerHTML = h.log.map((r) => `<span class="${r === 'W' ? 'w' : r === '4' || r === '6' ? 'b' : r === '0' ? 'z' : ''}">${r === '0' ? '•' : r}</span>`).join('');
  $('crSpeed').textContent = crLast.speed ? `${crLast.speed} km/h` : '';
}

const CR_TIMING = {
  middle: ['MIDDLED', '#ffcf3f'], edge: ['Edge', '#fbf6ea'], toe: ['Off the toe', '#fbf6ea'], handle: ['Off the handle', '#fbf6ea'],
  back: ['Back of the bat', '#ff8f7a'], 'missed-swing': ['Played and missed', '#ff8f7a'], left: ['Left alone', '#fbf6ea'],
};
function crTiming(e) {
  const zone = e.result === 'middle' && e.front === false ? 'back' : e.result;
  const [label, color] = CR_TIMING[zone] || [zone, '#fbf6ea'];
  const el = $('timing');
  el.classList.remove('half');
  const ms = e.ms == null ? '' : `<small>${Math.abs(e.ms) <= 25 ? 'on time' : e.ms < 0 ? `early ${-e.ms} ms` : `late ${e.ms} ms`}</small>`;
  el.innerHTML = label + ms;
  el.style.color = color;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  const src = crSource(match.batter);
  const key = { middle: 'cr-middle', edge: 'cr-edge', toe: 'cr-toe', handle: 'cr-handle', back: 'cr-back', 'missed-swing': 'cr-missed', left: 'cr-left' }[zone];
  if (src.kind === 'phone') sendTo(src.slot, { t: 'timing', result: key || zone, ms: e.ms });
}

function cricketEvents(events) {
  for (const e of events) {
    switch (e.type) {
      case 'phase':
        if (e.phase === 'ready') {
          cricket.setMode('bat', cfg.view === 'first'); renderCrHud();
          // New batter (or a recalibration asked for mid-ball): calibrate before the next ball.
          const src = crSource(match.batter);
          if (crCal.pending >= 0) { crCalStart(crCal.pending); crCal.pending = -1; }
          else if (src.kind === 'phone' && !crGrip[src.slot]) crCalStart(src.slot);
        }
        if (e.phase === 'runup') { sfx.serveReady(); const h = match.hud(); hint(h.need ? h.need : `${h.batter} on strike`); }
        break;
      case 'delivery':
        crLast.speed = e.speed;
        renderCrHud();
        break;
      case 'bounce': sfx.pock(); cricket.onBounce(e.x, e.z); break;
      case 'hit': {
        cricket.onHit(match);
        const middle = e.zone === 'middle' && e.front;
        sfx.bat(Math.min(1, e.speed / 110), middle ? 'middle' : 'edge');
        crHaptic(middle ? 45 : 20);
        cricket.shake(middle ? 0.18 : 0.06);
        cricket.setMode('chase');
        hint(`${e.shot} · ${e.speed} km/h off the bat`);
        break;
      }
      case 'timing': crTiming(e); break;
      case 'stumps': sfx.stumps(); cricket.onStumps(match.view ? match.view.p[0] : 0); cricket.shake(0.3); crHaptic(90); break;
      case 'ball': {
        const name = match.names[match.batter];
        if (e.kind === 'out') {
          callout(e.how === 'bowled' ? 'BOWLED!' : 'CAUGHT!', '#ff6b4a');
          hint(e.how === 'caught' ? `${name} caught by ${e.by}` : `${name} bowled`);
          sfx.point(false);
        } else if (e.boundary) {
          callout(e.runs === 6 ? 'SIX!' : 'FOUR!', '#ffcf3f');
          sfx.cheer(e.runs === 6);
          if (e.dropped) hint(`Dropped by ${e.dropped}!`);
        } else if (e.runs > 0) {
          callout(`${e.runs} run${e.runs > 1 ? 's' : ''}`, '#fbf6ea');
          if (e.dropped) hint(`Dropped by ${e.dropped}!`);
        } else if (e.beaten) {
          callout('Beaten!', '#fbf6ea');
        } else callout('Dot ball', '#a9a7c9');
        renderCrHud();
        break;
      }
      case 'over': hint(`End of over ${e.overs}`); break;
      case 'innings': {
        callout('INNINGS BREAK', '#ffcf3f');
        hint(`${match.names[1]} needs ${e.runs + 1} to win${crSource(1).kind === 'phone' && crSource(0).slot === crSource(1).slot ? ' — pass the phone over' : ''}`);
        renderCrHud();
        break;
      }
      case 'over-match': showCricketOver(e); break;
    }
  }
  if (match.phase !== lastPhase) { lastPhase = match.phase; pushStatus(); }
}
function crHaptic(ms) { const src = crSource(match.batter); if (src.kind === 'phone') sendTo(src.slot, { t: 'haptic', ms }); }

function showCricketOver(e) {
  screen = 'over';
  sfx.win();
  const m = match, inn = m.innings;
  let title;
  if (m.mode === 'turns') title = e.winner < 0 ? 'Tie!' : `${m.names[e.winner]} wins!`;
  else if (m.mode === 'chase') title = e.winner === 0 ? 'Target chased!' : 'Bowler wins';
  else title = 'Innings over';
  $('overTitle').textContent = title;
  $('overTitle').style.color = e.winner === 1 && m.mode !== 'turns' ? '#a9a7c9' : '#ffcf3f';
  $('overScore').textContent = inn.map((i) => `${i.runs}/${i.wkts}`).join('  v  ');
  $('overStats').textContent = e.text;
  $('againBtn').textContent = 'Bat again';
  $('againBtn').disabled = false;
  $('over').hidden = false;
  hint('');
  pushStatus();
}

function cricketStatus(slot) {
  if (screen === 'lobby') return 'Cricket: hold the phone like a bat handle, top up, back of the phone = the bat face (toward the screen). Tap Calibrate.';
  if (screen === 'over') return `${match.result ? match.result.text : 'Innings over'}. Tap Start / Next to bat again.`;
  const src = crSource(match.batter), h = match.hud();
  if (src.kind === 'phone' && src.slot === slot) return `Batting: ${h.score} · ${h.overs}${h.need ? ' · ' + h.need : ''}`;
  return `${h.batter} is batting (${h.score}).`;
}

// ----- on-screen bat calibration -----
function crCalRequest(slot) {
  if (crCal.slot >= 0) return;
  if (['ready', 'dead', 'over', 'lobby'].includes(match.phase)) crCalStart(slot); else crCal.pending = slot;
}
function crCalStart(slot) {
  crCal.slot = slot; crCal.still = 0; crCal.ref = null;
  cricket.setMode('calib');
  $('crCalib').hidden = false;
  sendTo(slot, { t: 'status', text: 'Calibrating: take your batting stance, back of the phone toward the screen, and hold still.' });
}
function crCalStep(dt) {
  const slot = crCal.slot, ph = phones[slot];
  if (!ph || !ph.connected) { crCal.slot = -1; $('crCalib').hidden = true; cricket.setMode('bat', cfg.view === 'first'); return null; }
  const q = [ph.q.x, ph.q.y, ph.q.z, ph.q.w];
  const up = rotate(q, [0, 1, 0])[1];
  const moved = crCal.ref ? 2 * Math.acos(Math.min(1, Math.abs(crCal.ref[0] * q[0] + crCal.ref[1] * q[1] + crCal.ref[2] * q[2] + crCal.ref[3] * q[3]))) : 0;
  let text;
  if (up < 0.5) { crCal.still = 0; crCal.ref = null; text = 'Hold the phone like the bat handle: top of the phone up.'; }
  else if (ph.w.length() > 0.5 || moved > 0.06) { crCal.still = 0; crCal.ref = q; text = 'Take your stance, back of the phone toward the screen, and hold still…'; }
  else { if (!crCal.ref) crCal.ref = q; crCal.still += dt; text = 'Hold it…'; }
  const k = Math.min(1, crCal.still / 1.2);
  $('crCalibText').textContent = text;
  $('crCalibBar').style.width = `${Math.round(k * 100)}%`;
  if (k >= 1) {
    // Your stance -> the upright bat, face to the bowler (identity in the bat frame).
    crGrip[slot] = conj(crCal.ref);
    crHist[slot] = new PoseHistory();
    crCal.slot = -1;
    $('crCalib').hidden = true;
    cricket.setMode('bat', cfg.view === 'first');
    callout('Bat calibrated', '#7dffa8');
    hint('Tap Calibrate on the phone (or press C) to redo it.');
    sendTo(slot, { t: 'haptic', ms: 60 });
    pushStatus();
  }
  return { q, w: [0, 0, 0] }; // show the raw phone angle against the ghost while calibrating
}

function cricketFrame(now, dt) {
  checkPause();
  const calPose = crCal.slot >= 0 && screen === 'game' ? crCalStep(dt) : null;
  if (screen === 'game' && !paused && crCal.slot < 0) {
    // Sim time <-> host clock, so the phone's timestamped poses line up with the ball.
    crEpoch = now - (match.t + match.acc + dt) * 1000;
    const src = crSource(match.batter);
    match.hold = src.kind === 'phone' ? crHist[src.slot].holdMs() / 1000 + crLag() : 0.01;
    cricketEvents(match.update(dt));
  }
  const pose = calPose || (screen === 'lobby' ? null : crPoseAt(match.t));
  cricket.update(dt, match, pose, now / 1000);
  cricket.render();
}

// ---------------- hit cue ----------------
// Ring at a human receiver's feet, sized to their reach. Faint while the shuttle comes in, gold when hittable.
const cues = [0, 1].map(() => {
  const m = new THREE.Mesh(
    new THREE.RingGeometry(0.92, 1, 40),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.012;
  world.scene.add(m);
  return m;
});
function updateCue(now) {
  for (const pi of [0, 1]) {
    const c = cues[pi];
    const mp = match.players[pi];
    const incoming = screen === 'game' && match.incomingFor(pi);
    const show = tune.cue && mp.kind !== 'ai' && (!inOnlineGame() || pi === me) && incoming;
    const hot = show && match.inReach(mp);
    const target = !show ? 0 : hot ? 0.95 : 0.3;
    c.material.opacity += (target - c.material.opacity) * 0.35;
    c.material.color.set(hot ? 0xffcf3f : 0xffffff);
    c.visible = c.material.opacity > 0.01;
    c.position.x = mp.x; c.position.z = mp.z;
    c.scale.setScalar(match.reachOf(mp) * (hot ? 1 + Math.sin(now / 50) * 0.03 : 1));
    // The ground ring is out of view in first person, so glow the screen edge instead.
    const cueClass = hot ? 'on' : show ? 'near' : '';
    if (isSplit() && world.rig.mode === 'fp') {
      // Each half glows for its own player.
      $(pi === 0 ? 'fpCue' : 'fpCue2').className = cueClass + ' half';
    } else if (pi === me && world.rig.mode === 'fp') $('fpCue').className = cueClass;
  }
}

// ---------------- feel settings ----------------
const FMT = { speed: (v) => `${(+v).toFixed(2)}×`, early: (v) => `${Math.round(v * 1000)} ms`, late: (v) => `${Math.round(v * 1000)} ms`,
  reach: (v) => `${(+v).toFixed(2)} m`, perfect: (v) => `±${Math.round(v * 1000)} ms`, lag: (v) => `${Math.round(v * 1000)} ms` };
const SIM_KEYS = ['speed', 'early', 'late', 'reach', 'perfect'];
function syncTuneUI() {
  // Cricket has no swing windows or reach: only screen lag and shake apply.
  document.querySelectorAll('#tune label, #tune .hint').forEach((el) => {
    const k = el.querySelector('[data-tune]')?.dataset.tune;
    el.hidden = el.dataset.only === 'cricket' ? !isCricket() : isCricket() && k !== 'shake';
  });
  document.querySelectorAll('[data-tune]').forEach((el) => {
    const k = el.dataset.tune;
    el.disabled = isOnline() && SIM_KEYS.includes(k); // both players must play by the same rules online
    if (el.type === 'checkbox') el.checked = !!tune[k];
    else { el.value = tune[k]; const o = document.querySelector(`[data-out="${k}"]`); if (o) o.textContent = FMT[k](tune[k]); }
  });
}
function applyTune() {
  localStorage.setItem(tuneKey(), JSON.stringify(tune));
  if (match.tune) Object.assign(match.tune, simTune());
  world.rig.shakeScale = world.rig2.shakeScale = tune.shake ? 1 : 0;
}
document.querySelectorAll('[data-tune]').forEach((el) => el.addEventListener('input', () => {
  const k = el.dataset.tune;
  tune[k] = el.type === 'checkbox' ? el.checked : Number(el.value);
  syncTuneUI();
  applyTune();
}));
function toggleTune(open = $('tune').hidden) { $('tune').hidden = !open; if (open) syncTuneUI(); }
$('tuneBtn').addEventListener('click', () => toggleTune(true));
$('tuneClose').addEventListener('click', () => toggleTune(false));
$('tuneReset').addEventListener('click', () => { Object.assign(tune, tuneDefaultsFull()); syncTuneUI(); applyTune(); });
addEventListener('keydown', (e) => { if (e.code === 'KeyT' && !e.repeat) toggleTune(); });

// Live numbers from phones: input rate, round-trip time, last swing.
setInterval(() => {
  for (let s = 0; s < 2; s++) if (phones[s] && phones[s].connected) sendTo(s, { t: 'ping', ts: performance.now() });
  const lines = [];
  for (let s = 0; s < 2; s++) {
    const ph = phones[s];
    if (!ph || !ph.connected) continue;
    const L = live[s];
    const rate = Math.round((L.oriCount || 0) / 1);
    L.oriCount = 0;
    lines.push(`${ph.name}: ${isDirect(s) ? 'direct' : 'via server'} · ${rate} updates/s · lag ${L.rtt != null ? Math.round(L.rtt / 2) + ' ms' : '…'}` +
      (L.power != null ? `\n  last swing power ${Math.round(L.power * 100)}% · aim ${L.aim > 0 ? 'right' : 'left'} ${Math.abs(L.aim).toFixed(2)}` : '') +
      (L.timing ? `\n  timing ${L.timing}` : ''));
  }
  $('readout').textContent = lines.length ? lines.join('\n') : 'No phone connected. Swing a phone to see live numbers.';
}, 1000);

applySport();
applyTune();
refreshLobby();
connect();
requestAnimationFrame(frame);

// Debug handle for tests in the browser console.
window.__rk = { cricket, crHist, get match() { return match; }, startMatch, toLobby, cfg, keyboard, refreshLobby, racketQ, phones, online, players, world, get shuttleObj() { return shuttle; }, get me() { return me; } };
