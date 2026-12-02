/* Tests du codage des essais (statuts) et de edgeComponents. Usage : node tests/test_scoring.js */
'use strict';
const path = require('path');
for (const f of ['config', 'rng', 'tilings', 'percolation', 'scoring']) require(path.join(__dirname, '..', 'js', f + '.js'));
const P = globalThis.Perco, S = P.Scoring, C = P.CONFIG;
let fails = 0;
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.error('ÉCHEC :', msg, '→', JSON.stringify(a), 'attendu', JSON.stringify(b)); } };

const base = { reason: 'reponse', T0: 1000, tc: 3000, tcFrame: 4010, reversible: false, percAtResp: 1 };
eq(S.classifyRt({ ...base, respT: 4710 }), { statut: 'reussi', rt: 700, rtPrevu: 710 }, 'appui 700 ms après l’image critique');
eq(S.classifyRt({ ...base, respT: 4010 }).statut, 'reussi', 'appui exactement à l’image critique');
eq(S.classifyRt({ ...base, respT: 3900 }), { statut: 'anticipe', rt: -110, rtPrevu: -100 }, 'appui 110 ms avant l’image critique');
eq(S.classifyRt({ ...base, tcFrame: null, respT: 3500 }), { statut: 'anticipe', rt: -500, rtPrevu: -500 }, 'appui sans image critique dessinée');
eq(S.classifyRt({ ...base, reason: 'timeout', respT: null }).statut, 'rate', 'timeout');
eq(S.classifyRt({ ...base, reason: 'interrompu', respT: null }).statut, 'interrompu', 'interrompu');
// vagues réversibles
eq(S.classifyRt({ ...base, respT: 4550, reversible: true, percAtResp: 0 }), { statut: 'reussi_apres_rupture', rt: 540, rtPrevu: 550 }, 'réversible, chemin rompu');
eq(S.classifyRt({ ...base, respT: 4550, reversible: true, percAtResp: 1 }).statut, 'reussi', 'réversible, chemin présent');
eq(S.classifyRt({ ...base, respT: 4550, reversible: false, percAtResp: 0 }).statut, 'reussi', 'monotone : jamais « après rupture »');
eq(S.classifyRt({ ...base, respT: 3000, reversible: true, percAtResp: 0 }).statut, 'anticipe', 'réversible, appui avant t_c = anticipe');
eq([S.isDetected('reussi'), S.isDetected('reussi_apres_rupture'), S.isDetected('anticipe'), S.isDetected('rate')], [true, true, false, false], 'isDetected');
eq(S.classify2afc('OUI', 1), { correct: 1, statut: 'correct' }, '2AFC hit');
eq(S.classify2afc('NON', 1), { correct: 0, statut: 'incorrect' }, '2AFC miss');
eq(S.classify2afc('NON', 0).correct, 1, '2AFC rejet correct');
eq(S.classify2afc('OUI', 0).correct, 0, '2AFC fausse alarme');

// edgeComponents sur une grille carrée 4 × 3 (exemple minimal à la main)
const t = P.Tilings.create({ type: 'square', cols: 4 }, 4 * (1 / 3), 1, 0.4);   // côté 1/3 : 4 colonnes × 3 lignes
eq([t.n, t.left.reduce((a, b) => a + b, 0), t.right.reduce((a, b) => a + b, 0)], [12, 3, 3], 'grille 4×3');
const idx = (r, c) => r * 4 + c;
const st = new Uint8Array(12);
[[0, 0], [0, 1], [1, 1],      // bloc gauche : 3 cellules, touche le bord gauche
 [2, 3],                       // cellule isolée au bord droit : taille 1
 [0, 3], [1, 3]].forEach(([r, c]) => { st[idx(r, c)] = 1; });  // bloc droit de 3 cellules (0,3),(1,3) + (2,3) → 3 cellules
let m = P.Percolation.edgeComponents(t, st, 3);
eq([m[idx(0, 0)], m[idx(0, 1)], m[idx(1, 1)], m[idx(0, 3)], m[idx(1, 3)], m[idx(2, 3)]], [1, 1, 1, 1, 1, 1], 'blocs ≥ 3 reliés à un bord colorés');
m = P.Percolation.edgeComponents(t, st, 4);
eq(Array.from(m).reduce((a, b) => a + b, 0), 0, 'aucun bloc ≥ 4');
st[idx(2, 0)] = 1;   // cellule isolée du bord gauche, taille 1 < 3
m = P.Percolation.edgeComponents(t, st, 3);
eq(m[idx(2, 0)], 0, 'cellule isolée au bord gauche (taille 1 < 3) reste blanche');
st[idx(1, 2)] = 1;  // pont (1,1)-(1,2)-(1,3) : relie le bloc gauche au bloc droit
st[idx(2, 2)] = 1;
eq(P.Percolation.percolatesBFS(t, st), true, 'pont : percolation');
m = P.Percolation.edgeComponents(t, st, 3);
eq([m[idx(0, 0)], m[idx(1, 2)], m[idx(2, 3)], m[idx(2, 2)]], [1, 1, 1, 1], 'après le pont, tout est un seul bloc vert (2,2 est voisin de 1,2 et 2,3)');

// À l'instant critique, la composante qui percole est toujours colorée (pavages réels)
const rand = P.RNG.mulberry32(99);
const til = P.Tilings.create({ type: 'square', cols: 15 }, C.ASPECT, 1, C.KEEP_AREA_FRACTION);
let ok = true;
for (let r = 0; r < 200; r++) {
  const h = P.Percolation.generateHistory(til, { revert: 0, rand, extraAfter: 0 });
  const s = P.Percolation.stateAt(h, h.jc + 1), path = P.Percolation.spanningPath(til, s), mk = P.Percolation.edgeComponents(til, s, C.GREEN_MIN_SIZE);
  if (!path.every((c) => mk[c])) ok = false;
  const s0 = P.Percolation.stateAt(h, h.jc);
  if (P.Percolation.percolatesBFS(til, s0)) ok = false;
}
eq(ok, true, 'chemin entièrement dans le vert à t_c, et pas de percolation à j_c − 1 (200 tirages)');
eq([C.VERSION, C.TRIAL_MAX_MS, C.TC_MIN_MS, C.TC_MAX_MS, C.STOP_OFFSET_MS, C.POST_STOP_MS, C.MASK_GRAIN_CSS_PX, C.PENALTY_MS], ['2.0.0', 8000, 2500, 4000, 500, 120, 30, 1500], 'paramètres V2');
eq(C.TRIAL_MAX_MS - C.TC_MAX_MS >= 4000, true, 'au moins 4 s de lecture après t_c');
console.log(fails ? fails + ' ÉCHEC(S)' : 'Tests de codage et de coloration : OK');
process.exitCode = fails ? 1 : 0;
