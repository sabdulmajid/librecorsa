# Local research control

This opt-in bridge controls the actual LibreCorsa `/play` application. It uses the original LC26 rigid-body car, authored LC26 mesh, RISE Short circuit, scene, lighting, cameras and post-processing. It does not use a replacement renderer. Normal game sessions do not enable the bridge.

Use Node 24 and a browser with WebGL 2 hardware acceleration. Install the locked dependencies, then start the app with its online service disabled:

```sh
npm ci
NEXT_PUBLIC_ONLINE_API='' npm run dev -- --hostname 127.0.0.1 --port 3015
```

Open `http://127.0.0.1:3015/play?research=1&sim=main&lc26engine=rigid&track=rwanda_official_short`. The bridge only installs on localhost or 127.0.0.1 with `research=1`. Wait until `window.__librecorsaResearch.ready === true`. Readiness requires the authored track mesh and LC26 body, with the procedural track fallback hidden.

## Action and observation

```js
const api = window.__librecorsaResearch;
const first = api.reset({seed:0, mode:'agent', initial_speed_mps:5, max_steps:30000});
const next = api.step([0.1, 0.4]); // steer right, 40% throttle
```

The action is `[steer,signed_pedal]`, each in `[-1,1]`. Positive steer turns right. A positive pedal means throttle; a negative pedal means brake. Each action advances exactly 20 native car ticks of 2 ms, or 40 ms. The native car uses four integration substeps per tick. The game applies its ordinary steering, transmission, clutch and electronic-aid behavior. `applied_controls_per_tick` records the processed controls actually passed to the vehicle, which can differ from requested controls due to these systems.

Physics does not advance between calls. The bridge disables the worker, animation-loop physics, human control overrides, automatic recovery, cool-down control, and practice automatic restarts. Each episode creates a fresh car and resets weather and road evolution. The start retains the native flying-start/out-lap rules. The requested 5 m/s may differ slightly from the measured forward speed because the road has grade and banking.

Each response contains `state`, `reward`, `terminated`, `truncated`, `info` and `image`. The image is RGB uint8, 64×64, encoded as `rgb_base64`. It scales the complete 1280×720 native canvas to 64×64 with browser bilinear sampling; this changes the aspect ratio. Use a 1280×720 browser viewport with device scale 1 for this profile. Episode, step and tick identifiers accompany the image. The full native image is available from `api.capture()` as a PNG data URL. Neither image includes the separate HTML HUD.

The fixed policy camera is the original `tv_pod` camera. `api.camera('chase')` is available for a spectator still. It does not advance physics. Restore `api.camera('tv_pod')` before another step. The model must use only the declared image and onboard speed/yaw-rate values. Track position, route progress, setup details and other privileged `info` fields are for the evaluator and data audit.

Research readiness also waits for the original physical atmosphere precompute and blue-noise asset. High graphics is applied before this wait. No episode starts with the classic sky while these resources load. The research cloud seed is fixed at `0`, including after weather/reset updates; normal play keeps its existing seed behavior. `info.fidelity.sky` records the measured readiness and seed. Pixel identity across GPU backends is not claimed.

The profile uses High graphics with adaptation off, full realism, default vehicle chassis and tyre setups, automatic gears/clutch, semi-pro aids, and no gamepad steering aid or automatic overtake. Racing-line display is off. `info.fidelity` records the measured loaded meshes, fallback state, GPU renderer, canvas dimensions, actual graphics plan and car setup. A deployment must reject software rendering or a fallback scene before collecting data.

## Native reference controller

`mode:'native_reference'` permits `api.teacher_action()`. This returns a privileged recommendation from the native planner. It does not advance physics or update the player's steering-assist/TC/ABS state. Recommendations are cached for the current tick. Call ordinary `api.step(recommendation.action)` to hold the recommendation for 40 ms through the same player path used by the model. The native autopilot remains disabled during execution.

The reference planner uses a 25 m/s speed cap and pace 0.6. These planner settings do not cap an external actor. This is a conservative reference controller, not a learned model and not the original continuously updated native AI. Preserve that label in data and reports.

## Lap and termination rules

Success requires the native lap counter to increase, a valid native last lap, three positive native sector times, a valid non-autopilot `LapRecorder` summary, and sufficient plausible forward route progress. The out-lap is separate from the timed lap. There are no synthetic checkpoint counts.

The bridge rejects a nonfinite state, implausible motion, contact, sustained off-track travel, and a stalled vehicle. Any off-track sample invalidates the strict reference lap. Time limits truncate an episode. An action always completes its 40 ms interval; `first_failure_tick` records the first failed sub-tick. Route-progress reward is supplied only for plausible on-road motion, with a terminal failure penalty.

## Checks

With the app running, use the same installed Node 24 runtime:

```sh
npm run typecheck
CORSA_CHROME_PATH=/path/to/chrome node scripts/research/browser-smoke.mjs
CORSA_CHROME_PATH=/path/to/chrome node scripts/research/reference-lap.mjs
```

On macOS the scripts default to the installed Google Chrome path. On Linux set `CORSA_CHROME_PATH`. `RESEARCH_URL` overrides the app URL. `RESEARCH_OUTPUT` overrides the output directory; defaults are ignored directories under `artifacts/`.

The smoke checks idle time, 20 native ticks per action, repeatable physical reset, camera capture without physics, agent/teacher separation, cached recommendations and matched physical results with or without a teacher query. The reference script saves a labelled native-reference trace and uses the actual game lap validator. It is a pipeline test, not learned driving evidence. Fixed-step physical repeatability was measured in one Chrome/runtime combination; cross-browser pixel identity is not claimed.

Keep `NEXT_PUBLIC_ONLINE_API=''` when building or serving research sessions. Research mode also skips lap upload callbacks and usage counting. Use a fresh browser context, inspect network logs, and verify that no leaderboard, live-heartbeat or usage requests occur.
