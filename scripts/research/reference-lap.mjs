import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
const output = process.env.RESEARCH_OUTPUT || 'artifacts/research-reference';
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CORSA_CHROME_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true, args: process.platform === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const online = [], errors = [];
page.on('request', r => { if (/\/api\/(live|laps|usage)/.test(r.url())) online.push(r.url()); });
page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
try {
  await page.goto(process.env.RESEARCH_URL || 'http://127.0.0.1:3015/play?sim=main&lc26engine=rigid&track=rwanda_official_short&research=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__librecorsaResearch?.ready === true, null, { timeout: 180000 });
  const initial = await page.evaluate(() => { const x=window.__librecorsaResearch.reset({seed:0,mode:'native_reference',initial_speed_mps:5,max_steps:15000}); delete x.image; return x; });
  await fs.writeFile(`${output}/initial.json`, JSON.stringify(initial, null, 2));
  const started = Date.now(); let last;
  for (;;) {
    const batch = await page.evaluate(() => {
      const api=window.__librecorsaResearch, out=[];
      for (let i=0;i<50;i++) {
        const teacher=api.teacher_action(), x=api.step(teacher.action); delete x.image;
        out.push(x); if(x.terminated||x.truncated)break;
      }
      return out;
    });
    await fs.appendFile(`${output}/native-reference-transitions.jsonl`, batch.map(x=>JSON.stringify(x)).join('\n')+'\n');
    last=batch.at(-1);
    console.log(JSON.stringify({step:last.state.step_id,speed:last.state.speed_mps,s:last.info.track_s_m,
      progress:last.info.valid_progress_m,lateral:last.info.lateral_offset_m,lap:last.info.native_lap_count,
      outlap:last.info.native_out_lap,valid:last.info.lap_valid,reason:last.info.termination_reason,wall_s:(Date.now()-started)/1000}));
    if(last.state.step_id%500===0||last.terminated||last.truncated) {
      const cap=await page.evaluate(()=>window.__librecorsaResearch.capture());
      await fs.writeFile(`${output}/tv-pod-${last.state.step_id}.png`,Buffer.from(cap.png_data_url.split(',')[1],'base64'));
    }
    if(last.terminated||last.truncated)break;
  }
  const report={controller:'privileged_native_planner_reference_not_Dreamer',initial,final:last,wall_time_s:(Date.now()-started)/1000,online_requests:online,page_errors:errors};
  await fs.writeFile(`${output}/reference-report.json`,JSON.stringify(report,null,2));
  if (last.info.termination_reason !== 'lap_complete' || !last.info.lap_valid || online.length || errors.length) process.exitCode = 1;
  console.log(JSON.stringify({finished:report.final.info.termination_reason,lap:report.final.info.native_lap_summary,wall_time_s:report.wall_time_s}));
} finally { await browser.close(); }
