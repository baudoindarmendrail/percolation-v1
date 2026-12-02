/* Point d'entrée. */
(function (root) {
  'use strict';
  const P = root.Perco;
  function boot() {
    P.Experiment.start().catch((err) => P.Experiment.fatal(err));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
