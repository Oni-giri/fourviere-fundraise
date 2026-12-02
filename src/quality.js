/*
 * Per-device quality tiers for the 3D view.
 * The tier is picked once at start-up from cheap signals (and ?q=low|medium|high for testing);
 * the view may step further down at run time if frames turn out slow (see Basilica.adapt).
 * The 'high' tier is the full look; lower tiers only trade resolution, shadows and particle counts.
 */
export const TIERS = {
  //          pixel-ratio cap | sun shadow map [desktop, compact] (0 = off) | MSAA | particles | trees | mist sprites
  //          | Lyon below the hill: city blocks, quay trees | pigeons
  high:   { dpr: 2,    shadow: [2048, 1024], aa: 'all',     soft: true,  sparks: 240, aura: 220, trees: 220, treeDetail: 1, flankTrees: 1700, mist: 8, mergeAll: false, blocks: 560, cityTrees: 700, birds: 7 },
  medium: { dpr: 1.5,  shadow: [1024, 512],  aa: 'desktop', soft: false, sparks: 160, aura: 140, trees: 150, treeDetail: 1, flankTrees: 1150, mist: 8, mergeAll: false, blocks: 360, cityTrees: 450, birds: 6 },
  low:    { dpr: 1.25, shadow: [0, 0],       aa: 'none',    soft: false, sparks: 90,  aura: 80,  trees: 90,  treeDetail: 0, flankTrees: 520, mist: 4, mergeAll: true,  blocks: 170, cityTrees: 180, birds: 0 },
};
const ORDER = ['low', 'medium', 'high'];

// Pick the starting tier from the URL override, then CPU cores / memory (Chrome only) / layout.
export function pickTier(compact) {
  const nav = navigator, q = new URLSearchParams(location.search).get('q');
  if (q && TIERS[q]) return { tier: q, auto: false };
  // automation (tests, screenshots): keep the full look and don't second-guess it
  if (nav.webdriver) return { tier: 'high', auto: false };
  const cores = nav.hardwareConcurrency || 0, mem = nav.deviceMemory || 0;
  let s = 2;                                                  // 2 = high, 1 = medium, 0 = low
  if ((mem && mem <= 2) || (cores && cores <= 2)) s = 0;
  else if (cores && cores <= 4) s = compact ? 0 : 1;
  if (mem && mem <= 4) s = Math.min(s, 1);
  return { tier: ORDER[s], auto: true };
}

// Step a tier down by n (GPU hints), never below 'low'.
export const lower = (tier, n) => ORDER[Math.max(0, ORDER.indexOf(tier) - n)];

// Hints from the GL context: software renderers and old mobile GPUs go down, small texture limits one step.
export function gpuPenalty(gl) {
  let pen = 0;
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) pen = 2;
    else if (/mali-(4|t)\d+|adreno.{0,12}\b[2-4]\d\d\b|powervr (sgx|ge)|intel.{0,20}(gma|hd graphics [0-9]{3}\b)/i.test(name)) pen = 1;
    if ((gl.getParameter(gl.MAX_TEXTURE_SIZE) || 16384) <= 4096) pen = Math.max(pen, 1);
  } catch (e) { /* no hints available */ }
  return pen;
}

export const prefersReducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
