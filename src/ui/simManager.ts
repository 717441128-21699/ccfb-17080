// Worker 生命周期管理：整场几百发弹道推演在 Worker 中跑，回传紧凑轨迹
import type { ShellDesign, ShowPlan, ShowSimulation, ShotSimulation } from '../types';
import type { CompactShot } from '../render/ParticleSystem';
import SimWorker from '../game/simWorker.ts?worker';

export interface SimOutput {
  result: ShowSimulation;
  compact: CompactShot[];
}

export function runSimulation(plan: ShowPlan, designs: ShellDesign[], seed: number): Promise<SimOutput> {
  return new Promise((resolve, reject) => {
    const worker = new SimWorker();
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('推演超时'));
    }, 30000);
    worker.onmessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'sim-done') {
        clearTimeout(timer);
        worker.terminate();
        const compact = ev.data.compact as CompactShot[];
        const result = ev.data.result as ShowSimulation;
        // 保证按开花时刻排序，供粒子系统顺序激活
        result.shots.sort((a, b) => a.burstTime - b.burstTime);
        compact.sort((a, b) => a.burstTime - b.burstTime);
        resolve({ result, compact });
      }
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      reject(e);
    };
    worker.postMessage({ plan, designs, seed } satisfies { plan: ShowPlan; designs: ShellDesign[]; seed: number });
  });
}

export type { ShotSimulation };
