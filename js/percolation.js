/*
 * Dynamique de percolation et contrôle temporel de l'instant critique t_c.
 *
 * 1) Historique. Depuis la grille vide, on tire une suite d'événements e_0, e_1, … :
 *    - allumage d'une cellule inactive choisie uniformément (probabilité 1 − q),
 *    - extinction d'une cellule active choisie uniformément (probabilité q ; q = 0 : dynamique monotone).
 *    Pour q = 0, l'ordre d'allumage est une permutation uniforme : c'est l'algorithme de Newman–Ziff.
 *    La connexion gauche–droite est suivie par Union-Find, avec deux nœuds virtuels GAUCHE et DROITE ;
 *    l'Union-Find ne gérant pas les suppressions, il est reconstruit (O(n + |E|)) après une extinction,
 *    paresseusement : seulement si la configuration percolait, sinon au prochain allumage.
 *    j_c est l'indice du premier événement après lequel la configuration percole.
 *
 * 2) Recadrage temporel. Les événements sont cadencés à débit constant R (événements/s) et l'on impose
 *        t_j = t_cible + (j − j_c) / R,
 *    de sorte que l'événement critique survient exactement à t_cible ∈ [3,0 ; 4,5] s. Les événements de date
 *    t_j ≤ 0 constituent l'état initial affiché à t = 0, qui ne percole jamais (j_c est le PREMIER instant de
 *    percolation). Le débit vaut R = RATE · n / (1 − 2q), de sorte que la densité nette croît de RATE par seconde.
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  class UnionFind {
    constructor(m) {
      this.parent = new Int32Array(m);
      this.size = new Int32Array(m);
      this.reset();
    }
    reset() {
      for (let i = 0; i < this.parent.length; i++) { this.parent[i] = i; this.size[i] = 1; }
    }
    find(x) {
      const p = this.parent;
      while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; }   // compression par division de chemin
      return x;
    }
    union(a, b) {
      a = this.find(a); b = this.find(b);
      if (a === b) return;
      if (this.size[a] < this.size[b]) { const t = a; a = b; b = t; }
      this.parent[b] = a;
      this.size[a] += this.size[b];
    }
  }

  /**
   * Génère l'historique jusqu'à j_c + extraAfter.
   * Renvoie { cells, types (1 = allumage, 0 = extinction), span[j] (percolation après e_j),
   *           active[j] (nombre de cellules actives après e_j), jc }.
   */
  function generateHistory(tiling, opts) {
    const revert = opts.revert || 0;
    const rand = opts.rand;
    const extraAfter = opts.extraAfter || 0;
    const n = tiling.n, GAUCHE = n, DROITE = n + 1;
    const { adjStart, adjList, left, right } = tiling;
    const maxEvents = opts.maxEvents || 60 * n + 1000;

    const uf = new UnionFind(n + 2);
    const state = new Uint8Array(n);
    const off = new Int32Array(n), on = new Int32Array(n), pos = new Int32Array(n);
    for (let i = 0; i < n; i++) { off[i] = i; pos[i] = i; }
    let nOff = n, nOn = 0;

    const cells = [], types = [], span = [], active = [];
    let spanning = false, dirty = false, jc = -1;

    const attach = (c) => {
      if (left[c]) uf.union(c, GAUCHE);
      if (right[c]) uf.union(c, DROITE);
      for (let k = adjStart[c]; k < adjStart[c + 1]; k++) {
        const d = adjList[k];
        if (state[d]) uf.union(c, d);
      }
    };
    const rebuild = () => {
      uf.reset();
      for (let i = 0; i < nOn; i++) attach(on[i]);
    };

    for (let j = 0; ; j++) {
      if (jc >= 0 && j > jc + extraAfter) break;
      if (j >= maxEvents) throw new Error('Aucune percolation après ' + maxEvents + ' événements (paramètres incohérents).');
      let isOff = revert > 0 && nOn > 0 && rand() < revert;
      if (!isOff && nOff === 0) {
        if (revert === 0) break;   // dynamique monotone terminée : tout est actif
        isOff = true;
      }
      if (isOff) {
        const k = Math.floor(rand() * nOn), c = on[k];
        on[k] = on[--nOn]; pos[on[k]] = k;
        off[nOff] = c; pos[c] = nOff++;
        state[c] = 0;
        cells.push(c); types.push(0);
        if (spanning) { rebuild(); spanning = uf.find(GAUCHE) === uf.find(DROITE); dirty = false; }
        else dirty = true;
      } else {
        const k = Math.floor(rand() * nOff), c = off[k];
        off[k] = off[--nOff]; pos[off[k]] = k;
        on[nOn] = c; pos[c] = nOn++;
        state[c] = 1;
        cells.push(c); types.push(1);
        if (dirty) { rebuild(); dirty = false; } else attach(c);
        spanning = uf.find(GAUCHE) === uf.find(DROITE);
        if (spanning && jc < 0) jc = j;
      }
      span.push(spanning ? 1 : 0);
      active.push(nOn);
    }
    if (jc < 0) throw new Error('Historique sans percolation.');
    return {
      n, jc,
      cells: Int32Array.from(cells), types: Uint8Array.from(types),
      span: Uint8Array.from(span), active: Int32Array.from(active)
    };
  }

  /**
   * Plan d'un essai : historique + calendrier. tcTargetMs est l'instant (relatif au début de l'animation)
   * auquel survient l'événement critique.
   */
  function planTrial(tiling, wave, cfg, rand, tcTargetMs) {
    const q = wave.revert || 0;
    const evPerSec = (cfg.RATE * tiling.n) / (1 - 2 * q);
    const msPerEv = 1000 / evPerSec;
    const extraAfter = Math.ceil((cfg.TRIAL_MAX_MS - tcTargetMs) / msPerEv) + 2;
    const hist = generateHistory(tiling, { revert: q, rand, extraAfter });
    // premier indice j tel que t_j > 0 ; les événements d'indice < firstIdx forment l'état initial
    const firstIdx = Math.max(0, Math.floor(hist.jc - tcTargetMs / msPerEv) + 1);
    return {
      hist, tcTargetMs, msPerEv, evPerSec, firstIdx,
      timeOf: (j) => tcTargetMs + (j - hist.jc) * msPerEv
    };
  }

  /** État (Uint8Array) après application des événements d'indices [0, upto). */
  function stateAt(hist, upto, out) {
    const st = out || new Uint8Array(hist.n);
    st.fill(0);
    for (let j = 0; j < upto; j++) st[hist.cells[j]] = hist.types[j];
    return st;
  }

  /** Percolation par parcours en largeur (référence indépendante de l'Union-Find, utilisée dans les tests). */
  function percolatesBFS(tiling, state) {
    return spanningPath(tiling, state) !== null;
  }

  /** Plus court chemin (en nombre de cellules) de cellules actives reliant le bord gauche au bord droit, ou null. */
  function spanningPath(tiling, state) {
    const n = tiling.n, { adjStart, adjList, left, right } = tiling;
    const prev = new Int32Array(n).fill(-2);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    for (let c = 0; c < n; c++) if (state[c] && left[c]) { prev[c] = -1; queue[tail++] = c; }
    while (head < tail) {
      const c = queue[head++];
      if (right[c]) {
        const path = [];
        for (let x = c; x !== -1; x = prev[x]) path.push(x);
        return path.reverse();
      }
      for (let k = adjStart[c]; k < adjStart[c + 1]; k++) {
        const d = adjList[k];
        if (state[d] && prev[d] === -2) { prev[d] = c; queue[tail++] = d; }
      }
    }
    return null;
  }

  /**
   * Cellules actives appartenant à une composante connexe (adjacence par arête) qui touche le bord gauche
   * ou le bord droit et compte au moins minSize cellules (aide visuelle du tutoriel). Renvoie un Uint8Array.
   * À l'instant de percolation, la composante qui relie les deux bords est donc toujours marquée.
   */
  function edgeComponents(tiling, state, minSize) {
    const n = tiling.n, { adjStart, adjList, left, right } = tiling;
    const mask = new Uint8Array(n), seen = new Uint8Array(n), queue = new Int32Array(n);
    for (let s = 0; s < n; s++) {
      if (!state[s] || seen[s]) continue;
      let head = 0, tail = 0, touches = false;
      seen[s] = 1; queue[tail++] = s;
      while (head < tail) {
        const c = queue[head++];
        if (left[c] || right[c]) touches = true;
        for (let k = adjStart[c]; k < adjStart[c + 1]; k++) {
          const d = adjList[k];
          if (state[d] && !seen[d]) { seen[d] = 1; queue[tail++] = d; }
        }
      }
      if (touches && tail >= minSize) for (let i = 0; i < tail; i++) mask[queue[i]] = 1;
    }
    return mask;
  }

  P.Percolation = { UnionFind, generateHistory, planTrial, stateAt, spanningPath, percolatesBFS, edgeComponents };
})(typeof window !== 'undefined' ? window : globalThis);
