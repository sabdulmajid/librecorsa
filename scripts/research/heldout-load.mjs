import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';

const output = process.env.RESEARCH_OUTPUT || 'artifacts/research-heldout-load';
const appUrl = process.env.RESEARCH_URL || 'http://127.0.0.1:3016/play?sim=main&lc26engine=rigid&track=spielberg_inner&research=1';
const expectedAssets = {
  '/tracks/spielberg_inner/track_data.json': 'ceef64e2f4e431223e5827453b3f6bc4e02a39983f0836500e15c62b8c947b76',
  '/tracks/spielberg/spielberg.shared.1502e47b.glb': '9fbd960f93d449698da11cb5762529cdfe722e9c12cab5cefa78ccf83f4b3065',
  '/tracks/spielberg_inner/spielberg_inner.layout.1502e47b.glb': 'd7fcb32c72a8c6f7b7431755a509eafbf541a5128f8d2449da3bee0375338395',
};
const assets = [];
for (const [url, expected] of Object.entries(expectedAssets)) {
  const bytes = await fs.readFile(`public${url}`);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, expected, `Incorrect local asset: ${url}`);
  assets.push({ url, bytes: bytes.length, sha256 });
}
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CORSA_CHROME_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined),
  headless: true, args: process.platform === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-gpu'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const online = [], errors = [], responses = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => { if (/\/api\/(live|laps|usage)/.test(request.url())) online.push(request.url()); });
page.on('response', response => {
  const path = new URL(response.url()).pathname;
  if (Object.hasOwn(expectedAssets, path)) responses.push({ path, status: response.status() });
});
try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__librecorsaResearch?.ready === true, null, { timeout: 180000 });
  const metadata = await page.evaluate(() => {
    const api = window.__librecorsaResearch;
    if (api.active) throw new Error('Expected a fresh, inactive research bridge');
    let referenceResetRejected = false;
    try { api.reset({ mode: 'native_reference' }); }
    catch (error) { referenceResetRejected = /Native reference mode is disabled for the held-out test venue/.test(String(error)); }
    if (!referenceResetRejected || api.active) throw new Error('Held-out reference reset did not fail before episode activation');
    // Do not return or store the transient image, vehicle pose, route map or other test observations.
    const { info, state } = api.reset({ seed: 0, mode: 'agent', initial_speed_mps: 0, max_steps: 1 });
    return { native_reference_reset_rejected: referenceResetRejected, active_after_rejected_reset: false,
      track_id: info.track_id, vehicle: info.vehicle, track_profile: info.track_profile,
      assets_ready: info.assets_ready, mode: info.mode, ai_autopilot: info.ai_autopilot,
      teacher_recommendations_allowed: info.teacher_recommendations_allowed, camera: info.camera,
      native_physics_ticks: info.native_physics_ticks, native_physics_time_ms: info.native_physics_time_ms,
      step_id: state.step_id, tick: state.tick, fidelity: info.fidelity };
  });
  assert.equal(metadata.track_id, 'spielberg_inner');
  assert.equal(metadata.native_reference_reset_rejected, true);
  assert.equal(metadata.vehicle, 'lc26');
  assert.deepEqual(metadata.track_profile, { venue_id: 'spielberg', layout_id: 'spielberg_inner', split: 'test', native_reference_allowed: false });
  assert.equal(metadata.assets_ready, true);
  assert.equal(metadata.ai_autopilot, false);
  assert.equal(metadata.teacher_recommendations_allowed, false);
  assert.equal(metadata.camera, 'tv_pod');
  assert.equal(metadata.step_id + metadata.tick + metadata.native_physics_ticks + metadata.native_physics_time_ms, 0);
  assert.equal(metadata.fidelity.original_car_mesh_loaded, true);
  assert.equal(metadata.fidelity.original_track_mesh_loaded, true);
  assert.equal(metadata.fidelity.procedural_fallback_visible, false);
  assert.equal(metadata.fidelity.actual_main_thread, true);
  assert.equal(metadata.fidelity.actual_track_id, 'spielberg_inner');
  assert.equal(metadata.fidelity.effective_graphics_plan.quality, 'high');
  assert.doesNotMatch(metadata.fidelity.webgl_renderer, /swiftshader|llvmpipe|software/i);
  for (const path of Object.keys(expectedAssets)) assert(responses.some(r => r.path === path && r.status === 200), `Missing native-loader response: ${path}`);
  assert.equal(online.length, 0); assert.equal(errors.length, 0);
  const report = { purpose: 'held_out_asset_loading_only_not_driving_evidence', passed: true,
    teacher_calls: 0, action_steps: 0, exported_images: 0, metadata, assets,
    native_loader_responses: responses, online_requests: online, page_errors: errors };
  await fs.writeFile(`${output}/load-report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await browser.close(); }
