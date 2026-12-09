// 3D models of fixtures. Every model emits along its local +Y axis.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Particles } from './particles.js';
import { LASER_PATTERNS } from './fixture-state.js';
import {
  housing, trim, steel, alu, rubber, grille, glass, lens, setGlow, rbox, cyl, controlPanel, handle, feet,
  movingBase, yokeArms, roundHead, spotHead, parBracket, hexBody, reflector, isShared,
  intimidator250, flat36Body, slimBracket, entourFaze,
} from './fixture-parts.js';
import { applyModel } from './models3d.js';
import { ProjectionTexture, BEyeProjection, projectionLayout } from './gobos.js';
import { beadLayout, beyeImages, beyeKey, lensShares, scaledDies, MAX_BEADS } from './beye-optics.js';
import { motorLimits, createAxis, stepAxis } from './motion.js';
import {
  fixturePhotometry, beamShape, beamLevel, candelaAt, lightIntensity, spotCone, legacyPointCandela,
  profileExponent, coverTan, profileWidth, DEFAULT_FIELD_RATIO,
} from './photometry.js';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

const BEAM_LENGTH = 22;
const WHITE = [1, 1, 1];
const PRISM_BEAMS = 16;
const GOBO_TYPES = new Set(['gobo', 'gobo2', 'goboRot', 'gobo2Rot', 'prism', 'prism2', 'prismRot', 'prism2Rot', 'frost']);

// Room bounds shared by every beam: the haze stops at the floor, the walls and the ceiling.
export const roomUniforms = {
  uRoomMin: { value: new THREE.Vector3(-1000, 0, -1000) },
  uRoomMax: { value: new THREE.Vector3(1000, 1000, 1000) },
};

// Haze ray-march samples, shared by every beam (set by the quality preset).
export const beamQuality = {
  uSteps: { value: 16 },
};
const MAX_BEAM_STEPS = 32;

// The haze itself, shared by every beam (Visualizer.render / applyQuality):
// samples per open beam, 3D noise (wisps, drifting with the air), density
// uniformity, Beer–Lambert extinction and the Henyey–Greenstein phase.
export const hazeUniforms = {
  uPlainSteps: { value: 4 },
  uHazeNoise: { value: 0 },
  uNoise: { value: null },
  uNoiseOffset: { value: new THREE.Vector3() },
  uNoiseScale: { value: 1 / 4.5 }, // one noise tile = 4.5 m of haze
  uUniformity: { value: 0.5 },
  uExtinction: { value: 0.02 },
  uPhaseG: { value: 0.55 },
};

// Scene depth (the AO pass's depth texture) so the haze stops at guests and the truss.
export const depthUniforms = {
  uDepth: { value: null },
  uDepthSize: { value: new THREE.Vector2(1, 1) },
  uCamNear: { value: 0.05 },
  uCamFar: { value: 300 },
};
/** Which camera the depth texture belongs to (other renders, e.g. the floor mirror, don't use it). */
export const beamDepthSource = { camera: null };

// Brightness normalisation: a beam seen from the side, 3 m from the lens, has
// the level its model asks for (the old units: two faces × the old length fade).
const NORM_DIST = 3;
const CORE2 = 0.25; // soft core (m²) so the haze right at the lens doesn't explode (1/r²)
const EXT_REF = 11; // metres of haze (lens → 3 m → camera) at which extinction is normalised out
const LEGACY_LEVEL = 2 * Math.pow(1 - NORM_DIST / BEAM_LENGTH, 1.7);
const NORM_R = NORM_DIST / (NORM_DIST * NORM_DIST + CORE2);
const MAX_COVER_TAN = Math.tan(THREE.MathUtils.degToRad(85));
// The drawn cone ends where the profile is down to 4 % (faded to 0 at its edge).
const COVER_LEVEL = 0.04;
// Brightest a beam can get (soft limit), just under the bloom threshold: only lenses glow.
const BEAM_MAX_RADIANCE = 1.2;

const beamVertex = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vWorld;
  varying vec3 vCamLocal;
  varying vec3 vApex;
  varying float vViewDepth;
  void main() {
    vLocal = position;
    vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
    vApex = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewDepth = -mv.z;
    vCamLocal = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

// Single scattering along the view ray's chord through the cone, for every beam:
//   L = σ · phase · ∫ I(θ) / r² · T dt
// I(θ): the radial profile (bright core, 50 % at the beam angle, 10 % at the
// field angle) or, with a gobo / prism, the fixture's projection texture, so the
// pattern shows in the haze as real "fingers" of light. The chord is cut by the
// room (floor, walls, ceiling), by the scene depth (guests, truss) when the AO
// pass has one, and by the light's shadow map when the fixture casts shadows.
const beamFragment = /* glsl */ `
  #include <packing>
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform vec2 uSize;
  uniform float uProfileK;
  uniform float uProfileN;
  uniform float uUseMap;
  uniform sampler2D uMap;
  uniform mat4 uToLight;
  uniform float uFieldTan;
  uniform vec3 uRoomMin;
  uniform vec3 uRoomMax;
  uniform int uSteps;
  uniform int uPlainSteps;
  uniform float uUseShadow;
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  uniform vec4 uShadowTile;
  uniform float uShadowTexel;
  uniform float uHazeNoise;
  uniform highp sampler3D uNoise;
  uniform vec3 uNoiseOffset;
  uniform float uNoiseScale;
  uniform float uUniformity;
  uniform float uExtinction;
  uniform float uPhaseG;
  uniform float uUseDepth;
  uniform sampler2D uDepth;
  uniform vec2 uDepthSize;
  uniform float uCamNear;
  uniform float uCamFar;
  varying vec3 vLocal;
  varying vec3 vWorld;
  varying vec3 vCamLocal;
  varying vec3 vApex;
  varying float vViewDepth;
  float sampleProj(vec3 p) {
    vec3 l = (uToLight * vec4(p, 1.0)).xyz;
    vec2 uv = 0.5 + 0.5 * vec2(l.x, l.z) / (max(l.y, 1e-4) * uFieldTan);
    vec3 g = texture2D(uMap, uv).rgb; return max(g.r, max(g.g, g.b));
  }
  // 1 = the light reaches this point of the cone, 0 = something is in the way.
  float sampleShadow(vec3 p) {
    vec4 c = uShadowMatrix * vec4(p, 1.0);
    if (c.w <= 1e-5) return 1.0;
    vec3 s = c.xyz / c.w;
    if (s.x <= 0.0 || s.x >= 1.0 || s.y <= 0.0 || s.y >= 1.0 || s.z >= 1.0) return 1.0;
    vec2 uv = uShadowTile.xy + clamp(s.xy, vec2(uShadowTexel), vec2(1.0 - uShadowTexel)) * uShadowTile.zw;
    return step(s.z - 0.0015, unpackRGBAToDepth(texture2D(uShadowMap, uv)));
  }
  // Henyey–Greenstein without the 1/4π (only ratios are used).
  float hg(float c, float g) {
    float d = max(1e-4, 1.0 + g * g - 2.0 * g * c);
    return (1.0 - g * g) / (d * sqrt(d));
  }
  void main() {
    // Chord of the view ray through the unit cone x² + z² = y², 0 < y < 1.
    vec3 ro = vCamLocal;
    vec3 rd = vLocal - vCamLocal; // the fragment is at t = 1
    float a = rd.x * rd.x + rd.z * rd.z - rd.y * rd.y;
    float c = ro.x * ro.x + ro.z * ro.z - ro.y * ro.y;
    bool camInside = c < 0.0 && ro.y > 0.0 && ro.y < 1.0;
    float t0 = 1.0; float t1 = 1.0;
    float tOther = abs(a) > 1e-6 ? c / a : 1.0;
    float tCap = abs(rd.y) > 1e-6 ? (1.0 - ro.y) / rd.y : 1e6;
    float tApex = abs(rd.y) > 1e-6 ? -ro.y / rd.y : 1e6;
    if (camInside) {
      if (gl_FrontFacing) discard;
      t0 = 0.0; t1 = 1.0;
    } else if (gl_FrontFacing) {
      t1 = 1e6;
      if (tOther > 1.0001) t1 = min(t1, tOther);
      if (tCap > 1.0001) t1 = min(t1, tCap);
      if (tApex > 1.0001) t1 = min(t1, tApex);
      if (t1 > 1e5) t1 = 1.0;
    } else {
      // Seen from outside, a back face only counts for rays that came in through the open end.
      vec3 q = ro + rd * tCap;
      if (tCap <= 0.0 || tCap >= 1.0 || dot(q.xz, q.xz) >= 1.0) discard;
      t0 = tCap; t1 = 1.0;
    }
    // The same ray in the world: cut by the room box and by the scene depth.
    vec3 wd = vWorld - cameraPosition;
    vec3 inv = 1.0 / (sign(wd) * max(abs(wd), vec3(1e-6)) + vec3(1e-12));
    vec3 tA = (uRoomMin - cameraPosition) * inv;
    vec3 tB = (uRoomMax - cameraPosition) * inv;
    vec3 tn = min(tA, tB);
    vec3 tf = max(tA, tB);
    t0 = max(t0, max(max(tn.x, tn.y), tn.z));
    t1 = min(t1, min(min(tf.x, tf.y), tf.z));
    if (uUseDepth > 0.5) {
      float sceneZ = -perspectiveDepthToViewZ(texture2D(uDepth, gl_FragCoord.xy / uDepthSize).x, uCamNear, uCamFar);
      t1 = min(t1, sceneZ / max(vViewDepth, 1e-4));
    }
    if (t1 <= t0) discard;
    float wlen = length(wd);
    float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    int steps = (uUseMap > 0.5 || uUseShadow > 0.5) ? uSteps : uPlainSteps;
    float fs = float(max(steps, 1));
    float dt = (t1 - t0) / fs;
    float sum = 0.0;
    for (int i = 0; i < ${MAX_BEAM_STEPS}; i++) {
      if (i >= steps) break;
      float t = t0 + dt * (float(i) + n);
      vec3 p = ro + rd * t;
      if (p.y <= 1e-4) continue;
      float u2 = dot(p.xz, p.xz) / (p.y * p.y); // 1 = edge of the drawn cone
      float v;
      if (uUseMap > 0.5) v = sampleProj(p);
      else v = exp2(-pow(u2 * uProfileK, uProfileN * 0.5)) * (1.0 - smoothstep(0.6, 1.0, u2));
      if (uUseShadow > 0.5 && v > 0.0) v *= sampleShadow(p);
      vec3 lw = vec3(p.x * uSize.x, p.y * uSize.y, p.z * uSize.x);
      sum += v / (dot(lw, lw) + ${CORE2.toFixed(3)});
    }
    // Middle of the chord: haze density (wisps of noise drifting with the air; the
    // wisps are larger than a chord, one sample is enough), forward scattering
    // (brighter when looking towards the fixture, 1 from the side) and Beer–Lambert,
    // lens → here → camera (normalised at ${EXT_REF} m).
    vec3 pm = cameraPosition + wd * (0.5 * (t0 + t1));
    if (uHazeNoise > 0.5) {
      float nz = texture(uNoise, pm * uNoiseScale + uNoiseOffset).r;
      sum *= mix(2.0 * smoothstep(0.15, 0.85, nz), 1.0, uUniformity);
    }
    vec3 toLens = pm - vApex;
    float dLens = length(toLens);
    float phase = hg(dot(toLens / max(dLens, 1e-4), normalize(cameraPosition - pm)), uPhaseG) / hg(0.0, uPhaseG);
    float ext = exp(-uExtinction * (dLens + 0.5 * (t0 + t1) * wlen - ${EXT_REF.toFixed(1)}));
    sum *= phase * ext;
    float L = uIntensity * sum * dt * wlen;
    // Looking down a beam the haze adds up to a glare: soft-limit it (hue kept)
    // so it reads as a bright core instead of washing the picture out through the bloom.
    L = L * inversesqrt(1.0 + L * L * ${(1 / (BEAM_MAX_RADIANCE * BEAM_MAX_RADIANCE)).toFixed(4)});
    gl_FragColor = vec4(uColor * L, 1.0);
  }
`;

let unitCone = null;
function getUnitCone() {
  if (!unitCone) {
    unitCone = new THREE.ConeGeometry(1, 1, 40, 1, true);
    unitCone.translate(0, -0.5, 0);
    unitCone.rotateX(Math.PI);
  }
  return unitCone;
}

const _yAxis = new THREE.Vector3(0, 1, 0);
const _m1 = new THREE.Matrix4();
const FIT_RAYS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

/** Volumetric beam in the haze: additive cone, apex at origin, pointing +Y. */
export class Beam {
  constructor() {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(1, 1, 1) },
        uIntensity: { value: 0 },
        uSize: { value: new THREE.Vector2(1, 1) },
        uProfileK: { value: 1 },
        uProfileN: { value: 2 },
        uUseMap: { value: 0 },
        uMap: { value: null },
        uToLight: { value: new THREE.Matrix4() },
        uFieldTan: { value: 1 },
        uUseShadow: { value: 0 },
        uShadowMap: { value: null },
        uShadowMatrix: { value: new THREE.Matrix4() },
        uShadowTile: { value: new THREE.Vector4(0, 0, 1, 1) },
        uShadowTexel: { value: 0.002 },
        uUseDepth: { value: 0 },
        ...roomUniforms,
        ...beamQuality,
        ...hazeUniforms,
        ...depthUniforms,
      },
      vertexShader: beamVertex,
      fragmentShader: beamFragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      forceSinglePass: true,
    });
    this.mesh = new THREE.Mesh(getUnitCone(), this.material);
    this.mesh.raycast = () => {};
    this.mesh.renderOrder = 10;
    this.mesh.frustumCulled = false;
    // The cone's own matrix maps it into the frame of the light that owns the projection.
    this.material.uniforms.uToLight.value = this.mesh.matrix;
    this.shadowLight = null;
    // Right before drawing (matrices and the light's shadow are up to date): cone → shadow map.
    this.mesh.onBeforeRender = (renderer, scene, camera) => {
      const u = this.material.uniforms;
      // Only the faces the chord starts on: outside → front faces, inside the cone → back
      // faces, beyond its open end → both (half the fragments of a double-sided cone).
      _m1.copy(this.mesh.matrixWorld).invert();
      _v2.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_m1);
      const side = _v2.y > 0 && _v2.y < 1 && _v2.x * _v2.x + _v2.z * _v2.z < _v2.y * _v2.y ? THREE.BackSide
        : _v2.y >= 1 ? THREE.DoubleSide : THREE.FrontSide;
      if (this.material.side !== side) this.material.side = side;
      u.uUseDepth.value = depthUniforms.uDepth.value && camera === beamDepthSource.camera ? 1 : 0;
      const light = this.shadowLight;
      const on = !!(light && light.castShadow && light.shadow.map && light.userData.shadowTile);
      u.uUseShadow.value = on ? 1 : 0;
      if (!on) return;
      u.uShadowMap.value = light.shadow.map.texture;
      u.uShadowMatrix.value.multiplyMatrices(light.shadow.matrix, this.mesh.matrixWorld);
      u.uShadowTile.value.copy(light.userData.shadowTile);
      u.uShadowTexel.value = 1.5 / Math.max(1, light.userData.shadowTileSize || 1024);
    };
  }

  /** The light whose shadow map cuts this beam where something blocks it (null = never cut). */
  setShadowLight(light) {
    this.shadowLight = light || null;
  }

  /**
   * @param intensity level: the brightness seen from the side 3 m from the lens (model units)
   * @param angleDeg  beam angle (50 %); with a projection map: the cone of the map
   * @param fieldDeg  field angle (10 %); 0 = beam × 1.6
   */
  set(color, intensity, angleDeg, length = BEAM_LENGTH, fieldDeg = 0) {
    const u = this.material.uniforms;
    const beamTan = Math.tan(THREE.MathUtils.degToRad(Math.max(0.1, Math.min(170, angleDeg)) / 2));
    let cover; let n; let width;
    if (u.uUseMap.value > 0.5) {
      // The projection texture draws the profile; the cone is exactly the beam.
      cover = beamTan; n = 2; width = 1.8 * beamTan;
    } else {
      const field = Math.min(175, fieldDeg > angleDeg ? fieldDeg : angleDeg * DEFAULT_FIELD_RATIO);
      n = profileExponent(beamTan, Math.tan(THREE.MathUtils.degToRad(field / 2)));
      cover = Math.min(MAX_COVER_TAN, coverTan(beamTan, n, COVER_LEVEL));
      width = profileWidth(beamTan, n);
    }
    this.cover = cover;
    this.length = length;
    const r = cover * length;
    this.mesh.scale.set(r, length, r);
    u.uSize.value.set(r, length);
    // Profile in the shader: 2^-(u²·K)^(n/2), u = 1 at the edge of the drawn cone.
    u.uProfileK.value = (cover / beamTan) ** 2;
    u.uProfileN.value = n;
    u.uColor.value.setRGB(color[0], color[1], color[2]);
    u.uIntensity.value = intensity * LEGACY_LEVEL / (width * NORM_R);
    this.mesh.visible = intensity > 0.002;
  }

  /**
   * Shorten the cone to where it leaves the room (floor, walls, ceiling): fewer pixels
   * to shade and no haze behind the floor. Needs this frame's world matrices.
   */
  fit() {
    const m = this.mesh;
    if (!m.visible || !m.parent || !this.length) return;
    const lo = roomUniforms.uRoomMin.value;
    const hi = roomUniforms.uRoomMax.value;
    const e = m.matrixWorld.elements;
    const o = [e[12], e[13], e[14]];
    if (o[0] <= lo.x || o[1] <= lo.y || o[2] <= lo.z || o[0] >= hi.x || o[1] >= hi.y || o[2] >= hi.z) return;
    const box = [[lo.x, hi.x], [lo.y, hi.y], [lo.z, hi.z]];
    // The axis and four rays along the cone's edge; s = 1 is the end of the full-length cone.
    let far = 0;
    for (const [a, b] of FIT_RAYS) {
      let s = Infinity;
      for (let k = 0; k < 3; k++) {
        const d = e[4 + k] + a * e[k] + b * e[8 + k];
        if (Math.abs(d) < 1e-9) continue;
        s = Math.min(s, ((d > 0 ? box[k][1] : box[k][0]) - o[k]) / d);
      }
      far = Math.max(far, s);
    }
    far = far * 1.1 + 0.3 / this.length;
    if (!(far < 0.98)) return;
    const len = this.length * far;
    const r = this.cover * len;
    m.scale.set(r, len, r);
    m.updateMatrix();
    m.matrixWorld.multiplyMatrices(m.parent.matrixWorld, m.matrix);
    this.material.uniforms.uSize.value.set(r, len);
  }

  /** Sample a projection texture covering ±fieldTan around the parent's +Y (null = plain beam). */
  setMap(texture, fieldTan = 1) {
    const u = this.material.uniforms;
    u.uUseMap.value = texture ? 1 : 0;
    u.uMap.value = texture;
    u.uFieldTan.value = fieldTan;
  }

  /** Point the cone along (x, 1, y) of its parent (tan-space offset of a prism copy). */
  aim(x, y) {
    _v1.set(x, 1, y).normalize();
    this.mesh.quaternion.setFromUnitVectors(_yAxis, _v1);
  }

  dispose() {
    this.material.dispose();
  }
}

function bodyMaterial() {
  return housing();
}
function darkMaterial() {
  return rubber();
}

function lensMaterial(pattern = null) {
  return lens(pattern);
}

function setLens(mat, color, intensity, boost = 5) {
  setGlow(mat, color, intensity, boost);
}

class BaseModel {
  constructor(fixture, profile, ctx) {
    this.fixture = fixture;
    this.profile = profile;
    this.ctx = ctx;
    this.root = new THREE.Group();
    this.root.userData.objectId = fixture.id;
    this.beams = [];
    this.light = null;
    this.label = null;
    // Data-sheet photometry (lux at 2 m / lumens, field angle) or the per-model fallback.
    this.photo = fixturePhotometry(profile);
    this.shape = { beam: 25, field: 40 };
  }

  /**
   * Level of the beams in the haze for the current zoom / frost (sets this.shape:
   * beam and field angle to draw). factor = the model's old fallback tuning,
   * share = part of the fixture's light in one beam (pixels of a bar).
   */
  beamGain(beamDeg, g, factor = 1, { frost = 0, share = 1 } = {}) {
    this.shape = beamShape(this.photo, beamDeg, frost);
    return g.haze * beamLevel(this.photo, this.shape.beam, this.shape.field, { factor, share });
  }

  createLight(angleDeg) {
    // Physically based: intensity in candela (× one global exposure), inverse-square falloff.
    const light = new THREE.SpotLight(0xffffff, 0, 0, spotCone(angleDeg), 0.45, 2);
    light.castShadow = false;
    light.position.set(0, 0, 0); // lights default to (0, 1, 0)
    const target = new THREE.Object3D();
    target.position.set(0, 1, 0);
    light.add(target);
    light.target = target;
    this.light = light;
    this.ctx.allocateLight(light);
    return light;
  }

  /**
   * @param angleDeg cone of the light; power = the old per-model brightness (fallback
   * without photometry); beamDeg = the real beam angle (candela follow the zoom).
   */
  updateLight(color, intensity, angleDeg, power = 60, beamDeg = angleDeg) {
    if (!this.light) return;
    this.light.color.setRGB(color[0], color[1], color[2]);
    this.light.intensity = lightIntensity(candelaAt(this.photo, beamDeg, power), intensity, this.ctx.settings.lightPower);
    this.light.angle = spotCone(angleDeg);
  }

  /** Where the main beam starts and points (used by the mirror ball). */
  emitter() {
    if (!this.beam || !this.lastState) return null;
    const m = this.beam.mesh;
    m.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3().setFromMatrixPosition(m.matrixWorld);
    const dir = new THREE.Vector3().setFromMatrixColumn(m.matrixWorld, 1).normalize();
    const s = this.lastState;
    return { pos, dir, cosHalf: Math.cos(THREE.MathUtils.degToRad(Math.min(80, s.beamAngle / 2 + 1))), color: s.color, intensity: s.intensity };
  }

  addLabel() {
    const div = document.createElement('div');
    div.className = 'fx-label';
    this.labelDiv = div;
    this.label = new CSS2DObject(div);
    this.label.position.set(0, 0.45, 0);
    this.root.add(this.label);
    this.refreshLabel();
  }

  refreshLabel() {
    if (!this.labelDiv) return;
    const f = this.fixture;
    this.labelDiv.textContent = `${f.name} · ${f.universe}.${f.address}`;
  }

  dispose() {
    this.disposed = true;
    for (const b of this.beams) b.dispose();
    if (this.light) this.ctx.releaseLight(this.light);
    this.root.traverse((o) => {
      if (o.isMesh && o.material && !isShared(o.material) && !o.material.isShaderMaterial && !o.material.userData?.cached) o.material.dispose?.();
      if (o.isCSS2DObject && o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
    });
  }
}

// ------------------------------------------------------------------ Par
/** slim = flat LED par (most DJ uplights), can = classic PAR can, pin = pinspot. */
function parStyle(profile) {
  if (profile.kind === 'pinspot') return 'pin';
  if (profile.parStyle) return profile.parStyle;
  const text = `${profile.name} ${profile.manufacturer || ''}`.toLowerCase();
  if (/\bcan\b|halogen|par ?(56|64)|cp ?6[0-2]/.test(text)) return 'can';
  if (profile.channels.every((c) => c.type === 'dimmer' || c.type === 'none')) return 'can';
  return 'slim';
}

/** Emission colour of red / green / blue LED dies. */
const LED_RGB = [[1, 0.015, 0.01], [0.03, 1, 0.06], [0.02, 0.06, 1]];

class ParModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const style = parStyle(profile);
    let faceY;
    if (style === 'flat36') {
      // UKing ZQ01104: battery flat par, 6×6 R/G/B LEDs, slim black U bracket.
      const pivot = 0.12;
      const fb = flat36Body(fixture.address);
      this.root.add(slimBracket(fb.size, pivot));
      fb.group.position.y = pivot;
      this.root.add(fb.group);
      this.body = fb.group;
      this.ledMats = fb.ledMats;
      faceY = pivot + fb.faceY;
    } else if (style === 'slim') {
      // Flat LED par: square housing, LED matrix behind clear glass, U bracket.
      const size = 0.25; const thick = 0.075; const pivot = 0.16;
      this.root.add(parBracket(size, pivot));
      const body = new THREE.Group();
      body.position.y = pivot;
      const shell = rbox(size, thick, size, 0.022);
      const back = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.7, size * 0.7), grille());
      back.rotation.x = Math.PI / 2;
      back.position.y = -thick / 2 - 0.001;
      const panel = controlPanel(size, fixture.address);
      panel.rotation.x = Math.PI / 2;
      panel.position.set(0, -thick / 2 - 0.002, size * 0.3);
      panel.scale.setScalar(0.6);
      this.lensMat = lensMaterial([6, 6]);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.84, size * 0.84), this.lensMat);
      face.rotation.x = -Math.PI / 2;
      face.position.y = thick / 2 + 0.001;
      const cover = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.86, size * 0.86), glass());
      cover.rotation.x = -Math.PI / 2;
      cover.position.y = thick / 2 + 0.003;
      body.add(shell, back, panel, face, cover);
      this.root.add(body);
      faceY = pivot + thick / 2 + 0.003;
    } else {
      const pin = style === 'pin';
      const r = pin ? 0.055 : 0.11; const len = pin ? 0.14 : 0.26; const pivot = pin ? 0.09 : 0.17;
      this.root.add(parBracket(r * 2 + 0.02, pivot));
      const can = new THREE.Group();
      can.position.y = pivot;
      const shell = cyl(r, r * 1.04, len, pin ? alu() : housing(), 36);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(r * 1.02, 0.008, 10, 36), steel());
      rim.rotation.x = Math.PI / 2;
      rim.position.y = len / 2;
      const rear = cyl(r * 0.6, r * 0.9, 0.05, steel(), 24);
      rear.position.y = -len / 2 - 0.025;
      this.lensMat = lensMaterial('fresnel');
      const face = new THREE.Mesh(new THREE.CircleGeometry(r * 0.94, 36), this.lensMat);
      face.rotation.x = -Math.PI / 2;
      face.position.y = len / 2 + 0.001;
      can.add(shell, rim, rear, face);
      this.root.add(can);
      faceY = pivot + len / 2 + 0.002;
    }
    this.beam = new Beam();
    this.beam.mesh.position.y = faceY;
    this.beams.push(this.beam);
    this.root.add(this.beam.mesh);
    const light = this.createLight(profile.beamAngle[1]);
    if (light) { light.position.y = faceY; this.root.add(light); }
    this.addLabel();
    this.label.position.y = faceY + 0.25;
  }

  update(s, g) {
    this.lastState = s;
    if (this.ledMats) {
      // Each LED glows in its own colour, driven only by its channel.
      // Bright enough (close to v1.8's lens boost of 5) for a bloom halo even on pure red / blue.
      const k = s.intensity * 4.5;
      LED_RGB.forEach((tint, i) => {
        const v = s.color[i] * k;
        this.ledMats[i].emissive.setRGB(tint[0] * v, tint[1] * v, tint[2] * v);
      });
    } else setLens(this.lensMat, s.color, s.intensity);
    this.beam.set(s.color, s.intensity * this.beamGain(s.beamAngle, g, 0.8), this.shape.beam, undefined, this.shape.field);
    this.updateLight(s.color, s.intensity, s.beamAngle, 22);
  }
}

// ------------------------------------------------------------------ Moving head
class MovingHeadModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const style = profile.style || 'spot';
    // Real proportions: beam ≈ BeamZ Panther 60, spot ≈ Chauvet Intimidator Spot, wash = round LED head.
    const dims = {
      beam: { base: [0.21, 0.075, 0.18], arm: 0.17, span: 0.17 },
      spot: { base: [0.27, 0.09, 0.21], arm: 0.24, span: 0.19 },
      wash: { base: [0.29, 0.09, 0.23], arm: 0.22, span: 0.27 },
    }[style] || { base: [0.27, 0.09, 0.21], arm: 0.24, span: 0.19 };
    const [bw, bh, bd] = dims.base;
    this.yoke = new THREE.Group();
    this.head = new THREE.Group();
    let built;
    if (style === 'intimidator') {
      // Chauvet Intimidator Spot LED 250, real size (fixture-parts.intimidator250).
      const it = intimidator250(fixture.address);
      this.root.add(it.base);
      this.yoke.position.y = it.yokeY;
      this.yoke.add(it.yoke);
      this.head.position.y = it.pivotY;
      built = { group: it.head, lensMat: it.lensMat, frontY: it.frontY };
      this.root.add(this.yoke);
      this.yoke.add(this.head);
      this.head.add(built.group);
    } else {
      this.root.add(movingBase(bw, bh, bd, fixture.address));
      this.yoke.position.y = 0.01 + bh + 0.018;
      this.yoke.add(yokeArms(dims.span, dims.arm, Math.min(0.12, bd * 0.62)));
      this.root.add(this.yoke);
      this.head.position.y = dims.arm - Math.min(0.12, bd * 0.62) * 0.42;
      this.yoke.add(this.head);
      if (style === 'wash') built = roundHead(0.125, 0.17, 0.105, [7, 7]);
      else if (style === 'beam') built = roundHead(0.078, 0.2, 0.058, 'fresnel');
      else built = spotHead(0.16, 0.27, 0.15, 0.052);
      this.head.add(built.group);
      // Tilt hubs where the head meets the arms.
      for (const sgn of [-1, 1]) {
        const hub = cyl(0.028, 0.028, 0.02, trim(), 20);
        hub.rotation.z = Math.PI / 2;
        hub.position.x = sgn * (dims.span / 2 - 0.006);
        this.head.add(hub);
      }
    }
    this.lensMat = built.lensMat;
    const lensY = built.frontY;

    // Pool of beams: one per prism copy (the first one is the plain beam).
    this.beamOrigin = new THREE.Group();
    this.beamOrigin.position.y = lensY;
    this.head.add(this.beamOrigin);
    this.prismBeams = [];
    for (let i = 0; i < PRISM_BEAMS; i++) {
      const b = new Beam();
      this.prismBeams.push(b);
      this.beams.push(b);
      this.beamOrigin.add(b.mesh);
    }
    this.beam = this.prismBeams[0];
    const light = this.createLight(profile.beamAngle[1]);
    if (light) this.beamOrigin.add(light);
    // Gobo / prism / frost: projection texture shared by the beams and the spot light.
    this.goboCapable = profile.channels.some((c) => GOBO_TYPES.has(c.type));
    this.proj = null;
    this.projActive = false;
    if (this.goboCapable && light && ctx.goboLights) {
      light.shadow.camera.near = 0.05;
      light.shadow.focus = 1;
      ctx.goboLights.register(this);
    }
    this.addLabel();
    this.label.position.y = 0.55;
    this.curPan = 0;
    this.curTilt = 0;
    this.motor = motorLimits(profile);
    this.panAxis = createAxis();
    this.tiltAxis = createAxis();
  }

  update(s, g, dt) {
    this.lastState = s;
    // Fixtures do not move instantly: motors accelerate, run at their top speed
    // (slower with the P/T speed channel) and brake (motion.js).
    const step = Math.min(0.5, dt || 0);
    this.curPan = stepAxis(this.panAxis, s.pan, this.motor.pan, step, s.ptSpeed ?? 1);
    this.curTilt = stepAxis(this.tiltAxis, s.tilt, this.motor.tilt, step, s.ptSpeed ?? 1);
    this.yoke.rotation.y = THREE.MathUtils.degToRad(this.curPan);
    this.head.rotation.x = THREE.MathUtils.degToRad(this.curTilt);
    setLens(this.lensMat, s.color, s.intensity, 6);
    const gain = this.beamGain(s.beamAngle, g, this.profile.style === 'beam' ? 1.4 : 1, { frost: s.frost });
    const layout = this.goboCapable ? projectionLayout(s, this.profile) : null;
    this.projActive = !!(layout && layout.active && s.intensity > 0.002);
    if (this.projActive) {
      if (!this.proj) this.proj = new ProjectionTexture();
      this.proj.request(layout);
    }
    const copies = this.projActive ? layout.copies : [{ x: 0, y: 0, w: 1 }];
    const coneDeg = this.projActive ? THREE.MathUtils.radToDeg(Math.atan(layout.beamTan)) * 2 : s.beamAngle;
    this.prismBeams.forEach((b, i) => {
      const c = copies[i];
      if (!c) { b.set(s.color, 0, coneDeg); return; }
      b.aim(c.x, c.y);
      b.setMap(this.projActive ? this.proj.texture : null, this.projActive ? layout.fieldTan : 1);
      b.set(s.color, s.intensity * gain * c.w, this.projActive ? coneDeg : this.shape.beam, undefined, this.shape.field);
    });
    const angle = this.projActive ? THREE.MathUtils.radToDeg(Math.atan(layout.fieldTan)) * 2 : s.beamAngle;
    // A gobo blocks part of the light, and a projection must not burn out to a white blob.
    const share = !this.projActive ? 1 : layout.wheels.length ? 0.22 : layout.copies.length > 1 ? 0.45 : 0.6;
    // A split colour is drawn by the projection itself (two colours): the light stays white.
    const lightColor = this.projActive && layout.split ? WHITE : s.color;
    this.updateLight(lightColor, s.intensity * share, angle, this.profile.style === 'wash' ? 130 : 170, s.beamAngle);
    // The projection draws the edge itself; the cone must cover the whole texture.
    if (this.light && this.projActive) this.light.angle = Math.min(Math.PI / 2.2, Math.atan(layout.fieldTan));
  }

  dispose() {
    if (this.ctx.goboLights) this.ctx.goboLights.unregister(this);
    if (this.proj) this.proj.dispose();
    super.dispose();
  }
}

// ------------------------------------------------------------------ B-Eye (rotating lens plate)
const BEYE_FACE = 0.11; // m, radius available for the lens array on the face
const BEYE_BEAMS = 12; // haze beams drawn (the strongest images)
// One bead's image carries 1/n of the head's light. Stacked on the axis (lenses centred) they add
// up to the head's photometry; spread out, each one is lifted a little (like the prism copies) so
// the pattern still reads at a wider zoom.
const BEYE_SPREAD_BOOST = 3;

/**
 * "Bee eye" head: RGBW beads fixed on the board behind a plate of hexagonal lenses that turns
 * (lens rotation) and moves along the axis (zoom), plus an RGB auxiliary ring around the face.
 * beye-optics.js works out where each bead's light leaves (one or two lenses, deflected, split);
 * the projection (gobos.js BEyeProjection) draws the image of every chip on walls and floor and
 * gives the haze beams their squares and petals.
 */
class BEyeModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const [bw, bh, bd] = [0.3, 0.1, 0.24];
    this.root.add(movingBase(bw, bh, bd, fixture.address));
    this.yoke = new THREE.Group();
    this.yoke.position.y = 0.01 + bh + 0.018;
    this.yoke.add(yokeArms(0.3, 0.25, 0.13));
    this.root.add(this.yoke);
    this.head = new THREE.Group();
    this.head.position.y = 0.25 - 0.13 * 0.42;
    this.yoke.add(this.head);
    const built = roundHead(0.135, 0.2, 0.125, null);
    this.head.add(built.group);
    const frontY = built.frontY;

    // Beads (7 / 19 / 37) and the lens plate in front of them, turning with the lens rotation.
    this.count = Math.max(1, Math.min(MAX_BEADS, profile.pixelsAddMaster || 7));
    const layout = beadLayout(this.count);
    const rings = this.count >= 37 ? 3 : this.count >= 19 ? 2 : 1;
    const pitch = BEYE_FACE / (rings + 0.5);
    this.pitch = pitch;
    this.layout = layout;
    this.lensPlate = new THREE.Group();
    this.lensPlate.position.y = frontY + 0.004;
    this.head.add(this.lensPlate);
    this.lenses = layout.map(([x, z]) => {
      const mat = lensMaterial(null);
      const hexLens = new THREE.Mesh(new THREE.CylinderGeometry(pitch * 0.55, pitch * 0.55, 0.012, 6), mat);
      hexLens.position.set(x * pitch, 0, z * pitch);
      this.lensPlate.add(hexLens);
      return { x: x * pitch, z: z * pitch, mat };
    });
    // Auxiliary RGB ring around the face.
    this.auxMat = lensMaterial(null);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.128, 0.008, 10, 48), this.auxMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = frontY;
    this.head.add(ring);

    // Haze beams and the light: in the head's frame (they do not turn with the lenses).
    this.beamOrigin = new THREE.Group();
    this.beamOrigin.position.y = frontY;
    this.head.add(this.beamOrigin);
    this.pool = [];
    for (let i = 0; i < BEYE_BEAMS; i++) {
      const beam = new Beam();
      beam.mesh.position.y = 0.011;
      this.beamOrigin.add(beam.mesh);
      this.beams.push(beam);
      this.pool.push(beam);
    }
    this.beam = this.pool[0]; // strongest image (mirror ball, emitter())
    const light = this.createLight(profile.beamAngle[1] + 30);
    if (light) this.beamOrigin.add(light);
    this.proj = null;
    this.projActive = false;
    this.optics = null;
    if (light && ctx.goboLights) {
      light.shadow.camera.near = 0.05;
      light.shadow.focus = 1;
      ctx.goboLights.register(this);
    }
    this.addLabel();
    this.label.position.y = 0.6;
    this.motor = motorLimits(profile);
    this.panAxis = createAxis();
    this.tiltAxis = createAxis();
  }

  update(s, g, dt) {
    this.lastState = s;
    const step = Math.min(0.5, dt || 0);
    this.yoke.rotation.y = THREE.MathUtils.degToRad(stepAxis(this.panAxis, s.pan, this.motor.pan, step, s.ptSpeed ?? 1));
    this.head.rotation.x = THREE.MathUtils.degToRad(stepAxis(this.tiltAxis, s.tilt, this.motor.tilt, step, s.ptSpeed ?? 1));
    const rot = s.lensRot || 0;
    this.lensPlate.rotation.y = rot;
    const n = this.count;
    const px = s.pixels || [];
    const beads = Array.from({ length: n }, (_, i) => px[i] || { color: s.color, intensity: s.intensity });
    const opt = beyeImages({ count: n, lensRot: rot, zoom: s.zoom || 0, beamAngle: s.beamAngle, narrowAngle: this.profile.beamAngle[0] });
    this.optics = opt;

    // Lens plate: each lens glows with the light that leaves through it.
    const shares = lensShares(opt, n);
    this.lenses.forEach((lens, j) => {
      const c = [0, 0, 0];
      for (const [b, w] of shares[j]) {
        const p = beads[b];
        for (let k = 0; k < 3; k++) c[k] += p.color[k] * p.intensity * w;
      }
      const m = Math.max(c[0], c[1], c[2]);
      setLens(lens.mat, m > 0 ? [c[0] / m, c[1] / m, c[2] / m] : [0, 0, 0], Math.min(1, m), 6);
    });
    const aux = px[n];
    setLens(this.auxMat, aux ? aux.color : [0, 0, 0], aux ? aux.intensity : 0, 4);

    // Projection: the image of every chip (colours of the dies, deflection, split, petals).
    this.projActive = !!(this.light && this.ctx.goboLights && s.intensity > 0.002);
    let onAxis = 0; let total = 0;
    for (const im of opt.images) { total += im.w; if (Math.hypot(im.x, im.y) < opt.radius) onAxis += im.w; }
    const amp = (1 + BEYE_SPREAD_BOOST * (total > 0 ? 1 - onAxis / total : 0)) / n;
    if (this.projActive) {
      const dies = beads.map(scaledDies);
      if (!this.proj) this.proj = new BEyeProjection();
      this.proj.request({
        key: `${beyeKey(opt, dies)}|${Math.round(opt.fieldTan * 1000)}`,
        fieldTan: opt.fieldTan,
        radius: opt.radius,
        blur: opt.blur,
        stretch: opt.stretch,
        images: opt.images.map((im) => ({ x: im.x, y: im.y, w: im.w * amp, bead: im.bead })),
        dies,
      });
    }

    // Haze beams on the strongest images, from the lens they leave through.
    const gain = this.beamGain(s.beamAngle, g, 0.75, { share: 1 / n });
    // One beam per spot: images on top of each other (lenses centred) share a cone, which
    // already shows all of them through the projection.
    const ranked = [];
    for (const r of opt.images
      .map((im) => ({ im, level: im.w * beads[im.bead].intensity }))
      .filter((x) => x.level > 0.002)
      .sort((a, b) => b.level - a.level)) {
      if (this.projActive && ranked.some((o) => Math.hypot(o.im.x - r.im.x, o.im.y - r.im.y) < opt.radius * 0.5)) continue;
      ranked.push(r);
    }
    const c = Math.cos(rot); const sn = Math.sin(rot);
    this.pool.forEach((beam, i) => {
      const r = ranked[i];
      if (!r) { beam.set(s.color, 0, 10); return; }
      const { im } = r;
      const p = beads[im.bead];
      const lens = this.lenses[im.lens];
      beam.mesh.position.x = lens.x * c + lens.z * sn;
      beam.mesh.position.z = -lens.x * sn + lens.z * c;
      beam.aim(im.x, im.y);
      if (this.projActive) {
        // The texture holds the level (w × intensity / n): the beam only scales it back.
        beam.setMap(this.proj.texture, opt.fieldTan);
        const coneTan = opt.radius * (1 + opt.stretch * Math.hypot(im.x, im.y)) * 1.15;
        // Beam.set spreads the level over the cone: the petal's length is not extra light.
        beam.set(p.color, (gain / amp) * (coneTan / (opt.radius * 1.15)), THREE.MathUtils.radToDeg(Math.atan(coneTan)) * 2);
      } else {
        beam.setMap(null);
        beam.set(p.color, p.intensity * im.w * gain, this.shape.beam, undefined, this.shape.field);
      }
    });
    this._lightState = { color: s.color, intensity: s.intensity, beamAngle: s.beamAngle };
    this.setMapped(false);
  }

  /** Called by the gobo light manager: with the projection the light is white (colours in the map). */
  setMapped(on) {
    if (!this.light || !this._lightState || !this.optics) return;
    const L = this._lightState;
    const coneDeg = Math.min(150, THREE.MathUtils.radToDeg(Math.atan(this.optics.fieldTan)) * 2);
    if (on) {
      this.updateLight(WHITE, 1, coneDeg, 150, L.beamAngle);
      this.light.angle = Math.min(Math.PI / 2.2, Math.atan(this.optics.fieldTan));
    } else {
      this.updateLight(L.color, L.intensity, coneDeg, 150, L.beamAngle);
    }
  }

  dispose() {
    if (this.ctx.goboLights) this.ctx.goboLights.unregister(this);
    if (this.proj) this.proj.dispose();
    super.dispose();
  }
}

// ------------------------------------------------------------------ LED bar / blinder (pixels)
class PixelModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const n = Math.max(1, profile.pixels || 1);
    const blinder = profile.kind === 'blinder';
    const cell = blinder ? 0.26 : 0.125;
    const length = Math.max(profile.dimensions ? profile.dimensions[0] : 0, n * cell + 0.06);
    const depth = blinder ? 0.3 : 0.09;
    const thick = blinder ? 0.12 : 0.075;
    // Aluminium profile with rounded edges, end caps and two mounting feet.
    const body = rbox(length, thick, depth, blinder ? 0.02 : 0.015);
    body.position.y = -thick / 2;
    this.root.add(body);
    for (const sx of [-1, 1]) {
      const cap = rbox(0.02, thick * 1.05, depth * 1.04, 0.006, trim());
      cap.position.set(sx * (length / 2 - 0.005), -thick / 2, 0);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, depth * 0.9), steel());
      foot.position.set(sx * (length / 2 - 0.12), -thick - 0.025, 0);
      this.root.add(cap, foot);
    }
    const back = new THREE.Mesh(new THREE.PlaneGeometry(length * 0.8, depth * 0.6), grille());
    back.rotation.x = Math.PI / 2;
    back.position.y = -thick - 0.001;
    this.root.add(back);
    this.cells = [];
    const pitch = (length - 0.06) / n;
    for (let i = 0; i < n; i++) {
      const mat = lensMaterial(blinder ? 'fresnel' : [3, 1]);
      const x = -length / 2 + 0.03 + pitch * (i + 0.5);
      let lensMesh;
      if (blinder) {
        lensMesh = new THREE.Mesh(new THREE.CircleGeometry(0.1, 32), mat);
        const cup = reflector(0.11, 0.06, alu());
        cup.position.set(x, 0.002, 0);
        this.root.add(cup);
      } else {
        lensMesh = new THREE.Mesh(new THREE.PlaneGeometry(pitch * 0.88, depth * 0.62), mat);
      }
      lensMesh.rotation.x = -Math.PI / 2;
      lensMesh.position.set(x, 0.001, 0);
      this.root.add(lensMesh);
      const beam = new Beam();
      beam.mesh.position.set(x, 0, 0);
      this.root.add(beam.mesh);
      this.beams.push(beam);
      this.cells.push({ mat, beam });
    }
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(length - 0.04, depth * 0.8), glass());
    cover.rotation.x = -Math.PI / 2;
    cover.position.y = 0.003;
    this.root.add(cover);
    const light = this.createLight(profile.beamAngle[1] + 10);
    if (light) this.root.add(light);
    this.addLabel();
    this.label.position.y = 0.3;
  }

  update(s, g) {
    const pixels = s.pixels || this.cells.map(() => ({ color: s.color, intensity: s.intensity }));
    const gain = this.beamGain(s.beamAngle, g, this.profile.kind === 'blinder' ? 0.6 : 0.55, { share: 1 / this.cells.length });
    this.cells.forEach((c, i) => {
      const p = pixels[i] || pixels[pixels.length - 1];
      setLens(c.mat, p.color, p.intensity, this.profile.kind === 'blinder' ? 8 : 5);
      c.beam.set(p.color, p.intensity * gain, this.shape.beam, undefined, this.shape.field);
    });
    this.updateLight(s.color, s.intensity, s.beamAngle + 10, this.profile.kind === 'blinder' ? 120 : 30, s.beamAngle);
  }
}

// ------------------------------------------------------------------ Retro hexagonal 7 heads
/** Front face of the retro housing (local y, nominal size); cups reach down to −0.074, bulbs sit at −0.03. */
export const RETRO_HOUSING_FRONT = -0.078;
export const RETRO_BULB_Y = -0.03;
/** Default overall width of a retro (m); profile.size overrides it (DJ Matei's "7 Vintage": ~475 mm). */
export const RETRO_DEFAULT_SIZE = 0.475;
const RETRO_NOMINAL_WIDTH = 0.6; // across the corners of the gold rim, before scaling

/** Head positions: rows of 2-3-2 (numbered left→right, top→bottom), in the face plane. */
export function hex7Layout(pitch = 0.17) {
  const h = pitch * Math.sqrt(3) / 2;
  return [
    [-pitch / 2, -h], [pitch / 2, -h],
    [-pitch, 0], [0, 0], [pitch, 0],
    [-pitch / 2, h], [pitch / 2, h],
  ];
}

/** Flat hexagon (corners on ±X) in the XZ plane facing +Y, optionally with round holes. */
function hexPlate(radius, holes = [], holeR = 0) {
  const shape = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    if (i === 0) shape.moveTo(Math.cos(a) * radius, Math.sin(a) * radius);
    else shape.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
  }
  shape.closePath();
  for (const [x, z] of holes) {
    const hole = new THREE.Path();
    hole.absarc(x, -z, holeR, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const geo = new THREE.ShapeGeometry(shape, 24);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

/** Edison-style filament: a zigzag wire between two posts, along X. */
let filamentGeo = null;
function retroFilament() {
  if (!filamentGeo) {
    const pts = [];
    for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(-0.013 + i * 0.00325, i % 2 ? 0.004 : -0.004, 0));
    filamentGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.0013, 5, false);
  }
  return filamentGeo;
}

class RetroModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const pitch = 0.17;
    const cupR = 0.074; const cupDepth = 0.074;
    const size = Number(profile.size) > 0.1 ? Number(profile.size) : RETRO_DEFAULT_SIZE;
    const k = size / RETRO_NOMINAL_WIDTH;
    this.scale = k;
    // Everything but the beams is built at nominal size inside a scaled shell.
    const shell = new THREE.Group();
    shell.scale.setScalar(k);
    this.root.add(shell);
    // Black hexagonal housing behind the cups (its front face must stay behind the cup
    // bottoms, or it hides the bulbs), black front plate with a hole per cup, gold rim.
    const body = hexBody(0.285, 0.09);
    body.position.y = RETRO_HOUSING_FRONT - 0.012;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.012 - RETRO_HOUSING_FRONT, 6, 1, true), retroGold());
    rim.rotation.y = Math.PI / 6;
    rim.position.y = (0.012 + RETRO_HOUSING_FRONT) / 2;
    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.006, 6, 6), retroGold());
    lip.rotation.set(Math.PI / 2, 0, 0);
    lip.position.y = 0.012;
    const layout = hex7Layout(pitch);
    const plate = new THREE.Mesh(hexPlate(0.296, layout, cupR + 0.003), retroFace());
    plate.position.y = 0.004;
    shell.add(body, rim, lip, plate);
    for (const sx of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.2, 0.04), steel());
      arm.position.set(sx * 0.27, -0.17, 0);
      const knob = cyl(0.022, 0.022, 0.014, rubber(), 16);
      knob.rotation.z = Math.PI / 2;
      knob.position.set(sx * 0.278, -0.09, 0);
      shell.add(arm, knob);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.008, 0.04), steel());
    bar.position.y = -0.27;
    shell.add(bar);
    this.cells = [];
    const n = Math.max(1, profile.pixels || 7);
    // LED retros (RGB + warm white): an RGB SMD ring around each filament.
    const led = profile.tungsten === false;
    this.ring = null;
    const ringN = 12;
    if (led) {
      this.ring = new THREE.InstancedMesh(new THREE.BoxGeometry(0.006, 0.002, 0.006), new THREE.MeshBasicMaterial({ color: 0xffffff }), n * ringN);
      this.ringOff = new THREE.Color(0x5a5548);
      shell.add(this.ring);
    }
    const mtx = new THREE.Matrix4();
    layout.slice(0, n).forEach(([x, z], i) => {
      // Deep gold parabolic reflector that glows with the bulb, a glass bulb and a hot filament.
      const cupMat = new THREE.MeshStandardMaterial({ color: 0xc89a3c, roughness: 0.16, metalness: 1, side: THREE.DoubleSide, emissive: 0x000000 });
      const cup = reflector(cupR, cupDepth, cupMat);
      cup.position.set(x, 0.0, z);
      const bulbGlass = new THREE.Mesh(new THREE.SphereGeometry(0.031, 20, 14), glass());
      bulbGlass.position.set(x, RETRO_BULB_Y, z);
      const neck = cyl(0.012, 0.016, 0.022, retroGold(), 16);
      neck.position.set(x, RETRO_BULB_Y - 0.035, z);
      const mat = lensMaterial();
      mat.color.setHex(0x5c4526); // tungsten-coloured wire, visible when off
      const filament = new THREE.Mesh(retroFilament(), mat);
      filament.position.set(x, RETRO_BULB_Y, z);
      filament.rotation.y = 0.5;
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.01, 10, 8), mat);
      glow.position.set(x, RETRO_BULB_Y, z);
      // Stay visible when a 3D model replaces the housing (models3d.applyModel).
      filament.userData.glow = true;
      glow.userData.glow = true;
      if (this.ring) {
        for (let j = 0; j < ringN; j++) {
          const a = (j / ringN) * Math.PI * 2;
          mtx.makeRotationY(-a).setPosition(x + Math.cos(a) * 0.033, -cupDepth * 0.62, z + Math.sin(a) * 0.033);
          this.ring.setMatrixAt(i * ringN + j, mtx);
          this.ring.setColorAt(i * ringN + j, this.ringOff);
        }
      }
      const beam = new Beam();
      beam.mesh.position.set(x * k, 0, z * k);
      shell.add(cup, bulbGlass, neck, filament, glow);
      this.root.add(beam.mesh);
      this.beams.push(beam);
      this.cells.push({ mat, cupMat, beam, level: 0, ww: 0 });
    });
    // On Scăzută / Medie the 7 overlapping cones are drawn as one (7× fewer pixels of haze).
    this.mergedBeam = new Beam();
    this.root.add(this.mergedBeam.mesh);
    this.beams.push(this.mergedBeam);
    const light = this.createLight(profile.beamAngle[1] + 15);
    if (light) this.root.add(light);
    this.addLabel();
    this.label.position.y = 0.4;
  }

  update(s, g, dt) {
    const pixels = s.pixels || this.cells.map(() => ({ color: s.color, intensity: s.intensity }));
    const tungsten = this.profile.tungsten !== false;
    const gain = this.beamGain(s.beamAngle, g, 0.5, { share: 1 / this.cells.length });
    const merge = !!this.ctx.mergeCellBeams;
    const avg = [0, 0, 0];
    let max = 0;
    const ringN = 12;
    const c3 = _ringColor;
    this.cells.forEach((c, i) => {
      const p = pixels[i] || pixels[pixels.length - 1];
      // Incandescent look: filaments heat up fast and cool down slowly,
      // and glow deep orange when dimmed.
      if (tungsten) {
        const k = p.intensity > c.level ? 14 : 5;
        c.level += (p.intensity - c.level) * Math.min(1, dt * k);
      } else {
        c.level = p.intensity;
      }
      const lvl = c.level;
      const color = tungsten ? warmShift(p.color, lvl) : p.color;
      if (p.ww != null) {
        // RGB + warm white head: warm filament and RGB ring light separately.
        setLens(c.mat, warmShift([1, 0.72, 0.4], p.ww), p.ww, 9);
      } else {
        setLens(c.mat, color, lvl, 9);
      }
      if (this.ring) {
        const rgb = p.rgb || [0, 0, 0];
        const m = Math.max(rgb[0], rgb[1], rgb[2]);
        if (m > 0.004) c3.setRGB(0.3 + rgb[0] * 6, 0.3 * (1 - m) + rgb[1] * 6, 0.3 * (1 - m) + rgb[2] * 6);
        else c3.copy(this.ringOff);
        for (let j = 0; j < ringN; j++) this.ring.setColorAt(i * ringN + j, c3);
      }
      c.cupMat.emissive.setRGB(color[0] * lvl * 0.55, color[1] * lvl * 0.55, color[2] * lvl * 0.55);
      c.beam.set(color, merge ? 0 : lvl * gain, this.shape.beam, undefined, this.shape.field);
      avg[0] += color[0] * lvl; avg[1] += color[1] * lvl; avg[2] += color[2] * lvl;
      max = Math.max(max, lvl);
    });
    if (this.ring && this.ring.instanceColor) this.ring.instanceColor.needsUpdate = true;
    const m = Math.max(avg[0], avg[1], avg[2]) || 1;
    this.mergedBeam.set([avg[0] / m, avg[1] / m, avg[2] / m], merge ? m * gain : 0, this.shape.beam, undefined, this.shape.field);
    this.updateLight([avg[0] / m, avg[1] / m, avg[2] / m], max, s.beamAngle + 15, 45, s.beamAngle);
  }
}
const _ringColor = new THREE.Color();

let faceMat = null;
function retroFace() {
  if (!faceMat) {
    faceMat = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.45, metalness: 0.4 });
    faceMat.userData.cached = true;
  }
  return faceMat;
}

let goldMat = null;
function retroGold() {
  if (!goldMat) {
    goldMat = new THREE.MeshStandardMaterial({ color: 0xc9a050, roughness: 0.3, metalness: 0.9, side: THREE.DoubleSide });
    goldMat.userData.cached = true;
  }
  return goldMat;
}

/** Dimmed filaments shift towards deep orange/red. */
function warmShift(color, level) {
  const t = 1 - Math.min(1, level * 1.4);
  return [color[0], color[1] * (1 - 0.55 * t), color[2] * (1 - 0.85 * t)];
}

// ------------------------------------------------------------------ Strobe
class StrobeModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    // Housing with a polished reflector channel and a xenon-style tube behind glass.
    const body = rbox(0.42, 0.12, 0.17, 0.02);
    body.position.y = -0.06;
    const channel = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.36, 24, 1, true, Math.PI / 2, Math.PI), alu());
    channel.rotation.z = Math.PI / 2;
    channel.position.y = -0.002;
    this.lensMat = lensMaterial();
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 16), this.lensMat);
    tube.rotation.z = Math.PI / 2;
    tube.position.y = -0.02;
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.13), glass());
    cover.rotation.x = -Math.PI / 2;
    cover.position.y = 0.002;
    this.root.add(body, channel, tube, cover, parBracket(0.44, 0.0, steel()).translateY(-0.2));
    this.flash = new THREE.PointLight(0xffffff, 0, 0, 2);
    // Candela from the data sheet, else the old brightness (1500 with decay 1.6).
    this.flashCandela = this.photo.source !== 'default' ? candelaAt(this.photo, this.photo.beam[0]) : legacyPointCandela(1500, 1.6);
    this.flash.position.y = 0.3;
    ctx.allocateLight(this.flash);
    this.root.add(this.flash);
    this.hasFlash = true;
    this.addLabel();
  }

  update(s) {
    setLens(this.lensMat, s.color, s.intensity, 12);
    this.flash.color.setRGB(s.color[0], s.color[1], s.color[2]);
    this.flash.intensity = lightIntensity(this.flashCandela, s.intensity, this.ctx.settings.lightPower);
  }

  dispose() {
    super.dispose();
    if (this.hasFlash) this.ctx.releaseLight(this.flash);
  }
}

// ------------------------------------------------------------------ Cold spark machine
class SparkModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const body = rbox(0.34, 0.24, 0.34, 0.025);
    body.position.y = 0.13;
    const top = cyl(0.045, 0.07, 0.05, alu(), 24);
    top.position.y = 0.275;
    const panel = controlPanel(0.34, fixture.address);
    panel.position.set(0, 0.13, 0.171);
    this.root.add(body, top, panel, feet(0.34, 0.34));
    for (const sx of [-1, 1]) {
      const v = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.14), grille());
      v.rotation.y = sx * Math.PI / 2;
      v.position.set(sx * 0.171, 0.13, 0);
      this.root.add(v);
    }
    this.sparks = new Particles(2500, { additive: true, hard: true });
    ctx.world.add(this.sparks.points);
    this.carry = 0;
    this.glow = new THREE.PointLight(0xffb060, 0, 0, 1.6);
    this.glow.position.y = 1;
    this.root.add(this.glow);
    ctx.allocateLight(this.glow);
    this.addLabel();
    this.label.position.y = 0.5;
  }

  update(s, g, dt) {
    const level = s.spark;
    const nozzle = this.root.localToWorld(_v1.set(0, 0.29, 0));
    if (level > 0.02) {
      const height = 0.6 + level * 4.4;
      const grav = 7;
      const v0 = Math.sqrt(2 * grav * height);
      this.carry += dt * 900;
      while (this.carry >= 1) {
        this.carry -= 1;
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * 0.35;
        const v = v0 * (0.85 + Math.random() * 0.2);
        this.sparks.spawn(nozzle.x, nozzle.y, nozzle.z, Math.cos(a) * r, v, Math.sin(a) * r, (v / grav) * (0.75 + Math.random() * 0.5), 0.03 + Math.random() * 0.025, 3.2, 2.4, 1.3);
      }
    } else {
      this.carry = 0;
    }
    this.sparks.update(dt, { gravity: 7, drag: 0.4, floor: 0 }, (i, t, o) => {
      o.alpha = t < 0.8 ? 1 : (1 - t) / 0.2;
      o.size = 1 - t * 0.5;
      o.b = 1 - t * 0.6;
      o.g = 1 - t * 0.25;
    });
    if (this.glow) this.glow.intensity = level > 0.02 ? (6 + Math.random() * 4) * level * this.ctx.settings.lightPower * 6 : 0;
  }

  dispose() {
    super.dispose();
    this.ctx.world.remove(this.sparks.points);
    this.sparks.dispose();
    if (this.glow) this.ctx.releaseLight(this.glow);
  }
}

// ------------------------------------------------------------------ Low fog / dry ice
class LowFogModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const body = rbox(0.5, 0.36, 0.6, 0.03);
    body.position.y = 0.19;
    const nozzle = rbox(0.32, 0.08, 0.1, 0.02, trim());
    nozzle.position.set(0, 0.11, 0.33);
    const top = handle(0.3);
    top.position.y = 0.37;
    const panel = controlPanel(0.4, fixture.address);
    panel.position.set(0, 0.27, 0.301);
    this.root.add(body, nozzle, top, panel, feet(0.5, 0.6));
    this.cloud = new Particles(700, { additive: false, flat: true });
    ctx.world.add(this.cloud.points);
    this.carry = 0;
    this.output = 0;
    this.addLabel();
    this.label.position.y = 0.6;
  }

  update(s, g, dt) {
    this.output += (s.fog - this.output) * Math.min(1, dt * 2);
    const out = this.output;
    if (out > 0.03) {
      const p = this.root.localToWorld(_v1.set(0, 0.1, 0.4));
      const fwd = this.root.localToWorld(_v2.set(0, 0.1, 1.4)).sub(p).normalize();
      this.carry += dt * 60 * out;
      while (this.carry >= 1) {
        this.carry -= 1;
        const side = (Math.random() - 0.5) * 1.2;
        const speed = 0.9 + Math.random() * 1.1;
        this.cloud.spawn(p.x, 0.08 + Math.random() * 0.25, p.z,
          fwd.x * speed - fwd.z * side, 0.02 + Math.random() * 0.03, fwd.z * speed + fwd.x * side,
          9 + Math.random() * 6, 0.9 + Math.random() * 0.5, 1, 1, 1);
      }
    }
    // Lit by the room: neutral grey mixed with the current color of the show.
    const sc = g.showColor;
    // Fog only shows the light that falls on it: dimmer than a lit surface, or it veils the picture.
    const lit = 0.4 + g.showLevel * 0.55;
    const tint = [(0.45 + sc[0] * 0.55) * lit, (0.45 + sc[1] * 0.55) * lit, (0.45 + sc[2] * 0.55) * lit];
    this.cloud.update(dt, { drag: 0.35, floor: 0.05 }, (i, t, o) => {
      o.alpha = Math.min(1, t * 8) * (1 - t) * 0.3;
      o.size = 1 + t * 2.6;
      o.r = tint[0]; o.g = tint[1]; o.b = tint[2];
    });
  }

  dispose() {
    super.dispose();
    this.ctx.world.remove(this.cloud.points);
    this.cloud.dispose();
  }
}

// ------------------------------------------------------------------ Laser
class LaserModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    const body = rbox(0.26, 0.2, 0.12, 0.015);
    body.position.y = -0.1;
    for (let i = 0; i < 7; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.16, 0.04), alu());
      fin.position.set(-0.09 + i * 0.03, -0.1, -0.08);
      this.root.add(fin);
    }
    this.lensMat = lensMaterial();
    const aperture = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.03), this.lensMat);
    aperture.rotation.x = -Math.PI / 2;
    aperture.position.y = 0.001;
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.06), glass());
    win.rotation.x = -Math.PI / 2;
    win.position.y = 0.002;
    this.root.add(body, aperture, win);
    this.lasers = [];
    for (let i = 0; i < 24; i++) {
      const b = new Beam();
      b.mesh.rotation.order = 'YXZ';
      this.root.add(b.mesh);
      this.beams.push(b);
      this.lasers.push(b);
    }
    this.phase = 0;
    this.addLabel();
    this.label.position.y = 0.3;
  }

  update(s, g, dt) {
    this.phase += dt * (0.6 + s.laserSpin);
    const on = s.intensity;
    setLens(this.lensMat, s.color, on, 10);
    const spread = THREE.MathUtils.degToRad(Math.max(5, s.beamAngle));
    const gain = on * (0.25 + g.rawHaze * 2.2);
    const ph = this.phase;
    const pattern = s.laserPattern % LASER_PATTERNS;
    const count = [16, 24, 18, 12, 1][pattern];
    this.lasers.forEach((b, i) => {
      if (i >= count || on < 0.01) { b.set(s.color, 0, 0.3); return; }
      const k = count > 1 ? i / (count - 1) : 0.5;
      const r = b.mesh.rotation;
      switch (pattern) {
        case 0: // scanning fan
          r.set(Math.sin(ph * 1.3) * spread * 0.35, 0, (k - 0.5) * spread);
          break;
        case 1: // liquid sky: wavy sheet
          r.set(Math.sin(ph * 2 + i * 0.45) * 0.06, 0, (k - 0.5) * spread);
          break;
        case 2: // rotating cone
          r.set(spread * 0.5, (i / count) * Math.PI * 2 + ph, 0);
          break;
        case 3: // pulsing tunnel
          r.set(spread * (0.15 + 0.12 * Math.sin(ph * 3)), (i / count) * Math.PI * 2 - ph * 1.5, 0);
          break;
        default: // single beam drawing a figure-8
          r.set(Math.sin(ph * 1.7) * spread * 0.5, 0, Math.sin(ph * 0.85) * spread * 0.5);
      }
      b.set(s.color, gain, 0.35, 30, 0.42); // a laser: crisp, almost no skirt
    });
  }
}

// ------------------------------------------------------------------ Fog machine
class FogModel extends BaseModel {
  constructor(fixture, profile, ctx) {
    super(fixture, profile, ctx);
    this.hazer = profile.style === 'entour';
    if (this.hazer) {
      // ADJ Entour Faze, real size: the haze leaves the front nozzle.
      const ef = entourFaze(fixture.address);
      this.root.add(ef.group);
      this.nozzle = ef.nozzle;
    } else {
      // Generic fog machine: rounded box, top handle, front fan + nozzle, LCD at the back.
      const body = rbox(0.27, 0.22, 0.42, 0.025);
      body.position.y = 0.12;
      const top = handle(0.2);
      top.rotation.y = Math.PI / 2;
      top.position.y = 0.23;
      const fan = new THREE.Mesh(new THREE.CircleGeometry(0.075, 32), grille());
      fan.position.set(0.035, 0.12, 0.211);
      const nozzle = cyl(0.022, 0.03, 0.04, rubber(), 16);
      nozzle.rotation.x = Math.PI / 2;
      nozzle.position.set(-0.08, 0.12, 0.225);
      const panel = controlPanel(0.27, fixture.address);
      panel.rotation.y = Math.PI;
      panel.position.set(0, 0.15, -0.211);
      this.root.add(body, top, fan, nozzle, panel, feet(0.27, 0.42));
      this.nozzle = new THREE.Vector3(-0.08, 0.12, 0.245);
    }
    // Puffs: soft sprites that grow and fade while the machine is firing.
    this.puffs = [];
    const tex = ctx.puffTexture;
    const count = this.hazer ? 32 : 14; // a hazer's plume is a continuous, thin stream
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false, color: 0x9aa0aa });
      const sp = new THREE.Sprite(mat);
      sp.raycast = () => {};
      sp.userData.t = i / count;
      this.root.add(sp);
      this.puffs.push(sp);
    }
    this.output = 0;
    this.addLabel();
  }

  update(s, g, dt) {
    this.output += (s.fog - this.output) * Math.min(1, dt * 3);
    for (const p of this.puffs) {
      p.userData.t += dt * 0.35;
      if (p.userData.t > 1) p.userData.t -= 1;
      const t = p.userData.t;
      const n = this.nozzle;
      if (this.hazer) {
        // Haze: a thin jet from the nozzle that widens into a soft, faint cloud.
        p.position.set(n.x + Math.sin(t * 5 + p.id * 0.7) * 0.18 * t * t, n.y + t * t * 0.8, n.z + 0.02 + t * 2.6);
        const size = 0.09 + t * 0.9 + t * t * 1.1; // overlapping puffs: one continuous plume
        p.scale.set(size, size * 0.85, 1);
        p.material.opacity = this.output * 0.16 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.12 + t)), 0.5) * (1 - t * 0.6);
      } else {
        p.position.set(n.x + 0.08 + Math.sin(t * 9 + p.id) * 0.15 * t, n.y + 0.03 + t * 0.6, n.z - 0.045 + t * 2.4);
        const size = 0.2 + t * 2.2;
        p.scale.set(size, size, 1);
        p.material.opacity = this.output * 0.35 * Math.sin(Math.PI * t);
      }
    }
  }
}

export function createFixtureModel(fixture, profile, ctx) {
  const model = createProcedural(fixture, profile, ctx);
  if (profile.model) applyModel(model, profile).catch((err) => console.warn('Model 3D:', err.message));
  return model;
}

function createProcedural(fixture, profile, ctx) {
  switch (profile.kind) {
    case 'moving': return profile.style === 'beye' ? new BEyeModel(fixture, profile, ctx) : new MovingHeadModel(fixture, profile, ctx);
    case 'bar': case 'blinder': return new PixelModel(fixture, profile, ctx);
    case 'retro': return new RetroModel(fixture, profile, ctx);
    case 'spark': return new SparkModel(fixture, profile, ctx);
    case 'lowfog': return new LowFogModel(fixture, profile, ctx);
    case 'laser': return new LaserModel(fixture, profile, ctx);
    case 'strobe': return new StrobeModel(fixture, profile, ctx);
    case 'fog': return new FogModel(fixture, profile, ctx);
    default: return new ParModel(fixture, profile, ctx);
  }
}
