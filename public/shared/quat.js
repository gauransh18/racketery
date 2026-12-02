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
