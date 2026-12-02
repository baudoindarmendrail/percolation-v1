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
 * Les colonnes sont créées automatiquement ; une colonne inconnue est ajoutée à droite de l'en-tête.
 */

const SHEET_NAME = 'Donnees';
const SERVER_COLUMN = 'recu_le_serveur';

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
    const now = new Date();
    const out = rows.map(function (r) {
      const line = new Array(header.length).fill('');
      for (let i = 0; i < columns.length; i++) line[index[i]] = clean(r[i]);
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

/** Permet de vérifier l'URL du déploiement dans un navigateur. */
function doGet() {
  return json({ status: 'ok', message: 'Web App opérationnelle : envoyez les données en POST.' });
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
