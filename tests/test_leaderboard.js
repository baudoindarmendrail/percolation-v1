/* Score de session (JS) et classement (apps-script/Code.gs) : le serveur recalcule le même score que le navigateur. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/158.0' }, configurable: true });
globalThis.screen = { width: 1366, height: 768 };
for (const f of ['config', 'rng', 'scoring', 'data']) require(path.join('..', 'js', f + '.js'));
const P = globalThis.Perco, C = P.CONFIG;
let fails = 0;
const check = (name, ok, info) => { console.log((ok ? 'OK    ' : 'ÉCHEC ') + name + (info !== undefined ? ' : ' + info : '')); if (!ok) fails++; };

// ---------- doublures Apps Script (comme test_apps_script.js)
function makeSheet() {
  const cells = [];
  const get = (r, c) => (cells[r] && cells[r][c] !== undefined ? cells[r][c] : '');
  return {
    cells, getLastRow: () => cells.length, getLastColumn: () => cells.reduce((m, r) => Math.max(m, r ? r.length : 0), 0), setFrozenRows() {},
    getRange(row, col, nr, nc) {
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => get(row - 1 + i, col - 1 + j))),
        setValues(v) { v.forEach((l, i) => l.forEach((x, j) => { (cells[row - 1 + i] = cells[row - 1 + i] || [])[col - 1 + j] = x; })); }
      };
    }
  };
}
const sheets = {};
const ctx = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = makeSheet()) }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => ({ body: s }) }) },
  Date
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
const post = (obj) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(obj) } }).body);
const get = (params) => JSON.parse(ctx.doGet({ parameter: params || {} }).body);

// ---------- constantes dupliquées : identiques côté navigateur et côté serveur
const gsConst = vm.runInContext('JSON.stringify({SCORE, TRIALS_PER_WAVE, BOARD_VERSION})', ctx);
check('constantes SCORE / TRIALS_PER_WAVE / version identiques dans js/config.js et Code.gs',
  gsConst === JSON.stringify({ SCORE: C.SCORE, TRIALS_PER_WAVE: C.TRIALS_PER_WAVE, BOARD_VERSION: C.VERSION }), gsConst);

// ---------- session synthétique : rt[k] = TR des 7×8 essais rt (null = anticipé, -1 = raté), afc = nombre de bonnes réponses sur 16
function fakeSession(id, pseudo, rts, good, opts) {
  opts = opts || {};
  const s = new P.Data.Session(C, { id, pseudo, tentative: opts.tentative || 1, group: opts.group || '#BE', age: 22 });
  s.seed = opts.seed || Math.floor(Math.random() * 4e9);
  let k = 0;
  for (let v = 1; v <= 7; v++) for (let e = 1; e <= C.TRIALS_PER_WAVE; e++, k++) {
    const r = rts[k % rts.length];
    s.addTrial({ vague: v, essai: e, mode: 'rt', statut: r === null ? 'anticipe' : r === -1 ? 'rate' : 'reussi', rt_ms: r === null ? -300 : r === -1 ? null : r, correct: null });
  }
  for (let v = 8; v <= 9; v++) for (let e = 1; e <= C.TRIALS_PER_WAVE; e++) {
    const ok = good-- > 0;
    s.addTrial({ vague: v, essai: e, mode: '2afc', statut: ok ? 'correct' : 'incorrect', rt_ms: null, correct: ok ? 1 : 0 });
  }
  if (opts.version) s.cfg = Object.assign({}, C, { VERSION: opts.version });
  s.complete = opts.complete !== false;
  s.score = P.Scoring.sessionScore(s.trials, C).score;
  return s;
}
const send = (s) => post(s.payload());

// ---------- 1. formule : exemples vérifiables à la main
const S = P.Scoring.sessionScore;
const mk = (rts, good) => S(fakeSession('X', '', rts, good).trials, C);
let r = mk([300], 16);
check('TR = 300 ms partout et 16/16 : score maximal 1000', r.score === 1000, r.score);
r = mk([2500], 16);
check('TR = 2500 ms partout, 16/16 : rapidité 0, exactitude 400', r.vitesse === 0 && r.exactitude === 400 && r.score === 400, JSON.stringify([r.vitesse, r.exactitude, r.score]));
r = mk([1400], 8);
check('TR = 1400 ms (moitié de la plage), 8/16 (hasard) : 300 + 0', r.vitesse === 300 && r.exactitude === 0 && r.score === 300, JSON.stringify([r.vitesse, r.exactitude, r.score]));
r = mk([null], 16);
check('56 appuis anticipés : score 0 (pénalité plafonnée par le plancher)', r.score === 0 && r.n_anticipes === 56, r.score);
r = mk([100], 16);
check('TR = 100 ms (< 150 ms : pas une réaction) : aucun point de rapidité', r.vitesse === 0 && r.n_reussis === 56, r.vitesse);
r = mk([1400, null, 1400, 1400], 16);   // 1 essai sur 4 anticipé : 14 anticipés
check('1 appui anticipé coûte 25 points + le gain de l\'essai : 14 anticipés, rapidité 225, pénalité 350',
  r.n_anticipes === 14 && r.vitesse === 225 && r.penalites === 350 && r.score === 275, JSON.stringify([r.n_anticipes, r.vitesse, r.penalites, r.score]));
// Anti-spam : appuyer au hasard ne rapporte rien, quelle que soit la stratégie
check('spammer Espace dès le début + répondre au hasard (8/16) : 0 point', mk([null], 8).score === 0);
check('ne jamais appuyer (56 ratés) et 16/16 : 400 points seulement', mk([-1], 16).score === 400);
// Un appui anticipé ne vaut jamais le coup : gain maximal d'un essai = 600/56 ≈ 10,7 < 25
check('gain maximal par essai (≈ 10,7) < pénalité (25)', C.SCORE.SPEED_MAX / (7 * C.TRIALS_PER_WAVE) < C.SCORE.EARLY_PENALTY);

// ---------- 2. colonnes ajoutées à la fin, aucune colonne existante déplacée
const cols = P.Data.COLUMNS;
check('colonnes pseudo, score_session, tentative en fin de liste', cols.slice(-3).join() === 'pseudo,score_session,tentative');
check('les 54 colonnes V2 précédentes sont conservées dans le même ordre', cols[0] === 'participant_id' && cols[cols.indexOf('frames_lentes') + 1] === 'pseudo' && cols.indexOf('penalite_ms') > 0);

// ---------- 3. classement
const A = fakeSession('USER_AAAAA', 'Alice', [700, 800, 900], 14, { seed: 11 });
const B = fakeSession('USER_BBBBB', '', [1200, 1500], 12, { seed: 22 });                 // pseudo vide → identifiant
const D = fakeSession('USER_DDDDD', '=HYPERLINK("http://x")', [900, null], 16, { seed: 33 });  // tentative de formule
const forged = fakeSession('USER_FFFFF', 'Tricheur', [null], 8, { seed: 44 }); forged.score = 999;   // score falsifié côté client
const partial = fakeSession('USER_PPPPP', 'Partiel', [300], 16, { seed: 55, complete: false });
const old = fakeSession('USER_OOOOO', 'Ancien', [300], 16, { seed: 66 });
for (const s of [A, B, D, forged, partial]) check('envoi ' + s.id, send(s).status === 'ok');
post(Object.assign(old.payload(), { rows: old.rows().map((l) => l.map((v, i) => (cols[i] === 'version' ? '1.0.0' : v))) }));

let g = get();
const names = g.top.map((e) => e.pseudo);
check('classement : seules les sessions complètes V2 (ni partielle, ni V1)', g.total === 4 && !names.includes('Partiel') && !names.includes('Ancien'), names.join());
check('pseudo vide remplacé par l\'identifiant anonyme', names.includes('USER_BBBBB'));
check('pseudo « =HYPERLINK… » neutralisé', !names.some((n) => /^[=+\-@]/.test(n)) && names.includes('HYPERLINKhttpx'), names.join());
const forgedEntry = g.top.find((e) => e.pseudo === 'Tricheur');
check('score falsifié ignoré : le serveur recalcule (0 et non 999)', forgedEntry && forgedEntry.score === 0, forgedEntry && forgedEntry.score);
const a = g.top.find((e) => e.pseudo === 'Alice');
check('score serveur = score navigateur (Alice)', a && a.score === S(A.trials, C).score && a.rt_median_ms === Math.round(S(A.trials, C).rt_median), a && JSON.stringify(a));
check('classement trié par score décroissant', g.top.every((e, i) => i === 0 || g.top[i - 1].score >= e.score) && g.top.every((e, i) => e.rang === i + 1));
const sheetHeader = sheets.Donnees.cells[0];
check('colonnes pseudo / score_session / tentative créées automatiquement', ['pseudo', 'score_session', 'tentative'].every((c) => sheetHeader.includes(c)));

// ---------- 4. rejouer : même identifiant, tentative 2, meilleur score par joueur, position
const A2 = fakeSession('USER_AAAAA', 'Alice', [500, 600], 16, { seed: 77, tentative: 2 });
send(A2);
g = get({ pid: 'USER_AAAAA', sid: String(A2.seed) });
check('une seule ligne par joueur (meilleure partie), 2 parties comptées', g.top.filter((e) => e.pseudo === 'Alice').length === 1 && g.top.find((e) => e.pseudo === 'Alice').parties === 2);
check('nouveau record détecté, tentative 2', g.moi && g.moi.record === true && g.moi.tentative === 2 && g.moi.meilleur_precedent === a.score, JSON.stringify(g.moi));
check('position = 1 + nombre d\'autres joueurs au meilleur score supérieur', g.moi && g.moi.rang === 1 + g.top.filter((e) => e.pseudo !== 'Alice' && e.score > g.moi.score).length, g.moi && g.moi.rang + '/' + g.moi.total);
check('l\'entrée du joueur est marquée « moi »', g.top.find((e) => e.pseudo === 'Alice').moi === true);
const A3 = fakeSession('USER_AAAAA', 'Alice', [2000], 8, { seed: 88, tentative: 3 });
send(A3);
g = get({ pid: 'USER_AAAAA', sid: String(A3.seed) });
check('une moins bonne partie n\'est pas un record, le meilleur score reste', g.moi.record === false && g.top.find((e) => e.pseudo === 'Alice').score === S(A2.trials, C).score);

// ---------- 5. Top 15
for (let i = 0; i < 20; i++) send(fakeSession('USER_X' + String(i).padStart(4, '0'), 'J' + i, [800 + 40 * i], 12 + (i % 5), { seed: 1000 + i }));
g = get();
check('Top 15 : 15 entrées, 24 joueurs classés', g.top.length === 15 && g.total === 24, g.top.length + '/' + g.total);

// ---------- 6. feuille vide / sans données
sheets.Donnees = undefined;
check('feuille absente : classement vide sans erreur', get().status === 'ok' && get().top.length === 0);

console.log(fails ? '\n' + fails + ' échec(s)' : '\nClassement et score : OK');
process.exitCode = fails ? 1 : 0;
