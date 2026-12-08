// Photometry of fixtures: lux / lumens from the data sheet → candela, beam and
// field angles, and how bright the light and its beam in the haze are drawn.
// Pure functions (no WebGL), so they are unit-tested in Node.
//
// Units: angles in degrees (full cone angle, like data sheets), intensity in
// candela (cd), flux in lumens (lm), distances in metres.

const D2R = Math.PI / 180;
const LN2 = Math.LN2;
const LN10 = Math.LN10;

/** Solid angle (sr) of a cone with full angle `deg`. */
export function solidAngle(deg) {
  const half = Math.max(0.05, Math.min(179.9, deg)) / 2 * D2R;
  return 2 * Math.PI * (1 - Math.cos(half));
}

/** Illuminance at 2 m on the beam axis → luminous intensity (I = E·d²). */
export function candelaFromLux2m(lux) {
  return lux * 4;
}

/** Luminous flux spread over a cone of `deg` → average intensity: I ≈ Φ / (2π(1 − cos θ/2)). */
export function candelaFromLumens(lm, deg) {
  return lm / solidAngle(deg);
}

/** Inverse of candelaFromLumens: the flux of a beam of `cd` over `deg`. */
export function lumensFromCandela(cd, deg) {
  return cd * solidAngle(deg);
}

/** [min, max] from a number, a [min, max] array or nothing (→ fallback). */
export function angleRange(v, fallback = null) {
  if (Array.isArray(v) && v.length) {
    const a = Number(v[0]);
    const b = Number(v.length > 1 ? v[1] : v[0]);
    if (a > 0 && b > 0) return [Math.min(a, b), Math.max(a, b)];
  } else if (Number(v) > 0) {
    return [Number(v), Number(v)];
  }
  return fallback;
}

/** Full angle (deg) of the cone whose solid angle is `sr`. */
function angleOfSolid(sr) {
  return 2 * Math.acos(Math.max(-1, Math.min(1, 1 - sr / (2 * Math.PI)))) / D2R;
}

// ------------------------------------------------------------------ calibration
// Everything is anchored on one real fixture so the picture keeps the brightness
// it had with the hand-tuned numbers: a Chauvet Intimidator Spot LED 250
// (17°, 5970 lux at 2 m) looks exactly as the old "spot, power 170" did.
export const REF_FIXTURE = { beamAngle: 17, lux2m: 5970, power: 170 };
const REF_CD = candelaFromLux2m(REF_FIXTURE.lux2m);
/** Distance (m) at which the old light model (decay 1.4) and the physical one (decay 2) agree. */
export const REF_DISTANCE = 5;
const OLD_DECAY = 1.4;
/**
 * Global exposure: candela → three.js SpotLight intensity (decay 2). One number
 * for every fixture, chosen so a typical show keeps the overall brightness.
 */
export const LIGHT_EXPOSURE = (REF_FIXTURE.power * 6 / REF_DISTANCE ** OLD_DECAY) / (REF_CD / REF_DISTANCE ** 2);
/** Fallback: the old per-model `power` numbers map to candela with this factor. */
export const CD_PER_POWER = REF_CD / REF_FIXTURE.power;
/** Field angle (10 % of the peak) when the data sheet gives none: beam × 1.6. */
export const DEFAULT_FIELD_RATIO = 1.6;

/** The old, hand-tuned beam opacity: narrow beams look denser (kept as the fallback curve). */
export function legacyBeamGain(angleDeg) {
  return Math.min(3, Math.max(0.3, 9 / Math.max(1, angleDeg)));
}

// ------------------------------------------------------------------ radial profile
// I(u) = I0 · 2^-(u/ub)^n, u = tan of the angle off the axis: 50 % at the beam
// angle, 10 % at the field angle; n follows from the field / beam ratio.

/** Profile exponent for a beam / field pair (tan of the half angles). */
export function profileExponent(beamTan, fieldTan) {
  const ratio = Math.max(1.05, fieldTan / Math.max(1e-6, beamTan));
  // 2^-(r^n) = 0.1  →  r^n = log2(10)
  return Math.max(0.9, Math.min(8, Math.log(LN10 / LN2) / Math.log(ratio)));
}

/** Relative intensity at tan-angle u off the axis. */
export function profileValue(u, beamTan, n) {
  return Math.pow(2, -Math.pow(Math.abs(u) / beamTan, n));
}

/** tan-angle where the profile falls to `level` (default 1 %): the cone that has to be drawn. */
export function coverTan(beamTan, n, level = 0.01) {
  return beamTan * Math.pow(Math.log2(1 / level), 1 / n);
}

/** Lanczos Γ(x) for x > 0. */
function gamma(x) {
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61563921931700, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
}

/**
 * ∫ profile du over a line through the axis (−∞..∞): how wide the beam looks
 * from the side, per metre of distance from the lens.
 */
export function profileWidth(beamTan, n) {
  return 2 * beamTan * gamma(1 + 1 / n) / Math.pow(LN2, 1 / n);
}

/**
 * Beam and field angle (deg) for the current zoom and frost.
 * `photo.field` follows the zoom like `photo.beam`; frost widens and softens.
 */
export function beamShape(photo, beamDeg, frost = 0) {
  const f = Math.max(0, Math.min(1, frost || 0));
  let field = beamDeg * DEFAULT_FIELD_RATIO;
  if (photo && photo.field) {
    const [b0, b1] = photo.beam;
    const z = b1 > b0 ? Math.max(0, Math.min(1, (beamDeg - b0) / (b1 - b0))) : 0;
    field = Math.max(beamDeg * 1.05, photo.field[0] + (photo.field[1] - photo.field[0]) * z);
  }
  const beam = Math.min(170, beamDeg * (1 + f * 0.35));
  field = Math.min(175, Math.max(field * (1 + f * 1.6), beam * 1.05));
  return { beam, field };
}

// ------------------------------------------------------------------ fixtures
/**
 * Photometry of a profile:
 *  - `lux2m` (lux at 2 m, narrowest zoom, open white) and/or `lumens`,
 *  - `fieldAngle` (number or [min, max] like `beamAngle`).
 * Without data → source 'default': the light keeps the old per-model brightness.
 * Returns { source, flux, beam: [min, max], field: [min, max] | null, refAngle }.
 */
export function fixturePhotometry(profile = {}) {
  const beam = angleRange(profile.beamAngle, [25, 25]);
  const field = angleRange(profile.fieldAngle, null);
  const lux = Number(profile.lux2m);
  const lm = Number(profile.lumens);
  let flux = 0;
  let source = 'default';
  if (lux > 0) {
    // Lux are measured at the narrowest zoom: flux = I · Ω(beam).
    flux = lumensFromCandela(candelaFromLux2m(lux), beam[0]);
    source = 'lux';
  } else if (lm > 0) {
    flux = lm;
    source = 'lumens';
  }
  // Fallback reference zoom: the geometric middle of the zoom range (in solid angle),
  // so a zoom fixture without data is as bright as before half way through its range.
  const refAngle = angleOfSolid(Math.sqrt(solidAngle(beam[0]) * solidAngle(beam[1])));
  return { source, flux, beam, field, refAngle };
}

/**
 * Peak intensity (cd) at the current beam angle: the flux stays the same over
 * the zoom, so a wider beam has fewer candela. `power` = the old per-model number.
 */
export function candelaAt(photo, beamDeg, power = 60) {
  if (photo && photo.source !== 'default' && photo.flux > 0) return photo.flux / solidAngle(beamDeg);
  const ref = photo ? photo.refAngle : beamDeg;
  return power * CD_PER_POWER * solidAngle(ref) / solidAngle(beamDeg);
}

/** Candela that give an old light (intensity with `decay`) its brightness at REF_DISTANCE with decay 2. */
export function legacyPointCandela(oldIntensity, decay) {
  return oldIntensity * REF_DISTANCE ** 2 / (REF_DISTANCE ** decay * LIGHT_EXPOSURE);
}

/** SpotLight intensity (three.js, decay 2) for a level 0..1. */
export function lightIntensity(cd, level, userPower = 1) {
  return cd * level * LIGHT_EXPOSURE * userPower;
}

/**
 * SpotLight cone (radians) for a beam angle: with the default penumbra (0.45)
 * three.js' smoothstep falls to 50 % at the beam edge, like a real beam.
 */
export function spotCone(beamDeg, penumbra = 0.45) {
  const half = beamDeg / 2;
  // 50 % of smoothstep(outer, inner) ≈ half way between the two angles.
  const outer = half / (1 - penumbra / 2);
  return Math.max(2, Math.min(80, outer)) * D2R;
}

// Beam brightness in the haze. A beam seen from the side shows the light
// scattered along a chord through the cone: radiance ∝ σ · I · width / r, and
// for the same flux I ∝ 1/Ω — so narrow beams look denser (∝ 1/angle, the curve
// the old 9/angle rule imitated).
const REF_SHAPE = beamShape(null, REF_FIXTURE.beamAngle);
const REF_WIDTH = sideWidth(REF_SHAPE.beam, REF_SHAPE.field);
/** Scale: candela × side width → beam level (old units: 1 = the old beamGain at haze 1). */
export const BEAM_EXPOSURE = legacyBeamGain(REF_FIXTURE.beamAngle) / (REF_CD * REF_WIDTH);

/** Side width (per metre) of a beam with these angles. */
export function sideWidth(beamDeg, fieldDeg) {
  const bt = Math.tan(beamDeg / 2 * D2R);
  const ft = Math.tan(fieldDeg / 2 * D2R);
  return profileWidth(bt, profileExponent(bt, ft));
}

/**
 * Level of a beam (old units, before the haze density): candela-based when the
 * profile has photometry, else the old curve × model factor, scaled over the zoom
 * by physics. `share` = part of the fixture's light in this beam (pixels, prism).
 */
export function beamLevel(photo, beamDeg, fieldDeg, { factor = 1, share = 1 } = {}) {
  const field = fieldDeg || beamDeg * DEFAULT_FIELD_RATIO;
  if (photo && photo.source !== 'default' && photo.flux > 0) {
    return BEAM_EXPOSURE * candelaAt(photo, beamDeg) * sideWidth(beamDeg, field) * share;
  }
  const ref = photo ? photo.refAngle : beamDeg;
  const refShape = beamShape(photo, ref);
  const phys = sideWidth(beamDeg, field) / solidAngle(beamDeg);
  const physRef = sideWidth(refShape.beam, refShape.field) / solidAngle(refShape.beam);
  return legacyBeamGain(ref) * factor * (phys / physRef);
}

// ------------------------------------------------------------------ haze
/** Henyey–Greenstein phase function (1/sr); cosTheta = 1 looks straight into the light. */
export function henyeyGreenstein(cosTheta, g = 0.55) {
  const d = 1 + g * g - 2 * g * cosTheta;
  return (1 - g * g) / (4 * Math.PI * Math.pow(Math.max(1e-6, d), 1.5));
}

/** HG relative to a beam seen from the side (90°): 1 from the side, > 1 towards the fixture. */
export function phaseRelative(cosTheta, g = 0.55) {
  return henyeyGreenstein(cosTheta, g) / henyeyGreenstein(0, g);
}

/** Extinction coefficient (1/m) of the haze for a density 0..1. */
export function extinction(density) {
  return 0.045 * Math.max(0, Math.min(1, density));
}

/** Beer–Lambert transmittance over `metres` of haze. */
export function transmittance(metres, density) {
  return Math.exp(-extinction(density) * Math.max(0, metres));
}
