import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import sharp from 'sharp';
const output = process.env.RESEARCH_OUTPUT || 'artifacts/research-smoke';
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CORSA_CHROME_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true, args: process.platform === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const errors = [], online = [];
page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
page.on('request', r => { if (/\/api\/(live|laps|usage)/.test(r.url())) online.push(r.url()); });
try {
  await page.goto(process.env.RESEARCH_URL || 'http://127.0.0.1:3015/play?sim=main&lc26engine=rigid&track=rwanda_official_short&research=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
  console.log('Page loaded');
  await page.waitForFunction(() => window.__librecorsaResearch?.ready === true, null, { timeout: 180000 });
  console.log('Actual assets ready');
  const call = (method, value) => page.evaluate(({ method, value }) => window.__librecorsaResearch[method](value), { method, value });
  const a0 = await call('reset', { seed: 0, mode: 'agent', initial_speed_mps: 5, max_steps: 100 });
  assert.equal(a0.info.camera, 'tv_pod');
  assert.deepEqual(a0.info.fidelity.sky, { physical_sky_exists: true, atmosphere_ready: true,
    blue_noise_ready: true, physical_sky_showing: true, cloud_seed: 0 });
  console.log(JSON.stringify({ reset: a0.state, fidelity: a0.info.fidelity }));
  await fs.writeFile(`${output}/tv-pod.png`, Buffer.from((await call('capture')).png_data_url.split(',')[1], 'base64'));
  const skyMean = async png => {
    const crop = await sharp(png).extract({ left: 160, top: 20, width: 400, height: 100 }).removeAlpha().toBuffer();
    return (await sharp(crop).stats()).channels.map(x => x.mean);
  };
  const initialSky = await skyMean(await fs.readFile(`${output}/tv-pod.png`));
  await new Promise(resolve => setTimeout(resolve, 600));
  const idle = await call('state');
  assert.deepEqual(idle.state, a0.state);
  assert.equal(idle.info.native_physics_ticks, 0);
  assert.equal(idle.info.native_physics_time_ms, 0);
  assert.equal(idle.info.native_current_lap_ms, a0.info.native_current_lap_ms);
  assert.deepEqual(idle.info.fidelity.driving_setup, a0.info.fidelity.driving_setup);
  await assert.rejects(call('teacher_action'), /Native reference mode required/);
  const actions = Array.from({ length: 10 }, (_, i) => [i < 5 ? 0.04 : -0.02, 0.25]);
  let a = a0;
  let firstActionSky;
  for (const action of actions) {
    a = await call('step', action);
    if (a.state.step_id === 1) {
      const png = Buffer.from((await call('capture')).png_data_url.split(',')[1], 'base64');
      await fs.writeFile(`${output}/tv-pod-first-action.png`, png);
      firstActionSky = await skyMean(png);
    }
  }
  assert(Math.max(...initialSky.map((value, i) => Math.abs(value - firstActionSky[i]))) < 15,
    'Initial sky changed abruptly at the first action');
  assert.deepEqual(a.info.fidelity.sky, a0.info.fidelity.sky);
  assert.equal(a.state.tick, 200); assert.equal(a.info.native_physics_ticks, 200);
  assert.equal(a.info.native_physics_time_ms, 400);
  await call('camera', 'chase'); await call('capture'); await call('camera', 'tv_pod');
  const b0 = await call('reset', { seed: 0, mode: 'agent', initial_speed_mps: 5, max_steps: 100 });
  let b = b0;
  for (const action of actions) b = await call('step', action);
  const physical = x => ({ position: x.state.position, quaternion: x.state.quaternion, speed: x.state.speed_mps,
    yaw: x.state.yaw_rate, nativeTime: x.info.native_physics_time_ms, lapTime: x.info.native_current_lap_ms,
    fuel: x.info.fidelity.driving_setup.fuelKg, controls: x.info.applied_controls_per_tick });
  assert.deepEqual(physical(a), physical(b));
  await call('reset', { seed: 0, mode: 'native_reference', initial_speed_mps: 5, max_steps: 100 });
  const t1 = await call('teacher_action'), t2 = await call('teacher_action');
  assert.deepEqual(t1, t2);
  const teacherStep = await call('step', t1.action);
  await call('reset', { seed: 0, mode: 'agent', initial_speed_mps: 5, max_steps: 100 });
  const actorStep = await call('step', t1.action);
  assert.deepEqual(physical(teacherStep), physical(actorStep));
  assert.equal(online.length, 0);
  const report = { passed: true, reset: a0.state, camera: a0.info.camera, fidelity: a0.info.fidelity,
    sky_rgb_mean: { initial: initialSky, first_action: firstActionSky, maximum_allowed_channel_change: 15 },
    idle_ms: 600, repeat_actions: actions.length, teacher_action: t1, teacher_same_action_identical: true,
    final: a.state, online_requests: online, page_errors: errors };
  await fs.writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  await fs.writeFile(`${output}/failure.txt`, String(error));
  console.error(error); process.exitCode = 1;
} finally { await browser.close(); }
