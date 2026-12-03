'use strict';
/*
 * Régénération des stimuli de l'expérience et mesures géométriques par essai.
 *
 *   node analysis/regenerer_stimuli.js entree.json sortie.json     (appelé par analysis/geometrie.py)
 *
 * entree.json : lignes d'essais d'UN SEUL participant et d'UNE SEULE session (même graine_session), avec au minimum
 *   vague, essai, essai_global, graine_session, graine_essai, t_c_prevu_ms, t_rep_ms, mode, statut, condition_2afc,
 *   t_stop_effectif_ms, percole_a_l_arret, n_cellules, n_evenements_tc, densite_tc, densite_initiale, densite_reponse,
 *   percole_a_la_reponse, reponse_2afc.
 * Le pavage et la séquence d'événements sont reconstruits avec EXACTEMENT le code de js/ (mêmes graines) ; chaque essai
 * porte un bloc `valid` qui compare la reconstruction aux valeurs enregistrées (n_cellules, n_evenements_tc, densités,
 * percolation à la réponse / à l'arrêt) : toute valeur fausse signale une dérive entre le code et les données.
 *
 * Mesures (sortie, par essai) :
 *   gap_at_resp / gap_stop   nombre minimal de cellules noires à allumer pour obtenir un chemin gauche-droite
 *                            (distance « géodésique » à la percolation ; 0 = le chemin existe) à l'appui / à l'arrêt
 *   crit_tc / crit_stop      cellules critiques : cellules du plus court chemin dont l'extinction détruit la percolation
 *                            (0 = au moins deux chemins disjoints : lien « épais » ; grand = chaîne fragile)
 *   len4_tc / len4_stop      longueur (en cellules) du plus court chemin gauche-droite
 *   perc8_at_resp / perc8_stop / t8_minus_tc
 *                            connectivité « par les coins » (cellules partageant au moins un sommet) : présence à
 *                            l'appui / à l'arrêt, et instant de sa première apparition relatif à t_c (ms)
 *   events_since_tc          nombre d'événements entre t_c et l'arrêt (vagues 8-9)
 */

const path = require('path'), fs = require('fs');
const base = path.join(__dirname, '..', 'js') + path.sep;
if (process.argv.length < 4) { console.error('usage : node regenerer_stimuli.js entree.json sortie.json'); process.exit(2); }
for (const f of ['config','rng','tilings','percolation']) require(base + f + '.js');
const P = globalThis.Perco, C = P.CONFIG, Perc = P.Percolation;
const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const seedS = rows[0].graine_session;
const tilCache = {};
function getTiling(spec) {
  const k = JSON.stringify(spec);
  if (!tilCache[k]) {
    const rand = P.RNG.mulberry32((seedS ^ 0x9e3779b9) >>> 0);
    tilCache[k] = P.Tilings.create(spec, C.ASPECT, 1, C.KEEP_AREA_FRACTION, rand);
  }
  return tilCache[k];
}
// adjacence « par sommet » : cellules partageant au moins un sommet (connexion perceptive par les coins)
function vertexAdj(t) {
  const m = new Map();
  t.polys.forEach((poly, c) => poly.forEach(p => {
    const k = Math.round(p[0] * 1e6) + ',' + Math.round(p[1] * 1e6);
    if (!m.has(k)) m.set(k, new Set()); m.get(k).add(c);
  }));
  const nb = Array.from({ length: t.n }, () => new Set());
  for (const s of m.values()) for (const a of s) for (const b of s) if (a !== b) nb[a].add(b);
  const start = new Int32Array(t.n + 1); let tot = 0;
  for (let c = 0; c < t.n; c++) { tot += nb[c].size; start[c + 1] = tot; }
  const list = new Int32Array(tot); let q = 0;
  for (let c = 0; c < t.n; c++) for (const b of nb[c]) list[q++] = b;
  return Object.assign(Object.create(t), { adjStart: start, adjList: list });
}
// distance minimale (nombre de cellules noires à allumer) pour obtenir un chemin gauche-droite (0-1 BFS)
function gap(t, st) {
  const n = t.n, INF = 1e9, dist = new Int32Array(n).fill(INF), dq = [];
  const cost = c => (st[c] ? 0 : 1);
  const front = [], back = [];
  for (let c = 0; c < n; c++) if (t.left[c]) { dist[c] = cost(c); (cost(c) ? back : front).push(c); }
  // Dijkstra simple à poids 0/1 par seaux
  const buckets = [[]]; for (let c = 0; c < n; c++) if (dist[c] < INF) { (buckets[dist[c]] = buckets[dist[c]] || []).push(c); }
  for (let b = 0; b < buckets.length; b++) {
    const B = buckets[b] || [];
    for (let i = 0; i < B.length; i++) {
      const c = B[i]; if (dist[c] !== b) continue;
      if (t.right[c]) return b;
      for (let k = t.adjStart[c]; k < t.adjStart[c + 1]; k++) {
        const e = t.adjList[k], nd = b + cost(e);
        if (nd < dist[e]) { dist[e] = nd; (buckets[nd] = buckets[nd] || []).push(e); }
      }
    }
  }
  return INF;
}
// nombre de cellules critiques : cellules blanches dont l'extinction détruit la percolation
function critical(t, st) {
  const path = Perc.spanningPath(t, st); if (!path) return 0;
  let k = 0; const s2 = st.slice();
  for (const c of path) { s2[c] = 0; if (!Perc.percolatesBFS(t, s2)) k++; s2[c] = 1; }
  return k;
}
const out = [];
for (const r of rows) {
  const w = P.WAVES.find(x => x.id === r.vague);
  const t = getTiling(w.tiling), tv = vertexAdj(t);
  const rand = P.RNG.mulberry32(r.graine_essai);
  const plan = Perc.planTrial(t, w, C, rand, r.t_c_prevu_ms);
  const h = plan.hist, n = t.n;
  const o = { vague: r.vague, essai: r.essai, g: r.essai_global, statut: r.statut, mode: r.mode, n, valid: {} };
  o.valid.n_cellules = (t.n === r.n_cellules);
  o.valid.jc = (h.jc + 1 === r.n_evenements_tc);
  o.valid.dens_tc = Math.abs(h.active[h.jc] / n - r.densite_tc) < 1e-3;
  o.valid.dens_init = Math.abs((plan.firstIdx ? h.active[plan.firstIdx - 1] : 0) / n - r.densite_initiale) < 1e-3;
  const lastBefore = (ms) => { let j = -1; while (j + 1 < h.cells.length && plan.timeOf(j + 1) <= ms) j++; return j; };
  const stAt = (j) => Perc.stateAt(h, j + 1);
  // chemin à t_c
  const stc = stAt(h.jc);
  const path = Perc.spanningPath(t, stc);
  o.len4_tc = path ? path.length : null; o.crit_tc = critical(t, stc);
  const path8 = Perc.spanningPath(tv, stc);
  o.len8_tc = path8 ? path8.length : null;
  // premier instant de percolation « par les coins »
  const s = new Uint8Array(n); let j8 = -1;
  // on réutilise l'historique : état incrémental (réversible compris)
  for (let j = 0; j < h.cells.length; j++) {
    s[h.cells[j]] = h.types[j];
    if (Perc.percolatesBFS(tv, s)) { j8 = j; break; }
  }
  o.t8_minus_tc = j8 >= 0 ? plan.timeOf(j8) - r.t_c_prevu_ms : null;
  o.dens8 = j8 >= 0 ? h.active[j8] / n : null;
  if (r.mode === 'rt' && r.t_rep_ms !== null) {
    const jr = lastBefore(r.t_rep_ms);
    o.valid.dens_rep = Math.abs(h.active[jr] / n - r.densite_reponse) < 0.0021;
    o.valid.perc_rep = (h.span[jr] === r.percole_a_la_reponse);
    const sr = stAt(jr);
    o.perc4_at_resp = h.span[jr]; o.perc8_at_resp = Perc.percolatesBFS(tv, sr) ? 1 : 0;
    o.gap_at_resp = gap(t, sr);
  }
  if (r.mode === '2afc') {
    const js = lastBefore(r.t_stop_effectif_ms);
    const ss = stAt(js);
    o.valid.span_stop = (h.span[js] === r.percole_a_l_arret);
    o.cond = r.condition_2afc; o.rep = r.reponse_2afc;
    o.gap_stop = gap(t, ss);
    o.perc8_stop = Perc.percolatesBFS(tv, ss) ? 1 : 0;
    o.crit_stop = critical(t, ss);
    o.len4_stop = (Perc.spanningPath(t, ss) || []).length || null;
    o.events_since_tc = js - h.jc;
  }
  out.push(o);
}
fs.writeFileSync(process.argv[3], JSON.stringify(out));
const bad = out.filter(o => Object.values(o.valid).some(v => v === false));
console.log('essais régénérés :', out.length, '| essais avec au moins un écart de validation :', bad.length);
for (const b of bad) console.log(' ', b.vague, b.essai, JSON.stringify(b.valid));
