// 全局共享类型定义

/** 发射筒口径（英寸），决定弹体直径、最大装珠数、升空高度 */
export type CaliberId = '3inch' | '4inch' | '6inch' | '8inch';

/** 效果珠药方 */
export interface EffectRecipe {
  id: string;
  name: string;
  /** 主要燃烧颜色（线性 RGB，0-1） */
  color: [number, number, number];
  /** 烧到尾段的颜色 */
  colorEnd: [number, number, number];
  /** 燃烧时长（秒） */
  burnTime: number;
  /** 火星拖尾强度 0~1，0 = 干净无尾 */
  trail: number;
  /** 每颗珠子的成本（元） */
  cost: number;
  /** 药方说明 */
  desc: string;
}

/** 剖面图上的一颗效果珠（坐标单位：毫米，相对弹体中心，y 向上） */
export interface EffectBead {
  id: number;
  /** 径向距离 mm */
  r: number;
  /** 方位角 弧度 */
  theta: number;
  /** 半径 mm（珠子自身大小） */
  size: number;
  recipeId: string;
}

/** 礼花弹设计 */
export interface ShellDesign {
  id: string;
  name: string;
  caliber: CaliberId;
  /** 开爆药装量（克），决定开爆初速度 */
  burstCharge: number;
  /** 发射药装量（克），决定升空初速度 */
  liftCharge: number;
  beads: EffectBead[];
}

/** 编排中的一发弹 */
export interface ScheduledShot {
  id: number;
  /** 点火时刻（秒，相对曲目开始） */
  fireTime: number;
  designId: string;
  /** 发射筒编号 */
  tubeIndex: number;
  /** 相对基准发射点的水平偏移（米） */
  offsetX: number;
}

/** 一首晚会曲目 */
export interface SoundTrack {
  id: string;
  name: string;
  bpm: number;
  duration: number;
  /** 重拍/落点时刻（秒） */
  beats: number[];
  /** 曲风说明 */
  desc: string;
}

/** 整台晚会的编排方案 */
export interface ShowPlan {
  trackId: string;
  windSpeed: number;
  /** 风向（弧度，0 = 向东，pi/2 = 向北） */
  windDir: number;
  shots: ScheduledShot[];
}

/** 单颗珠子开爆后的推演结果采样点 */
export interface BeadSample {
  /** 相对开爆点的坐标（米），y 向上 */
  x: number;
  y: number;
  /** 剩余燃烧比例 1→0 */
  life: number;
}

/** 一发弹的推演结果 */
export interface ShotSimulation {
  shotId: number;
  /** 实际开花时刻（秒） */
  burstTime: number;
  /** 开花点坐标（米，地面 y=0） */
  burstX: number;
  burstY: number;
  /** 升空阶段顶点高度（米） */
  apexY: number;
  /** 开花直径（米），由珠子平均最大半径×2 */
  bloomDiameter: number;
  /** 是否哑弹（开爆药未引燃，珠子不出壳） */
  dud: boolean;
  /** 是否低空开花（低于安全线） */
  lowBurst: boolean;
  /** 每颗珠子的轨迹（用于实况渲染） */
  tracks: BeadSample[][];
}

/** 整场推演结果（Worker 返回） */
export interface ShowSimulation {
  shots: ShotSimulation[];
  /** 每发的成本（元），与 shots 等长 */
  costs: number[];
}

/** 结算页数据 */
export interface Settlement {
  totalCost: number;
  cheerScore: number;
  safetyScore: number;
  income: number;
  dudCount: number;
  lowBurstCount: number;
  overlapCount: number;
}
