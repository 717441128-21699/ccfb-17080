// 全局类型定义

export interface Vec2 {
  x: number;
  y: number;
}

/** 效果珠药方（药剂配方） */
export interface CompoundDef {
  id: string;
  name: string;
  /** 燃烧颜色 RGB 0-1 */
  color: [number, number, number];
  /** 余烬颜色 RGB 0-1 */
  emberColor: [number, number, number];
  /** 单位体积燃烧时间系数 (s/mm 半径)，实际寿命 = burnCoef * size */
  burnCoef: number;
  /** 燃烧时亮度 0-1 */
  brightness: number;
  /** 火星拖尾率：每步喷出火星的概率系数 */
  sparkRate: number;
  /** 火星寿命 (s) */
  sparkLife: number;
  /** 火星初速 (m/s) */
  sparkSpeed: number;
  /** 密度 kg/m^3，决定珠子质量与阻力 */
  density: number;
  /** 燃烧造成的质量损耗比例（每烧掉 1 秒寿命损失的质量比） */
  burnMassLoss: number;
  description: string;
}

/** 单颗效果珠的布局与药方 */
export interface StarDef {
  id: string;
  compoundId: string;
  /** 珠子半径 mm */
  size: number;
  /** 在剖面中的极角 (rad)，0 = 正右 */
  angle: number;
  /** 在剖面中的归一化半径 0..1（相对弹壳内壁） */
  radius: number;
  /** 相对同圈其他珠子的相位偏移（用于多层错位排列） */
  tilt?: number;
}

/** 弹壳口径（英寸） */
export type Caliber = 3 | 4 | 6 | 8;

/** 礼花弹设计 */
export interface ShellDesign {
  id: string;
  name: string;
  caliber: Caliber;
  /** 发射药量百分比，100 = 标称，范围 50-150 */
  liftPct: number;
  /** 开爆药量 g，范围 30-220 */
  burstCharge: number;
  /** 引信模式：auto = 顶点开花，timed = 自定义秒数 */
  fuseMode: 'auto' | 'timed';
  fuseTime: number;
  stars: StarDef[];
  /** 工厂成本（创建时计算） */
  cost: number;
  builtIn?: boolean;
}

/** 高空气象 */
export interface WindState {
  /** 风向角，rad，0 = 向东(+x)，pi/2 = 向北（在 2D 侧视图里取 x 分量） */
  dir: number;
  /** 风速 m/s */
  speed: number;
}

/** 编排中的一发弹 */
export interface Shot {
  id: string;
  shellId: string;
  /** 音乐时间轴上的开花时刻 (s，落在拍子上) */
  burstAt: number;
  /** 发射筒编号 0..4 */
  mortar: number;
  /** 倒推得到的点火时刻 (s)，编排保存时计算 */
  launchAt: number;
}

/** 曲目 */
export interface TrackDef {
  id: string;
  name: string;
  bpm: number;
  duration: number;
  /** 旋律音符 (beat, midi)，-1 表示休止 */
  melody: [number, number][];
  /** 鼓点所在拍号（重音/小鼓） */
  drumBeats: number[];
  description: string;
}

/** 整场燃放编排 */
export interface ShowPlan {
  id: string;
  name: string;
  trackId: string;
  wind: WindState;
  shots: Shot[];
  budgetCap: number;
}

// ---------- 推演结果 ----------

export interface BurstPrediction {
  /** 预计开花高度 m */
  burstAlt: number;
  /** 升空时间 s */
  ascentTime: number;
  /** 预计开花直径 m（无风、标准条件，中位数最大直径） */
  bloomDiameter: number;
  /** 预计花型维持时间 s */
  bloomDuration: number;
  /** 弹体总质量 kg */
  shellMass: number;
  /** 成本 */
  cost: number;
  /** 珠子数量 */
  starCount: number;
}

export type SimEventType =
  | 'launch'
  | 'burst'
  | 'dud'
  | 'lowBurst'
  | 'groundHit'
  | 'bloomGone';

export interface SimEvent {
  type: SimEventType;
  t: number;
  shotId: string;
  mortar: number;
  alt?: number;
  /** bloom 事件附带：实测直径 m */
  diameter?: number;
  /** 预测直径，用于结算偏差 */
  predictedDiameter?: number;
}

/** 结算报告 */
export interface ShowReport {
  trackId: string;
  totalShots: number;
  dudCount: number;
  lowBurstCount: number;
  groundHitCount: number;
  /** 平均同步误差 s */
  avgSyncError: number;
  maxSyncError: number;
  /** 平均开花直径与预测偏差（比例） */
  avgDiameterError: number;
  /** 重叠糊成一片的次数 */
  overlapCount: number;
  safetyScore: number;
  applauseScore: number;
  cost: number;
  income: number;
  profit: number;
  events: SimEvent[];
}
