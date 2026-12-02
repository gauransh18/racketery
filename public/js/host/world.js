// Scene, low-poly park environment, court, net, camera rig, effects.
import * as THREE from 'three';
import { COURT } from '/shared/physics.js';
import { mat } from './models.js';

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
  buildCourt(scene);
  buildNet(scene);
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
  const rig = { mode: 'lobby', pos: new THREE.Vector3(0, 7, 16), look: new THREE.Vector3(0, 1, 0), trauma: 0, shakeT: 0, orbit: 0, shakeScale: 1, bobT: 0 };

  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  function updateCamera(dt, focus) {
    const tp = new THREE.Vector3(), tl = new THREE.Vector3();
    if (rig.mode === 'lobby') {
      rig.orbit += dt * 0.08;
      tp.set(Math.sin(rig.orbit) * 15, 6.5, Math.cos(rig.orbit) * 15);
      tl.set(0, 1, 0);
    } else if (rig.mode === '1p') {
      // Behind and above player 1, nudged toward the action.
      // Behind "me" (either end of the court online): z sign flips with side.
      const sd = focus.side;
      tp.set(focus.me.x * 0.35, 4.3, focus.me.z + sd * 7.2);
      tl.set(focus.shuttle.x * 0.25, 0.9, sd * (Math.min(sd * focus.shuttle.z, 2) - 2.5));
    } else if (rig.mode === 'fp') {
      // Eyes of player 1. Head follows the shuttle part-way, never turns to look behind.
      const sd = focus.side;
      rig.bobT += focus.me.moving ? dt * 14 : 0;
      const bob = focus.me.moving ? Math.abs(Math.sin(rig.bobT)) * 0.035 : 0;
      tp.set(focus.me.x, 1.62 + bob, focus.me.z + sd * 0.1);
      const ahead = new THREE.Vector3(focus.me.x * 0.5, 1.2, focus.me.z - sd * 9);
      const sh = new THREE.Vector3(focus.shuttle.x, Math.min(focus.shuttle.y, 7), sd * Math.min(sd * focus.shuttle.z, sd * focus.me.z - 0.6));
      tl.copy(ahead).lerp(sh, focus.shuttleLive ? 0.55 : 0);
    } else {
      // Broadcast side view for two players.
      tp.set(13.5, 7.2, focus.shuttle.z * 0.15);
      tl.set(0, 0.6, focus.shuttle.z * 0.2);
    }
    const fov = rig.mode === 'fp' ? 72 : 50;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    // First person: body stays glued to the head, gaze eases so it isn't nauseating.
    const kPos = 1 - Math.exp(-dt * (rig.mode === 'lobby' ? 1.5 : rig.mode === 'fp' ? 14 : 3));
    const kLook = 1 - Math.exp(-dt * (rig.mode === 'lobby' ? 1.5 : rig.mode === 'fp' ? 5 : 3));
    if (rig.mode === 'fp' && rig.pos.distanceTo(tp) > 4) rig.pos.copy(tp); // snap on entering first person
    rig.pos.lerp(tp, kPos);
    rig.look.lerp(tl, kLook);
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
    const s = 1 + p[1] * 0.25;
    blob.scale.setScalar(s);
    blob.material.opacity = Math.max(0.08, 0.38 - p[1] * 0.05);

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
    ring.scale.setScalar(1 + ringT * 0.8);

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

  function landMark(x, z, isIn) {
    ring.position.x = x; ring.position.z = z;
    ring.material.color.set(isIn ? 0x7dffa8 : 0xff5a4a);
    ringT = 0;
  }

  return {
    renderer, scene, camera, rig,
    render: () => renderer.render(scene, camera),
    updateCamera, updateShuttleFx, puff, landMark,
    shake: (amount) => { rig.trauma = Math.min(1, rig.trauma + amount); },
  };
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

  // Court apron pad
  const pad = new THREE.Mesh(new THREE.BoxGeometry(COURT.halfWidthDoubles * 2 + 3.2, 0.06, COURT.halfLen * 2 + 4), mat(0x2f7a57));
  pad.position.y = -0.035;
  pad.receiveShadow = true;
  scene.add(pad);
}

function buildCourt(scene) {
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

function buildScenery(scene) {
  const rnd = mulberry(11);
  const trunkMat = mat(0x7a5236);
  const leafMats = [mat(0x4f9a5a), mat(0x3d8a5f), mat(0x6bb35e), mat(0x2f7a57)];
  const blossom = mat(0xf7a6b4);
  const rockMat = mat(0xb9b2a6);

  const okSpot = (x, z) => Math.abs(x) > 9 || Math.abs(z) > 12;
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
    bench.position.set(sx * 5.4, 0.25, 0);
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
