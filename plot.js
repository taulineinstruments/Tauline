/* Tauline — dependency-free log-log SVG plotting for Allan deviation curves. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  function el(name, attrs, parent) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function sup(n) { const m = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' }; return String(n).split('').map(c => m[c] || c).join(''); }

  /**
   * series: [{x:[], y:[], color, width?, dash?, markers?, err?:[] (fractional), label}]
   */
  function logLog(svg, series, opts) {
    opts = opts || {};
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const W = 640, H = 420, L = 64, R = 14, T = 14, B = 46;
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const s of series) {
      if (s.noScale) continue;
      for (let i = 0; i < s.x.length; i++) {
        const x = s.x[i], y = s.y[i];
        if (!(x > 0 && y > 0)) continue;
        xmin = Math.min(xmin, x); xmax = Math.max(xmax, x);
        const e = s.err ? s.err[i] : 0;
        ymin = Math.min(ymin, y * Math.max(1 - e, 0.2)); ymax = Math.max(ymax, y * (1 + e));
      }
    }
    if (!isFinite(xmin)) { el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, svg).textContent = 'No data'; return; }
    const lx0 = Math.floor(Math.log10(xmin)), lx1 = Math.ceil(Math.log10(xmax));
    const ly0 = Math.floor(Math.log10(ymin)), ly1 = Math.max(Math.ceil(Math.log10(ymax)), ly0 + 1);
    const X = v => L + (Math.log10(v) - lx0) / (lx1 - lx0) * (W - L - R);
    const Y = v => T + (ly1 - Math.log10(v)) / (ly1 - ly0) * (H - T - B);
    const g = el('g', {}, svg);
    for (let d = lx0; d <= lx1; d++) {
      for (let k = 1; k < 10; k++) { const v = k * Math.pow(10, d); if (Math.log10(v) > lx1) break; el('line', { x1: X(v), x2: X(v), y1: T, y2: H - B, class: 'grid', 'stroke-width': k === 1 ? 1 : 0.5 }, g); }
      el('text', { x: X(Math.pow(10, d)), y: H - B + 16, 'text-anchor': 'middle' }, g).textContent = '10' + sup(d);
    }
    for (let d = ly0; d <= ly1; d++) {
      for (let k = 1; k < 10; k++) { const v = k * Math.pow(10, d); if (Math.log10(v) > ly1) break; el('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'grid', 'stroke-width': k === 1 ? 1 : 0.5 }, g); }
      el('text', { x: L - 6, y: Y(Math.pow(10, d)) + 4, 'text-anchor': 'end' }, g).textContent = '10' + sup(d);
    }
    el('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'none', class: 'axis' }, g);
    el('text', { x: (L + W - R) / 2, y: H - 8, 'text-anchor': 'middle' }, g).textContent = opts.xlabel || 'τ (s)';
    const yl = el('text', { x: 14, y: (T + H - B) / 2, 'text-anchor': 'middle', transform: `rotate(-90 14 ${(T + H - B) / 2})` }, g);
    yl.textContent = opts.ylabel || 'σ(τ)';
    const clip = el('clipPath', { id: svg.id + '-clip' }, svg); el('rect', { x: L, y: T, width: W - L - R, height: H - T - B }, clip);
    const plotG = el('g', { 'clip-path': `url(#${svg.id}-clip)` }, svg);
    for (const s of series) {
      const pts = [];
      for (let i = 0; i < s.x.length; i++) if (s.x[i] > 0 && s.y[i] > 0) pts.push([X(s.x[i]), Y(s.y[i]), i]);
      if (!pts.length) continue;
      if (s.err) for (const [px, , i] of pts) {
        const lo = s.y[i] * Math.max(1 - s.err[i], 1e-3), hi = s.y[i] * (1 + s.err[i]);
        el('line', { x1: px, x2: px, y1: Y(hi), y2: Y(lo), stroke: s.color, 'stroke-opacity': 0.35, 'stroke-width': 1 }, plotG);
      }
      el('polyline', { points: pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' '), fill: 'none', stroke: s.color, 'stroke-width': s.width || 1.6, 'stroke-dasharray': s.dash || '', 'stroke-opacity': s.opacity || 1 }, plotG);
      if (s.markers) for (const [px, py] of pts) el('circle', { cx: px, cy: py, r: 2.2, fill: s.color }, plotG);
    }
    // legend
    const leg = series.filter(s => s.label);
    leg.forEach((s, i) => {
      const y = T + 12 + i * 15, x = W - R - 150;
      el('line', { x1: x, x2: x + 18, y1: y - 4, y2: y - 4, stroke: s.color, 'stroke-width': 2, 'stroke-dasharray': s.dash || '' }, svg);
      el('text', { x: x + 24, y }, svg).textContent = s.label;
    });
  }
  root.TauPlot = { logLog };
})(window);
