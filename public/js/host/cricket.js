// Cricket on the big screen: its own scene (a full ground is far bigger than the courts), the
// bat that copies the phone, the ball, bowler and fielders, and the cameras.
// The bat model is built in the sim's bat-local frame: hands at the origin, +y up the handle,
// -y down the blade, and the FRONT face (light willow) facing -z, the phone's back. The back of
// the bat is darker with a raised spine and a sticker, so you can always tell which side is which.
import * as THREE from 'three';
import { PITCH, BAT } from '/shared/cricket/sim.js';
import { mat, fitFov } from './models.js';

const WILLOW = 0xf4e2b0, WILLOW_BACK = 0xc9a66a, EDGE = 0xe6cf98;

export function makeBat() {
  const g = new THREE.Group();
  const len = BAT.bladeTop - BAT.toe, midY = (BAT.bladeTop + BAT.toe) / 2, w = BAT.halfW * 2;
  // Blade: the front face is flat and pale; materials per box side (+x, -x, +y, -y, +z back, -z front).
  const front = mat(WILLOW, { roughness: 0.6 }), back = mat(WILLOW_BACK), edge = mat(EDGE);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(w, len, 0.026), [edge, edge, edge, edge, back, front]);
  blade.position.set(0, midY, -0.012);
  blade.castShadow = true;
  g.add(blade);
  // Back: raised spine running down the blade (pentagon section, extruded along y).
  const s = new THREE.Shape();
  s.moveTo(-BAT.halfW, 0); s.lineTo(BAT.halfW, 0); s.lineTo(BAT.halfW * 0.6, 0.02); s.lineTo(0, 0.032); s.lineTo(-BAT.halfW * 0.6, 0.02); s.closePath();
  const spineGeo = new THREE.ExtrudeGeometry(s, { depth: len * 0.92, bevelEnabled: false });
  spineGeo.rotateX(Math.PI / 2); // shape y (thickness) -> +z (back), extrusion -> -y (down the blade)
  const spine = new THREE.Mesh(spineGeo, back);
  spine.position.set(0, BAT.bladeTop - len * 0.04, 0.001);
  spine.castShadow = true;
  g.add(spine);
  // Sticker on the back of the spine + a band near the toe: unmistakably the back.
  const sticker = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.15, 0.004), mat(0xd23a3a, { roughness: 0.4 }));
  sticker.position.set(0, BAT.bladeTop - 0.12, 0.033);
  g.add(sticker);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.004), mat(0xffcf3f, { roughness: 0.4 }));
  stripe.position.set(0, BAT.bladeTop - 0.22, 0.034);
  g.add(stripe);
  const band = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.004), mat(0x1b1b2f));
  band.position.set(0, BAT.toe + 0.11, 0.02);
  g.add(band);
  // Toe guard.
  const toe = new THREE.Mesh(new THREE.BoxGeometry(w + 0.002, 0.018, 0.04), mat(0x2b2b45));
  toe.position.set(0, BAT.toe + 0.009, 0);
  g.add(toe);
  // Shoulders: blade narrows into the handle.
  const sh = new THREE.Mesh(new THREE.CylinderGeometry(0.02, BAT.halfW, 0.05, 4, 1), edge);
  sh.rotation.y = Math.PI / 4;
  sh.scale.set(1, 1, 0.45);
  sh.position.set(0, BAT.bladeTop + 0.02, 0);
  g.add(sh);
  // Handle with a rubber grip and bands.
  const hl = BAT.handleTop - BAT.bladeTop;
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(BAT.handleR, BAT.handleR, hl, 8), mat(0x2b2b45));
  handle.position.y = (BAT.handleTop + BAT.bladeTop) / 2 + 0.02;
  handle.castShadow = true;
  g.add(handle);
  for (const y of [-0.06, 0.02, 0.1]) {
    const r = new THREE.Mesh(new THREE.CylinderGeometry(BAT.handleR + 0.002, BAT.handleR + 0.002, 0.014, 8), mat(0xff6b4a));
    r.position.y = y;
    g.add(r);
  }
  // Gloves (no batter: just the hands, like the floating rackets).
  const glove = mat(0xfbf6ea);
  for (const y of [0.075, -0.02]) {
    const gl = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.07, 0.085), glove);
    gl.position.set(0, y, 0.004);
    gl.castShadow = true;
    g.add(gl);
  }
  return g;
}

function figure(kit, { cap = 0x1f3f8f, gloves = null } = {}) {
  const g = new THREE.Group();
  const skin = mat(0xc68a5e), cloth = mat(kit), dark = mat(0x2b2b45);
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.75, 6), cloth);
  body.position.y = 1.2; body.castShadow = true; g.add(body);
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.15, 0), skin);
  head.position.y = 1.72; head.castShadow = true; g.add(head);
  const capM = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.08, 7), mat(cap));
  capM.position.y = 1.82; g.add(capM);
  const legs = [-0.1, 0.1].map((x) => {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.82, 0.15), cloth);
    l.geometry.translate(0, -0.41, 0);
    l.position.set(x, 0.84, 0); l.castShadow = true; g.add(l);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.08, 0.22), dark);
    shoe.position.set(0, -0.78, -0.03); l.add(shoe);
    return l;
  });
  const arms = [-1, 1].map((sx) => {
    const a = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.62, 0.1), cloth);
    a.geometry.translate(0, -0.31, 0);
    a.position.set(sx * 0.27, 1.52, 0); a.castShadow = true; g.add(a);
    if (gloves) { const gl = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.14), mat(gloves)); gl.position.y = -0.64; a.add(gl); }
    return a;
  });
  g.userData = { legs, arms };
  return g;
}

function stripesTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#7dbb5f'; x.fillRect(0, 0, 512, 512);
  x.fillStyle = '#8ccb6b';
  for (let i = 0; i < 16; i += 2) x.fillRect(0, i * 32, 512, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function buildGround(scene) {
  const B = PITCH.boundary;
  // Outer ground + mown outfield.
  const outer = new THREE.Mesh(new THREE.CircleGeometry(220, 48), mat(0x6fae55));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; outer.receiveShadow = true;
  scene.add(outer);
  const field = new THREE.Mesh(new THREE.CircleGeometry(B + 4, 96), new THREE.MeshStandardMaterial({ map: stripesTexture(), roughness: 0.95 }));
  field.rotation.x = -Math.PI / 2; field.receiveShadow = true;
  scene.add(field);
  // 30-yard circle (dotted).
  const dot = mat(0xffffff, { emissive: 0x666666 });
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    const d = new THREE.Mesh(new THREE.CircleGeometry(0.18, 6), dot);
    d.rotation.x = -Math.PI / 2; d.position.set(Math.cos(a) * 27.4, 0.01, Math.sin(a) * 27.4);
    scene.add(d);
  }
  // Boundary rope.
  const rope = new THREE.Mesh(new THREE.TorusGeometry(B, 0.13, 6, 160), mat(0xfbf6ea));
  rope.rotation.x = Math.PI / 2; rope.position.y = 0.1;
  scene.add(rope);
  // Advertising boards: plain coloured panels (no brands).
  const cols = [0x3fb6ff, 0xff6b4a, 0xffcf3f, 0x7dffa8, 0xb48cff];
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    const b = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.9, 0.15), mat(cols[i % cols.length], { emissive: cols[i % cols.length], emissiveIntensity: 0.15 }));
    b.position.set(Math.cos(a) * (B + 3.5), 0.45, Math.sin(a) * (B + 3.5));
    b.lookAt(0, 0.45, 0);
    scene.add(b);
  }
  // Stands: stepped low-poly terraces with a speckle of crowd colours.
  const rnd = mulberry(7);
  const crowd = [0xff6b4a, 0x3fb6ff, 0xffcf3f, 0xfbf6ea, 0x7dffa8, 0x2b2b45].map((c) => mat(c));
  const terr = mat(0x9a9ab8);
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    if (Math.abs(Math.sin(a)) > 0.97) continue; // gaps behind the sight screens
    for (let k = 0; k < 4; k++) {
      const r = B + 9 + k * 2.4;
      const step = new THREE.Mesh(new THREE.BoxGeometry(2 * Math.PI * r / 40 + 0.2, 1.1 + k * 1.1, 2.4), terr);
      step.position.set(Math.cos(a) * r, (1.1 + k * 1.1) / 2, Math.sin(a) * r);
      step.lookAt(0, step.position.y, 0);
      scene.add(step);
      for (let j = 0; j < 4; j++) {
        if (rnd() < 0.3) continue;
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.4), crowd[(rnd() * crowd.length) | 0]);
        const aa = a + ((j - 1.5) / 4) * (2 * Math.PI / 40);
        p.position.set(Math.cos(aa) * r, 1.1 + k * 1.1 + 0.3, Math.sin(aa) * r);
        p.lookAt(0, p.position.y, 0);
        scene.add(p);
      }
    }
  }
  // Sight screens behind both ends.
  for (const z of [-B - 10, B + 10]) {
    const ss = new THREE.Mesh(new THREE.BoxGeometry(16, 8, 0.5), mat(0xfbf6ea));
    ss.position.set(0, 4, z);
    scene.add(ss);
  }
  // Trees beyond the stands.
  const leaf = [mat(0x4f9a5a), mat(0x3d8a5f), mat(0x6bb35e)], trunk = mat(0x7a5236);
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2, r = B + 26 + rnd() * 40;
    const t = new THREE.Group();
    const h = 2 + rnd() * 3;
    const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, h, 5), trunk); tr.position.y = h / 2; t.add(tr);
    const cr = new THREE.Mesh(new THREE.IcosahedronGeometry(2 + rnd() * 1.5, 0), leaf[i % 3]); cr.position.y = h + 1.5; t.add(cr);
    t.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    scene.add(t);
  }
}

function buildPitch(scene) {
  const strip = new THREE.Mesh(new THREE.BoxGeometry(3.05, 0.02, 22.4), mat(0xd8c38c));
  strip.position.y = 0.005; strip.receiveShadow = true;
  scene.add(strip);
  // Worn patches where bowlers land and batters stand.
  for (const z of [-PITCH.stumpsZ + 1.4, PITCH.stumpsZ - 1.4]) {
    const w = new THREE.Mesh(new THREE.CircleGeometry(0.9, 10), mat(0xc4a872));
    w.rotation.x = -Math.PI / 2; w.position.set(0, 0.017, z); w.scale.set(1, 1.6, 1);
    scene.add(w);
  }
  const white = mat(0xffffff, { emissive: 0x888888 });
  const line = (x, z, lx, lz) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(lx, 0.004, lz), white);
    m.position.set(x, 0.018, z); scene.add(m);
  };
  for (const sgn of [-1, 1]) {
    line(0, sgn * PITCH.popZ, 3.66, 0.05);        // popping crease
    line(0, sgn * PITCH.stumpsZ, 2.64, 0.05);     // bowling crease
    for (const x of [-1.32, 1.32]) line(x, sgn * (PITCH.popZ + 1.22), 0.05, 2.44); // return creases
  }
}

function buildStumps(z) {
  const g = new THREE.Group();
  const wood = mat(0xf2e6c8);
  const stumps = [-1, 0, 1].map((i) => {
    const s = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, PITCH.stumpH, 6), wood);
    s.geometry.translate(0, PITCH.stumpH / 2, 0);
    s.position.set(i * (PITCH.stumpHalfW - 0.018), 0, z);
    s.castShadow = true;
    g.add(s);
    return s;
  });
  const bails = [-0.5, 0.5].map((i) => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.11, 5), wood);
    b.rotation.z = Math.PI / 2;
    b.position.set(i * 0.096, PITCH.stumpH + 0.01, z);
    g.add(b);
    return b;
  });
  const parts = [...stumps, ...bails].map((m) => ({ m, home: m.position.clone(), rot: m.rotation.clone(), v: new THREE.Vector3(), w: new THREE.Vector3() }));
  g.userData = { parts, flying: false };
  return g;
}

export function createCricketView(renderer, background) {
  const scene = new THREE.Scene();
  scene.background = background;
  scene.fog = new THREE.Fog(0xf6cfa2, 110, 260);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 500);
  scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x7a9b5a, 1.25));
  const sun = new THREE.DirectionalLight(0xfff0d6, 2.4);
  sun.position.set(-12, 22, 14);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 18, bottom: -18, near: 1, far: 70 });
  sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  buildGround(scene);
  buildPitch(scene);
  const batEnd = buildStumps(PITCH.stumpsZ), bowlEnd = buildStumps(PITCH.bowlZ);
  scene.add(batEnd, bowlEnd);

  const bat = makeBat();
  scene.add(bat);
  // Calibration: a see-through bat in the ideal stance (upright, face to the bowler).
  const ghost = makeBat();
  ghost.traverse((o) => { if (o.isMesh) { o.material = new THREE.MeshBasicMaterial({ color: 0xffcf3f, transparent: true, opacity: 0.28, depthWrite: false }); o.castShadow = false; } });
  ghost.visible = false;
  scene.add(ghost);

  // Ball: red leather with a white seam.
  const ball = new THREE.Group();
  const leather = new THREE.Mesh(new THREE.IcosahedronGeometry(0.036, 2), mat(0xb3202a, { roughness: 0.45 }));
  leather.castShadow = true;
  ball.add(leather);
  const seam = new THREE.Mesh(new THREE.TorusGeometry(0.0362, 0.003, 4, 20), mat(0xfbf6ea));
  ball.add(seam);
  scene.add(ball);
  const blob = new THREE.Mesh(new THREE.CircleGeometry(0.05, 10), new THREE.MeshBasicMaterial({ color: 0x1b1b2f, transparent: true, opacity: 0.35, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.position.y = 0.02;
  scene.add(blob);
  const TRAIL = 24;
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }));
  trail.frustumCulled = false;
  scene.add(trail);
  const trailPts = [];
  // Where it pitched.
  const mark = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.12, 16), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  mark.rotation.x = -Math.PI / 2; mark.position.y = 0.022;
  scene.add(mark);
  let markT = 9;

  // Bowler and fielders.
  const bowler = figure(0xfbf6ea, { cap: 0x1f3f8f });
  scene.add(bowler);
  const fielders = new Map();

  const rig = { mode: 'lobby', pos: new THREE.Vector3(30, 20, 40), look: new THREE.Vector3(0, 0, 0), orbit: 0, trauma: 0, shakeT: 0, fp: false };
  const state = { offset: new THREE.Vector3(), last: new THREE.Vector3(), side: 1, ballSeen: false };

  function syncFielders(list) {
    for (const f of list) {
      let m = fielders.get(f.name);
      if (!m) {
        m = figure(0xfbf6ea, f.keeper ? { cap: 0x1f3f8f, gloves: 0xffcf3f } : { cap: 0x1f3f8f });
        fielders.set(f.name, m);
        scene.add(m);
      }
      m.userData.home = new THREE.Vector3(f.p[0], 0, f.p[1]);
      m.userData.keeper = !!(f.keeper || f.slip);
    }
  }

  function resetStumps() {
    for (const end of [batEnd]) {
      end.userData.flying = false;
      for (const p of end.userData.parts) { p.m.position.copy(p.home); p.m.rotation.copy(p.rot); }
    }
  }
  function knockStumps(x) {
    const ud = batEnd.userData;
    ud.flying = true;
    ud.parts.forEach((p, i) => {
      const bail = i >= 3;
      p.v.set((Math.random() - 0.5) * 2 + x * 4, bail ? 3 + Math.random() * 2 : 0.6 + Math.random(), 2.5 + Math.random() * 2.5);
      p.w.set(bail ? 12 * Math.random() : 3 + Math.random() * 4, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 4);
    });
  }
  function updateStumps(dt) {
    const ud = batEnd.userData;
    if (!ud.flying) return;
    for (const p of ud.parts) {
      p.v.y -= 9.81 * dt;
      p.m.position.addScaledVector(p.v, dt);
      if (p.m.position.y < 0.01) { p.m.position.y = 0.01; p.v.multiplyScalar(0.4); p.v.y = Math.abs(p.v.y) * 0.3; p.w.multiplyScalar(0.5); }
      p.m.rotation.x += p.w.x * dt; p.m.rotation.y += p.w.y * dt; p.m.rotation.z += p.w.z * dt;
    }
  }

  function setMode(mode, fp = false) { rig.mode = mode; rig.fp = fp; }

  // Per-frame update. m: CricketMatch, pose: displayed bat pose {q, w} or null, now: seconds.
  function update(dt, m, pose, now) {
    const side = m.side || 1;
    state.side = side;
    syncFielders(m.fielders());
    // ----- bat -----
    const hands = m.handsAt(m.t);
    bat.position.set(hands[0], hands[1], hands[2]);
    if (pose) bat.quaternion.set(pose.q[0], pose.q[1], pose.q[2], pose.q[3]);
    bat.visible = m.phase !== 'lobby' || rig.mode === 'calib';
    ghost.visible = rig.mode === 'calib';
    ghost.position.copy(bat.position);
    // ----- bowler -----
    const relX = -0.55 * side;
    let bz = -17, bx = relX - 0.25 * side, run = 0, arm = 0;
    if (m.phase === 'runup') { const k = Math.min(1, m.phaseT / 1.1); bz = -17 + (PITCH.releaseZ - 0.6 + 17) * k; run = 1; arm = k > 0.7 ? (k - 0.7) / 0.3 : 0; }
    else if (m.phase === 'flight' || m.phase === 'live' || m.phase === 'dead') { const k = Math.min(1, m.phaseT / 0.9); bz = m.phase === 'flight' ? PITCH.releaseZ - 0.6 + 2.5 * Math.sin(Math.min(1, m.phaseT / 0.9) * Math.PI / 2) : PITCH.releaseZ + 1.9; run = m.phase === 'flight' ? 1 - k : 0; arm = m.phase === 'flight' ? 1 + k : 0; }
    else if (m.phase === 'ready') { bz = -17 + Math.sin(m.phaseT * 2) * 0.05; }
    bowler.position.set(bx, 0, bz);
    bowler.rotation.y = Math.PI; // faces +z (the batter)
    const { legs, arms } = bowler.userData;
    const ph = now * 13;
    legs[0].rotation.x = Math.sin(ph) * 0.7 * run; legs[1].rotation.x = -Math.sin(ph) * 0.7 * run;
    // Bowling arm (the batter's off side is +x; the bowler's right arm is world -x when facing +z).
    arms[0].rotation.x = arm > 0 ? -Math.min(2, arm) * Math.PI : Math.sin(ph) * 0.6 * run;
    arms[1].rotation.x = arm > 0 ? -0.6 : -Math.sin(ph) * 0.6 * run;
    // ----- fielders -----
    const o = m.outcome, chasing = o && o.by && m.contact && (m.phase === 'live' || m.phase === 'dead');
    for (const [name, f] of fielders) {
      const home = f.userData.home;
      let target = home, moving = false;
      if (chasing && name === o.by && o.p) {
        const el = m.c - m.contact.t;
        const end = o.stopAt != null ? o.stopAt : o.at, start = Math.min(0.3, end * 0.3);
        const k = Math.max(0, Math.min(1, (el - start) / Math.max(0.05, end - start)));
        target = new THREE.Vector3(home.x + (o.p[0] - home.x) * k, 0, home.z + (o.p[2] - home.z) * k);
        moving = k > 0 && k < 1;
      }
      f.position.copy(target);
      const toBat = Math.atan2(-f.position.x, PITCH.stumpsZ - f.position.z);
      f.rotation.y = toBat;
      const s = moving ? Math.sin(now * 14) * 0.8 : 0;
      f.userData.legs[0].rotation.x = s; f.userData.legs[1].rotation.x = -s;
      // Keeper and slips sit right behind the camera while batting: hide them then.
      f.visible = !(f.userData.keeper && (rig.mode === 'bat'));
    }
    // ----- ball -----
    let bp = null;
    if (m.phase === 'runup') {
      const hand = new THREE.Vector3(); arms[0].updateWorldMatrix(true, false);
      hand.set(0, -0.66, 0).applyMatrix4(arms[0].matrixWorld);
      bp = hand;
    } else if (m.view && (m.phase === 'flight' || m.phase === 'live' || m.phase === 'dead')) {
      bp = new THREE.Vector3(m.view.p[0], m.view.p[1], m.view.p[2]).add(state.offset);
      state.offset.multiplyScalar(Math.exp(-dt * 14));
    }
    ball.visible = !!bp;
    blob.visible = !!bp;
    if (bp) {
      ball.position.copy(bp);
      ball.rotation.x += dt * 30;
      blob.position.set(bp.x, 0.02, bp.z);
      blob.scale.setScalar(1 + Math.min(2, bp.y * 0.6));
      state.last.copy(bp);
      if (m.phase !== 'runup') trailPts.unshift(bp.clone());
    }
    if (!bp || m.phase === 'runup') trailPts.length = 0;
    if (trailPts.length > TRAIL) trailPts.length = TRAIL;
    const arr = trailGeo.attributes.position.array;
    for (let i = 0; i < TRAIL; i++) { const p = trailPts[Math.min(i, trailPts.length - 1)] || ball.position; arr[i * 3] = p.x; arr[i * 3 + 1] = p.y; arr[i * 3 + 2] = p.z; }
    trailGeo.attributes.position.needsUpdate = true;
    trail.visible = trailPts.length > 2;
    markT += dt;
    mark.material.opacity = Math.max(0, 0.9 - markT * 0.5);
    updateStumps(dt);
    if (m.phase === 'ready' && batEnd.userData.flying && m.phaseT > 0.05) resetStumps();
    updateCamera(dt, m, bp);
  }

  function updateCamera(dt, m, bp) {
    const tp = new THREE.Vector3(), tl = new THREE.Vector3();
    let fov = 50;
    if (rig.mode === 'calib') {
      // Close behind the hands so the bat's angle is easy to read against the ghost.
      tp.set(0.55 * state.side, 1.35, PITCH.stumpsZ + 0.75);
      tl.set(0, 0.55, PITCH.stumpsZ - 1.6);
      fov = 45;
    } else if (rig.mode === 'lobby') {
      rig.orbit += dt * 0.05;
      tp.set(Math.sin(rig.orbit) * 46, 20, Math.cos(rig.orbit) * 46);
      tl.set(0, 0, 0);
    } else if (rig.mode === 'chase' && bp) {
      // After the hit: rise up behind the batter and follow the ball out into the field.
      tp.set(bp.x * 0.22, 7 + Math.min(10, Math.hypot(bp.x, bp.z - PITCH.stumpsZ) * 0.12), PITCH.stumpsZ + 9);
      tl.copy(bp);
      fov = 55;
    } else if (rig.fp) {
      // Batter's eyes, a little back from the hands, looking down the pitch with the bat in view.
      tp.set(-0.1 * state.side, 1.65, PITCH.stumpsZ + 0.5);
      tl.set(0, 0, 5);
      fov = 70;
    } else {
      // Behind the batter, high enough to see over the stumps, close enough that the bat is big.
      tp.set(0.1 * state.side, 1.85, PITCH.stumpsZ + 1.55);
      tl.set(0, 0.2, 3.5);
      fov = 55;
    }
    fov = fitFov(fov, camera.aspect);
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    const k = 1 - Math.exp(-dt * (rig.mode === 'lobby' ? 1.5 : rig.mode === 'chase' ? 2.5 : 6));
    if ((rig.mode === 'bat' || rig.mode === 'calib') && rig.pos.distanceTo(tp) > 30) rig.pos.copy(tp); // snap from the lobby orbit
    rig.pos.lerp(tp, k);
    rig.look.lerp(tl, rig.mode === 'chase' ? 1 - Math.exp(-dt * 6) : k);
    camera.position.copy(rig.pos);
    rig.trauma = Math.max(0, rig.trauma - dt * 1.6);
    const s = rig.trauma * rig.trauma;
    rig.shakeT += dt * 32;
    camera.position.x += Math.sin(rig.shakeT * 1.7) * 0.12 * s;
    camera.position.y += Math.sin(rig.shakeT * 2.3) * 0.08 * s;
    camera.lookAt(rig.look);
  }

  const _size = new THREE.Vector2();
  function render() {
    renderer.getSize(_size);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, _size.x, _size.y);
    const a = _size.x / _size.y;
    if (camera.aspect !== a) { camera.aspect = a; camera.updateProjectionMatrix(); }
    renderer.render(scene, camera);
  }

  return {
    scene, camera, bat, setMode, update, render,
    get mode() { return rig.mode; },
    // A contact found on the committed timeline moves the ball; ease from where it was drawn.
    onHit(m) { if (m.view) state.offset.set(state.last.x - m.view.p[0], state.last.y - m.view.p[1], state.last.z - m.view.p[2]); },
    onBounce(x, z) { mark.position.x = x; mark.position.z = z; markT = 0; },
    onStumps(x) { knockStumps(x); },
    resetStumps,
    shake(a) { rig.trauma = Math.min(1, rig.trauma + a); },
  };
}
