import * as THREE from 'three';
import { PartBuilder, makeMaterials, buildTower, buildFacade, buildNave, buildApse, buildChapel, crossGeo, spireProfile, TOWER } from './basilica-model.js';

/*
 * Basilica — the 3D view of Notre-Dame de Fourvière used by the donation page.
 * Procedural, low-poly model (no external assets). Proportions follow a reference scan.
 *
 *   const view = new Basilica(canvas, { compact, onState });
 *   view.update({ tower, sel, selRow, selSpire, focusKey, mine });
 *   view.zoomIn() / view.zoomOut() / view.toggleOverview() / view.recenter() / view.dispose()
 *
 * Stones are identified as row letter (A = top/cornice … E) + index 1–24 around the octagon.
 */
export class Basilica {
  constructor(canvas, opts = {}) {
    this.props = { tower: 0, sel: null, selRow: null, selSpire: false, focusKey: 0, mine: {}, compact: !!opts.compact };
    this.state = { overview: false, loading: true };
    this.onState = opts.onState || null;
    this.init(canvas);
  }
  setState(o, cb) { Object.assign(this.state, o); if (this.onState) this.onState(Object.assign({}, this.state)); if (cb) cb(); }
  update(p) { Object.assign(this.props, p); this.sync(); }
  zoomIn() { this.zoom(0.8); }
  zoomOut() { this.zoom(1.25); }
  toggleOverview() { this.setState({ overview: !this.state.overview }); this.sync(); }
  recenter() {
    const go = () => { const P = this.props; if (P.sel || P.selRow || P.selSpire) this.focusSel(); else this.focus(); };
    if (this.state.overview) { this.setState({ overview: false }); this.sync(); }
    go();
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    if (this.io) this.io.disconnect();
    if (this.onVis) document.removeEventListener('visibilitychange', this.onVis);
    if (this.ro) this.ro.disconnect();
    if (this.off) this.off();
    if (this.r) this.r.dispose();
  }
  sync() {
    if (!this.ready) return;
    const P = this.props, L = this.last || {};
    const mineKey = JSON.stringify(P.mine || {});
    const towerOrView = L.tower !== P.tower || L.overview !== this.state.overview;
    const look = L.sel !== P.sel || L.selRow !== P.selRow || !!L.selSpire !== !!P.selSpire || L.mineKey !== mineKey || L.tower !== P.tower;
    const refocus = L.focusKey !== P.focusKey && !!P.focusKey;
    this.last = { tower: P.tower, overview: this.state.overview, sel: P.sel, selRow: P.selRow, selSpire: !!P.selSpire, mineKey: mineKey, focusKey: P.focusKey };
    if (towerOrView) this.focus();
    if (look) this.paint();
    if (refocus) this.focusSel();
  }
  towersPos() { return [[-11.66, 28.62], [11.86, 28.62], [11.97, -28.62], [-11.34, -28.62]]; }
  apothem(t) { return t < 2 ? 3.69 : 4.05; }
  rowY(rr) { return 26.0 - (rr + 0.5) * 2.73; }
  init(cv) {
    const T = THREE;
    const r = new T.WebGLRenderer({ canvas: cv, antialias: true, alpha: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.shadowMap.enabled = true; r.shadowMap.type = T.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;                       // static building + fixed sun: render the shadow map once
    this.r = r;
    const scene = new T.Scene();
    const cam = new T.PerspectiveCamera(35, 1, 1, 2000);
    this.cam = cam;
    scene.fog = new T.Fog(0xF7F9FC, 260, 520); this.fogRef = scene.fog;
    // light: cool sky / warm ground bounce, a warm sun from the front-right casting shadows, a faint back fill
    this.light = { hemi: 1.6, sun: 3.4 };
    const hemi = new T.HemisphereLight(0xE2EAF7, 0xEAE3D6, this.light.hemi); scene.add(hemi); this.hemi = hemi;
    const sun = new T.DirectionalLight(0xFFF0DC, this.light.sun); sun.position.set(48, 100, 72); scene.add(sun); scene.add(sun.target); this.sun = sun;
    sun.castShadow = true;
    const sm = this.props.compact ? 1024 : 2048;
    sun.shadow.mapSize.set(sm, sm);
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = this.props.compact ? 0.09 : 0.05; sun.shadow.radius = 3;
    const fill = new T.DirectionalLight(0xDCE6FF, 0.5); scene.add(fill); this.fill = fill;   // opposite the sun, see fitShadow()
    // --- procedural basilica, proportions measured from a reference scan (1 unit ≈ 1 m) ---
    const edgeMat = new T.LineBasicMaterial({ color: 0x1A2F4A, transparent: true, opacity: 0.1 });
    // --- scenery: sky, hilltop, esplanade, belvedere terrace, trees, contact shadow ---
    this.skyMat = new T.ShaderMaterial({
      uniforms: { uDim: { value: 0 } }, side: T.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying float vY; void main(){ vY = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform float uDim; varying float vY; void main(){ vec3 hor = vec3(0.969, 0.976, 0.988); vec3 top = vec3(0.80, 0.87, 0.95); vec3 c = mix(hor, top, smoothstep(0.0, 0.55, vY)); c = mix(c, c * vec3(0.86, 0.89, 0.93), uDim); gl_FragColor = vec4(c, 1.0); }'
    });
    scene.add(new T.Mesh(new T.SphereGeometry(900, 32, 16), this.skyMat));
    scene.background = null;
    const flat = (c) => new T.MeshLambertMaterial({ color: c });
    // the hill: flat top, slopes falling away (centred a little towards the front)
    const HX = 5, HZ = 8;
    const prof = [[0, 0], [70, 0], [76, -1.6], [88, -8], [102, -16], [118, -22], [136, -25.5], [170, -26]];
    const hillY = (r) => { for (let i = 1; i < prof.length; i++) if (r <= prof[i][0]) { const [r0, y0] = prof[i - 1], [r1, y1] = prof[i]; return y0 + (y1 - y0) * (r - r0) / (r1 - r0); } return -26; };
    const hill = new T.Mesh(new T.LatheGeometry(prof.map(([r, y]) => new T.Vector2(r, y)).reverse(), 64), flat(0xBFCDA8)); hill.position.set(HX, -0.06, HZ); hill.receiveShadow = true; scene.add(hill);
    const lawn = new T.Mesh(new T.CircleGeometry(70, 64), flat(0xD9DFCB)); lawn.rotation.x = -Math.PI / 2; lawn.position.set(HX, -0.04, HZ); lawn.receiveShadow = true; scene.add(lawn);
    const low = new T.Mesh(new T.CircleGeometry(900, 48), new T.MeshBasicMaterial({ color: 0xE6ECE8 })); low.rotation.x = -Math.PI / 2; low.position.y = -26.1; scene.add(low);
    // paved footprint around the basilica and the esplanade in front of the portal
    const paving = flat(0xECE7DE);
    const foot = new T.Mesh(new T.PlaneGeometry(62, 104), paving); foot.rotation.x = -Math.PI / 2; foot.position.set(4, 0, -2); foot.receiveShadow = true; scene.add(foot);
    const espl = new T.Mesh(new T.PlaneGeometry(64, 30), paving); espl.rotation.x = -Math.PI / 2; espl.position.set(0, 0.01, 60); espl.receiveShadow = true; scene.add(espl);
    const joints = []; for (let i = -32; i <= 32; i += 4) joints.push(i, 0.03, 45, i, 0.03, 75); for (let j = 45; j <= 75; j += 4) joints.push(-32, 0.03, j, 32, 0.03, j);
    const jg = new T.BufferGeometry(); jg.setAttribute('position', new T.Float32BufferAttribute(joints, 3));
    scene.add(new T.LineSegments(jg, new T.LineBasicMaterial({ color: 0xC9C2B6, transparent: true, opacity: 0.5 })));
    const lampMat = flat(0x2A3644), glassMat = new T.MeshLambertMaterial({ color: 0xFFF2CF, emissive: 0x6b5a2a });
    [-28, 28].forEach((lx) => [48, 58, 68].forEach((lz) => {
      const p = new T.Mesh(new T.CylinderGeometry(0.12, 0.18, 4.2, 8), lampMat); p.position.set(lx, 2.1, lz); scene.add(p);
      const g = new T.Mesh(new T.BoxGeometry(0.55, 0.7, 0.55), glassMat); g.position.set(lx, 4.5, lz); scene.add(g);
      const c = new T.Mesh(new T.ConeGeometry(0.45, 0.4, 4), lampMat); c.position.set(lx, 5.05, lz); c.rotation.y = Math.PI / 4; scene.add(c);
    }));
    // belvedere terrace behind the apse: paved crescent and balustrade looking over the city
    const TA = Math.PI / 2 + 0.25, TL = Math.PI - 0.5, TR = 19;
    const terr = new T.Mesh(new T.RingGeometry(10.6, TR, 48, 1, TA - Math.PI / 2, TL), paving);
    terr.rotation.x = -Math.PI / 2; terr.position.set(0, 0.02, -36.5); terr.receiveShadow = true; scene.add(terr);
    const rail = new T.Mesh(new T.TorusGeometry(TR, 0.16, 6, 64, TL), flat(0xF3EEE4));
    rail.rotation.x = -Math.PI / 2; rail.rotation.z = TA - Math.PI / 2; rail.position.set(0, 1.15, -36.5); scene.add(rail);
    const nPost = 46, postG = new T.CylinderGeometry(0.13, 0.17, 1.1, 6), posts = new T.InstancedMesh(postG, flat(0xF3EEE4), nPost), pd = new T.Object3D();
    for (let i = 0; i < nPost; i++) { const a = (TA - Math.PI / 2) + TL * (i / (nPost - 1)); pd.position.set(Math.cos(a) * TR, 0.55, -36.5 - Math.sin(a) * TR); pd.updateMatrix(); posts.setMatrixAt(i, pd.matrix); }
    scene.add(posts);
    // trees on the slopes and around the sides, kept clear of the portal and the towers
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const treeG = new T.IcosahedronGeometry(1, 1), nT = 150, trees = new T.InstancedMesh(treeG, new T.MeshLambertMaterial({ color: 0xffffff }), nT);
    const greens = [0x7FA36A, 0x6C9460, 0x93B37A, 0x5F8758].map((c) => new T.Color(c));
    let placed = 0, guard = 0;
    while (placed < nT && guard++ < 4000) {
      const a = rnd() * Math.PI * 2, r = 52 + rnd() * 70, tx = HX + Math.sin(a) * r, tz = HZ + Math.cos(a) * r;
      if (Math.abs(a) < 0.75 || Math.abs(a - Math.PI * 2) < 0.75) continue;          // keep the esplanade side open
      if (tx > -26 && tx < 42 && tz > -60 && tz < 80) continue;                       // keep clear of the building and terrace
      const sc = 2.6 + rnd() * 3.4, ty = hillY(r) + sc * 0.8;
      pd.position.set(tx, ty, tz); pd.scale.set(sc * (0.9 + rnd() * 0.3), sc * (0.85 + rnd() * 0.4), sc * (0.9 + rnd() * 0.3)); pd.rotation.set(0, rnd() * 6.28, 0); pd.updateMatrix();
      trees.setMatrixAt(placed, pd.matrix); trees.setColorAt(placed, greens[Math.floor(rnd() * greens.length)]); placed++;
    }
    trees.count = placed; scene.add(trees);
    pd.scale.set(1, 1, 1); pd.rotation.set(0, 0, 0);
    // soft contact shadow under the building
    const sc2 = document.createElement('canvas'); sc2.width = sc2.height = 128; const s2 = sc2.getContext('2d');
    const sgr = s2.createRadialGradient(64, 64, 8, 64, 64, 64); sgr.addColorStop(0, 'rgba(40,48,60,.2)'); sgr.addColorStop(0.6, 'rgba(40,48,60,.09)'); sgr.addColorStop(1, 'rgba(40,48,60,0)');
    s2.fillStyle = sgr; s2.fillRect(0, 0, 128, 128);
    const shadow = new T.Mesh(new T.PlaneGeometry(78, 126), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sc2), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2; shadow.position.set(5, 0.05, -4); scene.add(shadow);

    // --- the basilica itself: helper per part (see basilica-model.js), joined per part and material ---
    const MAT = makeMaterials();
    const B = new PartBuilder(11);
    B.group = 'nave'; buildNave(B, MAT);
    B.group = 'facade'; buildFacade(B, MAT);
    B.group = 'apse'; buildApse(B, MAT);
    B.group = 'chapel'; buildChapel(B, MAT);
    this.towersPos().forEach(([x, z], t) => { B.group = 'tower' + t; buildTower(B, MAT, x, z, this.apothem(t)); });
    B.build(scene, edgeMat);
    const bbox = B.bbox.clone();
    // tower crosses: their own material so they can turn gold when the spire is the chosen gift
    this.crossMats = [];
    const cg = crossGeo();
    this.towersPos().forEach(([x, z], t) => {
      const cm = new T.MeshPhongMaterial({ color: 0x2A3644, specular: 0x333333, shininess: 30 }); this.crossMats[t] = cm;
      const c = new T.Mesh(cg, cm); c.position.set(x, 0, z); c.castShadow = true; scene.add(c);
    });
    // gold shells that light up a spire when it is the chosen gift
    // (a slightly inflated copy of the bronze spire's profile)
    const shellG = new T.LatheGeometry(spireProfile().map(([rr, yy]) => new T.Vector2(rr * 1.1 + 0.04, yy)), 16);
    this.spires = this.towersPos().map(([x, z]) => {
      const o = new T.Mesh(shellG, new T.MeshLambertMaterial({ color: 0xD4A72C, emissive: 0x6b4a00, transparent: true, opacity: 0.92 }));
      o.position.set(x, 0, z); o.visible = false; scene.add(o); return o;
    });
    // sun shadows: one tight orthographic shadow camera around the building, rendered once (the building is static)
    this.bbox = bbox; this.sunAz = this.sunGoal = this.sunAzFor(this.props.tower || 0); this.fitShadow();

    // fundable stones: 4 towers x 8 faces x 5 rows x 3 cols, one instanced mesh laid on the real octagonal shafts
    const n = 4 * 8 * 5 * 3;
    const inst = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }), n);
    const d = new T.Object3D(); const meta = []; let i = 0;
    this.baseM = [];
    this.towersPos().forEach(([x, z], t) => {
      const apo = this.apothem(t), fw = 2 * apo * Math.tan(Math.PI / 8), cw = fw / 3, ap = apo + 0.05;
      for (let f = 0; f < 8; f++) {
        const th = f * Math.PI / 4, s = Math.sin(th), c0 = Math.cos(th);
        for (let rr = 0; rr < 5; rr++) for (let c = 0; c < 3; c++) {
          const off = (c - 1) * cw, y = this.rowY(rr);
          const px = x + s * ap + c0 * off, pz = z + c0 * ap - s * off;
          d.position.set(px, y, pz); d.rotation.set(0, th, 0); d.scale.set(cw - 0.08, 2.6, 0.06); d.updateMatrix();
          inst.setMatrixAt(i, d.matrix); this.baseM.push(d.matrix.clone());
          const k = f * 3 + c;
          meta.push({ t, p: [px, y, pz], n: [s, c0], id: 'ABCDE'[rr] + (k + 1), base: ((Math.imul(rr * 97 + k * 31 + t * 7919 + 13, 2654435761) >>> 0) % 100) < 25 });
          i++;
        }
      }
    });
    this.zeroM = new T.Matrix4().makeScale(0, 0, 0);
    inst.setColorAt(0, new T.Color(0xffffff));
    inst.receiveShadow = true;
    scene.add(inst);
    this.inst = inst; this.meta = meta; this.T = T;
    // --- selection FX: light ray from the sky, glow halo, warm local light ---
    const gc = document.createElement('canvas'); gc.width = gc.height = 128;
    const g2 = gc.getContext('2d'); const gr = g2.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.2, 'rgba(255,250,232,.8)'); gr.addColorStop(0.55, 'rgba(255,240,205,.25)'); gr.addColorStop(1, 'rgba(255,236,200,0)');
    g2.fillStyle = gr; g2.fillRect(0, 0, 128, 128);
    this.halo = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(gc), color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending }));
    this.halo.visible = false; scene.add(this.halo);
    const beamVS = 'varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }';
    const beamFS = 'uniform float uOp; uniform float uTime; uniform float uA; uniform float uPow; uniform vec3 uCol; varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ float edge = pow(abs(dot(vN, vV)), uPow); float along = smoothstep(0.0, 0.04, vUv.y) * (1.0 - smoothstep(0.45, 1.0, vUv.y)); float shimmer = 0.88 + 0.12 * sin(uTime * 3.0 - vUv.y * 14.0); gl_FragColor = vec4(uCol, edge * along * shimmer * uA * uOp); }';
    const mkBeam = (col, alpha, pw) => new T.ShaderMaterial({ uniforms: { uOp: { value: 0 }, uTime: { value: 0 }, uA: { value: alpha }, uPow: { value: pw }, uCol: { value: new T.Color(col) } }, vertexShader: beamVS, fragmentShader: beamFS, transparent: true, depthWrite: false, side: T.DoubleSide });
    this.coreMat = mkBeam(0xffffff, 0.95, 3.0);
    this.glowMat = mkBeam(0xfff4dc, 0.32, 1.4);
    this.beam = new T.Mesh(new T.CylinderGeometry(1, 0.4, 80, 32, 1, true), this.coreMat);
    this.glow = new T.Mesh(new T.CylinderGeometry(3, 1.2, 80, 32, 1, true), this.glowMat);
    this.beam.visible = this.glow.visible = false; scene.add(this.glow); scene.add(this.beam);
    // sparkles: motes drifting down the ray and twinkling
    const NS = 240, sg = new T.BufferGeometry(), aT = new Float32Array(NS), aA = new Float32Array(NS), aR = new Float32Array(NS), aP = new Float32Array(NS);
    for (let i = 0; i < NS; i++) { aT[i] = Math.random(); aA[i] = Math.random() * Math.PI * 2; aR[i] = Math.sqrt(Math.random()); aP[i] = Math.random() * 6.28; }
    sg.setAttribute('position', new T.BufferAttribute(new Float32Array(NS * 3), 3));
    sg.setAttribute('aT', new T.BufferAttribute(aT, 1)); sg.setAttribute('aA', new T.BufferAttribute(aA, 1)); sg.setAttribute('aR', new T.BufferAttribute(aR, 1)); sg.setAttribute('aP', new T.BufferAttribute(aP, 1));
    this.sparkMat = new T.ShaderMaterial({
      uniforms: { uOp: { value: 0 }, uTime: { value: 0 }, uBase: { value: new T.Vector3() }, uDir: { value: new T.Vector3(0, 1, 0) }, uU: { value: new T.Vector3(1, 0, 0) }, uV: { value: new T.Vector3(0, 0, 1) }, uLen: { value: 30 }, uRad: { value: 1.5 }, uSize: { value: 1 } },
      vertexShader: 'attribute float aT; attribute float aA; attribute float aR; attribute float aP; uniform float uTime; uniform vec3 uBase; uniform vec3 uDir; uniform vec3 uU; uniform vec3 uV; uniform float uLen; uniform float uRad; uniform float uSize; varying float vA; void main(){ float t = fract(aT - uTime * 0.03); float a = aA + uTime * 0.18; float r = uRad * aR * (0.35 + 0.65 * t); vec3 p = uBase + uDir * (t * uLen) + (uU * cos(a) + uV * sin(a)) * r; vec4 mv = modelViewMatrix * vec4(p, 1.0); float s1 = 0.5 + 0.5 * sin(uTime * 2.0 + aP); float fl = pow(0.5 + 0.5 * sin(uTime * 3.2 + aP * 3.7), 8.0); float tw = 0.35 * s1 + fl; vA = min(1.0, tw) * smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.7, 1.0, t)); gl_PointSize = uSize * (1.6 + 4.0 * s1 + 9.0 * fl) * (60.0 / -mv.z); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform float uOp; varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); float star = max(0.0, 1.0 - d * 2.0); float cross = max(0.0, 1.0 - abs(c.x) * 14.0) * max(0.0, 1.0 - abs(c.y) * 2.2) + max(0.0, 1.0 - abs(c.y) * 14.0) * max(0.0, 1.0 - abs(c.x) * 2.2); float a = clamp(pow(star, 2.0) + cross * 0.8, 0.0, 1.0) * vA * uOp; gl_FragColor = vec4(vec3(1.0, 0.97, 0.88), a); }',
      transparent: true, depthWrite: false, blending: T.AdditiveBlending
    });
    this.sparks = new T.Points(sg, this.sparkMat); this.sparks.frustumCulled = false; this.sparks.visible = false; scene.add(this.sparks);
    // aura: glitter swirling around the highlighted part
    const NA = 220, ag = new T.BufferGeometry(), bT = new Float32Array(NA), bA = new Float32Array(NA), bR = new Float32Array(NA), bP = new Float32Array(NA);
    for (let i = 0; i < NA; i++) { bT[i] = Math.random(); bA[i] = Math.random() * Math.PI * 2; bR[i] = Math.random(); bP[i] = Math.random() * 6.28; }
    ag.setAttribute('position', new T.BufferAttribute(new Float32Array(NA * 3), 3));
    ag.setAttribute('aT', new T.BufferAttribute(bT, 1)); ag.setAttribute('aA', new T.BufferAttribute(bA, 1)); ag.setAttribute('aR', new T.BufferAttribute(bR, 1)); ag.setAttribute('aP', new T.BufferAttribute(bP, 1));
    this.auraMat = new T.ShaderMaterial({
      uniforms: { uOp: { value: 0 }, uTime: { value: 0 }, uC: { value: new T.Vector3() }, uRmin: { value: 0.3 }, uRmax: { value: 3 }, uH: { value: 4 }, uSize: { value: 1 } },
      vertexShader: 'attribute float aT; attribute float aA; attribute float aR; attribute float aP; uniform float uTime; uniform vec3 uC; uniform float uRmin; uniform float uRmax; uniform float uH; uniform float uSize; varying float vA; void main(){ float t = fract(aT + uTime * 0.04); float a = aA + uTime * (0.1 + 0.14 * aR); float r = mix(uRmin, uRmax, aR); vec3 p = uC + vec3(sin(a) * r, (t - 0.5) * uH, cos(a) * r); vec4 mv = modelViewMatrix * vec4(p, 1.0); float s1 = 0.5 + 0.5 * sin(uTime * 1.6 + aP); float fl = pow(0.5 + 0.5 * sin(uTime * 2.8 + aP * 2.9), 10.0); vA = min(1.0, 0.3 * s1 + fl) * sin(t * 3.14159); gl_PointSize = uSize * (1.4 + 3.0 * s1 + 8.0 * fl) * (60.0 / -mv.z); gl_Position = projectionMatrix * mv; }',
      fragmentShader: this.sparkMat.fragmentShader,
      transparent: true, depthWrite: false, blending: T.AdditiveBlending
    });
    this.aura = new T.Points(ag, this.auraMat); this.aura.frustumCulled = false; this.aura.visible = false; scene.add(this.aura);
    // mist: a soft fog of holy light around the highlighted part
    this.mist = []; for (let i = 0; i < 8; i++) { const m = new T.Sprite(new T.SpriteMaterial({ map: this.halo.material.map, color: 0xfff4dc, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending })); m.visible = false; scene.add(m); this.mist.push(m); }
    this.bgA = new T.Color(0xF7F9FC); this.bgB = new T.Color(0xD5DDE8);
    this.spot = new T.PointLight(0xfff0d0, 0, 12, 1.5); scene.add(this.spot);
    this.fxOp = 0; this.fxGoal = 0;
    // camera state
    this.az = 0.6; this.el = 0.45; this.dist = 160; this.tgt = new T.Vector3(0, 20, 0);
    this.focus(true);
    this.paint();
    // resize
    const fit = () => { const w = cv.clientWidth || 300, h = cv.clientHeight || 300; r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); r.setSize(w, h, false); const was = cam.aspect < 1; cam.aspect = w / h; cam.updateProjectionMatrix(); if ((cam.aspect < 1) !== was) this.focus(); };
    this.ro = new ResizeObserver(fit); this.ro.observe(cv); fit();
    // pointer controls
    // touch: horizontal drag rotates, vertical swipes scroll the page (canvas uses touch-action: pan-y), two fingers zoom
    // mouse: left-button drag rotates and tilts; the wheel zooms only with Ctrl/⌘ held or once the view has been clicked
    const pts = new Map(); let downAt = null, moved = 0, pinch = 0;
    this.engaged = false;
    const onDown = (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; this.engaged = true; cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); downAt = [e.clientX, e.clientY]; moved = 0; cv.style.cursor = 'grabbing'; };
    const onMove = (e) => {
      if (!pts.has(e.pointerId)) return;
      const [px, py] = pts.get(e.pointerId); const dx = e.clientX - px, dy = e.clientY - py;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 1) {
        moved += Math.abs(dx) + Math.abs(dy);
        this.gAz -= dx * 0.008; this.az = this.gAz;
        if (e.pointerType !== 'touch') { this.gEl = Math.min(1.25, Math.max(-0.02, this.gEl + dy * 0.006)); this.el = this.gEl; }
      } else if (pts.size === 2) {
        const a = [...pts.values()]; const dd = Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
        if (pinch) this.zoom(pinch / dd, true);
        pinch = dd; moved += 10;
      }
    };
    const onUp = (e) => {
      pts.delete(e.pointerId); if (pts.size < 2) pinch = 0; cv.style.cursor = 'grab';
      downAt = null;
    };
    const onWheel = (e) => { if (!(e.ctrlKey || e.metaKey || this.engaged)) return; e.preventDefault(); this.zoom(1 + e.deltaY * 0.001, true); };
    const onLeave = () => { if (!pts.size) this.engaged = false; };
    cv.addEventListener('pointerdown', onDown); cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', onUp); cv.addEventListener('pointercancel', onUp);
    cv.addEventListener('wheel', onWheel, { passive: false }); cv.addEventListener('pointerleave', onLeave);
    this.off = () => { cv.removeEventListener('pointerdown', onDown); cv.removeEventListener('pointermove', onMove); cv.removeEventListener('pointerup', onUp); cv.removeEventListener('pointercancel', onUp); cv.removeEventListener('wheel', onWheel); cv.removeEventListener('pointerleave', onLeave); };
    const pA = new T.Color(0xD4A72C), pB = new T.Color(0xFFE08A), pC = new T.Color();
    const tick = () => {
      this.raf = 0;
      if (!this.visible) return;
      const w = 0.5 + 0.5 * Math.sin(performance.now() / 260);
      pC.copy(pA).lerp(pB, w);
      if (this.selIdx && this.selIdx.length) { this.selIdx.forEach((i) => this.inst.setColorAt(i, pC)); this.inst.instanceColor.needsUpdate = true; }
      if (this.props.selSpire) { const sp = this.spires[this.props.tower || 0]; if (sp) sp.material.color.copy(pC); }
      this.fxOp += (this.fxGoal - this.fxOp) * 0.06;
      const tNow = performance.now() / 1000;
      [this.coreMat, this.glowMat, this.sparkMat, this.auraMat].forEach((mm) => { mm.uniforms.uOp.value = this.fxOp; mm.uniforms.uTime.value = tNow; });
      this.mist.forEach((m, i) => { if (m.visible) { m.material.opacity = this.fxOp * (0.16 + 0.07 * Math.sin(tNow * 1.3 + i * 1.7)); const k = m.userData.s * (0.95 + 0.08 * Math.sin(tNow * 0.9 + i)); m.scale.set(k, k, 1); } });
      this.skyMat.uniforms.uDim.value = this.fxOp; this.fogRef.color.copy(this.bgA).lerp(this.bgB, 0.55 * this.fxOp);
      if (this.fxOp < 0.01 && this.fxGoal === 0) { this.beam.visible = this.glow.visible = this.sparks.visible = this.aura.visible = false; this.halo.visible = false; this.mist.forEach((m) => { m.visible = false; }); }
      if (this.halo.visible) { const hs = (this.haloSize || 7) * (0.9 + 0.2 * w); this.halo.scale.set(hs, hs, 1); this.halo.material.opacity = 0.45 * this.fxOp; }
      this.spot.intensity = 9 * this.fxOp * (0.8 + 0.4 * w);
      this.hemi.intensity = this.light.hemi * (1 - 0.3 * this.fxOp); this.sun.intensity = this.light.sun * (1 - 0.25 * this.fxOp);
      const k = 0.1;
      // ease the sun towards its angle for the chosen tower; the shadow map is only re-rendered while it moves
      if (Math.abs(this.sunGoal - this.sunAz) > 0.002) { this.sunAz += (this.sunGoal - this.sunAz) * 0.08; this.fitShadow(); }
      this.az += (this.gAz - this.az) * k; this.el += (this.gEl - this.el) * k; this.dist += (this.gDist - this.dist) * k;
      this.tgt.lerp(this.gTgt, k);
      const ce = Math.cos(this.el);
      cam.position.set(this.tgt.x + this.dist * ce * Math.sin(this.az), this.tgt.y + this.dist * Math.sin(this.el), this.tgt.z + this.dist * ce * Math.cos(this.az));
      cam.lookAt(this.tgt);
      r.render(scene, cam);
      this.raf = requestAnimationFrame(tick);
    };
    this.ready = true;
    this.last = { tower: this.props.tower, overview: this.state.overview, focusKey: 0 };
    this.sync();
    // only animate while the view is on screen and the tab is visible (saves battery on phones)
    this.onScreen = true; this.visible = true;
    const wake = () => { this.visible = this.onScreen && !document.hidden; if (this.visible && !this.raf) this.raf = requestAnimationFrame(tick); };
    this.io = new IntersectionObserver((en) => { this.onScreen = en[0].isIntersecting; wake(); }); this.io.observe(cv);
    this.onVis = wake; document.addEventListener('visibilitychange', wake);
    tick();
    this.setState({ loading: false });
  }
  // fit the sun's orthographic shadow camera tightly around the building's bounding box
  // the sun keeps a fixed angle to the default view of the chosen tower (front-right of the camera, 48° high)
  sunAzFor(t) { const [x, z] = this.towersPos()[t]; return Math.atan2(x, z) + (x < 0 ? -0.15 : 0.15) + 0.7; }
  fitShadow() {
    const T = this.T || THREE, sun = this.sun, bbox = this.bbox, c = bbox.getCenter(new T.Vector3());
    const el = 0.84, dir = new T.Vector3(Math.sin(this.sunAz) * Math.cos(el), Math.sin(el), Math.cos(this.sunAz) * Math.cos(el));
    sun.target.position.copy(c); sun.position.copy(c).addScaledVector(dir, 200);
    this.fill.position.set(-dir.x, 0.45, -dir.z);
    sun.target.updateMatrixWorld(); sun.updateMatrixWorld();
    const view = new T.Matrix4().lookAt(sun.position, c, new T.Vector3(0, 1, 0)).setPosition(sun.position).invert();
    const lo = new T.Vector3(Infinity, Infinity, Infinity), hi = new T.Vector3(-Infinity, -Infinity, -Infinity), p = new T.Vector3();
    for (let i = 0; i < 8; i++) {
      p.set(i & 1 ? bbox.max.x : bbox.min.x, i & 2 ? bbox.max.y : bbox.min.y, i & 4 ? bbox.max.z : bbox.min.z);
      // also the point where this corner's shadow reaches the ground, so the depth range covers it
      [p.clone(), p.clone().addScaledVector(dir, -p.y / dir.y)].forEach((q) => { q.applyMatrix4(view); lo.min(q); hi.max(q); });
    }
    const cam = sun.shadow.camera, m = 1;
    cam.left = lo.x - m; cam.right = hi.x + m; cam.bottom = lo.y - m; cam.top = hi.y + m;
    cam.near = Math.max(0.5, -hi.z - m); cam.far = -lo.z + m;
    cam.updateProjectionMatrix();
    this.r.shadowMap.needsUpdate = true;
  }
  focus(first) {
    const T = this.T, ov = this.state.overview, compact = !!this.props.compact;
    const tall = this.cam ? this.cam.aspect < 1 : compact;
    if (ov) { this.gTgt = new T.Vector3(0, 20, 2); this.gDist = tall ? 260 : 170; this.gEl = 0.38; this.gAz = 0.75; }
    else {
      const [x, z] = this.towersPos()[this.props.tower || 0];
      this.gTgt = new T.Vector3(x, 27, z); this.gDist = tall ? 135 : 118; this.gEl = 0.14; this.gAz = Math.atan2(x, z) + (x < 0 ? -0.15 : 0.15);
    }
    this.sunGoal = this.sunAzFor(this.props.tower || 0);
    while (this.sunGoal - this.sunAz > Math.PI) this.sunGoal -= Math.PI * 2;
    while (this.sunAz - this.sunGoal > Math.PI) this.sunGoal += Math.PI * 2;
    if (first) { this.dist = 300; this.el = 0.45; this.az = this.gAz + 0.7; this.tgt.set(0, 20, 0); }
  }
  focusSel() {
    if (!this.ready) return;
    const T = this.T, P = this.props, tall = this.cam.aspect < 1;
    const [x, z] = this.towersPos()[P.tower || 0];
    if (this.state.overview) { this.setState({ overview: false }); this.sync(); }
    if (P.selSpire) { this.gTgt = new T.Vector3(x, 52, z); this.gDist = tall ? 95 : 75; this.gEl = 0.12; this.gAz = Math.atan2(x, z); return; }
    if (P.selRow) { const rr = 'ABCDE'.indexOf(P.selRow); this.gTgt = new T.Vector3(x, this.rowY(rr), z); this.gDist = tall ? 110 : 90; this.gEl = 0.1; this.gAz = Math.atan2(x, z); return; }
    if (P.sel) {
      const k = parseInt(P.sel.slice(1), 10) - 1, f = Math.floor(k / 3), rr = 'ABCDE'.indexOf(P.sel[0]);
      this.gTgt = new T.Vector3(x, this.rowY(rr), z); this.gDist = tall ? 110 : 88; this.gEl = 0.1;
      let a = f * Math.PI / 4;
      while (a - this.az > Math.PI) a -= Math.PI * 2;
      while (this.az - a > Math.PI) a += Math.PI * 2;
      this.gAz = a;
    }
  }
  placeFx() {
    const T = this.T, P = this.props, tw = P.tower || 0;
    const [x, z] = this.towersPos()[tw];
    let base = null, dir = null, rBot = 0.35, rTop = 0.8, gB = 1.1, gT = 2.6, halo = 0, haloPos = null;
    if (P.selSpire) { base = new T.Vector3(x, TOWER.crossTop + 0.1, z); dir = new T.Vector3(0, 1, 0); rBot = 0.6; rTop = 1.1; gB = 1.8; gT = 3.6; halo = 7; haloPos = new T.Vector3(x, TOWER.crossBar, z); }
    else if (P.selRow) {
      // same thin ray as a single stone, landing on the middle of the row's outward-facing side
      const az = Math.atan2(x, z); let f = Math.round(az / (Math.PI / 4)); f = ((f % 8) + 8) % 8;
      const m = this.meta.find((q) => q.t === tw && q.id === P.selRow + (f * 3 + 2));
      if (m) { const n = new T.Vector3(m.n[0], 0, m.n[1]); base = new T.Vector3(m.p[0], m.p[1], m.p[2]).addScaledVector(n, 0.4); dir = n.clone().multiplyScalar(0.85).add(new T.Vector3(0, 1, 0)).normalize(); halo = 3.2; haloPos = base.clone().addScaledVector(n, 0.8); }
    }
    else if (P.sel) {
      const m = this.meta.find((q) => q.t === tw && q.id === P.sel);
      if (m) { const n = new T.Vector3(m.n[0], 0, m.n[1]); base = new T.Vector3(m.p[0], m.p[1], m.p[2]).addScaledVector(n, 0.4); dir = n.clone().multiplyScalar(0.85).add(new T.Vector3(0, 1, 0)).normalize(); halo = 3.2; haloPos = base.clone().addScaledVector(n, 0.8); }
    }
    if (!base) { this.fxGoal = 0; return; }
    const H = 80;
    const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir);
    [[this.beam, rTop, rBot], [this.glow, gT, gB]].forEach(([m, rt, rb]) => {
      m.geometry.dispose(); m.geometry = new T.CylinderGeometry(rt, rb, H, 32, 1, true);
      m.quaternion.copy(q); m.position.copy(base).addScaledVector(dir, H / 2); m.visible = true;
    });
    const su = this.sparkMat.uniforms, uu = new T.Vector3(1, 0, 0).applyQuaternion(q), vv = new T.Vector3(0, 0, 1).applyQuaternion(q);
    su.uBase.value.copy(base); su.uDir.value.copy(dir); su.uU.value.copy(uu); su.uV.value.copy(vv);
    su.uRad.value = gB * 1.2; su.uLen.value = 32; su.uSize.value = 1.25;
    this.sparks.visible = true;
    // aura + mist placement per kind of gift
    const au = this.auraMat.uniforms; const mists = [];
    if (P.selSpire) { au.uC.value.set(x, (TOWER.spireBot + TOWER.crossTop) / 2, z); au.uRmin.value = 0.8; au.uRmax.value = 3.2; au.uH.value = 15; au.uSize.value = 1; [49, 53, 57, 61].forEach((yy, k) => mists.push([x, yy, z, k === 3 ? 9 : 7])); }
    else if (P.selRow) { const apo = this.apothem(tw); au.uC.value.set(x, this.rowY('ABCDE'.indexOf(P.selRow)), z); au.uRmin.value = apo + 0.4; au.uRmax.value = apo + 2.2; au.uH.value = 4.5; au.uSize.value = 1.1; for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; mists.push([x + Math.sin(a) * (apo + 0.8), this.rowY('ABCDE'.indexOf(P.selRow)), z + Math.cos(a) * (apo + 0.8), 7.5]); } }
    else { au.uC.value.copy(base); au.uRmin.value = 0.2; au.uRmax.value = 2.6; au.uH.value = 5; au.uSize.value = 0.9; const nn = new T.Vector3(dir.x, 0, dir.z).normalize(); mists.push([base.x + nn.x * 1.2, base.y, base.z + nn.z * 1.2, 9]); mists.push([base.x + nn.x * 0.6, base.y + 1.8, base.z + nn.z * 0.6, 6]); }
    this.aura.visible = true;
    this.mist.forEach((m, i) => { const q = mists[i]; m.visible = !!q; if (q) { m.position.set(q[0], q[1], q[2]); m.userData.s = q[3]; } });
    this.halo.visible = halo > 0; if (haloPos) { this.halo.position.copy(haloPos); this.haloSize = halo; }
    this.spot.position.copy(base).addScaledVector(dir, P.selSpire ? 0.5 : 6);
    if (this.fxKey !== JSON.stringify([P.sel, P.selRow, !!P.selSpire, tw])) { this.fxOp = 0; this.fxKey = JSON.stringify([P.sel, P.selRow, !!P.selSpire, tw]); }
    this.fxGoal = 1;
  }
  zoom(f, gesture) {
    if (!this.ready) return;
    this.gDist = Math.min(400, Math.max(30, this.gDist * f));
  }
  paint() {
    const T = this.T, sel = this.props.sel, tw = this.props.tower || 0, mine = this.props.mine || {};
    const cSel = new T.Color(0xD4A72C), cTaken = new T.Color(0x2382C8), cFree = new T.Color(0xFFFFFF), cDim = new T.Color(0xE9E3D6);
    this.selIdx = [];
    this.meta.forEach((m, i) => {
      const taken = m.base || !!mine[m.t + m.id];
      const on = m.t === tw && ((sel && sel === m.id) || (this.props.selRow && m.id[0] === this.props.selRow && !taken));
      if (on) this.selIdx.push(i);
      const c = on ? cSel : taken ? cTaken : (m.t === tw ? cFree : cDim);
      this.inst.setMatrixAt(i, m.t === tw ? this.baseM[i] : this.zeroM);
      this.inst.setColorAt(i, c);
    });
    this.inst.instanceColor.needsUpdate = true; this.inst.instanceMatrix.needsUpdate = true;
    this.spires.forEach((o, t) => { o.visible = !!this.props.selSpire && t === tw; });
    this.crossMats.forEach((cm, t) => { const on = !!this.props.selSpire && t === tw; cm.color.set(on ? 0xFFE9A8 : 0x2A3644); cm.emissive.set(on ? 0xC9932A : 0x000000); });
    this.placeFx();
  }
}
