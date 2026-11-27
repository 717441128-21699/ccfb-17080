// 物理参数标定脚本：node scripts/calib.mjs（先经 esbuild 打包，见 package.json 脚本）
import { PRESET_DESIGNS, CALIBERS, CALIBER_ORDER, SAFE_BURST_HEIGHT } from '../src/game/data.ts';
import { predictShell, simulateShot, muzzleVelocity } from '../src/game/physics.ts';

const calm = { speed: 0, dir: 0 };
const windy = { speed: 8, dir: Math.PI / 3 }; // 60° 方向强风

console.log('=== 各口径射程包络（装药量上下限，单珠占位测试）===');
for (const cid of CALIBER_ORDER) {
  const spec = CALIBERS[cid];
  const mk = (lift: number, burst: number) => ({
    id: 't', name: 't', caliber: cid, liftCharge: lift, burstCharge: burst,
    beads: [{ id: 1, r: spec.cavityRadius * 0.7, theta: 0, size: spec.defaultBeadSize, recipeId: 'lvdan' }],
  });
  const lo = predictShell(mk(spec.liftRange[0], spec.burstRange[0]), calm);
  const hi = predictShell(mk(spec.liftRange[1], spec.burstRange[1]), calm);
  console.log(
    `${spec.label.padEnd(5)} v0=${muzzleVelocity(mk(spec.liftRange[0], 1)).toFixed(1)}~${muzzleVelocity(mk(spec.liftRange[1], 1)).toFixed(1)} m/s  ` +
    `升空 ${lo.ascentTime.toFixed(2)}~${hi.ascentTime.toFixed(2)}s  ` +
    `开花高度 ${lo.burstHeight.toFixed(0)}~${hi.burstHeight.toFixed(0)}m  ` +
    `花径 ${lo.bloomDiameter.toFixed(1)}~${hi.bloomDiameter.toFixed(1)}m  ` +
    `安全线 ${SAFE_BURST_HEIGHT}m`,
  );
}

console.log('\n=== 预设弹：预测 vs 实际推演（10 个随机种子）===');
for (const d of PRESET_DESIGNS) {
  const pred = predictShell(d, calm);
  let maxErr = 0;
  let lowCount = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const sim = simulateShot(d, { wind: calm, seed, recordTracks: false }, seed);
    const err = Math.abs(sim.bloomDiameter - pred.bloomDiameter) / pred.bloomDiameter;
    maxErr = Math.max(maxErr, err);
    if (sim.lowBurst) lowCount++;
  }
  console.log(
    `${d.name.padEnd(12)} 预测花径 ${pred.bloomDiameter.toFixed(2)}m  高度 ${pred.burstHeight.toFixed(0)}m  ` +
    `升空 ${pred.ascentTime.toFixed(2)}s  实算最大偏差 ${(maxErr * 100).toFixed(1)}%  低空次数 ${lowCount}/10`,
  );
}

console.log('\n=== 风偏方向校验（风向 60°，风速 8m/s）===');
for (const d of PRESET_DESIGNS) {
  const calmPred = predictShell(d, calm);
  const windPred = predictShell(d, windy);
  const drift = windPred.driftX;
  const expectedSign = Math.cos(windy.dir); // 应为正
  const sim = simulateShot(d, { wind: windy, seed: 42, recordTracks: true }, 1);
  // 珠群质心漂移
  let cx = 0;
  let n = 0;
  for (const tr of sim.tracks) {
    for (const p of tr) { cx += p.x; n++; }
  }
  cx /= n;
  console.log(
    `${d.name.padEnd(12)} 弹体风偏 x=${drift.toFixed(1)}m (期望符号 ${expectedSign > 0 ? '+' : '-'})  ` +
    `珠群质心 x=${cx.toFixed(1)}m  风向角=${(windy.dir * 180 / Math.PI).toFixed(0)}°`,
  );
}

console.log('\n=== 开爆药装量敏感度（同一弹体，装量取上下限）===');
for (const cid of CALIBER_ORDER) {
  const spec = CALIBERS[cid];
  const mk = (burst: number) => ({
    id: 't', name: 't', caliber: cid, liftCharge: spec.liftRange[1], burstCharge: burst,
    beads: Array.from({ length: 12 }, (_, i) => ({
      id: i + 1, r: spec.cavityRadius * 0.7, theta: (i / 12) * Math.PI * 2,
      size: spec.defaultBeadSize, recipeId: 'lvdan',
    })),
  });
  const lo = predictShell(mk(spec.burstRange[0]), calm);
  const hi = predictShell(mk(spec.burstRange[1]), calm);
  console.log(
    `${spec.label.padEnd(5)} 开爆药 ${spec.burstRange[0]}g→${spec.burstRange[1]}g  ` +
    `花径 ${lo.bloomDiameter.toFixed(1)}m→${hi.bloomDiameter.toFixed(1)}m  ` +
    `变化 ${((hi.bloomDiameter / lo.bloomDiameter - 1) * 100).toFixed(0)}%`,
  );
}

console.log('\n=== 低装药量低空开花校验 ===');
const low = PRESET_DESIGNS[0];
const lowDesign = { ...low, liftCharge: CALIBERS['3inch'].liftRange[0] };
const lowSim = simulateShot(lowDesign, { wind: calm, seed: 1, recordTracks: false }, 1);
console.log(`3寸最小发射药: 高度 ${lowSim.burstY.toFixed(1)}m, lowBurst=${lowSim.lowBurst}`);
