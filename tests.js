/* Tauline IMU Noise Analyzer — automated validation suite.
 * Open app/tests/tests.html in a browser. Results are rendered and also exposed as window.TEST_RESULTS. */
(function () {
  'use strict';
  const A = window.AllanCore;
  const results = [];
  function test(group, name, fn) {
    const t0 = performance.now();
    try {
      const detail = fn();
      results.push({ group, name, pass: true, detail: detail || '', ms: performance.now() - t0 });
    } catch (e) {
      results.push({ group, name, pass: false, detail: e.message, ms: performance.now() - t0 });
    }
  }
  function assert(c, msg) { if (!c) throw new Error(msg); }
  function rel(a, b) { return Math.abs(a - b) / Math.abs(b); }
  function close(a, b, tol, what) { const r = rel(a, b); assert(r <= tol, `${what}: got ${a.toExponential(6)}, expected ${b.toExponential(6)} (rel err ${r.toExponential(2)} > ${tol})`); return r; }
  function throws(fn, what) { let ok = false; try { fn(); } catch (e) { ok = true; } assert(ok, what + ' should throw'); }

  /* ---------------- 1. Independent reference implementation ---------------- */
  test('Reference', 'Lehmer generator reproduces Python fixture bit-for-bit', () => {
    const F = window.REFERENCE_FIXTURES; let s = 1234567890; const M = 2147483647;
    for (let i = 0; i < 5; i++) { s = (16807 * s) % M; assert(s / M === F.first5[i], 'sample ' + i + ' differs'); }
    return 'first 5 samples identical';
  });
  test('Reference', 'OADEV matches independent Python implementation (12 cluster sizes)', () => {
    const F = window.REFERENCE_FIXTURES; let s = 1234567890; const M = 2147483647;
    const y = new Float64Array(F.n); for (let i = 0; i < F.n; i++) { s = (16807 * s) % M; y[i] = s / M; }
    const c = A.allanDeviation(y, F.dt, { ms: F.oadev.map(r => r.m) });
    let worst = 0;
    F.oadev.forEach((r, i) => { worst = Math.max(worst, close(c.adev[i], r.adev, 1e-9, 'm=' + r.m)); });
    return 'max relative difference ' + worst.toExponential(2);
  });

  /* ---------------- 2. Closed-form analytical cases ---------------- */
  test('Analytical', 'Linear ramp: ADEV = R tau / sqrt(2) exactly', () => {
    const R = 2.5e-4, dt = 0.01, n = 50000; const y = new Float64Array(n);
    for (let k = 0; k < n; k++) y[k] = R * k * dt;
    const c = A.allanDeviation(y, dt); let worst = 0;
    for (let i = 0; i < c.tau.length; i++) worst = Math.max(worst, close(c.adev[i], R * c.tau[i] / Math.SQRT2, 1e-7, 'tau=' + c.tau[i]));
    return c.tau.length + ' taus, max rel err ' + worst.toExponential(2);
  });
  test('Analytical', 'Constant signal: ADEV = 0', () => {
    const y = new Float64Array(1000).fill(3.7); const c = A.allanDeviation(y, 0.1);
    assert(Array.from(c.adev).every(v => v < 1e-12), 'non-zero ADEV for constant input'); return 'all < 1e-12';
  });
  test('Analytical', 'Sinusoid: AVAR = A^2 sin^4(pi tau/T)/(pi tau/T)^2 (zeros at tau = kT, 2/pi at T/2)', () => {
    // For y = A sin(2 pi t / T), Allan variance vanishes when tau is an integer multiple of T.
    const T = 1, dt = 0.001, n = 200000; const y = new Float64Array(n);
    for (let k = 0; k < n; k++) y[k] = Math.sin(2 * Math.PI * k * dt / T);
    const c = A.allanDeviation(y, dt, { ms: [1000, 2000, 500] });
    assert(c.adev[0] < 1e-9 && c.adev[1] < 1e-9, 'ADEV at tau=T should be ~0, got ' + c.adev[0]);
    // tau = T/2: sigma^2 = A^2 sin^4(pi tau/T) / (pi tau/T)^2  ->  A^2/(pi/2)^2
    close(c.adev[2], 1 / (Math.PI / 2), 1e-4, 'tau=T/2');
    return 'zeros at tau=T,2T; tau=T/2 matches 2/pi';
  });
  test('Analytical', 'Overlapping == non-overlapping estimator at m = 1', () => {
    const y = A.synthesize({ fs: 100, duration: 50, N: 0.01, seed: 3 });
    const o = A.allanDeviation(y, 0.01, { ms: [1] }).avar[0], no = A.avarNonOverlapping(y, 0.01, 1);
    close(o, no, 1e-10, 'AVAR(m=1)'); return 'identical to 1e-10';
  });
  test('Analytical', 'Offset invariance (adding 1e3 to data changes nothing)', () => {
    const y = A.synthesize({ fs: 200, duration: 300, N: 1e-3, seed: 9 }); const y2 = y.map(v => v + 1e3);
    const a = A.allanDeviation(y, 0.005), b = A.allanDeviation(y2, 0.005); let worst = 0;
    for (let i = 0; i < a.adev.length; i++) worst = Math.max(worst, close(b.adev[i], a.adev[i], 1e-6, 'tau=' + a.tau[i]));
    return 'max rel change ' + worst.toExponential(2);
  });
  test('Analytical', 'Linearity: scaling data by s scales ADEV by s (deg/s -> rad/s)', () => {
    const y = A.synthesize({ fs: 100, duration: 100, N: 0.05, seed: 4 }); const ys = A.toSI(y, 'deg/s');
    const a = A.allanDeviation(y, 0.01), b = A.allanDeviation(ys, 0.01);
    for (let i = 0; i < a.adev.length; i++) close(b.adev[i], a.adev[i] * A.DEG, 1e-12, 'tau=' + a.tau[i]);
    return 'exact';
  });

  /* ---------------- 3. Monte-Carlo statistical validation ---------------- */
  test('Statistical', 'White noise: ADEV follows N/sqrt(tau) within 3 sigma at every tau', () => {
    const N = 2e-3, fs = 100; const y = A.synthesize({ fs, duration: 3600, N, seed: 11 });
    const c = A.allanDeviation(y, 1 / fs); let viol = 0, worstZ = 0;
    for (let i = 0; i < c.tau.length; i++) {
      const th = N / Math.sqrt(c.tau[i]); const z = Math.abs(c.adev[i] / th - 1) / c.relErr[i];
      worstZ = Math.max(worstZ, z); if (z > 3) viol++;
    }
    assert(viol === 0, viol + ' points outside 3 sigma'); return 'worst |z| = ' + worstZ.toFixed(2) + ' over ' + c.tau.length + ' points';
  });
  test('Statistical', 'White noise: fitted N within 2% (10 seeds), unbiased', () => {
    const N = 5e-3, fs = 200; const errs = [];
    for (let s = 1; s <= 10; s++) {
      const y = A.synthesize({ fs, duration: 1800, N, seed: 100 + s });
      const f = A.fitNoiseModel(A.allanDeviation(y, 1 / fs)); errs.push(f.coef.N / N - 1);
    }
    const mean = errs.reduce((a, b) => a + b) / errs.length, worst = Math.max(...errs.map(Math.abs));
    assert(worst < 0.02, 'worst error ' + (worst * 100).toFixed(2) + '%'); assert(Math.abs(mean) < 0.007, 'mean bias ' + (mean * 100).toFixed(2) + '%');
    return 'mean bias ' + (mean * 100).toFixed(3) + '%, worst ' + (worst * 100).toFixed(2) + '%';
  });
  test('Statistical', 'White + rate random walk: N within 3%, K within 30% (2 h record, 6 seeds, median)', () => {
    const N = 1e-3, K = 2e-5, fs = 50; const nE = [], kE = [];
    for (let s = 1; s <= 6; s++) {
      const y = A.synthesize({ fs, duration: 7200, N, K, seed: 200 + s });
      const f = A.fitNoiseModel(A.allanDeviation(y, 1 / fs)); nE.push(Math.abs(f.coef.N / N - 1)); kE.push(f.coef.K / K - 1);
    }
    const medK = kE.slice().sort((a, b) => a - b)[3];
    assert(Math.max(...nE) < 0.03, 'N error ' + Math.max(...nE)); assert(Math.abs(medK) < 0.30, 'median K error ' + medK);
    return 'max N err ' + (Math.max(...nE) * 100).toFixed(2) + '%, median K err ' + (medK * 100).toFixed(1) + '% (K is limited by few long-tau clusters)';
  });
  test('Statistical', 'Quantized white noise: Q term detected, N still within 5%', () => {
    const N = 1e-3, fs = 1000, lsb = 0.02; const y = A.synthesize({ fs, duration: 600, N, lsb, seed: 21 });
    const f = A.fitNoiseModel(A.allanDeviation(y, 1 / fs));
    close(f.coef.N, N, 0.05, 'N'); assert(f.coef.Q > 0, 'Q not detected');
    // quantization of white-noise samples adds white noise of variance lsb^2/12 per sample (Widrow); in AVAR this appears as Q = lsb*dt/sqrt(12)... reported
    return 'N=' + f.coef.N.toExponential(3) + ', Q=' + f.coef.Q.toExponential(3);
  });

  /* ---------------- 4. Noise-model fitting ---------------- */
  function analyticCurve(coef, t0, t1, per) {
    const tau = [], avar = [], relErr = [];
    for (let e = Math.log10(t0); e <= Math.log10(t1) + 1e-9; e += 1 / per) { const t = Math.pow(10, e); tau.push(t); avar.push(A.modelAvar(coef, t)); relErr.push(0.05); }
    return { tau, avar, adev: avar.map(Math.sqrt), relErr };
  }
  test('Fitting', 'Exact recovery of all five IEEE 952 coefficients from noiseless curve', () => {
    const coef = { Q: 1e-6, N: 3e-4, B: 2e-5, K: 1e-6, R: 1e-8 };
    const f = A.fitNoiseModel(analyticCurve(coef, 1e-3, 1e5, 10)); let worst = 0;
    for (const k of A.TERMS) worst = Math.max(worst, close(f.coef[k], coef[k], 1e-6, k));
    return 'max rel err ' + worst.toExponential(2);
  });
  test('Fitting', 'Non-negativity: absent terms are returned as exactly zero', () => {
    const coef = { Q: 0, N: 1e-3, B: 0, K: 5e-6, R: 0 }; const f = A.fitNoiseModel(analyticCurve(coef, 1e-2, 1e4, 10));
    assert(f.coef.Q === 0 && f.coef.B === 0 && f.coef.R === 0, 'spurious terms ' + JSON.stringify(f.coef));
    close(f.coef.N, 1e-3, 1e-8, 'N'); close(f.coef.K, 5e-6, 1e-8, 'K'); return 'used terms: ' + f.usedTerms.join(',');
  });
  test('Fitting', 'Slope method agrees with closed form on separated N/K curve', () => {
    const coef = { N: 1e-3, K: 1e-7 }; // crossover at tau = sqrt(3) N/K ~ 1.7e4 s: well separated
    const c = analyticCurve(coef, 1e-2, 1e8, 20); const s = A.slopeMethod(c);
    const rN = close(s.N, 1e-3, 0.03, 'N'), rK = close(s.K, 1e-7, 0.03, 'K');
    return 'N err ' + (rN * 100).toFixed(2) + '%, K err ' + (rK * 100).toFixed(2) + '%';
  });
  test('Fitting', 'Slope method returns null for K when the curve has no +1/2 region', () => {
    const c = analyticCurve({ N: 1e-3 }, 1e-2, 1e3, 10); const s = A.slopeMethod(c);
    assert(s.K === null, 'expected K null'); assert(s.B === null, 'expected B null'); close(s.N, 1e-3, 1e-6, 'N'); return 'K,B = null as expected';
  });
  test('Fitting', 'Bias-instability plateau: B = sigma_min / 0.6643', () => {
    const c = analyticCurve({ B: 1e-5 }, 1, 1e3, 5); const s = A.slopeMethod(c);
    close(s.B, 1e-5, 1e-9, 'B'); close(A.BI_FACTOR, 0.664282, 1e-5, 'factor'); return 'factor = ' + A.BI_FACTOR.toFixed(6);
  });

  /* ---------------- 5. Units & conversions ---------------- */
  test('Units', 'Datasheet -> SI conversions', () => {
    close(A.datasheetToSI(0.1, 'deg/sqrt(h)'), 0.1 * Math.PI / 180 / 60, 1e-15, 'ARW');
    close(A.datasheetToSI(10, 'deg/h'), 10 * Math.PI / 180 / 3600, 1e-15, 'BI');
    close(A.datasheetToSI(100, 'ug/sqrt(Hz)'), 100e-6 * 9.80665, 1e-15, 'accel ND');
    close(A.datasheetToSI(0.004, 'deg/s/sqrt(Hz)'), 0.004 * Math.PI / 180, 1e-15, 'gyro ND');
    throws(() => A.datasheetToSI(1, 'furlong'), 'unknown unit'); throws(() => A.datasheetToSI(NaN, 'ug'), 'NaN');
    return 'ok';
  });
  test('Units', 'SI -> datasheet round trip', () => {
    const g = A.datasheetUnits({ N: A.datasheetToSI(0.15, 'deg/sqrt(h)'), B: A.datasheetToSI(4, 'deg/h'), K: 1e-6 }, 'gyro');
    close(g.N.value, 0.15, 1e-12, 'ARW'); close(g.B.value, 4, 1e-12, 'BI');
    const a = A.datasheetUnits({ N: A.datasheetToSI(60, 'ug/sqrt(Hz)'), B: A.datasheetToSI(40, 'ug'), K: 0 }, 'accel');
    close(a.N.value, 60, 1e-12, 'accel ND'); close(a.B.value, 40, 1e-12, 'accel BI'); return 'ok';
  });
  test('Units', 'Continuous -> discrete noise (Kalibr convention)', () => {
    close(A.densityToDiscrete(1e-3, 400), 2e-2, 1e-15, 'sigma_d'); close(A.randomWalkToDiscrete(4e-4, 400), 2e-5, 1e-15, 'sigma_bd'); return 'ok';
  });

  /* ---------------- 6. Parsing, timing, invalid input ---------------- */
  test('Input', 'CSV with header, comments, blank lines and a bad row', () => {
    const p = A.parseDelimited('# IMU log\n\ntime,gx,gy\n0,1,2\n0.01,1.5,2.5\nfoo,bar,baz\n0.02,1.25,2.25\n');
    assert(p.headers.join('|') === 'time|gx|gy', 'headers ' + p.headers); assert(p.rows === 3 && p.badRows === 1, 'rows ' + p.rows + ' bad ' + p.badRows);
    assert(p.columns[1][2] === 1.25, 'value'); return 'ok';
  });
  test('Input', 'ROS "rostopic echo -p" layout: %time header, ns stamps, string column', () => {
    const txt = '%time,field.header.seq,field.header.frame_id,field.angular_velocity.x\n' +
      '1700000000000000000,1,imu_link,0.001\n1700000000005000000,2,imu_link,0.002\n1700000000010000000,3,imu_link,0.003\n';
    const p = A.parseDelimited(txt);
    assert(p.headers[0] === '%time' && p.rows === 3, 'header/rows'); assert(p.numeric.join() === 'true,true,false,true', 'numeric flags ' + p.numeric);
    assert(A.guessTimeScale(p.columns[0]).unit === 'ns', 'ns detection'); return 'ok';
  });
  test('Input', 'Semicolon, tab and whitespace delimiters; headerless', () => {
    assert(A.parseDelimited('a;b\n1;2\n3;4\n5;6').delimiter === ';', 'semicolon');
    assert(A.parseDelimited('1\t2\n3\t4\n5\t6').headers[0] === 'col0', 'tab headerless');
    assert(A.parseDelimited('1  2\n3 4\n  5 6').columns[1][2] === 6, 'whitespace'); return 'ok';
  });
  test('Input', 'Time unit inference (s, ms, us, ns)', () => {
    const mk = (d) => Float64Array.from({ length: 100 }, (_, i) => 1e3 + i * d);
    assert(A.guessTimeScale(mk(0.005)).unit === 's', 's'); assert(A.guessTimeScale(mk(5)).unit === 'ms', 'ms');
    assert(A.guessTimeScale(mk(2500)).unit === 'us', 'us'); assert(A.guessTimeScale(mk(5e6)).unit === 'ns', 'ns'); return 'ok';
  });
  test('Input', 'Timing diagnostics detect gaps and jitter', () => {
    const t = []; for (let i = 0; i < 1000; i++) if (i < 400 || i >= 410) t.push(i * 0.01);
    const d = A.timingDiagnostics(Float64Array.from(t));
    assert(d.gaps === 1 && d.missingSamples === 10, 'gaps ' + d.gaps + ' missing ' + d.missingSamples); close(d.fs, 100, 1e-9, 'fs'); return 'ok';
  });
  test('Input', 'Invalid inputs rejected', () => {
    throws(() => A.allanDeviation([1, 2, 3, 4], 0), 'dt=0'); throws(() => A.allanDeviation([1, 2, 3, 4], -1), 'dt<0');
    throws(() => A.allanDeviation([1, NaN, 3, 4], 1), 'NaN'); throws(() => A.allanDeviation([1, 2], 1), 'n<3');
    throws(() => A.parseDelimited(''), 'empty'); throws(() => A.parseDelimited('a,b\nx,y'), 'non-numeric');
    throws(() => A.guessTimeScale(Float64Array.from([3, 2, 1])), 'decreasing time');
    throws(() => A.fitNoiseModel({ tau: [1], avar: [1] }), 'single point'); return 'ok';
  });
  test('Input', 'Boundary: minimum record (n = 3) works', () => {
    // two first differences (+1, -1): AVAR = (1 + 1) / (2 * 2) = 0.5
    const c = A.allanDeviation([0, 1, 0], 1); assert(c.tau.length === 1 && c.m[0] === 1, 'grid'); close(c.adev[0], Math.SQRT1_2, 1e-12, 'adev'); return 'ADEV = 1/sqrt(2) by hand';
  });
  test('Input', 'Clipping and quantization warnings', () => {
    const y = A.synthesize({ fs: 100, duration: 100, N: 0.1, seed: 2 }).map(v => Math.max(-0.05, Math.min(0.05, v)));
    const d = A.channelDiagnostics(y, 'gyro'); assert(d.warnings.some(w => /clipping/.test(w)), 'no clipping warning');
    const q = A.channelDiagnostics(Float64Array.from({ length: 1000 }, (_, i) => (i % 3) * 0.1), 'accel');
    assert(q.warnings.some(w => /quantization/.test(w)), 'no quantization warning');
    const clean = A.channelDiagnostics(A.synthesize({ fs: 100, duration: 100, N: 0.1, seed: 2, lsb: 0.01 }), 'gyro');
    assert(!clean.warnings.some(w => /clipping/.test(w)), 'false clipping alarm on unclipped quantized data'); return 'ok (incl. no false alarm)';
  });

  /* ---------------- 7. Exports ---------------- */
  test('Export', 'Kalibr / OpenVINS / VINS-Fusion files contain correct values and inflation', () => {
    const e = A.exportConfigs({ gyrN: 1e-3, gyrK: 2e-5, accN: 3e-3, accK: 4e-4, rate: 200, inflateN: 2, inflateK: 10 });
    assert(/gyroscope_noise_density: 2\.000000e-3/.test(e.kalibr), 'kalibr gyro N'); assert(/accelerometer_random_walk: 4\.000000e-3/.test(e.kalibr), 'kalibr acc K');
    assert(/^%YAML:1\.0/.test(e.openvins), 'openvins header'); assert(/gyr_w: 2\.000000e-4/.test(e.vins), 'vins gyr_w'); return 'ok';
  });
  test('Export', 'Aggregation across axes (max / mean / rms)', () => {
    assert(A.aggregate([1, 2, 3], 'max') === 3, 'max'); assert(A.aggregate([1, 2, 3], 'mean') === 2, 'mean');
    close(A.aggregate([3, 4], 'rms'), Math.sqrt(12.5), 1e-15, 'rms'); assert(A.aggregate([null, NaN]) === null, 'empty'); return 'ok';
  });

  /* ---------------- 8. Performance ---------------- */
  test('Performance', '2 h @ 200 Hz single axis (1.44 M samples) under 3 s', () => {
    const y = A.synthesize({ fs: 200, duration: 7200, N: 1e-3, K: 1e-5, seed: 5 });
    const t0 = performance.now(); const c = A.allanDeviation(y, 0.005); const ms = performance.now() - t0;
    assert(ms < 3000, ms.toFixed(0) + ' ms'); return ms.toFixed(0) + ' ms for ' + c.tau.length + ' taus';
  });

  /* ---------------- 9. EXPERIMENTAL ---------------- */
  test('Experimental', '[informational] flicker approximation: sigma_min / (0.664 B)', () => {
    const B = 1e-4; const y = A.synthesize({ fs: 50, duration: 7200, N: 1e-4, B, seed: 31 });
    const c = A.allanDeviation(y, 0.02); const mn = A.minimum(c); const r = mn.adev / (A.BI_FACTOR * B);
    assert(r > 0.5 && r < 2, 'ratio ' + r.toFixed(2)); return 'ratio = ' + r.toFixed(3) + ' at tau = ' + mn.tau.toFixed(1) + ' s (demo generator only, not used for validation claims)';
  });

  window.TEST_RESULTS = results;
  const pass = results.filter(r => r.pass).length;
  const root = document.getElementById('out');
  root.innerHTML = `<h2 class="${pass === results.length ? 'ok' : 'bad'}">${pass} / ${results.length} tests passed</h2>` +
    '<table><tr><th>Group</th><th>Test</th><th>Result</th><th>Detail</th><th>ms</th></tr>' +
    results.map(r => `<tr class="${r.pass ? 'ok' : 'bad'}"><td>${r.group}</td><td>${r.name}</td><td>${r.pass ? 'PASS' : 'FAIL'}</td><td>${r.detail}</td><td>${r.ms.toFixed(0)}</td></tr>`).join('') + '</table>';
  document.title = `${pass}/${results.length} passed`;
})();
