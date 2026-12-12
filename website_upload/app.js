/* Tauline IMU Noise Analyzer — UI controller. All numerics live in allan-core.js. */
(function () {
  'use strict';
  const A = window.AllanCore, P = window.TauPlot;
  const $ = id => document.getElementById(id);
  const AX = ['x', 'y', 'z'], COLORS = { x: '#d1495b', y: '#2e8b57', z: '#2f6fbf' };
  const VERSION = '1.0.0';
  let data = null;     // { headers, columns, numeric, rows, name, truth? }
  let result = null;   // computed analysis

  /* ---------------------------------------------------------------- tabs */
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  });

  /* ---------------------------------------------------------------- loading */
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', ev => { if (ev.dataTransfer.files[0]) loadFile(ev.dataTransfer.files[0]); });
  $('file').onchange = ev => { if (ev.target.files[0]) loadFile(ev.target.files[0]); };

  function loadFile(f) {
    $('fileinfo').textContent = 'Reading ' + f.name + ' (' + (f.size / 1e6).toFixed(1) + ' MB)…';
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const p = A.parseDelimited(rd.result);
        data = Object.assign(p, { name: f.name });
        $('fileinfo').innerHTML = `<b>${esc(f.name)}</b>: ${p.rows.toLocaleString()} rows × ${p.headers.length} columns, delimiter “${p.delimiter === '\t' ? 'tab' : p.delimiter}”` + (p.badRows ? `, <span style="color:var(--warn)">${p.badRows} unparseable rows skipped</span>` : '');
        setupMapping();
      } catch (e) { $('fileinfo').innerHTML = `<span style="color:var(--bad)">${esc(e.message)}</span>`; }
    };
    rd.onerror = () => { $('fileinfo').textContent = 'Could not read file.'; };
    rd.readAsText(f);
  }

  $('demo').onclick = () => {
    // Synthetic consumer-grade MEMS IMU (order of magnitude of a BMI088/ICM-20948 class part)
    const fs = 50, dur = 6 * 3600;
    const truth = {
      gyro: { N: 2.4e-4, K: 1.5e-6, B: 3e-5 },    // rad/s/sqrtHz, rad/s^2/sqrtHz, rad/s
      accel: { N: 1.8e-3, K: 4e-5, B: 2e-4 },     // m/s^2/sqrtHz, m/s^3/sqrtHz, m/s^2
    };
    const n = fs * dur, t = new Float64Array(n);
    for (let k = 0; k < n; k++) t[k] = k / fs;
    const cols = [t];
    let seed = 1;
    for (const ax of AX) cols.push(A.synthesize({ fs, duration: dur, N: truth.gyro.N, K: truth.gyro.K, B: truth.gyro.B, bias: 0.002 * (seed), seed: seed++ }));
    for (const ax of AX) cols.push(A.synthesize({ fs, duration: dur, N: truth.accel.N, K: truth.accel.K, B: truth.accel.B, bias: ax === 'z' ? 9.80665 : 0.05, seed: seed++ }));
    data = { headers: ['t', 'gyro_x', 'gyro_y', 'gyro_z', 'acc_x', 'acc_y', 'acc_z'], columns: cols, numeric: cols.map(() => true), rows: n, name: 'demo (synthetic)', truth };
    $('fileinfo').innerHTML = `<b>Demo dataset</b>: ${n.toLocaleString()} rows, 6 h at 50 Hz. True values: gyro N = ${truth.gyro.N.toExponential(2)} rad/s/√Hz, K = ${truth.gyro.K.toExponential(2)}; accel N = ${truth.accel.N.toExponential(2)} m/s²/√Hz, K = ${truth.accel.K.toExponential(2)}. Bias instability is simulated with an approximate flicker generator (experimental).`;
    setupMapping();
    $('gunit').value = 'rad/s'; $('aunit').value = 'm/s^2';
    run();
  };

  /* ---------------------------------------------------------------- mapping */
  function guessCol(re, used) {
    const i = data.headers.findIndex((h, k) => data.numeric[k] && !used.has(k) && re.test(h));
    if (i >= 0) used.add(i);
    return i;
  }
  function setupMapping() {
    $('mapcard').hidden = false; $('results').hidden = true;
    const opts = '<option value="-1">— none —</option>' + data.headers.map((h, k) => `<option value="${k}" ${data.numeric[k] ? '' : 'disabled'}>${esc(h)}${data.numeric[k] ? '' : ' (text)'}</option>`).join('');
    ['tcol', 'gx', 'gy', 'gz', 'ax', 'ay', 'az'].forEach(id => $(id).innerHTML = opts);
    const used = new Set();
    const h = data.headers;
    let ti = guessCol(/^%?time$|^t$|stamp|^timestamp|^time_?s/i, used);
    const g = AX.map(a => guessCol(new RegExp('(gyr|gyro|angular|omega|^w|^g)[^a-z]*_?' + a + '$|angular_velocity\\.' + a, 'i'), used));
    const ac = AX.map(a => guessCol(new RegExp('(acc|accel|linear_acc|^a)[^a-z]*_?' + a + '$|linear_acceleration\\.' + a, 'i'), used));
    // positional fallback: t, gx, gy, gz, ax, ay, az
    const numericIdx = h.map((_, k) => k).filter(k => data.numeric[k]);
    if (g.every(v => v < 0) && ac.every(v => v < 0) && numericIdx.length >= 7) {
      ti = numericIdx[0]; for (let k = 0; k < 3; k++) { g[k] = numericIdx[1 + k]; ac[k] = numericIdx[4 + k]; }
    }
    $('tcol').value = ti; ['gx', 'gy', 'gz'].forEach((id, k) => $(id).value = g[k]); ['ax', 'ay', 'az'].forEach((id, k) => $(id).value = ac[k]);
    // unit guess: gyro values with |mean| ~ tens => deg/s; accel z ~ 1 => g
    const gyroVals = g.filter(k => k >= 0).map(k => absMean(data.columns[k]));
    if (gyroVals.length && Math.max(...gyroVals) > 3) $('gunit').value = 'deg/s';
    const accNorm = ac.every(k => k >= 0) ? Math.hypot(...ac.map(k => mean(data.columns[k]))) : NaN;
    if (accNorm > 0.8 && accNorm < 1.2) $('aunit').value = 'g'; else if (accNorm > 800 && accNorm < 1200) $('aunit').value = 'mg'; else if (accNorm > 8 && accNorm < 12) $('aunit').value = 'm/s^2';
  }
  function mean(a) { let s = 0; const n = Math.min(a.length, 100000); for (let k = 0; k < n; k++) s += a[k]; return s / n; }
  function absMean(a) { return Math.abs(mean(a)); }

  /* ---------------------------------------------------------------- compute */
  $('run').onclick = run;
  const tick = () => new Promise(r => setTimeout(r, 0));

  async function run() {
    const btn = $('run'); btn.disabled = true;
    try {
      const notes = [];
      const ti = +$('tcol').value;
      let dt, timing = null;
      if (ti >= 0) {
        const raw = data.columns[ti];
        let scale = $('tunit').value === 'auto' ? A.guessTimeScale(raw).scale : +$('tunit').value;
        const t0 = raw[0], tSec = new Float64Array(raw.length);
        for (let k = 0; k < raw.length; k++) tSec[k] = (raw[k] - t0) * scale;
        timing = A.timingDiagnostics(tSec);
        dt = timing.dt;
        if (timing.nonMonotonic) notes.push(['err', `${timing.nonMonotonic} non-increasing timestamps: the log may be unsorted or contain duplicates.`]);
        if (timing.gaps) notes.push(['warn', `${timing.gaps} gaps in the timestamps (≈${timing.missingSamples.toLocaleString()} missing samples). Samples are treated as uniformly spaced; gaps above about 1% bias the result.`]);
        if (timing.jitterRel > 0.05) notes.push(['warn', `Timestamp jitter is ${(timing.jitterRel * 100).toFixed(1)}% of the sample interval. Allan variance assumes uniform sampling.`]);
      } else {
        const fs = +$('fs').value;
        if (!(fs > 0)) throw new Error('Choose a time column or enter the sample rate.');
        dt = 1 / fs;
      }
      const sensors = {
        gyro: { idx: ['gx', 'gy', 'gz'].map(id => +$(id).value), unit: $('gunit').value },
        accel: { idx: ['ax', 'ay', 'az'].map(id => +$(id).value), unit: $('aunit').value },
      };
      if (![...sensors.gyro.idx, ...sensors.accel.idx].some(i => i >= 0)) throw new Error('Map at least one gyro or accelerometer column.');
      const duration = data.rows * dt;
      if (duration < 3600) notes.push(['warn', `Record length is ${(duration / 60).toFixed(1)} min. Bias instability and rate random walk usually need ≥ 1 to 3 h of static data; K may be "not resolved".`]);
      const ppd = Math.max(3, Math.min(50, +$('ppd').value || 10));
      const fitOpts = {}; if (+$('tmin').value > 0) fitOpts.tauMin = +$('tmin').value; if (+$('tmax').value > 0) fitOpts.tauMax = +$('tmax').value;
      result = { file: data.name, rows: data.rows, dt, fs: 1 / dt, duration, timing, notes, sensors: {}, truth: data.truth, created: new Date().toISOString(), version: VERSION };
      let done = 0; const total = [...sensors.gyro.idx, ...sensors.accel.idx].filter(i => i >= 0).length;
      for (const kind of ['gyro', 'accel']) {
        const s = sensors[kind]; result.sensors[kind] = { unit: s.unit, axes: {} };
        for (let a = 0; a < 3; a++) {
          const ci = s.idx[a]; if (ci < 0) continue;
          $('progress').textContent = `Computing ${kind} ${AX[a]} (${++done}/${total})…`; await tick();
          const raw = data.columns[ci];
          let nan = 0; for (let k = 0; k < raw.length; k++) if (!isFinite(raw[k])) nan++;
          if (nan) throw new Error(`Column "${data.headers[ci]}" contains ${nan} non-numeric values.`);
          const y = A.toSI(raw, s.unit);
          const cap = +$('taucap').value;
          const curve = A.allanDeviation(y, dt, { perDecade: ppd, maxTau: cap > 0 ? duration / cap : 0 });
          const fit = A.fitNoiseModel(curve, fitOpts);
          const slope = A.slopeMethod(curve);
          const diag = A.channelDiagnostics(y, kind);
          result.sensors[kind].axes[AX[a]] = { column: data.headers[ci], curve, fit, slope, diag, min: A.minimum(curve) };
          diag.warnings.forEach(w => notes.push(['warn', `${kind} ${AX[a]}: ${w}`]));
        }
      }
      $('progress').textContent = `Done: ${data.rows.toLocaleString()} samples per axis at ${(1 / dt).toFixed(2)} Hz, ${(duration / 3600).toFixed(2)} h.`;
      render();
    } catch (e) {
      $('progress').innerHTML = `<span style="color:var(--bad)">${esc(e.message)}</span>`;
      console.error(e);
    } finally { btn.disabled = false; }
  }

  /* ---------------------------------------------------------------- render */
  function render() {
    $('results').hidden = false;
    $('diag').innerHTML = (result.notes.length ? result.notes : [['ok', 'No data-quality problems detected.']]).map(([c, t]) => `<div class="notice ${c}">${esc(t)}</div>`).join('');
    drawPlots();
    renderTables();
    renderSummary();
    $('results').scrollIntoView({ behavior: 'smooth' });
  }
  $('showcomp').onchange = () => result && drawPlots();

  function drawPlots() {
    for (const [kind, svgId] of [['gyro', 'plotg'], ['accel', 'plota']]) {
      const s = result.sensors[kind]; const series = [];
      for (const ax of AX) {
        const r = s.axes[ax]; if (!r) continue;
        series.push({ x: r.curve.tau, y: r.curve.adev, err: r.curve.relErr, color: COLORS[ax], markers: true, label: ax.toUpperCase() + ' measured' });
        const tt = r.curve.tau, fitY = Array.from(tt, t => A.modelAdev(r.fit.coef, t));
        series.push({ x: tt, y: fitY, color: COLORS[ax], dash: '5 3', width: 1.2, opacity: 0.9 });
      }
      const first = AX.map(a => s.axes[a]).find(Boolean);
      if (first && $('showcomp').checked) {
        const tt = first.curve.tau, c = first.fit.coef;
        const comp = [['N', '#7a8794', 'N (white)'], ['B', '#b08900', 'B (flicker)'], ['K', '#8e44ad', 'K (RRW)'], ['Q', '#16a085', 'Q (quant.)'], ['R', '#c0392b', 'R (ramp)']];
        for (const [k, col, lab] of comp) if (c[k] > 0) {
          const one = { Q: 0, N: 0, B: 0, K: 0, R: 0 }; one[k] = c[k];
          series.push({ x: tt, y: Array.from(tt, t => A.modelAdev(one, t)), color: col, dash: '2 3', width: 1, label: lab + ' · ' + first.column, noScale: true });
        }
      }
      if (result.truth && result.truth[kind]) {
        const tr = result.truth[kind], tt = first.curve.tau;
        series.push({ x: tt, y: Array.from(tt, t => Math.sqrt(tr.N * tr.N / t + tr.K * tr.K * t / 3)), color: '#000', dash: '1 4', width: 1.4, label: 'ground truth N+K', noScale: true });
      }
      if (!series.length) { P.logLog($(svgId), []); continue; }
      P.logLog($(svgId), series, { ylabel: kind === 'gyro' ? 'σ(τ)  rad/s' : 'σ(τ)  m/s²' });
    }
  }

  function f3(x) { return x === null || x === undefined || !isFinite(x) || x === 0 ? '<span class="na">–</span>' : Number(x).toPrecision(3); }
  function e3(x) { return x === null || x === undefined || !isFinite(x) || x === 0 ? '<span class="na">–</span>' : Number(x).toExponential(3); }

  function renderTables() {
    let html = '';
    for (const kind of ['gyro', 'accel']) {
      const s = result.sensors[kind]; const axes = AX.filter(a => s.axes[a]); if (!axes.length) continue;
      const si = kind === 'gyro' ? ['rad/s/√Hz', 'rad/s', 'rad/s²/√Hz'] : ['m/s²/√Hz', 'm/s²', 'm/s³/√Hz'];
      const ds = A.datasheetUnits({ N: 1, B: 1, K: 1 }, kind);
      html += `<h3>${kind === 'gyro' ? 'Gyroscope' : 'Accelerometer'}</h3><table><tr><th>Axis</th>
        <th>N (fit)<br><small>${si[0]}</small></th><th>${ds.N.label}<br><small>${ds.N.unit}</small></th>
        <th>B (fit)<br><small>${si[1]}</small></th><th>${ds.B.label}<br><small>${ds.B.unit}</small></th>
        <th>K (fit)<br><small>${si[2]}</small></th><th>Q, R (fit)</th>
        <th>N / K / B slope method</th><th>σ min @ τ</th><th>fit rms<br><small>log10</small></th></tr>`;
      for (const a of axes) {
        const r = s.axes[a], c = r.fit.coef, d = A.datasheetUnits(c, kind), sl = r.slope;
        html += `<tr><td><span class="sw" style="background:${COLORS[a]}"></span>${a.toUpperCase()} <small class="muted">${esc(r.column)}</small></td>
          <td>${e3(c.N)}</td><td>${f3(d.N.value)}</td><td>${e3(c.B)}</td><td>${f3(d.B.value)}</td><td>${e3(c.K)}</td>
          <td>${e3(c.Q)} / ${e3(c.R)}</td>
          <td>${sl.N ? e3(sl.N) : '<span class="na">n/r</span>'} / ${sl.K ? e3(sl.K) : '<span class="na">n/r</span>'} / ${sl.B ? e3(sl.B) : '<span class="na">n/r</span>'}</td>
          <td>${e3(r.min.adev)} @ ${r.min.tau.toPrecision(3)} s</td><td>${r.fit.residualRms.toFixed(3)}</td></tr>`;
      }
      if (result.truth && result.truth[kind]) {
        const t = result.truth[kind];
        html += `<tr><td><b>Ground truth</b></td><td>${e3(t.N)}</td><td></td><td><small class="muted">≈${e3(t.B)}*</small></td><td></td><td>${e3(t.K)}</td><td></td><td></td><td></td><td></td></tr>`;
      }
      html += '</table>';
    }
    html += '<p class="muted small">n/r = not resolved: no region of the curve has the required slope (±0.15), usually because the record is too short. Fit rms: RMS of log10(model/measured); below about 0.03 indicates a good fit.' + (result.truth ? ' *The demo bias-instability generator is approximate.' : '') + '</p>';
    $('tables').innerHTML = html;
  }

  /* ---------------------------------------------------------------- export */
  function sensorLevel() {
    const how = $('agg').value, src = $('src').value;
    const pick = (kind, term) => {
      const s = result.sensors[kind]; if (!s) return null;
      return A.aggregate(AX.filter(a => s.axes[a]).map(a => src === 'slope' ? s.axes[a].slope[term] : s.axes[a].fit.coef[term]), how);
    };
    return { gyrN: pick('gyro', 'N'), gyrK: pick('gyro', 'K'), gyrB: pick('gyro', 'B'), accN: pick('accel', 'N'), accK: pick('accel', 'K'), accB: pick('accel', 'B'),
      rate: result.fs, topic: $('topic').value || '/imu0', inflateN: Math.max(1, +$('infN').value || 1), inflateK: Math.max(1, +$('infK').value || 1) };
  }
  function renderSummary() {
    const s = sensorLevel(); const fs = result.fs;
    const missing = ['gyrN', 'gyrK', 'accN', 'accK'].filter(k => !s[k]);
    $('summary').innerHTML = `<div class="kv">
      <div>gyroscope_noise_density<b>${e3(s.gyrN * s.inflateN)}</b><small>rad/s/√Hz · discrete σ = ${e3(A.densityToDiscrete(s.gyrN * s.inflateN, fs))} rad/s</small></div>
      <div>gyroscope_random_walk<b>${e3(s.gyrK * s.inflateK)}</b><small>rad/s²/√Hz · discrete σ = ${e3(A.randomWalkToDiscrete(s.gyrK * s.inflateK, fs))} rad/s</small></div>
      <div>accelerometer_noise_density<b>${e3(s.accN * s.inflateN)}</b><small>m/s²/√Hz · discrete σ = ${e3(A.densityToDiscrete(s.accN * s.inflateN, fs))} m/s²</small></div>
      <div>accelerometer_random_walk<b>${e3(s.accK * s.inflateK)}</b><small>m/s³/√Hz · discrete σ = ${e3(A.randomWalkToDiscrete(s.accK * s.inflateK, fs))} m/s²</small></div></div>` +
      (missing.length ? `<div class="notice warn">Not available: ${missing.join(', ')}. Use the model-fit source, record longer data, or enter values manually in the exported file.</div>` : '');
  }
  ['agg', 'src', 'infN', 'infK', 'topic'].forEach(id => $(id).addEventListener('input', () => result && renderSummary()));

  function download(name, text, type) {
    const blob = new Blob([text], { type: type || 'text/plain' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  document.querySelectorAll('[data-exp]').forEach(b => b.onclick = () => {
    if (!result) return;
    const kind = b.dataset.exp, s = sensorLevel(), cfg = A.exportConfigs(s);
    if (kind === 'kalibr') { $('preview').textContent = cfg.kalibr; download('imu.yaml', cfg.kalibr); }
    if (kind === 'openvins') { $('preview').textContent = cfg.openvins; download('kalibr_imu_chain.yaml', cfg.openvins); }
    if (kind === 'vins') { $('preview').textContent = cfg.vins; download('vins_imu_params.yaml', cfg.vins); }
    if (kind === 'json') { const j = JSON.stringify(toJSON(), null, 1); $('preview').textContent = j.slice(0, 3000) + (j.length > 3000 ? '\n…' : ''); download('tauline_results.json', j, 'application/json'); }
    if (kind === 'csv') { const c = toCSV(); $('preview').textContent = c.split('\n').slice(0, 12).join('\n') + '\n…'; download('allan_curves.csv', c, 'text/csv'); }
    if (kind === 'report') openReport(s);
  });

  function toJSON() {
    const out = JSON.parse(JSON.stringify({ meta: { tool: 'Tauline IMU Noise Analyzer', version: VERSION, created: result.created, file: result.file, rows: result.rows, sampleRateHz: result.fs, durationS: result.duration, timing: result.timing }, notes: result.notes, sensorLevel: sensorLevel() }));
    out.sensors = {};
    for (const kind in result.sensors) {
      out.sensors[kind] = { inputUnit: result.sensors[kind].unit, axes: {} };
      for (const a in result.sensors[kind].axes) {
        const r = result.sensors[kind].axes[a];
        out.sensors[kind].axes[a] = { column: r.column, fit: r.fit, slopeMethod: { N: r.slope.N, K: r.slope.K, B: r.slope.B }, datasheet: A.datasheetUnits(r.fit.coef, kind), minimum: r.min,
          diagnostics: { mean: r.diag.mean, std: r.diag.std, lsbEstimate: r.diag.lsbEstimate, warnings: r.diag.warnings },
          curve: { tau: Array.from(r.curve.tau), adev: Array.from(r.curve.adev), relErr: Array.from(r.curve.relErr) } };
      }
    }
    return out;
  }
  function toCSV() {
    const cols = [];
    for (const kind in result.sensors) for (const a in result.sensors[kind].axes) cols.push([kind + '_' + a, result.sensors[kind].axes[a].curve]);
    let s = 'tau_s,' + cols.map(([n]) => n + '_adev_SI,' + n + '_relerr').join(',') + '\n';
    const L = Math.max(...cols.map(([, c]) => c.tau.length));
    for (let i = 0; i < L; i++) s += (cols[0][1].tau[i] ?? '') + ',' + cols.map(([, c]) => (c.adev[i] ?? '') + ',' + (c.relErr[i] ?? '')).join(',') + '\n';
    return s;
  }

  function openReport(s) {
    const w = window.open('', '_blank');
    if (!w) { alert('Allow pop-ups to open the report.'); return; }
    const svgG = $('plotg').outerHTML, svgA = $('plota').outerHTML;
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>IMU noise characterisation report — ${esc(result.file)}</title>
      <link rel="stylesheet" href="${new URL('app.css', location.href)}"><style>body{background:#fff;padding:24px;max-width:1000px;margin:auto}h1{font-size:22px}h3{margin-top:18px}svg{max-width:100%}</style></head><body>
      <h1>IMU noise characterisation report</h1>
      <p class="muted">Generated by Tauline IMU Noise Analyzer v${VERSION} on ${new Date(result.created).toLocaleString()} · file <b>${esc(result.file)}</b> · ${result.rows.toLocaleString()} samples/axis · ${result.fs.toFixed(3)} Hz · ${(result.duration / 3600).toFixed(2)} h</p>
      <h3>Data quality</h3>${$('diag').innerHTML}
      <h3>Allan deviation</h3><div class="plots">${svgG}${svgA}</div>
      ${$('tables').innerHTML}
      <h3>Recommended estimator parameters (axes combined by ${$('agg').value}, source: ${$('src').value}, inflation ×${s.inflateN} / ×${s.inflateK})</h3>${$('summary').innerHTML}
      <pre class="code">${esc(A.exportConfigs(s).kalibr)}</pre>
      <h3>Method</h3><p class="small">Fully overlapping Allan deviation (IEEE Std 1139 / NIST SP 1065) of mean-removed, uniformly sampled static data, ${$('ppd').value} points per decade, 1σ error bars 1/√(2(N/m−1)). Five-term IEEE Std 952-1997 model (Q, N, B, K, R) fitted by weighted non-negative least squares; slope-line estimates shown for comparison. Results characterise this unit, under these conditions (temperature, mounting, supply), over this record length. They are not a qualification or certification of the sensor.</p>
      <script>setTimeout(()=>print(),400)<\/script></body></html>`);
    w.document.close();
  }

  /* ---------------------------------------------------------------- converter */
  const cIds = ['cgN', 'cgNu', 'cgB', 'cgBu', 'caN', 'caNu', 'caB', 'caBu', 'cfs'];
  cIds.forEach(id => $(id).addEventListener('input', convert));
  function convert() {
    try {
      const fs = +$('cfs').value; if (!(fs > 0)) throw new Error('Sample rate must be > 0');
      const gN = A.datasheetToSI(+$('cgN').value, $('cgNu').value), gB = A.datasheetToSI(+$('cgB').value, $('cgBu').value);
      const aN = A.datasheetToSI(+$('caN').value, $('caNu').value), aB = A.datasheetToSI(+$('caB').value, $('caBu').value);
      const Tc = 100, gK = gB / Math.sqrt(Tc), aK = aB / Math.sqrt(Tc);
      const gd = A.datasheetUnits({ N: gN, B: gB, K: gK }, 'gyro'), ad = A.datasheetUnits({ N: aN, B: aB, K: aK }, 'accel');
      $('convout').innerHTML = `<table><tr><th>Quantity</th><th>Continuous SI (Kalibr / OpenVINS)</th><th>Discrete σ per sample @ ${fs} Hz</th><th>Equivalent</th></tr>
        <tr><td>gyroscope_noise_density</td><td>${gN.toExponential(4)} rad/s/√Hz</td><td>${A.densityToDiscrete(gN, fs).toExponential(4)} rad/s</td><td>${gd.N.value.toPrecision(4)} °/√h</td></tr>
        <tr><td>gyroscope bias instability</td><td>${gB.toExponential(4)} rad/s</td><td>–</td><td>${gd.B.value.toPrecision(4)} °/h</td></tr>
        <tr><td>gyroscope_random_walk <em>(heuristic, T<sub>c</sub>=100 s)</em></td><td>${gK.toExponential(4)} rad/s²/√Hz</td><td>${A.randomWalkToDiscrete(gK, fs).toExponential(4)} rad/s</td><td>${gd.K.value.toPrecision(4)} °/h/√h</td></tr>
        <tr><td>accelerometer_noise_density</td><td>${aN.toExponential(4)} m/s²/√Hz</td><td>${A.densityToDiscrete(aN, fs).toExponential(4)} m/s²</td><td>${ad.N.value.toPrecision(4)} µg/√Hz · ${ad.N2.value.toPrecision(4)} m/s/√h</td></tr>
        <tr><td>accelerometer bias instability</td><td>${aB.toExponential(4)} m/s²</td><td>–</td><td>${ad.B.value.toPrecision(4)} µg</td></tr>
        <tr><td>accelerometer_random_walk <em>(heuristic, T<sub>c</sub>=100 s)</em></td><td>${aK.toExponential(4)} m/s³/√Hz</td><td>${A.randomWalkToDiscrete(aK, fs).toExponential(4)} m/s²</td><td>${ad.K.value.toPrecision(4)} µg/√s</td></tr></table>`;
    } catch (e) { $('convout').innerHTML = `<div class="notice err">${esc(e.message)}</div>`; }
  }
  convert();

  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
})();
