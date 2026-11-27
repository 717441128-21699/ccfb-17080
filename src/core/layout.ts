import { CALIBER_TABLE } from './constants.ts';
import type { Caliber, ShellDesign, StarDef } from '../types.ts';

let idCounter = 0;
function sid(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export interface RingSpec {
  count: number;
  radius: number; // 0..1
  compoundId: string;
  size: number; // mm
  angleOffset?: number;
}

/** 按同心圈规格生成一圈效果珠（菊花/双心/多层嵌套的基础） */
export function buildRing(spec: RingSpec): StarDef[] {
  const out: StarDef[] = [];
  for (let i = 0; i < spec.count; i++) {
    const angle = (i / spec.count) * Math.PI * 2 + (spec.angleOffset ?? 0);
    out.push({
      id: sid('star'),
      compoundId: spec.compoundId,
      size: spec.size,
      angle,
      radius: spec.radius,
      tilt: 0,
    });
  }
  return out;
}

export interface PatternTemplate {
  id: string;
  name: string;
  description: string;
  build: (caliber: Caliber) => StarDef[];
}

/** 检查珠子在弹壳内是否摆得下（粗略圆碰撞） */
export function checkOverlap(stars: StarDef[], caliber: Caliber): string[] {
  const spec = CALIBER_TABLE[caliber];
  const inner = spec.innerRadius * 1000; // mm
  const problems: string[] = [];
  for (let i = 0; i < stars.length; i++) {
    const a = stars[i];
    const ra = inner * a.radius + a.size;
    if (ra > inner) problems.push(`珠子超出弹壳内壁`);
    for (let j = i + 1; j < stars.length; j++) {
      const b = stars[j];
      const ax = inner * a.radius * Math.cos(a.angle);
      const ay = inner * a.radius * Math.sin(a.angle);
      const bx = inner * b.radius * Math.cos(b.angle);
      const by = inner * b.radius * Math.sin(b.angle);
      const d = Math.hypot(ax - bx, ay - by);
      if (d < a.size + b.size) {
        problems.push(`第 ${i + 1}、${j + 1} 颗珠子互相挤压`);
      }
    }
  }
  return [...new Set(problems)];
}

/** 内置花型模板：菊花、双心、锦冠、垂柳、龙吟 */
export const PATTERNS: PatternTemplate[] = [
  {
    id: 'chrysanthemum',
    name: '菊花（单圈）',
    description: '一圈同色珠均布，炸开是标准菊花轮廓。',
    build: (caliber) => {
      const n = caliber >= 6 ? 24 : caliber === 4 ? 18 : 14;
      return buildRing({ count: n, radius: 0.82, compoundId: 'strontium-red', size: 8 });
    },
  },
  {
    id: 'double-heart',
    name: '双心（套两圈）',
    description: '外圈红菊、内圈金心，两圈错位半格，炸开就是双心。',
    build: (caliber) => {
      const outer = caliber >= 6 ? 24 : caliber === 4 ? 18 : 14;
      const inner = Math.round(outer * 0.6);
      return [
        ...buildRing({ count: outer, radius: 0.84, compoundId: 'strontium-red', size: 8 }),
        ...buildRing({
          count: inner,
          radius: 0.45,
          compoundId: 'sodium-gold',
          size: 7,
          angleOffset: Math.PI / inner,
        }),
      ];
    },
  },
  {
    id: 'brocade-crown',
    name: '锦冠（三层银钛）',
    description: '三层钛银闪由外到内排满，噼啪闪白，大口径压轴花。',
    build: (caliber) => {
      const n = caliber >= 6 ? 28 : 20;
      return [
        ...buildRing({ count: n, radius: 0.86, compoundId: 'titanium-silver', size: 8 }),
        ...buildRing({
          count: Math.round(n * 0.66),
          radius: 0.58,
          compoundId: 'titanium-silver',
          size: 7,
          angleOffset: Math.PI / n,
        }),
        ...buildRing({
          count: Math.round(n * 0.4),
          radius: 0.3,
          compoundId: 'sodium-gold',
          size: 6,
        }),
      ];
    },
  },
  {
    id: 'willow',
    name: '垂柳（长烧外圈）',
    description: '外圈柳木炭剂长烧珠，炸开后火星垂成柳枝。',
    build: (caliber) => {
      const n = caliber >= 6 ? 20 : 14;
      return [
        ...buildRing({ count: n, radius: 0.82, compoundId: 'charcoal-willow', size: 10 }),
        ...buildRing({ count: 8, radius: 0.4, compoundId: 'sodium-gold', size: 7 }),
      ];
    },
  },
  {
    id: 'dragon',
    name: '龙吟乱珠',
    description: '龙吟雷子错半径散排，炸开花瓣乱窜，配快鼓最热闹。',
    build: (caliber) => {
      const n = caliber >= 6 ? 26 : 18;
      const out: StarDef[] = [];
      for (let i = 0; i < n; i++) {
        const angle = (i / n) * Math.PI * 2 + (i % 2) * 0.2;
        out.push({
          id: sid('star'),
          compoundId: i % 3 === 0 ? 'crackle-dragon' : 'sodium-gold',
          size: i % 2 === 0 ? 8 : 7,
          angle,
          radius: 0.55 + (i % 3) * 0.15,
        });
      }
      return out;
    },
  },
];

export function emptyDesign(caliber: Caliber): ShellDesign {
  return {
    id: sid('shell'),
    name: '未命名礼花弹',
    caliber,
    liftPct: 100,
    burstCharge: CALIBER_TABLE[caliber].refBurstCharge,
    fuseMode: 'auto',
    fuseTime: 3,
    stars: [],
    cost: 0,
  };
}

export function designFromPattern(template: PatternTemplate, caliber: Caliber): ShellDesign {
  const d = emptyDesign(caliber);
  d.stars = template.build(caliber);
  d.name = template.name;
  return d;
}
