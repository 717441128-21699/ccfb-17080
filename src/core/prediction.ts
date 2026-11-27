import { FIXED_DT } from './constants.ts';
import {
  burstSpeed,
  detonate,
  integrateAscent,
  muzzleVelocity,
  shellCost,
  shellMassKg,
  stepStar,
} from './physics.ts';
import { Rng } from './rng.ts';
import type { BurstPrediction, ShellDesign } from '../types.ts';

/**
 * 设计页预测：无风、无制造偏差的标准条件推演。
 * 与实况 Worker 调用完全相同的积分函数，保证预测与实测口径一致。
 * 返回每颗珠子的轨迹点，供剖面预览绘制。
 */
export interface PredictionTrace {
  compoundId: string;
  points: { x: number; y: number; life01: number }[];
}

export interface FullPrediction extends BurstPrediction {
  traces: PredictionTrace[];
  /** 每一步的花朵半径中位数 m，用于画预测包络 */
  radiusEnvelope: { t: number; r: number }[];
}

export function predictShell(design: ShellDesign, sampleEvery = 2): FullPrediction {
  const v0 = muzzleVelocity(design, 0);
  const ascent = integrateAscent(design, v0, FIXED_DT);
  const rng = new Rng(0x5eed); // 固定种子 → 预测可复现
  const stars = detonate(design, { x: 0, y: ascent.burstAlt }, ascent.burstVelocity, () =>
    rng.next(),
  );

  const traces: PredictionTrace[] = stars.map((b) => ({
    compoundId: b.star.compoundId,
    points: [],
  }));
  const radiusEnvelope: { t: number; r: number }[] = [];
  let maxMedianR = 0;
  let lastLife = 0;
  const noWind = { dir: 0, speed: 0 };
  let t = 0;
  const maxSteps = 12 * 120;

  for (let step = 0; step < maxSteps; step++) {
    t += FIXED_DT;
    for (let i = 0; i < stars.length; i++) {
      const b = stars[i];
      stepStar(b, FIXED_DT, noWind, rng.next.bind(rng));
      if (step % sampleEvery === 0 && (b.alive || b.grounded)) {
        traces[i].points.push({
          x: b.pos.x,
          y: b.pos.y - ascent.burstAlt,
          life01: Math.max(0, b.life / b.maxLife),
        });
      }
    }
    if (step % sampleEvery === 0) {
      const radii = stars
        .filter((b) => b.alive)
        .map((b) => Math.hypot(b.pos.x, b.pos.y - ascent.burstAlt))
        .sort((a, b) => a - b);
      if (radii.length) {
        const median = radii[Math.floor(radii.length / 2)];
        maxMedianR = Math.max(maxMedianR, median);
        radiusEnvelope.push({ t, r: median });
      }
    }
    const anyAlive = stars.some((b) => b.alive);
    lastLife = t;
    if (!anyAlive) break;
  }

  return {
    burstAlt: ascent.burstAlt,
    ascentTime: ascent.burstTime,
    bloomDiameter: maxMedianR * 2,
    bloomDuration: lastLife,
    shellMass: shellMassKg(design),
    cost: shellCost(design),
    starCount: design.stars.length,
    traces,
    radiusEnvelope,
  };
}

export { burstSpeed };
