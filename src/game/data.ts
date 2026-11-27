import type { CaliberId, EffectRecipe, ShellDesign, SoundTrack } from '../types';

/** 重力加速度 m/s² */
export const GRAVITY = 9.81;
/** 空气密度 kg/m³（元宵夜，近地面取标准值，高空略低由分段处理） */
export const AIR_DENSITY = 1.225;
/** 安全开花高度线（米）：低于此线判定低空开花 */
export const SAFE_BURST_HEIGHT = 60;
/** 观众区距离发射场的水平安全距离（米） */
export const AUDIENCE_DISTANCE = 100;

export interface CaliberSpec {
  id: CaliberId;
  label: string;
  /** 弹体直径 mm */
  shellDiameter: number;
  /** 剖面可摆珠区域半径 mm */
  cavityRadius: number;
  /** 效果珠默认半径 mm */
  defaultBeadSize: number;
  /** 最多珠子数 */
  maxBeads: number;
  /** 发射药允许装量范围 g */
  liftRange: [number, number];
  /** 开爆药允许装量范围 g */
  burstRange: [number, number];
  /** 弹壳+发射药基础成本（元） */
  baseCost: number;
}

export const CALIBERS: Record<CaliberId, CaliberSpec> = {
  '3inch': {
    id: '3inch', label: '3 寸筒', shellDiameter: 76, cavityRadius: 28,
    defaultBeadSize: 5, maxBeads: 24,
    liftRange: [20, 60], burstRange: [8, 24], baseCost: 120,
  },
  '4inch': {
    id: '4inch', label: '4 寸筒', shellDiameter: 102, cavityRadius: 38,
    defaultBeadSize: 6, maxBeads: 40,
    liftRange: [35, 95], burstRange: [14, 38], baseCost: 200,
  },
  '6inch': {
    id: '6inch', label: '6 寸筒', shellDiameter: 152, cavityRadius: 58,
    defaultBeadSize: 8, maxBeads: 72,
    liftRange: [70, 180], burstRange: [28, 70], baseCost: 380,
  },
  '8inch': {
    id: '8inch', label: '8 寸筒', shellDiameter: 203, cavityRadius: 78,
    defaultBeadSize: 10, maxBeads: 110,
    liftRange: [120, 300], burstRange: [50, 120], baseCost: 650,
  },
};

export const CALIBER_ORDER: CaliberId[] = ['3inch', '4inch', '6inch', '8inch'];

/**
 * 效果珠药方（虚构配方，命名沿用传统烟火行话）
 * 颜色为 sRGB 近似值，渲染时会做线性化处理
 */
export const RECIPES: EffectRecipe[] = [
  {
    id: 'lvdan', name: '铝镁银芒',
    color: [1.0, 0.96, 0.86], colorEnd: [1.0, 0.78, 0.45],
    burnTime: 1.9, trail: 0.25, cost: 2.5,
    desc: '铝镁合金亮闪，白金色长尾，菊花大典的骨架珠。',
  },
  {
    id: 'zhuhong', name: '碳酸锶朱红',
    color: [1.0, 0.22, 0.16], colorEnd: [1.0, 0.62, 0.28],
    burnTime: 1.6, trail: 0.55, cost: 3.0,
    desc: '锶盐发色正红，尾迹带橘，元宵主题色。',
  },
  {
    id: 'baolv', name: '硝酸钡翠绿',
    color: [0.25, 0.95, 0.42], colorEnd: [0.65, 1.0, 0.55],
    burnTime: 1.7, trail: 0.45, cost: 3.2,
    desc: '钡盐绿焰，配红珠可摆“柳绿桃红”双层心。',
  },
  {
    id: 'tonglan', name: '巴黎绿靛蓝',
    color: [0.28, 0.45, 1.0], colorEnd: [0.55, 0.72, 1.0],
    burnTime: 1.3, trail: 0.35, cost: 4.0,
    desc: '铜盐蓝焰最难烧稳，火候短，适合做内圈花心。',
  },
  {
    id: 'binghuang', name: '草酸钠金黄',
    color: [1.0, 0.78, 0.18], colorEnd: [1.0, 0.55, 0.12],
    burnTime: 2.4, trail: 0.85, cost: 2.8,
    desc: '钠盐金黄，烧得久、尾迹重，垂落成锦柳。',
  },
  {
    id: 'zise', name: '铜锶叠紫',
    color: [0.72, 0.32, 0.95], colorEnd: [0.92, 0.55, 1.0],
    burnTime: 1.5, trail: 0.5, cost: 4.5,
    desc: '铜锶双色叠焰，贵气紫，压轴弹专用。',
  },
  {
    id: 'shanjin', name: '闪光雷炸点',
    color: [1.0, 1.0, 1.0], colorEnd: [1.0, 0.85, 0.5],
    burnTime: 0.6, trail: 0.1, cost: 5.0,
    desc: '爆音闪珠，烧得极快极亮，用来在花心里炸第二响。',
  },
];

export function recipeById(id: string): EffectRecipe {
  const r = RECIPES.find((x) => x.id === id);
  if (!r) throw new Error(`未知药方: ${id}`);
  return r;
}

/** 晚会曲目（虚构） */
export const TRACKS: SoundTrack[] = [
  {
    id: 'huahao', name: '《花好月圆》民乐版', bpm: 96, duration: 72,
    desc: '轻快江南丝竹，适合小口径连打、红黄暖色开场。',
    beats: makeBeats(96, 72, [0, 2]),
  },
  {
    id: 'yuanxiao', name: '《元宵欢歌》交响版', bpm: 112, duration: 88,
    desc: '热闹交响，副歌每四拍一个重音，适合中大口径齐射。',
    beats: makeBeats(112, 88, [0, 4]),
  },
  {
    id: 'dongshan', name: '《东山月儿》钢琴叙事', bpm: 72, duration: 96,
    desc: '慢板抒情，留白多，单发大弹垂柳最出意境。',
    beats: makeBeats(72, 96, [0, 6]),
  },
];

/** 按 bpm 生成节拍，downbeatsOnly 时只保留每小节指定拍 */
function makeBeats(bpm: number, duration: number, accentBeats: number[]): number[] {
  const beat = 60 / bpm;
  const beatsPerBar = bpm >= 100 ? 4 : bpm >= 80 ? 4 : 6;
  const out: number[] = [];
  let i = 0;
  for (let t = beat; t < duration - 1; t += beat, i++) {
    if (accentBeats.includes(i % beatsPerBar)) out.push(round1(t));
  }
  return out;
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

export function trackById(id: string): SoundTrack {
  const t = TRACKS.find((x) => x.id === id);
  if (!t) throw new Error(`未知曲目: ${id}`);
  return t;
}

/** 内置示例弹设计 */
export const PRESET_DESIGNS: ShellDesign[] = [
  makeRingDesign('preset-juhua', '银菊·3寸', '3inch', 34, 40, 'lvdan', 1, 16),
  makeRingDesign('preset-shuangxin', '红绿双心·6寸', '6inch', 48, 120, 'zhuhong', 2, 28),
  makeWillowDesign('preset-jinliu', '金柳垂丝·8寸', '8inch', 80, 220),
];

function makeRingDesign(
  id: string, name: string, caliber: CaliberId,
  burst: number, lift: number, recipeId: string, rings: number, perRing: number,
): ShellDesign {
  const spec = CALIBERS[caliber];
  const beads = [];
  let bid = 1;
  for (let ring = 0; ring < rings; ring++) {
    const rr = spec.cavityRadius * (rings === 1 ? 0.72 : 0.4 + ring * 0.32);
    const n = Math.max(8, Math.round(perRing * (ring + 1) / rings));
    for (let i = 0; i < n; i++) {
      beads.push({
        id: bid++, r: rr, theta: (i / n) * Math.PI * 2 + ring * 0.2,
        size: spec.defaultBeadSize, recipeId: ring === 0 && rings > 1 ? 'baolv' : recipeId,
      });
    }
  }
  return { id, name, caliber, burstCharge: burst, liftCharge: lift, beads };
}

function makeWillowDesign(id: string, name: string, caliber: CaliberId, burst: number, lift: number): ShellDesign {
  const spec = CALIBERS[caliber];
  const beads = [];
  let bid = 1;
  const n = 36;
  for (let i = 0; i < n; i++) {
    // 略偏上半球布置，炸开后金珠下垂成柳
    const theta = (i / n) * Math.PI * 2;
    beads.push({
      id: bid++, r: spec.cavityRadius * 0.75, theta,
      size: spec.defaultBeadSize, recipeId: 'binghuang',
    });
  }
  return { id, name, caliber, burstCharge: burst, liftCharge: lift, beads };
}
