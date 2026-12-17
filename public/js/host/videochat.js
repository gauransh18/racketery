// Webcam video between the two big screens of an online match (laptop / desktop webcams;
// phones stay rackets). Peer-to-peer WebRTC; the game server only relays the signalling
// (online:rtc). Side 0 always makes the offer, so the two screens never both offer at once.
//
// The video transceiver is set up send+receive from the start, so a screen without a camera
// (or with it switched off) still shows the other side, and switching the camera on or off
// later is a track swap: no new offer needed.
const ICE = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
const RETRY_MS = 5000;

async function getCamera() {
  if (new URLSearchParams(location.search).has('fakecam')) return fakeCamera(); // testing without a webcam
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'NoSupport' });
  return navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
}

// ?fakecam: a moving test pattern instead of the real webcam.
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

export class VideoChat {
  constructor({ send, box, self, peer, button, status }) {
    Object.assign(this, { send, box, self, peer, button, status });
    this.link = '';          // "code:side" while the opponent's screen is connected, else ''
    this.side = -1;
    this.pc = null;
    this.pending = [];       // ICE candidates that arrived before the remote description
    this.stream = null;      // our camera
    this.camOn = false;
    this.peerCam = false;    // the other screen says its camera is on
    this.retry = 0;
    button.addEventListener('click', () => this.setCam(!this.camOn));
    peer.addEventListener('loadedmetadata', () => this.render());
    this.render();
  }

  // Called whenever the online match state changes. Builds or drops the peer link.
  update({ code, side, peerUp }) {
    this.button.hidden = !code;
    if (!code) this.setCam(false);
    const link = code && peerUp ? `${code}:${side}` : '';
    if (link === this.link) return;
    this.link = link;
    this.side = side;
    this.close();
    if (link && side === 0) this.call();
  }

  // ---------- camera ----------
  async setCam(on) {
    if (on === this.camOn && (!on || this.stream)) return;
    this.camOn = on;
    if (!on) {
      this.stream?.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.self.srcObject = null;
    } else {
      try {
        const s = await getCamera();
        if (!this.camOn) { s.getTracks().forEach((t) => t.stop()); return; } // switched off while asking
        this.stream = s;
        this.self.srcObject = s;
        this.self.play().catch(() => {});
        this.say('');
      } catch (e) {
        this.camOn = false;
        this.say(e.name === 'NotAllowedError' ? 'Camera blocked. Allow it in the browser’s address bar to be seen.'
          : e.name === 'NotFoundError' ? 'No camera found on this computer. You can still see your opponent.'
          : 'This browser can’t share a camera. You can still see your opponent.');
      }
    }
    this.attachTrack();
    this.signal({ cam: this.camOn });
    this.render();
  }

  attachTrack() {
    const sender = this.pc?.getTransceivers()[0]?.sender;
    if (sender) sender.replaceTrack(this.stream?.getVideoTracks()[0] || null).catch(() => {});
  }

  // ---------- peer link ----------
  build() {
    this.close();
    const pc = new RTCPeerConnection({ iceServers: ICE });
    this.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ ice: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      this.peer.srcObject = e.streams[0] || new MediaStream([e.track]);
      this.peer.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') { this.signal({ cam: this.camOn }); this.say(''); }
      if (st === 'failed') {
        this.say('Couldn’t connect video with your opponent (their network may block it). The game still works.');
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
    pc.addTransceiver('video', { direction: 'sendrecv' });
    this.attachTrack();
    try {
      await pc.setLocalDescription(await pc.createOffer());
      this.signal({ sdp: pc.localDescription.toJSON() });
    } catch { this.close(); }
  }

  async onSignal(d) {
    if (!d || !this.link) return;
    if (typeof d.cam === 'boolean') { this.peerCam = d.cam; this.render(); }
    try {
      if (d.sdp?.type === 'offer' && this.side === 1) {
        if (typeof RTCPeerConnection !== 'function') return;
        const pc = this.build(); // a new offer always means a fresh link
        await pc.setRemoteDescription(d.sdp);
        const tr = pc.getTransceivers()[0];
        if (tr) tr.direction = 'sendrecv';
        this.attachTrack();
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
    this.peerCam = false;
    this.peer.srcObject = null;
    this.render();
  }

  signal(d) { if (this.link) this.send({ t: 'online:rtc', d }); }

  // ---------- view ----------
  say(text) { this.status.textContent = text; this.status.hidden = !text; }

  get connected() { return this.pc?.connectionState === 'connected'; }

  render() {
    const showPeer = this.connected && this.peerCam;
    this.peer.parentElement.hidden = !showPeer;
    this.self.parentElement.hidden = !this.camOn;
    this.box.hidden = !showPeer && !this.camOn;
    this.button.textContent = this.camOn ? 'Camera off' : 'Camera on';
    this.button.setAttribute('aria-pressed', String(this.camOn));
  }

  // In the menu the tiles sit inside the online panel; in a match they float in a corner.
  place(inMenu, menuSpot) {
    const want = inMenu ? menuSpot : document.body;
    if (this.box.parentElement === want) return;
    want.appendChild(this.box);
    this.box.classList.toggle('float', !inMenu);
    for (const v of [this.self, this.peer]) if (v.srcObject) v.play().catch(() => {}); // moving a video pauses it
  }
}
