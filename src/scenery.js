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
function join(parts, mat, scene, shadows) {
  const g = mergeGeometries(parts); parts.forEach((p) => p.dispose());
  const m = new T.Mesh(g, mat); m.receiveShadow = !!shadows; m.matrixAutoUpdate = false; scene.add(m); return m;
}

// q: the active quality tier (trees, treeDetail). Returns the sky material (dimmed by the selection FX).
export function buildScenery(scene, q) {
  const skyMat = new T.ShaderMaterial({
    uniforms: { uDim: { value: 0 } }, side: T.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying float vY; void main(){ vY = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float uDim; varying float vY; void main(){ vec3 hor = vec3(0.969, 0.976, 0.988); vec3 top = vec3(0.80, 0.87, 0.95); vec3 c = mix(hor, top, smoothstep(0.0, 0.55, vY)); c = mix(c, c * vec3(0.86, 0.89, 0.93), uDim); gl_FragColor = vec4(c, 1.0); }'
  });
  scene.add(new T.Mesh(new T.SphereGeometry(900, 32, 16), skyMat));
  scene.background = null;
  const vcol = () => new T.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const HX = 5, HZ = 8, H = -Math.PI / 2;
  const prof = [[0, 0], [70, 0], [76, -1.6], [88, -8], [102, -16], [118, -22], [136, -25.5], [170, -26]];
  const hillY = (r) => { for (let i = 1; i < prof.length; i++) if (r <= prof[i][0]) { const [r0, y0] = prof[i - 1], [r1, y1] = prof[i]; return y0 + (y1 - y0) * (r - r0) / (r1 - r0); } return -26; };
  const PAVING = 0xECE7DE, RAIL = 0xF3EEE4, LAMP = 0x2A3644;
  // ground that receives the sun shadows: hill, lawn, paved footprint, esplanade, belvedere terrace
  const TA = Math.PI / 2 + 0.25, TL = Math.PI - 0.5, TR = 19;
  const ground = [
    bake(new T.LatheGeometry(prof.map(([r, y]) => new T.Vector2(r, y)).reverse(), 64), 0xBFCDA8, HX, -0.06, HZ),
    bake(new T.CircleGeometry(70, 64), 0xD9DFCB, HX, -0.04, HZ, H),
    bake(new T.PlaneGeometry(62, 104), PAVING, 4, 0, -2, H),
    bake(new T.PlaneGeometry(64, 30), PAVING, 0, 0.01, 60, H),
    bake(new T.RingGeometry(10.6, TR, 48, 1, TA - Math.PI / 2, TL), PAVING, 0, 0.02, -36.5, H),
  ];
  join(ground, vcol(), scene, true);
  // low horizon plane (unlit)
  const low = new T.Mesh(new T.CircleGeometry(900, 48), new T.MeshBasicMaterial({ color: 0xE6ECE8 })); low.rotation.x = H; low.position.y = -26.1; scene.add(low);
  // paving joints on the esplanade
  const joints = []; for (let i = -32; i <= 32; i += 4) joints.push(i, 0.03, 45, i, 0.03, 75); for (let j = 45; j <= 75; j += 4) joints.push(-32, 0.03, j, 32, 0.03, j);
  const jg = new T.BufferGeometry(); jg.setAttribute('position', new T.Float32BufferAttribute(joints, 3));
  scene.add(new T.LineSegments(jg, new T.LineBasicMaterial({ color: 0xC9C2B6, transparent: true, opacity: 0.5 })));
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
  join(glass, new T.MeshLambertMaterial({ color: 0xFFF2CF, emissive: 0x6b5a2a }), scene, false);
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
  // soft contact shadow under the building (stays on every tier; on 'low' it is the only shadow)
  const sc2 = document.createElement('canvas'); sc2.width = sc2.height = 128; const s2 = sc2.getContext('2d');
  const sgr = s2.createRadialGradient(64, 64, 8, 64, 64, 64); sgr.addColorStop(0, 'rgba(40,48,60,.2)'); sgr.addColorStop(0.6, 'rgba(40,48,60,.09)'); sgr.addColorStop(1, 'rgba(40,48,60,0)');
  s2.fillStyle = sgr; s2.fillRect(0, 0, 128, 128);
  const shadow = new T.Mesh(new T.PlaneGeometry(78, 126), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sc2), transparent: true, depthWrite: false }));
  shadow.rotation.x = H; shadow.position.set(5, 0.05, -4); scene.add(shadow);
  return { skyMat };
}
