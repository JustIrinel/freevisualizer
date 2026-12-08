// Cinematic camera for clips: shot types ("apropiere", "ca un invitat", "din cabina DJ", dronă, orbită,
// vederile salvate) and an automatic edit that cuts between them on the beat. Pure: scene anchors in,
// a function of time out, so it can be tested and replayed frame by frame.

export const SHOTS = ['drone', 'guest', 'dj', 'push', 'orbit'];
const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;

/** Where things are: centre of the rig, the dance floor, the DJ booth and the room size. */
export function sceneAnchors(project) {
  const room = project.room || { width: 24, depth: 20, height: 6 };
  // The rig = the flown fixtures (uplights on the floor would pull the centre down); all of them if none are flown.
  const all = project.fixtures || [];
  const flown = all.filter((f) => f.position.y > 1.5);
  const fx = flown.length ? flown : all;
  const props = project.props || [];
  const truss = props.find((p) => p.type === 'truss');
  let rig;
  if (fx.length) {
    const s = fx.reduce((a, f) => [a[0] + f.position.x, a[1] + f.position.y, a[2] + f.position.z], [0, 0, 0]);
    rig = s.map((v) => v / fx.length);
  } else rig = truss ? [truss.position.x, truss.position.y, truss.position.z] : [0, 3, -room.depth / 2 + 2];
  const floorProp = props.find((p) => p.type === 'dancefloor');
  const floor = floorProp ? [floorProp.position.x, 0, floorProp.position.z] : [rig[0], 0, rig[2] + 4];
  const boothProp = props.find((p) => p.type === 'booth');
  const booth = boothProp ? [boothProp.position.x, 0, boothProp.position.z] : [rig[0], 0, rig[2] - 0.5];
  return { rig, floor, booth, room: { width: room.width, depth: room.depth, height: room.height } };
}

/** Keeps the camera inside the walls and above the floor. */
function inRoom(p, room) {
  const hw = room.width / 2 - 0.4; const hd = room.depth / 2 - 0.4;
  return [Math.max(-hw, Math.min(hw, p[0])), Math.max(0.4, Math.min(room.height - 0.3, p[1])), Math.max(-hd, Math.min(hd, p[2]))];
}

/** Small, slow "handheld" wobble (a few cm), deterministic. */
function handheld(t, amp) {
  return [amp * (Math.sin(t * 0.9) * 0.6 + Math.sin(t * 2.3 + 1) * 0.4), amp * 0.6 * Math.sin(t * 1.4 + 2), amp * 0.5 * Math.sin(t * 0.7 + 4)];
}

/**
 * One shot. u = 0..1 across the shot, t = seconds since the shot began (for the handheld wobble),
 * variant flips the direction so repeated shots don't look identical.
 */
export function shotCamera(shot, a, u, t = 0, variant = 0) {
  const { rig, floor, booth, room } = a;
  const e = smooth(Math.max(0, Math.min(1, u)));
  const side = variant % 2 ? -1 : 1;
  const rigLook = [rig[0], Math.max(1.6, rig[1] - 0.6), rig[2]];
  let pos; let target;
  if (shot && typeof shot === 'object') {
    // A saved view: a slow 8% push-in towards its target, with a light handheld feel.
    const p = shot.position; const tg = shot.target;
    const k = 0.08 * e;
    const w = handheld(t, 0.015);
    pos = [lerp(p[0], tg[0], k) + w[0], lerp(p[1], tg[1], k) + w[1], lerp(p[2], tg[2], k) + w[2]];
    target = [...tg];
  } else if (shot === 'push') {
    // Apropiere: from the middle of the room straight towards the rig.
    const far = [floor[0] + side * 1.2, 2.3, floor[2] + 7];
    const near = [floor[0] + side * 0.4, 1.9, floor[2] + 2.2];
    pos = [lerp(far[0], near[0], e), lerp(far[1], near[1], e), lerp(far[2], near[2], e)];
    target = rigLook;
  } else if (shot === 'guest') {
    // Ca un invitat: eye height on the dance floor, walking slowly sideways, looking up at the lights.
    const w = handheld(t, 0.03);
    pos = [floor[0] + side * lerp(-1.4, 1.4, e) + w[0], 1.65 + w[1], floor[2] + 1.2 + w[2]];
    target = [rig[0] + side * lerp(-0.8, 0.8, e), rig[1] + 0.2, rig[2]];
  } else if (shot === 'dj') {
    // Din cabina DJ: behind the decks, panning slowly across the guests with the beams overhead.
    const w = handheld(t, 0.012);
    pos = [booth[0] + side * 0.3 + w[0], 1.8 + w[1], booth[2] - 0.9 + w[2]];
    const ang = side * lerp(-0.35, 0.35, e);
    target = [booth[0] + Math.sin(ang) * 8, 2.4, booth[2] + Math.cos(ang) * 8];
  } else if (shot === 'drone') {
    // Dronă: high above the floor, a slow arc looking down at the dance floor and the rig.
    const r = Math.max(4, Math.min(room.width / 2 - 1, 7));
    const ang = side * lerp(-0.5, 0.5, e) + 0.0;
    const cx = (floor[0] + rig[0]) / 2; const cz = (floor[2] + rig[2]) / 2;
    pos = [cx + Math.sin(ang) * r, room.height - 0.5, cz + Math.cos(ang) * r];
    target = [cx, 0.6, cz];
  } else {
    // Orbită: the classic slow orbit around the rig with a gentle push-in.
    const r = 9 * (1.05 - 0.2 * e);
    const ang = side * lerp(-0.9, 0.9, e);
    pos = [rig[0] + Math.sin(ang) * r, 3.2 - 0.9 * e, rig[2] + Math.cos(ang) * r];
    target = [rig[0], Math.max(1.4, rig[1] - 1), rig[2]];
  }
  return { position: inRoom(pos, room), target };
}

/** Seconds between cuts: a whole number of beats (default 16 = 4 bars of 4/4). */
export function cutLength(bpm, beatsPerCut) {
  return (beatsPerCut * 60) / Math.max(40, Math.min(240, bpm || 124));
}

/**
 * Automatic edit for a clip. shots = list of shot names and/or saved views ({position, target});
 * beatsPerCut = 0 keeps the first shot for the whole clip.
 * Returns (t) => { position, target, index, shot }.
 */
export function cinematicSequence(anchors, { duration, bpm = 124, beatsPerCut = 16, shots = SHOTS } = {}) {
  const list = shots && shots.length ? shots : SHOTS;
  const len = beatsPerCut > 0 ? cutLength(bpm, beatsPerCut) : Math.max(1, duration);
  return (t) => {
    const time = Math.max(0, Math.min(t, duration));
    const index = Math.min(Math.floor(time / len), Math.max(0, Math.ceil(duration / len) - 1));
    const start = index * len;
    const segLen = Math.max(0.001, Math.min(len, duration - start));
    const shot = list[index % list.length];
    const variant = Math.floor(index / list.length);
    return { ...shotCamera(shot, anchors, (time - start) / segLen, time - start, variant), index, shot };
  };
}
