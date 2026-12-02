import * as THREE from 'three';

/*
 * Procedural surface detail for the basilica (no image files).
 *
 *  - At start-up a seamless 256 px limestone texture is generated (colour grain + pores in RGB, the ashlar joint
 *    pattern in alpha) and, on 'high', a matching normal map; both mipmapped and tiled in world space.
 *  - Materials are patched with onBeforeCompile: triplanar projection from the world position (no UVs needed),
 *    world-space noise for warmer / greyer patches, darker rain streaks under ledges, slate rows, bronze patina,
 *    granite speckle. Lights, shadows, fog and vertex colours keep working: only the diffuse colour (and on 'high'
 *    the shading normal) is changed.
 *  - Tiers: high = colour + normal + weathering (MeshStandardMaterial); medium = no normal map;
 *    low = the flat Lambert colours with a light world-space noise only.
 *
 * The texture tile is one row of fundable stones high (2.73 m) and lined up with the stone rows of the shafts, so the
 * faint wall joints (4 courses × 2 blocks in running bond) continue the masonry of the stone band.
 */
const T = THREE;
export const TILE = 2.73, TILE_Y0 = 26.0;
// heights of cornices, string courses and sills: rain streaks run down the walls below them
const LEDGES = [3.2, 6.3, 8.3, 11.6, 17.0, 17.5, 23.6, 25.8, 26.4, 27.2, 33.5, 43.5, 44.3];

// periodic value noise on an N×N grid, sum of octaves, values 0…1
function fbm(N, rnd, octaves) {
  const out = new Float32Array(N * N);
  let norm = 0;
  octaves.forEach(([cells, amp]) => {
    const g = new Float32Array(cells * cells); for (let i = 0; i < g.length; i++) g[i] = rnd();
    const s = cells / N; norm += amp;
    for (let y = 0; y < N; y++) {
      const fy = y * s, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty), r0 = (y0 % cells) * cells, r1 = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < N; x++) {
        const fx = x * s, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx), c0 = x0 % cells, c1 = (x0 + 1) % cells;
        const a = g[r0 + c0] + (g[r0 + c1] - g[r0 + c0]) * sx, b = g[r1 + c0] + (g[r1 + c1] - g[r1 + c0]) * sx;
        out[y * N + x] += amp * (a + (b - a) * sy);
      }
    }
  });
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/** Generate the limestone textures. withNormal: also the normal map. Returns { map, normal, gain, ms }. */
export function makeStoneTextures(withNormal) {
  const t0 = performance.now(), N = 256;
  let seed = 4242; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const h = fbm(N, rnd, [[4, 0.35], [8, 0.3], [16, 0.18], [32, 0.1], [64, 0.07]]);
  const fine = fbm(N, rnd, [[128, 1]]);
  // pores and small shell fragments, wrapped around the tile edges
  const pore = new Float32Array(N * N);
  for (let k = 0; k < 420; k++) {
    const cx = rnd() * N, cy = rnd() * N, r = 0.6 + rnd() * 1.6, d = rnd() < 0.8 ? -1 : 0.6;
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
      const q = Math.hypot(x - cx, y - cy); if (q > r) continue;
      const i = ((y + N) % N) * N + ((x + N) % N); pore[i] += d * (1 - q / r);
    }
  }
  // ashlar joints: 4 courses of 64 px, blocks of 128 px, every other course shifted by half a block
  const joint = (x, y) => {
    const cy = y % 64, row = Math.floor(y / 64), cx = (x + (row % 2) * 64) % 128;
    const dy = Math.min(cy, 64 - cy), dx = Math.min(cx, 128 - cx), dd = Math.min(dx, dy);
    return Math.min(1, Math.max(0, (dd - 0.6) / 1.6));
  };
  const px = new Uint8Array(N * N * 4), hh = new Float32Array(N * N);
  let sum = 0;
  for (let i = 0; i < N * N; i++) {
    const x = i % N, y = Math.floor(i / N);
    const v = 0.8 + 0.16 * h[i] + 0.05 * (fine[i] - 0.5) + 0.12 * Math.min(0, pore[i]) + 0.05 * Math.max(0, pore[i]);
    const warm = (h[(i * 7) % (N * N)] - 0.5) * 0.04;
    const r = v * (1 + warm), g = v, b = v * (1 - warm * 1.4);
    px[i * 4] = Math.min(255, r * 255); px[i * 4 + 1] = Math.min(255, g * 255); px[i * 4 + 2] = Math.min(255, b * 255);
    px[i * 4 + 3] = joint(x, y) * 255;
    sum += g; hh[i] = h[i] * 0.6 + fine[i] * 0.25 + pore[i] * 0.5;
  }
  const mk = (data) => {
    const t = new T.DataTexture(data, N, N, T.RGBAFormat);
    t.wrapS = t.wrapT = T.RepeatWrapping; t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t;
  };
  const map = mk(px);
  let normal = null;
  if (withNormal) {
    const nd = new Uint8Array(N * N * 4), k = 2.2;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, dx = hh[y * N + (x + 1) % N] - hh[y * N + (x + N - 1) % N], dy = hh[((y + 1) % N) * N + x] - hh[((y + N - 1) % N) * N + x];
      let nx = -dx * k, ny = -dy * k, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      nd[i * 4] = (nx * 0.5 + 0.5) * 255; nd[i * 4 + 1] = (ny * 0.5 + 0.5) * 255; nd[i * 4 + 2] = (nz * 0.5 + 0.5) * 255; nd[i * 4 + 3] = 255;
    }
    normal = mk(nd);
  }
  return { map, normal, gain: (N * N) / sum, ms: performance.now() - t0 };
}

const NOISE = `
float tsH(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float tsN(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tsH(i), tsH(i + vec3(1,0,0)), f.x), mix(tsH(i + vec3(0,1,0)), tsH(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(tsH(i + vec3(0,0,1)), tsH(i + vec3(1,0,1)), f.x), mix(tsH(i + vec3(0,1,1)), tsH(i + vec3(1,1,1)), f.x), f.y), f.z); }
`;

/*
 * Patch a material. kind: 'stone' (limestone; o.joints = faint ashlar joints), 'slate', 'bronze', 'granite'.
 * level: 'high' | 'medium' | 'low'. tex: result of makeStoneTextures (unused on 'low').
 */
export function patchMaterial(mat, kind, level, tex, o) {
  o = o || {};
  const K = { stone: 0, slate: 1, bronze: 2, granite: 3 }[kind];
  const textured = level !== 'low' && K === 0, nmap = textured && level === 'high' && !!tex.normal;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uStoneMap = { value: textured ? tex.map : null };
    sh.uniforms.uStoneN = { value: nmap ? tex.normal : null };
    sh.uniforms.uGain = { value: tex ? tex.gain : 1 };
    sh.uniforms.uJoints = { value: o.joints ? 1 : 0 };
    sh.uniforms.uLedge = { value: LEDGES };
    sh.vertexShader = 'varying vec3 vTsP; varying vec3 vTsN;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 tsW = vec4(transformed, 1.0); vec3 tsNo = objectNormal;
      #ifdef USE_INSTANCING
        tsW = instanceMatrix * tsW; tsNo = mat3(instanceMatrix) * tsNo;
      #endif
      vTsP = (modelMatrix * tsW).xyz; vTsN = normalize(mat3(modelMatrix) * tsNo);`);
    let fs = 'varying vec3 vTsP; varying vec3 vTsN; uniform sampler2D uStoneMap; uniform sampler2D uStoneN; uniform float uGain; uniform float uJoints; uniform float uLedge[' + LEDGES.length + '];\n'
      + `#define TS_KIND ${K}\n` + (textured ? '#define TS_TEX\n' : '') + (nmap ? '#define TS_NMAP\n' : '') + (level === 'low' ? '#define TS_LOW\n' : '') + NOISE + sh.fragmentShader;
    fs = fs.replace('#include <map_fragment>', `#include <map_fragment>
      vec3 tsWn = normalize(vTsN); vec3 tsBw = pow(abs(tsWn), vec3(4.0)); tsBw /= (tsBw.x + tsBw.y + tsBw.z);
      vec3 tsP = vTsP; float tsMac = tsN(tsP * 0.045) * 0.65 + tsN(tsP * 0.16) * 0.35;
      vec3 tsCol = vec3(1.0);
      #if TS_KIND == 0
        #ifdef TS_TEX
          vec2 tsUx = vec2(tsP.z, tsP.y - ${TILE_Y0.toFixed(2)}) / ${TILE.toFixed(2)}, tsUy = tsP.xz / ${TILE.toFixed(2)}, tsUz = vec2(tsP.x, tsP.y - ${TILE_Y0.toFixed(2)}) / ${TILE.toFixed(2)};
          vec4 tsX = texture2D(uStoneMap, tsUx), tsY = texture2D(uStoneMap, tsUy), tsZ = texture2D(uStoneMap, tsUz);
          tsCol = (tsX.rgb * tsBw.x + tsY.rgb * tsBw.y + tsZ.rgb * tsBw.z) * uGain;
          float tsJ = (tsX.a * tsBw.x + tsZ.a * tsBw.z) / (tsBw.x + tsBw.z + 1e-4);
          tsCol *= mix(1.0, mix(0.87, 1.0, tsJ), uJoints * (1.0 - tsBw.y));
          // rain / weathering streaks below cornices, sills and pinnacles (vertical faces only)
          float tsD = 99.0; for (int i = 0; i < ${LEDGES.length}; i++) { float l = uLedge[i] - tsP.y; if (l > 0.0) tsD = min(tsD, l); }
          float tsS = tsN(vec3(tsP.x * 1.9, tsP.y * 0.07, tsP.z * 1.9)) * 0.7 + tsN(vec3(tsP.x * 5.0, tsP.y * 0.2, tsP.z * 5.0)) * 0.3;
          tsCol *= 1.0 - smoothstep(0.42, 0.78, tsS) * (exp(-tsD / 2.2) * 0.3 + 0.05) * (1.0 - tsBw.y);
          tsCol *= mix(vec3(0.95, 0.955, 0.965), vec3(1.025, 1.0, 0.965), tsMac);
        #else
          tsCol *= mix(vec3(0.965, 0.97, 0.975), vec3(1.02, 1.0, 0.975), tsMac);
        #endif
      #elif TS_KIND == 1
        float tsU = abs(tsWn.x) > abs(tsWn.z) ? tsP.z : tsP.x, tsR = tsP.y * 2.2, tsRi = floor(tsR);
        float tsC = tsU * 1.5 + tsRi * 0.5;
        tsCol *= (0.78 + 0.22 * smoothstep(0.0, 0.16, fract(tsR))) * (0.92 + 0.08 * smoothstep(0.0, 0.05, fract(tsC)) * smoothstep(1.0, 0.95, fract(tsC)));
        tsCol *= 0.94 + 0.12 * tsH(vec3(tsRi, floor(tsC), 3.0));
        tsCol *= mix(0.93, 1.05, tsMac);
      #elif TS_KIND == 2
        float tsM = tsN(tsP * 1.1) * 0.6 + tsN(tsP * 3.7) * 0.4;
        tsCol *= mix(vec3(0.68, 0.8, 0.78), vec3(1.2, 1.16, 1.02), tsM);
        float tsSt = tsN(vec3(tsP.x * 5.0, tsP.y * 0.35, tsP.z * 5.0));
        tsCol += vec3(0.16, 0.24, 0.2) * smoothstep(0.58, 0.9, tsSt);
      #else
        float tsFw = length(fwidth(tsP)) * 26.0;
        tsCol *= 1.0 + (tsH(floor(tsP * 26.0)) - 0.5) * 0.32 * (1.0 - smoothstep(0.4, 1.2, tsFw));
        tsCol *= mix(0.95, 1.04, tsMac);
      #endif
      diffuseColor.rgb *= tsCol;`);
    if (nmap) fs = fs.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      {
        vec3 nX = texture2D(uStoneN, tsUx).xyz * 2.0 - 1.0, nY = texture2D(uStoneN, tsUy).xyz * 2.0 - 1.0, nZ = texture2D(uStoneN, tsUz).xyz * 2.0 - 1.0;
        vec3 tsWN = normalize(tsWn + (vec3(0.0, nX.y, nX.x) * tsBw.x + vec3(nY.x, 0.0, nY.y) * tsBw.y + vec3(nZ.x, nZ.y, 0.0) * tsBw.z) * 0.9);
        normal = normalize((viewMatrix * vec4(tsWN, 0.0)).xyz);
      }`);
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => 'ts' + K + level + (o.joints ? 'j' : '');
  return mat;
}
