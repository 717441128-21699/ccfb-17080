// 整场几百发的弹道推演 Worker：与主线程共用 physics.ts，结果以扁平数组回传
import { simulateShot, type WindEnv } from './physics';
import { recipeById, CALIBERS } from './data';
import type { ShellDesign, ShowPlan, ShowSimulation, ShotSimulation, BeadSample } from '../types';

export interface SimRequest {
  plan: ShowPlan;
  designs: ShellDesign[];
  seed: number;
}

interface CompactShot {
  shotId: number;
  fireTime: number;
  /** 相对点火的升空耗时 s */
  ascentDuration: number;
  /** 绝对开花时刻 s */
  burstTime: number;
  burstX: number;
  burstY: number;
  apexY: number;
  bloomDiameter: number;
  dud: boolean;
  lowBurst: boolean;
  beadCount: number;
  /** 每颗珠子：轨迹点数、颜色 rgb（烧始/烧终）、燃烧时长、拖尾、药方名 */
  beadInfo: {
    points: number;
    color: [number, number, number];
    colorEnd: [number, number, number];
    burnTime: number;
    trail: number;
  }[];
  /** 升空轨迹，交错 x,y,t（相对点火） */
  ascent: Float32Array;
  /** 哑弹坠落轨迹（绝对坐标，交错 x,y,t），正常弹为空 */
  fall: Float32Array;
  /** 所有珠子轨迹拼接到一起，每点 x(相对爆点), y, life */
  trackData: Float32Array;
  cost: number;
}

const CALIBER_BASE: Record<string, number> = Object.fromEntries(
  Object.values(CALIBERS).map((c) => [c.id, c.baseCost]),
);

function shellCost(design: ShellDesign): number {
  let c = CALIBER_BASE[design.caliber] + design.liftCharge * 0.8 + design.burstCharge * 1.2;
  for (const b of design.beads) c += recipeById(b.recipeId).cost;
  return Math.round(c);
}

self.onmessage = (ev: MessageEvent<SimRequest>) => {
  const { plan, designs, seed } = ev.data;
  const designMap = new Map(designs.map((d) => [d.id, d]));
  const wind: WindEnv = { speed: plan.windSpeed, dir: plan.windDir };

  const shots: ShotSimulation[] = [];
  const compact: CompactShot[] = [];
  const costs: number[] = [];

  // 按点火时刻排序推演，seed 仍按 shotId 派生保证可复现
  const ordered = [...plan.shots].sort((a, b) => a.fireTime - b.fireTime);
  for (const shot of ordered) {
    const design = designMap.get(shot.designId);
    if (!design) continue;
    const full = simulateShot(design, { wind, seed, dt: 0.01, sampleInterval: 0.05 }, shot.id, shot.offsetX);

    const tracks: BeadSample[][] = full.tracks;
    const totalPoints = tracks.reduce((s, t) => s + t.length, 0);
    const trackData = new Float32Array(totalPoints * 3);
    let p = 0;
    const beadInfo = full.beadMeta.map((rt, i) => {
      const tr = tracks[i];
      for (const sp of tr) {
        trackData[p++] = sp.x;
        trackData[p++] = sp.y;
        trackData[p++] = sp.life;
      }
      return {
        points: tr.length,
        color: rt.color,
        colorEnd: rt.colorEnd,
        burnTime: rt.burnTime,
        trail: rt.trail,
      };
    });

    const cost = shellCost(design);
    costs.push(cost);

    const pub: ShotSimulation = {
      shotId: full.shotId,
      burstTime: shot.fireTime + full.burstTime,
      burstX: full.burstX,
      burstY: full.burstY,
      apexY: full.apexY,
      bloomDiameter: full.bloomDiameter,
      dud: full.dud,
      lowBurst: full.lowBurst,
      tracks,
    };
    shots.push(pub);
    compact.push({
      shotId: full.shotId,
      fireTime: shot.fireTime,
      /** 相对点火的升空耗时（秒），粒子系统按此与 ascentSamples 对齐 */
      ascentDuration: full.burstTime,
      burstTime: pub.burstTime,
      burstX: full.burstX,
      burstY: full.burstY,
      apexY: full.apexY,
      bloomDiameter: full.bloomDiameter,
      dud: full.dud,
      lowBurst: full.lowBurst,
      beadCount: full.beadMeta.length,
      beadInfo,
      ascent: full.ascentSamples,
      fall: full.fallSamples,
      trackData,
      cost,
    });
  }

  const result: ShowSimulation = { shots, costs };
  (self as unknown as { postMessage: (m: unknown) => void }).postMessage({
    type: 'sim-done',
    result,
    compact,
  });
};
