// „Show de noapte”: one click turns the view into the party as guests see it —
// house lights off, darker room, smaller lens halos, thicker haze. Clicking
// again puts the previous view settings back. Pure (unit-tested in Node).

/** The view settings the look changes (and restores). */
export const NIGHT_SHOW_KEYS = ['houseLight', 'workLights', 'haze', 'bloom'];

/** Values of the look. Bloom is only ever lowered, never raised. */
export const NIGHT_SHOW = { houseLight: 0, workLights: false, haze: 0.7, bloom: 0.6 };

/**
 * Settings to assign to turn the look on or off.
 * On: remembers the current values in `nightShowPrev`. Off: puts them back.
 */
export function nightShowPatch(settings, on) {
  const s = settings || {};
  if (on) {
    if (s.nightShow) return {};
    const prev = {};
    for (const k of NIGHT_SHOW_KEYS) if (s[k] !== undefined) prev[k] = s[k];
    const bloom = Math.min(Number.isFinite(s.bloom) ? s.bloom : NIGHT_SHOW.bloom, NIGHT_SHOW.bloom);
    return { ...NIGHT_SHOW, bloom, nightShow: true, nightShowPrev: prev };
  }
  if (!s.nightShow) return {};
  const prev = s.nightShowPrev && typeof s.nightShowPrev === 'object' ? s.nightShowPrev : {};
  const back = {};
  for (const k of NIGHT_SHOW_KEYS) if (prev[k] !== undefined) back[k] = prev[k];
  return { ...back, nightShow: false, nightShowPrev: null };
}

/**
 * Scene tweaks of the look on top of the house level (Visualizer.applySettings):
 * the room darker than "house lights at 0", smaller, tighter halos around lenses.
 */
export function nightShowScene(on) {
  return on
    ? { ambient: 0.35, environment: 0.5, background: 0.5, bloomRadius: 0.32, bloomThreshold: 0.25 }
    : { ambient: 1, environment: 1, background: 1, bloomRadius: 0.5, bloomThreshold: 0 };
}
