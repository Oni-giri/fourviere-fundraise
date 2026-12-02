import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/*
 * Static scenery around the basilica: sky dome, hilltop, lawn, paving, belvedere terrace and balustrade,
 * lamps, trees, soft contact shadow. Everything static is baked per material (flat colours in vertex colours)
 * into a handful of meshes, the trees are one InstancedMesh: ~30 draw calls became 8.
 */
const T = THREE;
const tmp = new T.Object3D();

// bake a primitive into world space with a flat vertex colour (null = no colour attribute)
function bake(geo, hex, x, y, z, rx, ry, rz) {
  const g = geo.clone();
  ['uv', 'uv1', 'uv2'].forEach((a) => g.deleteAttribute(a)); g.clearGroups();
  tmp.position.set(x, y, z); tmp.rotation.set(rx || 0, ry || 0, rz || 0); tmp.scale.set(1, 1, 1); tmp.updateMatrix();
  g.applyMatrix4(tmp.matrix);
  if (hex !== null) {
    const c = new T.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new T.BufferAttribute(a, 3));
  }
  return g;
}
// the steep flanks of the hill are wooded (darker green), fading back to the plain at the bottom
function wooded(g) {
  const pos = g.attributes.position, col = g.attributes.color, a = new T.Color(0xBFCDA8), b = new T.Color(0x7E9A68), c = new T.Color();
  for (let i = 0; i < pos.count; i++) { const y = pos.getY(i), k = Math.min(1, Math.max(0, (-y - 20) / 14)) * (1 - Math.min(1, Math.max(0, (-y - 88) / 10)) * 0.5); c.copy(a).lerp(b, k); col.setXYZ(i, c.r, c.g, c.b); }
  return g;
}
function join(parts, mat, scene, shadows) {
  const g = mergeGeometries(parts); parts.forEach((p) => p.dispose());
  const m = new T.Mesh(g, mat); m.receiveShadow = !!shadows; m.matrixAutoUpdate = false; scene.add(m); return m;
}

// q: the active quality tier (trees, treeDetail). Returns the sky material (dimmed by the selection FX).
export function buildScenery(scene, q) {
  // sky: golden-hour gradient with a warm glow towards the sun; at night a deep blue with a few stars (uNight 0…1)
  const skyMat = new T.ShaderMaterial({
    uniforms: { uDim: { value: 0 }, uNight: { value: 0 }, uSun: { value: new T.Vector3(0, 0.3, 1).normalize() } }, side: T.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: [
      'uniform float uDim; uniform float uNight; uniform vec3 uSun; varying vec3 vD;',
      'float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }',
      'void main(){ vec3 d = normalize(vD); float y = d.y;',
      '  vec3 c = mix(vec3(0.985, 0.915, 0.83), vec3(0.62, 0.75, 0.9), smoothstep(0.0, 0.5, y));',
      '  float sg = pow(max(dot(d, uSun), 0.0), 5.0) * (1.0 - smoothstep(0.0, 0.45, y)); c += vec3(0.22, 0.13, 0.03) * sg;',
      '  vec3 n = mix(vec3(0.12, 0.17, 0.3), vec3(0.02, 0.035, 0.09), smoothstep(0.0, 0.6, y));',
      '  float st = step(0.9975, hash(floor(d * 900.0))) * smoothstep(0.06, 0.35, y); n += vec3(0.75, 0.78, 0.85) * st;',
      '  c = mix(c, n, uNight); c = mix(c, c * vec3(0.86, 0.89, 0.93), uDim); gl_FragColor = vec4(c, 1.0); }'].join('\n')
  });
  scene.add(new T.Mesh(new T.SphereGeometry(900, 32, 16), skyMat));
  scene.background = null;
  const vcol = () => new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const HX = 5, HZ = 8, H = -Math.PI / 2;
  const prof = [[0, 0], [70, 0], [76, -1.6], [88, -8], [102, -16], [118, -22], [136, -25.5], [168, -27], [182, -44], [196, -66], [212, -86], [232, -96], [300, -98]];
  const hillY = (r) => { for (let i = 1; i < prof.length; i++) if (r <= prof[i][0]) { const [r0, y0] = prof[i - 1], [r1, y1] = prof[i]; return y0 + (y1 - y0) * (r - r0) / (r1 - r0); } return -98; };
  const PAVING = 0xECE7DE, RAIL = 0xF3EEE4, LAMP = 0x2A3644;
  // ground that receives the sun shadows: hill, lawn, paved footprint, esplanade, belvedere terrace
  const TA = Math.PI / 2 + 0.25, TL = Math.PI - 0.5, TR = 19;
  const ground = [
    wooded(bake(new T.LatheGeometry(prof.map(([r, y]) => new T.Vector2(r, y)).reverse(), 64), 0xBFCDA8, HX, -0.06, HZ)),
    bake(new T.CircleGeometry(70, 64), 0xD9DFCB, HX, -0.04, HZ, H),
    bake(new T.PlaneGeometry(62, 104), PAVING, 4, 0, -2, H),
    bake(new T.PlaneGeometry(64, 30), PAVING, 0, 0.01, 60, H),
    bake(new T.RingGeometry(10.6, TR, 48, 1, TA - Math.PI / 2, TL), PAVING, 0, 0.02, -36.5, H),
  ];
  const groundMat = vcol(); join(ground, groundMat, scene, true);
  // low horizon plane (unlit)
  const lowMat = new T.MeshBasicMaterial({ color: 0xE6E2D6 });
  const low = new T.Mesh(new T.CircleGeometry(900, 48), lowMat); low.rotation.x = H; low.position.y = -98.1; scene.add(low);
  // paving joints on the esplanade
  const joints = []; for (let i = -32; i <= 32; i += 4) joints.push(i, 0.03, 45, i, 0.03, 75); for (let j = 45; j <= 75; j += 4) joints.push(-32, 0.03, j, 32, 0.03, j);
  const jg = new T.BufferGeometry(); jg.setAttribute('position', new T.Float32BufferAttribute(joints, 3));
  const jointMat = new T.LineBasicMaterial({ color: 0xC9C2B6, transparent: true, opacity: 0.5 });
  scene.add(new T.LineSegments(jg, jointMat));
  // props: lamp posts and roofs, balustrade rail and posts (one mesh, no shadow reception)
  const props = [];
  const poleG = new T.CylinderGeometry(0.12, 0.18, 4.2, 8), roofG = new T.ConeGeometry(0.45, 0.4, 4), glassG = new T.BoxGeometry(0.55, 0.7, 0.55), glass = [];
  [-28, 28].forEach((lx) => [48, 58, 68].forEach((lz) => {
    props.push(bake(poleG, LAMP, lx, 2.1, lz), bake(roofG, LAMP, lx, 5.05, lz, 0, Math.PI / 4));
    glass.push(bake(glassG, null, lx, 4.5, lz));
  }));
  props.push(bake(new T.TorusGeometry(TR, 0.16, 6, 64, TL), RAIL, 0, 1.15, -36.5, H, 0, TA - Math.PI / 2));
  const nPost = 46, postG = new T.CylinderGeometry(0.13, 0.17, 1.1, 6);
  for (let i = 0; i < nPost; i++) { const a = (TA - Math.PI / 2) + TL * (i / (nPost - 1)); props.push(bake(postG, RAIL, Math.cos(a) * TR, 0.55, -36.5 - Math.sin(a) * TR)); }
  join(props, vcol(), scene, false);
  const glassMat = new T.MeshLambertMaterial({ color: 0xFFF2CF, emissive: 0x6b5a2a });
  join(glass, glassMat, scene, false);
  [poleG, roofG, glassG, postG].forEach((g) => g.dispose());
  // trees on the slopes and around the sides, kept clear of the portal and the towers (a prefix of the same random sequence on every tier)
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const nT = q.trees, trees = new T.InstancedMesh(new T.IcosahedronGeometry(1, q.treeDetail), new T.MeshLambertMaterial({ color: 0xffffff }), nT);
  const greens = [0x7FA36A, 0x6C9460, 0x93B37A, 0x5F8758].map((c) => new T.Color(c));
  let placed = 0, guard = 0;
  while (placed < nT && guard++ < 4000) {
    const a = rnd() * Math.PI * 2, r = 52 + rnd() * 70, tx = HX + Math.sin(a) * r, tz = HZ + Math.cos(a) * r;
    if (Math.abs(a) < 0.75 || Math.abs(a - Math.PI * 2) < 0.75) continue;          // keep the esplanade side open
    if (tx > -26 && tx < 42 && tz > -60 && tz < 80) continue;                       // keep clear of the building and terrace
    const sc = 2.6 + rnd() * 3.4, ty = hillY(r) + sc * 0.8;
    tmp.position.set(tx, ty, tz); tmp.scale.set(sc * (0.9 + rnd() * 0.3), sc * (0.85 + rnd() * 0.4), sc * (0.9 + rnd() * 0.3)); tmp.rotation.set(0, rnd() * 6.28, 0); tmp.updateMatrix();
    trees.setMatrixAt(placed, tmp.matrix); trees.setColorAt(placed, greens[Math.floor(rnd() * greens.length)]); placed++;
  }
  trees.count = placed; trees.matrixAutoUpdate = false; scene.add(trees);
  // woods on the steep flanks of the hill: smaller, coarser trees (seen from afar: entrance, overview)
  const nF = q.flankTrees, flank = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0), trees.material, nF);
  for (let i = 0; i < nF; i++) {
    const a = rnd() * Math.PI * 2, r = 128 + rnd() * 98, tx = HX + Math.sin(a) * r, tz = HZ + Math.cos(a) * r, sc = 3.5 + rnd() * 3;
    tmp.position.set(tx, hillY(r) + sc * 0.6, tz); tmp.scale.set(sc * (0.9 + rnd() * 0.3), sc * (0.8 + rnd() * 0.4), sc * (0.9 + rnd() * 0.3)); tmp.rotation.set(0, rnd() * 6.28, 0); tmp.updateMatrix();
    flank.setMatrixAt(i, tmp.matrix); flank.setColorAt(i, greens[Math.floor(rnd() * greens.length)]);
  }
  flank.matrixAutoUpdate = false; scene.add(flank);
  // soft contact shadow under the building (stays on every tier; on 'low' it is the only shadow)
  const sc2 = document.createElement('canvas'); sc2.width = sc2.height = 128; const s2 = sc2.getContext('2d');
  const sgr = s2.createRadialGradient(64, 64, 8, 64, 64, 64); sgr.addColorStop(0, 'rgba(40,48,60,.2)'); sgr.addColorStop(0.6, 'rgba(40,48,60,.09)'); sgr.addColorStop(1, 'rgba(40,48,60,0)');
  s2.fillStyle = sgr; s2.fillRect(0, 0, 128, 128);
  const shadow = new T.Mesh(new T.PlaneGeometry(78, 126), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sc2), transparent: true, depthWrite: false }));
  shadow.rotation.x = H; shadow.position.set(5, 0.05, -4); scene.add(shadow);
  const city = buildLyon(scene, q, hillY, HX, HZ);
  // day ↔ night (n = 0…1): sky, the plain far below, lamp glass, the city and its lights
  const cLow = [new T.Color(0xE6E2D6), new T.Color(0x0E1628)], cJoint = [new T.Color(0xC9C2B6), new T.Color(0x232C40)], cTree = [new T.Color(0xFFFFFF), new T.Color(0x56647A)], cGround = new T.Color(0x6A7486), cGlass = [new T.Color(0x6b5a2a), new T.Color(0xFFC060)];
  const setNight = (n) => {
    skyMat.uniforms.uNight.value = n;
    lowMat.color.copy(cLow[0]).lerp(cLow[1], n);
    glassMat.emissive.copy(cGlass[0]).lerp(cGlass[1], n);
    jointMat.color.copy(cJoint[0]).lerp(cJoint[1], n);
    groundMat.color.copy(cTree[0]).lerp(cGround, n);
    trees.material.color.copy(cTree[0]).lerp(cTree[1], n);
    city.setNight(n);
  };
  return { skyMat, setNight };
}

/*
 * Lyon below the hill, kept faint and cheap: low-poly houses (one InstancedMesh, count per tier) that fade into the fog,
 * the Saône as a soft ribbon at the foot of the hill (east of the apse, i.e. towards −z), the metal tower of Fourvière
 * north-east of the basilica, and warm points of light that only show at night.
 */
function buildLyon(scene, q, hillY, HX, HZ) {
  let seed = 101; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const Y0 = -98;
  const riverZ = (x) => -345 + 26 * Math.sin(x / 160 + 0.6) + 10 * Math.sin(x / 61);
  // house: a gabled block 1 × 1 × 1 (+ roof 0.4), walls cream, roof terracotta, base at y = 0
  const hs = new T.Shape(); hs.moveTo(-0.5, 0); hs.lineTo(0.5, 0); hs.lineTo(0.5, 1); hs.lineTo(0, 1.4); hs.lineTo(-0.5, 1); hs.closePath();
  const hg0 = new T.ExtrudeGeometry(hs, { depth: 1, bevelEnabled: false }); hg0.translate(0, 0, -0.5);
  const hg = hg0.index ? hg0.toNonIndexed() : hg0; if (hg !== hg0) hg0.dispose(); ['uv', 'uv1'].forEach((a) => hg.deleteAttribute(a)); hg.clearGroups();
  { const pos = hg.attributes.position, nrm = hg.attributes.normal, col = new Float32Array(pos.count * 3), wall = new T.Color(0xEDE3D1), roof = new T.Color(0xC27A55);
    for (let i = 0; i < pos.count; i += 3) { const c = nrm.getY(i) > 0.3 ? roof : wall; for (let k = 0; k < 3; k++) { col[(i + k) * 3] = c.r; col[(i + k) * 3 + 1] = c.g; col[(i + k) * 3 + 2] = c.b; } }
    hg.setAttribute('color', new T.BufferAttribute(col, 3)); }
  const houseMat = new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const houses = new T.InstancedMesh(hg, houseMat, q.roofs);
  const tints = [0xFFFFFF, 0xF4E6CF, 0xFFF1E0, 0xE8DCCB, 0xF7E3C4].map((c) => new T.Color(c));
  const lights = [];
  let n = 0, guard = 0;
  while (n < q.roofs && guard++ < q.roofs * 6) {
    // denser towards the city centre across the river (−z), sparser on the far sides
    const a = rnd() * Math.PI * 2, r = 236 + Math.pow(rnd(), 1.3) * 330;
    const x = HX + Math.sin(a) * r, z = HZ + Math.cos(a) * r;
    if (z > -60 && rnd() < 0.65) continue;
    if (Math.abs(z - riverZ(x)) < 26) continue;
    const blockYaw = Math.round(x / 90 + z / 130) * 0.35, w = 7 + rnd() * 9, d = 7 + rnd() * 8, h = 7 + rnd() * 10;
    tmp.position.set(x, Y0, z); tmp.rotation.set(0, blockYaw + (rnd() < 0.5 ? 0 : Math.PI / 2), 0); tmp.scale.set(w, h, d); tmp.updateMatrix();
    houses.setMatrixAt(n, tmp.matrix); houses.setColorAt(n, tints[Math.floor(rnd() * tints.length)]); n++;
    if (lights.length / 3 < q.cityLights) lights.push(x + (rnd() - 0.5) * w, Y0 + h * 1.4 + 1, z + (rnd() - 0.5) * d);
  }
  houses.count = n; houses.matrixAutoUpdate = false; scene.add(houses);
  // the Saône: a soft ribbon with quays, lamps along both banks at night
  const RX0 = -760, RX1 = 760, seg = 64, rv = [], ri = [];
  for (let i = 0; i <= seg; i++) { const x = RX0 + (RX1 - RX0) * i / seg, z = riverZ(x); rv.push(x, Y0 + 0.15, z - 16, x, Y0 + 0.15, z + 16); if (i < seg) { const b = i * 2; ri.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); } }
  for (let i = 0; i <= seg && lights.length / 3 < q.cityLights + 120; i += 1) { const x = RX0 + (RX1 - RX0) * i / seg; [-19, 19].forEach((o) => lights.push(x, Y0 + 2, riverZ(x) + o)); }
  const rg = new T.BufferGeometry(); rg.setAttribute('position', new T.Float32BufferAttribute(rv, 3)); rg.setIndex(ri); rg.computeVertexNormals();
  const riverMat = new T.MeshLambertMaterial({ color: 0x9DB3BC, emissive: 0x1d2a33 });
  const river = new T.Mesh(rg, riverMat); river.matrixAutoUpdate = false; scene.add(river);
  // the metal tower (Tour métallique, 1894): slim lattice frustum with a platform and a mast, north-east of the basilica
  const parts = [], mx = -52, mz = -30, my = hillY(Math.hypot(mx - HX, mz - HZ)) - 0.2;
  const beam = (a, b, t) => { const v = new T.Vector3().subVectors(b, a), g = new T.BoxGeometry(t, v.length(), t); g.translate(0, v.length() / 2, 0);
    const m = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), v.clone().normalize())).setPosition(a);
    g.applyMatrix4(m); const ng = g.toNonIndexed(); g.dispose(); ['uv'].forEach((k) => ng.deleteAttribute(k)); ng.clearGroups(); parts.push(ng); };
  const lv = [[0, 6.5], [9, 5.0], [18, 3.9], [27, 3.0], [36, 2.3], [45, 1.8], [54, 1.45], [60, 1.35]];
  const corner = (y, hw, k) => new T.Vector3(mx + (k & 1 ? hw : -hw), my + y, mz + (k & 2 ? hw : -hw));
  const ring = [0, 1, 3, 2];
  for (let i = 0; i < lv.length - 1; i++) {
    const [y0, w0] = lv[i], [y1, w1] = lv[i + 1];
    for (let k = 0; k < 4; k++) {
      const c0 = ring[k], c1 = ring[(k + 1) % 4];
      beam(corner(y0, w0, c0), corner(y1, w1, c0), 0.55);                        // leg
      beam(corner(y1, w1, c0), corner(y1, w1, c1), 0.3);                         // horizontal
      beam(corner(y0, w0, c0), corner(y1, w1, c1), 0.22);                        // cross bracing
      beam(corner(y0, w0, c1), corner(y1, w1, c0), 0.22);
    }
  }
  parts.push(new T.BoxGeometry(4.2, 1.2, 4.2).translate(mx, my + 60.6, mz).toNonIndexed());
  parts.push(new T.CylinderGeometry(0.9, 1.2, 9, 6).translate(mx, my + 65.7, mz).toNonIndexed());
  parts.push(new T.CylinderGeometry(0.3, 0.55, 12, 5).translate(mx, my + 76.2, mz).toNonIndexed());
  parts.forEach((g) => { ['uv'].forEach((k) => g.deleteAttribute(k)); g.clearGroups(); });
  const towerG = mergeGeometries(parts); parts.forEach((g) => g.dispose());
  const towerMat = new T.MeshLambertMaterial({ color: 0x6E6A66 });
  const mtower = new T.Mesh(towerG, towerMat); mtower.matrixAutoUpdate = false; mtower.castShadow = false; scene.add(mtower);
  lights.push(mx, my + 82.4, mz);                                                  // its red aviation light is the last point
  // night lights of the city: warm soft points, additive, faded by the fog
  const lc = document.createElement('canvas'); lc.width = lc.height = 32; const l2 = lc.getContext('2d');
  const lg = l2.createRadialGradient(16, 16, 0, 16, 16, 16); lg.addColorStop(0, 'rgba(255,255,255,1)'); lg.addColorStop(0.3, 'rgba(255,255,255,.55)'); lg.addColorStop(1, 'rgba(255,255,255,0)');
  l2.fillStyle = lg; l2.fillRect(0, 0, 32, 32);
  const lgeo = new T.BufferGeometry(); lgeo.setAttribute('position', new T.Float32BufferAttribute(lights, 3));
  const lcol = new Float32Array(lights.length), pal = [0xFFD08A, 0xFFE2AE, 0xFFC277, 0xFFF0D0].map((c) => new T.Color(c));
  for (let i = 0; i < lights.length / 3; i++) { const c = i === lights.length / 3 - 1 ? new T.Color(0xFF3B2E) : pal[i % 4]; lcol[i * 3] = c.r; lcol[i * 3 + 1] = c.g; lcol[i * 3 + 2] = c.b; }
  lgeo.setAttribute('color', new T.BufferAttribute(lcol, 3));
  const lightMat = new T.PointsMaterial({ size: 11, map: new T.CanvasTexture(lc), vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending });
  const pts = new T.Points(lgeo, lightMat); pts.visible = false; pts.matrixAutoUpdate = false; scene.add(pts);
  const cRiver = [new T.Color(0x9DB3BC), new T.Color(0x1A2740)], eRiver = [new T.Color(0x1d2a33), new T.Color(0x0b1424)];
  const cTower = [new T.Color(0x6E6A66), new T.Color(0x2A2E3A)], cHouse = [new T.Color(0xFFFFFF), new T.Color(0x3A4256)];
  return {
    setNight(n) {
      lightMat.opacity = n; pts.visible = n > 0.01;
      riverMat.color.copy(cRiver[0]).lerp(cRiver[1], n); riverMat.emissive.copy(eRiver[0]).lerp(eRiver[1], n);
      towerMat.color.copy(cTower[0]).lerp(cTower[1], n);
      houseMat.color.copy(cHouse[0]).lerp(cHouse[1], n);
    },
  };
}
