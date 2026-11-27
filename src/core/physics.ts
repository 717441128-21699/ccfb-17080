import {
  AIR_DENSITY,
  CALIBER_TABLE,
  CD_SHELL,
  CD_SPARK,
  CD_STAR,
  COST_BURST_PER_G,
  COST_CASE,
  COST_LIFT_PER_G,
  FIXED_DT,
  GRAVITY,
  WIND_ALT_START,
  WIND_COUPLING,
} from './constants.ts';
import { getCompound } from './compounds.ts';
import type { Caliber, ShellDesign, StarDef, Vec2, WindState } from '../types.ts';

// ---------- 基础力学 ----------

/** 速度平方阻力加速度 a_d = -k/m * |v| * v，k = 0.5 * Cd * rho * A */
export function dragK(cd: number, radiusM: number): number {
  const area = Math.PI * radiusM * radiusM;
  return 0.5 * cd * AIR_DENSITY * area;
}

/** 对速度施加一步阻力（半隐式欧拉的阻力子步），返回新速度 */
export function applyDrag(v: Vec2, kOverM: number, dt: number): Vec2 {
  const speed = Math.hypot(v.x, v.y);
  if (speed < 1e-6) return v;
  // 解析解：dv/dt = -c|v|v → v(t) = v0 / (1 + c|v0|t)，方向不变，大步长也稳定
  const denom = 1 + kOverM * speed * dt;
  return { x: v.x / denom, y: v.y / denom };
}

/** 高空风：返回该高度上的风向量 m/s（风带以下无风，平滑过渡） */
export function windAt(wind: WindState, alt: number): Vec2 {
  if (alt <= WIND_ALT_START) return { x: 0, y: 0 };
  const fade = Math.min(1, (alt - WIND_ALT_START) / 25);
  // 侧视图只取风的水平分量（风向在画面平面内投影）
  return { x: wind.speed * Math.cos(wind.dir) * fade * WIND_COUPLING, y: 0 };
}

// ---------- 弹体参数 ----------

export function starMassKg(star: StarDef): number {
  const compound = getCompound(star.compoundId);
  const rM = star.size / 1000;
  return (4 / 3) * Math.PI * rM ** 3 * compound.density;
}

/** 发射药质量 g：标称按口径给基准，随 liftPct 线性变化 */
export function liftChargeG(design: ShellDesign): number {
  const base: Record<Caliber, number> = { 3: 12, 4: 20, 6: 38, 8: 62 };
  return (base[design.caliber] * design.liftPct) / 100;
}

export function shellMassKg(design: ShellDesign): number {
  const spec = CALIBER_TABLE[design.caliber];
  const starMass = design.stars.reduce((s, st) => s + starMassKg(st), 0);
  const liftMass = liftChargeG(design) / 1000;
  const burstMass = design.burstCharge / 1000;
  return spec.caseMass + starMass + liftMass + burstMass;
}

export function shellCost(design: ShellDesign): number {
  const spec = CALIBER_TABLE[design.caliber];
  let starCost = 0;
  for (const st of design.stars) {
    const c = getCompound(st.compoundId);
    const rM = st.size / 1000;
    const volumeCm3 = ((4 / 3) * Math.PI * rM ** 3) * 1e6;
    const premium = c.id === 'purple-mix' || c.id === 'titanium-silver' ? 1.35 : 1;
    starCost += volumeCm3 * c.density * 0.001 * 0.06 * 100 * premium;
  }
  const liftCost = liftChargeG(design) * COST_LIFT_PER_G;
  const burstCost = design.burstCharge * COST_BURST_PER_G;
  return Math.round(COST_CASE[spec.caliber] + liftCost + burstCost + starCost);
}

/** 炮口初速 m/s。gauss 为制造偏差（σ 倍数），确定性推演时传入 Rng 产出 */
export function muzzleVelocity(design: ShellDesign, gauss = 0): number {
  const spec = CALIBER_TABLE[design.caliber];
  return spec.nominalVelocity * (design.liftPct / 100) * (1 + gauss);
}

// ---------- 升空段 ----------

export interface AscentResult {
  /** 开花时刻相对点火的秒数 */
  burstTime: number;
  /** 开花高度 m */
  burstAlt: number;
  /** 开花时速度 m/s（通常接近 0，顶点开花） */
  burstVelocity: Vec2;
  /** 全段最高点 m */
  apogee: number;
  /** 是否在顶点前就触地（极端弱发射药） */
  fellBack: boolean;
}

/**
 * 升空弹道积分。弹体垂直发射，受重力与速度平方阻力。
 * auto 引信在速度首次转负（顶点）时开花；timed 引信按设定秒数开花。
 */
export function integrateAscent(
  design: ShellDesign,
  v0: number,
  dt = FIXED_DT,
  maxTime = 30,
): AscentResult {
  const trace = integrateAscentTrace(design, v0, dt, maxTime);
  const last = trace[trace.length - 1];
  let apogee = 0;
  for (const p of trace) apogee = Math.max(apogee, p.y);
  return {
    burstTime: last.t,
    burstAlt: Math.max(0, last.y),
    burstVelocity: { x: 0, y: last.vy },
    apogee,
    fellBack: last.y <= 0,
  };
}

/** 带逐点轨迹的升空积分，供实况渲染查表，避免每帧重算 */
export function integrateAscentTrace(
  design: ShellDesign,
  v0: number,
  dt = FIXED_DT,
  maxTime = 30,
): { t: number; y: number; vy: number }[] {
  const spec = CALIBER_TABLE[design.caliber];
  const mass = shellMassKg(design);
  const k = dragK(CD_SHELL, spec.diameter / 2);
  const kOverM = k / mass;

  let y = 0;
  let vy = v0;
  let t = 0;
  let prevVy = vy;
  const trace: { t: number; y: number; vy: number }[] = [{ t: 0, y: 0, vy: v0 }];

  while (t < maxTime) {
    const dragged = applyDrag({ x: 0, y: vy }, kOverM, dt);
    vy = dragged.y - GRAVITY * dt;
    y += vy * dt;
    t += dt;

    if (design.fuseMode === 'timed' && t >= design.fuseTime) {
      trace.push({ t, y: Math.max(0, y), vy });
      return trace;
    }
    if (design.fuseMode === 'auto' && prevVy > 0 && vy <= 0) {
      const frac = prevVy / (prevVy - vy);
      const tZero = t - dt + frac * dt;
      const yZero = y - vy * dt * frac;
      trace.push({ t: tZero, y: Math.max(0, yZero), vy: 0 });
      return trace;
    }
    if (y <= 0 && t > dt) {
      trace.push({ t, y: 0, vy });
      return trace;
    }
    trace.push({ t, y, vy });
    prevVy = vy;
  }
  return trace;
}

/** 在轨迹表上线性插值查 y/vy */
export function sampleTrace(
  trace: { t: number; y: number; vy: number }[],
  elapsed: number,
): { y: number; vy: number } {
  if (elapsed <= 0) return { y: trace[0].y, vy: trace[0].vy };
  const last = trace[trace.length - 1];
  if (elapsed >= last.t) return { y: last.y, vy: last.vy };
  // 轨迹按固定步长，直接定位
  const i = Math.min(trace.length - 2, Math.max(1, Math.floor(elapsed / (last.t / (trace.length - 1)))));
  let lo = 0;
  let hi = trace.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (trace[mid].t <= elapsed) lo = mid;
    else hi = mid;
  }
  const a = trace[lo];
  const b = trace[hi];
  const f = (elapsed - a.t) / Math.max(1e-9, b.t - a.t);
  return { y: a.y + (b.y - a.y) * f, vy: a.vy + (b.vy - a.vy) * f };
}

// ---------- 开爆段 ----------

export interface BurstStar {
  star: StarDef;
  pos: Vec2;
  vel: Vec2;
  /** 剩余燃烧寿命 s */
  life: number;
  maxLife: number;
  radiusM: number;
  massKg: number;
  kOverM: number;
  alive: boolean;
  /** 是否已落地 */
  grounded: boolean;
}

/** 开爆爆速 m/s，由开爆药量相对参考量决定 */
export function burstSpeed(design: ShellDesign): number {
  const spec = CALIBER_TABLE[design.caliber];
  const ratio = design.burstCharge / spec.refBurstCharge;
  return spec.refBurstSpeed * ratio;
}

/**
 * 开爆：珠子按剖面布局获得径向速度。
 * 外圈珠子吃满爆速，内圈按半径比例衰减（被外层珠子与开爆药遮挡）。
 * jitter 来自 Rng，确定性可复现。
 */
export function detonate(
  design: ShellDesign,
  center: Vec2,
  shellVel: Vec2,
  jitter: () => number,
): BurstStar[] {
  const spec = CALIBER_TABLE[design.caliber];
  const vBurst = burstSpeed(design);
  const out: BurstStar[] = [];

  for (const star of design.stars) {
    const compound = getCompound(star.compoundId);
    const radiusM = star.size / 1000;
    const mass = (4 / 3) * Math.PI * radiusM ** 3 * compound.density;
    const kOverM = dragK(CD_STAR, radiusM) / mass;
    const angle = star.angle + (star.tilt ?? 0);
    // 速度大小：径向位置决定吃药量，加 ±6% 制造散差
    const speed = vBurst * (0.35 + 0.65 * star.radius) * (1 + (jitter() - 0.5) * 0.12);
    const dirx = Math.cos(angle);
    const diry = Math.sin(angle);
    const life = compound.burnCoef * star.size;
    // 初始位置在弹壳内部对应半径处
    const r0 = spec.innerRadius * star.radius;
    out.push({
      star,
      pos: { x: center.x + Math.cos(angle) * r0, y: center.y + Math.sin(angle) * r0 },
      vel: {
        x: shellVel.x + dirx * speed + (jitter() - 0.5) * 0.6,
        y: shellVel.y + diry * speed + (jitter() - 0.5) * 0.6,
      },
      life,
      maxLife: life,
      radiusM,
      massKg: mass,
      kOverM,
      alive: true,
      grounded: false,
    });
  }
  return out;
}

export interface Spark {
  pos: Vec2;
  vel: Vec2;
  life: number;
  maxLife: number;
  color: [number, number, number];
  alive: boolean;
}

const SPARK_RADIUS = 0.0008; // 火星等效半径 0.8mm
const SPARK_DENSITY = 2200;
const SPARK_MASS = (4 / 3) * Math.PI * SPARK_RADIUS ** 3 * SPARK_DENSITY;
const SPARK_KOVERM = dragK(CD_SPARK, SPARK_RADIUS) / SPARK_MASS;

/** 一步效果珠积分：重力 + 平方阻力 + 高空风耦合，返回本步喷出的火星（0~2 颗） */
export function stepStar(
  b: BurstStar,
  dt: number,
  wind: WindState,
  rng: () => number,
): Spark[] {
  if (!b.alive) return [];
  const compound = getCompound(b.star.compoundId);
  const w = windAt(wind, b.pos.y);
  // 风以相对速度形式进入阻力：珠子向风场速度松弛
  const rel: Vec2 = { x: b.vel.x - w.x, y: b.vel.y - w.y };
  const dragged = applyDrag(rel, b.kOverM, dt);
  b.vel.x = dragged.x + w.x;
  b.vel.y = dragged.y + w.y - GRAVITY * dt;
  b.pos.x += b.vel.x * dt;
  b.pos.y += b.vel.y * dt;
  b.life -= dt;

  // 燃烧损耗使质量下降、阻力占比上升（模拟烧蚀）
  b.massKg = Math.max(b.massKg * (1 - compound.burnMassLoss * dt), b.massKg * 0.4);
  b.kOverM = dragK(CD_STAR, b.radiusM) / b.massKg;

  const sparks: Spark[] = [];
  if (b.life <= 0) {
    b.alive = false;
    return sparks;
  }
  if (b.pos.y <= 0) {
    b.pos.y = 0;
    b.alive = false;
    b.grounded = true;
    return sparks;
  }
  // 火星拖尾：概率 = sparkRate * dt * 60（按 60Hz 基准折算）
  const p = compound.sparkRate * dt * 60;
  if (rng() < p) {
    const a = rng() * Math.PI * 2;
    const s = compound.sparkSpeed * (0.5 + rng() * 0.8);
    sparks.push({
      pos: { x: b.pos.x, y: b.pos.y },
      vel: { x: b.vel.x * 0.3 + Math.cos(a) * s, y: b.vel.y * 0.3 + Math.sin(a) * s },
      life: compound.sparkLife * (0.6 + rng() * 0.7),
      maxLife: compound.sparkLife,
      color: compound.emberColor,
      alive: true,
    });
  }
  return sparks;
}

/** 火星一步积分（同套重力 + 平方阻力 + 风） */
export function stepSpark(sp: Spark, dt: number, wind: WindState): void {
  if (!sp.alive) return;
  const w = windAt(wind, sp.pos.y);
  const rel: Vec2 = { x: sp.vel.x - w.x, y: sp.vel.y - w.y };
  const dragged = applyDrag(rel, SPARK_KOVERM, dt);
  sp.vel.x = dragged.x + w.x;
  sp.vel.y = dragged.y + w.y - GRAVITY * dt;
  sp.pos.x += sp.vel.x * dt;
  sp.pos.y += sp.vel.y * dt;
  sp.life -= dt;
  if (sp.life <= 0 || sp.pos.y <= 0) sp.alive = false;
}

export { FIXED_DT, SPARK_KOVERM };
