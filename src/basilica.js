import * as THREE from 'three';
import { buildScenery } from './scenery.js';
import { makeStoneTextures, patchMaterial } from './stone-shading.js';
import { TIERS, pickTier, gpuPenalty, lower, prefersReducedMotion } from './quality.js';
import { buildPeople } from './people.js';
import { PartBuilder, makeMaterials, buildTower, buildFacade, buildNave, buildApse, buildChapel, crossGeo, spireProfile, stoneGroupGeo, TOWER } from './basilica-model.js';

/*
 * Basilica — the 3D view of Notre-Dame de Fourvière used by the donation page.
 * Procedural, low-poly model (no external assets). Proportions follow a reference scan.
 *
 *   const view = new Basilica(canvas, { compact, onState });
 *   view.update({ tower, sel, selRow, selSpire, selTile, focusKey, mine });   selTile: 'row-col' of a roof tile ('7-52')
 *   view.zoomIn() / view.zoomOut() / view.toggleOverview() / view.recenter() / view.dispose()
 *
 * Stones are identified as row letter (A = top/cornice … E) + index 1–24 around the octagon.
 */
export class Basilica {
  constructor(canvas, opts = {}) {
    this.props = { tower: 0, sel: null, selRow: null, selSpire: false, selTile: null, focusKey: 0, mine: {}, compact: !!opts.compact };
    this.state = { overview: false, loading: true };
    this.onState = opts.onState || null;
    this.init(canvas);
  }
  // render on demand: ask for (at least) one more frame
  invalidate() { this.needs = true; if (!this.raf && this.visible && !this.disposed && this.tick) this.raf = requestAnimationFrame(this.tick); }
  setState(o, cb) { Object.assign(this.state, o); if (this.onState) this.onState(Object.assign({}, this.state)); if (cb) cb(); }
  update(p) { Object.assign(this.props, p); this.sync(); }
  zoomIn() { this.cancelEntrance(); this.zoom(0.8); }
  zoomOut() { this.cancelEntrance(); this.zoom(1.25); }
  toggleOverview() { this.cancelEntrance(); this.stopFly(); this.setState({ overview: !this.state.overview }); this.sync(); }
  // portrait/landscape flip: re-aim at whatever is selected rather than dropping back to the tower view
  reframe() { const P = this.props; if (this.state.overview) this.focus(); else if (P.sel || P.selRow || P.selSpire || P.selTile) this.focusSel(); else this.focus(); }
  recenter() {
    this.cancelEntrance(); this.stopFly();
    const go = () => this.reframe();
    if (this.state.overview) { this.setState({ overview: false }); this.sync(); }
    go(); this.invalidate();
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    if (this.io2) this.io2.disconnect();
    clearTimeout(this.birdTimer); clearTimeout(this.confettiTimer);
    if (this.io) this.io.disconnect();
    if (this.onVis) document.removeEventListener('visibilitychange', this.onVis);
    if (this.ro) this.ro.disconnect();
    if (this.off) this.off();
    if (this.mq && this.mq.removeEventListener) this.mq.removeEventListener('change', this.onMq);
    this.disposed = true;
    // free every geometry, material and texture of the scene, the shadow map and the GL context
    const seen = new Set(), free = (o) => { if (o && !seen.has(o)) { seen.add(o); if (o.dispose) o.dispose(); } };
    if (this.scene) this.scene.traverse((o) => {
      free(o.geometry);
      [].concat(o.material || []).forEach((m) => { Object.keys(m).forEach((k) => { if (m[k] && m[k].isTexture) free(m[k]); }); free(m); });
      if (o.isInstancedMesh) o.dispose();
    });
    if (this.sun && this.sun.shadow.map) this.sun.shadow.map.dispose();
    if (this.tex) { this.tex.map.dispose(); if (this.tex.normal) this.tex.normal.dispose(); }
    if (this.r) { this.r.dispose(); this.r.forceContextLoss(); }
  }
  sync() {
    if (!this.ready) return;
    const P = this.props, L = this.last || {};
    const mineKey = JSON.stringify(P.mine || {});
    const towerOrView = L.tower !== P.tower || L.overview !== this.state.overview;
    const look = L.sel !== P.sel || L.selRow !== P.selRow || !!L.selSpire !== !!P.selSpire || L.selTile !== P.selTile || L.mineKey !== mineKey || L.tower !== P.tower;
    const refocus = L.focusKey !== P.focusKey && !!P.focusKey;
    this.last = { tower: P.tower, overview: this.state.overview, sel: P.sel, selRow: P.selRow, selSpire: !!P.selSpire, selTile: P.selTile, mineKey: mineKey, focusKey: P.focusKey };
    if ((towerOrView || refocus) && L.tower !== undefined) this.cancelEntrance();
    // switching towers: sweep around the building instead of cutting straight across it
    const sweep = L.tower !== undefined && L.tower !== P.tower && !this.state.overview && !L.overview && !this.reduce;
    if (towerOrView) this.focus();
    if (sweep) this.flyFrom(this.cam.position, this.look, 1700, 'sweep');
    if (look) this.paint();
    if (refocus) this.focusSel();
    this.invalidate();
  }
  // roof tiles of the nave (16 rows from eave to ridge × 80 along it on each slope); the slope used is the one on the side
  // of the chosen tower (x < 0: south, x > 0: north). Returns the tile's centre, the slope's normal and its two edge vectors.
  tileAt(id) {
    const T = this.T, [r, c] = id.split('-').map(Number), sd = Math.sign(this.towersPos()[this.props.tower || 0][0]) || 1;
    const HW = 12.3, RH = 7.2, Y = 30.1, L = 57.5, u = (r + 0.5) / 16, z = -L / 2 + (c + 0.5) * L / 80;
    const p = new T.Vector3(sd * HW * (1 - u), Y + RH * u, z), n = new T.Vector3(sd * RH, HW, 0).normalize();
    const up = new T.Vector3(-sd * HW, RH, 0).multiplyScalar(1 / 16), al = new T.Vector3(0, 0, L / 80);
    return { p, n, up, al, sd };
  }
  towersPos() { return [[-11.66, 28.62], [11.86, 28.62], [11.97, -28.62], [-11.34, -28.62]]; }
  apothem(t) { return t < 2 ? 3.69 : 4.05; }
  rowY(rr) { return 26.0 - (rr + 0.5) * 2.73; }
  init(cv) {
    this.cv = cv;
    const T = THREE;
    // quality tier, chosen once (see quality.js); MSAA has to be decided before the context exists
    const compact = !!this.props.compact, pick = pickTier(compact);
    let tier = pick.tier, q = TIERS[tier];
    const r = new T.WebGLRenderer({ canvas: cv, antialias: q.aa === 'all' || (q.aa === 'desktop' && !compact), alpha: true });
    if (pick.auto) { const pen = gpuPenalty(r.getContext()); if (pen) { tier = lower(tier, pen); q = TIERS[tier]; } }
    this.tier = tier; this.q = q; cv.dataset.quality = tier;
    this.dprCap = q.dpr; this.shadowSize = q.shadow[compact ? 1 : 0];
    this.adaptOn = pick.auto; this.steps = 0; this.sampled = 0; this.frames = [];
    this.reduce = prefersReducedMotion();
    this.mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.onMq = () => { this.reduce = prefersReducedMotion(); this.setSparkCounts(); if (this.reduce) { this.cancelEntrance(); this.stopBirds(); } else this.scheduleBirds(8000); this.invalidate(); };
    if (this.mq && this.mq.addEventListener) this.mq.addEventListener('change', this.onMq);
    r.setPixelRatio(Math.min(this.dprCap, window.devicePixelRatio || 1));
    r.shadowMap.enabled = this.shadowSize > 0; r.shadowMap.type = q.soft ? T.PCFSoftShadowMap : T.PCFShadowMap;
    r.shadowMap.autoUpdate = false;                       // static building + fixed sun: render the shadow map once
    // golden-hour light budget: warm key sun (29° high) vs a dimmer sky fill, so shaded faces read as volume
    // (env: sky environment strength on stone, envM: on the metals)
    const LT = { hemi: 0.9, sun: 3.6, fill: 0.3, env: 0.24, envM: 0.8, el: 0.5 };
    this.r = r;
    const scene = new T.Scene(); this.scene = scene;
    const cam = new T.PerspectiveCamera(35, 1, 1, 2000);
    this.cam = cam;
    scene.fog = new T.Fog(0xF4E9DC, 300, 900); this.fogRef = scene.fog;
    // light: golden hour by default (cool sky / warm ground bounce, a warm low sun from the front-right casting shadows,
    // a faint back fill).
    // PBR tiers also get a sky environment (soft sky light from above, warm horizon, darker ground; the metals and
    // slate reflect it), so their hemisphere light is lower; 'low' (Lambert only) keeps more hemisphere light instead
    const env = tier !== 'low' && LT.env > 0;
    this.light = { hemi: LT.hemi + (env ? 0 : 0.35), sun: LT.sun };
    const hemi = new T.HemisphereLight(0xD3DCEA, 0xEBD7BC, this.light.hemi); scene.add(hemi); this.hemi = hemi;
    const sun = new T.DirectionalLight(0xFFDAB0, this.light.sun); sun.position.set(48, 100, 72); scene.add(sun); scene.add(sun.target); this.sun = sun;
    this.sunEl = LT.el;
    if (env) scene.environment = skyEnvironment(T, r);
    sun.castShadow = this.shadowSize > 0;
    const sm = this.shadowSize || 512;
    sun.shadow.mapSize.set(sm, sm);
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = this.props.compact ? 0.09 : 0.05; sun.shadow.radius = 3;
    const fill = new T.DirectionalLight(0xC8D8F5, LT.fill); scene.add(fill); this.fill = fill;   // opposite the sun, see fitShadow()
    // --- procedural basilica, proportions measured from a reference scan (1 unit ≈ 1 m) ---
    const edgeMat = new T.LineBasicMaterial({ color: 0x1A2F4A, transparent: true, opacity: 0.1 });
    // --- scenery: sky, hilltop, esplanade, belvedere terrace, lamps, trees, contact shadow (src/scenery.js) ---
    const scen = buildScenery(scene, q); this.skyMat = scen.skyMat;
    // a wedding on the steps and visitors around (src/people.js); confetti bursts on high / medium, never with reduced motion
    const ppl = buildPeople(scene, q); this.confetti = ppl.confetti; this.cheer = ppl.cheer;

    // --- the basilica itself: helper per part (see basilica-model.js), joined per part and material ---
    // procedural limestone textures (colour + joints; normal map on 'high'), generated once at start-up
    this.tex = tier === 'low' ? null : makeStoneTextures(tier === 'high');
    if (this.tex) cv.dataset.texMs = this.tex.ms.toFixed(1);
    const MAT = makeMaterials(tier, this.tex); this.MAT = MAT;
    const B = new PartBuilder(11);
    B.group = 'nave'; buildNave(B, MAT);
    B.group = 'facade'; buildFacade(B, MAT);
    B.group = 'apse'; buildApse(B, MAT);
    B.group = 'chapel'; buildChapel(B, MAT);
    this.towersPos().forEach(([x, z], t) => { B.group = 'tower' + t; buildTower(B, MAT, x, z, this.apothem(t)); });
    this.solid = B.build(scene, edgeMat, q.mergeAll).filter((m) => m.isMesh);   // kept to aim the light ray clear of the building
    const bbox = B.bbox.clone();
    if (env) scene.traverse((o) => { const m = o.material; if (m && m.isMeshStandardMaterial) m.envMapIntensity = m.metalness > 0 ? LT.envM : LT.env; });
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
    // the chosen roof tile: a gold plate laid on the slope, pulsing like the stones
    this.tileMat = new T.MeshLambertMaterial({ color: 0xD4A72C, emissive: 0x6b4a00 });
    this.tileMesh = new T.Mesh(new T.BufferGeometry(), this.tileMat); this.tileMesh.visible = false; scene.add(this.tileMesh);
    // sun shadows: one tight orthographic shadow camera around the building, rendered once (the building is static)
    this.bbox = bbox; this.sunAz = this.sunGoal = this.sunAzFor(this.props.tower || 0); this.fitShadow();

    // fundable stones: 4 towers x 8 faces x 5 rows x 3 cols, laid in running bond on the octagonal shafts of every tower.
    // Each stone is a group of two blocks (see stoneGroupGeo); cells 1–2 of a face share one instanced mesh, the
    // corner cell (its upper block is a quoin wrapping the corner) another. Only the chosen tower shows its states.
    const a0 = this.apothem(0), stoneMat = patchMaterial(tier === 'low' ? new T.MeshLambertMaterial({ color: 0xF4EFE5 }) : new T.MeshStandardMaterial({ color: 0xF4EFE5, roughness: 0.9, metalness: 0 }), 'stone', tier, this.tex);
    this.stoneMat = stoneMat; if (env && stoneMat.isMeshStandardMaterial) stoneMat.envMapIntensity = LT.env;
    const stones = [new T.InstancedMesh(stoneGroupGeo(a0, false), stoneMat, 4 * 8 * 5 * 2), new T.InstancedMesh(stoneGroupGeo(a0, true), stoneMat, 4 * 8 * 5)];
    const d = new T.Object3D(); const meta = []; const cnt = [0, 0];
    this.towersPos().forEach(([x, z], t) => {
      const apo = this.apothem(t), k0 = apo / a0, cw = 2 * apo * Math.tan(Math.PI / 8) / 3;
      for (let f = 0; f < 8; f++) {
        const th = f * Math.PI / 4, s = Math.sin(th), c0 = Math.cos(th);
        for (let rr = 0; rr < 5; rr++) for (let c = 0; c < 3; c++) {
          const off = (c - 1) * cw, y = this.rowY(rr), mi = c === 2 ? 1 : 0, j = cnt[mi]++;
          const px = x + s * apo + c0 * off, pz = z + c0 * apo - s * off;
          d.position.set(px, y, pz); d.rotation.set(0, th, 0); d.scale.set(k0, 1, k0); d.updateMatrix();
          stones[mi].setMatrixAt(j, d.matrix);
          const k = f * 3 + c, h = (Math.imul(rr * 131 + k * 17 + t * 613 + 5, 2654435761) >>> 0) / 4294967296;
          meta.push({ t, p: [px + s * 0.05, y, pz + c0 * 0.05], n: [s, c0], id: 'ABCDE'[rr] + (k + 1), m: mi, j, v: 0.975 + 0.03 * h,
            base: ((Math.imul(rr * 97 + k * 31 + t * 7919 + 13, 2654435761) >>> 0) % 100) < 25 });
        }
      }
    });
    stones.forEach((s) => { s.setColorAt(0, new T.Color(0xffffff)); s.receiveShadow = true; s.castShadow = false; s.frustumCulled = false; s.matrixAutoUpdate = false; scene.add(s); });
    this.stones = stones; this.meta = meta; this.T = T;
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
    this.sparks = new T.Points(sg, this.sparkMat); this.sparks.frustumCulled = false; this.sparksGeo = sg; this.sparks.visible = false; scene.add(this.sparks);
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
    this.aura = new T.Points(ag, this.auraMat); this.aura.frustumCulled = false; this.auraGeo = ag; this.setSparkCounts(); this.aura.visible = false; scene.add(this.aura);
    // mist: a soft fog of holy light around the highlighted part
    this.mist = []; for (let i = 0; i < q.mist; i++) { const m = new T.Sprite(new T.SpriteMaterial({ map: this.halo.material.map, color: 0xfff4dc, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending })); m.visible = false; scene.add(m); this.mist.push(m); }
    // fog colours: A at rest, B while the selection FX dims the scene
    this.bgA = new T.Color(0xF4E9DC); this.bgB = new T.Color(0xD6D6D8);
    this.spot = new T.PointLight(0xfff0d0, 0, 12, 1.5); scene.add(this.spot);
    this.fxOp = 0; this.fxGoal = 0;
    // pigeons: an occasional small flock circling the towers (high / medium tiers only, never with reduced motion)
    if (q.birds > 0) this.buildBirds(q.birds);
    // camera state
    this.az = 0.6; this.el = 0.45; this.dist = 160; this.tgt = new T.Vector3(0, 20, 0); this.look = new T.Vector3(0, 20, 0); this.fly = null;
    this.focus(true);
    this.paint();
    // resize
    const fit = () => { const w = cv.clientWidth || 300, h = cv.clientHeight || 300; r.setPixelRatio(Math.min(this.dprCap, window.devicePixelRatio || 1)); r.setSize(w, h, false); const was = cam.aspect < 1; cam.aspect = w / h; cam.updateProjectionMatrix(); if ((cam.aspect < 1) !== was) this.reframe(); this.invalidate(); };
    this.fit = fit; this.ro = new ResizeObserver(fit); this.ro.observe(cv); fit();
    // pointer controls
    // touch: horizontal drag rotates, vertical swipes scroll the page (canvas uses touch-action: pan-y), two fingers zoom
    // mouse: left-button drag rotates and tilts; the wheel zooms only with Ctrl/⌘ held or once the view has been clicked
    const pts = new Map(); let downAt = null, moved = 0, pinch = 0;
    this.engaged = false;
    const onDown = (e) => { this.cancelEntrance(); this.stopFly(); if (e.pointerType === 'mouse' && e.button !== 0) return; this.engaged = true; cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); downAt = [e.clientX, e.clientY]; moved = 0; cv.style.cursor = 'grabbing'; };
    const onMove = (e) => {
      if (!pts.has(e.pointerId)) return;
      const [px, py] = pts.get(e.pointerId); const dx = e.clientX - px, dy = e.clientY - py;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 1) {
        moved += Math.abs(dx) + Math.abs(dy);
        this.gAz -= dx * 0.008; this.az = this.gAz;
        if (e.pointerType !== 'touch') { this.gEl = Math.min(1.25, Math.max(-0.02, this.gEl + dy * 0.006)); this.el = this.gEl; }
        this.invalidate();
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
    const onWheel = (e) => { this.cancelEntrance(); if (!(e.ctrlKey || e.metaKey || this.engaged)) return; e.preventDefault(); this.zoom(1 + e.deltaY * 0.001, true); };
    const onLeave = () => { if (!pts.size) this.engaged = false; };
    cv.addEventListener('pointerdown', onDown); cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', onUp); cv.addEventListener('pointercancel', onUp);
    cv.addEventListener('wheel', onWheel, { passive: false }); cv.addEventListener('pointerleave', onLeave);
    this.off = () => { cv.removeEventListener('pointerdown', onDown); cv.removeEventListener('pointermove', onMove); cv.removeEventListener('pointerup', onUp); cv.removeEventListener('pointercancel', onUp); cv.removeEventListener('wheel', onWheel); cv.removeEventListener('pointerleave', onLeave); };
    const pA = new T.Color(0xD4A72C), pB = new T.Color(0xFFE08A), pC = new T.Color();
    const tick = (ts) => {
      this.raf = 0;
      if (!this.visible || this.disposed) { this.lastTs = 0; return; }
      this.needs = false;
      const calm = this.reduce, now = performance.now();
      const w = calm ? 0.5 + 0.12 * Math.sin(now / 900) : 0.5 + 0.5 * Math.sin(now / 260);   // gold pulse (calmer with reduced motion)
      pC.copy(pA).lerp(pB, w);
      const pulsing = (this.selIdx && this.selIdx.length > 0) || !!this.props.selSpire || !!this.props.selTile;
      if (this.props.selTile) this.tileMat.color.copy(pC);
      if (this.selIdx && this.selIdx.length) { this.selIdx.forEach((i) => { const m = this.meta[i]; this.stones[m.m].setColorAt(m.j, pC); }); this.stones.forEach((s) => { s.instanceColor.needsUpdate = true; }); }
      if (this.props.selSpire) { const sp = this.spires[this.props.tower || 0]; if (sp) sp.material.color.copy(pC); }
      this.fxOp += (this.fxGoal - this.fxOp) * 0.06;
      const tNow = now / 1000 * (calm ? 0.35 : 1);
      [this.coreMat, this.glowMat, this.sparkMat, this.auraMat].forEach((mm) => { mm.uniforms.uOp.value = this.fxOp; mm.uniforms.uTime.value = tNow; });
      this.mist.forEach((m, i) => { if (m.visible) { m.material.opacity = this.fxOp * (0.16 + 0.07 * Math.sin(tNow * 1.3 + i * 1.7)); const k = m.userData.s * (0.95 + 0.08 * Math.sin(tNow * 0.9 + i)); m.scale.set(k, k, 1); } });
      this.skyMat.uniforms.uDim.value = this.fxOp; this.fogRef.color.copy(this.bgA).lerp(this.bgB, 0.55 * this.fxOp);
      if (this.fxOp < 0.01 && this.fxGoal === 0) { this.fxOp = 0; this.beam.visible = this.glow.visible = this.sparks.visible = this.aura.visible = false; this.halo.visible = false; this.mist.forEach((m) => { m.visible = false; }); }
      if (this.halo.visible) { const hs = (this.haloSize || 7) * (0.9 + 0.2 * w); this.halo.scale.set(hs, hs, 1); this.halo.material.opacity = 0.45 * this.fxOp; }
      this.spot.intensity = 9 * this.fxOp * (0.8 + 0.4 * w);
      this.hemi.intensity = this.light.hemi * (1 - 0.3 * this.fxOp); this.sun.intensity = this.light.sun * (1 - 0.25 * this.fxOp);
      const k = calm ? 1 : 0.1;
      let moving = false;
      // ease the sun towards its angle for the chosen tower; the shadow map is only re-rendered while it moves
      if (Math.abs(this.sunGoal - this.sunAz) > 0.002) { this.sunAz += (this.sunGoal - this.sunAz) * (calm ? 1 : 0.08); this.fitShadow(); moving = true; }
      if (this.entrancePending) { cam.position.copy(this.entryPos); this.look.copy(this.entryLook); }
      else if (this.fly) { this.flyStep(now); moving = true; }
      else {
        this.az += (this.gAz - this.az) * k; this.el += (this.gEl - this.el) * k; this.dist += (this.gDist - this.dist) * k;
        this.tgt.lerp(this.gTgt, k);
        // camera at rest: snap to the goal so the loop can stop
        if (Math.abs(this.gAz - this.az) < 4e-4 && Math.abs(this.gEl - this.el) < 4e-4 && Math.abs(this.gDist - this.dist) < 0.01 && this.tgt.distanceToSquared(this.gTgt) < 1e-4) { this.az = this.gAz; this.el = this.gEl; this.dist = this.gDist; this.tgt.copy(this.gTgt); }
        else moving = true;
        this.orbitPos(this.az, this.el, this.dist, this.tgt, cam.position); this.look.copy(this.tgt);
      }
      cam.lookAt(this.look);
      if (this.birds && this.birds.on) { this.birdStep(now); moving = true; }
      if (this.confetti && this.confetti.on) { this.confettiStep(now); moving = true; }
      r.render(scene, cam);
      // render on demand: keep going only while something moves, the selection FX animates, or an input arrived meanwhile
      if (moving || pulsing || this.fxGoal > 0 || this.fxOp > 0 || this.needs) { if (!this.raf) this.raf = requestAnimationFrame(tick); this.sampleFrame(ts); }
      else this.lastTs = 0;
    };
    this.tick = tick;
    this.ready = true;
    this.last = { tower: this.props.tower, overview: this.state.overview, focusKey: 0 };
    this.sync();
    // only animate while the view is on screen and the tab is visible (saves battery on phones)
    this.onScreen = true; this.visible = true;
    const wake = () => { this.visible = this.onScreen && !document.hidden; this.lastTs = 0; if (this.visible) this.invalidate(); };
    this.io = new IntersectionObserver((en) => { this.onScreen = en[0].isIntersecting; wake(); }); this.io.observe(cv);
    // the entrance flight starts the first time a good part of the view is on screen (it sits below the hero on phones)
    if (this.entrancePending) {
      this.io2 = new IntersectionObserver((en) => { if (en.some((x) => x.isIntersecting)) { this.io2.disconnect(); this.io2 = null; this.startEntrance(); } }, { threshold: 0.35 });
      this.io2.observe(cv);
    } else { this.scheduleBirds(4000); this.scheduleConfetti(7000); }
    this.onVis = wake; document.addEventListener('visibilitychange', wake);
    tick(performance.now());
    this.setState({ loading: false });
  }
  orbitPos(az, el, dist, tgt, out) { const ce = Math.cos(el); return out.set(tgt.x + dist * ce * Math.sin(az), tgt.y + dist * Math.sin(el), tgt.z + dist * ce * Math.cos(az)); }
  // leave a flight where it is: express the current camera as orbit parameters, the usual easing takes over
  stopFly() {
    if (!this.fly) return; this.fly = null;
    const p = this.cam.position, d = p.distanceTo(this.look);
    this.tgt.copy(this.look); this.dist = d; this.el = Math.asin(Math.max(-1, Math.min(1, (p.y - this.look.y) / d))); this.az = Math.atan2(p.x - this.look.x, p.z - this.look.z);
    while (this.az - this.gAz > Math.PI) this.az -= Math.PI * 2; while (this.gAz - this.az > Math.PI) this.az += Math.PI * 2;
    this.invalidate();
  }
  snapToGoal() { this.az = this.gAz; this.el = this.gEl; this.dist = this.gDist; this.tgt.copy(this.gTgt); this.invalidate(); }
  /*
   * Camera flights (entrance, tower switch): the camera travels in world space around the building's centre —
   * azimuth, radius and height interpolated (ease-in-out), radius kept clear of the building — while the point it
   * looks at slides to the goal. The goal is read every frame, so zooming or picking a stone meanwhile just bends the end.
   */
  flyFrom(pos, look, dur, kind) { this.fly = { t0: performance.now(), dur, kind, p0: pos.clone(), l0: look.clone() }; this.invalidate(); }
  flyStep(now) {
    const T = this.T, f = this.fly, t = Math.min(1, (now - f.t0) / f.dur), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const C = this.ctr || (this.ctr = this.bbox.getCenter(new T.Vector3())), p1 = this.orbitPos(this.gAz, this.gEl, this.gDist, this.gTgt, new T.Vector3());
    const pol = (p) => [Math.atan2(p.x - C.x, p.z - C.z), Math.hypot(p.x - C.x, p.z - C.z), p.y];
    const [a0, r0, h0] = pol(f.p0), [a1, r1, h1] = pol(p1);
    let da = a1 - a0; while (da > Math.PI) da -= Math.PI * 2; while (da < -Math.PI) da += Math.PI * 2;
    const a = a0 + da * e, rr = Math.max(r0 + (r1 - r0) * e, 78), h = h0 + (h1 - h0) * e + (f.kind === 'sweep' ? 14 * Math.sin(Math.PI * e) : 0);
    this.cam.position.set(C.x + Math.sin(a) * rr, h, C.z + Math.cos(a) * rr);
    this.look.copy(f.l0).lerp(this.gTgt, e);
    if (t >= 1) { this.fly = null; this.snapToGoal(); if (f.kind === 'entrance') { this.scheduleBirds(5000); this.scheduleConfetti(3000); } }
  }
  startEntrance() {
    if (!this.entrancePending) return;
    this.entrancePending = false;
    this.flyFrom(this.entryPos, this.entryLook, 3600, 'entrance');
  }
  // any interaction during (or before) the entrance: go straight to the target view
  cancelEntrance() {
    const was = this.entrancePending || (this.fly && this.fly.kind === 'entrance');
    if (!was) return;
    this.entrancePending = false; if (this.io2) { this.io2.disconnect(); this.io2 = null; }
    if (this.fly && this.fly.kind === 'entrance') this.fly = null;
    this.snapToGoal(); this.scheduleBirds(6000); this.scheduleConfetti(4000);
  }
  /*
   * Pigeons: one InstancedMesh of tiny low-poly birds whose wings flap in the vertex shader. They come in bursts
   * (~32 s, back after 5–13 s): the render loop only runs for them during a burst, so idle frames still drop to zero.
   */
  buildBirds(n) {
    const T = this.T;
    const P = [[0, 0, 0.36], [-0.08, 0, 0], [0, 0.08, 0.04], [0.08, 0, 0], [0, -0.07, 0.04], [0, 0.02, -0.34]];
    const tri = [[0, 1, 2], [0, 2, 3], [0, 4, 1], [0, 3, 4], [5, 2, 1], [5, 3, 2], [5, 1, 4], [5, 4, 3]];
    const pos = [], wing = [];
    tri.forEach((f) => f.forEach((i) => { pos.push(...P[i]); wing.push(0); }));
    [[-0.1, 0, -0.44], [0.1, 0, -0.44], [0, 0.02, -0.3]].forEach((v) => { pos.push(...v); wing.push(0); });                     // tail
    [-1, 1].forEach((sd) => {                                                                                                    // wings
      const q = [[sd * 0.06, 0, 0.13], [sd * 0.06, 0, -0.1], [sd * 0.52, 0, -0.04], [sd * 0.46, 0, 0.08]];
      [[0, 1, 2], [0, 2, 3]].forEach((f) => f.forEach((i) => { pos.push(...q[i]); wing.push(Math.abs(q[i][0]) > 0.07 ? 1 : 0); }));
    });
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setAttribute('aWing', new T.Float32BufferAttribute(wing, 1)); g.computeVertexNormals();
    const ph = new Float32Array(n); for (let i = 0; i < n; i++) ph[i] = i * 2.1;
    g.setAttribute('aPhase', new T.InstancedBufferAttribute(ph, 1));
    const mat = new T.MeshLambertMaterial({ color: 0x5F6470, side: T.DoubleSide });
    const uT = { value: 0 };
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uFlap = uT;
      sh.vertexShader = 'uniform float uFlap; attribute float aWing; attribute float aPhase;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n float fa = sin(uFlap * 13.0 + aPhase) * 0.75 * aWing; float ax = abs(transformed.x); transformed.y += ax * sin(fa); transformed.x = sign(transformed.x) * ax * cos(fa);');
    };
    mat.customProgramCacheKey = () => 'birds';
    const m = new T.InstancedMesh(g, mat, n); m.visible = false; m.frustumCulled = false; m.castShadow = false; this.scene.add(m);
    this.birds = { m, n, uT, on: false, d: new T.Object3D(), p: new T.Vector3() };
    this.cv.dataset.birds = 'off';
  }
  scheduleConfetti(ms) {
    const c = this.confetti; if (!c || this.disposed) return;
    clearTimeout(this.confettiTimer);
    this.confettiTimer = setTimeout(() => {
      if (this.disposed || this.reduce || c.on) return;
      if (!this.visible || this.entrancePending) { this.scheduleConfetti(8000); return; }
      c.on = true; c.t0 = performance.now(); c.pts.visible = true; this.cv.dataset.confetti = 'on'; this.invalidate();
    }, ms);
  }
  confettiStep(now) {
    const c = this.confetti, t = (now - c.t0) / 1000, D = 6;
    if (t > D || this.reduce) { c.on = false; c.pts.visible = false; this.cv.dataset.confetti = 'off'; this.cheer.uCheer.value = 0; if (!this.reduce) this.scheduleConfetti(9000 + Math.random() * 9000); return; }
    // the guests cheer with the confetti: arms up quickly, pumping, then down again
    this.cheer.uT.value = t; this.cheer.uCheer.value = Math.min(1, t / 0.5) * (1 - Math.max(0, (t - (D - 1.2)) / 1.2));
    c.uT.value = t; c.uOp.value = Math.min(1, t * 4) * (1 - Math.max(0, (t - D * 0.65) / (D * 0.35)));
  }
  scheduleBirds(ms) {
    if (!this.birds || this.disposed) return;
    clearTimeout(this.birdTimer);
    this.birdTimer = setTimeout(() => {
      const b = this.birds; if (this.disposed || this.reduce || b.on) return;
      if (!this.visible || this.entrancePending || this.fly) { this.scheduleBirds(8000); return; }
      b.on = true; b.t0 = performance.now(); b.dur = 32000; b.a0 = Math.random() * Math.PI * 2; b.dir = Math.random() < 0.5 ? 1 : -1;
      b.m.visible = true; this.cv.dataset.birds = 'on'; this.invalidate();
    }, ms);
  }
  stopBirds() { const b = this.birds; if (!b) return; clearTimeout(this.birdTimer); b.on = false; b.m.visible = false; this.cv.dataset.birds = 'off'; }
  birdStep(now) {
    const b = this.birds, t = (now - b.t0) / 1000, D = b.dur / 1000;
    if (t > D || this.reduce) { this.stopBirds(); if (!this.reduce) this.scheduleBirds(5000 + Math.random() * 8000); return; }
    b.uT.value = t;
    const C = this.ctr || (this.ctr = this.bbox.getCenter(new this.T.Vector3()));
    const far = (u) => { const a = 1 - Math.min(1, u / 4), z = Math.max(0, (u - (D - 4)) / 4); return 260 * (a * a * a + z * z * z); };
    const at = (i, u, out) => {
      const ang = b.a0 + b.dir * (u * 0.42 + i * 0.16), r = 44 + 5 * Math.sin(i * 1.7 + u * 0.6) + far(u);
      return out.set(C.x + Math.sin(ang) * r + Math.sin(i * 2.3) * 2, 48 + 4 * Math.sin(u * 0.7 + i) + i * 0.6 + far(u) * 0.25, C.z + Math.cos(ang) * r);
    };
    for (let i = 0; i < b.n; i++) {
      const u = t - i * 0.12;
      at(i, u, b.d.position); at(i, u + 0.08, b.p); b.d.lookAt(b.p); b.d.rotateZ(-0.35 * b.dir); b.d.scale.setScalar(3.2);
      b.d.updateMatrix(); b.m.setMatrixAt(i, b.d.matrix);
    }
    b.m.instanceMatrix.needsUpdate = true;
  }
  // fit the sun's orthographic shadow camera tightly around the building's bounding box
  // the sun keeps a fixed angle to the default view of the chosen tower (front-right of the camera, 48° high)
  sunAzFor(t) { const [x, z] = this.towersPos()[t]; return Math.atan2(x, z) + (x < 0 ? -0.15 : 0.15) + 0.7; }
  fitShadow() {
    const T = this.T || THREE, sun = this.sun, bbox = this.bbox, c = bbox.getCenter(new T.Vector3());
    const el = this.sunEl, dir = new T.Vector3(Math.sin(this.sunAz) * Math.cos(el), Math.sin(el), Math.cos(this.sunAz) * Math.cos(el));
    sun.target.position.copy(c); sun.position.copy(c).addScaledVector(dir, 200);
    this.fill.position.set(-dir.x, 0.45, -dir.z);
    if (this.skyMat) this.skyMat.uniforms.uSun.value.set(dir.x, Math.max(0.05, dir.y * 0.5), dir.z).normalize();
    sun.target.updateMatrixWorld(); sun.updateMatrixWorld();
    const view = new T.Matrix4().lookAt(sun.position, c, new T.Vector3(0, 1, 0)).setPosition(sun.position).invert();
    const lo = new T.Vector3(Infinity, Infinity, Infinity), hi = new T.Vector3(-Infinity, -Infinity, -Infinity), p = new T.Vector3();
    for (let i = 0; i < 8; i++) {
      p.set(i & 1 ? bbox.max.x : bbox.min.x, i & 2 ? bbox.max.y : bbox.min.y, i & 4 ? bbox.max.z : bbox.min.z);
      // also the point where this corner's shadow reaches the ground, so the depth range covers it
      // (grazing light: the shadow length is capped to keep the map sharp)
      const pts = [p.clone()]; if (dir.y > 0.12) pts.push(p.clone().addScaledVector(dir, -Math.min(p.y / dir.y, 70)));
      pts.forEach((q) => { q.applyMatrix4(view); lo.min(q); hi.max(q); });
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
    if (first) {
      this.az = this.gAz; this.el = this.gEl; this.dist = this.gDist; this.tgt.copy(this.gTgt);
      // entrance: start high above Lyon, east of the apse over the city and the Saône (skipped with reduced motion)
      if (!this.reduce) {
        const C = this.bbox.getCenter(new T.Vector3()), a = Math.PI + 0.35;
        this.entryPos = new T.Vector3(C.x + Math.sin(a) * 600, 230, C.z + Math.cos(a) * 600);
        this.entryLook = new T.Vector3(C.x, -25, C.z - 90);
        this.entrancePending = true;
      }
    }
  }
  focusSel() {
    if (!this.ready) return;
    const T = this.T, P = this.props, tall = this.cam.aspect < 1;
    const [x, z] = this.towersPos()[P.tower || 0];
    if (this.state.overview) { this.setState({ overview: false }); this.sync(); }
    if (P.selSpire) { this.gTgt = new T.Vector3(x, (TOWER.spireBot + TOWER.crossTop) / 2, z); this.gDist = tall ? 95 : 75; this.gEl = 0.12; this.gAz = Math.atan2(x, z); return; }
    if (P.selTile) { const t = this.tileAt(P.selTile); this.gTgt = t.p.clone(); this.gDist = tall ? 95 : 72; this.gEl = 0.62; let a = Math.atan2(t.sd, Math.sign(z) * 0.55); while (a - this.az > Math.PI) a -= Math.PI * 2; while (this.az - a > Math.PI) a += Math.PI * 2; this.gAz = a; return; }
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
  // direction of the light ray for a stone at p with face normal n: the first candidate (tilted 40°…12° from vertical,
  // turned up to ±75° around the normal) whose first 70 m do not cross the building; vertical as a last resort
  clearDir(p, n) {
    const T = this.T, rc = this.rc || (this.rc = new T.Raycaster()), d = new T.Vector3(), o = new T.Vector3();
    const az0 = Math.atan2(n.x, n.z);
    for (const tilt of [0.7, 0.55, 0.4, 0.28, 0.2]) {
      for (const da of [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.3, -1.3]) {
        const a = az0 + da; d.set(Math.sin(a) * Math.sin(tilt), Math.cos(tilt), Math.cos(a) * Math.sin(tilt));
        o.copy(p).addScaledVector(d, 0.6); rc.set(o, d); rc.far = 70;
        if (!rc.intersectObjects(this.solid, false).length) return d.clone();
      }
    }
    return new T.Vector3(0, 1, 0);
  }
  placeFx() {
    const T = this.T, P = this.props, tw = P.tower || 0;
    const [x, z] = this.towersPos()[tw];
    let base = null, dir = null, rBot = 0.35, rTop = 0.8, gB = 1.1, gT = 2.6, halo = 0, haloPos = null;
    if (P.selSpire) { base = new T.Vector3(x, TOWER.crossTop + 0.1, z); dir = new T.Vector3(0, 1, 0); rBot = 0.6; rTop = 1.1; gB = 1.8; gT = 3.6; halo = 7; haloPos = new T.Vector3(x, TOWER.crossBar, z); }
    else if (P.selTile) { const t = this.tileAt(P.selTile); base = t.p.clone().addScaledVector(t.n, 0.3); dir = t.n.clone().multiplyScalar(0.35).add(new T.Vector3(0, 1, 0)).normalize(); halo = 3.2; haloPos = t.p.clone().addScaledVector(t.n, 0.8); }
    else if (P.selRow) {
      // same thin ray as a single stone, landing on the middle of the row's outward-facing side
      const az = Math.atan2(x, z); let f = Math.round(az / (Math.PI / 4)); f = ((f % 8) + 8) % 8;
      const m = this.meta.find((q) => q.t === tw && q.id === P.selRow + (f * 3 + 2));
      if (m) { const n = new T.Vector3(m.n[0], 0, m.n[1]); base = new T.Vector3(m.p[0], m.p[1], m.p[2]).addScaledVector(n, 0.4); dir = this.clearDir(base, n); halo = 3.2; haloPos = base.clone().addScaledVector(n, 0.8); }
    }
    else if (P.sel) {
      const m = this.meta.find((q) => q.t === tw && q.id === P.sel);
      if (m) { const n = new T.Vector3(m.n[0], 0, m.n[1]); base = new T.Vector3(m.p[0], m.p[1], m.p[2]).addScaledVector(n, 0.4); dir = this.clearDir(base, n); halo = 3.2; haloPos = base.clone().addScaledVector(n, 0.8); }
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
    if (P.selSpire) { au.uC.value.set(x, (TOWER.spireBot + TOWER.crossTop) / 2, z); au.uRmin.value = 0.8; au.uRmax.value = 3.2; au.uH.value = TOWER.crossTop - TOWER.spireBot + 3; au.uSize.value = 1; [0, 1, 2, 3].forEach((k) => mists.push([x, TOWER.spireBot + 1 + k * (TOWER.crossTop - TOWER.spireBot) / 3, z, k === 3 ? 9 : 7])); }
    else if (P.selTile) { const t = this.tileAt(P.selTile); base = t.p.clone().addScaledVector(t.n, 0.3); dir = t.n.clone().multiplyScalar(0.35).add(new T.Vector3(0, 1, 0)).normalize(); halo = 3.2; haloPos = t.p.clone().addScaledVector(t.n, 0.8); }
    else if (P.selRow) { const apo = this.apothem(tw); au.uC.value.set(x, this.rowY('ABCDE'.indexOf(P.selRow)), z); au.uRmin.value = apo + 0.4; au.uRmax.value = apo + 2.2; au.uH.value = 4.5; au.uSize.value = 1.1; const ms = 8 / this.mist.length; for (let k = 0; k < 8; k += ms) { const a = k * Math.PI / 4; mists.push([x + Math.sin(a) * (apo + 0.8), this.rowY('ABCDE'.indexOf(P.selRow)), z + Math.cos(a) * (apo + 0.8), 7.5 * Math.sqrt(ms)]); } }
    else { au.uC.value.copy(base); au.uRmin.value = 0.2; au.uRmax.value = 2.6; au.uH.value = 5; au.uSize.value = 0.9; const nn = new T.Vector3(dir.x, 0, dir.z).normalize(); mists.push([base.x + nn.x * 1.2, base.y, base.z + nn.z * 1.2, 9]); mists.push([base.x + nn.x * 0.6, base.y + 1.8, base.z + nn.z * 0.6, 6]); }
    this.aura.visible = true;
    this.mist.forEach((m, i) => { const q = mists[i]; m.visible = !!q; if (q) { m.position.set(q[0], q[1], q[2]); m.userData.s = q[3]; } });
    this.halo.visible = halo > 0; if (haloPos) { this.halo.position.copy(haloPos); this.haloSize = halo; }
    this.spot.position.copy(base).addScaledVector(dir, P.selSpire ? 0.5 : 6);
    if (this.fxKey !== JSON.stringify([P.sel, P.selRow, !!P.selSpire, P.selTile, tw])) { this.fxOp = 0; this.fxKey = JSON.stringify([P.sel, P.selRow, !!P.selSpire, P.selTile, tw]); }
    this.fxGoal = 1;
  }
  // sparkle / aura particles: fewer on lower tiers, calmer (fewer) with prefers-reduced-motion
  setSparkCounts() {
    const f = this.reduce ? 0.4 : 1;
    if (this.sparksGeo) this.sparksGeo.setDrawRange(0, Math.round(this.q.sparks * f));
    if (this.auraGeo) this.auraGeo.setDrawRange(0, Math.round(this.q.aura * f));
  }
  // adaptive quality: median frame time of ~40 consecutive frames (after a warm-up) during the first seconds of
  // continuous rendering; if above ~24 ms step down one notch (pixel ratio first, then shadows). Never steps up.
  sampleFrame(ts) {
    if (!this.adaptOn || !ts) return;
    const dt = this.lastTs ? ts - this.lastTs : 0; this.lastTs = ts;
    if (!dt || dt > 1000) { this.frames.length = 0; this.warm = 0; return; }       // gap: tab switch, long stall
    if ((this.warm = (this.warm || 0) + 1) <= 12) return;                         // shader compile / first uploads
    this.frames.push(dt); this.sampled += dt;
    if (this.frames.length < 40) return;
    const med = this.frames.slice().sort((a, b) => a - b)[20];
    this.frames.length = 0;
    if (med > 24 && this.steps < 4) { this.steps++; this.stepDown(); this.warm = 6; }
    else if (this.sampled > 8000 || this.steps >= 4) this.adaptOn = false;        // done watching
  }
  stepDown() {
    const eff = () => Math.min(this.dprCap, window.devicePixelRatio || 1), dpr = (c) => () => { if (eff() <= c) return false; this.dprCap = c; this.fit(); return true; };
    const half = () => { if (this.shadowSize <= 512) return false; this.setShadow(this.shadowSize / 2); return true; };
    const off = () => { if (!this.shadowSize) return false; this.setShadow(0); return true; };
    [dpr(1.5), dpr(1.25), half, off, dpr(1)].some((rung) => rung());
    this.cv.dataset.quality = this.tier + '-' + this.steps;          // for tests / debugging
    this.invalidate();
  }
  setShadow(size) {
    const sun = this.sun, was = this.shadowSize; this.shadowSize = size;
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    if (size) sun.shadow.mapSize.set(size, size);
    if (!!size !== !!was) {
      sun.castShadow = !!size; this.r.shadowMap.enabled = !!size;
      this.scene.traverse((o) => { [].concat(o.material || []).forEach((m) => { m.needsUpdate = true; }); });
    }
    this.r.shadowMap.needsUpdate = true;
  }
  zoom(f, gesture) {
    if (!this.ready) return;
    this.gDist = Math.min(400, Math.max(30, this.gDist * f));
    this.invalidate();
  }
  paint() {
    const T = this.T, sel = this.props.sel, tw = this.props.tower || 0, mine = this.props.mine || {};
    // free stones keep their stone colour (± a little per block), adopted ones take a soft blue wash, the chosen one turns gold
    const cSel = new T.Color(0xD4A72C), cTaken = new T.Color(0xBFD3EC), c = new T.Color();
    this.selIdx = [];
    this.meta.forEach((m, i) => {
      const taken = m.base || !!mine[m.t + m.id];
      const on = m.t === tw && ((sel && sel === m.id) || (this.props.selRow && m.id[0] === this.props.selRow && !taken));
      if (on) this.selIdx.push(i);
      if (on) c.copy(cSel); else if (taken && m.t === tw) c.copy(cTaken).multiplyScalar(m.v); else c.setScalar(m.v);
      this.stones[m.m].setColorAt(m.j, c);
    });
    this.stones.forEach((s) => { s.instanceColor.needsUpdate = true; });
    this.spires.forEach((o, t) => { o.visible = !!this.props.selSpire && t === tw; });
    this.tileMesh.visible = !!this.props.selTile;
    if (this.props.selTile) {
      const t = this.tileAt(this.props.selTile), o = t.p.clone().addScaledVector(t.n, 0.06), hu = t.up.clone().multiplyScalar(0.46), ha = t.al.clone().multiplyScalar(0.46);
      const q = [o.clone().sub(hu).sub(ha), o.clone().sub(hu).add(ha), o.clone().add(hu).add(ha), o.clone().add(hu).sub(ha)];
      const g = new T.BufferGeometry().setFromPoints([q[0], q[1], q[2], q[0], q[2], q[3]]); g.computeVertexNormals();
      this.tileMesh.geometry.dispose(); this.tileMesh.geometry = g; this.tileMat.side = T.DoubleSide;
    }
    this.crossMats.forEach((cm, t) => { const on = !!this.props.selSpire && t === tw; cm.color.set(on ? 0xFFE9A8 : 0x2A3644); cm.emissive.set(on ? 0xC9932A : 0x000000); });
    this.placeFx();
  }
}

// soft outdoor sky for image-based light, pre-filtered once with PMREM: blue zenith, warm bright horizon, darker
// warm ground. Values are linear; no sun disc (the sun moves with the chosen tower, the environment does not)
function skyEnvironment(T, r) {
  const s = new T.Scene();
  const m = new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: [
      'varying vec3 vD;',
      'void main(){ float y = normalize(vD).y;',
      '  vec3 zen = vec3(0.42, 0.53, 0.72), hor = vec3(1.05, 0.88, 0.70), gnd = vec3(0.32, 0.27, 0.22);',
      '  vec3 c = y > 0.0 ? mix(hor, zen, pow(smoothstep(0.0, 0.85, y), 0.7)) : mix(hor * 0.7, gnd, smoothstep(0.0, 0.25, -y));',
      '  gl_FragColor = vec4(c, 1.0); }'].join('\n'),
  });
  s.add(new T.Mesh(new T.SphereGeometry(10, 32, 16), m));
  const pm = new T.PMREMGenerator(r), rt = pm.fromScene(s, 0.02);
  pm.dispose(); m.dispose(); return rt.texture;
}
