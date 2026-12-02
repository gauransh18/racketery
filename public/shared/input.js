// Turn a phone's racket orientation into a shot aim. Pure, shared by host and (later) server.
import { rotate } from './quat.js';

const AIM_RANGE = 38 * Math.PI / 180;

// q: racket orientation relative to calibration, in the player's own frame
// (x = player's right, y = up, -z = toward the net). Returns aim in [-1, 1], +1 = player's right.
export function aimFromQuat(q) {
  if (!q) return 0;
  // Back of the phone (device -z) is the racket face pointing at the net when calibrated.
  const n = rotate(q, [0, 0, -1]);
  const horiz = Math.hypot(n[0], n[2]);
  if (horiz < 1e-3) return 0;
  let yaw = Math.atan2(n[0], -n[2]);
  // Backhand: the screen side strikes, so use the opposite face.
  if (Math.abs(yaw) > Math.PI / 2) yaw -= Math.sign(yaw) * Math.PI;
  // When the face points mostly up or down, yaw is unreliable: fade it out.
  const trust = Math.min(1, horiz / 0.5);
  return Math.max(-1, Math.min(1, (yaw / AIM_RANGE) * trust));
}
