/*
 * Pavages du cadre [0, W] × [0, H] (unités normalisées, H = 1) et graphe d'adjacence des cellules.
 *
 * Conventions :
 *  - une cellule est un polygone convexe (tableau de points [x, y]) ; y croît vers le bas ;
 *  - deux cellules sont adjacentes si elles partagent un segment de bord de longueur > 0
 *    (un simple contact par un sommet ne compte pas) ;
 *  - les cellules coupées par le cadre sont découpées (Sutherland–Hodgman) et conservées si au moins
 *    KEEP_AREA_FRACTION de leur aire est visible ; les autres sont « mortes » (toujours inactives) ;
 *  - une cellule touche le bord gauche (resp. droit) si son polygone découpé a une arête de longueur > 0
 *    sur la droite x = 0 (resp. x = W).
 *
 * L'adjacence est calculée de façon générique, sans supposer le pavage « arête contre arête » :
 * chaque arête est subdivisée aux sommets d'autres cellules situés dans son intérieur (jonctions en T),
 * puis deux cellules sont adjacentes si elles possèdent un même segment élémentaire.
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  const PHI = (1 + Math.sqrt(5)) / 2;
  const EPS = 1e-9;   // tolérance des tests géométriques
  const SNAP = 1e-7;  // deux sommets à moins de ~SNAP sont identifiés
  let uidCounter = 0;

  // ------------------------------------------------------------------ outils polygonaux

  function signedArea(pts) {
    let s = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
  }

  function dedupe(pts) {
    const out = [];
    for (const p of pts) {
      const q = out[out.length - 1];
      if (!q || Math.abs(p[0] - q[0]) > EPS || Math.abs(p[1] - q[1]) > EPS) out.push(p);
    }
    while (out.length > 1) {
      const a = out[0], b = out[out.length - 1];
      if (Math.abs(a[0] - b[0]) <= EPS && Math.abs(a[1] - b[1]) <= EPS) out.pop();
      else break;
    }
    return out;
  }

  /** Découpe par le demi-plan sign·(p[axis] − val) ≥ 0 ; les points d'intersection sont posés exactement sur la droite. */
  function clipAxis(pts, axis, val, sign) {
    const out = [];
    for (let i = 0, n = pts.length; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const da = sign * (a[axis] - val), db = sign * (b[axis] - val);
      const ina = da >= -EPS, inb = db >= -EPS;
      if (ina) out.push(a);
      if (ina !== inb) {
        const t = da / (da - db);
        const q = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        q[axis] = val;
        out.push(q);
      }
    }
    return dedupe(out);
  }

  function clipRect(pts, W, H) {
    let q = clipAxis(pts, 0, 0, 1);
    if (q.length >= 3) q = clipAxis(q, 0, W, -1);
    if (q.length >= 3) q = clipAxis(q, 1, 0, 1);
    if (q.length >= 3) q = clipAxis(q, 1, H, -1);
    return q;
  }

  // ------------------------------------------------------------------ générateurs (polygones bruts)

  /** Grille carrée de `cols` colonnes ; le côté vaut W / cols. */
  function squareRaw(W, H, cols) {
    const s = W / cols, rows = Math.ceil(H / s - 1e-9);
    const polys = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x0 = c * s, x1 = (c + 1) * s, y0 = r * s, y1 = (r + 1) * s;
        polys.push([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      }
    }
    return polys;
  }

  /**
   * Hexagones réguliers « à plat » (arêtes horizontales en haut et en bas), d'aire ≈ s².
   * Les centres de la première et de la dernière colonne sont posés sur x = 0 et x = W :
   * les bords gauche et droit sont des droites coupant ces hexagones en deux (pas d'éclats).
   */
  function hexRaw(W, H, s) {
    const R0 = s * Math.sqrt(2 / (3 * Math.sqrt(3)));   // aire (3√3/2)R² = s²
    const m = Math.max(2, Math.round(W / (1.5 * R0)));
    const R = W / (1.5 * m);
    const dy = Math.sqrt(3) * R;
    const jmax = Math.ceil(H / dy) + 1;
    const polys = [];
    for (let i = -1; i <= m + 1; i++) {
      const cx = i * 1.5 * R, off = (i & 1) ? dy / 2 : 0;
      for (let j = -1; j <= jmax; j++) {
        const cy = j * dy + off;
        const poly = [];
        for (let k = 0; k < 6; k++) {
          const a = (k * Math.PI) / 3;
          poly.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]);
        }
        polys.push(poly);
      }
    }
    return polys;
  }

  /**
   * Triangles équilatéraux d'aire ≈ s², disposés en colonnes : les droites x = i·h du réseau sont verticales,
   * de sorte que les bords gauche et droit du cadre sont des lignes du réseau.
   */
  function triRaw(W, H, s) {
    const h0 = Math.pow(3, 0.25) * s;          // hauteur d'un triangle équilatéral d'aire s²
    const m = Math.max(2, Math.round(W / h0));
    const h = W / m, a = (2 * h) / Math.sqrt(3);
    const kmax = Math.ceil(H / a) + 1;
    const polys = [];
    for (let i = 0; i < m; i++) {
      const xL = i * h, xR = (i + 1) * h;
      const oL = (i & 1) ? 0.5 : 0, oR = ((i + 1) & 1) ? 0.5 : 0;
      const Lp = (k) => [xL, (k + oL) * a];
      const Rp = (k) => [xR, (k + oR) * a];
      for (let k = -2; k <= kmax; k++) {
        if (oL === 0) {
          polys.push([Lp(k), Rp(k), Lp(k + 1)]);
          polys.push([Rp(k), Rp(k + 1), Lp(k + 1)]);
        } else {
          polys.push([Lp(k), Rp(k + 1), Lp(k + 1)]);
          polys.push([Rp(k), Rp(k + 1), Lp(k)]);
        }
      }
    }
    return polys;
  }

  /**
   * Pavage de Penrose P3 décomposé en triangles de Robinson : triangles d'or (36°-72°-72°) et gnomons d'or
   * (108°-36°-36°), obtenus par subdivisions successives d'une « roue » de 10 triangles d'or.
   * Après n subdivisions, tous les triangles ont des côtés égaux de longueur ℓ ; l'aire moyenne vaut
   * ℓ²·(sin 36° + φ sin 108°) / (2(1 + φ)), proportions asymptotiques 1 : φ entre les deux types.
   * Rotation et léger décalage aléatoires (graine de session) ; les triangles hors du cadre sont élagués.
   */
  function penroseRaw(W, H, s, rand) {
    const avgCoef = (Math.sin(Math.PI / 5) + PHI * Math.sin((3 * Math.PI) / 5)) / (2 * (1 + PHI));
    const ell = s / Math.sqrt(avgCoef);
    const ox = (rand() - 0.5) * 0.2, oy = (rand() - 0.5) * 0.2, theta = rand() * 2 * Math.PI;
    const cx = W / 2 + ox, cy = H / 2 + oy;
    const reach = 0.5 * Math.hypot(W, H) + Math.hypot(ox, oy);
    const rhoNeeded = (reach / Math.cos(Math.PI / 10)) * 1.001;      // rayon inscrit du décagone ≥ reach
    const n = Math.max(0, Math.ceil(Math.log(rhoNeeded / ell) / Math.log(PHI)));
    const rho = ell * Math.pow(PHI, n);

    let tris = [];
    for (let i = 0; i < 10; i++) {
      const aB = ((2 * i - 1) * Math.PI) / 10 + theta, aC = ((2 * i + 1) * Math.PI) / 10 + theta;
      let B = [cx + rho * Math.cos(aB), cy + rho * Math.sin(aB)];
      let C = [cx + rho * Math.cos(aC), cy + rho * Math.sin(aC)];
      if (i % 2 === 0) { const t = B; B = C; C = t; }               // une sur deux en miroir
      tris.push([0, [cx, cy], B, C]);
    }
    const lerp = (A, B, t) => [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t];
    const outside = (A, B, C) =>
      Math.max(A[0], B[0], C[0]) < -EPS || Math.min(A[0], B[0], C[0]) > W + EPS ||
      Math.max(A[1], B[1], C[1]) < -EPS || Math.min(A[1], B[1], C[1]) > H + EPS;
    const g = 1 / PHI;
    for (let step = 0; step < n; step++) {
      const next = [];
      for (const [col, A, B, C] of tris) {
        if (col === 0) {
          const Pp = lerp(A, B, g);
          next.push([0, C, Pp, B], [1, Pp, C, A]);
        } else {
          const Q = lerp(B, A, g), R = lerp(B, C, g);
          next.push([1, R, C, A], [1, Q, R, B], [0, R, Q, A]);
        }
      }
      tris = next.filter((t) => !outside(t[1], t[2], t[3]));        // les descendants restent dans le parent
    }
    return tris.map((t) => [t[1], t[2], t[3]]);
  }

  // ------------------------------------------------------------------ construction du graphe

  function buildTiling(raw, W, H, keepFrac) {
    // 1) découpe et sélection des cellules vivantes
    const cells = [];
    for (const poly of raw) {
      const a0 = Math.abs(signedArea(poly));
      if (a0 < EPS) continue;
      const c = clipRect(poly, W, H);
      if (c.length < 3) continue;
      if (Math.abs(signedArea(c)) / a0 >= keepFrac) cells.push(c);
    }
    const n = cells.length;

    // 2) identification des sommets (quantification + voisinage 3×3 pour les erreurs d'arrondi)
    const vx = [], vy = [], vmap = new Map();
    const Q = 1 / SNAP, KEY = 67108864; // 2^26
    function vid(p) {
      const ix = Math.round(p[0] * Q), iy = Math.round(p[1] * Q);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const id = vmap.get((ix + dx) * KEY + (iy + dy));
          if (id !== undefined && Math.abs(vx[id] - p[0]) <= 2 * SNAP && Math.abs(vy[id] - p[1]) <= 2 * SNAP) return id;
        }
      }
      const id = vx.length;
      vx.push(p[0]);
      vy.push(p[1]);
      vmap.set(ix * KEY + iy, id);
      return id;
    }
    const cellV = cells.map((poly) => {
      const ids = [];
      for (const p of poly) {
        const id = vid(p);
        if (ids[ids.length - 1] !== id) ids.push(id);
      }
      if (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
      return ids;
    });

    // 3) grille grossière pour retrouver les sommets proches d'une arête
    const G = 0.02;
    const gw = Math.ceil(W / G) + 1, gh = Math.ceil(H / G) + 1;
    const bucket = Array.from({ length: gw * gh }, () => []);
    const gxOf = (x) => Math.min(gw - 1, Math.max(0, Math.floor(x / G)));
    const gyOf = (y) => Math.min(gh - 1, Math.max(0, Math.floor(y / G)));
    for (let id = 0; id < vx.length; id++) bucket[gxOf(vx[id]) + gw * gyOf(vy[id])].push(id);

    // 4) segments élémentaires → cellules qui les bordent
    const BIGV = 4194304; // 2^22 > nombre de sommets
    const segMap = new Map();
    let tJunctions = 0;
    const addSeg = (a, b, c) => {
      const key = a < b ? a * BIGV + b : b * BIGV + a;
      let L = segMap.get(key);
      if (!L) segMap.set(key, (L = []));
      L.push(c);
    };
    for (let c = 0; c < n; c++) {
      const ids = cellV[c], k = ids.length;
      for (let e = 0; e < k; e++) {
        const u = ids[e], v = ids[(e + 1) % k];
        const ux = vx[u], uy = vy[u], ex = vx[v] - ux, ey = vy[v] - uy;
        const len2 = ex * ex + ey * ey;
        if (len2 < EPS * EPS) continue;
        const inner = [];
        const x0 = gxOf(Math.min(ux, vx[v]) - SNAP), x1 = gxOf(Math.max(ux, vx[v]) + SNAP);
        const y0 = gyOf(Math.min(uy, vy[v]) - SNAP), y1 = gyOf(Math.max(uy, vy[v]) + SNAP);
        for (let gy = y0; gy <= y1; gy++) {
          for (let gx = x0; gx <= x1; gx++) {
            for (const w of bucket[gx + gw * gy]) {
              if (w === u || w === v) continue;
              const wx = vx[w] - ux, wy = vy[w] - uy;
              const t = (wx * ex + wy * ey) / len2;
              if (t <= 1e-9 || t >= 1 - 1e-9) continue;
              const cross = wx * ey - wy * ex;
              if (cross * cross > 1e-14 * len2) continue;       // distance à la droite > 1e-7
              inner.push([t, w]);
            }
          }
        }
        if (inner.length) {
          tJunctions++;
          inner.sort((p, q) => p[0] - q[0]);
        }
        let prev = u;
        for (const [, w] of inner) { addSeg(prev, w, c); prev = w; }
        addSeg(prev, v, c);
      }
    }

    // 5) paires adjacentes (dédoublonnées) puis format CSR
    const BIGC = 2097152; // 2^21 > nombre de cellules
    const pairs = new Set();
    let overlaps = 0;
    for (const L of segMap.values()) {
      if (L.length > 2) overlaps++;
      for (let i = 0; i < L.length; i++) {
        for (let j = i + 1; j < L.length; j++) {
          const a = L[i], b = L[j];
          if (a !== b) pairs.add(a < b ? a * BIGC + b : b * BIGC + a);
        }
      }
    }
    const deg = new Int32Array(n);
    for (const key of pairs) { deg[Math.floor(key / BIGC)]++; deg[key % BIGC]++; }
    const adjStart = new Int32Array(n + 1);
    for (let c = 0; c < n; c++) adjStart[c + 1] = adjStart[c] + deg[c];
    const fill = adjStart.slice(0, n);
    const adjList = new Int32Array(adjStart[n]);
    for (const key of pairs) {
      const a = Math.floor(key / BIGC), b = key % BIGC;
      adjList[fill[a]++] = b;
      adjList[fill[b]++] = a;
    }

    // 6) contact de longueur > 0 avec les bords gauche et droit
    const left = new Uint8Array(n), right = new Uint8Array(n);
    for (let c = 0; c < n; c++) {
      const poly = cells[c];
      for (let i = 0, k = poly.length; i < k; i++) {
        const p = poly[i], q = poly[(i + 1) % k];
        if (Math.abs(p[1] - q[1]) <= 1e-7) continue;
        if (Math.abs(p[0]) <= 1e-7 && Math.abs(q[0]) <= 1e-7) left[c] = 1;
        if (Math.abs(p[0] - W) <= 1e-7 && Math.abs(q[0] - W) <= 1e-7) right[c] = 1;
      }
    }

    return {
      uid: ++uidCounter, n, W, H, polys: cells, adjStart, adjList, left, right,
      stats: { vertices: vx.length, edges: pairs.size, tJunctions, overlaps, rawCells: raw.length }
    };
  }

  /**
   * Crée un pavage à partir d'une spécification { type: 'square'|'hex'|'tri'|'penrose', cols?, s? }.
   * `rand` ne sert qu'au pavage de Penrose (rotation et décalage).
   */
  function create(spec, W, H, keepFrac, rand) {
    let raw;
    switch (spec.type) {
      case 'square': raw = squareRaw(W, H, spec.cols); break;
      case 'hex': raw = hexRaw(W, H, spec.s); break;
      case 'tri': raw = triRaw(W, H, spec.s); break;
      case 'penrose': raw = penroseRaw(W, H, spec.s, rand || Math.random); break;
      default: throw new Error('Pavage inconnu : ' + spec.type);
    }
    const t = buildTiling(raw, W, H, keepFrac);
    t.type = spec.type;
    t.label = spec.type === 'square' ? 'carre_' + spec.cols : spec.type;
    return t;
  }

  P.Tilings = { create, PHI, _test: { signedArea, clipRect, squareRaw, hexRaw, triRaw, penroseRaw, buildTiling } };
})(typeof window !== 'undefined' ? window : globalThis);
