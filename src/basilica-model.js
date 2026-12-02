import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { patchMaterial } from './stone-shading.js';

/*
 * Procedural, stylised low-poly model of Notre-Dame de Fourvière (no external assets).
 * Scene units ≈ metres, y up, façade towards +z. Proportions follow a reference scan and photos.
 *
 * Every building part is described by a small helper (buildTower, buildFacade, buildNave, buildApse,
 * buildChapel). Parts are collected by a PartBuilder that bakes a cheap ambient-occlusion / colour
 * variation into vertex colours, then joins them into one plain Mesh per (part group, material) so
 * the draw-call count stays low. Shadows come from the directional "sun" set up in basilica.js.
 */

// Heights of the tower stages, shared with the view (camera focus, spire highlight, light ray).
export const TOWER = {
  baseTop: 11.6,      // top of the wide lower stage
  shaftTop: 26.3,     // plain octagonal shaft (fundable stone rows A–E sit on 12.35 … 26.0)
  belfryBot: 29.8,
  belfryTop: 39.4,
  crownTop: 42.8,     // top of the crenellated crown
  spireBot: 42.15,
  spireTop: 55.8,
  crossBar: 57.3,
  crossTop: 58.3,
};

/* ---------- geometry helpers (all centred like three.js primitives unless noted) ---------- */
const T = THREE;
// box with extra height segments so the baked ground occlusion stays local on tall walls
export const box = (w, h, d) => new T.BoxGeometry(w, h, d, 1, Math.max(1, Math.ceil(h / 4)), 1);
// octagonal prism whose faces have outward normals at θ = f·π/4 (same convention as the stones)
export const oct = (apo, h, hs) => { const g = new T.CylinderGeometry(apo / Math.cos(Math.PI / 8), apo / Math.cos(Math.PI / 8), h, 8, hs || 1); g.rotateY(Math.PI / 8); return g; };
const cyl = (rt, rb, h, n, hs) => new T.CylinderGeometry(rt, rb, h, n || 12, hs || 1);
const extrude = (s, d, seg) => { const g = new T.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments: seg || 8 }); g.translate(0, 0, -d / 2); return g; };
// triangle (gable) of width w and height h, base at y = 0
export const tri = (w, h, d) => { const s = new T.Shape(); s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(0, h); s.closePath(); return extrude(s, d); };
// round-headed opening of width w and total height h, base at y = 0
export const arch = (w, h, d) => { const r = w / 2, s = new T.Shape(); s.moveTo(-r, 0); s.lineTo(-r, h - r); s.absarc(0, h - r, r, Math.PI, 0, true); s.lineTo(r, 0); s.closePath(); return extrude(s, d || 0.3); };
// slightly pointed opening of width w and total height h, base at y = 0
const pointed = (w, h, d) => { const r = w / 2, s = new T.Shape(); s.moveTo(-r, 0); s.lineTo(-r, h - r * 1.15); s.quadraticCurveTo(-r, h - r * 0.25, 0, h); s.quadraticCurveTo(r, h - r * 0.25, r, h - r * 1.15); s.lineTo(r, 0); s.closePath(); return extrude(s, d || 0.3, 6); };
// stone frame around a round-headed opening (open at the bottom), base at y = 0
const archFrame = (w, h, t, d) => {
  const r = w / 2, R = r + t, s = new T.Shape();
  s.moveTo(-R, 0); s.lineTo(-R, h - r); s.absarc(0, h - r, R, Math.PI, 0, true); s.lineTo(R, 0); s.lineTo(r, 0);
  s.lineTo(r, h - r); s.absarc(0, h - r, r, 0, Math.PI, false); s.lineTo(-r, 0); s.closePath();
  return extrude(s, d || 0.3);
};
// wall piece above an arch: rectangle w × h with a half-circle of radius r cut from the bottom centre
const spandrel = (w, r, h, d) => { const s = new T.Shape(); s.moveTo(-w / 2, 0); s.lineTo(-r, 0); s.absarc(0, 0, r, Math.PI, 0, true); s.lineTo(w / 2, 0); s.lineTo(w / 2, h); s.lineTo(-w / 2, h); s.closePath(); return extrude(s, d); };
// flat ring (oculus frame) facing +z
const ring = (r0, r1, n) => new T.RingGeometry(r0, r1, n || 14, 1);
// a small standing statue (robe + head), base at y = 0
const statueGeo = (h) => {
  const k = h / 2.6;
  const robe = new T.LatheGeometry([[0.001, 0], [0.42, 0], [0.36, 0.9], [0.3, 1.8], [0.22, 2.15], [0.001, 2.2]].map(([r, y]) => new T.Vector2(r * k, y * k)), 7);
  const head = new T.SphereGeometry(0.2 * k, 6, 4); head.translate(0, 2.38 * k, 0);
  return mergeGeometries([robe.toNonIndexed(), head.toNonIndexed()].map(strip));
};
function strip(g) { ['uv', 'uv1', 'uv2'].forEach((a) => g.deleteAttribute(a)); g.clearGroups(); return g; }
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/*
 * PartBuilder: collects transformed geometries per (group, material), bakes vertex colours
 *   colour = per-part tint (subtle warm/cool, ±3 %) × ground occlusion × occlusion under each part × recess factor
 * and finally creates one Mesh per bucket (castShadow / receiveShadow on).
 */
export class PartBuilder {
  constructor(seed) {
    this.buckets = new Map(); this.edges = []; this.group = 'misc'; this.seed = seed || 11;
    this.bbox = new T.Box3();
    this._m = new T.Matrix4(); this._q = new T.Quaternion(); this._e = new T.Euler(0, 0, 0, 'YXZ'); this._p = new T.Vector3(); this._s = new T.Vector3(1, 1, 1);
  }
  rnd() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }
  /**
   * Add a part. geo is not modified (it may be shared). o: { rx, rz, s: scale, edges: outline it,
   * ao: extra darkening factor for recesses (0.8 = 20 % darker), lo: occlusion under the part, tint: false to keep flat }.
   * Rotations use the part's own frame: yaw (ry) first, then pitch (rx) and roll (rz).
   */
  add(geo, mat, x, y, z, ry, o) {
    o = o || {};
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    strip(g);
    this._e.set(o.rx || 0, ry || 0, o.rz || 0); this._q.setFromEuler(this._e); this._p.set(x, y, z);
    if (o.s) this._s.set(o.s[0], o.s[1], o.s[2]); else this._s.set(1, 1, 1);
    this._m.compose(this._p, this._q, this._s);
    g.applyMatrix4(this._m);
    // baked colour
    const pos = g.attributes.position, n = pos.count, col = new Float32Array(n * 3);
    let y0 = Infinity, y1 = -Infinity; for (let i = 0; i < n; i++) { const yy = pos.getY(i); if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; }
    const v = o.tint === false ? 0 : (this.rnd() - 0.5) * 0.06, warm = o.tint === false ? 0 : (this.rnd() - 0.5) * 0.03;
    const tr = 1 + v + warm, tg = 1 + v, tb = 1 + v - warm * 1.5;
    const lo = o.lo === undefined ? 0.1 : o.lo, ao = o.ao || 1, hh = Math.min(1.4, (y1 - y0) * 0.6) || 1;
    for (let i = 0; i < n; i++) {
      const yy = pos.getY(i);
      const ground = 0.72 + 0.28 * smooth(0, 7, yy);               // darker where the walls meet the ground
      const under = 1 - lo * (1 - smooth(y0, y0 + hh, yy));         // contact shading at the foot of every part
      const k = ground * under * ao;
      col[i * 3] = Math.min(1, tr * k); col[i * 3 + 1] = Math.min(1, tg * k); col[i * 3 + 2] = Math.min(1, tb * k);
    }
    g.setAttribute('color', new T.BufferAttribute(col, 3));
    const key = this.group + '|' + mat.uuid;
    if (!this.buckets.has(key)) this.buckets.set(key, { mat, group: this.group, geos: [] });
    this.buckets.get(key).geos.push(g);
    if (o.edges) { const eg = new T.EdgesGeometry(geo, 28); eg.applyMatrix4(this._m); this.edges.push(eg); }
    return g;
  }
  // place a part on face θ of an octagon centred on (cx, cz): distance apo from the axis, sideways offset off
  onFace(geo, mat, cx, cz, apo, th, y, off, o) {
    const s = Math.sin(th), c = Math.cos(th); off = off || 0;
    return this.add(geo, mat, cx + s * apo + c * off, y, cz + c * apo - s * off, th, o);
  }
  // join everything into meshes and add them to the scene; returns the meshes
  // mergeAll: one mesh per material over the whole building (fewest draw calls, no per-tower culling)
  build(scene, edgeMat, mergeAll) {
    const out = [];
    let buckets = this.buckets;
    if (mergeAll) {
      buckets = new Map();
      this.buckets.forEach((b) => { const k = b.mat.uuid; if (!buckets.has(k)) buckets.set(k, { mat: b.mat, group: 'building', geos: [] }); buckets.get(k).geos.push(...b.geos); });
    }
    buckets.forEach((b) => {
      const g = mergeGeometries(b.geos); b.geos.forEach((q) => q.dispose());
      g.computeBoundingBox(); g.computeBoundingSphere(); this.bbox.union(g.boundingBox);
      const m = new T.Mesh(g, b.mat); m.name = b.group; m.castShadow = true; m.receiveShadow = true;
      m.matrixAutoUpdate = false; scene.add(m); out.push(m);
    });
    if (this.edges.length && edgeMat) {
      const eg = mergeGeometries(this.edges); this.edges.forEach((q) => q.dispose());
      const l = new T.LineSegments(eg, edgeMat); l.matrixAutoUpdate = false; scene.add(l); out.push(l);
    }
    this.buckets.clear(); this.edges = [];
    return out;
  }
}

/* ---------- materials: warm limestone, granite, slate, bronze-green, gold ---------- */
// level: quality tier ('high' / 'medium': PBR materials with procedural surface detail, see stone-shading.js;
// 'low': the flat Lambert colours with a light noise). tex: the generated limestone textures.
export function makeMaterials(level, tex) {
  const pbr = level && level !== 'low';
  const S = (c, kind, o, rough) => patchMaterial(pbr ? new T.MeshStandardMaterial({ color: c, vertexColors: true, roughness: rough || 0.9, metalness: 0 })
    : new T.MeshLambertMaterial({ color: c, vertexColors: true }), kind, level || 'low', tex, o);
  const L = (c) => new T.MeshLambertMaterial({ color: c, vertexColors: true });
  return {
    lime: S(0xF7F3EA, 'stone', { joints: true }),   // sunlit Villebois limestone, warm white
    shade: S(0xEEE7DA, 'stone'),       // mouldings, cornices, slightly deeper
    carve: S(0xE2D8C6, 'stone'),       // carved / relief panels
    mortar: S(0xE0D8CA, 'stone'),      // recessed joints between the shaft's masonry blocks
    dark: L(0x3B4655),                 // openings, glass, louvres
    granite: S(0x7C8590, 'granite', null, 0.6),   // porch columns
    slate: S(0x58636F, 'slate', null, 0.75),
    ochre: S(0xE6CDBC, 'stone'),       // the chapel's pinkish render       // the old chapel
    tile: S(0x93857A, 'slate', null, 0.85),   // weathered grey-brown tiles
    bronze: patchMaterial(pbr ? new T.MeshStandardMaterial({ color: 0x5E9682, roughness: 0.55, metalness: 0.25, vertexColors: true, flatShading: true })
      : new T.MeshPhongMaterial({ color: 0x5E9682, specular: 0x4a6a5c, shininess: 38, vertexColors: true, flatShading: true }), 'bronze', level || 'low', tex),
    spire: patchMaterial(pbr ? new T.MeshStandardMaterial({ color: 0x4E5F5A, roughness: 0.6, metalness: 0.25, vertexColors: true, flatShading: true })
      : new T.MeshPhongMaterial({ color: 0x4E5F5A, specular: 0x3a4a44, shininess: 30, vertexColors: true, flatShading: true }), 'bronze', level || 'low', tex),
    gold: new T.MeshPhongMaterial({ color: 0xE6B547, emissive: 0x3a2600, specular: 0xfff0b0, shininess: 70, vertexColors: true }),
  };
}

/* ---------- the four octagonal towers ---------- */
// (x, z) centre, a = apothem of the shaft (fixed: the stones sit on it). Returns the position of the cross.
export function buildTower(B, M, x, z, a) {
  const R = (ap) => ap / Math.cos(Math.PI / 8);                     // circumradius of an octagon of apothem ap
  const vtx = (ap, f) => { const c = f * Math.PI / 4 + Math.PI / 8; return [x + Math.sin(c) * R(ap), z + Math.cos(c) * R(ap), c]; };
  // lower stage: plinth, wide base with angle buttresses and relief panels, moulded cornice
  B.add(oct(a * 1.26, 1.0), M.shade, x, 0.5, z, 0, { edges: true });
  B.add(oct(a * 1.18, 10.0, 3), M.lime, x, 6.0, z, 0, { edges: true });
  for (let f = 0; f < 8; f++) {
    const [vx, vz, c] = vtx(a * 1.18, f);
    B.add(box(0.9, 10.4, 0.9), M.lime, vx, 5.8, vz, c);              // angle buttresses
    B.onFace(box(1.9, 2.4, 0.25), M.carve, x, z, a * 1.18 + 0.05, f * Math.PI / 4, 7.4, 0, { lo: 0.25 });   // relief panel
    B.onFace(box(2.6, 0.35, 0.3), M.shade, x, z, a * 1.18 + 0.08, f * Math.PI / 4, 3.2);                     // string course
  }
  B.add(oct(a * 1.22, 0.4), M.shade, x, 10.9, z);
  B.add(oct(a * 1.28, 0.6), M.shade, x, 11.3, z, 0, { edges: true });
  // shaft: its surface is the mortar bed of the masonry courses (the fundable stones are laid on it, see stoneGroupGeo)
  B.add(oct(a, TOWER.shaftTop - TOWER.baseTop, 4), M.mortar, x, (TOWER.shaftTop + TOWER.baseTop) / 2, z, 0, { lo: 0.18 });
  // corniche above row A
  B.add(oct(a * 1.06, 0.45), M.shade, x, 26.52, z);
  B.add(oct(a * 1.12, 0.5), M.shade, x, 27.0, z, 0, { edges: true });
  // upper shaft: plain
  B.add(oct(a * 0.97, 1.35), M.lime, x, 27.92, z, 0, { lo: 0.18 });
  // corbel band under the belfry: a row of small corbels, then a projecting moulding
  const corbels = (ap, y, n, w, h) => { const fw = 2 * ap * Math.tan(Math.PI / 8); for (let f = 0; f < 8; f++) for (let k = 0; k < n; k++) B.onFace(box(w, h, 0.32), M.shade, x, z, ap + 0.12, f * Math.PI / 4, y, (k - (n - 1) / 2) * fw / n); };
  B.add(oct(a * 1.0, 0.7), M.lime, x, 28.95, z);
  corbels(a * 1.0, 28.95, 4, 0.22, 0.6);
  B.add(oct(a * 1.06, 0.5), M.shade, x, 29.55, z, 0, { edges: true });
  // belfry: thin rolled mouldings on the corners; on every face one narrow, slightly pointed opening
  // (about a third of the face) with light grey louvres, framed and flanked by colonnettes, a white pierced balustrade at its sill
  const ab = a * 0.92, hb = TOWER.belfryTop - TOWER.belfryBot, fw = 2 * ab * Math.tan(Math.PI / 8), y0 = TOWER.belfryBot;
  B.add(oct(ab, hb, 3), M.lime, x, y0 + hb / 2, z, 0, { edges: true, lo: 0.2 });
  for (let f = 0; f < 8; f++) {
    const th = f * Math.PI / 4, [vx, vz] = vtx(ab, f), ow = fw * 0.36, oh = 7.2, oy = y0 + 1.3;
    B.add(cyl(0.16, 0.16, hb - 0.4, 6), M.lime, vx, y0 + hb / 2, vz, 0, { lo: 0.12 });                // corner roll
    B.onFace(pointed(ow + 0.6, oh + 0.35, 0.12), M.shade, x, z, ab + 0.06, th, oy - 0.05, 0, { edges: true, ao: 0.92 });
    B.onFace(pointed(ow, oh, 0.1), M.dark, x, z, ab + 0.12, th, oy);
    for (let k = 0; k < 11; k++) B.onFace(box(ow - 0.04, 0.1, 0.1), M.carve, x, z, ab + 0.18, th, oy + 0.6 + k * 0.52);   // louvres
    [-1, 1].forEach((o) => B.onFace(cyl(0.09, 0.09, oh - 1.0, 6), M.lime, x, z, ab + 0.24, th, oy + (oh - 1.0) / 2, o * (ow / 2 + 0.22)));   // colonnettes
    B.onFace(box(ow + 0.8, 1.0, 0.32), M.lime, x, z, ab + 0.2, th, oy + 0.1);                                // balustrade
    [-1, 0, 1].forEach((o) => B.onFace(new T.CircleGeometry(0.17, 8), M.dark, x, z, ab + 0.37, th, oy + 0.15, o * 0.36));   // its piercings
    B.onFace(tri(ow + 0.4, 0.5, 0.25), M.lime, x, z, ab + 0.22, th, oy + 0.6);                               // small gable on it
  }
  // crown: flares slightly over the belfry on stepped corbels, then the crenellated parapet
  const K = Math.cos(Math.PI / 8), frust = (a0, a1, h) => { const g = new T.CylinderGeometry(a1 / K, a0 / K, h, 8, 1); g.rotateY(Math.PI / 8); return g; };
  const A0 = a * 0.98, A1 = a * 1.1, yc = TOWER.belfryTop;
  B.add(oct(A0, 0.45), M.shade, x, yc + 0.2, z, 0, { edges: true });
  B.add(frust(A0, A1, 1.2), M.lime, x, yc + 1.0, z, 0, { edges: true, ao: 0.92 });
  for (let i = 0; i < 3; i++) corbels(A0 + (A1 - A0) * (i + 0.5) / 3 - 0.1, yc + 0.6 + i * 0.4, 5, 0.2, 0.35);     // stepped corbels
  B.add(oct(A1 + 0.06, 0.4), M.shade, x, yc + 1.8, z, 0, { edges: true });
  B.add(oct(A1, 0.8), M.lime, x, yc + 2.4, z, 0, { lo: 0.2 });
  const cw = 2 * A1 * Math.tan(Math.PI / 8);
  for (let f = 0; f < 8; f++) {
    const th = f * Math.PI / 4, [vx, vz, c] = vtx(A1, f);
    for (let k = 0; k < 3; k++) B.onFace(box(cw / 6, 0.6, 0.42), M.lime, x, z, A1 - 0.21, th, TOWER.crownTop - 0.3, (k - 1) * cw / 3);   // merlons
    B.add(box(0.6, 0.8, 0.6), M.lime, vx, TOWER.crownTop - 0.4, vz, c);                                                                 // corner merlon
  }
  // slender dark bronze needle spire on a small drum, a collar half-way, and its cross
  const sb = TOWER.spireBot;
  B.add(cyl(0.95, 1.05, 0.9, 8), M.spire, x, sb + 0.45, z);
  B.add(cyl(0.85, 1.0, 0.25, 8), M.spire, x, sb + 1.0, z);
  B.add(cyl(0.08, 0.85, TOWER.spireTop - sb - 1.15, 8), M.spire, x, (TOWER.spireTop + sb + 1.15) / 2, z);
  B.add(cyl(0.58, 0.58, 0.35, 8), M.spire, x, sb + 7.2, z);
  B.add(new T.SphereGeometry(0.2, 6, 4), M.spire, x, TOWER.spireTop, z);
  return [x, z];
}
/*
 * Masonry of the shaft band. One fundable stone = a group of two blocks in running bond:
 * a block of the lower course right on its cell, and the block of the upper course shifted by half a block.
 * For the last cell of a face (c = 2) the upper block wraps around the octagon's corner as a quoin.
 * Geometry is in the cell's frame: origin on the shaft surface at the cell centre / row centre, +z outward.
 * a = apothem it is built for (other apothems: scale x/z by a2 / a in the instance matrix).
 */
export const STONE = { rowH: 2.73, gap: 0.075, depth: 0.11 };
export function stoneGroupGeo(a, corner) {
  const cw = 2 * a * Math.tan(Math.PI / 8) / 3, ch = STONE.rowH / 2, g = STONE.gap, d = STONE.depth;
  // block without its back face (it sits on the shaft), x0..x1 along the face, y0..y1
  const blk = (x0, x1, y0, y1, m) => {
    const b = new T.BoxGeometry(x1 - x0, y1 - y0, d); b.translate((x0 + x1) / 2, (y0 + y1) / 2, d / 2);
    b.setIndex(Array.from(b.index.array.slice(0, 30))); strip(b);
    const nb = b.toNonIndexed(); b.dispose(); if (m) nb.applyMatrix4(m); return nb;
  };
  const lo = [-ch + g / 2, -g / 2], up = [g / 2, ch - g / 2], parts = [blk(-cw / 2 + g / 2, cw / 2 - g / 2, lo[0], lo[1])];
  if (!corner) parts.push(blk(g / 2, cw - g / 2, up[0], up[1]));
  else {
    const e = 0.06;                                   // overlap past the corner closes the notch between the two halves
    parts.push(blk(g / 2, cw / 2 + e, up[0], up[1]));
    // the other half lies on the next face: built in that face's frame, then turned π/4 about the tower axis
    const m = new T.Matrix4().makeTranslation(-cw, 0, -a).multiply(new T.Matrix4().makeRotationY(Math.PI / 4)).multiply(new T.Matrix4().makeTranslation(0, 0, a));
    parts.push(blk(-1.5 * cw - e, -cw - g / 2, up[0], up[1], m));
  }
  const out = mergeGeometries(parts); parts.forEach((p) => p.dispose()); out.computeBoundingSphere();
  return out;
}

// outline (radius, height) of the bronze spire, used for the gold highlight shell
export const spireProfile = () => [[0.001, TOWER.spireBot], [1.05, TOWER.spireBot], [1.05, TOWER.spireBot + 1.15], [0.85, TOWER.spireBot + 1.15], [0.66, TOWER.spireBot + 7.0], [0.66, TOWER.spireBot + 7.4], [0.08, TOWER.spireTop], [0.2, TOWER.spireTop + 0.1], [0.001, TOWER.spireTop + 0.25]];
// the tower cross is its own mesh so it can light up when the spire is the chosen gift
export function crossGeo() {
  const v = new T.BoxGeometry(0.24, TOWER.crossTop - TOWER.spireTop, 0.24); v.translate(0, (TOWER.crossTop + TOWER.spireTop) / 2, 0);
  const h = new T.BoxGeometry(1.6, 0.26, 0.26); h.translate(0, TOWER.crossBar, 0);
  return mergeGeometries([v, h]);
}

/* ---------- west front: towers' inner wall, porch with granite columns, statues, gable ---------- */
export function buildFacade(B, M) {
  // all heights measured on the reference scan (porch floor ~3.6 m above the esplanade, arches spring at ~18 m)
  const fz = 30.2, FL = 3.6;                      // front plane of the façade wall, porch floor level
  B.add(box(17, 33, 3), M.lime, 0, 16.5, fz - 1.5, 0, { edges: true });
  // raised porch floor and the great flight of steps across the whole front, from the towers to the esplanade
  B.add(box(17.6, FL, 3.8), M.shade, 0, FL / 2, fz + 1.9, 0, { lo: 0 });
  const N = 22, run = 7.2 / N, rise = FL / N, z0 = 34.0;
  B.add(box(17.6, FL, z0 - fz - 3.8), M.shade, 0, FL / 2, (fz + 3.8 + z0) / 2, 0, { lo: 0 });
  for (let i = 0; i < N; i++) { const h = FL - i * rise; B.add(box(27.6, h, run), M.shade, 0, h / 2, z0 + (i + 0.5) * run, 0, { lo: 0 }); }
  // crypt porch set into the middle of the flight, with its lion on top
  const cz = z0 + 7.2 - 2.0;
  B.add(box(4.2, 2.9, 4.0), M.lime, 0, 1.45, cz, 0, { edges: true });
  B.add(tri(4.6, 0.9, 4.2), M.shade, 0, 2.9, cz);
  B.add(arch(1.6, 2.2, 0.1), M.dark, 0, 0, cz + 2.02);
  B.add(archFrame(1.6, 2.2, 0.25, 0.2), M.shade, 0, 0, cz + 2.08);
  B.add(box(0.9, 0.7, 1.7), M.granite, 0, 3.55, cz + 0.2);                                   // lion: body
  B.add(box(0.8, 1.0, 0.7), M.granite, 0, 4.0, cz + 0.9, 0, { rx: -0.2 });                   //       chest
  B.add(new T.SphereGeometry(0.42, 7, 5), M.granite, 0, 4.65, cz + 1.05);                     //       head and mane
  // porch interior, deep in shade: one central rectangular door between colonnettes, its gabled tympanum,
  // a band of bas-reliefs across the porch, an almond-shaped panel above the door, medallions in the side bays
  const ao = { ao: 0.82 }, wz = fz + 0.05;
  B.add(box(3.4, 6.3, 0.1), M.dark, 0, FL + 3.15, wz, 0, ao);
  [-1, 1].forEach((sd) => B.add(cyl(0.16, 0.16, 6.3, 6), M.granite, sd * 1.95, FL + 3.15, fz + 0.3, 0, ao));
  B.add(box(4.6, 0.5, 0.4), M.shade, 0, FL + 6.55, fz + 0.25, 0, ao);
  B.add(tri(4.8, 1.7, 0.3), M.carve, 0, FL + 6.8, fz + 0.2, 0, ao);
  B.add(statueGeo(1.2), M.shade, 0, FL + 6.85, fz + 0.4, 0, ao);
  [-1, 1].forEach((sd) => {
    B.add(box(5.0, 1.3, 0.3), M.carve, sd * 5.1, FL + 7.4, fz + 0.18, 0, ao);
    for (let k = 0; k < 10; k++) B.add(box(0.22, 0.85, 0.16), M.shade, sd * (2.9 + k * 0.47), FL + 7.4, fz + 0.38, 0, ao);   // relief figures
    B.add(ring(1.45, 1.8, 16), M.carve, sd * 5.0, FL + 12.0, fz + 0.12, 0, Object.assign({ s: [1, 1.18, 1] }, ao));
    B.add(new T.CircleGeometry(1.45, 16), M.carve, sd * 5.0, FL + 12.0, fz + 0.08, 0, Object.assign({ s: [1, 1.18, 1] }, ao));
    B.add(statueGeo(1.5), M.shade, sd * 5.0, FL + 11.1, fz + 0.25, 0, ao);                    // angel in the medallion
  });
  B.add(ring(0.75, 1.0, 16), M.carve, 0, FL + 11.6, fz + 0.12, 0, Object.assign({ s: [1, 2.3, 1] }, ao));   // mandorla
  B.add(new T.CircleGeometry(0.75, 16), M.dark, 0, FL + 11.6, fz + 0.08, 0, Object.assign({ s: [1, 2.3, 1] }, ao));
  // arcade: piers, three deep round arches with carved archivolts and soffits, granite columns on tall bases
  const pz = fz + 3.6, SP = 18.0, R = 2.2, TOP = 22.4;
  [[-7.35, 0.9], [-2.5, 1.2], [2.5, 1.2], [7.35, 0.9]].forEach(([px, w]) => B.add(box(w, SP - FL, 1.2), M.lime, px, FL + (SP - FL) / 2, pz - 0.6));
  [-7.65, 7.65].forEach((px) => B.add(box(0.6, TOP - SP, 1.2), M.lime, px, SP + (TOP - SP) / 2, pz - 0.6));
  [-4.9, 0, 4.9].forEach((dx) => {
    B.add(spandrel(5.0, R, TOP - SP, 1.2), M.lime, dx, SP, pz - 0.6);
    const sof = new T.CylinderGeometry(R, R, 1.2, 14, 1, true, Math.PI / 2, Math.PI);       // the arch's underside, in shade
    B.add(sof, M.carve, dx, SP, pz - 0.6, 0, { rx: Math.PI / 2, ao: 0.7 });
    B.add(archFrame(2 * R, R, 0.45, 0.4), M.carve, dx, SP, pz + 0.15, 0, { edges: true });       // carved archivolt
    B.add(archFrame(2 * R + 0.9, R + 0.45, 0.3, 0.3), M.shade, dx, SP, pz + 0.25);              // outer moulding
  });
  B.add(box(15.6, 1.6, 0.35), M.carve, 0, TOP + 0.8, pz + 0.12, 0, { lo: 0.3 });
  [-7.35, -2.5, 2.5, 7.35].forEach((ax) => {                                                    // angels with spread wings, in relief
    B.add(box(0.45, 1.1, 0.25), M.shade, ax, TOP + 0.75, pz + 0.35);
    B.add(new T.SphereGeometry(0.2, 6, 4), M.shade, ax, TOP + 1.45, pz + 0.35);
    [-1, 1].forEach((sd) => B.add(tri(1.5, 0.55, 0.12), M.shade, ax + sd * 0.85, TOP + 0.9, pz + 0.33, 0, { rz: sd * -0.25 }));
  });
  [-7.35, -2.5, 2.5, 7.35].forEach((cx) => {
    B.add(box(1.4, 1.0, 1.4), M.shade, cx, FL + 0.5, pz + 0.5);
    B.add(cyl(0.62, 0.7, 1.4, 10), M.shade, cx, FL + 1.7, pz + 0.5);                            // tall carved base
    B.add(cyl(0.42, 0.46, 15.9 - FL - 2.4, 12), M.granite, cx, (15.9 + FL + 2.4) / 2, pz + 0.5, 0, { lo: 0.05 });
    B.add(new T.CylinderGeometry(0.95, 0.48, 1.6, 10), M.carve, cx, 16.7, pz + 0.5);           // composite capital
    B.add(box(2.0, 0.5, 2.0), M.shade, cx, 17.75, pz + 0.5);
  });
  B.add(box(17.4, 0.6, 4.6), M.shade, 0, TOP + 1.9, fz + 1.9, 0, { edges: true });              // porch roof / balcony
  // gallery: nine narrow arched openings; the eight angels stand on pedestals in front of the piers between them
  const gz = fz + 2.2, GY = TOP + 2.2, GP = 1.72;
  B.add(box(15.2, 5.4, 0.1), M.carve, 0, GY + 2.7, fz + 0.06, 0, { ao: 0.8 });
  const gal = new T.Shape(); gal.moveTo(-7.8, 0); gal.lineTo(7.8, 0); gal.lineTo(7.8, 5.4); gal.lineTo(-7.8, 5.4); gal.closePath();
  for (let i = 0; i < 9; i++) { const cx = (i - 4) * GP, h = new T.Path(); h.moveTo(cx - 0.5, 0.45); h.lineTo(cx + 0.5, 0.45); h.lineTo(cx + 0.5, 3.9); h.absarc(cx, 3.9, 0.5, 0, Math.PI, false); h.lineTo(cx - 0.5, 0.45); gal.holes.push(h); }
  B.add(extrude(gal, 0.6, 6), M.lime, 0, GY, gz, 0, { edges: true });
  B.add(box(1.1, 5.4, 2.0), M.lime, -8.3, GY + 2.7, fz + 1.4); B.add(box(1.1, 5.4, 2.0), M.lime, 8.3, GY + 2.7, fz + 1.4);
  const st = statueGeo(2.9);
  for (let k = 0; k < 8; k++) {
    const sx = (k - 3.5) * GP, sz = gz + 0.55;
    B.add(box(0.7, 0.5, 0.6), M.shade, sx, GY + 0.7, sz);                                        // pedestal on the pier
    B.add(st, M.lime, sx, GY + 0.95, sz, 0, { lo: 0.15 });
    [-1, 1].forEach((sd) => B.add(box(0.12, 1.9, 0.45), M.lime, sx + sd * 0.3, GY + 2.6, sz - 0.25, 0, { rz: sd * 0.12 }));   // folded wings
  }
  B.add(box(16.0, 0.4, 0.8), M.shade, 0, GY + 5.6, fz + 2.1);
  // carved frieze of foliage above the gallery, then the cornice; the pediment above is low and wide
  // (apex angle ≈ 125°), its tympanum filled with a sculpted group around the Virgin and Child in a niche
  B.add(box(16.4, 1.9, 0.5), M.carve, 0, GY + 6.75, fz + 2.0, 0, { lo: 0.2 });
  for (let k = 0; k < 18; k++) B.add(box(0.36, 1.2, 0.18), M.shade, -7.65 + k * 0.9, GY + 6.75, fz + 2.3);   // foliage motifs
  const CY = GY + 7.95, GH = 4.3;
  B.add(box(17.6, 0.8, 3.2), M.shade, 0, CY, fz + 0.9, 0, { edges: true });
  B.add(tri(17.0, GH, 2.2), M.lime, 0, CY + 0.4, fz + 0.2, 0, { edges: true });
  const TW = 13.6, TH = GH * 0.74;
  B.add(tri(TW, TH, 0.3), M.carve, 0, CY + 0.75, fz + 1.35, 0, { lo: 0.25 });
  B.add(arch(1.3, 2.4, 0.2), M.shade, 0, CY + 0.8, fz + 1.45, 0, { ao: 0.85 });                   // niche
  B.add(statueGeo(1.9), M.lime, 0, CY + 0.8, fz + 1.65, 0, { lo: 0.2 });                           // the Virgin and Child
  [1.35, 2.3, 3.2, 4.1, 5.0, 5.8].forEach((dx) => {
    const room = TH * (1 - dx / (TW / 2)) - 0.1;
    [-1, 1].forEach((sd) => B.add(statueGeo(Math.max(0.5, room * 0.85)), M.lime, sd * dx, CY + 0.8, fz + 1.6, 0, { lo: 0.2 }));
  });
  const sl = Math.atan2(GH, 8.5), L = Math.hypot(8.5, GH);
  [-1, 1].forEach((sd) => B.add(box(L, 0.6, 2.6), M.shade, sd * 4.25, CY + 0.4 + GH / 2 + 0.25, fz + 0.25, 0, { rz: -sd * sl }));
  [-1, 1].forEach((sd) => { B.add(box(0.9, 1.0, 0.9), M.lime, sd * 8.4, CY + 0.9, fz + 0.4); B.add(new T.SphereGeometry(0.42, 7, 5), M.carve, sd * 8.4, CY + 1.0, fz + 0.95); });   // lion heads at the corners
  const ty = CY + 0.4 + GH;
  B.add(box(1.0, 1.0, 1.0), M.shade, 0, ty + 0.4, fz + 0.2);
  B.add(box(0.36, 2.8, 0.36), M.shade, 0, ty + 2.2, fz + 0.2); B.add(box(1.5, 0.36, 0.36), M.shade, 0, ty + 2.7, fz + 0.2);
}

/* ---------- nave: three bays per side between flat square piers, each a tall blind arch with three lancets and a rose window ---------- */
export function buildNave(B, M) {
  // pier and bay positions measured on the reference scan (the bays are uneven; the middle one carries the side apse)
  const top = 29.5, PIERS = [-19.3, -6.5, 9.7, 25.2], BAYS = [-12.9, 1.6, 17.4], PW = 4.4, PD = 1.3;
  B.add(box(24, top, 56.5), M.lime, 0, top / 2, -0.2, 0, { edges: true });
  // crest of small pointed fleurons along a line (x0..x1 along the wall direction), used on the parapets and pier heads
  const crest = (cx, cz, alongZ, len, y, step) => { const n = Math.max(1, Math.round(len / step)); for (let k = 0; k < n; k++) { const t = -len / 2 + (k + 0.5) * len / n; B.add(new T.ConeGeometry(0.13, 0.55, 4), M.lime, alongZ ? cx : cx + t, y, alongZ ? cz + t : cz, Math.PI / 4); } };
  const dentils = (cx, cz, alongZ, len, y, d) => { const n = Math.round(len / 0.45); for (let k = 0; k < n; k++) { const t = -len / 2 + (k + 0.5) * len / n; B.add(box(0.18, 0.55, d), M.shade, alongZ ? cx : cx + t, y, alongZ ? cz + t : cz); } };
  [-1, 1].forEach((sd) => {
    const ry = sd * Math.PI / 2, wx = sd * 12;
    // flat piers running straight to the ground; their heads rise a little above the parapet,
    // with a band of small corbels, a crest of fleurons and a carved finial (no square crenels)
    PIERS.forEach((bz) => {
      // plain ashlar pier, a little deeper below the window sills (a set-off with a sloped ledge), a carved bracket under the cornice
      B.add(box(PD, top, PW), M.lime, wx + sd * PD / 2, top / 2, bz, 0, { edges: true, lo: 0.15 });
      B.add(box(PD + 0.35, 10.6, PW + 0.2), M.lime, wx + sd * (PD + 0.35) / 2, 5.3, bz, 0, { edges: true, lo: 0.15 });
      B.add(box(PD + 0.45, 0.35, PW + 0.3), M.shade, wx + sd * (PD + 0.45) / 2, 10.75, bz);
      B.add(box(0.7, 1.2, 1.4), M.carve, wx + sd * (PD + 0.3), top - 1.9, bz);                       // carved bracket
      const hx = wx + sd * (PD / 2 - 0.1);
      B.add(box(PD + 0.4, 2.0, PW + 0.2), M.lime, hx, top + 0.8, bz, 0, { edges: true });             // pier head, a little above the parapet
      [-1, 1].forEach((o) => dentils(hx, bz + o * (PW / 2 + 0.14), false, PD + 0.4, top + 1.0, 0.12));
      dentils(wx + sd * (PD + 0.15), bz, true, PW + 0.2, top + 1.0, 0.12);
      B.add(box(PD + 0.7, 0.3, PW + 0.5), M.shade, hx, top + 1.95, bz);
      crest(wx + sd * (PD + 0.25), bz, true, PW + 0.4, top + 2.35, 0.6);
      [-1, 1].forEach((o) => crest(hx, bz + o * (PW / 2 + 0.2), false, PD + 0.6, top + 2.35, 0.6));
      B.add(statueGeo(1.3), M.carve, wx + sd * (PD + 0.2), top + 2.1, bz, 0, { lo: 0.1 });           // carved finial
    });
    BAYS.forEach((wz) => {
      const p = (dx, y, g, m, d, o) => B.add(g, m, wx + sd * d, y, wz + dx, ry, o);
      // crypt level: a low arcade of small round-headed windows between colonnettes
      for (let k = -2; k <= 2; k++) { p(k * 2.1, 1.4, arch(1.1, 2.6, 0.1), M.dark, 0.02); p(k * 2.1, 1.4, archFrame(1.1, 2.6, 0.18, 0.16), M.shade, 0.08); }
      for (let k = -2; k <= 1; k++) p(k * 2.1 + 1.05, 2.6, cyl(0.1, 0.1, 2.4, 5), M.shade, 0.2);
      p(0, 5.7, box(10.4, 1.5, 0.2), M.carve, 0.08, { lo: 0.2 });                                            // relief frieze
      p(0, 5.7, new T.CircleGeometry(0.75, 12), M.shade, 0.2);                                                 // its medallion
      // the bay window: a ~7 m arch from 11.4 m to 26 m, three tall lights between colonnettes,
      // a transom of small arches and a carved rosette in the tympanum; a carved band under the sill
      p(0, 10.7, box(7.8, 1.2, 0.2), M.carve, 0.08, { lo: 0.2 });
      p(0, 11.4, arch(7.2, 14.6, 0.12), M.shade, 0.03, { ao: 0.88 });
      p(0, 11.4, archFrame(7.2, 14.6, 0.18, 0.2), M.shade, 0.1);                                        // thin reveal
      p(0, 22.4, archFrame(7.2, 3.6, 0.85, 0.5), M.lime, 0.25, { edges: true });                          // thick hood arch, stopping at the springing line
      [-1, 1].forEach((o) => p(o * 4.0, 22.1, box(1.0, 0.6, 0.6), M.carve, 0.3));                           // its carved stops
      p(0, 11.6, box(7.0, 0.4, 0.45), M.shade, 0.18);
      for (let k = -1; k <= 1; k++) p(k * 2.0, 11.8, arch(1.5, 10.65, 0.1), M.dark, 0.08);                // three lights, filling the small arches
      [-1, 1].forEach((k) => { const dx = k * 1.0; p(dx, 11.8 + 4.85, cyl(0.12, 0.12, 9.7, 6), M.lime, 0.2); p(dx, 21.6, box(0.36, 0.3, 0.36), M.shade, 0.2); });
      [-1, 1].forEach((o) => p(o * 3.05, 11.8 + 4.85, cyl(0.14, 0.14, 9.7, 6), M.lime, 0.2));
      for (let k = -1; k <= 1; k++) p(k * 2.0, 21.5, archFrame(1.5, 0.95, 0.14, 0.12), M.lime, 0.15);   // small arches over the lights
      p(0, 23.9, ring(0.75, 1.0, 16), M.lime, 0.12);
      p(0, 23.9, new T.CircleGeometry(0.75, 16), M.carve, 0.09);
      for (let k = 0; k < 6; k++) p(0, 23.9, box(0.09, 1.4, 0.08), M.shade, 0.12, { rz: k * Math.PI / 6 });   // twelve petals
      p(0, 23.9, new T.CircleGeometry(0.2, 10), M.shade, 0.13);
    });
    B.add(box(56.5, 0.45, 0.35), M.shade, wx + sd * 0.12, 4.6, -0.2, ry);             // string course over the crypt arcade
    // cornice with a band of small corbels, the parapet and its crest of fleurons along the roof edge
    B.add(box(56.5, 0.5, 0.9), M.shade, wx + sd * 0.25, top - 0.4, -0.2, ry, { edges: true });
    B.add(box(56.5, 1.3, 0.45), M.lime, wx + sd * 0.4, top + 0.65, -0.2, ry);
    const segs = [[-28.4, PIERS[0]]]; for (let k = 0; k < PIERS.length - 1; k++) segs.push([PIERS[k], PIERS[k + 1]]);
    segs.forEach(([a0, a1]) => { const z0 = a0 + (a0 > -28 ? PW / 2 : 0), z1 = a1 - PW / 2, len = z1 - z0; if (len > 0.5) { dentils(wx + sd * 0.7, (z0 + z1) / 2, true, len, top + 0.6, 0.14); crest(wx + sd * 0.45, (z0 + z1) / 2, true, len, top + 1.55, 0.55); } });
  });
  // a small half-round side apse in the middle bay of each side, under a ribbed green half-dome
  [-1, 1].forEach((sd) => {
    // half-round drum (radius from the scan) under a low, flat ribbed half-cone in green copper that stays below the bay window
    const R = 6.3, H = 6.8, wx = sd * 12, t0 = sd > 0 ? 0 : Math.PI, zc = 2.4;
    B.add(new T.CylinderGeometry(R, R, H, 16, 2, false, t0, Math.PI), M.lime, wx, H / 2, zc, 0, { edges: true });
    B.add(new T.CylinderGeometry(R + 0.4, R + 0.4, 0.55, 16, 1, false, t0, Math.PI), M.shade, wx, H + 0.27, zc);
    B.add(new T.ConeGeometry(R + 0.5, 2.6, 24, 1, true, t0, Math.PI), M.bronze, wx, H + 0.55 + 1.3, zc, 0, { lo: 0 });
    for (let k = 0; k <= 16; k++) {                                                                // ribs radiating from the wall
      const th = t0 + k * Math.PI / 16, rm = (R + 0.5) / 2;
      B.add(box(0.12, 0.16, Math.hypot(R + 0.5, 2.6)), M.bronze, wx + Math.sin(th) * rm, H + 0.6 + 1.3, zc + Math.cos(th) * rm, th, { rx: Math.atan2(2.6, R + 0.5), lo: 0 });
    }
    for (let g = 1; g <= 3; g++) {                                                                 // three pairs of arched windows between pilasters
      const thg = t0 + g * Math.PI / 4;
      [-0.09, 0.09].forEach((o) => { const th = thg + o; B.add(arch(0.75, 2.6, 0.1), M.dark, wx + Math.sin(th) * (R + 0.02), 2.6, zc + Math.cos(th) * (R + 0.02), th); });
      B.add(archFrame(2.4, 3.4, 0.2, 0.18), M.shade, wx + Math.sin(thg) * (R + 0.06), 2.3, zc + Math.cos(thg) * (R + 0.06), thg);
    }
    for (let g = 0; g <= 4; g++) { const th = t0 + g * Math.PI / 4; B.add(box(0.7, H, 0.3), M.lime, wx + Math.sin(th) * (R + 0.12), H / 2, zc + Math.cos(th) * (R + 0.12), th); }
  });
  // flat-roofed sacristy against the north side, towards the apse
  B.add(box(8.3, 7.5, 16.6), M.lime, -15.8, 3.75, -12.3, 0, { edges: true });
  B.add(box(8.7, 0.5, 17.0), M.shade, -15.8, 7.75, -12.3);
  // slate roof rising well above the parapets (photos), with an iron cresting along the ridge
  const RH = 7.2;
  B.add(tri(24.6, RH, 57.5), M.slate, 0, top + 0.6, 0, 0, { edges: true, lo: 0 });
  B.add(box(0.3, 0.3, 57.5), M.dark, 0, top + 0.6 + RH + 0.1, 0, 0, { lo: 0 });
  for (let k = 0; k < 48; k++) B.add(new T.ConeGeometry(0.16, 0.7, 4), M.dark, 0, top + 0.6 + RH + 0.5, -28 + (k + 0.5) * 56 / 48, Math.PI / 4, { lo: 0 });
}

/* ---------- apse rotunda: arcaded podium, ring of tall columns, upper arches, green dome, St Michael ---------- */
export function buildApse(B, M) {
  // measured on the reference scan: a tall podium (r ≈ 8.8 m, up to 15 m) with an open gallery of small arches,
  // a slender rotunda (r ≈ 6 m) from 15 m to 36 m, and a low green copper cone with a flat top for St Michael
  const az = -36.0, back = (n, a0, a1) => { const out = []; for (let i = 0; i < n; i++) out.push(a0 + (a1 - a0) * (i + 0.5) / n); return out; };
  const on = (g, m, r, th, y, o) => B.add(g, m, Math.sin(th) * r, y, az + Math.cos(th) * r, th, o);
  const RP = 9.3, RD = 6.0, RV = RP / Math.cos(Math.PI / 8);
  // podium (counted on the scan): an octagon with a flat face to the back; on each outer face a statue niche below and an
  // open gallery of four small arches; the back face has a portal under a carved gable instead; flat pilasters on the corners
  B.add(oct(RP, 14.6, 3), M.lime, 0, 7.3, az, 0, { edges: true });
  for (let f = 2; f <= 6; f++) {
    const th = f * Math.PI / 4;
    if (f === 4) {
      B.onFace(arch(2.0, 3.8, 0.1), M.dark, 0, az, RP + 0.02, th, 0);
      B.onFace(archFrame(2.0, 3.8, 0.45, 0.4), M.carve, 0, az, RP + 0.1, th, 0, 0, { edges: true });
      B.onFace(tri(4.2, 1.6, 0.4), M.carve, 0, az, RP + 0.15, th, 4.4);
      B.onFace(box(2.6, 4.2, 0.35), M.carve, 0, az, RP + 0.12, th, 10.6, 0, { lo: 0.2 });        // carved cartouche
      B.onFace(tri(3.2, 1.4, 0.35), M.carve, 0, az, RP + 0.12, th, 12.7);
      [-2.6, 2.6].forEach((o) => { B.onFace(arch(1.1, 2.6, 0.1), M.shade, 0, az, RP + 0.03, th, 3.2, o, { ao: 0.85 }); B.onFace(statueGeo(2.0), M.lime, 0, az, RP + 0.25, th, 3.3, o); });
    } else {
      B.onFace(arch(1.2, 2.8, 0.1), M.shade, 0, az, RP + 0.03, th, 3.0, 0, { ao: 0.85 });
      B.onFace(statueGeo(2.2), M.lime, 0, az, RP + 0.25, th, 3.1, 0);
      for (let k = 0; k < 4; k++) { const o = (k - 1.5) * 1.35; B.onFace(arch(0.85, 2.3, 0.1), M.dark, 0, az, RP + 0.02, th, 9.1, o); }
      for (let k = 0; k < 3; k++) B.onFace(cyl(0.11, 0.11, 2.0, 5), M.shade, 0, az, RP + 0.2, th, 10.1, (k - 1) * 1.35);
    }
  }
  B.add(oct(RP + 0.3, 0.45), M.shade, 0, 8.7, az);
  B.add(oct(RP + 0.45, 0.45), M.shade, 0, 12.4, az);
  B.add(oct(RP + 0.45, 0.45), M.shade, 0, 14.6, az, 0, { edges: true });
  B.add(oct(RP + 0.25, 0.9), M.carve, 0, 15.3, az);                                                 // balustrade
  for (let f = 1; f <= 6; f++) {
    const c = f * Math.PI / 4 + Math.PI / 8, vx = Math.sin(c) * (RV - 0.1), vz = az + Math.cos(c) * (RV - 0.1);
    B.add(box(1.0, 15.6, 1.0), M.lime, vx, 7.8, vz, c, { lo: 0.1 });                                 // corner pilaster
    B.add(box(1.2, 0.6, 1.2), M.carve, vx, 15.9, vz, c);
  }
  // rotunda (counted on the scan): 12 bays around, one every 30°, the three facing the nave are built against it;
  // each bay a tall narrow window under a large round arch, a thick column at every junction, carved heads between the arches
  B.add(cyl(RD, RD, 20.4, 24, 4), M.lime, 0, 15.2 + 10.2, az, 0, { edges: true });
  B.add(cyl(RD + 0.35, RD + 0.4, 3.0, 24), M.lime, 0, 16.6, az);                                     // plinth
  B.add(cyl(RD + 0.45, RD + 0.45, 0.35, 24), M.shade, 0, 18.0, az);
  for (let k = 0; k < 12; k++) {
    const th = k * Math.PI / 6, jt = th + Math.PI / 12;
    const jx = Math.sin(jt) * (RD + 0.45), jz = az + Math.cos(jt) * (RD + 0.45);
    if (Math.cos(jt) < 0.8) {
      B.add(cyl(0.34, 0.38, 9.2, 8), M.lime, jx, 18.2 + 4.6, jz, 0, { lo: 0.05 });                  // column
      B.add(new T.CylinderGeometry(0.6, 0.36, 0.8, 8), M.carve, jx, 27.8, jz);                     // capital
      B.add(box(1.0, 0.4, 1.0), M.shade, jx, 28.4, jz, jt);
      B.add(new T.SphereGeometry(0.42, 6, 4), M.carve, Math.sin(jt) * (RD + 0.3), 31.4, az + Math.cos(jt) * (RD + 0.3));   // carved head
    }
    if (Math.cos(th) > 0.75) continue;                                                                // bays against the nave
    on(arch(1.0, 9.9, 0.1), M.dark, RD + 0.02, th, 18.9);
    [-1, 1].forEach((o) => on(cyl(0.12, 0.12, 9.0, 6), M.shade, RD + 0.15, th + o * 0.1, 23.4));   // colonnettes framing the window
    on(ring(0.45, 0.7, 12), M.carve, RD + 0.06, th, 29.6);                                           // carved roundel over it
    on(archFrame(2.9, 1.5, 0.45, 0.45), M.carve, RD + 0.3, th, 28.6, { edges: true });               // the large arch
  }
  B.add(cyl(RD + 0.2, RD + 0.2, 1.4, 24), M.carve, 0, 33.4, az);                                    // carved frieze
  B.add(cyl(RD + 0.6, RD + 0.45, 0.7, 24), M.shade, 0, 34.45, az, 0, { edges: true });
  B.add(cyl(RD + 0.5, RD + 0.5, 0.6, 24), M.carve, 0, 35.1, az);
  // low ribbed cone in green copper, with a flat top
  const roof = new T.LatheGeometry([[RD + 0.75, 0], [RD + 0.6, 0.25], [1.7, 3.6], [1.7, 3.85], [0.001, 3.9]].map(([r, y]) => new T.Vector2(r, y)), 24);
  B.add(roof, M.bronze, 0, 35.5, az, 0, { lo: 0 });
  for (let q = 0; q < 24; q++) { const th = q * Math.PI / 12, rm = (RD + 0.6 + 1.7) / 2; B.add(box(0.14, 0.18, 5.6), M.bronze, Math.sin(th) * rm, 37.35, az + Math.cos(th) * rm, th, { rx: 0.63, lo: 0 }); }
  B.add(cyl(1.5, 1.6, 0.5, 12), M.shade, 0, 39.65, az);
  // St Michael slaying the dragon (about 10 m with his spear), facing the city (−z)
  const mb = 39.9, MS = (geo, x, y, z, o) => B.add(geo, M.spire, x, mb + y, az + z, 0, Object.assign({ lo: 0 }, o));
  MS(new T.SphereGeometry(1.0, 8, 6), 0, 0.55, 0.1, { s: [1.3, 0.55, 1.1] });                                   // the dragon: coiled body
  MS(new T.ConeGeometry(0.35, 1.4, 6), 0.2, 0.8, -1.1, { rx: -1.3 });                                          //   its head, snarling forward
  [-1, 1].forEach((sd) => {
    const w = new T.Shape([[0, 0], [2.3, 0.7], [2.1, 0.15], [1.6, 0.25], [1.5, -0.25], [0.9, -0.05], [0.7, -0.4]].map(([px, py]) => new T.Vector2(px * sd, py)));
    MS(extrude(w, 0.1, 1), sd * 0.6, 0.9, 0.2);                                               //   bat wings spread sideways
  });
  [-1, 1].forEach((sd) => MS(cyl(0.18, 0.22, 2.3, 7), sd * 0.28, 2.2, 0, { rz: sd * 0.06 }));                   // legs
  MS(new T.CylinderGeometry(0.5, 0.72, 1.4, 10), 0, 3.75, 0);                                                  // tunic skirt
  MS(new T.CylinderGeometry(0.62, 0.5, 1.8, 10), 0, 5.25, 0, { s: [1, 1, 0.8] });                               // breastplate
  MS(new T.SphereGeometry(0.36, 10, 7), 0, 6.45, -0.03);                                                        // head
  [-1, 1].forEach((sd) => {
    const w = new T.Shape([[0, 0], [0.9, 0.1], [1.9, 2.3], [2.35, 4.3], [1.75, 3.9], [1.25, 3.2], [0.65, 2.2], [0.2, 1.0]].map(([px, py]) => new T.Vector2(px * sd, py)));
    MS(extrude(w, 0.14, 1), sd * 0.3, 5.3, 0.35, { rx: 0.15 });                                   // wings raised in a V
    MS(cyl(0.12, 0.14, 1.2, 6), sd * 0.38, 5.35, -0.4, { rx: -0.9, rz: sd * 0.4 });                              // arms gripping the spear
  });
  MS(cyl(0.07, 0.07, 9.2, 6), 0, 4.8, -0.62);                                                                  // spear, point down into the dragon
  MS(box(0.5, 0.07, 0.07), 0, 9.1, -0.62); MS(new T.ConeGeometry(0.12, 0.5, 4), 0, 9.6, -0.62);               // its cross-shaped head
}

/* ---------- the old chapel and its bell tower with the gilded Virgin (+x side) ---------- */
export function buildChapel(B, M) {
  // the old chapel on the +x side, from the aerial photos and the scan (heights): a long rendered body with stone pilaster
  // strips, rectangular windows and an arched door under a low tiled roof; a taller hipped pavilion at the far end;
  // the entrance block with its great arch facing the esplanade; the square bell tower carrying the gilded Virgin
  // the bell tower (9 m square, from the scan) stands flush with the street face of the chapel
  const cx = 29.0, cz = 0.5, ex = 33.5;
  const segWin = (w, h, d) => { const r = w * 0.17, R = (w * w / 4 + r * r) / (2 * r), a = Math.asin(w / 2 / R), sh = new T.Shape(); sh.moveTo(-w / 2, 0); sh.lineTo(-w / 2, h - r); sh.absarc(0, h - R, R, Math.PI / 2 + a, Math.PI / 2 - a, true); sh.lineTo(w / 2, 0); sh.closePath(); return extrude(sh, d, 8); };
  B.add(box(6.6, 10, 34), M.ochre, 16.2, 5, -12.0);                                // low link to the nave
  B.add(box(6.8, 0.5, 34.2), M.slate, 16.2, 10.25, -12.0, 0, { lo: 0 });
  // main body
  const bz0 = -25.0, bz1 = -4.0, bl = bz1 - bz0, bm = (bz0 + bz1) / 2;
  B.add(box(14, 12.5, bl), M.ochre, 26.5, 6.25, bm, 0, { edges: true });
  B.add(box(14.6, 0.5, bl + 0.4), M.shade, 26.5, 12.5, bm);
  B.add(tri(15.0, 3.2, bl + 0.6), M.tile, 26.5, 12.7, bm, 0, { edges: true, lo: 0 });
  for (let k = 0; k <= 4; k++) {                                                                               // stone pilasters, stopping ~2 m under the eaves (scan, photos)
    const pz = bz0 + k * bl / 4;
    B.add(box(0.7, 10.6, 1.0), M.lime, ex + 0.3, 5.3, pz);
    B.add(tri(1.0, 0.5, 0.7), M.lime, ex + 0.3, 10.6, pz, Math.PI / 2);                                         // sloping cap
  }
  for (let k = 0; k < 4; k++) {
    const wz = bz0 + (k + 0.5) * bl / 4;
    B.onFace(segWin(2.6, 3.1, 0.1), M.dark, 26.5, wz, 7.03, Math.PI / 2, 6.3);                                // large windows under flat arches
    B.onFace(box(3.0, 0.3, 0.3), M.lime, 26.5, wz, 7.1, Math.PI / 2, 6.2);
    if (k === 2) { B.onFace(arch(1.8, 3.4, 0.1), M.dark, 26.5, wz, 7.03, Math.PI / 2, 0); B.onFace(archFrame(1.8, 3.4, 0.3, 0.25), M.lime, 26.5, wz, 7.08, Math.PI / 2, 0); }   // arched door
  }
  // hipped pavilion at the far end, towards the apse
  const pz0 = -33.0, pz1 = bz0, pl = pz1 - pz0, pm = (pz0 + pz1) / 2;
  B.add(box(14.6, 15, pl), M.ochre, 26.8, 7.5, pm, 0, { edges: true });
  B.add(box(15.2, 0.5, pl + 0.6), M.shade, 26.8, 15.1, pm);
  // hipped roof: a four-sided pyramid turned square to the walls before it is stretched to the pavilion's plan
  const hip = new T.ConeGeometry(1, 1, 4, 1); hip.rotateY(Math.PI / 4);
  B.add(hip, M.tile, 26.8, 15.35 + 2.0, pm, 0, { s: [15.4 / Math.SQRT2, 4.0, (pl + 0.8) / Math.SQRT2], lo: 0 });
  [-0.8, 0.8].forEach((o) => B.add(box(0.1, 1.9, 1.2), M.dark, 34.12, 11.6, pm + o));                         // the pair of windows seen in the photos
  // front of the chapel on the esplanade (photos): a stone porch block under a steep gable edged with small arches,
  // a deep round-arched portal of several orders with a rectangular door and an oculus in its tympanum,
  // a narrow bay with a slit window on the right, and on the left a lower wall with an open arched passage
  const fz = 10.3, gx = 26.5, GW = 9.0, GH0 = 10.0, GHt = 4.0;
  B.add(box(GW, GH0, 5.2), M.carve, gx, GH0 / 2, fz - 2.6, 0, { edges: true });
  B.add(tri(GW + 0.4, GHt, 0.6), M.carve, gx, GH0, fz - 0.2, 0, { edges: true });                            // stone gable
  B.add(tri(GW + 0.2, GHt - 0.1, 4.8), M.slate, gx, GH0, fz - 2.9, 0, { lo: 0 });                            // slate roof behind it
  const sl = Math.atan2(GHt, (GW + 0.4) / 2);
  for (let k = 1; k < 8; k++) [-1, 1].forEach((sd) => {                                                       // small arches along the raking edges
    const t = k / 8, x = gx + sd * (GW + 0.4) / 2 * (1 - t), y = GH0 + GHt * t - 0.55;
    B.add(arch(0.45, 0.6, 0.1), M.shade, x, y, fz + 0.12, 0, { ao: 0.9 });
  });
  [-1, 1].forEach((sd) => B.add(box(Math.hypot((GW + 0.4) / 2, GHt) + 0.3, 0.35, 0.8), M.carve, gx + sd * (GW + 0.4) / 4, GH0 + GHt / 2 + 0.15, fz + 0.1, 0, { rz: -sd * sl }));
  B.add(box(GW + 0.6, 0.4, 0.8), M.shade, gx, GH0 - 0.1, fz + 0.1);
  // the portal: three receding orders, the door and the oculus
  B.add(archFrame(5.6, 8.4, 0.55, 0.9), M.carve, gx, 0, fz + 0.45, 0, { edges: true });                      // outer order, projecting
  B.add(archFrame(4.5, 7.85, 0.5, 0.6), M.shade, gx, 0, fz + 0.3, 0, { ao: 0.85 });
  B.add(archFrame(3.6, 7.4, 0.45, 0.4), M.carve, gx, 0, fz + 0.2, 0, { ao: 0.8 });
  B.add(arch(3.6, 7.4, 0.1), M.dark, gx, 0, fz + 0.03, 0, { ao: 0.8 });                                      // deep shadow of the portal
  B.add(arch(3.6, 1.8, 0.12), M.shade, gx, 5.6, fz + 0.08, 0, { ao: 0.75 });                                  // tympanum over the door
  B.add(box(3.6, 0.35, 0.3), M.carve, gx, 5.45, fz + 0.15);                                                  // lintel
  B.add(ring(0.3, 0.48, 12), M.carve, gx, 6.4, fz + 0.16);
  // narrow bay on the right with a slit window
  B.add(box(2.6, 9.0, 5.2), M.carve, gx + GW / 2 + 1.3, 4.5, fz - 2.6, 0, { edges: true });
  B.add(arch(0.6, 2.4, 0.1), M.dark, gx + GW / 2 + 1.3, 5.2, fz + 0.03);
  B.add(box(3.0, 0.35, 5.6), M.shade, gx + GW / 2 + 1.3, 9.15, fz - 2.6);
  // lower wall on the left, towards the basilica, with an open arched passage
  B.add(box(3.4, 7.6, 3.0), M.carve, gx - GW / 2 - 1.7, 3.8, fz - 1.5, 0, { edges: true });
  B.add(arch(2.2, 5.4, 0.1), M.dark, gx - GW / 2 - 1.7, 0, fz + 0.03, 0, { ao: 0.85 });
  B.add(archFrame(2.2, 5.4, 0.3, 0.25), M.shade, gx - GW / 2 - 1.7, 0, fz + 0.1);
  // bell tower: plain lower storeys, a stage of paired arched windows, an oculus, a stage of triple small windows,
  // then an octagonal stage with paired arches and small gables, a bulbous ribbed slate dome and a little lantern
  // the tower is dressed stone (photos): a slightly tapering lower stage with chamfered corners, then a straight upper stage
  // lower stage: a square with chamfered corners (half-width hb at the bottom, ht at the top, chamfer c), tapering upwards
  const chamf = (hb, ht, c, h) => {
    const sh = new T.Shape([[-hb + c, -hb], [hb - c, -hb], [hb, -hb + c], [hb, hb - c], [hb - c, hb], [-hb + c, hb], [-hb, hb - c], [-hb, -hb + c]].map(([a, b]) => new T.Vector2(a, b)));
    const g = new T.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false }); g.rotateX(-Math.PI / 2);
    const ps = g.attributes.position; for (let i = 0; i < ps.count; i++) { const k = 1 + (ht / hb - 1) * (ps.getY(i) / h); ps.setX(i, ps.getX(i) * k); ps.setZ(i, ps.getZ(i) * k); }
    g.computeVertexNormals(); return g;
  };
  B.add(chamf(4.75, 4.42, 0.55, 21.4), M.carve, cx, 0, cz, 0, { edges: true });
  B.add(box(8.6, 8.6, 8.6), M.carve, cx, 21.4 + 4.3, cz, 0, { edges: true });
  B.add(box(9.6, 0.6, 9.6), M.shade, cx, 12.8, cz); B.add(box(9.3, 0.6, 9.3), M.shade, cx, 21.4, cz); B.add(box(9.2, 0.6, 9.2), M.shade, cx, 29.6, cz);
  const tdent = (y, h) => [0, Math.PI / 2, Math.PI, -Math.PI / 2].forEach((th) => { for (let k = 0; k < 14; k++) B.onFace(box(0.25, 0.45, 0.2), M.shade, cx, cz, h + 0.1, th, y, -(h - 0.2) + (k + 0.5) * 2 * (h - 0.2) / 14); });
  tdent(20.8, 4.45); tdent(29.0, 4.3);                                                                                    // bands of small corbels under the cornices
  [0, Math.PI / 2, Math.PI, -Math.PI / 2].forEach((th) => {
    B.onFace(segWin(1.6, 2.2, 0.1), M.dark, cx, cz, 4.63, th, 7.6);                                         // one window low down
    [-1.45, 1.45].forEach((o) => { B.onFace(arch(1.8, 4.6, 0.2), M.dark, cx, cz, 4.5, th, 14.6, o); B.onFace(archFrame(1.8, 4.6, 0.22, 0.2), M.lime, cx, cz, 4.56, th, 14.6, o); });
    B.onFace(ring(0.4, 0.62, 12), M.lime, cx, cz, 4.52, th, 19.0); B.onFace(new T.CircleGeometry(0.4, 12), M.dark, cx, cz, 4.5, th, 19.0);
    [-0.95, 0, 0.95].forEach((o) => { B.onFace(arch(0.65, 2.4, 0.2), M.dark, cx, cz, 4.32, th, 24.6, o); });
    [-1.42, -0.48, 0.48, 1.42].forEach((o) => B.onFace(cyl(0.1, 0.1, 2.0, 5), M.lime, cx, cz, 4.46, th, 25.6, o));
    [-1, 1].forEach((sd) => { B.onFace(box(1.7, 0.8, 0.22), M.lime, cx, cz, 4.42, th, 30.3, sd * 3.5); for (let k = 0; k < 2; k++) B.onFace(box(0.35, 0.45, 0.1), M.dark, cx, cz, 4.54, th, 30.3, sd * (3.1 + k * 0.8)); });   // balustrade in the corners
  });
  // octagonal stage set back inside the balustrade: paired open arches on every face under a pointed gable with an oculus and a cross
  B.add(oct(4.25, 3.4, 2), M.carve, cx, 31.6, cz, 0, { edges: true });                                       // as wide as the tower
  for (let f = 0; f < 8; f++) {
    const th = f * Math.PI / 4, [vx, vz] = [cx + Math.sin(th + Math.PI / 8) * 4.6, cz + Math.cos(th + Math.PI / 8) * 4.6];
    [-0.5, 0.5].forEach((o) => B.onFace(arch(0.7, 2.4, 0.15), M.dark, cx, cz, 4.27, th, 30.3, o));
    B.onFace(tri(3.4, 2.5, 0.3), M.carve, cx, cz, 4.22, th, 33.2, 0, { edges: true });
    B.onFace(ring(0.2, 0.32, 10), M.shade, cx, cz, 4.39, th, 34.0);
    B.onFace(box(0.12, 0.6, 0.12), M.carve, cx, cz, 4.22, th, 36.0); B.onFace(box(0.4, 0.12, 0.12), M.carve, cx, cz, 4.22, th, 36.05);   // small cross
    B.add(cyl(0.14, 0.14, 3.4, 5), M.lime, vx, 31.6, vz);                                                     // corner colonnette
  }
  // tall ribbed dome in slate, its eight ribs picked out in a lighter grey
  const domeP = [[4.0, 0], [4.15, 1.2], [3.95, 3.2], [3.3, 5.2], [2.3, 6.8], [1.2, 7.9], [0.6, 8.4], [0.001, 8.6]];   // elongated bell shape (photos)
  B.add(new T.LatheGeometry(domeP.map(([r, y]) => new T.Vector2(r / Math.cos(Math.PI / 8), y)), 8), M.slate, cx, 33.3, cz, Math.PI / 8, { lo: 0 });
  for (let f = 0; f < 8; f++) { const c = f * Math.PI / 4 + Math.PI / 8; for (let k = 0; k < domeP.length - 2; k++) { const [r0, y0] = domeP[k], [r1, y1] = domeP[k + 1], rr0 = r0 / Math.cos(Math.PI / 8), rr1 = r1 / Math.cos(Math.PI / 8); const L = Math.hypot(rr1 - rr0, y1 - y0); B.add(box(0.16, L, 0.16), M.shade, cx + Math.sin(c) * (rr0 + rr1) / 2, 33.3 + (y0 + y1) / 2, cz + Math.cos(c) * (rr0 + rr1) / 2, c, { rx: Math.atan2(rr1 - rr0, y1 - y0), lo: 0 }); } }
  // little arcaded lantern and the pedestal of the statue
  B.add(oct(0.8, 1.0), M.carve, cx, 42.2, cz);
  for (let f = 0; f < 8; f++) B.onFace(arch(0.32, 0.7, 0.1), M.dark, cx, cz, 0.81, f * Math.PI / 4, 41.8);
  B.add(cyl(0.95, 1.05, 0.6, 10), M.shade, cx, 43.0, cz);                                                    // pedestal
  // gilded statue of the Virgin (about 8 m with her crown), standing, facing the city (−z): a long robe falling
  // straight, a veil, a crown, her forearms held forward with open hands
  const vy = 43.3, g = M.gold, V = (geo, x, y, z, o) => B.add(geo, g, cx + x, vy + y, cz + z, 0, Object.assign({ lo: 0 }, o));
  B.add(cyl(1.15, 1.25, 0.4, 12), M.shade, cx, vy + 0.2, cz);                                       // base
  const robe = new T.LatheGeometry([[0.001, 0], [1.2, 0], [1.16, 0.4], [1.1, 1.5], [1.0, 2.8], [0.9, 3.9], [0.8, 4.6], [0.76, 5.1], [0.58, 5.45], [0.24, 5.65], [0.001, 5.7]].map(([r, y]) => new T.Vector2(r, y)), 14);
  V(robe, 0, 0.4, 0, { s: [1, 1, 0.78] });
  V(new T.CylinderGeometry(0.44, 0.82, 1.3, 12, 1, true), 0, 5.6, 0.08);                            // veil falling on the shoulders
  V(new T.SphereGeometry(0.42, 12, 8), 0, 6.15, -0.05);                                             // head
  V(cyl(0.36, 0.33, 0.28, 12, 1), 0, 6.62, 0);                                                      // crown band
  for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; V(new T.SphereGeometry(0.09, 5, 3), Math.sin(a) * 0.34, 6.84, Math.cos(a) * 0.34); }
  [-1, 1].forEach((sd) => {
    V(cyl(0.16, 0.22, 1.4, 8), sd * 0.78, 4.5, -0.7, { rx: -1.15, rz: sd * 0.22 });                   // forearm held forward, in its sleeve
    V(new T.SphereGeometry(0.17, 6, 4), sd * 0.9, 4.18, -1.32, { s: [1.1, 0.6, 1.3] });             // open hand
  });
}
