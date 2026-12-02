// Minimal quaternion helpers, [x, y, z, w]. No dependencies (runs in browser and Node).
const DEG = Math.PI / 180;

// W3C DeviceOrientation (Z-X'-Y'' intrinsic) to quaternion, device frame -> earth frame.
export function fromDeviceOrientation(alpha, beta, gamma, screenAngle = 0) {
  const x = (beta || 0) * DEG / 2, y = (gamma || 0) * DEG / 2, z = (alpha || 0) * DEG / 2;
  const cX = Math.cos(x), cY = Math.cos(y), cZ = Math.cos(z);
  const sX = Math.sin(x), sY = Math.sin(y), sZ = Math.sin(z);
  const q = [
    sX * cY * cZ - cX * sY * sZ,
    cX * sY * cZ + sX * cY * sZ,
    cX * cY * sZ + sX * sY * cZ,
    cX * cY * cZ - sX * sY * sZ,
  ];
  if (!screenAngle) return q;
  // Undo screen rotation so the frame stays tied to the physical device.
  const h = -screenAngle * DEG / 2;
  return mul(q, [0, 0, Math.sin(h), Math.cos(h)]);
}

export function mul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function conj(q) { return [-q[0], -q[1], -q[2], q[3]]; }

export function normalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

// Rotate vector v by quaternion q.
export function rotate(q, v) {
  const p = mul(mul(q, [v[0], v[1], v[2], 0]), conj(q));
  return [p[0], p[1], p[2]];
}

export const IDENTITY = [0, 0, 0, 1];

// Quaternion from a 3x3 rotation matrix given as rows.
export function fromMatrix(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const tr = a + e + i;
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (h - f) / s; y = (c - g) / s; z = (d - b) / s; }
  else if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; w = (h - f) / s; x = s / 4; y = (b + d) / s; z = (c + g) / s; }
  else if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; w = (c - g) / s; x = (b + d) / s; y = s / 4; z = (f + h) / s; }
  else { const s = Math.sqrt(1 + i - a - e) * 2; w = (d - b) / s; x = (c + g) / s; y = (f + h) / s; z = s / 4; }
  return normalize([x, y, z, w]);
}

// Which horizontal direction the player faces, from the phone held "like a racket, screen toward
// you": the back of the phone points at the screen. Falls back to the phone's top if it's flat.
// q: device -> earth (x east, y north, z up). Returns unit [fx, fy] in earth's horizontal plane.
export function facingFrom(q) {
  let v = rotate(q, [0, 0, -1]);
  if (Math.hypot(v[0], v[1]) < 0.35) v = rotate(q, [0, 1, 0]);
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
}

// Earth -> game frame for a player facing f: game x = player's right, y = up (true gravity),
// z = toward the player (so -z points at the net / screen).
export function gameFrame(f) {
  const [fx, fy] = f;
  return fromMatrix([[fy, -fx, 0], [0, 0, 1], [-fx, -fy, 0]]);
}
