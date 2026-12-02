/*
 * Rendu au pixel près par « carte d'étiquettes » : chaque pixel physique du cadre est attribué une fois pour
 * toutes à la cellule qui contient son centre (balayage par lignes de polygones convexes). Une cellule est
 * ensuite repeinte en écrivant directement ses pixels dans un ImageData, puis en ne transférant que son
 * rectangle englobant (putImageData avec rectangle « sale »).
 * Avantages : aucun anticrénelage, donc aucune ligne grise parasite entre deux cellules de même couleur
 * (deux cellules blanches voisines fusionnent visuellement) ; coût par image proportionnel au nombre de
 * cellules modifiées.
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

  /** Couleur '#rrggbb' → mot 32 bits RGBA dans l'ordre mémoire d'ImageData. */
  function rgba32(hex) {
    const v = parseInt(hex.slice(1), 16);
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
    return LITTLE_ENDIAN
      ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
      : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
  }
  const BLACK = rgba32('#000000'), WHITE = rgba32('#ffffff');

  /**
   * Carte d'étiquettes d'un pavage pour un cadre de Wd × Hd pixels physiques.
   * Renvoie la liste des pixels de chaque cellule (format CSR), les pixels morts et les rectangles englobants.
   */
  function rasterize(tiling, Wd, Hd) {
    const n = tiling.n, kx = Wd / tiling.W, ky = Hd / tiling.H;
    const label = new Int32Array(Wd * Hd).fill(-1);
    let xs = new Float64Array(8), ys = new Float64Array(8);
    for (let c = 0; c < n; c++) {
      const pts = tiling.polys[c], m = pts.length;
      if (m > xs.length) { xs = new Float64Array(m); ys = new Float64Array(m); }
      let ymin = Infinity, ymax = -Infinity;
      for (let i = 0; i < m; i++) {
        xs[i] = pts[i][0] * kx; ys[i] = pts[i][1] * ky;
        if (ys[i] < ymin) ymin = ys[i];
        if (ys[i] > ymax) ymax = ys[i];
      }
      const r0 = Math.max(0, Math.ceil(ymin - 0.5)), r1 = Math.min(Hd - 1, Math.floor(ymax - 0.5));
      for (let py = r0; py <= r1; py++) {
        const yc = py + 0.5;
        let xl = Infinity, xr = -Infinity;
        for (let i = 0; i < m; i++) {
          const j = i + 1 === m ? 0 : i + 1;
          const ya = ys[i], yb = ys[j];
          if ((ya <= yc && yc <= yb) || (yb <= yc && yc <= ya)) {
            if (ya === yb) {
              xl = Math.min(xl, xs[i], xs[j]); xr = Math.max(xr, xs[i], xs[j]);
            } else {
              const x = xs[i] + ((yc - ya) * (xs[j] - xs[i])) / (yb - ya);
              if (x < xl) xl = x;
              if (x > xr) xr = x;
            }
          }
        }
        if (xl > xr) continue;
        const p0 = Math.max(0, Math.ceil(xl - 0.5)), p1 = Math.min(Wd - 1, Math.floor(xr - 0.5));
        const base = py * Wd;
        for (let px = p0; px <= p1; px++) if (label[base + px] === -1) label[base + px] = c; // bords : premier arrivé
      }
    }
    const pixStart = new Int32Array(n + 1);
    let dead = 0;
    for (let i = 0; i < label.length; i++) { const c = label[i]; if (c >= 0) pixStart[c + 1]++; else dead++; }
    for (let c = 0; c < n; c++) pixStart[c + 1] += pixStart[c];
    const fill = pixStart.slice(0, n);
    const pixList = new Int32Array(pixStart[n]);
    const deadList = new Int32Array(dead);
    const bbox = new Int32Array(4 * n);
    for (let c = 0; c < n; c++) { bbox[4 * c] = Wd; bbox[4 * c + 1] = Hd; bbox[4 * c + 2] = -1; bbox[4 * c + 3] = -1; }
    let d = 0;
    for (let py = 0, i = 0; py < Hd; py++) {
      for (let px = 0; px < Wd; px++, i++) {
        const c = label[i];
        if (c < 0) { deadList[d++] = i; continue; }
        pixList[fill[c]++] = i;
        const b = 4 * c;
        if (px < bbox[b]) bbox[b] = px;
        if (py < bbox[b + 1]) bbox[b + 1] = py;
        if (px > bbox[b + 2]) bbox[b + 2] = px;
        if (py > bbox[b + 3]) bbox[b + 3] = py;
      }
    }
    return { Wd, Hd, pixStart, pixList, deadList, bbox };
  }

  /** Écrit l'état complet (cellules + pixels morts) dans un tampon 32 bits. */
  function writeState(buf, r, state, onCol, offCol) {
    const { pixStart, pixList, deadList } = r;
    const n = pixStart.length - 1;
    for (let c = 0; c < n; c++) {
      const col = state[c] ? onCol : offCol;
      for (let k = pixStart[c], e = pixStart[c + 1]; k < e; k++) buf[pixList[k]] = col;
    }
    for (let k = 0; k < deadList.length; k++) buf[deadList[k]] = offCol;
  }

  function paintCell(buf, r, c, col) {
    const { pixStart, pixList } = r;
    for (let k = pixStart[c], e = pixStart[c + 1]; k < e; k++) buf[pixList[k]] = col;
  }

  class Renderer {
    constructor(canvas, cfg) {
      this.canvas = canvas;
      this.cfg = cfg;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.cache = new Map();         // rasters récents (au plus 2 : coût mémoire)
      this.cw = this.ch = 0;
      this.dpr = 0;
      this.colOn = WHITE; this.colOff = BLACK;
      this.colHighlight = rgba32(cfg.COLORS.highlight);
    }

    /** Adapte le canevas à la fenêtre ; renvoie true si les dimensions ont changé. */
    layout() {
      const vw = window.innerWidth, vh = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, this.cfg.MAX_DPR);
      const cw = Math.round(vw * dpr), ch = Math.round(vh * dpr);
      if (cw === this.cw && ch === this.ch && dpr === this.dpr) return false;
      this.cw = cw; this.ch = ch; this.dpr = dpr;
      this.canvas.width = cw; this.canvas.height = ch;
      this.canvas.style.width = vw + 'px';
      this.canvas.style.height = vh + 'px';
      const A = this.cfg.ASPECT;
      const Hcss = Math.floor(Math.min(vh * this.cfg.FRAME_FRAC_H, (vw * this.cfg.FRAME_FRAC_W) / A));
      this.Hd = Math.max(60, Math.round(Hcss * dpr));
      this.Wd = Math.round(this.Hd * A);
      this.ox = Math.round((cw - this.Wd) / 2);
      this.oy = Math.round((ch - this.Hd) / 2);
      this.img = this.ctx.createImageData(this.Wd, this.Hd);
      this.buf = new Uint32Array(this.img.data.buffer);
      this.maskCanvas = null;
      this.cache.clear();
      return true;
    }

    /** Sélectionne le pavage et la palette de l'essai à venir (calcule la carte d'étiquettes si besoin). */
    use(tiling, invert) {
      this.layout();
      const key = tiling.uid + '@' + this.Wd + 'x' + this.Hd;
      let r = this.cache.get(key);
      if (!r) {
        r = rasterize(tiling, this.Wd, this.Hd);
        this.cache.set(key, r);
        while (this.cache.size > 2) this.cache.delete(this.cache.keys().next().value);
      }
      this.r = r;
      this.colOn = invert ? BLACK : WHITE;
      this.colOff = invert ? WHITE : BLACK;
    }

    fillScreen(color) {
      this.ctx.fillStyle = color;
      this.ctx.fillRect(0, 0, this.cw, this.ch);
    }

    /** Fond gris + barres bleues marquant les bords à relier. */
    drawFrameBackground() {
      const ctx = this.ctx;
      this.fillScreen(this.cfg.COLORS.background);
      const bw = Math.max(3, Math.round(this.cfg.EDGE_BAR_CSS_PX * this.dpr));
      ctx.fillStyle = this.cfg.COLORS.edge;
      ctx.fillRect(this.ox - bw, this.oy, bw, this.Hd);
      ctx.fillRect(this.ox + this.Wd, this.oy, bw, this.Hd);
    }

    writeState(state) { writeState(this.buf, this.r, state, this.colOn, this.colOff); }

    writeCells(list, state) {
      for (const c of list) paintCell(this.buf, this.r, c, state[c] ? this.colOn : this.colOff);
    }

    highlightCells(list) {
      for (const c of list) paintCell(this.buf, this.r, c, this.colHighlight);
    }

    flushAll() { this.ctx.putImageData(this.img, this.ox, this.oy); }

    /** Transfère uniquement les rectangles englobants des cellules modifiées. */
    flushCells(list) {
      if (list.length > 32) { this.flushAll(); return; }
      const bb = this.r.bbox;
      for (const c of list) {
        const b = 4 * c;
        if (bb[b + 2] < 0) continue;
        this.ctx.putImageData(this.img, this.ox, this.oy, bb[b], bb[b + 1], bb[b + 2] - bb[b] + 1, bb[b + 3] - bb[b + 1] + 1);
      }
    }

    /** Prépare (hors chronométrie) un masque de bruit binaire à 50 % couvrant tout l'écran. */
    prepareMask(rand) {
      if (!this.maskCanvas || this.maskCanvas.width !== this.cw || this.maskCanvas.height !== this.ch) {
        this.maskCanvas = document.createElement('canvas');
        this.maskCanvas.width = this.cw;
        this.maskCanvas.height = this.ch;
        this.maskCtx = this.maskCanvas.getContext('2d');
        this.maskImg = this.maskCtx.createImageData(this.cw, this.ch);
        this.maskBuf = new Uint32Array(this.maskImg.data.buffer);
      }
      const g = Math.max(1, Math.round(this.cfg.MASK_GRAIN_CSS_PX * this.dpr));
      const W = this.cw, H = this.ch, buf = this.maskBuf;
      for (let by = 0; by < H; by += g) {
        const yEnd = Math.min(by + g, H);
        for (let bx = 0; bx < W; bx += g) {
          const col = rand() < 0.5 ? BLACK : WHITE;
          const xEnd = Math.min(bx + g, W);
          for (let y = by; y < yEnd; y++) {
            const row = y * W;
            for (let x = bx; x < xEnd; x++) buf[row + x] = col;
          }
        }
      }
      this.maskCtx.putImageData(this.maskImg, 0, 0);
    }

    /** Écran post-arrêt : noir uni (vague 8) ou masque (vague 9) — simple copie GPU, sans calcul. */
    showPost(kind) {
      if (kind === 'mask' && this.maskCanvas) this.ctx.drawImage(this.maskCanvas, 0, 0);
      else this.fillScreen('#000000');
    }
  }

  /**
   * Dessin statique d'un pavage dans un petit canevas (aperçus des consignes).
   * cssW : largeur totale en pixels CSS, barres bleues comprises.
   */
  function drawStatic(canvas, tiling, state, opts) {
    const cfg = opts.cfg;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bar = Math.max(2, Math.round(5 * dpr));
    const Wtot = Math.round(opts.cssW * dpr);
    const Wd = Wtot - 2 * bar, Hd = Math.round(Wd / cfg.ASPECT);
    canvas.width = Wtot; canvas.height = Hd;
    canvas.style.width = Wtot / dpr + 'px';
    canvas.style.height = Hd / dpr + 'px';
    const ctx = canvas.getContext('2d');
    const r = rasterize(tiling, Wd, Hd);
    const img = ctx.createImageData(Wd, Hd);
    const buf = new Uint32Array(img.data.buffer);
    const on = opts.invert ? BLACK : WHITE, off = opts.invert ? WHITE : BLACK;
    writeState(buf, r, state, on, off);
    if (opts.highlight) for (const c of opts.highlight) paintCell(buf, r, c, rgba32(cfg.COLORS.highlight));
    ctx.fillStyle = cfg.COLORS.edge;
    ctx.fillRect(0, 0, bar, Hd);
    ctx.fillRect(Wtot - bar, 0, bar, Hd);
    ctx.putImageData(img, bar, 0);
    return { r, ctx, img, buf, bar, Wd, Hd, on, off };
  }

  P.Render = { Renderer, rasterize, drawStatic, rgba32, writeState, paintCell, BLACK, WHITE };
})(typeof window !== 'undefined' ? window : globalThis);
