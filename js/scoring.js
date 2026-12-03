/*
 * Codage des essais (fonctions pures, testées sous Node : tests/test_scoring.js).
 *
 * Statuts des essais de réaction (vagues 1-7) :
 *   reussi               appui à partir de l'image où l'événement critique est dessiné, chemin présent au moment de l'appui
 *   reussi_apres_rupture idem, mais vague réversible et chemin temporairement rompu (extinction) au moment de l'appui
 *   anticipe             appui avant l'image où l'événement critique est dessiné
 *   rate                 aucun appui avant TRIAL_MAX_MS
 *   interrompu           onglet masqué pendant l'essai
 * Statuts des essais 2AFC (vagues 8-9) : correct / incorrect.
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  /**
   * @param {object} o
   *   reason      'reponse' | 'timeout' | 'interrompu'
   *   respT, T0   instant de l'appui et début de l'animation (performance.now(), ms)
   *   tcFrame     instant de l'image où l'événement critique apparaît (null si jamais dessiné)
   *   tc          t_c prévu relatif à T0 (ms)
   *   reversible  vague réversible ?
   *   percAtResp  1 si un chemin gauche-droite était présent à l'écran lors de l'appui, sinon 0
   * @returns {{statut: string, rt: (number|null), rtPrevu: (number|null)}}
   */
  function classifyRt(o) {
    if (o.reason === 'interrompu') return { statut: 'interrompu', rt: null, rtPrevu: null };
    if (o.reason === 'timeout') return { statut: 'rate', rt: null, rtPrevu: null };
    const rtPrevu = o.respT - o.T0 - o.tc;
    if (o.tcFrame !== null && o.respT >= o.tcFrame) {
      const broken = !!o.reversible && o.percAtResp === 0;
      return { statut: broken ? 'reussi_apres_rupture' : 'reussi', rt: o.respT - o.tcFrame, rtPrevu };
    }
    return { statut: 'anticipe', rt: o.tcFrame !== null ? o.respT - o.tcFrame : rtPrevu, rtPrevu };
  }

  /** Essai 2AFC : reponse 'OUI' | 'NON', percArret = 1 si un chemin reliait les bords à l'arrêt. */
  function classify2afc(reponse, percArret) {
    const correct = (reponse === 'OUI') === (percArret === 1) ? 1 : 0;
    return { correct, statut: correct ? 'correct' : 'incorrect' };
  }

  /** Vrai pour un appui consécutif à l'apparition du chemin (avec ou sans rupture ultérieure). */
  const isDetected = (statut) => statut === 'reussi' || statut === 'reussi_apres_rupture';

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  /**
   * Score de session sur 1000 (formule détaillée dans js/config.js, constantes SCORE).
   * @param trials lignes d'essais de la session (champs vague, mode, statut, rt_ms, correct) ; l'entraînement (vague 0) est ignoré
   * @param cfg    configuration (SCORE, TRIALS_PER_WAVE)
   */
  function sessionScore(trials, cfg) {
    const S = cfg.SCORE, nRt = 7 * cfg.TRIALS_PER_WAVE, nAfc = 2 * cfg.TRIALS_PER_WAVE;
    const test = trials.filter((t) => t.vague > 0);
    let speedSum = 0, early = 0, found = 0, good = 0;
    const rts = [];
    for (const t of test) {
      if (t.mode === 'rt') {
        if (t.statut === 'anticipe') early++;
        else if (t.statut === 'reussi') {
          found++;
          rts.push(t.rt_ms);
          if (t.rt_ms >= S.MIN_HUMAN_RT_MS) speedSum += clamp((S.RT_REF_MS - t.rt_ms) / (S.RT_REF_MS - S.RT_BEST_MS), 0, 1);
        }
      } else if (t.mode === '2afc' && t.correct === 1) good++;
    }
    const speed = S.SPEED_MAX * speedSum / nRt;
    const accuracy = S.ACC_MAX * Math.max(0, 2 * good / nAfc - 1);
    const penalty = S.EARLY_PENALTY * early;
    rts.sort((a, b) => a - b);
    return {
      score: Math.round(clamp(speed + accuracy - penalty, 0, S.SPEED_MAX + S.ACC_MAX)),
      vitesse: Math.round(speed), exactitude: Math.round(accuracy), penalites: Math.round(penalty),
      n_anticipes: early, n_reussis: found, n_rt: nRt, n_correct: good, n_afc: nAfc,
      rt_median: rts.length ? rts[rts.length >> 1] : null
    };
  }

  P.Scoring = { classifyRt, classify2afc, isDetected, sessionScore };
})(typeof window !== 'undefined' ? window : globalThis);
