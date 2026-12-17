// Webcam video and voice between the two big screens of an online match (laptop / desktop
// camera and mic; phones stay rackets). Peer-to-peer WebRTC; the game server only relays the
// signalling (online:rtc). Side 0 always makes the offer, so the two screens never both offer.
//
// One video and one audio transceiver are set up send+receive from the start, so a screen with
// its camera or mic off (or without one) still sees and hears the other side, and switching
// either on or off later is a track swap: no new offer needed.
const ICE = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
const RETRY_MS = 5000;
const KINDS = ['video', 'audio'];
const fake = () => new URLSearchParams(location.search).has('fakecam'); // testing without devices

async function getMedia(kind) {
  if (fake()) return kind === 'video' ? fakeCamera() : fakeMic();
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'NoSupport' });
  return navigator.mediaDevices.getUserMedia(kind === 'video'
    ? { video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' } }
    // Echo cancellation also keeps the game's own sounds out of the mic as far as the browser can.
    : { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
}

// ?fakecam: a moving test pattern for the camera and a quiet tone for the mic.
function fakeCamera() {
  const c = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
  const g = c.getContext('2d');
  setInterval(() => { // a timer, not rAF, so it keeps drawing in a background tab
    const t = performance.now();
    g.fillStyle = `hsl(${(t / 20) % 360} 60% 45%)`; g.fillRect(0, 0, 320, 240);
    g.fillStyle = '#fff'; g.font = 'bold 40px sans-serif'; g.fillText('FAKE CAM', 50 + Math.sin(t / 400) * 30, 130);
  }, 33);
  return Promise.resolve(c.captureStream(30));
}
function fakeMic() {
  const ac = new AudioContext(), osc = ac.createOscillator(), gain = ac.createGain(), out = ac.createMediaStreamDestination();
  gain.gain.value = 0.02;
  osc.connect(gain).connect(out);
  osc.start();
  return Promise.resolve(out.stream);
}

const MSG = {
  video: { NotAllowedError: 'Camera blocked. Allow it in the browser’s address bar to be seen.',
    NotFoundError: 'No camera found on this computer. You can still see your opponent.',
    other: 'This browser can’t share a camera. You can still see your opponent.' },
  audio: { NotAllowedError: 'Microphone blocked. Allow it in the browser’s address bar to be heard.',
    NotFoundError: 'No microphone found on this computer. You can still hear your opponent.',
    other: 'This browser can’t share a microphone. You can still hear your opponent.' },
};

export class VideoChat {
  // els: { box, self, peer, peerAudio, camBtn, micBtn, status, peerMic }
  constructor({ send, ...els }) {
    this.send = send;
    this.el = els;
    this.link = '';          // "code:side" while the opponent's screen is connected, else ''
    this.side = -1;
    this.pc = null;
    this.pending = [];       // ICE candidates that arrived before the remote description
    this.streams = { video: null, audio: null }; // our camera / mic
    this.on = { video: false, audio: false };
    this.peerOn = { video: false, audio: false }; // what the other screen says it is sending
    this.retry = 0;
    // Blur after a click so Space / Enter (swing keys) don't press the button again mid-rally.
    els.camBtn.addEventListener('click', (e) => { e.currentTarget.blur(); this.toggle('video'); });
    els.micBtn.addEventListener('click', (e) => { e.currentTarget.blur(); this.toggle('audio'); });
    els.peer.addEventListener('loadedmetadata', () => this.render());
    this.render();
  }

  toggle(kind) { return this.set(kind, !this.on[kind]); }

  // Called whenever the online match state changes. Builds or drops the peer link.
  update({ code, side, peerUp }) {
    this.active = !!code;
    if (!code) { this.set('video', false); this.set('audio', false); }
    const link = code && peerUp ? `${code}:${side}` : '';
    if (link !== this.link) {
      this.link = link;
      this.side = side;
      this.close();
      if (link && side === 0) this.call();
    }
    this.render();
  }

  // ---------- camera / mic ----------
  async set(kind, on) {
    if (on === this.on[kind] && (!on || this.streams[kind])) return;
    this.on[kind] = on;
    if (!on) {
      this.streams[kind]?.getTracks().forEach((t) => t.stop());
      this.streams[kind] = null;
    } else {
      this.render(); // show the button as on while the browser asks
      try {
        const s = await getMedia(kind);
        if (!this.on[kind]) { s.getTracks().forEach((t) => t.stop()); return; } // switched off while asking
        this.streams[kind] = s;
        this.say('');
      } catch (e) {
        this.on[kind] = false;
        this.say(MSG[kind][e.name] || MSG[kind].other);
      }
    }
    if (kind === 'video') {
      this.el.self.srcObject = this.streams.video;
      if (this.streams.video) this.el.self.play().catch(() => {});
    }
    this.attach(kind);
    this.signal({ [kind]: this.on[kind] });
    this.render();
  }

  transceiver(kind) {
    return this.pc?.getTransceivers().find((t) => (t.receiver.track && t.receiver.track.kind) === kind);
  }

  attach(kind) {
    const sender = this.transceiver(kind)?.sender;
    if (sender) sender.replaceTrack(this.streams[kind]?.getTracks()[0] || null).catch(() => {});
  }

  // ---------- peer link ----------
  build() {
    this.close();
    const pc = new RTCPeerConnection({ iceServers: ICE });
    this.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ ice: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      const el = e.track.kind === 'audio' ? this.el.peerAudio : this.el.peer;
      el.srcObject = new MediaStream([e.track]);
      el.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') { this.signal({ video: this.on.video, audio: this.on.audio }); this.say(''); }
      if (st === 'failed') {
        this.say('Couldn’t connect camera and voice with your opponent (their network may block it). The game still works.');
        this.close();
        if (this.side === 0 && this.link) this.retry = setTimeout(() => this.link && this.call(), RETRY_MS);
      }
      this.render();
    };
    return pc;
  }

  async call() { // side 0
    if (typeof RTCPeerConnection !== 'function') return;
    const pc = this.build();
    for (const k of KINDS) pc.addTransceiver(k, { direction: 'sendrecv' });
    KINDS.forEach((k) => this.attach(k));
    try {
      await pc.setLocalDescription(await pc.createOffer());
      this.signal({ sdp: pc.localDescription.toJSON() });
    } catch { this.close(); }
  }

  async onSignal(d) {
    if (!d || !this.link) return;
    let changed = false;
    for (const k of KINDS) if (typeof d[k] === 'boolean') { this.peerOn[k] = d[k]; changed = true; }
    if (typeof d.cam === 'boolean') { this.peerOn.video = d.cam; changed = true; } // pages from before voice
    if (changed) this.render();
    try {
      if (d.sdp?.type === 'offer' && this.side === 1) {
        if (typeof RTCPeerConnection !== 'function') return;
        const pc = this.build(); // a new offer always means a fresh link
        await pc.setRemoteDescription(d.sdp);
        for (const t of pc.getTransceivers()) t.direction = 'sendrecv';
        KINDS.forEach((k) => this.attach(k));
        await this.flushIce();
        await pc.setLocalDescription(await pc.createAnswer());
        this.signal({ sdp: pc.localDescription.toJSON() });
      } else if (d.sdp?.type === 'answer' && this.pc?.signalingState === 'have-local-offer') {
        await this.pc.setRemoteDescription(d.sdp);
        await this.flushIce();
      } else if (d.ice) {
        if (this.pc?.remoteDescription) await this.pc.addIceCandidate(d.ice);
        else this.pending.push(d.ice);
      }
    } catch { /* a stale or broken signal: the next offer starts over */ }
  }

  async flushIce() {
    const list = this.pending; this.pending = [];
    for (const c of list) await this.pc.addIceCandidate(c).catch(() => {});
  }

  close() {
    clearTimeout(this.retry);
    if (this.pc) { this.pc.onconnectionstatechange = null; this.pc.close(); this.pc = null; }
    this.pending = [];
    this.peerOn = { video: false, audio: false };
    this.el.peer.srcObject = null;
    this.el.peerAudio.srcObject = null;
    this.render();
  }

  signal(d) { if (this.link) this.send({ t: 'online:rtc', d }); }

  // ---------- view ----------
  say(text) { this.el.status.textContent = text; this.el.status.hidden = !text; }

  get connected() { return this.pc?.connectionState === 'connected'; }

  render() {
    const { box, self, peer, camBtn, micBtn, peerMic } = this.el;
    const up = this.connected;
    const peerVideo = up && this.peerOn.video, peerVoice = up && this.peerOn.audio;
    box.hidden = !this.active;
    // Their tile: video when their camera is on; a name card when only their voice is.
    peer.parentElement.hidden = !peerVideo && !peerVoice;
    peer.parentElement.classList.toggle('novideo', !peerVideo);
    peerMic.hidden = !peerVoice;
    self.parentElement.hidden = !this.on.video;
    for (const [btn, kind, name, key] of [[camBtn, 'video', 'Camera', 'V'], [micBtn, 'audio', 'Mic', 'M']]) {
      btn.textContent = `${name} ${this.on[kind] ? 'on' : 'off'}`;
      btn.classList.toggle('on', this.on[kind]);
      btn.setAttribute('aria-pressed', String(this.on[kind]));
      btn.title = `Turn your ${name.toLowerCase()} ${this.on[kind] ? 'off' : 'on'} (${key})`;
    }
  }

  // In the menu the tiles sit inside the online panel; in a match they float in a corner.
  place(inMenu, menuSpot) {
    const want = inMenu ? menuSpot : document.body;
    if (this.box.parentElement === want) return;
    want.appendChild(this.box);
    this.box.classList.toggle('float', !inMenu);
    for (const v of [this.el.self, this.el.peer, this.el.peerAudio]) if (v.srcObject) v.play().catch(() => {}); // moving media pauses it
  }

  get box() { return this.el.box; }
}
