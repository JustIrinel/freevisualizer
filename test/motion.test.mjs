import test from 'node:test';
import assert from 'node:assert';
import { motorLimits, createAxis, stepAxis, moveTime } from '../public/js/motion.js';

function simulate(limits, from, to, { dt = 1 / 60, speed = 1, max = 60 } = {}) {
  const a = createAxis();
  stepAxis(a, from, limits, dt, speed);
  const trace = [];
  let t = 0;
  while (t < max) {
    t += dt;
    stepAxis(a, to, limits, dt, speed);
    trace.push(a.pos);
    if (a.pos === to && a.vel === 0) return { time: t, trace };
  }
  return { time: Infinity, trace };
}

test('full pan takes the time of the fixture sheet (±5%)', () => {
  const profile = { style: 'spot', panRange: 540, tiltRange: 270, motion: { pan: 2.6, tilt: 1.5 } };
  const L = motorLimits(profile);
  for (const dt of [1 / 60, 1 / 30, 1 / 144]) {
    const pan = simulate(L.pan, -270, 270, { dt }).time;
    assert.ok(Math.abs(pan - 2.6) / 2.6 < 0.05, `pan ${pan} s at dt ${dt}`);
    const tilt = simulate(L.tilt, -135, 135, { dt }).time;
    assert.ok(Math.abs(tilt - 1.5) / 1.5 < 0.05, `tilt ${tilt} s`);
  }
  assert.ok(Math.abs(moveTime(540, L.pan) - 2.6) < 0.05);
});

test('motor accelerates, cruises, brakes and never overshoots', () => {
  const L = motorLimits({ style: 'beam', panRange: 540 }).pan;
  const { trace } = simulate(L, 0, 180);
  for (let i = 1; i < trace.length; i++) assert.ok(trace[i] >= trace[i - 1] - 1e-9 && trace[i] <= 180 + 1e-9);
  // Starts slowly: after 1/60 s it has moved much less than top speed × dt.
  assert.ok(trace[0] < L.vmax / 60 * 0.5);
});

test('P/T speed channel slows the move down', () => {
  const L = motorLimits({ style: 'spot', panRange: 540, motion: { pan: 3 } }).pan;
  const fast = simulate(L, 0, 90).time;
  const slow = simulate(L, 0, 90, { speed: 0.1 }).time;
  assert.ok(slow > fast * 5, `${slow} vs ${fast}`);
});

test('short moves are quick, a new target mid-move is followed smoothly', () => {
  const L = motorLimits({ style: 'spot', panRange: 540, motion: { pan: 3 } }).pan;
  assert.ok(simulate(L, 0, 5).time < 0.4);
  const a = createAxis();
  stepAxis(a, 0, L, 1 / 60);
  for (let i = 0; i < 30; i++) stepAxis(a, 200, L, 1 / 60);
  const v = a.vel;
  stepAxis(a, -50, L, 1 / 60);
  assert.ok(Math.abs(a.vel - v) <= L.accel / 60 + 1e-6, 'no instant reversal');
});
