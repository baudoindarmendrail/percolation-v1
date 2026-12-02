/* Test de apps-script/Code.gs avec des doublures de SpreadsheetApp/LockService/ContentService. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');

function makeSheet() {
  const cells = []; // cells[r][c], indices 0
  const get = (r, c) => (cells[r] && cells[r][c] !== undefined ? cells[r][c] : '');
  return {
    cells,
    getLastRow: () => cells.length,
    getLastColumn: () => cells.reduce((m, r) => Math.max(m, r ? r.length : 0), 0),
    setFrozenRows() {},
    getRange(row, col, nr, nc) {
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => get(row - 1 + i, col - 1 + j))),
        setValues(v) {
          if (v.length !== nr || v.some((l) => l.length !== nc)) throw new Error('dimensions incohérentes');
          v.forEach((l, i) => l.forEach((x, j) => { (cells[row - 1 + i] = cells[row - 1 + i] || [])[col - 1 + j] = x; }));
        }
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
let r = post({ version: '1', columns: ['a', 'b', 'formule'], rows: [[1, null, '=SUM(A1)'], [2, 'x', 'ok']] });
console.log('1er envoi :', r);
r = post({ version: '1', columns: ['b', 'a', 'c'], rows: [['y', 3, 'nouveau']] });
console.log('2e envoi (ordre différent + colonne nouvelle) :', r);
console.log('erreur attendue :', JSON.parse(ctx.doPost({}).body));
console.log(JSON.parse(ctx.doGet().body));
const s = sheets.Donnees.cells.map((l) => l.map((x) => (x instanceof Date ? '<date>' : x)));
console.table(s);
const ok = s[0].join() === 'a,b,formule,recu_le_serveur,c' && s[1][2] === "'=SUM(A1)" && s[3][0] === 3 && s[3][1] === 'y' && s[3][4] === 'nouveau' && s[3][2] === '';
console.log(ok ? 'Code.gs : OK' : 'Code.gs : ÉCHEC');
if (!ok) process.exitCode = 1;
