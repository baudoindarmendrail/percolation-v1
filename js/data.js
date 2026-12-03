/*
 * Session, enregistrement des essais, export CSV et envoi vers Google Apps Script.
 *
 * Format d'envoi (compact, < 64 Ko pour navigator.sendBeacon) :
 *   { version, columns: [...noms], rows: [[...valeurs], ...] }
 * Le corps est envoyé en text/plain : une requête POST « simple » au sens CORS, sans requête préliminaire
 * OPTIONS (qu'Apps Script ne sait pas traiter). Apps Script lit e.postData.contents et fait JSON.parse.
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  const COLUMNS = [
    // participant (répété sur chaque ligne)
    'participant_id', 'code_groupe', 'age', 'resolution_ecran', 'dpr', 'navigateur', 'systeme', 'user_agent',
    'session_debut_iso', 'graine_session', 'version', 'complet',
    // essai
    'vague', 'nom_vague', 'ordre_vague', 'essai', 'essai_global', 'graine_essai', 'pavage', 'n_cellules',
    'inversion', 'reversible', 'mode', 'fenetre', 'plein_ecran',
    // chronométrie (ms ; *_ms relatifs au début de l'animation, *_epoch_ms absolus)
    't_debut_epoch_ms', 't_c_prevu_ms', 't_c_affiche_ms', 't_c_epoch_ms', 't_rep_ms', 't_rep_epoch_ms',
    'rt_ms', 'rt_prevu_ms', 'statut', 'penalite_ms',
    // vagues 8-9
    'condition_2afc', 't_stop_prevu_ms', 't_stop_effectif_ms', 'duree_post_ms', 'percole_a_l_arret',
    'reponse_2afc', 'correct', 'rt_2afc_ms',
    // état du stimulus
    'densite_initiale', 'densite_tc', 'densite_reponse', 'n_evenements_tc', 'percole_a_la_reponse',
    'modalite_reponse', 'duree_frame_ms', 'frames_lentes',
    // classement (ajoutées en fin de ligne : les colonnes ci-dessus sont inchangées)
    'pseudo', 'score_session', 'tentative'
  ];

  function parseBrowser(ua) {
    const tests = [
      ['Edge', /Edg(?:e|A|iOS)?\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Samsung', /SamsungBrowser\/(\d+)/],
      ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]
    ];
    for (const [name, re] of tests) {
      const m = ua.match(re);
      if (m) return name + ' ' + m[1];
    }
    return 'Inconnu';
  }

  function parseOS(ua) {
    if (/Windows/.test(ua)) return 'Windows';
    if (/Android/.test(ua)) return 'Android';
    if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
    if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
    if (/CrOS/.test(ua)) return 'ChromeOS';
    if (/Linux/.test(ua)) return 'Linux';
    return 'Inconnu';
  }

  /** Code groupe : sans accents ni espaces, en majuscules, préfixé par « # ». */
  function cleanGroup(s) {
    const t = String(s || '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9#_-]/g, '')
      .replace(/^#+/, '').slice(0, 20);
    return t ? '#' + t : '';
  }

  /** Pseudo : lettres, chiffres, espace et . _ - ' ! ; 16 caractères au plus ; jamais de début « = + - @ » (formules de tableur). */
  function cleanPseudo(s, max) {
    return String(s || '')
      .normalize('NFC').replace(/[^\p{L}\p{N} ._'!-]/gu, '').replace(/\s+/g, ' ')
      .replace(/^[^\p{L}\p{N}]+/u, '').trim().slice(0, max || 16).trim();
  }

  const TIME_ORIGIN = (typeof performance !== 'undefined' && performance.timeOrigin) || (Date.now() - performance.now());
  const r1 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10) / 10);
  const r4 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
  const epoch = (t) => (t === null || t === undefined ? null : r1(TIME_ORIGIN + t));

  class Session {
    constructor(cfg, profile) {
      this.cfg = cfg;
      const pr = profile || {};
      this.id = pr.id || P.RNG.participantId();
      this.pseudo = pr.pseudo || '';          // saisi par le joueur (peut être vide)
      this.tentative = pr.tentative || 1;     // n° de la partie pour cet identifiant (1 = première)
      this.score = null;                      // score de session, calculé à la fin
      this.seed = P.RNG.cryptoUint32();
      this.rand = P.RNG.mulberry32(this.seed);
      this.startIso = new Date().toISOString();
      this.age = pr.age === undefined ? null : pr.age;
      this.group = pr.group || '';
      const ua = navigator.userAgent;
      this.env = {
        resolution_ecran: `${screen.width}x${screen.height}`,
        dpr: r1(window.devicePixelRatio || 1),
        navigateur: parseBrowser(ua),
        systeme: parseOS(ua),
        user_agent: ua
      };
      this.trials = [];
      this.counter = 0;
      this.uploaded = false;
      this.complete = false;
    }

    /** Nom affiché dans le classement : le pseudo, à défaut l'identifiant anonyme. */
    displayName() { return this.pseudo || this.id; }

    addTrial(row) {
      this.trials.push(Object.assign({
        participant_id: this.id, code_groupe: this.group, age: this.age,
        session_debut_iso: this.startIso, graine_session: this.seed, version: this.cfg.VERSION
      }, this.env, row));
      this.backup();
    }

    rows() {
      const complete = this.complete ? 1 : 0;
      const extra = { complet: complete, pseudo: this.displayName(), score_session: this.complete ? this.score : null, tentative: this.tentative };
      return this.trials.map((t) => COLUMNS.map((c) => (c in extra ? extra[c] : t[c] === undefined ? null : t[c])));
    }

    payload() {
      return { version: this.cfg.VERSION, columns: COLUMNS, rows: this.rows() };
    }

    toCSV() {
      const esc = (v) => {
        if (v === null || v === undefined) return '';
        const s = String(v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const lines = [COLUMNS.join(',')];
      for (const r of this.rows()) lines.push(r.map(esc).join(','));
      return lines.join('\r\n');
    }

    /** Copie de secours dans le navigateur (perdue si le stockage est bloqué : sans conséquence). */
    backup() {
      try { localStorage.setItem('percolation_' + this.id, JSON.stringify(this.payload())); } catch (e) { /* stockage indisponible */ }
    }
  }

  /** Envoi POST ; rejette si le réseau, le délai ou la réponse d'Apps Script signalent un échec. */
  async function upload(url, payload, timeoutMs) {
    if (!url) throw new Error('adresse du Google Apps Script non configurée (js/config.js)');
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        redirect: 'follow',
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      let js;
      try { js = JSON.parse(text); } catch (e) { throw new Error('réponse inattendue du serveur'); }
      if (!js || js.status !== 'ok') throw new Error((js && js.message) || 'erreur côté Apps Script');
      return js;
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('délai d’attente dépassé');
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Classement : GET sur l'URL /exec (paramètres facultatifs pid, sid = graine_session pour obtenir sa position). */
  async function fetchLeaderboard(url, params, timeoutMs) {
    if (!url) throw new Error('adresse du Google Apps Script non configurée');
    const q = new URLSearchParams(Object.assign({}, params || {}, { _: Date.now() }));
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + q.toString(), { redirect: 'follow', signal: ctrl ? ctrl.signal : undefined });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const js = JSON.parse(await res.text());
      if (!js || js.status !== 'ok' || !Array.isArray(js.top)) throw new Error('classement indisponible (déploiement Apps Script à mettre à jour ?)');
      return js;
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('délai d’attente dépassé');
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Envoi « au mieux » lors de la fermeture de la page (réponse ignorée). */
  function beacon(url, payload) {
    if (!url || !navigator.sendBeacon) return false;
    try {
      return navigator.sendBeacon(url, new Blob([JSON.stringify(payload)], { type: 'text/plain;charset=UTF-8' }));
    } catch (e) {
      return false;
    }
  }

  function downloadCSV(session) {
    const blob = new Blob(['﻿' + session.toCSV()], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `percolation_${session.id}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  P.Data = { COLUMNS, Session, upload, fetchLeaderboard, beacon, downloadCSV, cleanGroup, cleanPseudo, parseBrowser, r1, r4, epoch };
})(typeof window !== 'undefined' ? window : globalThis);
