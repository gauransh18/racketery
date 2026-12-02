// Low-poly models built from primitives: players, rackets, shuttlecock.
import * as THREE from 'three';

export const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0, ...opts });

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

  root.userData = { body, legs, offArm, shoulder, armPivot, racket, torso };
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
