# Tauline IMU Noise Analyzer: user guide

## 1. Record good data (this matters more than the software)
1. Fix the IMU rigidly to a heavy, stable surface. Do not let fans, pumps or people walking past shake it.
2. Power it on and let it warm up for 15 to 30 minutes. Discard that portion of the log.
3. Log at your normal operating rate, with your normal filter / ODR settings. The noise you measure depends on those settings.
4. Record for **at least 1 hour**. Use 3 to 6 hours if you need bias instability and random walk, and overnight for tactical-grade sensors.
5. Save a CSV/TSV file with a timestamp column and the 3 gyro and 3 accel columns.
   - ROS 1: `rostopic echo -p /imu/data > imu.csv`
   - ROS 2: `ros2 bag` → export with `rosbags`, or `ros2 topic echo --csv /imu`
   - Arduino / embedded: print `t_us,gx,gy,gz,ax,ay,az` over serial and capture it with any serial logger.

## 2. Analyse
1. Open `app/index.html` (or the hosted version) and drop in the file.
2. Check the column mapping. The tool recognises ROS field names, names like `gyro_x`, `gx` and `wx`, and the positional order t, gx, gy, gz, ax, ay, az. It also guesses deg/s vs rad/s and g vs m/s² from the data.
3. Click **Compute Allan deviation**. A 6-axis, 2-hour log takes a few seconds.
4. Read the **data-quality notices** first. Gaps, jitter, clipping, motion or a short record will all bias the results.

## 3. Interpret the plot
- **Slope −½ region** (short τ): white noise. Its value on the line at τ = 1 s is N.
- **Flat bottom**: bias instability. B = σ_min / 0.664.
- **Slope +½ region** (long τ): rate random walk. Its value on the line at τ = 3 s is K.
- **Error bars** grow at long τ. Never trust a single point near the right-hand edge.
- **Fit rms** below 0.03 (log10) means the five-term model describes your sensor well. Above about 0.1, look for a non-static or non-stationary recording.

## 4. Export
- Choose **max** across axes for a conservative single value per sensor, which is what Kalibr and OpenVINS need.
- Inflation: keep ×1 for the measured truth. Many practitioners inflate noise when the estimator runs on a moving, vibrating, temperature-varying platform. Tune this on evidence, never blindly.
- Download Kalibr `imu.yaml`, the OpenVINS `kalibr_imu_chain.yaml`, a VINS-Fusion snippet, full JSON, the curves as CSV, or a printable PDF report (use the browser's "Save as PDF").

## 5. Datasheet converter
Use it when you have no hardware yet. Enter the datasheet noise density and bias instability, and the converter gives the SI continuous-time values and the per-sample σ at your rate. Random-walk values derived from datasheets are heuristic.

## 6. Troubleshooting
| Symptom | Likely cause |
|---|---|
| Curve rises from the start | Sensor moving, or a strong temperature drift |
| Bumps or oscillation in the curve | Periodic vibration (fans, motors), or the sensor's own internal filtering |
| K "not resolved" | Record too short; log longer |
| Q detected, N looks odd at short τ | Coarse quantization (low-resolution ADC or integer output); check the LSB |
| N differs from the datasheet by more than 2× | Wrong unit selection, a different ODR/filter setting, or an atypical part |
