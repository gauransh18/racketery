// Low-poly models built from primitives: players, rackets, shuttlecock.
import * as THREE from 'three';

export const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0, ...opts });

// Camera fov is vertical, so a tall narrow view (a phone in portrait) crops the court's sides.
// Below FIT_ASPECT, widen the vertical fov so the view is as wide as it would be at that aspect,
// capped to keep the distortion sane. Landscape screens and split halves on a 16:10 or 16:9
// screen (aspect >= 0.75) are unchanged.
const FIT_ASPECT = 0.75, FIT_MAX = 90;
export function fitFov(fov, aspect) {
  if (!(aspect > 0) || aspect >= FIT_ASPECT) return fov;
  const wide = (Math.atan((Math.tan((fov * Math.PI) / 360) * FIT_ASPECT) / aspect) * 360) / Math.PI;
  return Math.min(FIT_MAX, Math.max(fov, wide));
}

function mesh(geo, material, { cast = true, receive = false } = {}) {
  const m = new THREE.Mesh(geo, material);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

// Racket: local +y runs up the handle to the head; head face normal is local z.
export function makeRacket(frameColor) {
  const g = new THREE.Group();
  const grip = mesh(new THREE.CylinderGeometry(0.02, 0.018, 0.2, 6), mat(0x2b2b45));
  grip.position.y = 0.1;
  const shaft = mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.24, 5), mat(0xdedede, { metalness: 0.4, roughness: 0.4 }));
  shaft.position.y = 0.32;
  const head = new THREE.Group();
  head.position.y = 0.55;
  const rim = mesh(new THREE.TorusGeometry(0.1, 0.012, 5, 14), mat(frameColor));
  rim.scale.set(0.82, 1.08, 1);
  const strings = new THREE.Mesh(
    new THREE.CircleGeometry(0.098, 14),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
  );
  strings.scale.set(0.82, 1.08, 1);
  head.add(rim, strings);
  g.add(grip, shaft, head);
  g.userData.head = head;
  g.userData.gripY = 0.1; g.userData.headY = 0.55;
  return g;
}

// Generic strung racket (tennis, squash): grip length gl, throat/shaft sl, oval head rx x ry.
export function makeStrung(frameColor, { gl, gr, sl, rx, ry, tube }) {
  const g = new THREE.Group();
  const grip = mesh(new THREE.CylinderGeometry(gr, gr * 0.9, gl, 8), mat(0x2b2b45));
  grip.position.y = gl / 2;
  const shaft = mesh(new THREE.CylinderGeometry(tube * 0.9, tube * 0.9, sl, 6), mat(frameColor));
  shaft.position.y = gl + sl / 2;
  const head = new THREE.Group();
  head.position.y = gl + sl + ry;
  const rim = mesh(new THREE.TorusGeometry(1, tube / Math.min(rx, ry), 6, 18), mat(frameColor));
  rim.scale.set(rx, ry, 1);
  const strings = new THREE.Mesh(new THREE.CircleGeometry(1, 18),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
  strings.scale.set(rx * 0.95, ry * 0.95, 1);
  head.add(rim, strings);
  g.add(grip, shaft, head);
  g.userData.gripY = gl / 2; g.userData.headY = gl + sl + ry;
  return g;
}

// Pickleball paddle: solid face on a short handle.
export function makePicklePaddle(color) {
  const g = new THREE.Group();
  const handle = mesh(new THREE.BoxGeometry(0.034, 0.13, 0.028), mat(0x2b2b45));
  handle.position.y = 0.065;
  const face = mesh(new THREE.BoxGeometry(0.19, 0.25, 0.014), mat(color));
  face.position.y = 0.13 + 0.125;
  const edge = mesh(new THREE.BoxGeometry(0.2, 0.26, 0.008), mat(0x1b1b2f));
  edge.position.y = face.position.y;
  g.add(handle, face, edge);
  g.userData.gripY = 0.065; g.userData.headY = 0.255;
  return g;
}

// Chunky low-poly athlete. Origin at feet, faces local -z.
export function makePlayer(shirt, { hair = 0x3a2618, skin = 0xe8b48a, shorts = 0x2b2b45 } = {}) {
  const root = new THREE.Group();
  const body = new THREE.Group(); // bobs while running
  root.add(body);

  const legGeo = new THREE.CylinderGeometry(0.085, 0.07, 0.8, 5);
  legGeo.translate(0, -0.4, 0);
  const legMat = mat(skin);
  const legs = [-1, 1].map((s) => {
    const hip = new THREE.Group();
    hip.position.set(s * 0.12, 0.85, 0);
    const leg = mesh(legGeo, legMat);
    const shoe = mesh(new THREE.BoxGeometry(0.14, 0.09, 0.26), mat(0xf4f1e8));
    shoe.position.set(0, -0.8, -0.04);
    const short = mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.25, 5), mat(shorts));
    short.position.y = -0.1;
    hip.add(leg, shoe, short);
    body.add(hip);
    return hip;
  });

  const torso = mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.62, 6), mat(shirt));
  torso.position.y = 1.18;
  const head = mesh(new THREE.IcosahedronGeometry(0.17, 0), mat(skin));
  head.position.y = 1.68;
  const hairCap = mesh(new THREE.IcosahedronGeometry(0.175, 0), mat(hair));
  hairCap.position.set(0, 1.72, 0.03);
  hairCap.scale.set(1, 0.75, 1);
  const neck = mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.12, 5), mat(skin));
  neck.position.y = 1.52;
  body.add(torso, head, hairCap, neck);

  // Off arm hangs; racket arm is a pivot at the shoulder that the racket orientation drives.
  const armGeo = new THREE.CylinderGeometry(0.05, 0.045, 0.5, 5);
  const offArm = new THREE.Group();
  offArm.position.set(-0.27, 1.42, 0);
  const offMesh = mesh(armGeo, mat(skin));
  offMesh.position.y = -0.25;
  offArm.add(offMesh);
  offArm.rotation.z = -0.25;
  body.add(offArm);

  const shoulder = new THREE.Group();
  shoulder.position.set(0.27, 1.42, 0);
  const armPivot = new THREE.Group(); // rotated by racket quaternion
  shoulder.add(armPivot);
  const upper = mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.46, 5), mat(skin));
  upper.rotation.x = Math.PI / 2;
  upper.position.z = -0.23;
  const sleeve = mesh(new THREE.CylinderGeometry(0.075, 0.07, 0.14, 6), mat(shirt));
  sleeve.rotation.x = Math.PI / 2;
  sleeve.position.z = -0.05;
  const hand = new THREE.Group();
  hand.position.z = -0.46;
  armPivot.add(upper, sleeve, hand);
  body.add(shoulder);

  const racket = makeRacket(shirt);
  racket.position.y = -0.06;
  hand.add(racket);
  // No people: just a floating racket (or paddle) that IS the phone. The rig sits at the grip;
  // the racket turns about a virtual wrist just behind the grip so swings arc naturally.
  // (The body above is kept only for reference poses; it's never shown.)
  const paddleRig = new THREE.Group();
  const wrist = new THREE.Group();          // rotated by the phone's orientation
  wrist.position.set(0, -0.03, 0.12);
  // One racket per sport; setEquipment shows the right one. Each model records where its grip
  // middle and head centre are (gripY/headY); placing it puts the grip on the rig origin, and
  // `headInWrist` is the head centre's height above the wrist pivot (used to meet the ball).
  // Scales > 1 draw it larger than life so it reads on a TV without a body around it.
  const rackets = {
    badminton: [makeRacket(shirt), 1.4],
    tabletennis: [makePaddle(shirt), 1],
    tennis: [makeStrung(shirt, { gl: 0.19, gr: 0.018, sl: 0.1, rx: 0.13, ry: 0.16, tube: 0.014 }), 1.25],
    pickleball: [makePicklePaddle(shirt), 1.3],
    squash: [makeStrung(shirt, { gl: 0.18, gr: 0.015, sl: 0.18, rx: 0.095, ry: 0.12, tube: 0.009 }), 1.3],
  };
  for (const [sport, [model, sc]] of Object.entries(rackets)) {
    model.scale.setScalar(sc);
    model.position.set(0, 0.03 - model.userData.gripY * sc, -0.12);
    model.userData.headInWrist = model.position.y + model.userData.headY * sc;
    model.userData.sport = sport;
    wrist.add(model);
    rackets[sport] = model;
  }
  const paddle = rackets.tabletennis, floatRacket = rackets.badminton;
  paddleRig.add(wrist);
  root.add(paddleRig);
  body.visible = false;

  root.userData = { body, legs, offArm, shoulder, armPivot, racket, paddle, floatRacket, rackets, paddleRig, wrist, torso };
  return root;
}

// First person: hide everything but the racket arm so it reads like a viewmodel.
export function setFirstPerson(player, on) {
  const { body, shoulder } = player.userData;
  for (const child of body.children) if (child !== shoulder) child.visible = !on;
  // Viewmodel placement: lower and further forward than the real shoulder, so the
  // racket head sits upper-right of the view instead of filling the screen.
  const side = Math.sign(shoulder.position.x) || 1;
  if (on) shoulder.position.set(0.3 * side, 1.22, -0.18);
  else shoulder.position.set(0.27 * side, 1.42, 0);
}

// Table tennis paddle: same axes as the racket (handle along +y, face normal along z).
export function makePaddle(rubberColor) {
  const g = new THREE.Group();
  const handle = mesh(new THREE.BoxGeometry(0.03, 0.1, 0.024), mat(0xc9874f));
  handle.position.y = 0.05;
  const blade = mesh(new THREE.CylinderGeometry(0.077, 0.077, 0.012, 18), mat(0xc9874f));
  blade.rotation.x = Math.PI / 2;
  blade.scale.set(1, 1, 1.08);
  blade.position.y = 0.17;
  // Red rubber on one face, black on the other (like a real bat).
  const front = mesh(new THREE.CylinderGeometry(0.073, 0.073, 0.004, 14), mat(rubberColor === 0x3fb6ff ? 0x2b2b45 : 0xd8343a));
  front.rotation.x = Math.PI / 2; front.position.set(0, 0.17, 0.008);
  const back = mesh(new THREE.CylinderGeometry(0.073, 0.073, 0.004, 14), mat(0x1b1b1f));
  back.rotation.x = Math.PI / 2; back.position.set(0, 0.17, -0.008);
  g.add(handle, blade, front, back);
  g.userData.gripY = 0.05; g.userData.headY = 0.17;
  return g;
}

// Both sports: no body, only the floating racket for that sport.
export function setEquipment(player, sport) {
  const { body, rackets } = player.userData;
  body.visible = false;
  for (const [s, m] of Object.entries(rackets)) m.visible = s === sport;
}
// Head centre above the wrist pivot for this sport's racket (where it should meet the ball).
export const headInWrist = (player, sport) => (player.userData.rackets[sport] || player.userData.rackets.badminton).userData.headInWrist;

// Balls are drawn a bit larger than life so they read on a TV.
export function makeBall(color = 0xfff7e8, radius = 0.02 * 1.6, detail = 1) {
  const g = new THREE.Group();
  g.add(mesh(new THREE.IcosahedronGeometry(radius, detail), mat(color, { roughness: 0.55 })));
  return g;
}

// Mirror the racket arm for left-handers.
export function setHand(player, hand) {
  const { shoulder, offArm } = player.userData;
  const s = hand === 'L' ? -1 : 1;
  shoulder.position.x = 0.27 * s;
  offArm.position.x = -0.27 * s;
  offArm.rotation.z = -0.25 * s;
}

// Shuttlecock: cork leads along local -y (we point it along velocity).
export function makeShuttle() {
  const g = new THREE.Group();
  const s = 1.9; // scaled up for readability on a TV
  const cork = mesh(new THREE.SphereGeometry(0.0125 * s, 7, 4, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat(0xfff1d6));
  cork.position.y = 0;
  const band = mesh(new THREE.CylinderGeometry(0.0128 * s, 0.0128 * s, 0.008 * s, 8), mat(0xff3b6b));
  band.position.y = 0.004 * s;
  const skirt = mesh(
    new THREE.CylinderGeometry(0.034 * s, 0.013 * s, 0.065 * s, 10, 1, true),
    mat(0xffffff, { side: THREE.DoubleSide, transparent: true, opacity: 0.95 }),
  );
  skirt.position.y = 0.04 * s;
  g.add(cork, band, skirt); // lower hemisphere = cork at local -y, skirt flares toward +y
  return g;
}
