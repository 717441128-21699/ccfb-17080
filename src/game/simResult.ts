// 实况页 → 结算页的推演结果传递（不入库、不持久化）
import { store } from './store';
import type { Settlement, ShotSimulation, ShowPlan } from '../types';
import type { CompactShot } from '../render/ParticleSystem';

interface RunResult {
  settlement: Settlement;
  sim: ShotSimulation[];
  compact: CompactShot[];
  /** 推演时编排的签名，用于判断结算数据是否对应当前编排 */
  signature: string;
}

/** 编排指纹：曲目、风况、发次任一变化都会改变 */
export function planSignature(plan: ShowPlan): string {
  return JSON.stringify({
    t: plan.trackId,
    w: [plan.windSpeed, plan.windDir],
    s: plan.shots,
  });
}

let current: RunResult | null = null;

export const simResult = {
  set(r: RunResult): void {
    current = r;
  },
  get(): RunResult | null {
    return current;
  },
  /** 缓存的推演是否仍对应当前 store 里的编排 */
  isFresh(): boolean {
    return current !== null && current.signature === planSignature(store.get().plan);
  },
};
