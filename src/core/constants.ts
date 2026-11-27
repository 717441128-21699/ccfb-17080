import type { Caliber } from '../types.ts';

// ---------- 物理常量（SI 单位） ----------
export const GRAVITY = 9.81;
/** 空气密度 kg/m^3（地面标准值，高空略低，游戏内固定） */
export const AIR_DENSITY = 1.225;
/** 弹体阻力系数（球形） */
export const CD_SHELL = 0.42;
/** 效果珠阻力系数（粗糙小球） */
export const CD_STAR = 0.6;
/** 火星阻力系数 */
export const CD_SPARK = 0.8;
/** 固定积分步长 s */
export const FIXED_DT = 1 / 120;
/** 每帧最多追赶的物理步数，防止螺旋死亡 */
export const MAX_STEPS_PER_TICK = 30;

// ---------- 口径参数 ----------
export interface CaliberSpec {
  caliber: Caliber;
  /** 弹壳直径 m */
  diameter: number;
  /** 空弹壳质量 kg */
  caseMass: number;
  /** 标称炮口初速 m/s（liftPct=100） */
  nominalVelocity: number;
  /** 开爆药参考质量 g（决定爆速标定） */
  refBurstCharge: number;
  /** 开爆时参考爆速 m/s */
  refBurstSpeed: number;
  /** 弹内最多珠子数 */
  maxStars: number;
  /** 弹内可用半径 m（内壁） */
  innerRadius: number;
}

export const CALIBER_TABLE: Record<Caliber, CaliberSpec> = {
  3: {
    caliber: 3,
    diameter: 0.0762,
    caseMass: 0.18,
    nominalVelocity: 42,
    refBurstCharge: 80,
    refBurstSpeed: 22,
    maxStars: 24,
    innerRadius: 0.033,
  },
  4: {
    caliber: 4,
    diameter: 0.1016,
    caseMass: 0.34,
    nominalVelocity: 50,
    refBurstCharge: 110,
    refBurstSpeed: 26,
    maxStars: 36,
    innerRadius: 0.045,
  },
  6: {
    caliber: 6,
    diameter: 0.1524,
    caseMass: 0.85,
    nominalVelocity: 60,
    refBurstCharge: 170,
    refBurstSpeed: 32,
    maxStars: 60,
    innerRadius: 0.068,
  },
  8: {
    caliber: 8,
    diameter: 0.2032,
    caseMass: 1.6,
    nominalVelocity: 68,
    refBurstCharge: 260,
    refBurstSpeed: 38,
    maxStars: 96,
    innerRadius: 0.092,
  },
};

// ---------- 安全与场地 ----------
/** 安全线高度 m，低于此高度开花判定为低空险情 */
export const SAFETY_LINE = 60;
/** 保存编排要求的最低开花高度 m（比安全线留 5m 余量） */
export const MIN_SAVE_ALT = 65;
/** 观众席与发射场水平距离 m */
export const AUDIENCE_DISTANCE = 120;
/** 发射筒 x 坐标 m */
export const MORTAR_X = [-40, -20, 0, 20, 40];
/** 哑弹概率 */
export const DUD_RATE = 0.008;
/** 开场预燃秒数：音乐起前发射筒可以先点火，允许点火时刻为负 */
export const SHOW_PREROLL = 8;
/** 炮口初速制造偏差（±3σ 内） */
export const VELOCITY_SIGMA = 0.03;
/** 引信点火偏差 s（σ），保证同步误差 < 0.1s */
export const FUSE_TIMING_SIGMA = 0.04;

// ---------- 风 ----------
/** 风对珠子的耦合系数（真实烟花在高空被整体吹移） */
export const WIND_COUPLING = 0.9;
/** 风主要作用的起始高度 m（高空风带） */
export const WIND_ALT_START = 30;

// ---------- 成本（元） ----------
export const COST_CASE: Record<Caliber, number> = { 3: 120, 4: 220, 6: 480, 8: 900 };
export const COST_LIFT_PER_G = 0.8;
export const COST_BURST_PER_G = 1.2;
/** 每 g 效果珠药剂成本（按药方密度折算体积后另算） */
export const COFT_STAR_BASE = 0.06;

// ---------- 视角 ----------
export const VIEW_WIDTH = 300; // 世界 x 范围 m（-150..150）
export const VIEW_TOP = 270; // 世界顶部 m
export const GROUND_Y = 0;
