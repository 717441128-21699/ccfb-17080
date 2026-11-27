// 弹道物理：重力 + 速度平方空气阻力，半隐式欧拉逐步积分
// 设计页预测与 Worker 整场推演共用本模块，保证开花直径预测与实算一致。
import { CALIBERS, GRAVITY, AIR_DENSITY, SAFE_BURST_HEIGHT, recipeById } from './data';
import type { CaliberId, EffectBead, ShellDesign, ShotSimulation, BeadSample } from '../types';

export interface WindEnv {
  /** 风速 m/s */
  speed: number;
  /** 风向 弧度（作用方向，0=东） */
  dir: number;
}

export interface SimOptions {
  wind: WindEnv;
  /** 随机种子（哑弹判定用），同一种子结果可复现 */
  seed: number;
  /** 积分步长（秒） */
  dt?: number;
  /** 轨迹采样间隔（秒） */
  sampleInterval?: number;
  /** 是否记录逐珠轨迹（结算推演可关掉以节省内存） */
  recordTracks?: boolean;
}

/** 可确定性复现的 PRNG */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 弹体质量（kg），按口径经验值 */
export function shellMass(caliber: CaliberId): number {
  switch (caliber) {
    case '3inch': return 0.5;
    case '4inch': return 0.95;
    case '6inch': return 2.1;
    case '8inch': return 4.4;
  }
}

/** 珠子质量（kg），药剂密度约 1600 kg/m³ 的小球 */
export function beadMass(diameterMm: number): number {
  const r = (diameterMm / 1000) / 2;
  return (4 / 3) * Math.PI * r ** 3 * 1600;
}

const SPHERE_CD = 0.47;
const BEAD_CD = 0.38;

function crossSection(diameterMm: number): number {
  const r = (diameterMm / 1000) / 2;
  return Math.PI * r * r;
}

/** 阻力加速度分量：a_drag = -k * |v_rel| * v_rel，k = Cd·ρ·A /(2m) */
function dragAccel(k: number, vx: number, vy: number, wx: number, wy: number): [number, number] {
  const rx = vx - wx;
  const ry = vy - wy;
  const speed = Math.hypot(rx, ry);
  return [-k * speed * rx, -k * speed * ry];
}

/**
 * 发射药 → 炮口初速。经验式 v0 = K·sqrt(装药量/弹质量)
 * K 按口径标定（小口径筒效率高），数值经标定脚本校核。
 */
const LIFT_K: Record<CaliberId, number> = {
  '3inch': 5.6,
  '4inch': 6.2,
  '6inch': 7.0,
  '8inch': 7.6,
};

export function muzzleVelocity(design: ShellDesign): number {
  const m = shellMass(design.caliber);
  return LIFT_K[design.caliber] * Math.sqrt(design.liftCharge / m);
}

/**
 * 开爆药 → 珠子径向初速。v = B·sqrt(装药量)，
 * 同层珠子速度基本一致，因此摆成圆环炸开仍是圆环（菊花的由来）。
 */
const BURST_K: Record<CaliberId, number> = {
  '3inch': 2.4,
  '4inch': 2.65,
  '6inch': 3.0,
  '8inch': 3.3,
};

export function burstVelocity(design: ShellDesign, bead: EffectBead): number {
  const spec = CALIBERS[design.caliber];
  // 外圈珠子略快（5% 以内），体现传爆顺序的微小差异
  const posFactor = 0.96 + 0.04 * Math.min(1, bead.r / spec.cavityRadius);
  return BURST_K[design.caliber] * Math.sqrt(design.burstCharge) * posFactor;
}

/** 哑弹概率：开爆药受潮/传火失败，装得越少相对越不稳 */
export function dudProbability(design: ShellDesign): number {
  const [min] = CALIBERS[design.caliber].burstRange;
  return 0.012 + 0.02 * Math.max(0, (min * 1.4 - design.burstCharge) / min);
}

interface AscentResult {
  /** 到顶点（正常弹的开爆时刻）的耗时 s */
  apexTime: number;
  burstTime: number;
  burstX: number;
  burstY: number;
  apexY: number;
  vxAtBurst: number;
  vyAtBurst: number;
  ascentSamples: Float32Array; // 交错 x,y,t（相对点火，含顶点）
  /** 哑弹坠落轨迹（绝对坐标，从顶点开始），正常弹为空 */
  fallSamples: Float32Array;
}

/** 升空阶段：垂直发射，受风偏，到达顶点（vy<=0）即开爆；哑弹则继续坠落 */
function simulateAscent(
  design: ShellDesign, wind: WindEnv, dt: number, offsetX: number, dud: boolean,
): AscentResult {
  const spec = CALIBERS[design.caliber];
  const m = shellMass(design.caliber);
  const k = (SPHERE_CD * AIR_DENSITY * crossSection(spec.shellDiameter)) / (2 * m);
  const wx = wind.speed * Math.cos(wind.dir);
  const wy = 0; // 高空风按水平处理

  let x = offsetX;
  let y = 0.8; // 发射筒口高度
  let vx = 0;
  let vy = muzzleVelocity(design);
  let t = 0;
  let apexY = y;
  const samples: number[] = [x, y, 0];
  const fall: number[] = [];

  // 兜底：最长 12 秒，防止极端参数下死循环
  while (vy > 0 && t < 12) {
    const [dax, day] = dragAccel(k, vx, vy, wx, wy);
    vx += dax * dt;
    vy += (day - GRAVITY) * dt;
    x += vx * dt;
    y += vy * dt;
    t += dt;
    apexY = Math.max(apexY, y);
    samples.push(x, y, t);
  }

  const apexTime = t;
  const apexX = x;
  const apexYVal = y;

  // 哑弹：开爆药没响，完整弹体靠惯性坠落，积分到落地
  if (dud) {
    fall.push(x, y, t);
    let nextSample = t + 0.05;
    while (y > 0 && t < 20) {
      const [dax, day] = dragAccel(k, vx, vy, wx, wy);
      vx += dax * dt;
      vy += (day - GRAVITY) * dt;
      x += vx * dt;
      y += vy * dt;
      t += dt;
      if (t >= nextSample) {
        fall.push(x, Math.max(0, y), t);
        nextSample += 0.05;
      }
    }
    fall.push(x, 0, t);
  }

  return {
    apexTime,
    burstTime: apexTime, // 开爆时刻定义在顶点；坠落不改变该时刻
    burstX: apexX, burstY: Math.max(0, apexYVal), apexY,
    vxAtBurst: vx, vyAtBurst: vy,
    ascentSamples: Float32Array.from(samples),
    fallSamples: Float32Array.from(fall),
  };
}

export interface BeadRuntime {
  bead: EffectBead;
  /** 燃烧时长 s */
  burnTime: number;
  /** 拖尾强度 */
  trail: number;
  color: [number, number, number];
  colorEnd: [number, number, number];
}

/**
 * 单颗珠子开爆后的积分。
 * 燃烧过程中药剂质量线性下降 → 阻力减速越来越强 → 自然下垂（垂柳效果）。
 * 返回采样轨迹与最大径向距离。
 */
export function integrateBead(
  rt: BeadRuntime,
  vx0: number,
  vy0: number,
  wind: WindEnv,
  dt: number,
  sampleInterval: number,
  record: boolean,
): { track: BeadSample[]; maxRadius: number } {
  const m0 = beadMass(rt.bead.size);
  const k0 = (BEAD_CD * AIR_DENSITY * crossSection(rt.bead.size)) / (2 * m0);
  const wx = wind.speed * Math.cos(wind.dir);

  let x = 0;
  let y = 0;
  let vx = vx0;
  let vy = vy0;
  let t = 0;
  let nextSample = 0;
  const track: BeadSample[] = [];

  // 烧完后再滑翔 0.6 秒余烬，之后熄灭
  const totalTime = rt.burnTime + 0.6;
  let radiusAtBurnout = 0;
  while (t < totalTime) {
    const life = Math.max(0, 1 - t / rt.burnTime);
    // 燃烧中质量线性减小，最小到初始的 55%
    const massRatio = life > 0 ? 0.55 + 0.45 * life : 0.55;
    const k = k0 / massRatio;
    const [dax, day] = dragAccel(k, vx, vy, wx, 0);
    vx += dax * dt;
    vy += (day - GRAVITY) * dt;
    x += vx * dt;
    y += vy * dt;
    t += dt;
    // 花径以熄灭瞬间的径向距离为准（之后的余烬滑翔不算花型尺寸）
    if (t <= rt.burnTime) radiusAtBurnout = Math.max(radiusAtBurnout, Math.hypot(x, y));

    if (record && t >= nextSample) {
      track.push({ x, y, life });
      nextSample += sampleInterval;
    }
    // 掉到地面以下就结束
    if (y < -200) break;
  }
  return { track, maxRadius: radiusAtBurnout };
}

/**
 * 完整推演一发弹。
 */
export function simulateShot(
  design: ShellDesign,
  opts: SimOptions,
  shotId: number,
  offsetX = 0,
): ShotSimulation & { ascentSamples: Float32Array; fallSamples: Float32Array; beadMeta: BeadRuntime[] } {
  const dt = opts.dt ?? 0.01;
  const sampleInterval = opts.sampleInterval ?? 0.05;
  const record = opts.recordTracks ?? true;
  const rng = mulberry32(opts.seed + shotId * 7919);

  // 哑弹判定先于积分：开爆药没响，弹体到顶点后整体坠落
  const dud = rng() < dudProbability(design);
  const ascent = simulateAscent(design, opts.wind, dt, offsetX, dud);

  const lowBurst = ascent.burstY < SAFE_BURST_HEIGHT;

  const tracks: BeadSample[][] = [];
  const beadMeta: BeadRuntime[] = [];
  let radiusSum = 0;

  if (!dud) {
    for (const bead of design.beads) {
      const recipe = recipeById(bead.recipeId);
      const rt: BeadRuntime = {
        bead,
        burnTime: recipe.burnTime * (0.95 + rng() * 0.1),
        trail: recipe.trail,
        color: recipe.color,
        colorEnd: recipe.colorEnd,
      };
      beadMeta.push(rt);
      const speed = burstVelocity(design, bead);
      const vx0 = Math.cos(bead.theta) * speed + ascent.vxAtBurst;
      const vy0 = Math.sin(bead.theta) * speed + ascent.vyAtBurst;
      const { track, maxRadius } = integrateBead(rt, vx0, vy0, opts.wind, dt, sampleInterval, record);
      tracks.push(track);
      radiusSum += maxRadius;
    }
  }

  const bloomDiameter = design.beads.length && !dud
    ? (radiusSum / design.beads.length) * 2
    : 0;

  return {
    shotId,
    burstTime: ascent.burstTime,
    burstX: ascent.burstX,
    burstY: ascent.burstY,
    apexY: ascent.apexY,
    bloomDiameter,
    dud,
    lowBurst,
    tracks,
    ascentSamples: ascent.ascentSamples,
    fallSamples: ascent.fallSamples,
    beadMeta,
  };
}

export interface Prediction {
  /** 预计开花高度 m */
  burstHeight: number;
  /** 预计升空时间 s */
  ascentTime: number;
  /** 预计开花直径 m */
  bloomDiameter: number;
  /** 顶点水平风偏 m */
  driftX: number;
}

/**
 * 设计页预测：无随机项，与实算共用同一积分器，
 * 因此实算开花直径与预测值的差异仅来自燃烧时长 ±5% 的抖动。
 */
export function predictShell(design: ShellDesign, wind: WindEnv): Prediction {
  const dt = 0.01;
  const ascent = simulateAscent(design, wind, dt, 0, false);
  let radiusSum = 0;
  for (const bead of design.beads) {
    const recipe = recipeById(bead.recipeId);
    const rt: BeadRuntime = {
      bead, burnTime: recipe.burnTime, trail: recipe.trail,
      color: recipe.color, colorEnd: recipe.colorEnd,
    };
    const speed = burstVelocity(design, bead);
    const vx0 = Math.cos(bead.theta) * speed + ascent.vxAtBurst;
    const vy0 = Math.sin(bead.theta) * speed + ascent.vyAtBurst;
    const { maxRadius } = integrateBead(rt, vx0, vy0, wind, dt, 0.05, false);
    radiusSum += maxRadius;
  }
  const bloomDiameter = design.beads.length ? (radiusSum / design.beads.length) * 2 : 0;
  return {
    burstHeight: ascent.burstY,
    ascentTime: ascent.burstTime,
    bloomDiameter,
    driftX: ascent.burstX,
  };
}
