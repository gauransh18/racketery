// Scene, low-poly park environment, court, net, camera rig, effects.
import * as THREE from 'three';
import { COURT } from '/shared/physics.js';
import { TABLE } from '/shared/tt/physics.js';
import { TennisMatch, PickleMatch } from '/shared/ball/court.js';
import { SQUASH, sideOutAt } from '/shared/ball/squash.js';
import { mat, fitFov } from './models.js';

export function createWorld(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = skyTexture();
  scene.fog = new THREE.Fog(0xf6cfa2, 38, 110);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 300); // near plane close enough for a first-person racket
  const camera2 = new THREE.PerspectiveCamera(50, 1, 0.05, 300); // player 2's view in split screen

  // Lights: warm late-afternoon sun + sky fill.
  scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x7a9b5a, 1.25));
  const sun = new THREE.DirectionalLight(0xfff0d6, 2.4);
  sun.position.set(-9, 16, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 1, far: 50 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);

  buildGround(scene);
  // Each sport's playing area lives in its own group; setSport() shows one.
  const courtGroup = new THREE.Group();
  buildCourt(courtGroup);
  buildNet(courtGroup);
  const tableGroup = buildTable();
  const groups = {
    badminton: courtGroup,
    tabletennis: tableGroup,
    tennis: buildNetCourt(TennisMatch.CFG, { court: 0x2f6fb3, apron: 0x3f8f5a, pad: [18, 40], lines: 'tennis' }),
    pickleball: buildNetCourt(PickleMatch.CFG, { court: 0x2f6fb3, kitchen: 0x3f9e6f, apron: 0x2b6d4a, pad: [12, 22], lines: 'pickle' }),
    squash: buildSquash(),
  };
  for (const g of Object.values(groups)) { g.visible = g === courtGroup; scene.add(g); }
  const clouds = buildScenery(scene);

  // Shuttle blob shadow (reads depth far better than the real shadow alone).
  const blob = new THREE.Mesh(
    new THREE.CircleGeometry(0.12, 12),
    new THREE.MeshBasicMaterial({ color: 0x1b1b2f, transparent: true, opacity: 0.35, depthWrite: false }),
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.008;
  scene.add(blob);

  // Trail
  const TRAIL = 28;
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }));
  trail.frustumCulled = false;
  scene.add(trail);
  const trailPts = [];

  // Feather-puff particles
  const puffs = [];
  const puffGeo = new THREE.TetrahedronGeometry(0.035, 0);
  for (let i = 0; i < 48; i++) {
    const m = new THREE.Mesh(puffGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true }));
    m.visible = false;
    scene.add(m);
    puffs.push({ m, v: new THREE.Vector3(), life: 0 });
  }

  // Landing marker ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.18, 0.26, 18),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.01;
  scene.add(ring);
  let ringT = 9;

  // Camera rig with trauma-based shake.
  // Per-sport camera framing. back/up: behind-player camera; look: how far past the net to aim;
  // fpAhead: first-person resting gaze distance; side: 2-player broadcast camera.
  const CAMS = {
    badminton: { back: 7.2, up: 4.3, shoulder: 0, lookBack: 2.5, lookMax: 2, lookH: 0.9, fpAhead: 9, fpClamp: 0.6, side: [13.5, 7.2], orbit: [15, 6.5], fpEye: 1.62 },
    tennis: { back: 9, up: 4.6, shoulder: 0, lookBack: 4, lookMax: 4, lookH: 1.0, fpAhead: 14, fpClamp: 1.0, side: [19, 9], orbit: [24, 9], fpEye: 1.65 },
    pickleball: { back: 6, up: 3.6, shoulder: 0, lookBack: 2.2, lookMax: 2, lookH: 0.8, fpAhead: 8, fpClamp: 0.6, side: [11, 5.8], orbit: [14, 5.5], fpEye: 1.6 },
    // Squash: both players face the front wall; cameras sit behind the glass back wall.
    squash: { back: 4.2, up: 3.6, shoulder: 0, lookBack: 2.6, lookMax: -2, lookH: 1.5, fpAhead: 6, fpClamp: 0.5, side: [0, 6.5, 9.5], orbit: [10, 5], fpEye: 1.6, top: true },
    tabletennis: { back: 2.7, up: 2.3, shoulder: 0.15, lookBack: 0.9, lookMax: 0.5, lookH: 0.8, fpAhead: 4, fpClamp: 0.25, side: [4.6, 2.7], orbit: [6, 3.2], fpEye: 1.55 },
  };
  const newRig = () => ({ mode: 'lobby', sport: 'badminton', pos: new THREE.Vector3(0, 7, 16), look: new THREE.Vector3(0, 1, 0), trauma: 0, shakeT: 0, orbit: 0, shakeScale: 1, bobT: 0 });
  const rig = newRig();
  const rig2 = newRig(); // split screen: player 2's camera
  const view = { split: false };

  function resize() {
    renderer.setSize(innerWidth, innerHeight, false);
  }
  addEventListener('resize', resize);
  resize();

  // which: 0 = main camera (or player 1's half), 1 = player 2's half in split screen.
  function updateCamera(dt, focus, which = 0) {
    const r = which === 1 ? rig2 : rig, cam = which === 1 ? camera2 : camera;
    updateRigCamera(r, cam, dt, focus);
  }

  function updateRigCamera(rig, camera, dt, focus) {
    const tp = new THREE.Vector3(), tl = new THREE.Vector3();
    const C = CAMS[rig.sport] || CAMS.badminton;
    if (rig.mode === 'lobby') {
      rig.orbit += dt * 0.08;
      const [r, h] = C.orbit;
      tp.set(Math.sin(rig.orbit) * r, h, Math.cos(rig.orbit) * r);
      tl.set(0, rig.sport === 'tabletennis' ? 0.7 : 1, 0);
    } else if (rig.mode === '1p') {
      // Behind and above player 1, nudged toward the action.
      // Behind "me" (either end of the court online): z sign flips with side.
      const sd = focus.side;
      // Over the off-hand shoulder (player's left = -sd in world x) so the body doesn't hide the table.
      tp.set(focus.me.x * 0.35 - sd * C.shoulder, C.up, focus.me.z + sd * C.back);
      tl.set(focus.shuttle.x * 0.25, C.lookH, sd * (Math.min(sd * focus.shuttle.z, C.lookMax) - C.lookBack));
    } else if (rig.mode === 'fp') {
      // Eyes of player 1. Head follows the shuttle part-way, never turns to look behind.
      const sd = focus.side;
      rig.bobT += focus.me.moving ? dt * 14 : 0;
      const bob = focus.me.moving ? Math.abs(Math.sin(rig.bobT)) * 0.035 : 0;
      tp.set(focus.me.x, C.fpEye + bob, focus.me.z + sd * 0.1);
      const ahead = new THREE.Vector3(focus.me.x * 0.5, rig.sport === 'tabletennis' ? 0.9 : 1.2, focus.me.z - sd * C.fpAhead);
      const sh = new THREE.Vector3(focus.shuttle.x, Math.min(focus.shuttle.y, 7), sd * Math.min(sd * focus.shuttle.z, sd * focus.me.z - C.fpClamp));
      tl.copy(ahead).lerp(sh, focus.shuttleLive ? 0.55 : 0);
    } else {
      // Broadcast side view for two players (squash: from above the back wall instead).
      if (C.top) { tp.set(0, C.side[1], C.side[2]); tl.set(0, 1.2, -1.5); }
      else tp.set(C.side[0], C.side[1], focus.shuttle.z * 0.15);
      if (!C.top) tl.set(0, rig.sport === 'tabletennis' ? 0.75 : 0.6, focus.shuttle.z * 0.2);
    }
    const fov = fitFov(rig.mode === 'fp' ? 72 : view.split ? 58 : 50, camera.aspect); // split halves are narrow: see a bit wider
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    // First person: body stays glued to the head, gaze eases so it isn't nauseating.
    const kPos = 1 - Math.exp(-dt * (rig.mode === 'lobby' ? 1.5 : rig.mode === 'fp' ? 14 : 3));
    const kLook = 1 - Math.exp(-dt * (rig.mode === 'lobby' ? 1.5 : rig.mode === 'fp' ? 5 : 3));
    if (rig.mode === 'fp' && rig.pos.distanceTo(tp) > 4) rig.pos.copy(tp); // snap on entering first person
    rig.pos.lerp(tp, kPos);
    rig.look.lerp(tl, kLook);
    // High clears / lobs: tilt up just enough to keep the shuttle in frame. Applied to the actual
    // camera every frame (no smoothing lag); the normal ease brings it back down as it falls.
    // Only for a ball in front of the camera: one that got past the player (rolling away behind)
    // must not swing the view round backwards.
    const ahead = rig.mode === '2p' || focus.side * (focus.shuttle.z - rig.pos.z) < -0.5;
    if (focus.shuttleLive && rig.mode !== 'lobby' && ahead) keepInView(rig.pos, rig.look, focus.shuttle, fov, camera.aspect);
    camera.position.copy(rig.pos);
    // Smooth trauma shake (sin-based, not per-frame random). Gentler in first person.
    rig.trauma = Math.max(0, rig.trauma - dt * 1.6);
    const s = rig.trauma * rig.trauma * rig.shakeScale * (rig.mode === 'fp' ? 0.45 : 1);
    rig.shakeT += dt * 32;
    camera.position.x += Math.sin(rig.shakeT * 1.7) * 0.25 * s;
    camera.position.y += Math.sin(rig.shakeT * 2.3) * 0.18 * s;
    camera.lookAt(rig.look);
    camera.rotateZ(Math.sin(rig.shakeT * 1.1) * 0.02 * s);
  }

  function updateShuttleFx(dt, p, held, flying) {
    blob.position.x = p[0];
    blob.position.z = p[2];
    // Table tennis: the shadow sits on the table top while the ball is over it.
    const onTable = rig.sport === 'tabletennis' && Math.abs(p[0]) <= TABLE.halfWidth && Math.abs(p[2]) <= TABLE.halfLen && p[1] >= TABLE.height;
    const floorY = onTable ? TABLE.height + 0.004 : 0.008;
    blob.position.y = floorY;
    const hAbove = Math.max(0, p[1] - floorY);
    const s = (BLOB[rig.sport] || 1) * (1 + hAbove * 0.25);
    blob.scale.setScalar(s);
    blob.material.opacity = Math.max(0.08, 0.38 - hAbove * 0.05);

    if (flying) trailPts.unshift(p.slice());
    else trailPts.length = 0;
    if (trailPts.length > TRAIL) trailPts.length = TRAIL;
    const arr = trailGeo.attributes.position.array;
    for (let i = 0; i < TRAIL; i++) {
      const q = trailPts[Math.min(i, trailPts.length - 1)] || p;
      arr[i * 3] = q[0]; arr[i * 3 + 1] = q[1]; arr[i * 3 + 2] = q[2];
    }
    trailGeo.attributes.position.needsUpdate = true;
    trail.visible = trailPts.length > 2;

    for (const f of puffs) {
      if (f.life <= 0) continue;
      f.life -= dt;
      f.v.y -= 6 * dt;
      f.v.multiplyScalar(1 - dt * 3);
      f.m.position.addScaledVector(f.v, dt);
      f.m.rotation.x += dt * 9; f.m.rotation.y += dt * 7;
      f.m.material.opacity = Math.max(0, f.life / 0.6);
      f.m.visible = f.life > 0;
    }

    ringT += dt;
    ring.material.opacity = Math.max(0, 0.9 - ringT * 0.6);
    ring.scale.setScalar((ring.userData.size || 1) * (1 + ringT * 0.8));

    for (const c of clouds) {
      c.position.x += dt * c.userData.speed;
      if (c.position.x > 70) c.position.x = -70;
    }
  }

  function puff(p, n = 10, color = 0xffffff, speed = 3) {
    let made = 0;
    for (const f of puffs) {
      if (f.life > 0) continue;
      f.life = 0.4 + Math.random() * 0.3;
      f.m.position.set(p[0], p[1], p[2]);
      f.v.set((Math.random() - 0.5), Math.random() * 0.8, (Math.random() - 0.5)).normalize().multiplyScalar(speed * (0.4 + Math.random()));
      f.m.material.color.set(color);
      f.m.visible = true;
      if (++made >= n) break;
    }
  }

  function landMark(x, z, isIn, y = 0.01, size = 1) {
    ring.position.set(x, y, z);
    ring.userData.size = size;
    ring.material.color.set(isIn ? 0x7dffa8 : 0xff5a4a);
    ringT = 0;
  }

  // One full-screen view, or two side-by-side halves (player 1 left, player 2 right).
  const _size = new THREE.Vector2();
  function render() {
    renderer.getSize(_size);
    const w = _size.x, h = _size.y;
    if (!view.split) {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
      if (camera.aspect !== w / h) { camera.aspect = w / h; camera.updateProjectionMatrix(); }
      renderer.render(scene, camera);
      return;
    }
    const hw = Math.floor(w / 2);
    renderer.setScissorTest(true);
    [[camera, 0], [camera2, hw]].forEach(([cam, x]) => {
      renderer.setViewport(x, 0, hw, h);
      renderer.setScissor(x, 0, hw, h);
      if (cam.aspect !== hw / h) { cam.aspect = hw / h; cam.updateProjectionMatrix(); }
      renderer.render(scene, cam);
    });
  }

  return {
    renderer, scene, camera, camera2, rig, rig2, view,
    render,
    updateCamera, updateShuttleFx, puff, landMark,
    setSport(sport) {
      rig.sport = rig2.sport = sport;
      for (const [k, g] of Object.entries(groups)) g.visible = k === sport;
    },
    shake: (amount) => { for (const r of [rig, rig2]) r.trauma = Math.min(1, r.trauma + amount); },
  };
}

// Ball shadow size per sport (relative to the shuttle's).
const BLOB = { badminton: 1, tabletennis: 0.28, tennis: 0.4, pickleball: 0.42, squash: 0.28 };

// Tennis / pickleball court with net. cfg is the sport's CFG (court + net sizes).
function buildNetCourt(cfg, look) {
  const g = new THREE.Group();
  const L = cfg.court.halfLen, Wd = cfg.court.halfWidth;
  const pad = new THREE.Mesh(new THREE.BoxGeometry(look.pad[0], 0.06, look.pad[1]), mat(look.apron));
  pad.position.y = -0.035; pad.receiveShadow = true; g.add(pad);
  const outerW = look.lines === 'tennis' ? 5.485 : Wd;   // tennis draws the doubles alleys too
  const surf = new THREE.Mesh(new THREE.BoxGeometry(outerW * 2, 0.02, L * 2), mat(look.court));
  surf.position.y = -0.008; surf.receiveShadow = true; g.add(surf);
  if (look.kitchen) {
    for (const sz of [-1, 1]) {
      const k = new THREE.Mesh(new THREE.BoxGeometry(Wd * 2, 0.02, cfg.kitchen), mat(look.kitchen));
      k.position.set(0, -0.006, sz * cfg.kitchen / 2); k.receiveShadow = true; g.add(k);
    }
  }
  const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const line = (x, z, w, l) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), white); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.004, z); g.add(m); };
  const lw = 0.05;
  for (const sx of [-1, 1]) { line(sx * Wd, 0, lw, L * 2); if (outerW !== Wd) line(sx * outerW, 0, lw, L * 2); }
  for (const sz of [-1, 1]) line(0, sz * L, outerW * 2, lw);
  if (look.lines === 'tennis') {
    const sl = 6.4;
    for (const sz of [-1, 1]) { line(0, sz * sl, Wd * 2, lw); line(0, sz * sl / 2, lw, sl); line(0, sz * (L - 0.1), lw, 0.2); }
  } else {
    for (const sz of [-1, 1]) { line(0, sz * cfg.kitchen, Wd * 2, lw); line(0, sz * (cfg.kitchen + L) / 2, lw, L - cfg.kitchen); }
  }
  // Net
  const net = cfg.env.net;
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, net.hp, 6), mat(0x2b2b45));
    post.position.set(sx * net.halfW, net.hp / 2, 0); post.castShadow = true; g.add(post);
  }
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const cx = c.getContext('2d'); cx.strokeStyle = '#1b1b2f'; cx.lineWidth = 4; cx.strokeRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  const nh = (net.hc + net.hp) / 2;
  tex.repeat.set(net.halfW * 2 / 0.05, nh / 0.05);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(net.halfW * 2, nh),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, alphaTest: 0.1 }));
  mesh.position.set(0, nh / 2, 0);
  const tape = new THREE.Mesh(new THREE.BoxGeometry(net.halfW * 2, 0.06, 0.02), mat(0xffffff));
  tape.position.set(0, nh - 0.03, 0); tape.castShadow = true;
  g.add(mesh, tape);
  return g;
}

// Squash box: wood floor, white walls with red lines, glass back wall.
function buildSquash() {
  const g = new THREE.Group();
  const { FW, BW, SW, TIN, FRONT_OUT, BACK_OUT, SERVICE_LINE, SHORT_Z } = SQUASH;
  const H = 5.6, D = BW - FW;
  const pad = new THREE.Mesh(new THREE.BoxGeometry(12, 0.06, 18), mat(0xc9c3b6));
  pad.position.y = -0.035; pad.receiveShadow = true; g.add(pad);
  const floor = new THREE.Mesh(new THREE.BoxGeometry(SW * 2, 0.02, D), mat(0xd9b27c));
  floor.position.set(0, -0.008, 0); floor.receiveShadow = true; g.add(floor);
  const wallMat = mat(0xf4f1e8), red = new THREE.MeshBasicMaterial({ color: 0xd8343a, side: THREE.DoubleSide });
  const front = new THREE.Mesh(new THREE.BoxGeometry(SW * 2, H, 0.1), wallMat);
  front.position.set(0, H / 2, FW - 0.05); front.receiveShadow = true; g.add(front);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.1, H, D), wallMat);
    side.position.set(sx * (SW + 0.05), H / 2, 0); side.receiveShadow = true; g.add(side);
    // Sloped out line on the side wall (front out line down to back out line).
    const pts = new Float32Array([sx * (SW - 0.01), FRONT_OUT, FW, sx * (SW - 0.01), BACK_OUT, BW, sx * (SW - 0.01), BACK_OUT - 0.05, BW,
      sx * (SW - 0.01), FRONT_OUT, FW, sx * (SW - 0.01), BACK_OUT - 0.05, BW, sx * (SW - 0.01), FRONT_OUT - 0.05, FW]);
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    g.add(new THREE.Mesh(geo, red));
  }
  // Front wall lines: tin (a red board), service line, out line.
  const fline = (y, h) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(SW * 2, h), red); m.position.set(0, y, FW + 0.002); g.add(m); };
  fline(TIN / 2, TIN); fline(SERVICE_LINE, 0.05); fline(FRONT_OUT, 0.05);
  // Glass back wall with its out line.
  const glass = new THREE.Mesh(new THREE.BoxGeometry(SW * 2, H * 0.55, 0.04),
    new THREE.MeshStandardMaterial({ color: 0xbfe3ff, transparent: true, opacity: 0.14, roughness: 0.1, depthWrite: false }));
  glass.position.set(0, H * 0.275, BW + 0.02); g.add(glass);
  const bl = new THREE.Mesh(new THREE.PlaneGeometry(SW * 2, 0.05), red); bl.position.set(0, BACK_OUT, BW - 0.002); g.add(bl);
  // Floor lines: short line, half-court line, service boxes.
  const fl = (x, z, w, l) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), red); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.004, z); g.add(m); };
  fl(0, SHORT_Z, SW * 2, 0.05);
  fl(0, (SHORT_Z + BW) / 2, 0.05, BW - SHORT_Z);
  for (const sx of [-1, 1]) { fl(sx * (SW - 1.6), SHORT_Z + 0.8, 0.05, 1.6); fl(sx * (SW - 0.8), SHORT_Z + 1.6, 1.6, 0.05); }
  return g;
}

// Move the look-at point up/down (and sideways) so `p` stays inside the view with a margin.
function keepInView(pos, look, p, fovDeg, aspect) {
  const halfV = (fovDeg * Math.PI) / 360;
  const marginV = halfV * 0.8;                                   // keep it below ~80% of the top edge
  const dL = Math.hypot(look.x - pos.x, look.z - pos.z);
  const dS = Math.hypot(p.x - pos.x, p.z - pos.z);
  if (dL < 0.5 || dS < 0.5) return;
  const aS = Math.atan2(p.y - pos.y, dS), aL = Math.atan2(look.y - pos.y, dL);
  if (aS - aL > marginV) look.y = pos.y + Math.tan(aS - marginV) * dL;       // too high: tilt up
  else if (aL - aS > marginV) look.y = pos.y + Math.tan(aS + marginV) * dL;  // too low (squash back court): tilt down
  // Sideways (narrow split-screen halves): turn toward it if it would leave the side.
  const halfH = Math.atan(Math.tan(halfV) * aspect) * 0.85;
  const yawL = Math.atan2(look.x - pos.x, -(look.z - pos.z)), yawS = Math.atan2(p.x - pos.x, -(p.z - pos.z));
  let dy = yawS - yawL;
  if (dy > Math.PI) dy -= 2 * Math.PI; else if (dy < -Math.PI) dy += 2 * Math.PI;
  if (Math.abs(dy) > halfH && Math.abs(dy) < Math.PI / 2) {
    const yaw = yawS - Math.sign(dy) * halfH;
    look.x = pos.x + Math.sin(yaw) * dL;
    look.z = pos.z - Math.cos(yaw) * dL;
  }
}

function skyTexture() {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#5fb6e0');
  grd.addColorStop(0.55, '#a9d8e8');
  grd.addColorStop(0.8, '#ffd9a8');
  grd.addColorStop(1, '#f6b98a');
  g.fillStyle = grd;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Faceted grass: jitter vertices away from the court, then un-index for flat facets.
function buildGround(scene) {
  let geo = new THREE.PlaneGeometry(160, 160, 64, 64);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const d = Math.max(Math.abs(x) / 1.4, Math.abs(z)) ; // keep a flat pad around the court
    const rough = Math.max(0, d - 12);
    pos.setY(i, -0.09 + (Math.sin(x * 0.31) * Math.cos(z * 0.27) + Math.random() * 0.6) * Math.min(1, rough / 10) * 1.4 + Math.pow(rough / 40, 2) * 6);
  }
  geo = geo.toNonIndexed();
  geo.computeVertexNormals();
  const ground = new THREE.Mesh(geo, mat(0x8cc66d));
  ground.receiveShadow = true;
  scene.add(ground);

}

function buildCourt(scene) {
  // Court apron pad
  const pad = new THREE.Mesh(new THREE.BoxGeometry(COURT.halfWidthDoubles * 2 + 3.2, 0.06, COURT.halfLen * 2 + 4), mat(0x2f7a57));
  pad.position.y = -0.035;
  pad.receiveShadow = true;
  scene.add(pad);

  const surface = new THREE.Mesh(new THREE.BoxGeometry(COURT.halfWidthDoubles * 2, 0.02, COURT.halfLen * 2), mat(0x3fa36f));
  surface.position.y = -0.008;
  surface.receiveShadow = true;
  scene.add(surface);

  const lineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const W = 0.05, Y = 0.004;
  const line = (x, z, w, l) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), lineMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, Y, z);
    m.receiveShadow = true;
    scene.add(m);
  };
  const L = COURT.halfLen, D = COURT.halfWidthDoubles, S = COURT.halfWidth;
  for (const sx of [-1, 1]) {
    line(sx * D, 0, W, L * 2);
    line(sx * S, 0, W, L * 2);
  }
  for (const sz of [-1, 1]) {
    line(0, sz * L, D * 2, W);
    line(0, sz * (L - 0.76), D * 2, W);
    line(0, sz * COURT.shortService, D * 2, W);
    line(0, sz * (COURT.shortService + L) / 2, W, L - COURT.shortService);
  }
}

function buildNet(scene) {
  const D = COURT.halfWidthDoubles + 0.06;
  const postMat = mat(0xf4f1e8);
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, COURT.netPostHeight, 6), postMat);
    post.position.set(sx * D, COURT.netPostHeight / 2, 0);
    post.castShadow = true;
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.08, 6), mat(0x2b2b45));
    foot.position.set(sx * D, 0.04, 0);
    scene.add(post, foot);
  }
  // Mesh texture
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.strokeStyle = '#1b1b2f';
  g.lineWidth = 6;
  g.strokeRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  const h = 0.76;
  tex.repeat.set(D * 2 / 0.05, h / 0.05);
  const net = new THREE.Mesh(
    new THREE.PlaneGeometry(D * 2, h),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false, alphaTest: 0.1 }),
  );
  net.position.set(0, COURT.netHeight - h / 2, 0);
  const tape = new THREE.Mesh(new THREE.BoxGeometry(D * 2, 0.07, 0.015), mat(0xffffff));
  tape.position.set(0, COURT.netHeight - 0.035, 0);
  tape.castShadow = true;
  scene.add(net, tape);
}

// Park ping-pong table on a concrete slab, low-poly.
function buildTable() {
  const g = new THREE.Group();
  const slab = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.06, 8), mat(0xc9c3b6));
  slab.position.y = -0.03;
  slab.receiveShadow = true;
  g.add(slab);
  const W = TABLE.halfWidth * 2, L = TABLE.halfLen * 2, T = 0.03;
  const top = new THREE.Mesh(new THREE.BoxGeometry(W, T, L), mat(0x1f5aa6));
  top.position.y = TABLE.height - T / 2;
  top.castShadow = true; top.receiveShadow = true;
  g.add(top);
  const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const line = (x, z, w, l) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), white);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, TABLE.height + 0.002, z);
    g.add(m);
  };
  const lw = 0.02;
  for (const sx of [-1, 1]) line(sx * (TABLE.halfWidth - lw / 2), 0, lw, L);
  for (const sz of [-1, 1]) line(0, sz * (TABLE.halfLen - lw / 2), W, lw);
  line(0, 0, 0.006, L);
  // Legs: two chunky frames
  const legMat = mat(0x3a3a4a);
  for (const sz of [-1, 1]) for (const sx of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, TABLE.height - T, 0.06), legMat);
    leg.position.set(sx * (TABLE.halfWidth - 0.15), (TABLE.height - T) / 2, sz * (TABLE.halfLen - 0.3));
    leg.castShadow = true;
    g.add(leg);
  }
  // Net
  const NW = W + TABLE.netOver * 2;
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, TABLE.netH + 0.02, 6), mat(0x2b2b45));
    post.position.set(sx * NW / 2, TABLE.height + (TABLE.netH + 0.02) / 2, 0);
    g.add(post);
  }
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const cx = c.getContext('2d');
  cx.strokeStyle = '#1b1b2f'; cx.lineWidth = 4; cx.strokeRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(NW / 0.015, TABLE.netH / 0.015);
  const net = new THREE.Mesh(new THREE.PlaneGeometry(NW, TABLE.netH),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, alphaTest: 0.1 }));
  net.position.set(0, TABLE.height + TABLE.netH / 2, 0);
  const tape = new THREE.Mesh(new THREE.BoxGeometry(NW, 0.015, 0.006), mat(0xffffff));
  tape.position.set(0, TABLE.height + TABLE.netH - 0.0075, 0);
  g.add(net, tape);
  return g;
}

function buildScenery(scene) {
  const rnd = mulberry(11);
  const trunkMat = mat(0x7a5236);
  const leafMats = [mat(0x4f9a5a), mat(0x3d8a5f), mat(0x6bb35e), mat(0x2f7a57)];
  const blossom = mat(0xf7a6b4);
  const rockMat = mat(0xb9b2a6);

  const okSpot = (x, z) => Math.abs(x) > 11 || Math.abs(z) > 25; // clear of every court and the tennis camera
  // Trees
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2, r = 14 + rnd() * 34;
    const x = Math.cos(a) * r * 1.2, z = Math.sin(a) * r;
    if (!okSpot(x, z)) continue;
    const t = new THREE.Group();
    const h = 1.2 + rnd() * 1.6;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, h, 5), trunkMat);
    trunk.position.y = h / 2;
    t.add(trunk);
    const round = rnd() < 0.35;
    if (round) {
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(1.1 + rnd() * 0.7, 0), rnd() < 0.25 ? blossom : leafMats[(rnd() * 4) | 0]);
      crown.position.y = h + 0.8;
      crown.castShadow = true;
      t.add(crown);
    } else {
      for (let k = 0; k < 3; k++) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3 - k * 0.32, 1.5, 6), leafMats[(rnd() * 4) | 0]);
        cone.position.y = h + 0.4 + k * 0.85;
        cone.castShadow = true;
        t.add(cone);
      }
    }
    t.position.set(x, 0, z);
    t.rotation.y = rnd() * 6;
    t.scale.setScalar(0.8 + rnd() * 0.7);
    trunk.castShadow = true;
    scene.add(t);
  }
  // Rocks
  for (let i = 0; i < 30; i++) {
    const x = (rnd() - 0.5) * 70, z = (rnd() - 0.5) * 70;
    if (!okSpot(x, z)) continue;
    const r = new THREE.Mesh(new THREE.DodecahedronGeometry(0.3 + rnd() * 0.7, 0), rockMat);
    r.position.set(x, 0.1, z);
    r.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
    r.scale.y = 0.6;
    r.castShadow = true;
    scene.add(r);
  }
  // Distant mountains
  const mtnMats = [mat(0x9fc0a8), mat(0xb3cdbf), mat(0x8fb39a)];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rnd() * 0.2;
    const r = 75 + rnd() * 15;
    const h = 12 + rnd() * 18;
    const m = new THREE.Mesh(new THREE.ConeGeometry(10 + rnd() * 10, h, 5 + ((rnd() * 3) | 0)), mtnMats[i % 3]);
    m.position.set(Math.cos(a) * r, h / 2 - 1, Math.sin(a) * r);
    m.rotation.y = rnd() * 6;
    scene.add(m);
    if (h > 22) {
      const cap = new THREE.Mesh(new THREE.ConeGeometry((10 + 5) * 0.32, h * 0.3, 5), mat(0xfdfcf7));
      cap.position.set(m.position.x, h - 1 - h * 0.15, m.position.z);
      scene.add(cap);
    }
  }
  // Clouds
  const cloudMat = mat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.25 });
  const clouds = [];
  for (let i = 0; i < 9; i++) {
    const c = new THREE.Group();
    const n = 3 + ((rnd() * 3) | 0);
    for (let k = 0; k < n; k++) {
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(1.5 + rnd() * 1.4, 0), cloudMat);
      b.position.set(k * 1.8 - n, rnd() * 0.8, rnd() * 1.2);
      c.add(b);
    }
    c.position.set((rnd() - 0.5) * 140, 22 + rnd() * 12, -30 - rnd() * 50 + (rnd() < 0.3 ? 80 : 0));
    c.userData.speed = 0.4 + rnd() * 0.6;
    scene.add(c);
    clouds.push(c);
  }
  // Benches either side of the court
  const benchMat = mat(0xc9874f);
  for (const sx of [-1]) { // only the far side: the 2P camera sits on +x
    const bench = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 3), benchMat);
    bench.position.set(sx * 10, 0.25, 0); // outside the widest court (tennis)
    bench.castShadow = true;
    scene.add(bench);
  }
  return clouds;
}

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
