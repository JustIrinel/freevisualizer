// Photometry: data-sheet values → candela, zoom, radial profile, haze scattering,
// and the calibration that keeps existing projects about as bright as before.
import test from 'node:test';
import assert from 'node:assert/strict';

const P = await import('../public/js/photometry.js');

const close = (a, b, rel = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel + 1e-12, `${msg} ${a} ≠ ${b}`);

test('lux at 2 m and lumens → candela', () => {
  assert.equal(P.candelaFromLux2m(5970), 23880); // Intimidator Spot LED 250
  // 1000 lm in a 60° cone: Ω = 2π(1 − cos 30°) = 0.8418 sr
  close(P.solidAngle(60), 2 * Math.PI * (1 - Math.cos(Math.PI / 6)));
  close(P.candelaFromLumens(1000, 60), 1000 / 0.841787, 1e-5);
  close(P.lumensFromCandela(P.candelaFromLumens(500, 17), 17), 500);
});

test('angle ranges: numbers, [min, max] and junk', () => {
  assert.deepEqual(P.angleRange(9), [9, 9]);
  assert.deepEqual(P.angleRange([24, 4]), [4, 24]);
  assert.deepEqual(P.angleRange([9]), [9, 9]);
  assert.equal(P.angleRange(undefined), null);
  assert.deepEqual(P.angleRange('x', [25, 25]), [25, 25]);
});

test('fixture photometry: lux, lumens or the per-model fallback', () => {
  const spot = P.fixturePhotometry({ beamAngle: [17, 17], lux2m: 5970 });
  assert.equal(spot.source, 'lux');
  close(P.candelaAt(spot, 17), 23880, 1e-9, 'narrowest zoom = data sheet');
  const beam = P.fixturePhotometry({ beamAngle: [4, 4], fieldAngle: [9, 9], lumens: 2000 });
  assert.equal(beam.source, 'lumens');
  assert.deepEqual(beam.field, [9, 9]);
  close(P.candelaAt(beam, 4), 2000 / P.solidAngle(4));
  const none = P.fixturePhotometry({ beamAngle: [25, 25] });
  assert.equal(none.source, 'default');
  assert.equal(none.field, null);
});

test('zoom keeps the flux: wider beam → fewer candela', () => {
  const zoom = P.fixturePhotometry({ beamAngle: [4, 24], lux2m: 40000 });
  const narrow = P.candelaAt(zoom, 4);
  const wide = P.candelaAt(zoom, 24);
  close(narrow, 160000);
  assert.ok(wide < narrow / 20, `${wide} vs ${narrow}`);
  close(wide * P.solidAngle(24), narrow * P.solidAngle(4), 1e-9, 'same lumens');
});

test('fallback keeps the old per-model brightness at the reference distance', () => {
  // Old: intensity · power · 6 with decay 1.4. New: candela · exposure with decay 2.
  for (const power of [22, 30, 45, 120, 130, 170]) {
    const photo = P.fixturePhotometry({ beamAngle: [25, 25] });
    const cd = P.candelaAt(photo, 25, power);
    const oldAt5 = power * 6 / P.REF_DISTANCE ** 1.4;
    const newAt5 = P.lightIntensity(cd, 1, 1) / P.REF_DISTANCE ** 2;
    close(newAt5, oldAt5, 1e-9, `power ${power}`);
  }
  // Fixed-zoom fixtures: unchanged whatever the angle; the user multiplier still works.
  const photo = P.fixturePhotometry({ beamAngle: [14, 14] });
  close(P.lightIntensity(P.candelaAt(photo, 14, 170), 0.5, 2), P.lightIntensity(P.candelaAt(photo, 14, 170), 1, 1));
  // The real reference fixture lands on the old "spot, power 170".
  const ref = P.fixturePhotometry({ beamAngle: [17, 17], lux2m: 5970 });
  close(P.candelaAt(ref, 17), P.candelaAt(P.fixturePhotometry({ beamAngle: [17, 17] }), 17, 170));
  // A strobe's old point light (1500, decay 1.6) maps the same way.
  close(P.lightIntensity(P.legacyPointCandela(1500, 1.6), 1) / 25, 1500 / 5 ** 1.6);
});

test('radial profile: 50 % at the beam angle, 10 % at the field angle', () => {
  const bt = Math.tan(17 / 2 * Math.PI / 180);
  const ft = Math.tan(17 * 1.6 / 2 * Math.PI / 180);
  const n = P.profileExponent(bt, ft);
  close(P.profileValue(0, bt, n), 1);
  close(P.profileValue(bt, bt, n), 0.5);
  close(P.profileValue(ft, bt, n), 0.1, 1e-9);
  close(P.profileValue(P.coverTan(bt, n), bt, n), 0.01, 1e-9);
  close(P.profileValue(P.coverTan(bt, n, 0.04), bt, n), 0.04, 1e-9);
  // Width: numeric integral of the profile.
  let sum = 0;
  const du = bt / 2000;
  for (let u = -bt * 6; u <= bt * 6; u += du) sum += P.profileValue(u, bt, n) * du;
  close(P.profileWidth(bt, n), sum, 1e-3);
  // A soft (wide field) beam has a smaller exponent than a hard one.
  assert.ok(P.profileExponent(1, 2.25) < P.profileExponent(1, 1.6));
});

test('beam shape: field from the data sheet follows the zoom; frost widens and softens', () => {
  const zoom = P.fixturePhotometry({ beamAngle: [4, 24], fieldAngle: [6, 30] });
  assert.deepEqual(P.beamShape(zoom, 4), { beam: 4, field: 6 });
  close(P.beamShape(zoom, 14).field, 18);
  assert.deepEqual(P.beamShape(null, 10), { beam: 10, field: 16 });
  const frosted = P.beamShape(null, 10, 1);
  assert.ok(frosted.beam > 10 && frosted.field / frosted.beam > 1.6, JSON.stringify(frosted));
});

test('beam level: physics replaces 9/angle but keeps the old look', () => {
  // Fixed angle, no photometry: exactly the old curve × model factor.
  for (const a of [3, 14, 25, 40, 60]) {
    const photo = P.fixturePhotometry({ beamAngle: [a, a] });
    const s = P.beamShape(photo, a);
    close(P.beamLevel(photo, s.beam, s.field, { factor: 0.8 }), P.legacyBeamGain(a) * 0.8, 1e-9, `${a}°`);
  }
  // Intimidator Spot LED 250 data: the same as the old spot.
  const ref = P.fixturePhotometry({ beamAngle: [17, 17], lux2m: 5970 });
  const s = P.beamShape(ref, 17);
  close(P.beamLevel(ref, s.beam, s.field), P.legacyBeamGain(17), 1e-9);
  // Same flux zoomed: level ∝ I · width ∝ 1/angle, like the old 9/angle rule.
  const zoom = P.fixturePhotometry({ beamAngle: [8, 32], lux2m: 20000 });
  const at = (a) => { const sh = P.beamShape(zoom, a); return P.beamLevel(zoom, sh.beam, sh.field); };
  close(at(8) / at(32), 32 / 8, 0.08);
  // A pixel of a bar carries its share of the fixture's light.
  const bar = P.fixturePhotometry({ beamAngle: [25, 25], lumens: 3000 });
  const bs = P.beamShape(bar, 25);
  close(P.beamLevel(bar, bs.beam, bs.field, { share: 1 / 8 }) * 8, P.beamLevel(bar, bs.beam, bs.field));
});

test('Henyey–Greenstein phase: forward scattering', () => {
  // Normalised over the sphere: ∫ p dΩ = 1.
  let sum = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const c = -1 + (2 * (i + 0.5)) / N;
    sum += P.henyeyGreenstein(c, 0.55) * 2 * Math.PI * (2 / N);
  }
  close(sum, 1, 1e-3);
  close(P.henyeyGreenstein(0.3, 0), 1 / (4 * Math.PI));
  assert.equal(P.phaseRelative(0), 1);
  assert.ok(P.phaseRelative(1) > 10, 'looking into the fixture is much brighter');
  assert.ok(P.phaseRelative(-1) < 0.5, 'from behind it is dimmer');
});

test('Beer–Lambert extinction grows with the density', () => {
  assert.equal(P.transmittance(10, 0), 1);
  assert.ok(P.transmittance(10, 0.7) < P.transmittance(10, 0.3));
  close(P.transmittance(20, 0.5), P.transmittance(10, 0.5) ** 2);
});

test('SpotLight cone: 50 % at the beam edge with the default penumbra', () => {
  const half = 17 / 2;
  const outer = P.spotCone(17) * 180 / Math.PI;
  const inner = outer * (1 - 0.45);
  close((outer + inner) / 2, half, 1e-9);
  assert.equal(P.spotCone(400) * 180 / Math.PI, 80);
});
