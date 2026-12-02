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
  // sky: golden-hour gradient with a warm glow towards the sun
  const skyMat = new T.ShaderMaterial({
    uniforms: { uDim: { value: 0 }, uSun: { value: new T.Vector3(0, 0.3, 1).normalize() } }, side: T.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: [
      'uniform float uDim; uniform vec3 uSun; varying vec3 vD;',
      'void main(){ vec3 d = normalize(vD); float y = d.y;',
      '  vec3 c = mix(vec3(0.985, 0.915, 0.83), vec3(0.62, 0.75, 0.9), smoothstep(0.0, 0.5, y));',
      '  float sg = pow(max(dot(d, uSun), 0.0), 5.0) * (1.0 - smoothstep(0.0, 0.45, y)); c += vec3(0.22, 0.13, 0.03) * sg;',
      '  c = mix(c, c * vec3(0.86, 0.89, 0.93), uDim); gl_FragColor = vec4(c, 1.0); }'].join('\n')
  });
  scene.add(new T.Mesh(new T.SphereGeometry(900, 32, 16), skyMat));
  scene.background = null;
  const vcol = () => new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const HX = 5, HZ = 8, H = -Math.PI / 2;
  const prof = [[0, 0], [70, 0], [76, -1.6], [88, -8], [102, -16], [118, -22], [136, -25.5], [168, -27], [182, -44], [196, -66], [212, -86], [232, -96], [300, -98]];
  const hillY = (r) => { for (let i = 1; i < prof.length; i++) if (r <= prof[i][0]) { const [r0, y0] = prof[i - 1], [r1, y1] = prof[i]; return y0 + (y1 - y0) * (r - r0) / (r1 - r0); } return -98; };
  // the hilltop is not round: behind the apse (−z) the basilica stands right on the edge and the ground falls away
  // into the wooded park (aerial photos). kAt() shrinks the profile towards the back; groundY() is the ground height anywhere.
  const kAt = (dx, dz) => { const l = Math.hypot(dx, dz) || 1, c = Math.max(0, -dz / l); return 1 - 0.27 * Math.pow(c, 1.4); };
  const groundY = (x, z) => { const dx = x - HX, dz = z - HZ; return hillY(Math.hypot(dx, dz) / kAt(dx, dz)); };
  const squeeze = (g) => { const ps = g.attributes.position; for (let i = 0; i < ps.count; i++) { const dx = ps.getX(i) - HX, dz = ps.getZ(i) - HZ, k = kAt(dx, dz); ps.setX(i, HX + dx * k); ps.setZ(i, HZ + dz * k); } g.computeVertexNormals(); return g; };
  const PAVING = 0xECE7DE, RAIL = 0xF3EEE4, LAMP = 0x2A3644;
  // ground that receives the sun shadows: hill, lawn, paved footprint, esplanade, belvedere terrace
  // belvedere terrace: a paved strip along the edge on the −x side of the apse, held up by an arcaded retaining wall
  const BX0 = -10, BX1 = -40, BZ = -41.5, BD = 7;
  const ground = [
    wooded(squeeze(bake(new T.LatheGeometry(prof.map(([r, y]) => new T.Vector2(r, y)).reverse(), 96, 0, Math.PI * 2), 0xA9BE8C, HX, -0.06, HZ))),
    squeeze(bake(new T.CircleGeometry(70, 96), 0xD9DFCB, HX, -0.04, HZ, H)),
    bake(new T.PlaneGeometry(62, 95), PAVING, 4, 0, 2.5, H),
    bake(new T.PlaneGeometry(64, 30), PAVING, 0, 0.01, 60, H),
    bake(new T.PlaneGeometry(BX0 - BX1, BD), PAVING, (BX0 + BX1) / 2, 0.03, BZ, H),
    bake(new T.CircleGeometry(12.5, 40, Math.PI, Math.PI), PAVING, 0, 0.02, -36, H),                // apron round the apse
  ];
  const groundMat = vcol(); join(ground, groundMat, scene, true);
  // low horizon plane (unlit)
  // the plain below: a carpet of distant roofs (small canvas texture, repeated) that the fog dissolves into the haze
  const cc = document.createElement('canvas'); cc.width = cc.height = 256; const c2 = cc.getContext('2d');
  c2.fillStyle = '#E6D3C2'; c2.fillRect(0, 0, 256, 256);
  { let sd = 99; const r = () => { sd = (sd * 16807) % 2147483647; return (sd - 1) / 2147483646; }; const cols = ['#C98366', '#D3957A', '#EEDFCF', '#F3E6D8', '#C47B5C', '#DDB59B'];
    for (let i = 0; i < 1400; i++) { c2.fillStyle = cols[Math.floor(r() * cols.length)]; c2.fillRect(Math.floor(r() * 256), Math.floor(r() * 256), 3 + Math.floor(r() * 6), 3 + Math.floor(r() * 6)); } }
  const ct = new T.CanvasTexture(cc); ct.wrapS = ct.wrapT = T.RepeatWrapping; ct.repeat.set(60, 60); ct.colorSpace = T.SRGBColorSpace; ct.anisotropy = 4;
  const lowMat = new T.MeshBasicMaterial({ map: ct });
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
  // balustrade along the terrace's outer edge, the arcaded retaining wall below it and a flight of steps down into the park
  const ez = BZ - BD / 2, postG = new T.CylinderGeometry(0.13, 0.17, 1.1, 6);
  props.push(bake(new T.BoxGeometry(BX0 - BX1, 0.25, 0.35), RAIL, (BX0 + BX1) / 2, 1.15, ez));
  for (let i = 0; i <= 40; i++) props.push(bake(postG, RAIL, BX1 + (BX0 - BX1) * i / 40, 0.55, ez));
  const WALLC = 0xE4DDD0, ARCH = 0x5E5F5C, wh = 9;
  props.push(bake(new T.BoxGeometry(BX0 - BX1 + 1, wh, 1.2), WALLC, (BX0 + BX1) / 2, -wh / 2 + 0.05, ez - 0.4));
  for (let k = 0; k < 8; k++) { const ax = BX1 + 2 + k * (BX0 - BX1 - 4) / 7; props.push(bake(new T.BoxGeometry(2.0, 3.2, 0.2), ARCH, ax, -wh + 2.6, ez - 1.05), bake(new T.CylinderGeometry(1.0, 1.0, 0.2, 10, 1, false, -Math.PI / 2, Math.PI), ARCH, ax, -wh + 4.2, ez - 1.05, Math.PI / 2)); }
  props.push(bake(new T.BoxGeometry(BX0 - BX1 + 1.4, 0.5, 1.6), RAIL, (BX0 + BX1) / 2, 0.2, ez - 0.4));
  for (let i = 0; i < 14; i++) props.push(bake(new T.BoxGeometry(2.6, 0.5, 0.7), PAVING, BX1 - 2.0, -0.25 - i * 0.62, ez - 1.5 - i * 0.7));   // steps down the slope
  // a smaller balustrade round the back of the apse platform
  for (let i = 0; i <= 24; i++) { const a = Math.PI + Math.PI * i / 24; props.push(bake(postG, RAIL, Math.cos(a) * 12.3, 0.55, -36 + Math.sin(a) * -12.3 * -1)); }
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
    const sc = 2.6 + rnd() * 3.4, ty = groundY(tx, tz) + sc * 0.8;
    tmp.position.set(tx, ty, tz); tmp.scale.set(sc * (0.9 + rnd() * 0.3), sc * (0.85 + rnd() * 0.4), sc * (0.9 + rnd() * 0.3)); tmp.rotation.set(0, rnd() * 6.28, 0); tmp.updateMatrix();
    trees.setMatrixAt(placed, tmp.matrix); trees.setColorAt(placed, greens[Math.floor(rnd() * greens.length)]); placed++;
  }
  trees.count = placed; trees.matrixAutoUpdate = false; scene.add(trees);
  // woods on the steep flanks of the hill: smaller, coarser trees (seen from afar: entrance, overview)
  // dense, bushy canopy in many greens (as seen from the terrace), clumped so it reads as woodland rather than single trees
  const nF = q.flankTrees, flank = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0), trees.material, nF);
  const woods = [0x6E9A55, 0x5B8A4A, 0x86AD62, 0x4F7D45, 0x9BBB6C, 0x739E5A, 0xA9B866].map((c) => new T.Color(c));
  let ca = 0, cr = 0;
  for (let i = 0; i < nF; i++) {
    // a new clump; one in three is put on the slope right behind the apse, where the park's woods come up to the walls
    if (i % 6 === 0) { if (i % 18 === 0) { ca = Math.PI + (rnd() - 0.5) * 1.6; cr = 62 + rnd() * 70; } else { ca = rnd() * Math.PI * 2; cr = 100 + rnd() * 130; } }
    const a = ca + (rnd() - 0.5) * 0.09, r0 = cr + (rnd() - 0.5) * 12, kk = kAt(Math.sin(a), Math.cos(a)), r = r0 * kk, tx = HX + Math.sin(a) * r, tz = HZ + Math.cos(a) * r, sc = 2.6 + rnd() * 3.2;
    if (groundY(tx, tz) > -1.5 || (tz > 5 && Math.abs(tx - HX) < 40)) { tmp.position.set(0, -500, 0); tmp.scale.set(0.001, 0.001, 0.001); tmp.updateMatrix(); flank.setMatrixAt(i, tmp.matrix); flank.setColorAt(i, woods[0]); continue; }
    tmp.position.set(tx, groundY(tx, tz) + sc * 0.5, tz); tmp.scale.set(sc * (0.9 + rnd() * 0.4), sc * (0.7 + rnd() * 0.4), sc * (0.9 + rnd() * 0.4)); tmp.rotation.set(0, rnd() * 6.28, 0); tmp.updateMatrix();
    flank.setMatrixAt(i, tmp.matrix); flank.setColorAt(i, woods[Math.floor(rnd() * woods.length)]);
  }
  flank.matrixAutoUpdate = false; scene.add(flank);
  // soft contact shadow under the building (stays on every tier; on 'low' it is the only shadow)
  const sc2 = document.createElement('canvas'); sc2.width = sc2.height = 128; const s2 = sc2.getContext('2d');
  const sgr = s2.createRadialGradient(64, 64, 8, 64, 64, 64); sgr.addColorStop(0, 'rgba(40,48,60,.2)'); sgr.addColorStop(0.6, 'rgba(40,48,60,.09)'); sgr.addColorStop(1, 'rgba(40,48,60,0)');
  s2.fillStyle = sgr; s2.fillRect(0, 0, 128, 128);
  const shadow = new T.Mesh(new T.PlaneGeometry(78, 126), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sc2), transparent: true, depthWrite: false }));
  shadow.rotation.x = H; shadow.position.set(5, 0.05, -4); scene.add(shadow);
  buildBackdrop(scene);
  buildLyon(scene, q, hillY, HX, HZ);
  return { skyMat };
}

/*
 * Painted backdrop: a ring of soft hill silhouettes and a band of city dissolving into the haze, on a far cylinder inside the sky
 * (a theatre backdrop: one draw call, one small canvas texture, colours already hazed so it needs no fog).
 */
function buildBackdrop(scene) {
  const W = 2048, Hc = 256, cv = document.createElement('canvas'); cv.width = W; cv.height = Hc;
  const g = cv.getContext('2d');
  let seed = 4242; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const per = (x, terms) => terms.reduce((acc, [k, a, ph]) => acc + a * Math.sin(2 * Math.PI * k * x / W + ph), 0);   // periodic around the ring
  const ridge = (base, terms, fill) => { g.beginPath(); g.moveTo(0, Hc); for (let x = 0; x <= W; x += 4) g.lineTo(x, base - per(x, terms)); g.lineTo(W, Hc); g.closePath(); g.fillStyle = fill; g.fill(); };
  // far hills, then nearer hills
  ridge(158, [[2, 16, 0.3], [5, 9, 1.7], [11, 4, 0.2], [23, 2, 2.1]], 'rgba(203,200,206,0.8)');
  ridge(176, [[3, 13, 2.2], [7, 7, 0.9], [13, 4, 1.4], [29, 2, 0.4]], 'rgba(184,186,178,0.9)');
  // the city band: a haze-softened carpet of roofs and façades, densest at the bottom, fading upwards
  const roofs = ['#C98A6A', '#D59B7C', '#CF9070', '#E2C2AA', '#EBD7C4', '#D8A88C'];
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * W, t = Math.pow(rnd(), 1.6), y = Hc - t * 72;
    g.fillStyle = roofs[Math.floor(rnd() * roofs.length)]; g.globalAlpha = 0.55 * (1 - t * 0.8);
    g.fillRect(x, y, 2 + rnd() * 5, 1.5 + rnd() * 2.5);
  }
  g.globalAlpha = 1;
  const haze = g.createLinearGradient(0, Hc - 110, 0, Hc);                                    // aerial perspective
  haze.addColorStop(0, 'rgba(240,230,218,0.55)'); haze.addColorStop(0.6, 'rgba(240,230,218,0.25)'); haze.addColorStop(1, 'rgba(236,224,210,0.1)');
  g.globalCompositeOperation = 'source-atop'; g.fillStyle = haze; g.fillRect(0, 0, W, Hc); g.globalCompositeOperation = 'source-over';
  const tex = new T.CanvasTexture(cv); tex.wrapS = T.RepeatWrapping; tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 4;
  const m = new T.Mesh(new T.CylinderGeometry(700, 700, 150, 64, 1, true),
    new T.MeshBasicMaterial({ map: tex, transparent: true, side: T.BackSide, depthWrite: false, fog: false }));
  m.position.set(0, -98 + 75, 0); m.renderOrder = -1; m.matrixAutoUpdate = false; m.updateMatrix(); scene.add(m);
  return m;
}

/*
 * Lyon below the hill, kept faint and cheap: low-poly houses (one InstancedMesh, count per tier) that fade into the fog,
 * and the Saône as a soft ribbon at the foot of the hill (east of the apse, i.e. towards −z).
 */
function buildLyon(scene, q, hillY, HX, HZ) {
  let seed = 101; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const Y0 = -98;
  const riverZ = (x) => -345 + 26 * Math.sin(x / 160 + 0.6) + 10 * Math.sin(x / 61);
  // house: a gabled block 1 × 1 × 1 (+ roof 0.4), walls cream, roof terracotta, base at y = 0
  const hs = new T.Shape(); hs.moveTo(-0.5, 0); hs.lineTo(0.5, 0); hs.lineTo(0.5, 1); hs.lineTo(0, 1.4); hs.lineTo(-0.5, 1); hs.closePath();
  const hg0 = new T.ExtrudeGeometry(hs, { depth: 1, bevelEnabled: false }); hg0.translate(0, 0, -0.5);
  const hg = hg0.index ? hg0.toNonIndexed() : hg0; if (hg !== hg0) hg0.dispose(); ['uv', 'uv1'].forEach((a) => hg.deleteAttribute(a)); hg.clearGroups();
  { const pos = hg.attributes.position, nrm = hg.attributes.normal, col = new Float32Array(pos.count * 3), wall = new T.Color(0xEDE3D1), roof = new T.Color(0xC8714A);
    for (let i = 0; i < pos.count; i += 3) { const c = nrm.getY(i) > 0.3 ? roof : wall; for (let k = 0; k < 3; k++) { col[(i + k) * 3] = c.r; col[(i + k) * 3 + 1] = c.g; col[(i + k) * 3 + 2] = c.b; } }
    hg.setAttribute('color', new T.BufferAttribute(col, 3)); }
  const houseMat = new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const houses = new T.InstancedMesh(hg, houseMat, q.roofs);
  const tints = [0xFFFFFF, 0xF8E4D2, 0xFFEEDD, 0xF1D9C4, 0xF9E2C8, 0xEFD6CF, 0xFFF4E6].map((c) => new T.Color(c));   // cream, pink and ochre façades
  let n = 0, guard = 0;
  while (n < q.roofs && guard++ < q.roofs * 6) {
    // denser towards the city centre across the river (−z), sparser on the far sides
    const a = rnd() * Math.PI * 2, r = 236 + Math.pow(rnd(), 0.9) * 420;
    const x = HX + Math.sin(a) * r, z = HZ + Math.cos(a) * r;
    if (z > -60 && rnd() < 0.65) continue;
    if (Math.abs(z - riverZ(x)) < 26) continue;
    const blockYaw = Math.round(x / 90 + z / 130) * 0.35, w = 5 + rnd() * 6, d = 5 + rnd() * 6, h = 5 + rnd() * 9;
    tmp.position.set(x, Y0, z); tmp.rotation.set(0, blockYaw + (rnd() < 0.5 ? 0 : Math.PI / 2), 0); tmp.scale.set(w, h, d); tmp.updateMatrix();
    houses.setMatrixAt(n, tmp.matrix); houses.setColorAt(n, tints[Math.floor(rnd() * tints.length)]); n++;
  }
  houses.count = n; houses.matrixAutoUpdate = false; scene.add(houses);
  // the Saône: a soft ribbon
  const RX0 = -760, RX1 = 760, seg = 64, rv = [], ri = [];
  for (let i = 0; i <= seg; i++) { const x = RX0 + (RX1 - RX0) * i / seg, z = riverZ(x); rv.push(x, Y0 + 0.15, z - 16, x, Y0 + 0.15, z + 16); if (i < seg) { const b = i * 2; ri.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); } }
  const rg = new T.BufferGeometry(); rg.setAttribute('position', new T.Float32BufferAttribute(rv, 3)); rg.setIndex(ri); rg.computeVertexNormals();
  const riverMat = new T.MeshLambertMaterial({ color: 0x9DB3BC, emissive: 0x1d2a33 });
  const river = new T.Mesh(rg, riverMat); river.matrixAutoUpdate = false; scene.add(river);
}
