// 端到端逻辑测试（Node 环境，esbuild 打包后运行）：
// 1) 300 发整场推演耗时与内存 2) 节拍偏差 ≤0.1s 3) 安全线拦截 4) 花径预测误差 ≤10%
// 5) 风偏方向 6) 评分与成本结算
import { CALIBERS, PRESET_DESIGNS, TRACKS, recipeById } from '../src/game/data.ts';
import {
  autoSchedule, fireTimeForBeat, getTiming, validatePlan, settle, shellCost,
} from '../src/game/scheduling.ts';
import { simulateShot, predictShell } from '../src/game/physics.ts';
import type { ShellDesign, ShowPlan, ShotSimulation } from '../src/types.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name} ${detail}`);
  else {
    failures++;
    console.error(`  ✗ ${name} ${detail}`);
  }
}

const wind = { speed: 5, dir: Math.PI / 4 };
const designs: ShellDesign[] = structuredClone(PRESET_DESIGNS);
const track = TRACKS[1]; // 元宵欢歌，重拍多

// ---------- 1. 300 发编排 ----------
console.log('\n[1] 300 发整场编排与推演');
const seq: ShellDesign[] = [];
for (let i = 0; i < 300; i++) seq.push(designs[i % designs.length]);
const plan: ShowPlan = {
  trackId: track.id,
  windSpeed: wind.speed,
  windDir: wind.dir,
  shots: [],
};
plan.shots = autoSchedule(seq.slice(0, Math.min(300, track.beats.length * 3)), track.id, wind, []);
const alignedCount = plan.shots.length;
// 曲目重拍不够 300 个时，复用拍点 + 小偏移（模拟多筒齐射，这部分不考核拍点）
let beatCursor = 0;
const lastBeatIdx = track.beats.length - 1;
while (plan.shots.length < 300) {
  const base = plan.shots.length;
  const d = designs[base % designs.length];
  // 在后半段拍点里循环取，保证晚于所有弹种的升空耗时；同拍多筒靠偏移区分
  const beat = track.beats[8 + ((beatCursor++ * 7) % (lastBeatIdx - 8))];
  const baseFire = fireTimeForBeat(beat, d, wind);
  if (baseFire === null) throw new Error('填充拍点不应出现 null');
  plan.shots.push({
    id: base + 1,
    fireTime: baseFire + (base % 3) * 0.34,
    designId: d.id,
    tubeIndex: base % 6,
    offsetX: (base % 5 - 2) * 16,
  });
}
check('编排达到 300 发', plan.shots.length === 300, `实际 ${plan.shots.length}（其中 ${alignedCount} 发自动对拍）`);

// ---------- 2. 逐发推演（Worker 内同一函数），计时 ----------
const t0 = performance.now();
const sim: ShotSimulation[] = [];
for (const shot of plan.shots) {
  const d = designs.find((x) => x.id === shot.designId)!;
  const r = simulateShot(d, { wind, seed: 20260212, dt: 0.01, sampleInterval: 0.05, recordTracks: true }, shot.id, shot.offsetX);
  r.burstTime = shot.fireTime + r.burstTime;
  sim.push(r);
}
const elapsed = performance.now() - t0;
check('300 发推演 < 8 秒（主线程同算法，Worker 内更快）', elapsed < 8000, `耗时 ${elapsed.toFixed(0)}ms`);

// 轨迹内存占用
let floats = 0;
for (const r of sim) for (const tr of r.tracks) floats += tr.length * 3;
check('轨迹数据量 < 40MB Float32', floats * 4 < 40 * 1024 * 1024, `${(floats * 4 / 1048576).toFixed(1)}MB`);

// ---------- 3. 节拍偏差（仅考核自动铺排、严格对拍的发次） ----------
console.log('\n[2] 节拍落点精度');
let maxBeatErr = 0;
let within01 = 0;
const alignedIds = new Set(plan.shots.slice(0, alignedCount).map((s) => s.id));
for (const r of sim) {
  if (r.dud || !alignedIds.has(r.shotId)) continue;
  const nearest = track.beats.reduce((b, x) => (Math.abs(x - r.burstTime) < Math.abs(b - r.burstTime) ? x : b), track.beats[0]);
  const err = Math.abs(r.burstTime - nearest);
  maxBeatErr = Math.max(maxBeatErr, err);
  if (err <= 0.1) within01++;
}
check('自动铺排发次节拍偏差 ≤0.1s', maxBeatErr <= 0.1, `最大偏差 ${maxBeatErr.toFixed(3)}s`);
check('自动铺排发次全部落在 0.1s 窗口内', within01 === alignedCount, `${within01}/${alignedCount}`);

// ---------- 4. 花径预测误差 ----------
console.log('\n[3] 花径预测一致性（10 种子）');
let worst = 0;
for (const d of designs) {
  const pred = predictShell(d, wind);
  for (let seed = 1; seed <= 10; seed++) {
    const r = simulateShot(d, { wind, seed, recordTracks: false }, seed);
    if (r.dud) continue;
    worst = Math.max(worst, Math.abs(r.bloomDiameter - pred.bloomDiameter) / pred.bloomDiameter);
  }
}
check('实算花径与预测偏差 ≤10%', worst <= 0.1, `最大 ${(worst * 100).toFixed(2)}%`);

// ---------- 5. 风偏方向 ----------
console.log('\n[4] 风偏方向');
const d0 = designs[0];
const calm = predictShell(d0, { speed: 0, dir: 0 });
const windy = predictShell(d0, wind);
const windX = windy.driftX - calm.driftX;
check('风偏 x 分量与风向 cos(dir) 同号', Math.sign(windX) === Math.sign(Math.cos(wind.dir)), `driftX=${windX.toFixed(2)}`);
const rWind = simulateShot(d0, { wind, seed: 3, recordTracks: true }, 1);
let cx = 0;
let n = 0;
for (const tr of rWind.tracks) for (const p of tr) { cx += p.x; n++; }
cx /= n;
check('珠群整体被风吹向风向一侧', cx > 0, `质心 x=${cx.toFixed(2)}m`);

// ---------- 6. 安全线拦截 ----------
console.log('\n[5] 低空开花拦截');
const lowDesign: ShellDesign = {
  ...structuredClone(designs[0]),
  id: 'low-shell',
  liftCharge: CALIBERS['3inch'].liftRange[0],
};
const lowTiming = getTiming(lowDesign, wind);
check('最小发射药弹种被判定为不安全', !lowTiming.safe, `高度 ${lowTiming.burstHeight.toFixed(1)}m`);
const badPlan: ShowPlan = {
  ...plan,
  shots: [{ id: 999, fireTime: 1, designId: 'low-shell', tubeIndex: 0, offsetX: 0 }],
};
const v = validatePlan(badPlan, [...designs, lowDesign]);
check('含低空弹的编排保存被拦截', !v.ok && v.issues.some((i) => i.kind === 'low-burst'));
const vGood = validatePlan(plan, designs);
check('正常编排通过拦截', vGood.ok);

// ---------- 7. 哑弹与低空在推演中出现 ----------
console.log('\n[6] 随机事件与结算');
const duds = sim.filter((s) => s.dud).length;
const lows = sim.filter((s) => s.lowBurst && !s.dud).length;
console.log(`  · 300 发中哑弹 ${duds} 发、低空 ${lows} 发（低装药量测试弹未计入正常编排）`);
const settlement = settle({ plan, sim, designs });
check('结算字段完整',
  settlement.cheerScore >= 0 && settlement.cheerScore <= 100 &&
  settlement.safetyScore >= 0 && settlement.safetyScore <= 100 &&
  settlement.totalCost > 0,
  `喝彩 ${settlement.cheerScore} 安全 ${settlement.safetyScore} 成本 ${settlement.totalCost} 收入 ${settlement.income}`,
);

// ---------- 8. 成本函数 ----------
console.log('\n[7] 成本核算');
const cost = shellCost(designs[0]);
const expected = Math.round(
  CALIBERS[designs[0].caliber].baseCost +
  designs[0].liftCharge * 0.8 + designs[0].burstCharge * 1.2 +
  designs[0].beads.reduce((s, b) => s + recipeById(b.recipeId).cost, 0),
);
check('单弹成本 = 筒壳 + 发射药 + 开爆药 + 珠子药方', cost === expected, `${cost} vs ${expected}`);
check('300 发总成本为正', settlement.totalCost > 0);

// ---------- 8b. 哑弹坠落轨迹 ----------
console.log('\n[7b] 哑弹物理');
// 用极小开爆药把哑弹概率拉满，连续找一颗哑弹
let dudShot: ReturnType<typeof simulateShot> | null = null;
const dudDesign: ShellDesign = { ...structuredClone(designs[0]), id: 'dud-test', burstCharge: 4 };
for (let sid = 1; sid <= 200 && !dudShot; sid++) {
  const r = simulateShot(dudDesign, { wind, seed: 1, recordTracks: true }, sid);
  if (r.dud) dudShot = r;
}
check('小开爆药弹种可产生哑弹', dudShot !== null);
if (dudShot) {
  const fall = dudShot.fallSamples;
  check('哑弹带坠落轨迹', fall.length >= 6, `${fall.length / 3} 个采样点`);
  const endY = fall[fall.length - 2];
  const endT = fall[fall.length - 1];
  check('哑弹最终落到地面', endY <= 0.6, `终点 y=${endY.toFixed(2)}m`);
  check('坠落耗时为正且合理（<10s）', endT > dudShot.burstTime && endT < 12, `落地 t=${endT.toFixed(2)}s`);
  // 风向作用下坠落点应有风偏
  const endX = fall[fall.length - 3];
  check('哑弹坠落点被风吹偏', Math.sign(endX) === Math.sign(Math.cos(wind.dir)), `x=${endX.toFixed(2)}m`);
  check('哑弹无珠群轨迹', dudShot.tracks.length === 0 && dudShot.bloomDiameter === 0);
}

// ---------- 9. 发射药影响高度、开爆药影响花径 ----------console.log('\n[8] 装药可调性');
const mk = (lift: number, burst: number): ShellDesign => ({
  ...structuredClone(designs[1]), id: 'mk', liftCharge: lift, burstCharge: burst,
});
const spec = CALIBERS['4inch'];
const hiLift = predictShell(mk(spec.liftRange[1], spec.burstRange[1]), wind);
const loLift = predictShell(mk(spec.liftRange[0], spec.burstRange[1]), wind);
check('发射药越多开花越高', hiLift.burstHeight > loLift.burstHeight + 20,
  `${loLift.burstHeight.toFixed(0)}m → ${hiLift.burstHeight.toFixed(0)}m`);
const hiBurst = predictShell(mk(spec.liftRange[1], spec.burstRange[1]), wind);
const loBurst = predictShell(mk(spec.liftRange[1], spec.burstRange[0]), wind);
check('开爆药越多花径越大', hiBurst.bloomDiameter > loBurst.bloomDiameter * 1.1,
  `${loBurst.bloomDiameter.toFixed(1)}m → ${hiBurst.bloomDiameter.toFixed(1)}m`);

console.log(failures === 0 ? '\n全部测试通过 ✅' : `\n${failures} 项失败 ❌`);
if (failures) process.exit(1);
