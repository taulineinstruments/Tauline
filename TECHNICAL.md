# Tauline IMU Noise Analyzer: technical reference (v1.0.0)

## 1. Purpose and scope

The analyzer turns a **static** recording from a MEMS or tactical-grade IMU into stochastic noise coefficients and into the parameter files consumed by visual-inertial and inertial estimators (Kalibr, OpenVINS, VINS-Fusion, custom EKFs).

**Intended operating conditions**
- The sensor is stationary and mechanically isolated, at a stable temperature, after warm-up.
- Sampling is uniform. Timestamps may contain jitter below 5% and occasional dropped samples.
- The record lasts at least 1 hour. Use 3 to 6 hours or more if bias instability and rate random walk matter.
- The sample rate is between 1 Hz and 20 kHz (the limit for time-unit auto-detection; the estimator itself has no limit).

**Out of scope:** qualification or certification testing, safety-critical acceptance, temperature modelling, scale-factor/misalignment calibration, and dynamic (moving) data.

## 2. Pipeline

```
CSV/TSV ──parse──► columns ──units──► SI rate samples y_k (rad/s, m/s²)
                                    │
     timestamps ──► median dt, jitter, gaps, monotonicity   (timingDiagnostics)
                                    │
     y_k ──► mean removal ──► Kahan-compensated integration θ_k
                                    │
     θ ──► overlapping AVAR at log-spaced m (default 10/decade, τ ≤ T/10)
                                    │
     ├─► weighted NNLS fit of the IEEE 952 five-term model  → Q, N, B, K, R
     ├─► slope-line method (cross-check)                     → N, K, B
     └─► channel diagnostics (clipping, quantization, motion)
                                    │
     axes combined (max / RMS / mean) × inflation ──► Kalibr / OpenVINS / VINS-Fusion / JSON / CSV / report
```

## 3. Equations

### 3.1 Overlapping Allan variance
For rate samples $y_k$ ($k = 0..n-1$) at interval $\tau_0$, mean removed:

$$\theta_0 = 0,\qquad \theta_{k+1} = \theta_k + \tau_0\,(y_k - \bar y)$$

$$\sigma^2(\tau) = \frac{1}{2\tau^2 (N - 2m)} \sum_{k=0}^{N-2m-1} \left(\theta_{k+2m} - 2\theta_{k+m} + \theta_k\right)^2,\qquad \tau = m\tau_0,\; N = n + 1$$

This is the fully overlapping estimator (IEEE Std 1139; Riley, NIST SP 1065). Each τ is computed in O(n) time. Removing the mean leaves σ² exactly unchanged, because the second difference cancels linear terms, and it removes the catastrophic cancellation that a 9.8 m/s² gravity offset would otherwise cause in the cumulative sum.

### 3.2 Confidence
The plotted 1σ fractional uncertainty is $1/\sqrt{2(n/m - 1)}$ (IEEE Std 952-1997, Annex C). This is conservative for the overlapping estimator with white noise, and **optimistic for random-walk-dominated long τ**. That is why the default curve is capped at τ ≤ T/10.

### 3.3 Noise model (IEEE Std 952-1997 / 647)

| Term | Process | σ²(τ) | Log-log slope of σ |
|---|---|---|---|
| Q | quantization | 3Q²/τ² | −1 |
| N | white rate noise (ARW / VRW) | N²/τ | −½ |
| B | bias instability (flicker) | (2 ln2/π) B² | 0 |
| K | rate random walk | K²τ/3 | +½ |
| R | rate ramp | R²τ²/2 | +1 |

**Fit.** We minimise $\sum_i w_i^2\,\big((\mathbf{f}(\tau_i)\cdot\mathbf{c} - \sigma_i^2)/\sigma_i^2\big)^2$ subject to $c_j = X_j^2 \ge 0$. Here $w_i = 1/(2\,\epsilon_i)$, where $\epsilon_i$ is the fractional ADEV uncertainty. The optimum is found exactly by solving the column-scaled normal equations for each of the 31 non-empty active sets and keeping the best feasible one. The relative residual makes the fit scale-free across the many decades of σ.

**Slope-line method.** This is the IEEE 952 Annex C procedure, also used by MathWorks' Navigation Toolbox example. The local slope is estimated by central differences in log-log space.
- N: take the point whose slope is closest to −½ and read the −½ line at τ = 1 s.
- K: take the point closest to +½ and read the +½ line at τ = 3 s.
- B: take the point closest to 0; B = σ/0.6643.

A term is reported *not resolved* when no slope lies within ±0.15 of the target.

### 3.4 Units
| Quantity | SI (exported) | Datasheet unit | Factor from SI |
|---|---|---|---|
| Gyro N | rad/s/√Hz | °/√h | × (180/π) × 60 |
| Gyro B | rad/s | °/h | × (180/π) × 3600 |
| Gyro K | rad/s²/√Hz | °/h/√h | × (180/π) × 3600 × 60 |
| Accel N | m/s²/√Hz | µg/√Hz | ÷ 9.80665 × 10⁶ |
| Accel N | m/s²/√Hz | m/s/√h | × 60 |
| Accel B | m/s² | µg | ÷ 9.80665 × 10⁶ |
| Accel K | m/s³/√Hz | µg/√s | ÷ 9.80665 × 10⁶ |

Continuous to discrete (Kalibr convention): $\sigma_d = N\sqrt{f_s}$, $\sigma_{bd} = K/\sqrt{f_s}$.

## 4. Validation evidence

Everything below is reproduced by opening `app/tests/tests.html`. The current status is **32 / 32 passing** (Chromium-based browser, 12 Dec 2026).

| Category | Check | Result (latest run) |
|---|---|---|
| Independent reference | OADEV at 12 cluster sizes vs separate Python implementation (`validation/reference_oadev.py`: direct cluster averages, `math.fsum`) on 20,000 Lehmer-generator samples | max rel. diff **1.4 × 10⁻¹³** |
| Closed form | Linear ramp: σ = Rτ/√2 | max rel. err 4.9 × 10⁻¹³ (42 τ) |
| Closed form | Sinusoid: zeros at τ = kT, σ(T/2) = 2A/π | pass (< 10⁻⁹, 10⁻⁴) |
| Closed form | Constant input gives σ = 0; overlapping equals non-overlapping at m = 1 | pass |
| Invariance | +10³ offset; deg/s → rad/s linear scaling | rel. change 2.5 × 10⁻¹² / exact |
| Monte-Carlo | White noise: every τ within 3σ of N/√τ (51 points) | worst z = 1.46 |
| Monte-Carlo | Fitted N over 10 seeds | bias −0.15 %, worst 0.57 % |
| Monte-Carlo | N + K, 2 h record, 6 seeds | N worst 0.38 %, K median −6.4 % |
| Fit | Noiseless five-term curve: all coefficients recovered | max rel. err 8 × 10⁻¹⁵ |
| Fit | Absent terms returned as exactly 0 (NNLS) | pass |
| Fit | Slope method on separated N/K curve; "not resolved" logic | pass |
| Input | CSV/TSV/whitespace, comments, bad rows, ROS `rostopic echo -p` layout with text column, s/ms/µs/ns inference, gaps, invalid inputs, n = 3 boundary | pass |
| Diagnostics | Clipping pile-up detected; no false alarm on quantized data | pass |
| Export | Kalibr / OpenVINS / VINS-Fusion values and inflation | pass |
| Performance | 1.44 M samples, 57 τ | 144 ms |

**End-to-end demo (6 h, 50 Hz, 6 axes, synthetic truth).**
- Gyro N recovered to within 0.3 %, accel N to within 0.3 %.
- K is within about −46 % / +36 % (gyro) and −28 % / −9 % (accel) per axis. This spread is expected given the few independent long-τ clusters.

### Verified vs experimental
- **Verified:** the OADEV estimator, the unit conversions, white-noise (N) extraction, exact model-fit algebra, parsing and diagnostics as tested above.
- **Statistically characterised, wider uncertainty:** K and R. Their accuracy is limited by record length, not by the algorithm.
- **Experimental:**
  - The synthetic flicker (B) generator, a sum of Gauss–Markov processes. In the demo it overstates B by about 1.6×.
  - The plateau approximation for B.
  - The datasheet heuristic K ≈ B/√T_c in the converter.
- **Not yet validated against published third-party reference tables.** The NIST SP 1065 1000-point suite was not machine-readable in this session. Adding it to `fixtures.js` is a priority task.

## 5. Known numerical limitations
- ROS nanosecond epoch stamps (~1.7 × 10¹⁸) exceed 2⁵³ and are quantized to about 256 ns when parsed as doubles. That is negligible (5 × 10⁻⁵ relative) at 200 Hz and becomes significant only above about 100 kHz.
- Gaps are not interpolated. The analysis treats samples as uniform and warns when it finds gaps.
- The whole file is parsed in memory. Logs of roughly 300 MB or more may exhaust browser memory.
- The fit uses the τ grid as given. Points at τ approaching the record length have heavy-tailed errors, hence the T/10 default cap.

## 6. References
1. IEEE Std 952-1997 (R2008), *IEEE Standard Specification Format Guide and Test Procedure for Single-Axis Interferometric Fiber Optic Gyros*, Annex C.
2. IEEE Std 1139-2008, *Definitions of Physical Quantities for Fundamental Frequency and Time Metrology*.
3. W. J. Riley, *Handbook of Frequency Stability Analysis*, NIST SP 1065 (2008).
4. N. El-Sheimy, H. Hou, X. Niu, "Analysis and Modeling of Inertial Sensors Using Allan Variance", *IEEE Trans. Instrum. Meas.* 57(1), 2008.
5. Kalibr wiki, "IMU Noise Model" (ethz-asl/kalibr).
