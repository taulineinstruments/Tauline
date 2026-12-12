/*!
 * Tauline IMU Noise Analyzer — numerical core (allan-core.js)
 * Copyright (c) 2026 Tauline Instruments. All rights reserved.
 *
 * Pure functions, no DOM access. Works in browsers and in any JS engine.
 * Internal units are SI: gyroscope rate in rad/s, accelerometer specific force in m/s^2,
 * time in seconds. See docs/TECHNICAL.md for equations and references.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AllanCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const G0 = 9.80665;               // standard gravity, m/s^2
  const DEG = Math.PI / 180;        // rad per degree
  const BI_FACTOR = Math.sqrt(2 * Math.LN2 / Math.PI); // 0.6643 — flicker floor: sigma_min = 0.664 B

  /* ------------------------------------------------------------------ parsing */

  /**
   * Parse delimited numeric text (CSV / TSV / whitespace / semicolon).
   * Lines beginning with '#' or '%' are ignored. A header row is detected
   * automatically if its first non-empty line is not fully numeric.
   * @returns {{headers:string[], columns:Float64Array[], rows:number, delimiter:string, badRows:number}}
   */
  function parseDelimited(text) {
    if (typeof text !== 'string') throw new TypeError('parseDelimited expects a string');
    const lines = text.split(/\r?\n/);
    let i = 0;
    while (i < lines.length && (lines[i].trim() === '' || /^\s*#/.test(lines[i]))) i++;
    if (i >= lines.length) throw new Error('File contains no data rows.');
    const first = lines[i];
    const delimiter = detectDelimiter(first);
    const splitter = delimiter === 'ws' ? /\s+/ : delimiter;
    const firstCells = first.trim().split(splitter);
    const isHeader = firstCells.some(c => c.trim() !== '' && !isFinite(Number(c)));
    let headers;
    if (isHeader) { headers = firstCells.map((h, k) => h.trim().replace(/^"|"$/g, '') || ('col' + k)); i++; }
    else headers = firstCells.map((_, k) => 'col' + k);
    const nCols = headers.length;
    // first pass: count candidate rows to size typed arrays
    const cols = [];
    for (let c = 0; c < nCols; c++) cols.push(new Float64Array(lines.length - i));
    // Non-numeric cells (e.g. a ROS frame_id column) become NaN; a row is rejected only if it
    // is short or has no numeric cell at all. Columns are flagged numeric if >= 99% finite.
    let r = 0, bad = 0;
    const finiteCount = new Array(nCols).fill(0);
    for (; i < lines.length; i++) {
      const line = lines[i];
      if (line.length === 0 || /^\s*$/.test(line) || /^\s*#/.test(line)) continue;
      const cells = line.trim().split(splitter);
      if (cells.length < nCols) { bad++; continue; }
      let any = false;
      for (let c = 0; c < nCols; c++) {
        const s = cells[c];
        const v = s === '' ? NaN : Number(s);
        cols[c][r] = v;
        if (isFinite(v)) { any = true; finiteCount[c]++; }
      }
      if (any) r++; else bad++; // a rejected row is overwritten by the next one
    }
    if (r < 3) throw new Error('Fewer than 3 valid numeric rows found.');
    const numeric = finiteCount.map(f => f >= 0.99 * r);
    if (!numeric.some(Boolean)) throw new Error('No numeric columns found.');
    return { headers, columns: cols.map(a => a.slice(0, r)), numeric, rows: r, delimiter: delimiter === 'ws' ? 'whitespace' : delimiter, badRows: bad };
  }

  function detectDelimiter(line) {
    const counts = { ',': (line.match(/,/g) || []).length, ';': (line.match(/;/g) || []).length, '\t': (line.match(/\t/g) || []).length };
    let best = 'ws', n = 0;
    for (const d in counts) if (counts[d] > n) { n = counts[d]; best = d; }
    return best;
  }

  /* ------------------------------------------------------------ timing tools */

  function median(arr) {
    const a = Float64Array.from(arr).sort();
    const n = a.length;
    if (n === 0) return NaN;
    return n % 2 ? a[(n - 1) >> 1] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
  }

  /**
   * Guess the time-column unit (s, ms, us, ns) such that the implied sample rate
   * lies in a plausible IMU range [1 Hz, 20 kHz]. Returns scale to seconds.
   */
  function guessTimeScale(t) {
    const n = Math.min(t.length, 20001);
    const d = new Float64Array(n - 1);
    for (let k = 1; k < n; k++) d[k - 1] = t[k] - t[k - 1];
    const md = median(d);
    if (!(md > 0)) throw new Error('Time column is not strictly increasing.');
    const scales = [[1, 's'], [1e-3, 'ms'], [1e-6, 'us'], [1e-9, 'ns']];
    for (const [s, name] of scales) { const fs = 1 / (md * s); if (fs >= 1 && fs <= 20000) return { scale: s, unit: name }; }
    return { scale: 1, unit: 's' };
  }

  /**
   * Analyse timestamps (in seconds). Reports median interval, jitter and gaps.
   */
  function timingDiagnostics(tSec) {
    const n = tSec.length;
    const d = new Float64Array(n - 1);
    let nonMono = 0;
    for (let k = 1; k < n; k++) { d[k - 1] = tSec[k] - tSec[k - 1]; if (d[k - 1] <= 0) nonMono++; }
    const md = median(d);
    let s2 = 0, gaps = 0, missing = 0;
    for (let k = 0; k < d.length; k++) {
      s2 += (d[k] - md) * (d[k] - md);
      if (d[k] > 1.5 * md) { gaps++; missing += Math.round(d[k] / md) - 1; }
    }
    const jitter = Math.sqrt(s2 / d.length) / md;
    return { dt: md, fs: 1 / md, jitterRel: jitter, gaps, missingSamples: missing, nonMonotonic: nonMono, duration: tSec[n - 1] - tSec[0] };
  }

  /* --------------------------------------------------------- Allan deviation */

  /**
   * Log-spaced integer cluster sizes m in [1, floor((n-1)/2)].
   */
  function clusterSizes(n, perDecade) {
    perDecade = perDecade || 10;
    const mMax = Math.floor((n - 1) / 2);
    if (mMax < 1) throw new Error('Need at least 3 samples.');
    const out = [];
    let last = 0;
    const steps = Math.ceil(Math.log10(mMax) * perDecade) + 1;
    for (let i = 0; i <= steps; i++) {
      const m = Math.round(Math.pow(10, i / perDecade));
      if (m > last && m <= mMax) { out.push(m); last = m; }
    }
    if (out[out.length - 1] !== mMax && mMax > last) out.push(mMax);
    return out;
  }

  /**
   * Integrate rate samples y (uniform interval dt) to "phase" theta, after removing the mean.
   * theta[0] = 0, theta[k] = dt * sum_{j<k} (y[j] - mean). Length n+1.
   * Mean removal leaves Allan variance unchanged exactly (second differences cancel
   * linear terms) but greatly reduces floating-point cancellation.
   */
  function integrate(y, dt) {
    const n = y.length;
    let mean = 0;
    for (let k = 0; k < n; k++) mean += y[k];
    mean /= n;
    const th = new Float64Array(n + 1);
    let acc = 0, comp = 0; // Kahan-compensated cumulative sum
    for (let k = 0; k < n; k++) {
      const v = (y[k] - mean) * dt - comp;
      const t = acc + v;
      comp = (t - acc) - v;
      acc = t;
      th[k + 1] = acc;
    }
    return th;
  }

  /**
   * Overlapping Allan variance for one cluster size m using phase data theta.
   * AVAR(tau) = 1 / (2 tau^2 (N - 2m)) * sum_{k=0}^{N-2m-1} (theta[k+2m] - 2 theta[k+m] + theta[k])^2
   * where N = theta.length = n + 1 and tau = m dt.   (IEEE Std 1139 / Riley NIST SP 1065 eq. 11)
   */
  function oavarAt(theta, m, dt) {
    const N = theta.length;
    const terms = N - 2 * m;
    if (terms < 1) return NaN;
    let s = 0;
    for (let k = 0; k < terms; k++) {
      const v = theta[k + 2 * m] - 2 * theta[k + m] + theta[k];
      s += v * v;
    }
    const tau = m * dt;
    return s / (2 * tau * tau * terms);
  }

  /**
   * Full overlapping Allan deviation curve.
   * @param {ArrayLike<number>} y  rate samples (rad/s or m/s^2)
   * @param {number} dt sample interval in seconds (>0)
   * @param {{perDecade?:number, ms?:number[]}} [opts]
   * @returns {{tau:Float64Array, adev:Float64Array, avar:Float64Array, relErr:Float64Array, m:Int32Array, n:number}}
   *   relErr is the approximate 1-sigma fractional uncertainty of ADEV: 1/sqrt(2(n/m - 1))
   *   (IEEE Std 952-1997 Annex C, conservative for the overlapping estimator).
   */
  function allanDeviation(y, dt, opts) {
    opts = opts || {};
    if (!(dt > 0) || !isFinite(dt)) throw new RangeError('dt must be a positive finite number');
    const n = y.length;
    for (let k = 0; k < n; k++) if (!isFinite(y[k])) throw new RangeError('Data contains NaN/Inf at index ' + k);
    let ms = opts.ms || clusterSizes(n, opts.perDecade);
    // Optional cap on tau. Points with tau close to the record length rest on one or two
    // independent clusters and are dominated by estimation noise; a cap of T/10 keeps
    // >= ~10 independent clusters per point.
    if (opts.maxTau > 0) { const capped = ms.filter(m => m * dt <= opts.maxTau); if (capped.length >= 2) ms = capped; }
    const theta = integrate(y, dt);
    const L = ms.length;
    const tau = new Float64Array(L), avar = new Float64Array(L), adev = new Float64Array(L), rel = new Float64Array(L), mArr = new Int32Array(L);
    for (let i = 0; i < L; i++) {
      const m = ms[i];
      mArr[i] = m;
      tau[i] = m * dt;
      avar[i] = oavarAt(theta, m, dt);
      adev[i] = Math.sqrt(avar[i]);
      rel[i] = 1 / Math.sqrt(Math.max(2 * (n / m - 1), 1e-12));
    }
    return { tau, adev, avar, relErr: rel, m: mArr, n };
  }

  /** Reference implementation: NON-overlapping Allan variance computed directly from cluster averages. Used for cross-checks. */
  function avarNonOverlapping(y, dt, m) {
    const K = Math.floor(y.length / m);
    if (K < 2) return NaN;
    const means = new Float64Array(K);
    for (let k = 0; k < K; k++) { let s = 0; for (let j = 0; j < m; j++) s += y[k * m + j]; means[k] = s / m; }
    let s = 0;
    for (let k = 0; k < K - 1; k++) { const d = means[k + 1] - means[k]; s += d * d; }
    return s / (2 * (K - 1));
  }

  /* ------------------------------------------------------------ noise model */

  /**
   * IEEE Std 952 / 647 noise model. Allan variance is the sum of independent terms:
   *   Q  quantization            sigma^2 = 3 Q^2 / tau^2
   *   N  white rate (ARW / VRW)   sigma^2 = N^2 / tau
   *   B  bias instability         sigma^2 ~= (2 ln2 / pi) B^2     (plateau approximation)
   *   K  rate random walk         sigma^2 = K^2 tau / 3
   *   R  rate ramp               sigma^2 = R^2 tau^2 / 2
   */
  const TERMS = ['Q', 'N', 'B', 'K', 'R'];
  const BASIS = [
    t => 3 / (t * t),
    t => 1 / t,
    t => 2 * Math.LN2 / Math.PI,
    t => t / 3,
    t => t * t / 2,
  ];

  function modelAvar(coef, tau) {
    let s = 0;
    for (let j = 0; j < 5; j++) { const c = coef[TERMS[j]] || 0; s += c * c * BASIS[j](tau); }
    return s;
  }
  function modelAdev(coef, tau) { return Math.sqrt(modelAvar(coef, tau)); }

  /** Solve small dense linear system A x = b (Gaussian elimination, partial pivoting). Returns null if singular. */
  function solve(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-14) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = c + 1; r < n; r++) {
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = M[r][n];
      for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
      x[r] = s / M[r][r];
    }
    return x;
  }

  /**
   * Fit the five-term model to a measured Allan variance curve by weighted, non-negative
   * least squares on the RELATIVE residual (model - avar)/avar, weighted by 1/sigma_rel(AVAR).
   * Non-negativity of the variance coefficients c_j = X_j^2 is enforced by exhaustive
   * active-set enumeration (2^5 - 1 = 31 subsets), which yields the exact NNLS optimum.
   * @param {{tau:ArrayLike<number>, avar:ArrayLike<number>, relErr?:ArrayLike<number>}} curve
   * @param {{terms?:string[], tauMin?:number, tauMax?:number}} [opts]
   * @returns {{coef:Object, residualRms:number, usedTerms:string[], points:number}}
   */
  function fitNoiseModel(curve, opts) {
    opts = opts || {};
    const allowed = opts.terms || TERMS;
    const rows = [];
    for (let i = 0; i < curve.tau.length; i++) {
      const t = curve.tau[i], a = curve.avar[i];
      if (!(a > 0) || !isFinite(a)) continue;
      if (opts.tauMin && t < opts.tauMin) continue;
      if (opts.tauMax && t > opts.tauMax) continue;
      const relAdev = curve.relErr ? curve.relErr[i] : 0.1;
      const w = 1 / Math.max(2 * relAdev, 1e-3); // AVAR fractional error ~ 2x ADEV fractional error
      rows.push({ t, a, w });
    }
    if (rows.length < 2) throw new Error('Not enough valid points to fit the noise model.');
    const idx = allowed.map(n => TERMS.indexOf(n)).filter(j => j >= 0);
    let best = null;
    const nSub = 1 << idx.length;
    for (let mask = 1; mask < nSub; mask++) {
      const cols = idx.filter((_, b) => mask & (1 << b));
      if (cols.length > rows.length) continue;
      // design matrix with column scaling for conditioning
      const X = rows.map(r => cols.map(j => r.w * BASIS[j](r.t) / r.a));
      const y = rows.map(r => r.w);
      const scale = cols.map((_, c) => Math.sqrt(X.reduce((s, row) => s + row[c] * row[c], 0)) || 1);
      const Xs = X.map(row => row.map((v, c) => v / scale[c]));
      const AtA = cols.map((_, p) => cols.map((_, q) => Xs.reduce((s, row) => s + row[p] * row[q], 0)));
      const Atb = cols.map((_, p) => Xs.reduce((s, row, i) => s + row[p] * y[i], 0));
      const z = solve(AtA, Atb);
      if (!z) continue;
      const c = z.map((v, k) => v / scale[k]);
      if (c.some(v => v < 0)) continue;
      let res = 0;
      for (let i = 0; i < rows.length; i++) {
        let mdl = 0;
        for (let k = 0; k < cols.length; k++) mdl += c[k] * BASIS[cols[k]](rows[i].t);
        const e = rows[i].w * (mdl - rows[i].a) / rows[i].a;
        res += e * e;
      }
      if (!best || res < best.res - 1e-15 * Math.max(1, best.res)) best = { res, cols, c };
    }
    if (!best) throw new Error('Noise-model fit failed (no feasible non-negative solution).');
    const coef = { Q: 0, N: 0, B: 0, K: 0, R: 0 };
    best.cols.forEach((j, k) => { coef[TERMS[j]] = Math.sqrt(best.c[k]); });
    // unweighted RMS of log10 residual, a scale-free goodness-of-fit figure
    let lr = 0;
    for (const r of rows) { const d = Math.log10(Math.sqrt(modelAvar(coef, r.t) / r.a)); lr += d * d; }
    return { coef, residualRms: Math.sqrt(lr / rows.length), usedTerms: best.cols.map(j => TERMS[j]), points: rows.length };
  }

  /**
   * Classical slope-line method (IEEE Std 952 Annex C; same procedure as the
   * MathWorks example "Inertial Sensor Noise Analysis Using Allan Variance"):
   *  N: fit a -1/2 slope line through the point whose local log-log slope is closest to -1/2, read at tau = 1 s
   *  K: fit a +1/2 slope line through the point closest to +1/2, read at tau = 3 s
   *  B: at the point closest to slope 0, B = sigma / 0.664
   * A term is reported as null when no point has slope within +/- tol of the target
   * (the curve does not exhibit that noise process — usually the record is too short).
   */
  function slopeMethod(curve, tol) {
    tol = tol === undefined ? 0.15 : tol;
    const lt = Array.from(curve.tau, Math.log10), la = Array.from(curve.adev, Math.log10);
    const L = lt.length;
    const slope = new Array(L).fill(NaN);
    for (let i = 0; i < L; i++) {
      const a = Math.max(0, i - 1), b = Math.min(L - 1, i + 1);
      if (b > a) slope[i] = (la[b] - la[a]) / (lt[b] - lt[a]);
    }
    function closest(target) {
      let bi = -1, bd = Infinity;
      for (let i = 0; i < L; i++) { const d = Math.abs(slope[i] - target); if (d < bd) { bd = d; bi = i; } }
      return bd <= tol ? bi : -1;
    }
    const out = { N: null, B: null, K: null, tauN: null, tauB: null, tauK: null };
    let i = closest(-0.5);
    if (i >= 0) { const b = la[i] + 0.5 * lt[i]; out.N = Math.pow(10, b); out.tauN = curve.tau[i]; }
    i = closest(0.5);
    if (i >= 0) { const b = la[i] - 0.5 * lt[i]; out.K = Math.pow(10, b + 0.5 * Math.log10(3)); out.tauK = curve.tau[i]; }
    i = closest(0);
    if (i >= 0) { out.B = curve.adev[i] / BI_FACTOR; out.tauB = curve.tau[i]; }
    out.slopes = slope;
    return out;
  }

  /** Location and value of the Allan deviation minimum. */
  function minimum(curve) {
    let bi = 0;
    for (let i = 1; i < curve.adev.length; i++) if (curve.adev[i] < curve.adev[bi]) bi = i;
    return { tau: curve.tau[bi], adev: curve.adev[bi] };
  }

  /* -------------------------------------------------------- data diagnostics */

  /**
   * Heuristic data-quality checks for a single static channel.
   */
  function channelDiagnostics(y, kind) {
    const n = y.length;
    let mn = Infinity, mx = -Infinity, s = 0;
    for (let k = 0; k < n; k++) { const v = y[k]; if (v < mn) mn = v; if (v > mx) mx = v; s += v; }
    const mean = s / n;
    let atMin = 0, atMax = 0, ss = 0;
    for (let k = 0; k < n; k++) { if (y[k] === mn) atMin++; if (y[k] === mx) atMax++; ss += (y[k] - mean) * (y[k] - mean); }
    const std = Math.sqrt(ss / (n - 1));
    // quantization step estimate from a sample of sorted unique values
    const sampleN = Math.min(n, 50000);
    const sorted = Float64Array.from(y.subarray ? y.subarray(0, sampleN) : Array.prototype.slice.call(y, 0, sampleN)).sort();
    let minStep = Infinity, uniq = 1;
    for (let k = 1; k < sorted.length; k++) { const d = sorted[k] - sorted[k - 1]; if (d > 0) { uniq++; if (d < minStep) minStep = d; } }
    const warnings = [];
    // Clipping = "pile-up": the extreme value occurs far more often than the next value inward.
    let next2Max = -Infinity, next2Min = Infinity;
    for (let k = 0; k < n; k++) { const v = y[k]; if (v < mx && v > next2Max) next2Max = v; if (v > mn && v < next2Min) next2Min = v; }
    let cNextMax = 0, cNextMin = 0;
    for (let k = 0; k < n; k++) { if (y[k] === next2Max) cNextMax++; if (y[k] === next2Min) cNextMin++; }
    const pileMax = atMax / n > 0.001 && atMax > 2 * cNextMax, pileMin = atMin / n > 0.001 && atMin > 2 * cNextMin;
    if (pileMax || pileMin) warnings.push('Possible saturation/clipping: ' + (((pileMax ? atMax : 0) + (pileMin ? atMin : 0)) / n * 100).toFixed(2) + '% of samples pile up at the range limit.');
    if (uniq < 20) warnings.push('Only ' + uniq + ' distinct values in the first ' + sampleN + ' samples — heavy quantization; short-tau results will be dominated by Q.');
    if (kind === 'gyro' && Math.abs(mean) > 0.05) warnings.push('Mean rate ' + (mean / DEG).toFixed(2) + ' deg/s is large for a static gyro — check the sensor was stationary and units are correct.');
    return { mean, std, min: mn, max: mx, lsbEstimate: isFinite(minStep) ? minStep : null, distinctValues: uniq, warnings };
  }

  /* ----------------------------------------------------------- unit handling */

  const UNIT_TO_SI = {
    'rad/s': 1, 'deg/s': DEG, 'mrad/s': 1e-3,
    'm/s^2': 1, 'g': G0, 'mg': G0 * 1e-3,
  };

  function toSI(arr, unit) {
    const f = UNIT_TO_SI[unit];
    if (f === undefined) throw new Error('Unknown unit ' + unit);
    if (f === 1) return Float64Array.from(arr);
    const out = new Float64Array(arr.length);
    for (let k = 0; k < arr.length; k++) out[k] = arr[k] * f;
    return out;
  }

  /**
   * Convert SI noise coefficients to the units used in datasheets.
   * Gyro: N [rad/s/sqrtHz] -> deg/sqrt(h)  (x 180/pi x 60);  B [rad/s] -> deg/h (x 180/pi x 3600);
   *       K [rad/s^2/sqrtHz] -> deg/h/sqrt(h) (x 180/pi x 3600 x 60)
   * Accel: N [m/s^2/sqrtHz] -> ug/sqrtHz and m/s/sqrt(h);  B [m/s^2] -> ug;  K [m/s^3/sqrtHz] -> ug/sqrt(s)... reported as m/s^2/sqrt(h) x ...
   */
  function datasheetUnits(coef, kind) {
    if (kind === 'gyro') {
      const r2d = 180 / Math.PI;
      return {
        N: { value: coef.N * r2d * 60, unit: 'deg/sqrt(h)', label: 'Angle random walk' },
        N2: { value: coef.N * r2d, unit: 'deg/s/sqrt(Hz)', label: 'Rate noise density' },
        B: { value: coef.B * r2d * 3600, unit: 'deg/h', label: 'Bias instability' },
        K: { value: coef.K * r2d * 3600 * 60, unit: 'deg/h/sqrt(h)', label: 'Rate random walk' },
      };
    }
    return {
      N: { value: coef.N / G0 * 1e6, unit: 'ug/sqrt(Hz)', label: 'Noise density' },
      N2: { value: coef.N * 60, unit: 'm/s/sqrt(h)', label: 'Velocity random walk' },
      B: { value: coef.B / G0 * 1e6, unit: 'ug', label: 'Bias instability' },
      K: { value: coef.K / G0 * 1e6, unit: 'ug/sqrt(s)', label: 'Acceleration random walk' },
    };
  }

  /**
   * Inverse conversion for the datasheet converter.
   * Returns SI value of a datasheet quantity.
   */
  const DATASHEET_TO_SI = {
    // gyro white noise
    'deg/sqrt(h)': DEG / 60,
    'deg/s/sqrt(Hz)': DEG,
    'deg/h/sqrt(Hz)': DEG / 3600,
    'mdps/sqrt(Hz)': DEG * 1e-3,
    'rad/s/sqrt(Hz)': 1,
    // gyro bias
    'deg/h': DEG / 3600,
    'deg/s': DEG,
    'rad/s': 1,
    // accel white noise
    'ug/sqrt(Hz)': G0 * 1e-6,
    'mg/sqrt(Hz)': G0 * 1e-3,
    'm/s/sqrt(h)': 1 / 60,
    'm/s^2/sqrt(Hz)': 1,
    // accel bias
    'ug': G0 * 1e-6, 'mg': G0 * 1e-3, 'm/s^2': 1,
  };
  function datasheetToSI(value, unit) {
    const f = DATASHEET_TO_SI[unit];
    if (f === undefined) throw new Error('Unknown datasheet unit ' + unit);
    if (!isFinite(value)) throw new RangeError('Value must be finite');
    return value * f;
  }

  /**
   * Convert a white-noise density (continuous-time, units/sqrt(Hz)) into the
   * per-sample standard deviation seen at sample rate fs: sigma_d = N * sqrt(fs).
   * (Kalibr/Furgale convention, valid when the anti-alias bandwidth is ~fs/2.)
   */
  function densityToDiscrete(N, fs) { return N * Math.sqrt(fs); }
  function randomWalkToDiscrete(K, fs) { return K / Math.sqrt(fs); }

  /* ------------------------------------------------------ synthetic generator */

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gaussian(rng) {
    let u = 0; while (u === 0) u = rng();
    const v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /**
   * Generate a synthetic static IMU channel with known noise coefficients (SI).
   *  white:   y_w[k] ~ N(0, N^2 fs)
   *  RRW:     b[k+1] = b[k] + K sqrt(dt) w[k]
   *  ramp:    R * t
   *  flicker (EXPERIMENTAL, approximate): sum of first-order Gauss-Markov processes with
   *           log-spaced correlation times, scaled so the ADEV floor is ~0.664 B.
   */
  function synthesize(p) {
    const fs = p.fs, n = Math.round(p.duration * fs), dt = 1 / fs;
    if (!(n >= 3)) throw new RangeError('duration*fs must be >= 3');
    const rng = mulberry32(p.seed === undefined ? 12345 : p.seed);
    const y = new Float64Array(n);
    const sw = (p.N || 0) * Math.sqrt(fs), sk = (p.K || 0) * Math.sqrt(dt);
    let b = p.bias || 0;
    // flicker approximation
    const gm = [];
    if (p.B) {
      const tcs = p.flickerTaus || [1, 3, 10, 30, 100, 300, 1000];
      // each GM process with correlation time T and variance s^2 has ADEV peak ~0.62 s at tau ~1.89 T;
      // equal-variance superposition across one tau per half-decade gives an approximately flat floor.
      const s = 0.664 * p.B / (0.62 * Math.sqrt(1.15));
      for (const T of tcs) gm.push({ phi: Math.exp(-dt / T), q: s * Math.sqrt(1 - Math.exp(-2 * dt / T)), x: s * gaussian(rng) });
    }
    for (let k = 0; k < n; k++) {
      let v = b + sw * gaussian(rng);
      if (p.R) v += p.R * k * dt;
      for (const g of gm) { g.x = g.phi * g.x + g.q * gaussian(rng); v += g.x; }
      if (p.lsb) v = Math.round(v / p.lsb) * p.lsb;
      y[k] = v;
      if (sk) b += sk * gaussian(rng);
    }
    return y;
  }

  /* ---------------------------------------------------------------- exports */

  function fmt(x) { return x === null || x === undefined || !isFinite(x) ? 'null' : Number(x).toExponential(6); }

  function aggregate(values, how) {
    const v = values.filter(x => x !== null && isFinite(x));
    if (!v.length) return null;
    if (how === 'mean') return v.reduce((a, b) => a + b, 0) / v.length;
    if (how === 'rms') return Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length);
    return Math.max.apply(null, v);
  }

  /**
   * Build export files from sensor-level parameters (already aggregated across axes, SI units).
   * @param {{gyrN:number,gyrK:number,accN:number,accK:number,rate:number,topic?:string,inflateN?:number,inflateK?:number}} s
   */
  function exportConfigs(s) {
    const fN = s.inflateN || 1, fK = s.inflateK || 1;
    const gN = s.gyrN * fN, gK = s.gyrK * fK, aN = s.accN * fN, aK = s.accK * fK;
    const topic = s.topic || '/imu0';
    const header = '# Generated by Tauline IMU Noise Analyzer — overlapping Allan deviation, IEEE Std 952 noise model\n' +
      '# Inflation factors: noise density x' + fN + ', random walk x' + fK + '\n';
    const kalibr = header +
      'rostopic: ' + topic + '\n' +
      'update_rate: ' + s.rate.toFixed(3) + '  # Hz\n\n' +
      'accelerometer_noise_density: ' + fmt(aN) + '  # m/s^2/sqrt(Hz)  (continuous-time)\n' +
      'accelerometer_random_walk: ' + fmt(aK) + '  # m/s^3/sqrt(Hz)\n' +
      'gyroscope_noise_density: ' + fmt(gN) + '  # rad/s/sqrt(Hz)\n' +
      'gyroscope_random_walk: ' + fmt(gK) + '  # rad/s^2/sqrt(Hz)\n';
    const openvins = '%YAML:1.0\n' + header +
      'imu0:\n' +
      '  T_i_b:\n    - [1.0, 0.0, 0.0, 0.0]\n    - [0.0, 1.0, 0.0, 0.0]\n    - [0.0, 0.0, 1.0, 0.0]\n    - [0.0, 0.0, 0.0, 1.0]\n' +
      '  accelerometer_noise_density: ' + fmt(aN) + '\n' +
      '  accelerometer_random_walk: ' + fmt(aK) + '\n' +
      '  gyroscope_noise_density: ' + fmt(gN) + '\n' +
      '  gyroscope_random_walk: ' + fmt(gK) + '\n' +
      '  model: calibrated\n' +
      '  rostopic: ' + topic + '\n' +
      '  time_offset: 0.0\n' +
      '  update_rate: ' + s.rate.toFixed(3) + '\n';
    const vins = header +
      '# Paste into your VINS-Fusion config (IMU parameters section)\n' +
      'acc_n: ' + fmt(aN) + '   # accelerometer measurement noise standard deviation (density)\n' +
      'gyr_n: ' + fmt(gN) + '   # gyroscope measurement noise standard deviation (density)\n' +
      'acc_w: ' + fmt(aK) + '   # accelerometer bias random walk noise standard deviation\n' +
      'gyr_w: ' + fmt(gK) + '   # gyroscope bias random walk noise standard deviation\n' +
      'g_norm: 9.80665\n';
    return { kalibr, openvins, vins };
  }

  return {
    G0, DEG, BI_FACTOR, TERMS,
    parseDelimited, guessTimeScale, timingDiagnostics, median,
    clusterSizes, integrate, oavarAt, allanDeviation, avarNonOverlapping,
    modelAvar, modelAdev, fitNoiseModel, slopeMethod, minimum,
    channelDiagnostics, toSI, datasheetUnits, datasheetToSI, densityToDiscrete, randomWalkToDiscrete,
    mulberry32, gaussian, synthesize, aggregate, exportConfigs,
  };
});
