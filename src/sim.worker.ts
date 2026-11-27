/// <reference lib="webworker" />
import { ShowSimulator, MAX_PARTICLES, STRIDE } from './core/simulation.ts';
import type { ShellDesign, ShowPlan, SimEvent } from './types.ts';

export interface WorkerInit {
  type: 'init';
  plan: ShowPlan;
  designs: ShellDesign[];
  seed?: number;
}

export interface WorkerTick {
  type: 'tick';
  targetTime: number;
}

export interface WorkerReset {
  type: 'reset';
  plan: ShowPlan;
  designs: ShellDesign[];
  seed?: number;
}

export type WorkerIn = WorkerInit | WorkerTick | WorkerReset;

export interface WorkerOutFrame {
  type: 'frame';
  time: number;
  events: SimEvent[];
  particleCount: number;
  palette: [number, number, number][];
  finished: boolean;
  /** 粒子缓冲（transferable） */
  buffer: ArrayBuffer;
}

export interface WorkerReady {
  type: 'ready';
  palette: [number, number, number][];
  duration: number;
  /** 推演时钟起点（负的预燃时刻） */
  clockStart: number;
}

export type WorkerOut = WorkerReady | WorkerOutFrame;

let sim: ShowSimulator | null = null;

function build(plan: ShowPlan, designs: ShellDesign[], seed?: number): void {
  sim = new ShowSimulator(plan, designs, seed);
}

self.onmessage = (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;
  if (msg.type === 'init' || msg.type === 'reset') {
    build(msg.plan, msg.designs, msg.seed);
    self.postMessage({
      type: 'ready',
      palette: sim!.palette,
      duration: sim!.duration,
      clockStart: sim!.clockStart,
    } satisfies WorkerReady);
    return;
  }
  if (msg.type === 'tick') {
    if (!sim) return;
    const result = sim.stepTo(msg.targetTime);
    sim.flushParticles();
    // 复制一份可转移缓冲，仿真器内部缓冲保持不动
    const copy = new Float32Array(sim.particles);
    const out: WorkerOutFrame = {
      type: 'frame',
      time: sim.time,
      events: result.events,
      particleCount: result.particleCount,
      palette: sim.palette,
      finished: result.finished,
      buffer: copy.buffer as ArrayBuffer,
    };
    self.postMessage(out, [out.buffer]);
  }
};

export { MAX_PARTICLES, STRIDE };
