// Optics of a "bee eye" head (pure, no Three.js): a hexagonal array of RGBW LEDs fixed on the
// board, and in front of them a plate of hexagonal lenses that turns (lens rotation) and moves
// along the axis (zoom / focus).
//
// What a real one does, and what this reproduces:
//  - each lens projects the image of the LED chip behind it: a square made of four dies
//    (R G / B W), sharp at the narrow end of the zoom ("ochiuri", little squares on the walls);
//  - when the plate turns, a lens is no longer centred on its LED: the beam leaves at the
//    angle of the line from the LED through the lens centre (tan = d / L);
//  - halfway between two lenses an LED shines through both: the beam splits in two copies
//    that turn and separate (kaleidoscope), the pattern repeats every 60°;
//  - the centre LED always sits behind the centre lens: the middle square never moves;
//  - a beam deflected a lot is stretched outwards (off-axis aberration): petals.
//
// Directions are in "tan space" like gobo-layout.js: x along the head's local X, y along its
// local Z (beam axis = local +Y). Lens positions follow THREE's rotation.y of the lens plate.

export const BEYE_OPTICS = {
  pitch: 0.074, // m between two lenses
  focal: 0.085, // m, focal length of one lens (LED at the focus at the narrow end of the zoom)
  // How far the plate moves towards the LEDs at the wide end (LED–lens distance × (1 − k)).
  zoomTravel: 0.45,
  // Collimator (TIR cup) of each LED: how quickly the light falls off towards the next lens.
  sigmaDeg: 15,
  minWeight: 0.05, // images weaker than this are not drawn (faint ghosts in the next-but-one lens)
  stretch: 0.9, // petal: extra length along the deflection per unit of tan
};

export const MAX_IMAGES = 32;

/** Colour of each die of a bead's chip (red, green, blue, white LEDs), in DIE order. */
export const DIE_COLORS = [[1, 0.03, 0.01], [0.05, 1, 0.08], [0.03, 0.08, 1], [1, 0.95, 0.88]];

/**
 * Levels of a bead's four dies scaled so that, blended (wide zoom), the bead's colour has its
 * brightest channel at `intensity`; sharp, each die then shows its own colour up to 4× as bright
 * (the same light in a quarter of the area). Without dies (other profiles): from the colour.
 */
export function scaledDies(pixel) {
  const I = pixel ? pixel.intensity || 0 : 0;
  if (!(I > 0)) return [0, 0, 0, 0];
  let d = pixel.dies;
  if (!d) {
    const c = pixel.color || [1, 1, 1];
    const w = Math.min(c[0], c[1], c[2]);
    d = [c[0] - w, c[1] - w, c[2] - w, w];
  }
  const avg = [0, 0, 0];
  d.forEach((v, k) => { for (let j = 0; j < 3; j++) avg[j] += (DIE_COLORS[k][j] * v) / 4; });
  const m = Math.max(avg[0], avg[1], avg[2]);
  return m > 1e-6 ? d.map((v) => (v * I) / m) : [0, 0, 0, 0];
}
export const MAX_BEADS = 37;

const D2R = Math.PI / 180;
const SECTOR = Math.PI / 3;

/**
 * LED / lens centres for 7, 19 or 37 beads (1, 2 or 3 rings around the centre), in pitches,
 * [[x, z], …]. Rows of a hexagon, numbered left → right, top → bottom (7 beads: the same order
 * as fixtures3d's hex7Layout, i.e. the order of the pixels in the fixture's channels).
 */
export function beadLayout(count = 7) {
  const rings = count >= 37 ? 3 : count >= 19 ? 2 : count >= 7 ? 1 : 0;
  const h = Math.sqrt(3) / 2;
  const out = [];
  for (let row = -rings; row <= rings; row++) {
    const n = 2 * rings + 1 - Math.abs(row);
    for (let k = 0; k < n; k++) out.push([k - (n - 1) / 2, row * h]);
  }
  return out;
}

/** Lens plate angle folded into one 60° sector (the pattern repeats with the hexagon). */
export function foldAngle(angle) {
  const a = ((angle % SECTOR) + SECTOR) % SECTOR;
  return a;
}

/**
 * Every image the head projects: [{ x, y, w, bead, lens }] (tan space, w = share of that
 * bead's light), plus the image size: { images, radius, blur, stretch, fieldTan }.
 *  - radius: half width of one image (tan), the fixture's beam angle at this zoom;
 *  - blur: 0 = a sharp image of the chip, 1 = a soft round spot;
 *  - stretch: petal length per unit of deflection.
 * @param opts { count, lensRot (rad), zoom 0…1, beamAngle (°, current), narrowAngle (°) }
 */
export function beyeImages({ count = 7, lensRot = 0, zoom = 0, beamAngle = 4, narrowAngle = 4 } = {}, optics = BEYE_OPTICS) {
  const layout = beadLayout(count);
  const p = optics.pitch;
  const z = Math.max(0, Math.min(1, zoom || 0));
  const L = optics.focal * (1 - optics.zoomTravel * z); // LED → lens distance
  const a = foldAngle(lensRot || 0);
  const c = Math.cos(a); const s = Math.sin(a);
  // THREE rotation.y: (x, z) → (x cos + z sin, −x sin + z cos).
  const lenses = layout.map(([x, y]) => [(x * c + y * s) * p, (-x * s + y * c) * p]);
  const sig = optics.sigmaDeg * D2R;
  const all = [];
  layout.forEach(([lx, ly], bead) => {
    const ledX = lx * p; const ledY = ly * p;
    const hits = [];
    let sum = 0;
    lenses.forEach(([cx, cy], lens) => {
      const dx = cx - ledX; const dy = cy - ledY;
      const ang = Math.atan(Math.hypot(dx, dy) / L);
      const g = Math.exp(-(ang * ang) / (2 * sig * sig));
      if (g < optics.minWeight * 0.5) return;
      sum += g;
      // The chief ray goes straight through the lens centre.
      hits.push({ x: dx / L, y: dy / L, g, lens });
    });
    // Light that misses the lenses is lost (a dimmer head halfway between two lenses).
    const keep = sum > 0 ? (0.6 + 0.4 * Math.min(1, sum)) / sum : 0;
    for (const h of hits) {
      const w = h.g * keep;
      if (w >= optics.minWeight) all.push({ x: h.x, y: h.y, w, bead, lens: h.lens });
    }
  });
  // Stable order (equal weights of a symmetric pattern must not swap with rounding noise).
  all.sort((u, v) => (Math.abs(v.w - u.w) > 1e-9 ? v.w - u.w : u.bead - v.bead || u.lens - v.lens));
  const images = all.slice(0, MAX_IMAGES);
  // Size of one image: the beam angle at this zoom; the sharp part is the chip itself.
  const radius = Math.tan(Math.max(0.5, beamAngle) / 2 * D2R);
  const chip = Math.tan(Math.max(0.5, narrowAngle) / 2 * D2R) * (optics.focal / L);
  const blur = Math.max(0, Math.min(1, (radius - chip) / radius));
  let reach = 0;
  for (const im of images) {
    const d = Math.hypot(im.x, im.y);
    reach = Math.max(reach, d + radius * (1 + optics.stretch * d));
  }
  const fieldTan = Math.max(radius, reach) * 1.06;
  return { images, radius, blur, stretch: optics.stretch, fieldTan, layout };
}

/** How much light leaves through each lens (for the glow of the lens plate): [[bead, w]…] per lens. */
export function lensShares(result, lensCount) {
  const out = Array.from({ length: lensCount }, () => []);
  for (const im of result.images) if (out[im.lens]) out[im.lens].push([im.bead, im.w]);
  return out;
}

/** Key of a projection: it is redrawn only when this changes. */
export function beyeKey(result, dies) {
  const r = (v, k = 1000) => Math.round(v * k);
  const parts = [r(result.radius, 10000), r(result.blur, 100), result.images.length];
  for (const im of result.images) parts.push(`${r(im.x)},${r(im.y)},${r(im.w, 100)},${im.bead}`);
  for (const d of dies || []) parts.push(d ? d.map((v) => r(v, 50)).join(',') : '-');
  return parts.join('|');
}
