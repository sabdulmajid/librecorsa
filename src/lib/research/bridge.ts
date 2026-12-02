/** Opt-in local research control of the actual DriveSession, never a substitute renderer. */
import type { BuiltTrackData } from '@/lib/track-data';
import type { SimulatorCar } from '@/lib/sim/simulator-car';

export function researchEnabled(): boolean {
  return typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname)
    && new URLSearchParams(window.location.search).get('research') === '1';
}

type Action = [number, number];
/** Split labels apply to this research experiment, not to the normal game's track registry. */
const TRACK_PROFILES = {
  rwanda_official_short: { venue_id: 'rwanda_official', layout_id: 'rwanda_official_short', split: 'train', native_reference_allowed: true },
  spielberg_inner: { venue_id: 'spielberg', layout_id: 'spielberg_inner', split: 'test', native_reference_allowed: false },
} as const;
const trackProfile = (trackId: string) => Object.hasOwn(TRACK_PROFILES, trackId)
  ? { ...TRACK_PROFILES[trackId as keyof typeof TRACK_PROFILES] } : null;

type ResearchCar = SimulatorCar & {
  disableAutoRecovery: boolean;
  researchActionSuggestion: (dt: number) => Action;
  researchAppliedControl: { steer: number; throttle: number; brake: number; ignitionCut: number };
  researchPhysicsTicks: number;
  researchPhysicsTimeMs: number;
};

export interface ResearchHooks {
  track: BuiltTrackData;
  trackId: string;
  carId: () => string;
  car: () => SimulatorCar;
  ready: () => boolean;
  reset: (seed: number, speed: number) => void;
  frame: (action: Action, dt: number, draw: boolean) => void;
  capture: () => HTMLCanvasElement;
  camera: () => string;
  setCamera: (mode: 'tv_pod' | 'chase') => void;
  nativeLap: () => { valid: boolean; autopilot: boolean; lapTimeMs: number; sectorTimesMs: number[]; lapNumber: number } | null;
  fidelity: () => Record<string, unknown>;
}

export function installResearchBridge(hooks: ResearchHooks) {
  let active = false;
  let episodeId = 0, stepId = 0, tick = 0, seed = 0, maxSteps = 30000;
  let mode: 'agent' | 'native_reference' = 'agent';
  let lastS = 0, progress = 0, offTrack = 0, offContinuous = 0, stalled = 0;
  let lapValid = true, ended = true, terminationReason: string | null = null;
  let requested: Action = [0, 0];
  let suggestion: { tick: number; action: Action } | null = null;
  let initialSpeed = 5;
  let startingNativeLap = 0;
  let firstFailureTick: number | null = null;
  const imageCanvas = document.createElement('canvas'); imageCanvas.width = imageCanvas.height = 64;
  const imageContext = imageCanvas.getContext('2d', { willReadFrequently: true })!;
  const car = () => hooks.car() as ResearchCar;
  const image = () => {
    imageContext.drawImage(hooks.capture(), 0, 0, 64, 64);
    const rgba = imageContext.getImageData(0, 0, 64, 64).data;
    const rgb = new Uint8Array(64 * 64 * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4) { rgb[j++] = rgba[i]; rgb[j++] = rgba[i + 1]; rgb[j++] = rgba[i + 2]; }
    return { width: 64, height: 64, channels: 3, dtype: 'uint8', rgb_base64: btoa(String.fromCharCode(...rgb)),
      episode_id: episodeId, step_id: stepId, tick, resize: 'whole_native_canvas_bilinear' };
  };
  const result = (reward = 0, terminated = false, truncated = false, applied: unknown[] = []) => {
    const c = car(), t = c.telemetry;
    return {
      state: { episode_id: episodeId, step_id: stepId, tick, sim_time: tick * 0.002,
        position: c.worldPosition.toArray(), quaternion: c.worldQuaternion.toArray(), speed_mps: c.vxMs,
        yaw_rate: c.yawRateRadS, requested_action: requested.slice() },
      reward, terminated, truncated, image: image(),
      info: { environment: 'actual_librecorsa_drive_session_v1', track_id: hooks.trackId, vehicle: hooks.carId(),
        track_profile: trackProfile(hooks.trackId), assets_ready: hooks.ready(),
        track_length_m: hooks.track.totalLengthM, mode, controller_kind: mode === 'agent' ? 'external_agent' : 'native_planner_reference',
        teacher_enabled: mode === 'native_reference', ai_autopilot: c.aiAutopilot,
        teacher_recommendations_allowed: mode === 'native_reference', native_ai_execution_enabled: c.aiAutopilot,
        reference_profile: { speed_cap_mps: c.aiSpeedCapMs, pace_scale: c.aiPaceScale,
          action_source: 'raw_native_planner_held_40ms', applies_speed_cap_to_external_actor: false },
        auto_recovery_enabled: !c.disableAutoRecovery, main_thread: true, action_dt: 0.04, physics_dt: 0.002,
        seed, initial_speed_mps: initialSpeed, max_steps: maxSteps, camera: hooks.camera(),
        renderer: 'original_DriveSession_WebGL_postFX', fidelity: hooks.fidelity(),
        human_input_enabled: false, physics_advances_only_on_step: true,
        valid_progress_m: progress, route_progress_m: progress, track_s_m: c.sMeters,
        lateral_offset_m: c.lateralOffsetM, lap_valid: lapValid, lap_count: t.lastLapValid === true ? t.lapCount - startingNativeLap : 0,
        off_track_time_s: offTrack, wall_contact_time_s: t.f12026?.wallContactS ?? 0, termination_reason: terminationReason,
        first_failure_tick: firstFailureTick,
        native_lap_count: t.lapCount, native_lap_count_at_reset: startingNativeLap, native_lap_invalid: t.lapInvalid ?? null,
        native_last_lap_valid: t.lastLapValid ?? null, native_out_lap: t.outLap ?? null,
        native_sector_times_ms: t.sectorTimesMs.slice(), native_run_id: t.runId ?? null,
        native_lap_summary: hooks.nativeLap(), native_physics_ticks: c.researchPhysicsTicks, native_physics_time_ms: c.researchPhysicsTimeMs,
        native_last_lap_ms: t.lastLapTimeMs, native_current_lap_ms: t.currentLapTimeMs,
        requested_action_held_for_ticks: applied.length, applied_controls_per_tick: applied,
      },
    };
  };
  const bridge = {
    version: 1,
    get ready() { return hooks.ready(); },
    get active() { return active; },
    reset(params: { seed?: number; initial_speed_mps?: number; max_steps?: number; mode?: 'agent' | 'native_reference' } = {}) {
      if (!hooks.ready()) throw new Error('Actual game assets are not ready');
      const profile = trackProfile(hooks.trackId);
      if (hooks.carId() !== 'lc26' || !profile) throw new Error('Research profile requires LC26 on RISE Short or Spielberg Inner');
      if (params.mode === 'native_reference' && !profile.native_reference_allowed) throw new Error('Native reference mode is disabled for the held-out test venue');
      seed = params.seed ?? 0; initialSpeed = params.initial_speed_mps ?? 5; maxSteps = params.max_steps ?? 30000;
      mode = params.mode ?? 'agent';
      if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 100000) throw new Error('Invalid seed or max_steps');
      if (!Number.isFinite(initialSpeed) || initialSpeed < 0 || initialSpeed > 30) throw new Error('Invalid initial speed');
      if (!['agent', 'native_reference'].includes(mode)) throw new Error('Invalid mode');
      active = true;
      hooks.reset(seed, initialSpeed);
      if (typeof car().researchActionSuggestion !== 'function') throw new Error('LC26 rigid-body research hooks missing');
      car().aiAutopilot = false; car().aiSelfRecovery = false; car().disableAutoRecovery = true;
      episodeId++; stepId = tick = 0; progress = offTrack = offContinuous = stalled = 0;
      requested = [0, 0]; lastS = car().sMeters; lapValid = true; ended = false; terminationReason = null; suggestion = null;
      firstFailureTick = null;
      startingNativeLap = car().telemetry.lapCount;
      hooks.frame(requested, 0, true);
      return result();
    },
    teacher_action() {
      if (!active || ended || mode !== 'native_reference') throw new Error('Native reference mode required');
      if (!suggestion || suggestion.tick !== tick) suggestion = { tick, action: car().researchActionSuggestion(0.04) };
      return { action: suggestion.action.slice(), tick, advances_physics: false, privileged: true, source: 'native_autopilot_recommendation_held_40ms' };
    },
    step(action: Action) {
      if (!active || ended) throw new Error('Reset required');
      if (hooks.camera() !== 'tv_pod') throw new Error('Restore tv_pod camera before policy stepping');
      if (!Array.isArray(action) || action.length !== 2 || !action.every(x => Number.isFinite(x) && Math.abs(x) <= 1)) throw new Error('Expected bounded finite [steer,pedal]');
      requested = action.slice() as Action;
      let reward = 0, failure: string | null = null;
      const applied = [];
      for (let i = 0; i < 20; i++) {
        if (car().aiAutopilot) throw new Error('Autopilot took control of external action interval');
        const before = car().worldPosition.clone();
        const nativeTicksBefore = car().researchPhysicsTicks;
        hooks.frame(requested, 0.002, i === 19); tick++;
        if (car().researchPhysicsTicks !== nativeTicksBefore + 1 || car().researchPhysicsTicks !== tick) throw new Error('Native physics did not advance exactly one 2 ms tick');
        const c = car(), t = c.telemetry;
        applied.push({ tick, requested_action: requested.slice(), ...c.researchAppliedControl });
        if (c.aiAutopilot) throw new Error('Autopilot enabled during action');
        let ds = c.sMeters - lastS; const length = hooks.track.totalLengthM;
        if (ds > length / 2) ds -= length;
        if (ds < -length / 2) ds += length;
        lastS = c.sMeters;
        const displacement = c.worldPosition.distanceTo(before);
        if (![...c.worldPosition.toArray(), c.vxMs, c.yawRateRadS, ds].every(Number.isFinite)) failure ??= 'nonfinite_state';
        if (Math.abs(ds) > displacement * 1.5 + 0.03 || displacement > 0.5) failure ??= 'invalid_progress';
        const road = !t.offTrack && Math.abs(c.lateralOffsetM) <= hooks.track.getSampleAtDistance(c.sMeters).width / 2;
        if (!road) { offTrack += 0.002; offContinuous += 0.002; lapValid = false; }
        else { offContinuous = 0; if (!failure) { progress += ds; reward += ds; } }
        if (offContinuous >= 0.4) failure ??= 'off_track';
        if (t.f12026?.wallContact || (t.f12026?.wallImpact?.speedMs ?? 0) > 1) failure ??= 'collision';
        stalled = Math.abs(c.vxMs) < 0.5 ? stalled + 0.002 : 0;
        if (stalled >= 10) failure ??= 'stalled';
        if (failure && firstFailureTick === null) firstFailureTick = tick;
      }
      stepId++;
      const native = car().telemetry;
      const nativeLap = hooks.nativeLap();
      const complete = native.lapCount > startingNativeLap && native.lastLapValid === true
        && native.lastLapTimeMs !== null && native.lastLapTimeMs > 0
        && native.sectorTimesMs.every(value => value !== null && value > 0)
        && progress >= hooks.track.totalLengthM && nativeLap?.valid === true && nativeLap.autopilot === false;
      const terminated = Boolean(failure) || complete;
      const truncated = !terminated && stepId >= maxSteps;
      if (failure) { lapValid = false; reward -= 10; }
      terminationReason = failure ?? (complete ? lapValid ? 'lap_complete' : 'invalid_lap_complete' : truncated ? 'time_limit' : null);
      ended = terminated || truncated;
      return result(reward, terminated, truncated, applied);
    },
    capture() { return { episode_id: episodeId, step_id: stepId, tick, png_data_url: hooks.capture().toDataURL('image/png') }; },
    camera(mode: 'tv_pod' | 'chase') {
      if (!active || !['tv_pod', 'chase'].includes(mode)) throw new Error('Invalid camera');
      hooks.setCamera(mode); hooks.frame(requested, 0, true);
      return this.capture();
    },
    state() { if (!active) throw new Error('Reset required'); return result(); },
  };
  (window as unknown as { __librecorsaResearch: typeof bridge }).__librecorsaResearch = bridge;
  return bridge;
}
