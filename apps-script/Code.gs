/**
 * Réception des données de l'expérience « Voir un chemin » dans une feuille Google Sheets.
 *
 * Installation : Google Sheet → Extensions → Apps Script → coller ce fichier → Enregistrer →
 * Déployer → Nouveau déploiement → type « Application Web » ;
 *   Exécuter en tant que : Moi ; Qui a accès : Tout le monde.
 * Copier l'URL se terminant par /exec dans js/config.js (APPS_SCRIPT_URL).
 * Après toute modification de ce code : Gérer les déploiements → Modifier → Version : Nouvelle version.
 *
 * Corps attendu (envoyé en text/plain) : { version, columns: [noms], rows: [[valeurs], ...] }
 * Les colonnes sont créées automatiquement ; une colonne inconnue est ajoutée à droite de l'en-tête
 * (c'est ainsi que « pseudo », « score_session » et « tentative » apparaissent sans toucher à la feuille existante).
 *
 * Classement : une requête GET sur l'URL /exec renvoie le Top 15 en JSON (sessions complètes uniquement).
 *   Paramètres facultatifs : pid (participant_id) et sid (graine_session) → ajoute « moi » (position de cette partie).
 * Le score est RECALCULÉ ici à partir des essais enregistrés : la colonne score_session envoyée par le navigateur
 * n'est qu'informative, un score falsifié n'entre donc pas dans le classement.
 * IMPORTANT : après toute modification de ce fichier, publier une NOUVELLE VERSION du déploiement.
 */

const SHEET_NAME = 'Donnees';
const SERVER_COLUMN = 'recu_le_serveur';

// --- Classement : mêmes constantes que CONFIG.SCORE / TRIALS_PER_WAVE dans js/config.js (à modifier aux deux endroits) ---
const SCORE = { SPEED_MAX: 600, ACC_MAX: 400, RT_BEST_MS: 300, RT_REF_MS: 2500, MIN_HUMAN_RT_MS: 150, EARLY_PENALTY: 25 };
const TRIALS_PER_WAVE = 8;
const BOARD_VERSION = '2.0.0';     // seules les sessions de cette version sont classées (barèmes comparables)
const TOP_N = 15;

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);                                  // écritures concurrentes de plusieurs participants
    if (!e || !e.postData || !e.postData.contents) throw new Error('corps de requête vide');
    const payload = JSON.parse(e.postData.contents);
    const columns = payload.columns, rows = payload.rows;
    if (!Array.isArray(columns) || !Array.isArray(rows)) throw new Error('format invalide : columns et rows attendus');

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);

    // En-tête : création, ou extension avec les colonnes nouvelles
    const wanted = columns.concat([SERVER_COLUMN]);
    let header = [];
    if (sheet.getLastRow() > 0 && sheet.getLastColumn() > 0) {
      header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    }
    const missing = wanted.filter(function (c) { return header.indexOf(c) < 0; });
    if (missing.length) {
      sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]);
      header = header.concat(missing);
      sheet.setFrozenRows(1);
    }

    const index = wanted.map(function (c) { return header.indexOf(c); });
    const pseudoCol = header.indexOf('pseudo');
    const now = new Date();
    const out = rows.map(function (r) {
      const line = new Array(header.length).fill('');
      for (let i = 0; i < columns.length; i++) line[index[i]] = clean(r[i]);
      if (pseudoCol >= 0) line[pseudoCol] = cleanPseudo(line[pseudoCol]);
      line[index[columns.length]] = now;
      return line;
    });
    if (out.length) sheet.getRange(sheet.getLastRow() + 1, 1, out.length, header.length).setValues(out);
    return json({ status: 'ok', rows: out.length });
  } catch (err) {
    return json({ status: 'error', message: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

/** GET : Top 15 du classement (et, avec pid + sid, la position de la partie qui vient de se terminer). */
function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const res = leaderboard(p.pid ? String(p.pid) : '', p.sid ? String(p.sid) : '');
    res.status = 'ok';
    res.message = 'Web App opérationnelle : données en POST, classement en GET.';
    return json(res);
  } catch (err) {
    return json({ status: 'error', message: String(err && err.message ? err.message : err) });
  }
}

/** Pseudo : lettres, chiffres, espace et . _ - ' ! (16 caractères au plus), sans début « = + - @ ». */
function cleanPseudo(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/^'/, '')
    .replace(/[^\p{L}\p{N} ._'!-]/gu, '').replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+/u, '').trim().slice(0, 16).trim();
}

/** Même formule que Perco.Scoring.sessionScore (js/scoring.js). */
function sessionScore(trials) {
  const nRt = 7 * TRIALS_PER_WAVE, nAfc = 2 * TRIALS_PER_WAVE;
  let speedSum = 0, early = 0, good = 0;
  const rts = [];
  trials.forEach(function (t) {
    if (t.mode === 'rt') {
      if (t.statut === 'anticipe') early++;
      else if (t.statut === 'reussi') {
        rts.push(t.rt);
        if (t.rt >= SCORE.MIN_HUMAN_RT_MS) {
          speedSum += Math.min(1, Math.max(0, (SCORE.RT_REF_MS - t.rt) / (SCORE.RT_REF_MS - SCORE.RT_BEST_MS)));
        }
      }
    } else if (t.mode === '2afc' && Number(t.correct) === 1) good++;
  });
  const total = SCORE.SPEED_MAX * speedSum / nRt + SCORE.ACC_MAX * Math.max(0, 2 * good / nAfc - 1) - SCORE.EARLY_PENALTY * early;
  rts.sort(function (a, b) { return a - b; });
  return {
    score: Math.round(Math.min(SCORE.SPEED_MAX + SCORE.ACC_MAX, Math.max(0, total))),
    rtMedian: rts.length ? rts[rts.length >> 1] : null
  };
}

/** Lit la feuille, regroupe les essais par session (participant_id + graine_session) et classe les meilleurs scores. */
function leaderboard(pid, sid) {
  const empty = { top: [], total: 0, moi: null };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return empty;
  const values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
  const col = {};
  values[0].forEach(function (h, i) { col[String(h)] = i; });
  const absent = ['participant_id', 'graine_session', 'complet', 'vague', 'mode', 'statut', 'rt_ms', 'correct', 'version']
    .filter(function (c) { return col[c] === undefined; });
  if (absent.length) return { top: [], total: 0, moi: null, note: 'colonnes absentes de la feuille : ' + absent.join(', ') };
  const val = function (row, c) { return col[c] === undefined ? '' : row[col[c]]; };

  const sessions = {};
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    if (Number(val(row, 'vague')) < 1 || String(val(row, 'version')) !== BOARD_VERSION) continue;
    const key = String(val(row, 'participant_id')) + '|' + String(val(row, 'graine_session'));
    const s = sessions[key] || (sessions[key] = {
      pid: String(val(row, 'participant_id')), sid: String(val(row, 'graine_session')), complete: true, trials: [],
      pseudo: cleanPseudo(val(row, 'pseudo')) || String(val(row, 'participant_id')),
      groupe: String(val(row, 'code_groupe') || ''), tentative: Number(val(row, 'tentative')) || 1
    });
    if (Number(val(row, 'complet')) !== 1) s.complete = false;
    s.trials.push({ mode: String(val(row, 'mode')), statut: String(val(row, 'statut')), rt: Number(val(row, 'rt_ms')), correct: val(row, 'correct') });
  }

  // sessions complètes et entières (9 vagues × TRIALS_PER_WAVE essais), score recalculé ici
  const done = [];
  Object.keys(sessions).forEach(function (k) {
    const s = sessions[k];
    if (!s.complete || s.trials.length !== 9 * TRIALS_PER_WAVE) return;
    const sc = sessionScore(s.trials);
    s.score = sc.score;
    s.rtMedian = sc.rtMedian;
    done.push(s);
  });

  // meilleure partie de chaque participant (égalité : meilleur temps de réaction médian)
  const better = function (a, b) { return a.score !== b.score ? a.score > b.score : (a.rtMedian || 1e9) < (b.rtMedian || 1e9); };
  const best = {}, count = {};
  done.forEach(function (s) {
    count[s.pid] = (count[s.pid] || 0) + 1;
    if (!best[s.pid] || better(s, best[s.pid])) best[s.pid] = s;
  });
  const ranked = Object.keys(best).map(function (k) { return best[k]; }).sort(function (a, b) { return better(a, b) ? -1 : better(b, a) ? 1 : 0; });
  const top = ranked.slice(0, TOP_N).map(function (s, i) {
    return {
      rang: i + 1, pseudo: s.pseudo, groupe: s.groupe, score: s.score,
      rt_median_ms: s.rtMedian === null ? null : Math.round(s.rtMedian), tentative: s.tentative, parties: count[s.pid], moi: !!pid && s.pid === pid
    };
  });

  // position de la partie « sid » du joueur « pid » parmi les meilleurs scores des autres joueurs
  let moi = null;
  if (pid && sid) {
    const mine = done.filter(function (s) { return s.pid === pid && s.sid === sid; })[0];
    if (mine) {
      const others = ranked.filter(function (s) { return s.pid !== pid; });
      const previous = done.filter(function (s) { return s.pid === pid && s.sid !== sid; });
      moi = {
        score: mine.score, rt_median_ms: mine.rtMedian === null ? null : Math.round(mine.rtMedian), tentative: mine.tentative,
        rang: 1 + others.filter(function (s) { return s.score > mine.score; }).length,
        total: others.length + 1,
        record: previous.every(function (s) { return mine.score > s.score; }),
        meilleur_precedent: previous.length ? Math.max.apply(null, previous.map(function (s) { return s.score; })) : null
      };
    }
  }
  return { top: top, total: ranked.length, moi: moi };
}

/** Valeurs vides pour null ; neutralise les chaînes interprétables comme formules. */
function clean(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
