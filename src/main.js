import { Basilica } from './basilica.js';

/* ---------- data ---------- */
const TOWERS = [
  { name: 'Justice', side: 'ouest', phase: 'Phase 1 · en travaux' },
  { name: 'Force', side: 'ouest', phase: 'Phase 1 · en travaux' },
  { name: 'Prudence', side: 'est', phase: 'Phase 2 · 2027' },
  { name: 'Tempérance', side: 'est', phase: 'Phase 2 · 2027' },
];
// tower centres in scene units, used to pick stones on faces visible from outside
const TOWER_POS = [[-11.66, 28.62], [11.86, 28.62], [11.97, -28.62], [-11.34, -28.62]];
const ROWS = 'ABCDE';
const FAQ = [
  ['Mon don est-il déductible des impôts ?', 'Oui. Pour un particulier, 66 % du don est déductible de l’impôt sur le revenu, dans la limite de 20 % du revenu imposable : une tuile à 30 € vous revient à 10,20 €, une pierre à 80 € à 27,20 €. Le reçu fiscal est envoyé par e-mail après le paiement.'],
  ['Que veut dire « adopter » une pierre ?', 'L’adoption est symbolique : votre nom est associé à une pierre, une assise ou une flèche sur la carte des donateurs. Aucune inscription n’est gravée sur le monument, et votre don finance l’ensemble du chantier.'],
  ['Puis-je offrir une pierre ?', 'Oui : indiquez le nom de la personne à la place du vôtre. Vous recevez un certificat à imprimer ou à envoyer, idéal pour un baptême, un anniversaire ou Noël.'],
  ['À quoi sert exactement mon don ?', 'À la restauration des quatre tours de la basilique, dont le coût total est de 5,2 M€. La Fondation Fourvière, propriétaire du site, en rend compte sur fourviere.org.'],
  ['Je représente une entreprise, comment soutenir le chantier ?', 'Le mécénat d’entreprise ouvre droit à une réduction d’impôt de 60 % du don, dans les limites prévues par la loi. Pour un parrainage de flèche ou de tour, l’équipe de la Fondation vous accompagne : <a href="#">contactez-nous</a>.'],
];

/* ---------- demo data: which stones are already adopted (deterministic) ---------- */
const isBaseTaken = (r, k, t) => ((Math.imul(r * 97 + k * 31 + t * 7919 + 13, 2654435761) >>> 0) % 100) < 25;

/* ---------- state ---------- */
const TILE = 30, STONE = 80;   // prices of the gifts (a row is priced per stone)
const S = { tower: 0, kind: 'stone', sel: 'D23', row: null, step: 'explore', name: '', mine: {}, focusKey: 0, faqOpen: 0 };
const isMobile = () => window.matchMedia('(max-width: 900px)').matches;
if (isMobile()) { S.kind = null; S.sel = null; S.faqOpen = -1; }

const taken = (r, k, t) => isBaseTaken(r, k, t) || !!S.mine[t + ROWS[r] + (k + 1)];
const freeIn = (r, t) => { const out = []; for (let k = 0; k < 24; k++) if (!taken(r, k, t)) out.push(ROWS[r] + (k + 1)); return out; };
const bestRow = (t) => { let best = 1, n = -1; for (let r = 1; r < 5; r++) { const c = freeIn(r, t).length; if (c > n) { n = c; best = r; } } return best; };
const fmt = (n) => n.toLocaleString('fr-FR') + ' €';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function choose(kind) {
  const t = S.tower; S.focusKey++;
  if (kind === 'tile') {
    // a roof tile of the nave, on the slope and half of the roof nearest the chosen tower (rows 3–13 stay clear of the parapet)
    const [, pz] = TOWER_POS[t], c0 = pz > 0 ? 40 : 0; let id;
    do { id = (3 + Math.floor(Math.random() * 11)) + '-' + (c0 + 4 + Math.floor(Math.random() * 32)); } while (id === S.sel);
    Object.assign(S, { kind, sel: id, row: null, step: 'explore' });
  } else if (kind === 'stone') {
    let pool = [];
    for (let r = 0; r < 5; r++) pool = pool.concat(freeIn(r, t));
    // only stones on faces that can be seen from outside the building
    const [px, pz] = TOWER_POS[t], len = Math.hypot(px, pz);
    const seen = pool.filter((id) => { const f = Math.floor((parseInt(id.slice(1), 10) - 1) / 3), th = f * Math.PI / 4; return (Math.sin(th) * px + Math.cos(th) * pz) / len > 0.35; });
    if (seen.length) pool = seen;
    const others = pool.filter((id) => id !== S.sel);
    const list = others.length ? others : pool;
    Object.assign(S, { kind, sel: list[Math.floor(Math.random() * list.length)] || null, row: null, step: 'explore' });
  } else if (kind === 'row') {
    Object.assign(S, { kind, sel: null, row: ROWS[bestRow(t)], step: 'explore' });
  } else {
    Object.assign(S, { kind, sel: null, row: null, step: 'explore' });
  }
  render();
}

function selection() {
  const t = S.tower, tw = TOWERS[t];
  const where = `Tour de la ${tw.name}, face ${tw.side}`;
  if (S.kind === 'tile' && S.sel) return { title: `Tuile ${S.sel}`, where: `Toit de la nef, versant ${TOWER_POS[t][0] < 0 ? 'sud' : 'nord'}`, price: TILE };
  if (S.kind === 'stone' && S.sel) return { title: `Pierre ${S.sel}`, where, price: STONE };
  if (S.kind === 'row' && S.row) { const n = freeIn(ROWS.indexOf(S.row), t).length; return { title: `Assise ${S.row}`, where: `Tour de la ${tw.name} · ${n} pierres`, price: n * STONE }; }
  if (S.kind === 'spire') return { title: `Flèche de la ${tw.name}`, where: 'Le sommet de la tour, sous la croix', price: 2500 };
  return null;
}

/* ---------- rendering ---------- */
const $ = (id) => document.getElementById(id);

function renderTabs() {
  $('tabs').innerHTML = TOWERS.map((t, i) => `<button type="button" aria-pressed="${i === S.tower}" data-t="${i}"><span class="t-name">${t.name}</span><span class="t-phase">${t.phase}</span></button>`).join('');
}

function renderViewerInfo() {
  const t = S.tower; let n = 0;
  for (let r = 0; r < 5; r++) for (let k = 0; k < 24; k++) if (taken(r, k, t)) n++;
  $('towerTitle').textContent = `Tour de la ${TOWERS[t].name}`;
  $('towerSub').textContent = `Face ${TOWERS[t].side} · ${n} / 120 pierres adoptées`;
}

function renderOffers() {
  const t = S.tower, rowFree = freeIn(bestRow(t), t).length, spireTaken = !!S.mine[t + 'SPIRE'];
  const O = [
    { kind: 'tile', short: 'Tuile', name: 'Une tuile', desc: 'Une tuile du toit de la nef', price: TILE },
    { kind: 'stone', short: 'Pierre', name: 'Une pierre', desc: 'Une pierre libre de la tour', price: STONE },
    { kind: 'row', short: 'Assise', name: 'Une assise entière', desc: `Tout un rang autour de la tour · ${rowFree} pierres`, price: rowFree * STONE },
    { kind: 'spire', short: 'Flèche', name: 'La flèche', desc: spireTaken ? 'Déjà parrainée' : 'Le sommet de la tour, sous la croix', price: 2500, off: spireTaken },
  ];
  $('offersSub').textContent = `Tour de la ${TOWERS[t].name} · nous choisissons pour vous, la maquette vous le montre`;
  $('offers').innerHTML = O.map((o) => `<button type="button" class="offer" aria-pressed="${S.kind === o.kind && S.step === 'explore'}" ${o.off ? 'disabled' : ''} data-kind="${o.kind}" aria-label="${o.name}, ${fmt(o.price)}">
      <span class="o-text"><span class="o-name"><span class="long">${o.name}</span><span class="short">${o.short}</span></span><span class="o-desc">${o.desc}</span></span>
      <span class="o-price">${fmt(o.price)}</span></button>`).join('');
}

function renderSlot() {
  const sel = selection(), slot = $('slot');
  if (!sel) { slot.innerHTML = `<div class="card placeholder">Choisissez un geste ci-dessus : la maquette vous montrera où il se place.</div>`; return; }
  const reroll = S.kind === 'stone' || S.kind === 'tile';
  slot.innerHTML = `<form class="card form" id="donForm">
      <div class="f-title">${esc(sel.title)}</div>
      <div class="f-line"><span class="muted">${esc(sel.where)}</span><span class="f-price">${fmt(sel.price)}</span></div>
      <div class="f-net muted">soit ${(sel.price * 0.34).toFixed(2).replace('.', ',')} € après réduction d’impôt</div>
      <button type="button" class="link-btn${reroll ? '' : ' off'}" id="reroll" ${reroll ? '' : 'tabindex="-1" aria-hidden="true"'}>↻ Une autre, au hasard</button>
      <label class="field">Nom affiché<input id="dName" value="${esc(S.name)}" placeholder="Famille Martin" autocomplete="name"></label>
      <label class="check"><input type="checkbox" checked> Afficher mon nom sur la carte des donateurs</label>
      <button class="btn-primary big" type="submit">Je fais un don de ${fmt(sel.price)}</button>
      <p class="muted small">Don versé à la Fondation Fourvière, reçu fiscal par e-mail. L’attribution est symbolique.</p>
    </form>`;
  $('dName').oninput = (e) => { S.name = e.target.value; };
  $('reroll').onclick = () => choose(S.kind);
  // payment is not wired yet: the donate button intentionally does nothing in this demo
  $('donForm').onsubmit = (e) => { e.preventDefault(); };
}

function renderFaq() {
  $('faq').innerHTML = FAQ.map(([q, a], i) => `<div class="faq-item${S.faqOpen === i ? ' open' : ''}">
      <button aria-expanded="${S.faqOpen === i}" data-q="${i}"><span>${q}</span><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div class="faq-panel"><div><p>${a}</p></div></div></div>`).join('');
}

// re-rendering replaces buttons: remember which control had focus and give it back afterwards
function focusKey() {
  const a = document.activeElement; if (!a) return null;
  if (a.dataset && a.dataset.t) return `[data-t="${a.dataset.t}"]`;
  if (a.dataset && a.dataset.kind) return `[data-kind="${a.dataset.kind}"]`;
  if (a.id === 'reroll') return '#reroll';
  return null;
}

function render() {
  const keep = focusKey();
  renderTabs(); renderViewerInfo(); renderOffers(); renderSlot();
  if (keep) { const el = document.querySelector(keep); if (el && !el.classList.contains('off')) el.focus(); }
  const explore = S.step === 'explore';
  view.update({
    tower: S.tower,
    sel: explore && S.kind === 'stone' ? S.sel : null,
    selTile: explore && S.kind === 'tile' ? S.sel : null,
    selRow: explore && S.kind === 'row' ? S.row : null,
    selSpire: explore && S.kind === 'spire',
    focusKey: S.focusKey,
    mine: S.mine,
  });
}

/* ---------- wiring ---------- */
// if WebGL is unavailable (old device, disabled, some in-app browsers) keep the rest of the page working
let view;
try {
  view = new Basilica($('scene'), {
    compact: isMobile(),
    onState: (st) => { $('loading').hidden = !st.loading; const b = $('overview'); b.setAttribute('aria-pressed', String(!!st.overview)); b.classList.toggle('on', !!st.overview);
 },
  });
  $('loading').hidden = true;
} catch (err) {
  console.warn('3D view unavailable', err);
  view = { update() {}, zoomIn() {}, zoomOut() {}, recenter() {}, toggleOverview() {} };
  const l = $('loading'); l.hidden = false; l.classList.add('fallback');
  l.textContent = 'La vue 3D ne peut pas s’afficher sur cet appareil. Vous pouvez tout de même choisir votre geste ci-dessous.';
  document.querySelector('.viewer-ctrl').hidden = true;
}
$('zin').onclick = () => view.zoomIn();
$('zout').onclick = () => view.zoomOut();
$('recenter').onclick = () => view.recenter();
$('overview').onclick = () => view.toggleOverview();
$('tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; Object.assign(S, { tower: +b.dataset.t, kind: null, sel: null, row: null, step: 'explore' }); render(); });
$('offers').addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (b && !b.disabled) choose(b.dataset.kind); });
$('faq').addEventListener('click', (e) => {
  const b = e.target.closest('[data-q]'); if (!b) return;
  const i = +b.dataset.q; S.faqOpen = S.faqOpen === i ? -1 : i;
  document.querySelectorAll('.faq-item').forEach((el, k) => { el.classList.toggle('open', k === S.faqOpen); el.querySelector('button').setAttribute('aria-expanded', String(k === S.faqOpen)); });
});
$('newsletter').onsubmit = (e) => e.preventDefault();

renderFaq();
render();
