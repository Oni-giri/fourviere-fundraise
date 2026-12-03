import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/*
 * A little life around the basilica: a wedding coming out of the porch (the couple on the top step, guests in a
 * semicircle at the foot of the steps, a photographer), and visitors on the esplanade and the belvedere terrace.
 * Simple stylised figures in the spirit of the façade statues, slightly larger than life (×1.3) so they read from
 * the default view. All static figures are one merged mesh; the confetti is a small Points burst animated in the shader.
 */
const T = THREE;
const S = 1.3;                                    // figures are drawn a little larger than life

// heights of the façade steps (see buildFacade): porch floor 3.6 m, 22 steps from z = 34 to 41.2
const FL = 3.6, Z0 = 34.0, RUN = 7.2 / 22, RISE = FL / 22;
const stepY = (z) => (z < Z0 ? FL : z > Z0 + 7.2 ? 0 : FL - Math.floor((z - Z0) / RUN) * RISE);

function coloured(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo; ['uv', 'uv1'].forEach((a) => g.deleteAttribute(a));
  const c = new T.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new T.BufferAttribute(a, 3)); return g;
}

export function buildPeople(scene, q) {
  let seed = 31; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const parts = [], arms = [], m = new T.Matrix4(), e = new T.Euler(), qt = new T.Quaternion(), v = new T.Vector3(), sc = new T.Vector3(S, S, S);
  const put = (geo, hex, x, y, z, yaw, dx, dy, dz) => {             // a part of a figure, in the figure's local frame (metres, ×S)
    const g = coloured(geo, hex);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    v.set(x + (dx * c + dz * s) * S, y + dy * S, z + (-dx * s + dz * c) * S); e.set(0, yaw, 0); qt.setFromEuler(e);
    m.compose(v, qt, sc); g.applyMatrix4(m); parts.push(g);
  };
  const SKIN = [0xE8C2A4, 0xC99872, 0x9C6B4B, 0xF0D2BC, 0x7A5038];
  const HAIR = [0x2B2420, 0x5A3E2B, 0x8A6A45, 0x1C1A1A, 0xB8B0A6];
  const CLOTH = [0x2E3A52, 0x5B6573, 0xB9A58C, 0x7A3E45, 0x8E9F86, 0x6F8CA6, 0x2A2A2E, 0xC9B9A6, 0x4E5D4A, 0x9C7B8E];
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  // a person: legs/skirt, torso, arms, head with hair
  const person = (x, y, z, yaw, o) => {
    o = o || {};
    const top = o.top || pick(CLOTH), low = o.low || pick(CLOTH), skin = o.skin || pick(SKIN), hair = o.hair || pick(HAIR);
    if (o.dress) put(new T.ConeGeometry(o.wide || 0.32, 0.95, 8), o.dressCol || top, x, y, z, yaw, 0, 0.475, 0);
    else { put(new T.CylinderGeometry(0.075, 0.07, 0.85, 5), low, x, y, z, yaw, -0.09, 0.425, 0); put(new T.CylinderGeometry(0.075, 0.07, 0.85, 5), low, x, y, z, yaw, 0.09, 0.425, 0); }
    put(new T.CylinderGeometry(0.17, 0.15, 0.6, 7), o.dress ? (o.dressCol || top) : top, x, y, z, yaw, 0, 1.15, 0);
    [-1, 1].forEach((sd) => {
      if (!o.cheer) { put(new T.CylinderGeometry(0.05, 0.05, 0.6, 4), o.dress ? (o.dressCol || top) : top, x, y, z, yaw, sd * 0.22, 1.12, o.armsFwd ? 0.12 : 0); return; }
      // a cheering arm: kept apart, it swings up around the shoulder in the vertex shader (Basilica drives uCheer during the confetti)
      put(new T.CylinderGeometry(0.05, 0.05, 0.6, 4), o.dress ? (o.dressCol || top) : top, x, y, z, yaw, sd * 0.22, 1.12, 0);
      const g = parts.pop(), n = g.attributes.position.count, c = Math.cos(yaw), sn = Math.sin(yaw);
      const px = x + (sd * 0.22 * c) * S, pz = z + (-sd * 0.22 * sn) * S, py = y + 1.42 * S, ph = rnd() * 6.28, amp = 2.2 + rnd() * 0.6;
      const piv = new Float32Array(n * 3), ax = new Float32Array(n * 3), pa = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { piv.set([px, py, pz], i * 3); ax.set([sn * sd, 0, c * sd], i * 3); pa.set([ph, amp], i * 2); }
      g.setAttribute('aPivot', new T.BufferAttribute(piv, 3)); g.setAttribute('aAxis', new T.BufferAttribute(ax, 3)); g.setAttribute('aPA', new T.BufferAttribute(pa, 2));
      arms.push(g);
    });
    put(new T.SphereGeometry(0.12, 7, 5), skin, x, y, z, yaw, 0, 1.6, 0);
    put(new T.SphereGeometry(0.125, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2), hair, x, y, z, yaw, 0, 1.62, -0.01);
    return { top, skin };
  };
  // --- the wedding ---
  const cz = Z0 + 0.15;                                             // the couple on the top step, facing the esplanade (+z)
  person(-0.42, FL, cz, 0, { dress: true, dressCol: 0xFBF8F2, wide: 0.55, skin: 0xF2D6C4, hair: 0xE0BE72, armsFwd: true });   // the bride
  put(new T.ConeGeometry(0.2, 0.9, 7), 0xFFFFFF, -0.42, FL, cz, 0, 0, 1.3, -0.12);                            // her veil
  put(new T.SphereGeometry(0.11, 6, 4), 0xE9A9B5, -0.42, FL, cz, 0, 0, 1.0, 0.25);                            // bouquet
  person(0.42, FL, cz, 0, { top: 0x23283A, low: 0x23283A, hair: 0x2B2420 });                                  // the groom
  put(new T.BoxGeometry(0.12, 0.28, 0.02), 0xFFFFFF, 0.42, FL, cz, 0, 0, 1.32, 0.16);                         // his shirt
  // guests: a semicircle at the foot of the steps (clear of the crypt porch), a few lining the steps, facing the couple
  for (let k = 0; k < 16; k++) {
    const a = -1.25 + 2.5 * k / 15, r = 9.5 + rnd() * 2.2, x = Math.sin(a) * r * 1.15, z = 41.6 + Math.cos(a) * r * 0.45 + rnd() * 0.8;
    if (Math.abs(x) < 2.6 && z < 42.5) continue;
    person(x, 0, z, Math.atan2(-x, cz - z) + (rnd() - 0.5) * 0.3, { dress: rnd() < 0.45, cheer: rnd() < 0.8 });
  }
  [[-5.5, 36.0], [-7.6, 37.4], [6.2, 36.6], [8.1, 38.2], [-9.4, 39.0], [5.0, 38.9]].forEach(([x, z]) =>
    person(x, stepY(z), z, Math.atan2(-x * 0.6, cz - z) + Math.PI, { dress: rnd() < 0.5, cheer: true }));
  // the photographer, crouching a little lower on the esplanade, camera raised
  person(0.8, 0, 47.5, Math.PI, { top: 0x3A3A3A, low: 0x3A3A3A, armsFwd: true });
  put(new T.BoxGeometry(0.18, 0.12, 0.12), 0x111111, 0.8, 0, 47.5, Math.PI, 0, 1.45, 0.2);
  // --- visitors ---
  for (let k = 0; k < 20; k++) {                                    // on the esplanade, in ones and twos, some taking photos
    const x = (rnd() - 0.5) * 50, z = 50 + rnd() * 22; if (Math.abs(x) < 12 && z < 52) continue;
    const yaw = rnd() * 6.28, photo = rnd() < 0.3;
    person(x, 0, z, yaw, { dress: rnd() < 0.35, armsFwd: photo });
    if (rnd() < 0.4) person(x + Math.cos(yaw) * 0.7, 0, z - Math.sin(yaw) * 0.7, yaw + (rnd() - 0.5) * 0.4, { dress: rnd() < 0.5 });
  }
  for (let k = 0; k < 9; k++) person(-12 - rnd() * 26, 0, -43.2 + rnd() * 1.2, Math.PI + (rnd() - 0.5) * 0.8, { dress: rnd() < 0.4, armsFwd: rnd() < 0.4 });   // at the belvedere's balustrade, looking at the view
  const g = mergeGeometries(parts); parts.forEach((p) => p.dispose()); g.computeVertexNormals();
  const crowd = new T.Mesh(g, new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true }));
  crowd.castShadow = true; crowd.receiveShadow = false; crowd.matrixAutoUpdate = false; scene.add(crowd);
  // the cheering arms: rotated about the shoulder (Rodrigues) by an angle that pumps while uCheer is up
  const uT = { value: 0 }, uCheer = { value: 0 };
  if (arms.length) {
    const ag = mergeGeometries(arms); arms.forEach((a) => a.dispose());
    const am = new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true });
    am.onBeforeCompile = (sh) => {
      sh.uniforms.uT = uT; sh.uniforms.uCheer = uCheer;
      sh.vertexShader = 'attribute vec3 aPivot; attribute vec3 aAxis; attribute vec2 aPA; uniform float uT; uniform float uCheer;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        'vec3 transformed = vec3(position); { float a = uCheer * aPA.y * (0.82 + 0.18 * sin(uT * 7.0 + aPA.x)); vec3 k = normalize(aAxis); vec3 v = transformed - aPivot; transformed = aPivot + v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }');
    };
    am.customProgramCacheKey = () => 'cheer';
    const armMesh = new T.Mesh(ag, am); armMesh.frustumCulled = false; armMesh.matrixAutoUpdate = false; scene.add(armMesh);
  }
  // --- confetti over the couple: one burst every now and then (animated in the shader, see Basilica.confettiStep) ---
  let confetti = null;
  if (q.birds > 0) {
    const n = 260, a1 = new Float32Array(n * 3), a2 = new Float32Array(n * 3), cols = [[1, 1, 1], [1, 0.95, 0.82], [0.98, 0.86, 0.9], [0.96, 0.92, 0.7]];
    for (let i = 0; i < n; i++) {
      const ang = rnd() * 6.28, sp = 0.6 + rnd() * 2.6; a1[i * 3] = Math.cos(ang) * sp; a1[i * 3 + 1] = 1.4 + rnd() * 2.4; a1[i * 3 + 2] = Math.sin(ang) * sp + 0.9;
      const c = cols[i % 4]; a2[i * 3] = c[0]; a2[i * 3 + 1] = c[1]; a2[i * 3 + 2] = c[2];
    }
    const pg = new T.BufferGeometry(); pg.setAttribute('position', new T.Float32BufferAttribute(new Float32Array(n * 3), 3));
    pg.setAttribute('aV', new T.BufferAttribute(a1, 3)); pg.setAttribute('aC', new T.BufferAttribute(a2, 3));
    const uT = { value: 0 }, uOp = { value: 0 };
    const mat = new T.ShaderMaterial({
      uniforms: { uT, uOp, uO: { value: new T.Vector3(0, FL + 2.5 * S, cz + 0.3) } }, transparent: true, depthWrite: false,
      vertexShader: 'attribute vec3 aV; attribute vec3 aC; uniform float uT; uniform vec3 uO; varying vec3 vC; varying float vF; void main(){ float t = uT; vec3 p = uO + vec3(aV.x, 0.0, aV.z) * (1.0 - exp(-2.2 * t)) + vec3(0.0, aV.y * (1.0 - exp(-3.0 * t)) - 0.9 * t, 0.0); p.x += sin(t * 3.0 + aV.x * 7.0) * 0.25; p.z += cos(t * 2.6 + aV.z * 5.0) * 0.25; p.y = max(p.y, 0.05); vec4 mv = modelViewMatrix * vec4(p, 1.0); vC = aC; vF = 0.6 + 0.4 * sin(t * 9.0 + aV.y * 20.0); gl_PointSize = 16.0 * (60.0 / -mv.z); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform float uOp; varying vec3 vC; varying float vF; void main(){ vec2 d = abs(gl_PointCoord - 0.5); if (d.x > 0.32 || d.y > 0.16) discard; gl_FragColor = vec4(vC * vF, uOp); }',
    });
    const pts = new T.Points(pg, mat); pts.frustumCulled = false; pts.visible = false; scene.add(pts);
    confetti = { pts, uT, uOp };
  }
  return { crowd, confetti, cheer: { uT, uCheer } };
}
