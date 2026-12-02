/* Tests du cœur (géométrie, percolation, chronométrie). Usage : node tests/test_core.js */
'use strict';
const path = require('path');
for (const f of ['config', 'rng', 'tilings', 'percolation']) require(path.join(__dirname, '..', 'js', f + '.js'));
const P = globalThis.Perco, C = P.CONFIG;
const assert = (cond, msg) => { if (!cond) { console.error('ÉCHEC :', msg); process.exitCode = 1; } };

const rand = P.RNG.mulberry32(12345);
const W = C.ASPECT, H = 1;
const specs = {};
for (const w of P.WAVES) specs[JSON.stringify(w.tiling)] = w.tiling;

const tilings = {};
for (const spec of Object.values(specs)) {
  const t0 = Date.now();
  const t = P.Tilings.create(spec, W, H, C.KEEP_AREA_FRACTION, P.RNG.mulberry32(7));
  const ms = Date.now() - t0;
  tilings[t.label] = t;
  const deg = Array.from({ length: t.n }, (_, c) => t.adjStart[c + 1] - t.adjStart[c]);
  const hist = {};
  deg.forEach((d) => (hist[d] = (hist[d] || 0) + 1));
  const nl = t.left.reduce((a, b) => a + b, 0), nr = t.right.reduce((a, b) => a + b, 0);
  let area = 0;
  for (const p of t.polys) area += Math.abs(P.Tilings._test.signedArea(p));
  console.log(`${t.label.padEnd(10)} n=${t.n} degrés=${JSON.stringify(hist)} gauche=${nl} droite=${nr} ` +
    `aire couverte=${(area / (W * H)).toFixed(4)} stats=${JSON.stringify(t.stats)} (${ms} ms)`);
  assert(t.stats.overlaps === 0, t.label + ' : segments partagés par plus de 2 cellules');
  assert(nl > 0 && nr > 0, t.label + ' : bords vides');
  const all = new Uint8Array(t.n).fill(1);
  assert(P.Percolation.percolatesBFS(t, all), t.label + ' : la configuration pleine ne percole pas');
  // symétrie de l'adjacence
  for (let c = 0; c < t.n; c++) for (let k = t.adjStart[c]; k < t.adjStart[c + 1]; k++) {
    const d = t.adjList[k]; let ok = false;
    for (let m = t.adjStart[d]; m < t.adjStart[d + 1]; m++) if (t.adjList[m] === c) ok = true;
    if (!ok) { assert(false, t.label + ' : adjacence non symétrique'); break; }
  }
}

// Seuils empiriques (Newman–Ziff) : moyenne de la densité au premier instant de percolation
for (const [label, t] of Object.entries(tilings)) {
  let s = 0, s2 = 0; const R = 300;
  for (let r = 0; r < R; r++) {
    const h = P.Percolation.generateHistory(t, { revert: 0, rand, extraAfter: 0 });
    const p = (h.jc + 1) / t.n; s += p; s2 += p * p;
  }
  const m = s / R, sd = Math.sqrt(s2 / R - m * m);
  console.log(`p_c empirique ${label.padEnd(10)} = ${m.toFixed(3)} ± ${sd.toFixed(3)} (écart-type entre essais)`);
}

// Validation de l'Union-Find incrémental (avec extinctions) contre un BFS indépendant
for (const label of ['carre_30', 'tri', 'penrose']) {
  const t = tilings[label];
  for (let r = 0; r < 5; r++) {
    const h = P.Percolation.generateHistory(t, { revert: 0.2, rand, extraAfter: 400 });
    const st = new Uint8Array(t.n);
    let firstBFS = -1;
    for (let j = 0; j < h.cells.length; j++) {
      st[h.cells[j]] = h.types[j];
      const b = P.Percolation.percolatesBFS(t, st) ? 1 : 0;
      if (b !== h.span[j]) { assert(false, `${label} : span incohérent à j=${j}`); break; }
      if (b && firstBFS < 0) firstBFS = j;
    }
    assert(firstBFS === h.jc, `${label} : j_c (${h.jc}) ≠ premier instant BFS (${firstBFS})`);
  }
}
console.log('Union-Find réversible validé contre BFS.');

// Chronométrie : t_c exact, état initial non percolant, conditions 2AFC
for (const w of P.WAVES) {
  const t = tilings[w.tiling.type === 'square' ? 'carre_' + w.tiling.cols : w.tiling.type];
  for (let r = 0; r < 20; r++) {
    const tc = C.TC_MIN_MS + rand() * (C.TC_MAX_MS - C.TC_MIN_MS);
    const plan = P.Percolation.planTrial(t, w, C, rand, tc);
    const h = plan.hist;
    assert(Math.abs(plan.timeOf(h.jc) - tc) < 1e-9, 'timeOf(jc) ≠ tc');
    assert(plan.firstIdx <= h.jc, 'événement critique dans l’état initial');
    assert(plan.firstIdx === 0 || plan.timeOf(plan.firstIdx - 1) <= 0, 'firstIdx : dernier événement initial après 0');
    assert(plan.timeOf(plan.firstIdx) > 0, 'firstIdx : premier événement animé à t ≤ 0');
    const init = P.Percolation.stateAt(h, plan.firstIdx);
    assert(!P.Percolation.percolatesBFS(t, init), 'état initial percolant');
    const lastT = plan.timeOf(h.cells.length - 1);
    assert(w.revert === 0 && h.active[h.cells.length - 1] === t.n || lastT >= C.TRIAL_MAX_MS, 'historique trop court');
    if (w.mode === '2afc') {
      const idxAt = (ms) => { let j = 0; while (j < h.cells.length && plan.timeOf(j) <= ms) j++; return j; };
      const before = P.Percolation.stateAt(h, idxAt(tc - C.STOP_OFFSET_MS));
      const after = P.Percolation.stateAt(h, idxAt(tc + C.STOP_OFFSET_MS));
      assert(!P.Percolation.percolatesBFS(t, before), '2AFC : état « avant » percolant');
      assert(P.Percolation.percolatesBFS(t, after), '2AFC : état « après » non percolant');
    }
  }
}
// densité initiale typique par vague
for (const w of P.WAVES.filter((w) => w.id > 0)) {
  const t = tilings[w.tiling.type === 'square' ? 'carre_' + w.tiling.cols : w.tiling.type];
  const t0 = Date.now(); let d0 = 0, dc = 0; const R = 8;
  for (let r = 0; r < R; r++) {
    const plan = P.Percolation.planTrial(t, w, C, rand, 3750);
    d0 += (plan.firstIdx ? plan.hist.active[plan.firstIdx - 1] : 0) / t.n;
    dc += plan.hist.active[plan.hist.jc] / t.n;
  }
  console.log(`vague ${w.id} (${w.key}) : densité initiale ≈ ${(d0 / R).toFixed(3)}, densité à t_c ≈ ${(dc / R).toFixed(3)}, ` +
    `génération ${((Date.now() - t0) / R).toFixed(1)} ms/essai, R = ${P.Percolation.planTrial(t, w, C, rand, 3750).evPerSec.toFixed(0)} évts/s`);
}
console.log(process.exitCode ? 'DES TESTS ONT ÉCHOUÉ' : 'Tous les tests du cœur passent.');
