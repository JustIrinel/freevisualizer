// Pan / tilt motors: a moving head does not jump to its DMX position, it accelerates,
// travels at its top speed and brakes (trapezoidal profile), like the real stepper motors.
// Pure module (no Three.js) so it can be unit-tested in Node.

/** Default motor timing per look: seconds for the full pan / tilt range at full speed. */
const DEFAULTS = {
  beam: { pan: 2.2, tilt: 1.3 },
  spot: { pan: 3, tilt: 1.8 },
  wash: { pan: 3, tilt: 1.8 },
  intimidator: { pan: 2.6, tilt: 1.5 },
  beye: { pan: 3, tilt: 1.8 },
};

/**
 * Motor limits of a profile: { pan: { vmax, accel }, tilt: { vmax, accel } } in °/s and °/s².
 * profile.motion = { pan: s, tilt: s, accel?: s to reach top speed }.
 */
export function motorLimits(profile) {
  const d = DEFAULTS[profile && profile.style] || DEFAULTS.spot;
  const m = (profile && profile.motion) || {};
  const axis = (range, time) => {
    const T = Math.max(0.2, Number(time) || 1);
    // Time to reach top speed: about a quarter of a second, less for very fast motors.
    const ta = Math.min(Number(m.accel) || 0.28, T / 3);
    // A full-range move = accelerate, cruise, brake: T = range / vmax + ta.
    const vmax = range / (T - ta);
    return { vmax, accel: vmax / ta };
  };
  return {
    pan: axis((profile && profile.panRange) || 540, m.pan ?? d.pan),
    tilt: axis((profile && profile.tiltRange) || 270, m.tilt ?? d.tilt),
  };
}

export function createAxis(pos = 0) {
  return { pos, vel: 0, init: false };
}

/**
 * Moves one axis towards target (degrees) for dt seconds.
 * speed = share of the top speed from the P/T speed channel (1 = fastest).
 */
export function stepAxis(axis, target, limits, dt, speed = 1) {
  if (!axis.init) { axis.pos = target; axis.vel = 0; axis.init = true; return axis.pos; }
  if (!(dt > 0)) return axis.pos;
  const k = Math.max(0.01, Math.min(1, speed));
  const vmax = limits.vmax * k;
  // Slow vector speeds also accelerate more gently.
  const accel = limits.accel * Math.sqrt(k);
  // Small sub-steps keep the braking exact even at 20 fps.
  const steps = Math.max(1, Math.ceil(dt / 0.01));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const d = target - axis.pos;
    if (Math.abs(d) < 1e-6 && Math.abs(axis.vel) <= accel * h) { axis.pos = target; axis.vel = 0; continue; }
    // Fastest speed that still lets the motor stop at the target (one step of lag included).
    const brake = Math.sqrt(2 * accel * Math.max(0, Math.abs(d) - Math.abs(axis.vel) * h));
    const want = Math.sign(d) * Math.min(vmax, brake);
    const dv = want - axis.vel;
    const maxDv = accel * h;
    axis.vel += Math.abs(dv) <= maxDv ? dv : Math.sign(dv) * maxDv;
    const next = axis.pos + axis.vel * h;
    // Reaching the target within this step: settle on it.
    if ((d > 0 && next >= target) || (d < 0 && next <= target)) { axis.pos = target; axis.vel = 0; continue; }
    axis.pos = next;
  }
  return axis.pos;
}

/** Time (s) a move of `distance` degrees takes with these limits (for tests / UI hints). */
export function moveTime(distance, limits, speed = 1) {
  const k = Math.max(0.01, Math.min(1, speed));
  const vmax = limits.vmax * k; const accel = limits.accel * Math.sqrt(k);
  const d = Math.abs(distance);
  const dAcc = (vmax * vmax) / accel; // accelerate + brake distance at top speed
  if (d <= dAcc) return 2 * Math.sqrt(d / accel);
  return 2 * (vmax / accel) + (d - dAcc) / vmax;
}
