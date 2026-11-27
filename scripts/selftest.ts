/**
 * 物理与编排自测（不依赖浏览器/DOM）：
 * 1. 设计页预测直径 vs 同条件仿真实测直径，偏差 ≤ 10%
 * 2. 有风时花朵整体漂移方向与风向一致
 * 3. 按升空时间倒推点火，开花时刻与拍点偏差 ≤ 0.1s
 * 4. 弱发射药弹开花高度确实下降，强风漂移 > 无风漂移
 */
import { designFromPattern, PATTERNS } from '../src/core/layout.ts';
import { predictShell } from '../src/core/prediction.ts';
import { ShowSimulator, MAX_PARTICLES } from '../src/core/simulation.ts';
import { computeLaunchAt, validatePlan } from '../src/core/show.ts';
import { getTrack, beatToTime } from '../src/core/tracks.ts';
import { SAFETY_LINE } from '../src/core/constants.ts';
import type { ShellDesign, ShowPlan, Shot, SimEvent } from '../src/types.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name} ${detail}`);
  else {
    console.error(`  ✕ ${name} ${detail}`);
    failures++;
  }
}

function makePlan(design: ShellDesign, wind: { dir: number; speed: number }, burstAts: number[]): ShowPlan {
  const shots: Shot[] = burstAts.map((t, i) => ({
    id: `s${i}`,
    shellId: design.id,
    burstAt: t,
    mortar: i % 5,
    launchAt: 0,
  }));
  for (const s of shots) s.launchAt = computeLaunchAt(design, s.burstAt);
  return { id: 'test-show', name: '自测场', trackId: 'lantern-opening', wind, shots, budgetCap: 1e9 };
}

/** 把仿真器从时钟起点完整跑到结束，收集事件 */
function runFull(sim: ShowSimulator): SimEvent[] {
  const events: SimEvent[] = [];
  let guard = 0;
  while (guard++ < 20000) {
    const r = sim.stepTo(sim.time + 0.05);
    events.push(...r.events);
    if (r.finished) break;
  }
  return events;
}

async function main(): Promise<void> {
  console.log('— 测试 1：预测直径 vs 仿真实测直径（要求偏差 ≤ 10%）—');
  for (const caliber of [3, 4, 6, 8] as const) {
    const design = designFromPattern(PATTERNS[1], caliber); // 双心
    design.id = `test-dh-${caliber}`;
    const predicted = predictShell(design);
    const plan = makePlan(design, { dir: 0, speed: 0 }, [10 + caliber]);
    const sim = new ShowSimulator(plan, [design], 12345);
    const events = runFull(sim);
    const gone = events.find((e) => e.type === 'bloomGone');
    const realD = gone?.diameter ?? 0;
    const err = Math.abs(realD - predicted.bloomDiameter) / predicted.bloomDiameter;
    check(`${caliber}" 双心 预测=${predicted.bloomDiameter.toFixed(1)}m 实测=${realD.toFixed(1)}m`, err <= 0.1, `偏差 ${(err * 100).toFixed(1)}%`);
  }

  console.log('— 测试 2：风把整朵花吹向风向方向 —');
  {
    const design = designFromPattern(PATTERNS[0], 6);
    design.id = 'test-wind';
    const driftWindy = measureDrift(makePlan(design, { dir: 0, speed: 10 }, [10]), [design], 0.9);
    const driftCalm = measureDrift(makePlan(design, { dir: 0, speed: 0 }, [10]), [design], 0.9);
    check('有风漂移为正（沿 +x 风向）', driftWindy > 1, `漂移 ${driftWindy.toFixed(2)}m`);
    check('有风漂移显著大于无风', driftWindy > driftCalm + 0.5, `${driftWindy.toFixed(2)} vs ${driftCalm.toFixed(2)}`);
    const driftLeft = measureDrift(makePlan(design, { dir: Math.PI, speed: 10 }, [10]), [design], 0.9);
    check('风向反转后漂移方向反转', driftLeft < -1, `漂移 ${driftLeft.toFixed(2)}m`);
  }

  console.log('— 测试 3：点火倒推 → 开花对齐拍点（要求 ≤ 0.1s）—');
  {
    const track = getTrack('dragon-dance');
    const design = designFromPattern(PATTERNS[3], 6); // 垂柳 6"
    design.id = 'test-sync';
    const p = predictShell(design);
    // 标称条件：残差必须严格为 0（预燃机制允许负点火时刻）
    let maxErr = 0;
    for (const beat of track.drumBeats.slice(0, 10)) {
      const burstAt = beatToTime(track, beat);
      const launch = computeLaunchAt(design, burstAt);
      maxErr = Math.max(maxErr, Math.abs(launch + p.ascentTime - burstAt));
    }
    check('标称条件残差为 0', maxErr < 1e-9, `max=${maxErr.toExponential(1)}`);

    // 含制造散差的仿真：引信 σ=0.04
    const errs: number[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      const beat = track.drumBeats[seed % track.drumBeats.length];
      const burstAt = beatToTime(track, beat) + 6; // 留出足够升空余量
      const plan = makePlan(design, { dir: 0, speed: 0 }, [burstAt]);
      const sim = new ShowSimulator(plan, [design], seed * 991);
      const evs = runFull(sim);
      const burst = evs.find((e) => e.type === 'burst' || e.type === 'lowBurst');
      if (burst) errs.push(Math.abs(burst.t - burstAt));
    }
    errs.sort((a, b) => a - b);
    const p95 = errs[Math.floor(errs.length * 0.95)];
    const worst = errs[errs.length - 1];
    check('95% 弹次同步误差 ≤ 0.1s', p95 <= 0.1, `p95=${p95.toFixed(3)}s`);
    console.log(`    （最大单发散差 ${worst.toFixed(3)}s，来自引信随机偏差 σ=0.04s）`);
  }

  console.log('— 测试 4：发射药量对开花高度的影响 & 低空判定 —');
  {
    const weak = designFromPattern(PATTERNS[0], 3);
    weak.id = 'weak';
    weak.liftPct = 55;
    const strong = designFromPattern(PATTERNS[0], 3);
    strong.id = 'strong';
    strong.liftPct = 145;
    const pw = predictShell(weak);
    const ps = predictShell(strong);
    check('加发射药 → 开花高度升高', ps.burstAlt > pw.burstAlt * 1.3, `${pw.burstAlt.toFixed(0)}m → ${ps.burstAlt.toFixed(0)}m`);
    const plan = makePlan(weak, { dir: 0, speed: 0 }, [10]);
    const sim = new ShowSimulator(plan, [weak], 42);
    const evs = runFull(sim);
    if (pw.burstAlt < SAFETY_LINE) {
      check('低开花弹触发 lowBurst 事件', evs.some((e) => e.type === 'lowBurst'));
    } else {
      console.log('    （55% 装药仍高于安全线，跳过 lowBurst 触发检查）');
    }
  }

  console.log('— 测试 5：阻力积分稳定性（活动窗口内速度不发散）—');
  {
    const design = designFromPattern(PATTERNS[2], 8);
    design.id = 'test-stability';
    const plan = makePlan(design, { dir: 0, speed: 0 }, [10]);
    const sim = new ShowSimulator(plan, [design], 99);
    let maxSpeed = 0;
    // 从时钟起点跑约 12 秒物理时间（覆盖发射→开爆→熄灭全段）
    const stopAt = sim.clockStart + 12;
    let guard = 0;
    while (guard++ < 4000 && sim.time < stopAt) {
      sim.stepTo(sim.time + 0.05);
      sim.flushParticles();
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const o = i * 9;
        if (sim.particles[o] < 0.5) continue;
        maxSpeed = Math.max(maxSpeed, Math.hypot(sim.particles[o + 3], sim.particles[o + 4]));
      }
    }
    check('粒子速度不超过爆速+重力累积的合理上限 (≤120 m/s)', maxSpeed < 120 && maxSpeed > 0, `max=${maxSpeed.toFixed(1)}`);
  }

  console.log('— 测试 6：编排保存红线（低空拦截 + 预燃窗口）—');
  {
    // 弱装药弹：开花高度低于保存红线，校验必须报 error
    const weak = designFromPattern(PATTERNS[0], 3);
    weak.id = 'weak-save';
    weak.liftPct = 50;
    const pWeak = predictShell(weak);
    const planLow = makePlan(weak, { dir: 0, speed: 0 }, [10]);
    const issuesLow = validatePlan(planLow, new Map([[weak.id, weak]]));
    const hasAltError = issuesLow.some((i) => i.level === 'error' && i.message.includes('红线'));
    check(pWeak.burstAlt < 65 ? '低空弹被红线拦截（error）' : '50% 装药仍达标，跳过', pWeak.burstAlt >= 65 || hasAltError, `alt=${pWeak.burstAlt.toFixed(0)}m`);

    // 达标弹 + 正常拍点：不应有 error
    const good = designFromPattern(PATTERNS[1], 6);
    good.id = 'good-save';
    const planGood = makePlan(good, { dir: 0, speed: 0 }, [12, 16]);
    const issuesGood = validatePlan(planGood, new Map([[good.id, good]]));
    check('达标弹编排无 error', !issuesGood.some((i) => i.level === 'error'), issuesGood.filter((i) => i.level === 'error').map((i) => i.message).join('; '));
  }

  console.log(failures === 0 ? '\n全部通过 ✦' : `\n${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
}

/** 跑一颗弹，在开花后 delay 秒测量存活效果珠相对弹轴的平均 x 位移 */
function measureDrift(plan: ShowPlan, designs: ShellDesign[], delay: number): number {
  const sim = new ShowSimulator(plan, designs, 777);
  let burstT = 0;
  let guard = 0;
  while (guard++ < 10000) {
    const r = sim.stepTo(sim.time + 0.05);
    for (const e of r.events) {
      if ((e.type === 'burst' || e.type === 'lowBurst') && burstT === 0) burstT = e.t;
    }
    if (burstT && sim.time >= burstT + delay) break;
  }
  sim.flushParticles();
  let sum = 0;
  let n = 0;
  const mortarX = [-40, -20, 0, 20, 40][plan.shots[0].mortar];
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const o = i * 9;
    if (sim.particles[o] < 0.5) continue;
    if (sim.particles[o + 7] !== 1) continue; // 只看效果珠
    sum += sim.particles[o + 1] - mortarX;
    n++;
  }
  return n ? sum / n : 0;
}

main();
