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
      '  c = mix(c, c * vec3(0.86, 0.89, 0.93), uDim); gl_FragColor = vec4(pow(c, vec3(2.2)), 1.0);',
      '  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n}'].join('\n')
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
  // the plain below the hill: the colour of the streets and courtyards between the blocks, dissolved by the fog in the distance
  const lowMat = new T.MeshBasicMaterial({ color: 0xBDAFA3 });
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
  buildLyon(scene, q, groundY);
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
  // the same blocks as the 3D city, seen far away: a solid band of roofs and façades, rows of small rectangles
  const roofs = ['#D4A389', '#DBAE95', '#D7A48A', '#E7CDB9', '#EEDCCB', '#DDB39C', '#C9B6A8'];
  g.fillStyle = 'rgba(214,196,182,0.9)'; g.fillRect(0, Hc - 58, W, 58);
  for (let i = 0; i < 16000; i++) {
    const x = rnd() * W, t = Math.pow(rnd(), 1.25), y = Hc - t * 64;
    g.fillStyle = roofs[Math.floor(rnd() * roofs.length)]; g.globalAlpha = 0.85 * (1 - t * 0.7);
    g.fillRect(x, y, 3 + rnd() * 8, 1.2 + rnd() * 2.2);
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
 * Lyon below the hill, as a dense city: continuous blocks of 5–6-storey buildings around courtyards on street grids,
 * one orientation per district (Vieux Lyon at the foot of the hill, the Presqu'île between the rivers, the east bank),
 * the Saône and the Rhône with stone quays, bridges and rows of trees. Everything is one merged mesh (+ instanced trees);
 * colours fade towards the horizon haze with distance (aerial perspective) so the far city melts into the painted backdrop.
 */
function buildLyon(scene, q, groundY) {
  let seed = 101; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const Y0 = -98;
  const saoneZ = (x) => -345 + 26 * Math.sin(x / 160 + 0.6) + 10 * Math.sin(x / 61);
  const rhoneZ = (x) => -600 + 20 * Math.sin(x / 210 + 1.9);
  const HAZE = new T.Color(0xE9DDD3), tmpC = new T.Color(), tmpH = { h: 0, s: 0, l: 0 };
  const hazed = (hex, d) => {                                                    // aerial perspective: paler, less saturated, towards the haze
    const k = Math.min(1, Math.max(0, (d - 240) / 460)), kk = k * k * (3 - 2 * k) * 0.72;
    tmpC.set(hex); tmpC.getHSL(tmpH); tmpC.setHSL(tmpH.h, tmpH.s * (1 - 0.55 * kk), tmpH.l); return tmpC.clone().lerp(HAZE, kk);
  };
  const WALLS = [0xF1E3CF, 0xE9CFA8, 0xEDCBBE, 0xF2DFB0, 0xE6DED2, 0xF4E8DA, 0xE3C29E];
  const ROOFS = [0xC8714A, 0xBF6A47, 0xD08560, 0xB5664A, 0xC9805E, 0xA95E45];
  // raw triangle soup with flat normals and vertex colours
  const P = [], N = [], C = [];
  const tri = (a, b, c, col) => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]; let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; [a, b, c].forEach((p) => { P.push(p[0], p[1], p[2]); N.push(nx, ny, nz); C.push(col.r, col.g, col.b); }); };
  const quad = (a, b, c, d, col) => { tri(a, b, c, col); tri(a, c, d, col); };
  // one building: an oriented box (centre cx, cz, half-sizes hx along u, hz along v), height h, and a roof:
  // 0 = gable along its length, 1 = hipped, 2 = flat terrace with a low parapet
  const building = (cx, cz, ang, hx, hz, h, wall, roof, type) => {
    const cu = Math.cos(ang), su = Math.sin(ang), at = (u, v, y) => [cx + u * cu - v * su, y, cz + u * su + v * cu];
    const y1 = Y0 + h;
    const c = [at(-hx, -hz, Y0), at(hx, -hz, Y0), at(hx, hz, Y0), at(-hx, hz, Y0)], t = c.map((p) => [p[0], y1, p[2]]);
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(c[i], t[i], t[j], c[j], wall); }
    if (type === 2) { const g = wall.clone().multiplyScalar(0.86); quad(t[0], t[3], t[2], t[1], g); return; }
    const along = hx >= hz, L = along ? hx : hz, W = along ? hz : hx, rh = W * (0.55 + 0.25 * (type === 1 ? 0.4 : 0)), inset = type === 1 ? Math.min(W, L * 0.9) : 0;
    const R = (k) => { const p = along ? at(k * (L - inset), 0, y1 + rh) : at(0, k * (L - inset), y1 + rh); return p; };
    const R0 = R(-1), R1 = R(1);
    if (along) { quad(t[0], R0, R1, t[1], roof); quad(t[2], R1, R0, t[3], roof); if (type === 1) { tri(t[1], R1, t[2], roof); tri(t[3], R0, t[0], roof); } else { tri(t[1], R1, t[2], wall); tri(t[3], R0, t[0], wall); } }
    else { quad(t[1], R0, R1, t[2], roof); quad(t[3], R1, R0, t[0], roof); if (type === 1) { tri(t[0], R0, t[1], roof); tri(t[2], R1, t[3], roof); } else { tri(t[0], R0, t[1], wall); tri(t[2], R1, t[3], wall); } }
  };
  const jit = (col, a, b) => col.clone().multiplyScalar(a + rnd() * (b - a));
  // districts: [test(x, z), grid angle, cell size, density]
  const inRiver = (x, z, m) => Math.abs(z - saoneZ(x)) < 17 + m || Math.abs(z - rhoneZ(x)) < 30 + m;
  const districts = [
    [(x, z) => z > saoneZ(x) && z < 60, 0.05, 44, 1.0],                          // Vieux Lyon and the foot of the hill (north and south of it)
    [(x, z) => z < saoneZ(x) && z > rhoneZ(x), 0.12, 50, 1.0],                   // the Presqu'île
    [(x, z) => z < rhoneZ(x), -0.04, 56, 1.0],                                   // the east bank
    [(x, z) => z >= 60, 0.3, 46, 0.45],                                          // the west, towards Saint-Just: looser, greener
  ];
  const cells = [];
  districts.forEach(([inside, ang, cell, dens], di) => {
    const cu = Math.cos(ang), su = Math.sin(ang);
    for (let i = -16; i <= 16; i++) for (let j = -16; j <= 16; j++) {
      const u = i * cell, v = j * cell, x = u * cu - v * su, z = u * su + v * cu, d = Math.hypot(x, z);
      if (d > 690 || !inside(x, z) || inRiver(x, z, cell * 0.45)) continue;
      const half = cell / 2 - 4;
      if ([[-1, -1], [1, -1], [1, 1], [-1, 1]].some(([a, b]) => groundY(x + (a * cu - b * su) * half, z + (a * su + b * cu) * half) > -96.5)) continue;
      if (rnd() > dens) continue;
      cells.push({ x, z, d, ang, cell, park: rnd() < 0.05 });
    }
  });
  cells.sort((a, b) => a.d - b.d);
  const blocks = cells.slice(0, q.blocks), treesAt = [];
  blocks.forEach(({ x, z, d, ang, cell, park }) => {
    // irregular blocks: size, position and orientation vary a little, and some blocks are a single church
    const bw = cell * (0.6 + rnd() * 0.3), bd = cell * (0.6 + rnd() * 0.3);
    x += (rnd() - 0.5) * (cell - bw - 5); z += (rnd() - 0.5) * (cell - bd - 5); ang += (rnd() - 0.5) * 0.08;
    if (park) { for (let k = 0; k < 7; k++) treesAt.push([x + (rnd() - 0.5) * bw * 0.8, z + (rnd() - 0.5) * bd * 0.8, d]); return; }
    const cu = Math.cos(ang), su = Math.sin(ang), at = (u, v) => [x + u * cu - v * su, z + u * su + v * cu];
    const bh = 12 + rnd() * 8;                                                    // the block's typical height
    if (rnd() < 0.015) {                                                          // a church: nave, tower and spire
      const st = hazed(0xE8DFD0, d), sl = hazed(0x7D8590, d);
      building(x, z, ang, bw * 0.38, bd * 0.18, bh + 2, st, sl, 0);
      const [tx, tz] = at(-bw * 0.42, 0); building(tx, tz, ang, 3.2, 3.2, bh + 16, st, sl, 2);
      const sp = new T.ConeGeometry(3.4, 12, 4); sp.rotateY(Math.PI / 4 + ang); sp.translate(tx, Y0 + bh + 22, tz);
      const sps = sp.toNonIndexed().attributes.position; for (let i = 0; i < sps.count; i += 3) tri([sps.getX(i), sps.getY(i), sps.getZ(i)], [sps.getX(i + 1), sps.getY(i + 1), sps.getZ(i + 1)], [sps.getX(i + 2), sps.getY(i + 2), sps.getZ(i + 2)], sl);
      return;
    }
    const seg = (u0, u1, v0, v1) => {                                            // one building of the block
      const tall = rnd() < 0.07 ? 6 + rnd() * 6 : 0, h = Math.max(9, bh + (rnd() - 0.5) * 7 + tall);
      const [px, pz] = at((u0 + u1) / 2, (v0 + v1) / 2), r = rnd(), type = r < 0.55 ? 0 : r < 0.82 ? 1 : 2;
      building(px, pz, ang, (u1 - u0) / 2, (v1 - v0) / 2, h, jit(hazed(WALLS[Math.floor(rnd() * WALLS.length)], d), 0.93, 1.05), jit(hazed(ROOFS[Math.floor(rnd() * ROOFS.length)], d), 0.88, 1.08), type);
    };
    // each side of the block is a row of 2–4 buildings of different widths and depths
    const row = (u0, u1, v0, v1, alongU) => {
      const n = 2 + Math.floor(rnd() * 3), cuts = [0]; for (let k = 1; k < n; k++) cuts.push(k / n + (rnd() - 0.5) * 0.5 / n); cuts.push(1);
      for (let k = 0; k < n; k++) {
        const a0 = cuts[k], a1 = cuts[k + 1], dj = 0.8 + rnd() * 0.4;
        if (alongU) { const vv = v1 - v0, vin = v0 < 0 ? v0 + vv * dj : v1 - vv * dj; seg(u0 + (u1 - u0) * a0, u0 + (u1 - u0) * a1, v0 < 0 ? v0 : vin, v0 < 0 ? vin : v1); }
        else { const uu = u1 - u0, uin = u0 < 0 ? u0 + uu * dj : u1 - uu * dj; seg(u0 < 0 ? u0 : uin, u0 < 0 ? uin : u1, v0 + (v1 - v0) * a0, v0 + (v1 - v0) * a1); }
      }
    };
    const hu = bw / 2, hv = bd / 2, wd = 8 + rnd() * 4;
    row(-hu, hu, -hv, -hv + wd, true); row(-hu, hu, hv - wd, hv, true);
    row(-hu, -hu + wd, -hv + wd, hv - wd, false); row(hu - wd, hu, -hv + wd, hv - wd, false);
    if (rnd() < 0.15) seg(-hu * 0.35, hu * 0.35, -hv * 0.3, hv * 0.3);           // a lower building in the courtyard
  });
  const bg = new T.BufferGeometry();
  bg.setAttribute('position', new T.Float32BufferAttribute(P, 3)); bg.setAttribute('normal', new T.Float32BufferAttribute(N, 3)); bg.setAttribute('color', new T.Float32BufferAttribute(C, 3));
  const city = new T.Mesh(bg, new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }));
  city.matrixAutoUpdate = false; scene.add(city);
  // rivers with stone quays, bridges and rows of plane trees along the quays
  const ribbon = (zf, half, y, hex, fadeHex) => {
    const RX0 = -720, RX1 = 720, segs = 80, pv = [], cv = [], iv = [];
    for (let i = 0; i <= segs; i++) { const x = RX0 + (RX1 - RX0) * i / segs, z = zf(x), col = hazed(hex, Math.hypot(x, z)); pv.push(x, y, z - half, x, y, z + half); cv.push(col.r, col.g, col.b, col.r, col.g, col.b); if (i < segs) { const b = i * 2; iv.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); } }
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(pv, 3)); g.setAttribute('color', new T.Float32BufferAttribute(cv, 3)); g.setIndex(iv); g.computeVertexNormals();
    const m = new T.Mesh(g, new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, emissive: fadeHex || 0x000000 })); m.matrixAutoUpdate = false; scene.add(m);
  };
  [[saoneZ, 17], [rhoneZ, 30]].forEach(([zf, w]) => {
    ribbon(zf, w + 6, Y0 + 0.1, 0xD9CDBB);                                       // quays
    ribbon(zf, w, Y0 + 0.18, 0x8FA6A4, 0x1a2629);                                // water
    for (let x = -680; x <= 680; x += 14) [-1, 1].forEach((s) => { const z = zf(x) + s * (w + 3.5); if (Math.hypot(x, z) < 690 && rnd() < 0.85) treesAt.push([x + (rnd() - 0.5) * 4, z, Math.hypot(x, z)]); });
  });
  const bridges = [];
  [[saoneZ, 17, [-230, -70, 80, 230]], [rhoneZ, 30, [-260, -60, 140, 330]]].forEach(([zf, w, xs]) => xs.forEach((bx) => {
    const z0 = zf(bx), ang = Math.atan(-(zf(bx + 1) - zf(bx - 1)) / 2), d = Math.hypot(bx, z0);
    const g = new T.BoxGeometry(9, 1.2, 2 * w + 14); g.rotateY(ang); g.translate(bx, Y0 + 1.0, z0); bridges.push(g);
    const col = hazed(0xE6DCCB, d), n = g.attributes.position.count, cc = new Float32Array(n * 3); for (let i = 0; i < n; i++) { cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b; } g.setAttribute('color', new T.BufferAttribute(cc, 3)); g.deleteAttribute('uv');
  }));
  const bm = new T.Mesh(mergeGeometries(bridges), new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true })); bm.matrixAutoUpdate = false; scene.add(bm);
  bridges.forEach((g) => g.dispose());
  // trees of the quays and squares
  const nT = Math.min(treesAt.length, q.cityTrees), ct = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0), new T.MeshLambertMaterial({ color: 0xffffff }), nT);
  const greens = [0x6E9A55, 0x5B8A4A, 0x86AD62, 0x739E5A];
  for (let i = 0; i < nT; i++) { const [x, z, d] = treesAt[i], s = 3 + rnd() * 1.5; tmp.position.set(x, Y0 + s, z); tmp.scale.set(s, s * 1.1, s); tmp.rotation.set(0, rnd() * 6, 0); tmp.updateMatrix(); ct.setMatrixAt(i, tmp.matrix); ct.setColorAt(i, hazed(greens[i % 4], d)); }
  ct.matrixAutoUpdate = false; scene.add(ct);
}
