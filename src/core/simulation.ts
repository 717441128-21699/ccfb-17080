import {
  DUD_RATE,
  FIXED_DT,
  FUSE_TIMING_SIGMA,
  GROUND_Y,
  MAX_STEPS_PER_TICK,
  MORTAR_X,
  SAFETY_LINE,
  VELOCITY_SIGMA,
} from './constants.ts';
import {
  detonate,
  integrateAscentTrace,
  muzzleVelocity,
  sampleTrace,
  shellMassKg,
  stepSpark,
  stepStar,
  type BurstStar,
  type Spark,
} from './physics.ts';
import { getCompound } from './compounds.ts';
import { Rng, hashString } from './rng.ts';
import type { ShellDesign, Shot, ShowPlan, SimEvent, WindState } from '../types.ts';

// ---------- 粒子缓冲布局（每个粒子 9 个 float） ----------
export const STRIDE = 9;
export const P_ALIVE = 0;
export const P_X = 1;
export const P_Y = 2;
export const P_VX = 3;
export const P_VY = 4;
export const P_R = 5; // 半径 m
export const P_LIFE01 = 6;
export const P_TYPE = 7; // 0 弹体 1 效果珠 2 火星
export const P_COLOR = 8; // 调色板索引

export const MAX_PARTICLES = 16000;

interface LiveShot {
  shot: Shot;
  design: ShellDesign;
  phase: 'waiting' | 'rising' | 'burst' | 'done' | 'dud';
  tLaunch: number;
  tBurst: number;
  burstAlt: number;
  /** 上升段轨迹采样 [t, y, vy][]，发射时一次性积分得到 */
  ascentTrace: { t: number; y: number; vy: number }[];
  stars: BurstStar[];
  sparks: Spark[];
  particleIdx: number;
  bloomMaxR: number;
  predictedDiameter: number;
  bloomReported: boolean;
  goneReported: boolean;
  gaussV: number;
  timingJitter: number;
}

export interface SimStepResult {
  events: SimEvent[];
  particleCount: number;
  /** 推演时间是否已追上目标时间 */
  caughtUp: boolean;
  finished: boolean;
}

export class ShowSimulator {
  readonly particles = new Float32Array(MAX_PARTICLES * STRIDE);
  private shots: LiveShot[] = [];
  private rng: Rng;
  private wind: WindState;
  /** 推演时钟（音乐时间轴，允许负值，负 = 音乐起前的预燃段） */
  private simTime = 0;
  private startTime = 0;
  private endTime = 0;
  private cursor = 0;
  private colorMap = new Map<string, number>();
  /** 调色板 RGB（主线程取这个建纹理/uniform） */
  palette: [number, number, number][] = [];

  constructor(plan: ShowPlan, designs: ShellDesign[], seed?: number) {
    this.rng = new Rng(seed ?? hashString(plan.id + plan.trackId));
    this.wind = plan.wind;

    // 建立药方 → 颜色索引
    for (const d of designs) {
      for (const s of d.stars) {
        if (!this.colorMap.has(s.compoundId)) {
          const c = getCompound(s.compoundId);
          this.colorMap.set(s.compoundId, this.palette.length);
          this.palette.push(c.color);
        }
      }
    }

    const byId = new Map(designs.map((d) => [d.id, d]));
    const sorted = [...plan.shots].sort((a, b) => a.launchAt - b.launchAt);
    for (const shot of sorted) {
      const design = byId.get(shot.shellId);
      if (!design) continue;
      const ls: LiveShot = {
        shot,
        design,
        phase: 'waiting',
        tLaunch: shot.launchAt,
        tBurst: shot.burstAt,
        burstAlt: 0,
        ascentTrace: [],
        stars: [],
        sparks: [],
        particleIdx: -1,
        bloomMaxR: 0,
        predictedDiameter: 0,
        bloomReported: false,
        goneReported: false,
        // 制造散差在真正发射时才抽取，避免构造期消耗随机数改变哑弹序列
        gaussV: 0,
        timingJitter: 0,
      };
      this.shots.push(ls);
    }
    let end = 0;
    let start = 0;
    for (const s of this.shots) {
      end = Math.max(end, s.tBurst + 14);
      start = Math.min(start, s.tLaunch);
    }
    this.endTime = end;
    // 预燃段从最早点火前 0.2s 开始，保证首个发射事件被采到
    this.startTime = start - 0.2;
    this.simTime = this.startTime;
  }

  get time(): number {
    return this.simTime;
  }

  get duration(): number {
    return this.endTime;
  }

  /** 时钟起点（通常为负的预燃时刻），UI 据此把 t=0 对齐音乐起点 */
  get clockStart(): number {
    return this.startTime;
  }

  private allocParticle(): number {
    // 环形复用：从 cursor 起找一个死槽
    for (let tries = 0; tries < MAX_PARTICLES; tries++) {
      const idx = (this.cursor + tries) % MAX_PARTICLES;
      if (this.particles[idx * STRIDE + P_ALIVE] < 0.5) {
        this.cursor = (idx + 1) % MAX_PARTICLES;
        return idx;
      }
    }
    return -1;
  }

  private killParticle(idx: number): void {
    if (idx >= 0) this.particles[idx * STRIDE + P_ALIVE] = 0;
  }

  private writeParticle(
    idx: number,
    type: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    r: number,
    life01: number,
    colorIdx: number,
  ): void {
    const o = idx * STRIDE;
    this.particles[o + P_ALIVE] = 1;
    this.particles[o + P_X] = x;
    this.particles[o + P_Y] = y;
    this.particles[o + P_VX] = vx;
    this.particles[o + P_VY] = vy;
    this.particles[o + P_R] = r;
    this.particles[o + P_LIFE01] = life01;
    this.particles[o + P_TYPE] = type;
    this.particles[o + P_COLOR] = colorIdx;
  }

  /** 推进到 targetTime，返回本批事件与粒子现状 */
  stepTo(targetTime: number): SimStepResult {
    const events: SimEvent[] = [];
    let steps = 0;
    let caughtUp = true;

    while (this.simTime < targetTime && steps < MAX_STEPS_PER_TICK) {
      this.simTime += FIXED_DT;
      steps++;
      this.stepOnce(events);
    }
    if (this.simTime < targetTime) caughtUp = false;

    const finished = this.simTime >= this.endTime && this.shots.every((s) => s.phase === 'done' || s.phase === 'dud');
    let count = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.particles[i * STRIDE + P_ALIVE] > 0.5) count++;
    }
    return { events, particleCount: count, caughtUp, finished };
  }

  private stepOnce(events: SimEvent[]): void {
    const t = this.simTime;
    for (const ls of this.shots) {
      switch (ls.phase) {
        case 'waiting':
          if (t >= ls.tLaunch) this.launch(ls, events);
          break;
        case 'rising':
          this.updateRising(ls, events);
          break;
        case 'burst':
          this.updateBurst(ls, events);
          break;
        default:
          break;
      }
    }
  }

  private launch(ls: LiveShot, events: SimEvent[]): void {
    // 哑弹：发射药失效，弹体不出筒
    if (this.rng.bool(DUD_RATE)) {
      ls.phase = 'dud';
      events.push({
        type: 'dud',
        t: this.simTime,
        shotId: ls.shot.id,
        mortar: ls.shot.mortar,
      });
      return;
    }
    ls.phase = 'rising';
    // 发射瞬间才抽取制造散差（初速 σ、引信 σ）
    ls.gaussV = this.rng.gauss(VELOCITY_SIGMA);
    ls.timingJitter = this.rng.gauss(FUSE_TIMING_SIGMA);
    const v0 = muzzleVelocity(ls.design, ls.gaussV);
    // 一次性积分出真实弹道轨迹，渲染查表即可，不再每帧重算
    ls.ascentTrace = integrateAscentTrace(ls.design, v0, FIXED_DT);
    const top = ls.ascentTrace[ls.ascentTrace.length - 1];
    ls.burstAlt = top.y;
    // 引信按编排时刻 + 制造定时偏差点火
    ls.tBurst = ls.shot.burstAt + ls.timingJitter;
    if (ls.design.fuseMode === 'auto' && top.y <= 0) {
      ls.tBurst = ls.tLaunch + top.t;
    }
    const idx = this.allocParticle();
    ls.particleIdx = idx;
    if (idx >= 0) {
      // 上升弹体视觉半径(米)，按口径略放大
      const specR = 0.4 + ls.design.caliber * 0.03;
      this.writeParticle(idx, 0, MORTAR_X[ls.shot.mortar], GROUND_Y, 0, v0, specR, 1, 0);
    }
    events.push({ type: 'launch', t: this.simTime, shotId: ls.shot.id, mortar: ls.shot.mortar });
  }

  private updateRising(ls: LiveShot, events: SimEvent[]): void {
    const idx = ls.particleIdx;
    if (idx >= 0) {
      const o = idx * STRIDE;
      const elapsed = this.simTime - ls.tLaunch;
      const s = sampleTrace(ls.ascentTrace, elapsed);
      this.particles[o + P_Y] = Math.max(0, s.y);
      this.particles[o + P_X] = MORTAR_X[ls.shot.mortar];
      this.particles[o + P_VY] = Math.max(0, s.vy);
    }
    if (this.simTime >= ls.tBurst) {
      this.doBurst(ls, events);
    }
  }

  private doBurst(ls: LiveShot, events: SimEvent[]): void {
    this.killParticle(ls.particleIdx);
    ls.particleIdx = -1;

    const center = { x: MORTAR_X[ls.shot.mortar], y: ls.burstAlt };
    const top = ls.ascentTrace[ls.ascentTrace.length - 1];
    ls.stars = detonate(ls.design, center, { x: 0, y: top.vy }, () => this.rng.next());
    ls.phase = 'burst';

    const ev: SimEvent = {
      type: 'burst',
      t: this.simTime,
      shotId: ls.shot.id,
      mortar: ls.shot.mortar,
      alt: ls.burstAlt,
    };
    if (ls.burstAlt < SAFETY_LINE) {
      ev.type = 'lowBurst';
      events.push({ ...ev });
      ev.type = 'burst';
    }
    events.push(ev);
  }

  private updateBurst(ls: LiveShot, events: SimEvent[]): void {
    const dt = FIXED_DT;
    let aliveCount = 0;
    let rSum = 0;
    let grounded = 0;

    for (const b of ls.stars) {
      const before = b.alive;
      const newSparks = stepStar(b, dt, this.wind, this.rng.next.bind(this.rng));
      for (const sp of newSparks) {
        if (ls.sparks.length < 4000) ls.sparks.push(sp);
      }
      if (before && b.grounded) {
        grounded++;
        events.push({
          type: 'groundHit',
          t: this.simTime,
          shotId: ls.shot.id,
          mortar: ls.shot.mortar,
          alt: 0,
        });
      }
      if (b.alive) {
        aliveCount++;
        rSum += Math.hypot(b.pos.x - MORTAR_X[ls.shot.mortar], b.pos.y - ls.burstAlt);
      }
    }

    // 火星
    for (const sp of ls.sparks) stepSpark(sp, dt, this.wind);
    if (ls.sparks.length > 800) ls.sparks = ls.sparks.filter((s) => s.alive);

    if (aliveCount > 0) {
      const meanR = rSum / aliveCount;
      ls.bloomMaxR = Math.max(ls.bloomMaxR, meanR);
    }

    // 盛开结束事件：珠子全部熄灭时上报实测直径
    if (!ls.bloomReported && aliveCount === 0) {
      ls.bloomReported = true;
      events.push({
        type: 'bloomGone',
        t: this.simTime,
        shotId: ls.shot.id,
        mortar: ls.shot.mortar,
        diameter: ls.bloomMaxR * 2,
      });
    }

    const sparksAlive = ls.sparks.some((s) => s.alive);
    if (aliveCount === 0 && !sparksAlive) {
      ls.phase = 'done';
    }
  }

  /** 把当前仿真状态刷进粒子缓冲（每渲染帧调用一次） */
  flushParticles(): void {
    // 先清场
    for (let i = 0; i < MAX_PARTICLES; i++) this.particles[i * STRIDE + P_ALIVE] = 0;
    let cursor = 0;
    const put = (
      type: number,
      x: number,
      y: number,
      vx: number,
      vy: number,
      r: number,
      life01: number,
      colorIdx: number,
    ) => {
      if (cursor >= MAX_PARTICLES) return;
      this.writeParticle(cursor, type, x, y, vx, vy, r, life01, colorIdx);
      cursor++;
    };

    for (const ls of this.shots) {
      if (ls.phase === 'rising' && ls.particleIdx >= 0) {
        const o = ls.particleIdx * STRIDE;
        put(0, this.particles[o + P_X], this.particles[o + P_Y], 0, this.particles[o + P_VY], this.particles[o + P_R], 1, 0);
      }
      if (ls.phase !== 'burst') continue;
      for (const b of ls.stars) {
        if (!b.alive) continue;
        const colorIdx = this.colorMap.get(b.star.compoundId) ?? 0;
        const compound = getCompound(b.star.compoundId);
        put(
          1,
          b.pos.x,
          b.pos.y,
          b.vel.x,
          b.vel.y,
          // 视觉半径(米)：真实珠仅几毫米，百米外观测需夸张到 0.6~0.9m 的发光体
          0.6 + b.radiusM * 30,
          Math.max(0, b.life / b.maxLife) * compound.brightness,
          colorIdx,
        );
      }
      for (const sp of ls.sparks) {
        if (!sp.alive) continue;
        // 火星颜色就近取所属弹的主色
        const anyColor = ls.design.stars[0] ? this.colorMap.get(ls.design.stars[0].compoundId) ?? 0 : 0;
        put(2, sp.pos.x, sp.pos.y, sp.vel.x, sp.vel.y, 0.22, Math.max(0, sp.life / sp.maxLife), anyColor);
      }
    }
  }

  /** 推演总质量信息（结算用） */
  massOf(design: ShellDesign): number {
    return shellMassKg(design);
  }
}
