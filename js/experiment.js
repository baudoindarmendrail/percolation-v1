/*
 * Déroulé de l'expérience : accueil, tutoriel, 9 vagues en ordre aléatoire, envoi des données.
 * Le flux est écrit séquentiellement avec async/await ; chaque essai est une boucle requestAnimationFrame
 * dont les instants (rAF, événements clavier) sont tous sur l'horloge performance.now().
 */
(function (root) {
  'use strict';
  const P = root.Perco;
  const C = P.CONFIG;
  const { Percolation: Perc, RNG, Data, Render } = P;

  let renderer, session, stage, overlay, panel, toastEl, alertEl;
  const tilingCache = new Map();

  // ================================================================ utilitaires

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
  const isTyping = (t) => !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtS = (ms) => (ms / 1000).toFixed(2).replace('.', ',') + ' s';
  const { r1, r4 } = Data;

  /** Horodatage d'un événement sur l'horloge performance.now() (event.timeStamp haute résolution si disponible). */
  function evTime(e) {
    const now = performance.now(), ts = e.timeStamp;
    return ts > 0 && Math.abs(now - ts) < 2000 ? ts : now;
  }

  const Keys = {
    listeners: new Set(),
    init() {
      window.addEventListener('keydown', (e) => {
        if (isTyping(e.target)) return;
        if (['Space', 'KeyF', 'KeyJ', 'KeyR'].includes(e.code)) e.preventDefault();
        if (e.repeat) return;
        const ev = { code: e.code, t: evTime(e), source: 'clavier' };
        for (const fn of Array.from(this.listeners)) fn(ev);
      }, true);
      // Espace active les boutons au relâchement : on l'empêche hors des champs de saisie.
      window.addEventListener('keyup', (e) => { if (!isTyping(e.target) && e.code === 'Space') e.preventDefault(); }, true);
    },
    on(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },
    /** Attend une touche de `codes` ou un clic sur un bouton { el, code } ; ignore ce qui précède minDelay ms. */
    wait(codes, buttons, minDelay) {
      buttons = buttons || [];
      minDelay = minDelay || 0;
      return new Promise((resolve) => {
        const t0 = performance.now();
        const cleanups = [];
        const done = (ev) => {
          if (ev.t - t0 < minDelay) return;
          cleanups.forEach((f) => f());
          resolve(ev);
        };
        cleanups.push(this.on((ev) => { if (codes.includes(ev.code)) done(ev); }));
        for (const b of buttons) {
          if (!b.el) continue;
          const h = (e) => {
            e.preventDefault();
            if (e.currentTarget.blur) e.currentTarget.blur();
            done({ code: b.code, t: evTime(e), source: e.pointerType === 'touch' ? 'tactile' : 'souris' });
          };
          b.el.addEventListener('click', h);
          cleanups.push(() => b.el.removeEventListener('click', h));
        }
      });
    }
  };

  function showPanel(html, cls) {
    document.body.classList.remove('running');
    panel.className = 'panel' + (cls ? ' ' + cls : '');
    panel.innerHTML = html;
    overlay.classList.remove('hidden');
    overlay.scrollTop = 0;
    return panel;
  }
  function hidePanel() {
    overlay.classList.add('hidden');
    panel.innerHTML = '';
  }
  function toast(html, cls) {
    toastEl.className = 'toast' + (cls ? ' ' + cls : '');
    toastEl.innerHTML = html;
  }
  function hideToast() {
    toastEl.className = 'toast hidden';
    toastEl.innerHTML = '';
  }
  const $ = (sel) => panel.querySelector(sel);

  // ---------------------------------------------------------------- plein écran

  const fsSupported = () => !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
  const isFS = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

  /** À appeler pendant (ou juste après) un geste de l'utilisateur. */
  async function enterFS() {
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    } catch (e) { /* refusé par le navigateur : on continue en fenêtre */ }
    await sleep(300);                     // laisse la fenêtre se redimensionner
    renderer.layout();
    renderer.fillScreen(C.COLORS.background);
    return isFS();
  }
  function exitFS() {
    try {
      if (!isFS()) return;
      if (document.exitFullscreen) document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (e) { /* sans importance */ }
  }

  /** Avant chaque essai : retour en plein écran si nécessaire, mise à jour des dimensions. */
  async function guardDisplay() {
    if (session.wantFS && fsSupported() && !isFS()) {
      renderer.fillScreen(C.COLORS.background);
      showPanel(`<h2>Plein écran interrompu</h2>
        <p>Pour la qualité des mesures, l’expérience se déroule en plein écran.</p>
        <p class="hint">Appuyez sur <kbd>Espace</kbd> pour y revenir.</p>
        <div class="row"><button class="btn primary" id="b-fs">Revenir en plein écran</button></div>`);
      await Keys.wait(['Space'], [{ el: $('#b-fs'), code: 'Space' }], 300);
      hidePanel();
      if (!(await enterFS())) session.wantFS = false;   // refus : on ne redemande plus
    }
    renderer.layout();
  }

  function getTiling(spec) {
    const key = JSON.stringify(spec);
    let t = tilingCache.get(key);
    if (!t) {
      // orientation du pavage de Penrose propre à la session (reproductible à partir de graine_session)
      const rand = RNG.mulberry32((session.seed ^ 0x9e3779b9) >>> 0);
      t = P.Tilings.create(spec, C.ASPECT, 1, C.KEEP_AREA_FRACTION, rand);
      tilingCache.set(key, t);
    }
    return t;
  }

  // ================================================================ pseudo, classement

  const PROFILE_KEY = 'percolation_profil';
  function loadProfile() {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveProfile() {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify({ id: session.id, pseudo: session.pseudo, tentative: session.tentative })); } catch (e) { /* stockage indisponible */ }
  }

  const fmtRt = (ms) => (ms === null || ms === undefined ? '–' : (ms / 1000).toFixed(2).replace('.', ',') + ' s');

  function lbTable(data) {
    if (!data.top.length) return '<p class="small">Aucun score pour l’instant : soyez le premier !</p>';
    const rows = data.top.map((e) => `<tr class="${e.moi ? 'me' : ''}"><td>${e.rang}</td><td class="nm">${escapeHtml(e.pseudo)}</td>
      <td>${escapeHtml(e.groupe || '')}</td><td class="sc">${e.score}</td><td>${fmtRt(e.rt_median_ms)}</td></tr>`).join('');
    return `<table class="lb-table"><thead><tr><th>#</th><th>Pseudo</th><th>Groupe</th><th>Score</th><th>TR médian</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="small">${data.total} joueur${data.total > 1 ? 's' : ''} classé${data.total > 1 ? 's' : ''} · meilleure partie de chaque joueur.</p>`;
  }

  async function loadBoard(box, params) {
    box.innerHTML = '<p class="small"><span class="spinner" aria-hidden="true"></span> Chargement du classement…</p>';
    try {
      const data = await Data.fetchLeaderboard(C.APPS_SCRIPT_URL, params, C.LEADERBOARD_TIMEOUT_MS);
      box.innerHTML = lbTable(data);
      return data;
    } catch (err) {
      box.innerHTML = `<p class="small err">Classement indisponible (${escapeHtml(err.message)}).</p>`;
      return null;
    }
  }

  // ================================================================ accueil

  function welcome() {
    return new Promise((resolve) => {
      const preset = Data.cleanGroup(new URLSearchParams(location.search).get('groupe') || '');
      const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
      const touchOnly = mm('(pointer: coarse)') && !mm('(pointer: fine)');
      const small = Math.min(screen.width, screen.height) < 600;
      showPanel(`
        <h1>Voir un chemin</h1>
        <p class="lead">Une courte expérience sur la perception visuelle, d’environ 12 minutes.</p>
        <form id="f-welcome" novalidate autocomplete="off">
          <div class="fields">
            <label>Votre âge
              <input id="in-age" type="number" inputmode="numeric" min="5" max="120" step="1" required>
            </label>
            <label>Code groupe / événement <span class="opt">(facultatif)</span>
              <input id="in-group" type="text" maxlength="24" placeholder="#X24" spellcheck="false">
            </label>
            ${C.LEADERBOARD ? `<label>Pseudo (pour le classement) <span class="opt">(facultatif)</span>
              <input id="in-pseudo" type="text" maxlength="${C.PSEUDO_MAX}" placeholder="ex. Alice" spellcheck="false">
            </label>` : ''}
          </div>
          <p class="error" id="err" role="alert"></p>
          ${touchOnly || small ? '<p class="warn">Un ordinateur avec clavier et un écran assez grand sont recommandés. Sur écran tactile, touchez l’écran au lieu d’appuyer sur Espace.</p>' : ''}
          <p class="small">Participation anonyme et volontaire. Sont enregistrés : votre âge, le code groupe, vos réponses et leurs temps,
            ainsi que la taille de votre écran et votre navigateur. Votre identifiant anonyme est
            <strong id="id-shown">${session.id}</strong>.${C.LEADERBOARD ? ' Si vous saisissez un pseudo, il sera <strong>visible de tous dans le classement</strong> (à défaut, l’identifiant anonyme est utilisé).' : ''}
            Vous pouvez arrêter à tout moment en fermant la page.</p>
          <div class="row"><button type="submit" class="btn primary">Commencer en plein écran</button>
            ${C.LEADERBOARD ? '<button type="button" class="btn" id="b-lb">Voir le classement</button>' : ''}</div>
          ${C.LEADERBOARD ? '<div id="lb-box" class="lb hidden"></div>' : ''}
        </form>`);
      const form = $('#f-welcome'), ageIn = $('#in-age'), grpIn = $('#in-group'), err = $('#err');
      grpIn.value = preset;
      grpIn.addEventListener('blur', () => { grpIn.value = Data.cleanGroup(grpIn.value); });
      const pseudoIn = $('#in-pseudo'), stored = loadProfile();
      // même pseudo sur le même navigateur : même identifiant anonyme, tentative suivante (courbe d'apprentissage)
      const sameAsStored = () => !!(stored && stored.pseudo && pseudoIn && Data.cleanPseudo(pseudoIn.value, C.PSEUDO_MAX).toLowerCase() === stored.pseudo.toLowerCase());
      if (pseudoIn) {
        if (stored && stored.pseudo) pseudoIn.value = stored.pseudo;
        const syncId = () => { $('#id-shown').textContent = sameAsStored() ? stored.id : session.id; };
        pseudoIn.addEventListener('input', syncId);
        pseudoIn.addEventListener('blur', () => { pseudoIn.value = Data.cleanPseudo(pseudoIn.value, C.PSEUDO_MAX); syncId(); });
        syncId();
        const lbBtn = $('#b-lb'), lbBox = $('#lb-box');
        lbBtn.addEventListener('click', () => {
          const open = lbBox.classList.toggle('hidden') === false;
          lbBtn.textContent = open ? 'Masquer le classement' : 'Voir le classement';
          if (open) loadBoard(lbBox, {});
        });
      }
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const age = Number(ageIn.value);
        if (!Number.isInteger(age) || age < 5 || age > 120) {
          err.textContent = 'Merci d’indiquer votre âge (nombre entier).';
          ageIn.focus();
          return;
        }
        session.age = age;
        session.group = Data.cleanGroup(grpIn.value);
        if (pseudoIn) {
          session.pseudo = Data.cleanPseudo(pseudoIn.value, C.PSEUDO_MAX);
          if (sameAsStored()) { session.id = stored.id; session.tentative = (stored.tentative || 1) + 1; }
        }
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        session.wantFS = fsSupported();
        const p = session.wantFS ? enterFS() : Promise.resolve(false);   // appelé dans le geste de soumission
        hidePanel();
        p.then(() => resolve());
      });
      setTimeout(() => ageIn.focus(), 50);
    });
  }

  // ================================================================ tutoriel

  // 'o' = case blanche, '.' = case noire
  const EX_YES = ['.o......o.', 'ooo..o....', '..oo.ooooo', '.o.ooo....', '.......o..', 'o.........'];
  const EX_CORNER = ['.........o', 'oooo......', '...o......', '....oooooo', '..........', '.o......o.'];

  /** Plus court chemin de cases blanches (4-voisinage) entre la colonne 0 et la dernière colonne. */
  function gridPath(rows) {
    const nr = rows.length, nc = rows[0].length, prev = new Map(), q = [];
    for (let r = 0; r < nr; r++) if (rows[r][0] === 'o') { prev.set(r * nc, -1); q.push(r * nc); }
    for (let h = 0; h < q.length; h++) {
      const k = q[h], r = Math.floor(k / nc), c = k % nc;
      if (c === nc - 1) {
        const path = [];
        for (let x = k; x !== -1; x = prev.get(x)) path.push(x);
        return path;
      }
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const rr = r + dr, cc = c + dc, kk = rr * nc + cc;
        if (rr >= 0 && rr < nr && cc >= 0 && cc < nc && rows[rr][cc] === 'o' && !prev.has(kk)) { prev.set(kk, k); q.push(kk); }
      }
    }
    return [];
  }

  function drawExample(cv, rows, opts) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cell = Math.round(14 * dpr), bar = Math.round(5 * dpr);
    const nr = rows.length, nc = rows[0].length;
    cv.width = nc * cell + 2 * bar;
    cv.height = nr * cell;
    cv.style.width = cv.width / dpr + 'px';
    cv.style.height = cv.height / dpr + 'px';
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(bar, 0, nc * cell, nr * cell);
    const onPath = new Set(opts.highlight ? gridPath(rows) : []);
    for (let r = 0; r < nr; r++) {
      for (let c = 0; c < nc; c++) {
        if (rows[r][c] !== 'o') continue;
        ctx.fillStyle = onPath.has(r * nc + c) ? C.COLORS.highlight : '#fff';
        ctx.fillRect(bar + c * cell, r * cell, cell, cell);
      }
    }
    ctx.fillStyle = C.COLORS.edge;
    ctx.fillRect(0, 0, bar, nr * cell);
    ctx.fillRect(bar + nc * cell, 0, bar, nr * cell);
    if (opts.corner) {
      const [x, y] = opts.corner;
      ctx.strokeStyle = '#e53935';
      ctx.lineWidth = 3 * dpr;
      ctx.beginPath();
      ctx.arc(bar + x * cell, y * cell, cell * 0.6, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }

  /**
   * Démonstration animée en boucle (tutoriel uniquement) : les cases s'allument ; les blocs reliés au bord
   * gauche ou droit sont colorés en vert, les cases isolées restent blanches ; à la jonction des deux côtés,
   * le chemin complet est surligné en jaune. Pendant les vraies vagues, il n'y a que du noir et du blanc.
   */
  function startDemo(cv, cap) {
    const t = P.Tilings.create({ type: 'square', cols: 15 }, C.ASPECT, 1, C.KEEP_AREA_FRACTION);
    const rand = RNG.mulberry32(RNG.cryptoUint32());
    const cfg = Object.assign({}, C, { RATE: 0.08 });
    const hl = Render.rgba32(C.COLORS.highlight), green = Render.rgba32(C.COLORS.island);
    let stopped = false, raf = 0, plan, st, next, T0, phase, phaseEnd, view, shown;
    // Colore chaque cellule selon son état ; ne repeint que les cellules dont la couleur a changé.
    function sync() {
      const mask = Perc.edgeComponents(t, st, C.GREEN_MIN_SIZE);
      for (let c = 0; c < t.n; c++) {
        const want = !st[c] ? 0 : mask[c] ? 2 : 1;
        if (shown[c] === want) continue;
        shown[c] = want;
        Render.paintCell(view.buf, view.r, c, want === 0 ? view.off : want === 1 ? view.on : green);
      }
    }
    function restart() {
      plan = Perc.planTrial(t, { revert: 0 }, cfg, rand, 3000);
      st = Perc.stateAt(plan.hist, plan.firstIdx);
      next = plan.firstIdx;
      T0 = null;
      phase = 'run';
      view = Render.drawStatic(cv, t, st, { cfg: C, cssW: 330 });
      shown = new Uint8Array(t.n);
      for (let c = 0; c < t.n; c++) shown[c] = st[c] ? 1 : 0;
      sync();
      view.ctx.putImageData(view.img, view.bar, 0);
      cap.innerHTML = 'Les cases s’allument une à une ; les blocs <span class="g">verts</span> sont reliés à un bord.';
    }
    function frame(T) {
      if (stopped) return;
      if (T0 === null) T0 = T;
      const el = T - T0;
      if (phase === 'run') {
        let changed = false;
        while (next < plan.hist.cells.length && plan.timeOf(next) <= el) {
          st[plan.hist.cells[next]] = plan.hist.types[next];
          next++;
          changed = true;
        }
        if (changed) sync();
        if (next > plan.hist.jc) {
          for (const c of Perc.spanningPath(t, st) || []) Render.paintCell(view.buf, view.r, c, hl);
          changed = true;
          cap.innerHTML = 'Les deux blocs verts se sont rejoints : un chemin (en jaune) relie les deux bords. C’est à cet instant qu’il fallait appuyer sur <kbd>Espace</kbd>.';
          phase = 'show';
          phaseEnd = T + 3200;
        }
        if (changed) view.ctx.putImageData(view.img, view.bar, 0);
      } else if (T >= phaseEnd) {
        restart();
      }
      raf = requestAnimationFrame(frame);
    }
    restart();
    raf = requestAnimationFrame(frame);
    return { stop() { stopped = true; cancelAnimationFrame(raf); } };
  }

  async function tutorial() {
    showPanel(`
      <h2>Le principe</h2>
      <div class="tuto-grid">
        <div>
          <figure class="demo"><canvas id="cv-demo"></canvas><figcaption id="demo-cap"></figcaption>
            <div class="legend"><span><i class="sw white"></i>case allumée isolée</span><span><i class="sw green"></i>bloc relié à un bord</span><span><i class="sw yellow"></i>chemin complet</span></div>
          </figure>
          <div class="examples">
            <figure><canvas id="cv-ex1"></canvas><figcaption><span class="yes">OUI</span> — le chemin (en jaune) relie les deux bords.</figcaption></figure>
            <figure><canvas id="cv-ex2"></canvas><figcaption><span class="no">NON</span> — ces deux cases ne se touchent que par un coin.</figcaption></figure>
          </div>
        </div>
        <div>
          <p>Des cases noires vont devenir blanches les unes après les autres. Dès que vous voyez un
            <strong>chemin blanc continu</strong> qui relie la <span class="blue">barre bleue de gauche</span>
            à celle de droite, appuyez sur <kbd>Espace</kbd>.</p>
          <p>Deux cases sont reliées seulement si elles <strong>partagent un côté</strong> : se toucher par un coin ne suffit pas.</p>
          <div class="tip"><strong>Stratégie conseillée</strong>
            <p>Ne cherchez pas à lire toute la grille case par case. Repérez les grands blocs déjà formés à gauche et à droite,
              et surveillez les petits espaces vides entre eux : appuyez sur <kbd>ESPACE</kbd> dès que vous êtes convaincu
              que le dernier pont se ferme.</p>
            <p class="small">Attention : un appui <em>avant</em> que le chemin soit complet est sanctionné par ${fmtS(C.PENALTY_MS)} d’attente.
              Les couleurs de cette démonstration (vert, jaune) n’existent pas pendant les essais, qui sont uniquement en noir et blanc.</p>
          </div>
        </div>
      </div>
      <div class="row"><button class="btn primary" id="b-go">S’entraîner (2 essais) — Espace</button></div>`, 'wide');
    drawExample($('#cv-ex1'), EX_YES, { highlight: true });
    drawExample($('#cv-ex2'), EX_CORNER, { corner: [4, 3] });
    const demo = startDemo($('#cv-demo'), $('#demo-cap'));
    await Keys.wait(['Space'], [{ el: $('#b-go'), code: 'Space' }], C.MIN_PANEL_MS);
    demo.stop();
    hidePanel();

    for (;;) {
      await runBlock(P.WAVES[0], 0, true);
      renderer.fillScreen(C.COLORS.background);
      showPanel(`
        <h2>Prêt·e ?</h2>
        <p>L’expérience comporte <strong>9 parties de ${C.TRIALS_PER_WAVE} essais</strong>. Chaque partie commence par une courte
          consigne : lisez-la attentivement, car la règle change parfois (formes des cases, couleurs, image arrêtée).</p>
        <p>Regardez l’ensemble du cadre et répondez aussi vite que possible, mais sans appuyer au hasard.</p>
        <p class="hint"><kbd>Espace</kbd> : commencer &nbsp;·&nbsp; <kbd>R</kbd> : refaire l’entraînement</p>
        <div class="row"><button class="btn" id="b-r">Refaire l’entraînement</button><button class="btn primary" id="b-go">Commencer</button></div>`);
      const ev = await Keys.wait(['Space', 'KeyR'], [{ el: $('#b-go'), code: 'Space' }, { el: $('#b-r'), code: 'KeyR' }], C.MIN_PANEL_MS);
      hidePanel();
      if (ev.code === 'Space') break;
    }
  }

  // ================================================================ vagues et essais

  async function waveIntro(wave, pos, tiling, total) {
    renderer.fillScreen(C.COLORS.background);
    showPanel(`
      <div class="kicker">Partie ${pos + 1} sur ${total}</div>
      <h2>${wave.title}</h2>
      <p>${wave.intro}</p>
      <figure class="preview"><canvas id="cv-prev"></canvas><figcaption>Exemple d’image (sans chemin complet)</figcaption></figure>
      ${wave.mode === '2afc' ? `<p class="keys"><span><kbd>F</kbd> NON</span><span><kbd>J</kbd> OUI</span></p>
      <p class="note">${C.ANTI_BIAS_NOTE}</p>` : ''}
      <p class="hint">Appuyez sur <kbd>Espace</kbd> quand vous êtes prêt·e.</p>
      <div class="row"><button class="btn primary" id="b-go">Commencer</button></div>`);
    const rand = RNG.mulberry32(RNG.nextSeed(session.rand));
    const plan = Perc.planTrial(tiling, wave, C, rand, 1500);
    Render.drawStatic($('#cv-prev'), tiling, Perc.stateAt(plan.hist, plan.firstIdx), { cfg: C, cssW: 330, invert: wave.invert });
    await nextFrame();
    renderer.use(tiling, !!wave.invert);         // carte d'étiquettes calculée pendant la lecture de la consigne
    await Keys.wait(['Space'], [{ el: $('#b-go'), code: 'Space' }], C.MIN_PANEL_MS);
    hidePanel();
  }

  async function runBlock(wave, pos, practice, total) {
    const tiling = getTiling(wave.tiling);
    const nTrials = practice ? C.PRACTICE_TRIALS : C.TRIALS_PER_WAVE;
    const rand = session.rand;
    // t_c cibles stratifiées : une valeur uniforme dans chacune des nTrials tranches de [TC_MIN, TC_MAX]
    const span = C.TC_MAX_MS - C.TC_MIN_MS;
    const tcs = RNG.shuffle(Array.from({ length: nTrials }, (_, k) => C.TC_MIN_MS + ((k + rand()) * span) / nTrials), rand);
    // vagues 8-9 : autant d'arrêts « avant » que « après », dans un ordre aléatoire
    const conds = wave.mode === '2afc'
      ? RNG.shuffle(Array.from({ length: nTrials }, (_, k) => (k % 2 === 0 ? 'avant' : 'apres')), rand)
      : null;
    const seeds = Array.from({ length: nTrials }, () => RNG.nextSeed(rand));
    if (!practice) await waveIntro(wave, pos, tiling, total);
    for (let i = 0; i < nTrials; i++) {
      await guardDisplay();
      const res = await runTrial(wave, tiling, { pos, index: i, seed: seeds[i], tc: tcs[i], cond: conds && conds[i], practice });
      session.addTrial(res.row);
      await afterTrial(tiling, res, practice);
    }
  }

  function frameStats(frames) {
    const iv = [];
    for (let i = 1; i < frames.length; i++) iv.push(frames[i] - frames[i - 1]);
    if (!iv.length) return { median: null, slow: null };
    const s = iv.slice().sort((a, b) => a - b), med = s[s.length >> 1];
    return { median: med, slow: iv.filter((x) => x > 1.5 * med).length };
  }

  /**
   * Boucle d'animation d'un essai. Événement j appliqué à la première image d'instant écoulé ≥ t_j.
   * t_c affiché = instant rAF de l'image où l'événement critique est dessiné pour la première fois.
   */
  function animate(wave, plan, state, tStop, isAfc) {
    return new Promise((resolve) => {
      const h = plan.hist, N = h.cells.length;
      let T0 = null, next = plan.firstIdx, tcFrame = null, resp = null, phase = 'anim', tBlank = null, raf = 0, done = false;
      const frames = [], changed = [];
      const halfFrame = () => {
        const k = frames.length;
        if (k < 6) return 8;
        const iv = [];
        for (let i = Math.max(1, k - 30); i < k; i++) iv.push(frames[i] - frames[i - 1]);
        iv.sort((a, b) => a - b);
        return iv[iv.length >> 1] / 2;
      };
      const finish = (reason, extra) => {
        if (done) return;
        done = true;
        cancelAnimationFrame(raf);
        offKey();
        stage.removeEventListener('pointerdown', onTap);
        document.removeEventListener('visibilitychange', onVis);
        resolve(Object.assign({ reason, T0, tcFrame, resp, next, frames, tBlank, tQ: null }, extra));
      };
      const respond = (ev) => {
        if (done || isAfc || T0 === null || phase !== 'anim' || ev.t < T0) return;
        resp = ev;
        finish('reponse');
      };
      const offKey = Keys.on((ev) => { if (ev.code === 'Space') respond(ev); });
      const onTap = (e) => respond({ code: 'Tap', t: evTime(e), source: e.pointerType === 'touch' ? 'tactile' : 'souris' });
      const onVis = () => { if (document.hidden) finish('interrompu'); };
      stage.addEventListener('pointerdown', onTap);
      document.addEventListener('visibilitychange', onVis);

      const frame = (T) => {
        if (done) return;
        frames.push(T);
        if (T0 === null) {
          T0 = T;                                   // première image : état initial
          renderer.flushAll();
        } else if (phase === 'anim') {
          const el = T - T0;
          if (isAfc && el >= tStop) {
            phase = 'post';
            tBlank = T;
            renderer.showPost(wave.post);
          } else if (!isAfc && el >= C.TRIAL_MAX_MS) {
            finish('timeout');
            return;
          } else {
            changed.length = 0;
            while (next < N && plan.timeOf(next) <= el) {
              state[h.cells[next]] = h.types[next];
              changed.push(h.cells[next]);
              next++;
            }
            if (changed.length) {
              renderer.writeCells(changed, state);
              renderer.flushCells(changed);
            }
            if (tcFrame === null && next > h.jc) tcFrame = T;
          }
        } else if (T - tBlank >= C.POST_STOP_MS - halfFrame()) {
          renderer.fillScreen(C.COLORS.background);
          finish('stop', { tQ: T });
          return;
        }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });
  }

  async function runTrial(wave, tiling, opt) {
    const rand = RNG.mulberry32(opt.seed);
    const plan = Perc.planTrial(tiling, wave, C, rand, opt.tc);
    const h = plan.hist, n = tiling.n;
    const isAfc = wave.mode === '2afc';
    const tStop = isAfc ? opt.tc + (opt.cond === 'avant' ? -C.STOP_OFFSET_MS : C.STOP_OFFSET_MS) : null;

    renderer.use(tiling, !!wave.invert);
    hideToast();
    document.body.classList.add('running');
    const state = new Uint8Array(n);
    renderer.drawFrameBackground();
    renderer.writeState(state);                 // cadre vide pendant l'attente
    renderer.flushAll();
    for (let j = 0; j < plan.firstIdx; j++) state[h.cells[j]] = h.types[j];
    renderer.writeState(state);                 // état initial préparé, affiché à la première image
    if (isAfc && wave.post === 'mask') renderer.prepareMask(rand);
    const fenetre = `${window.innerWidth}x${window.innerHeight}`, pleinEcran = isFS() ? 1 : 0;
    await sleep(C.PRE_TRIAL_MS);

    const a = await animate(wave, plan, state, tStop, isAfc);

    let answer = null;
    if (isAfc && a.reason === 'stop') {
      showPanel(`<h2>Au moment de l’arrêt, un chemin blanc reliait-il les deux bords ?</h2>
        <div class="choices">
          <button class="btn choice" id="b-no"><kbd>F</kbd> NON</button>
          <button class="btn choice" id="b-yes"><kbd>J</kbd> OUI</button>
        </div>`, 'question');
      answer = await Keys.wait(['KeyF', 'KeyJ'], [{ el: $('#b-no'), code: 'KeyF' }, { el: $('#b-yes'), code: 'KeyJ' }]);
      hidePanel();
      document.body.classList.add('running');
    }

    // ---- codage de l'essai
    const T0 = a.T0, tc = opt.tc, fs = frameStats(a.frames);
    const lastIdx = a.next - 1;                  // dernier événement affiché
    const densAt = (j) => (j >= 0 ? h.active[j] / n : 0);
    const respT = isAfc ? (answer ? answer.t : null) : a.resp ? a.resp.t : null;
    // chemin gauche-droite présent à l'écran au moment de l'appui (vagues de réaction)
    const percResp = !isAfc && a.resp ? (lastIdx >= 0 ? h.span[lastIdx] : 0) : null;
    let statut, rt = null, rtPrevu = null, percArret = null, reponse = null, correct = null, rt2 = null;
    if (!isAfc) {
      ({ statut, rt, rtPrevu } = P.Scoring.classifyRt({
        reason: a.reason, respT, T0, tcFrame: a.tcFrame, tc, reversible: wave.revert > 0, percAtResp: percResp
      }));
    } else if (a.reason === 'interrompu') {
      statut = 'interrompu';
    } else {
      percArret = lastIdx >= 0 ? h.span[lastIdx] : 0;
      reponse = answer.code === 'KeyJ' ? 'OUI' : 'NON';
      ({ correct, statut } = P.Scoring.classify2afc(reponse, percArret));
      rt2 = answer.t - a.tQ;
    }
    const off = C.STOP_OFFSET_MS;
    const row = {
      vague: wave.id, nom_vague: wave.name, ordre_vague: opt.practice ? 0 : opt.pos + 1, essai: opt.index + 1,
      essai_global: ++session.counter, graine_essai: opt.seed, pavage: tiling.label, n_cellules: n,
      inversion: wave.invert ? 1 : 0, reversible: wave.revert > 0 ? 1 : 0, mode: wave.mode,
      fenetre, plein_ecran: pleinEcran,
      t_debut_epoch_ms: Data.epoch(T0),
      t_c_prevu_ms: r1(tc),
      t_c_affiche_ms: a.tcFrame !== null && T0 !== null ? r1(a.tcFrame - T0) : null,
      t_c_epoch_ms: a.tcFrame !== null ? Data.epoch(a.tcFrame) : null,
      t_rep_ms: respT !== null && T0 !== null ? r1(respT - T0) : null,
      t_rep_epoch_ms: respT !== null ? Data.epoch(respT) : null,
      rt_ms: r1(rt), rt_prevu_ms: r1(rtPrevu), statut,
      penalite_ms: statut === 'anticipe' ? C.PENALTY_MS : 0,
      condition_2afc: isAfc ? (opt.cond === 'avant' ? `avant_tc-${off}` : `apres_tc+${off}`) : null,
      t_stop_prevu_ms: isAfc ? r1(tStop) : null,
      t_stop_effectif_ms: a.tBlank !== null && T0 !== null ? r1(a.tBlank - T0) : null,
      duree_post_ms: a.tQ !== null ? r1(a.tQ - a.tBlank) : null,
      percole_a_l_arret: percArret, reponse_2afc: reponse, correct, rt_2afc_ms: r1(rt2),
      densite_initiale: r4(densAt(plan.firstIdx - 1)),
      densite_tc: r4(densAt(h.jc)),
      densite_reponse: !isAfc && a.resp ? r4(densAt(lastIdx)) : null,
      n_evenements_tc: h.jc + 1,
      percole_a_la_reponse: percResp,
      modalite_reponse: a.resp ? a.resp.source : answer ? answer.source : null,
      duree_frame_ms: r1(fs.median), frames_lentes: fs.slow
    };
    return { row, plan, a };
  }

  function feedbackMessage(row) {
    switch (row.statut) {
      case 'reussi': return ['✔ Bien vu !' + (C.SHOW_RT_FEEDBACK ? ` <span class="rt">${fmtS(row.rt_ms)}</span>` : ''), 'ok'];
      case 'reussi_apres_rupture': return ['Chemin repéré, mais il venait de se rompre.' + (C.SHOW_RT_FEEDBACK ? ` <span class="rt">${fmtS(row.rt_ms)}</span>` : ''), 'neutral'];
      case 'anticipe': return ['Trop tôt : le chemin n’était pas encore complet.', 'warn'];
      case 'rate': return ['Temps écoulé.', 'neutral'];
      case 'interrompu': return ['Essai interrompu.', 'neutral'];
      default: return ['', 'neutral'];
    }
  }

  /** Appui anticipé : alerte rouge vive et blocage de PENALTY_MS (aucune touche n'est écoutée pendant ce délai). */
  async function penalize() {
    const sec = (C.PENALTY_MS / 1000).toString().replace('.', ',');
    hideToast();
    alertEl.innerHTML = `<div class="banner"><strong>TROP TÔT !</strong> Le chemin n’était pas encore relié (+${sec} s)</div>`;
    alertEl.classList.remove('hidden');
    await sleep(C.PENALTY_MS);
    alertEl.classList.add('hidden');
    alertEl.innerHTML = '';
  }

  async function afterTrial(tiling, res, practice) {
    const { row, plan } = res;
    if (row.statut === 'anticipe') {
      await penalize();
      if (!practice) return;       // la pénalité tient lieu de retour d'information
    }
    if (practice) {
      // entraînement : on montre le premier chemin complet, en jaune
      const st = Perc.stateAt(plan.hist, plan.hist.jc + 1);
      renderer.writeState(st);
      renderer.highlightCells(Perc.spanningPath(tiling, st) || []);
      renderer.flushAll();
      const [msg, cls] = feedbackMessage(row);
      document.body.classList.remove('running');
      toast(`${msg}<div class="sub">En jaune : le premier chemin complet. <kbd>Espace</kbd> pour continuer.</div>`, cls);
      await Keys.wait(['Space'], [{ el: stage, code: 'Space' }], C.MIN_PANEL_MS);
      hideToast();
      return;
    }
    if (row.mode === 'rt') {
      const [msg, cls] = feedbackMessage(row);
      toast(msg, cls);
      await sleep(C.FEEDBACK_MS);
      hideToast();
    } else {
      renderer.fillScreen(C.COLORS.background);
      await sleep(300);
    }
  }

  // ================================================================ fin et envoi

  function summaryHtml() {
    const test = session.trials.filter((t) => t.vague > 0);
    const rtTrials = test.filter((t) => t.mode === 'rt' && t.statut !== 'interrompu');
    const ok = rtTrials.filter((t) => P.Scoring.isDetected(t.statut)).map((t) => t.rt_ms).sort((a, b) => a - b);
    const med = ok.length ? ok[ok.length >> 1] : null;
    const early = rtTrials.filter((t) => t.statut === 'anticipe').length;
    const afc = test.filter((t) => t.mode === '2afc' && t.correct !== null);
    const acc = afc.length ? afc.filter((t) => t.correct === 1).length / afc.length : null;
    return `<div class="summary">
      <div><b>${med !== null ? fmtS(med) : '–'}</b><span>temps de réaction médian</span></div>
      <div><b>${ok.length}/${rtTrials.length}</b><span>chemins repérés</span></div>
      <div><b>${early}</b><span>réponses trop tôt</span></div>
      <div><b>${acc !== null ? Math.round(acc * 100) + ' %' : '–'}</b><span>bonnes réponses (images arrêtées)</span></div>
    </div>`;
  }

  function scoreHtml(sc) {
    const S = C.SCORE, per = (S.SPEED_MAX / sc.n_rt).toFixed(1).replace('.', ',');
    return `<div class="score">
      <div class="score-big"><b>${sc.score}</b><span>/ ${S.SPEED_MAX + S.ACC_MAX} points</span></div>
      <div class="score-parts">
        <span>Rapidité <b>+${sc.vitesse}</b> / ${S.SPEED_MAX}</span>
        <span>Exactitude <b>+${sc.exactitude}</b> / ${S.ACC_MAX}</span>
        <span class="neg">Appuis trop tôt <b>−${sc.penalites}</b> (${sc.n_anticipes})</span>
      </div>
      <p class="small">Rapidité : jusqu’à ${per} points par chemin repéré (maximum si vous réagissez en ${(S.RT_BEST_MS / 1000).toFixed(1).replace('.', ',')} s ou moins, zéro à ${(S.RT_REF_MS / 1000).toFixed(1).replace('.', ',')} s ou plus).
        Exactitude : 0 point si vous répondez au hasard, ${S.ACC_MAX} si tout est juste. <strong>Chaque appui avant la fermeture du chemin coûte ${S.EARLY_PENALTY} points</strong> :
        appuyer au hasard ne rapporte rien.</p>
    </div>`;
  }

  async function tryUpload(onOk) {
    const status = $('#up-status'), actions = $('#up-actions');
    status.className = 'status';
    status.innerHTML = '<span class="spinner" aria-hidden="true"></span> Envoi des données en cours…';
    actions.innerHTML = '';
    try {
      await Data.upload(C.APPS_SCRIPT_URL, session.payload(), C.UPLOAD_TIMEOUT_MS);
      session.uploaded = true;
      try { localStorage.removeItem('percolation_' + session.id); } catch (e) { /* rien */ }
      status.className = 'status ok';
      status.innerHTML = '✔ Données envoyées.';
      actions.innerHTML = '<button class="btn link" id="b-csv">Télécharger une copie de mes réponses (CSV)</button>';
      $('#b-csv').addEventListener('click', () => Data.downloadCSV(session));
      if (onOk) await onOk();
    } catch (err) {
      status.className = 'status err';
      status.innerHTML = `⚠ L’envoi a échoué (${escapeHtml(err.message)}). Téléchargez le fichier ci-dessous et transmettez-le à l’expérimentateur.`;
      actions.innerHTML = '<button class="btn primary" id="b-csv">Télécharger le fichier CSV</button><button class="btn" id="b-retry">Réessayer l’envoi</button>';
      $('#b-retry').addEventListener('click', () => tryUpload(onOk));
      $('#b-csv').addEventListener('click', () => Data.downloadCSV(session));
    }
  }

  /** Classement de fin de partie : position du joueur, Top 15, bouton « Rejouer ». Résout `onReplay` au clic. */
  async function showEndBoard(onReplay) {
    const box = $('#lb-end');
    const data = await loadBoard(box, { pid: session.id, sid: String(session.seed) });
    let head = '';
    if (data && data.moi) {
      const m = data.moi;
      const note = m.record ? (m.meilleur_precedent === null ? 'Votre score de référence : à vous de le battre !' : '🏆 Nouveau record personnel (précédent : ' + m.meilleur_precedent + ').')
        : 'Votre record : ' + m.meilleur_precedent + ' points.';
      head = `<p class="rank"><b>Vous êtes n° ${m.rang}</b> sur ${m.total} joueur${m.total > 1 ? 's' : ''} (partie n° ${session.tentative}). ${note}</p>`;
    }
    head += '<div class="row"><button class="btn primary" id="b-replay">Rejouer pour battre mon record</button></div>';
    box.insertAdjacentHTML('afterbegin', head);
    $('#b-replay').addEventListener('click', () => onReplay());
  }

  /** Fin de partie : score, envoi, classement. Résout `true` si le joueur clique sur « Rejouer ». */
  async function finish() {
    session.complete = true;
    const sc = P.Scoring.sessionScore(session.trials, C);
    session.score = sc.score;
    session.backup();
    exitFS();
    renderer.fillScreen(C.COLORS.background);
    showPanel(`
      <h2>Merci pour votre participation !</h2>
      ${scoreHtml(sc)}
      ${summaryHtml()}
      ${C.LEADERBOARD ? '<div id="lb-end" class="lb"></div>' : ''}
      <div id="up-status" class="status"></div>
      <div class="row" id="up-actions"></div>
      <p class="small">Identifiant anonyme : <strong>${session.id}</strong>${session.group ? ' · groupe ' + escapeHtml(session.group) : ''}${session.pseudo ? ' · pseudo ' + escapeHtml(session.pseudo) : ''}</p>`, 'wide');
    if (!C.LEADERBOARD) { await tryUpload(); return false; }
    return new Promise((resolve) => {
      tryUpload(async () => { saveProfile(); await showEndBoard(() => resolve(true)); });
    });
  }

  // ================================================================ lancement

  async function start() {
    stage = document.getElementById('stage');
    overlay = document.getElementById('overlay');
    panel = document.getElementById('panel');
    toastEl = document.getElementById('toast');
    alertEl = document.getElementById('alert');
    renderer = new Render.Renderer(stage, C);
    renderer.layout();
    renderer.fillScreen(C.COLORS.background);
    window.addEventListener('resize', () => {
      if (!document.body.classList.contains('running') && renderer.layout()) renderer.fillScreen(C.COLORS.background);
    });
    stage.addEventListener('contextmenu', (e) => e.preventDefault());
    Keys.init();
    session = new Data.Session(C);
    window.addEventListener('pagehide', () => {
      if (session && !session.uploaded && session.trials.length) Data.beacon(C.APPS_SCRIPT_URL, session.payload());
    });

    await welcome();
    await tutorial();
    for (;;) {
      const waves = P.WAVES.filter((w) => w.id > 0);
      const order = RNG.shuffle(waves.map((w) => w.id), session.rand);
      for (let k = 0; k < order.length; k++) {
        await runBlock(waves.find((w) => w.id === order[k]), k, false, order.length);
      }
      if (!(await finish())) break;
      // « Rejouer » : même joueur (identifiant, pseudo, âge, groupe), nouvelle session (nouvelles graines), tentative + 1
      const prev = session;
      session = new Data.Session(C, { id: prev.id, pseudo: prev.pseudo, age: prev.age, group: prev.group, tentative: prev.tentative + 1 });
      session.wantFS = fsSupported();
      tilingCache.clear();                       // l'orientation du pavage de Penrose dépend de graine_session
      hidePanel();
      if (session.wantFS) await enterFS();       // appelé juste après le clic : geste utilisateur encore valide
    }
  }

  function fatal(err) {
    console.error(err);
    const hasData = session && session.trials.length;
    showPanel(`<h2>Une erreur est survenue</h2>
      <p class="error">${escapeHtml(err && err.message ? err.message : err)}</p>
      ${hasData ? '<p>Vos réponses déjà enregistrées peuvent être téléchargées :</p><div class="row"><button class="btn primary" id="b-csv">Télécharger le fichier CSV</button></div>' : ''}`);
    if (hasData) $('#b-csv').addEventListener('click', () => Data.downloadCSV(session));
  }

  P.Experiment = { start, fatal, getSession: () => session };
})(window);
