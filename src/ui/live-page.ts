import { audio } from '../audio.ts';
import { SAFETY_LINE } from '../core/constants.ts';
import { FireworksRenderer } from '../renderer.ts';
import { MAX_PARTICLES, STRIDE } from '../core/simulation.ts';
import { store } from '../core/store.ts';
import { getTrack } from '../core/tracks.ts';
import type { ShellDesign, ShowPlan, SimEvent } from '../types.ts';
import type { WorkerIn, WorkerOutFrame, WorkerReady } from '../sim.worker.ts';
import { clearNode, el, fmt, toast } from './dom.ts';

export class LivePage {
  private root: HTMLElement;
  private renderer: FireworksRenderer | null = null;
  private worker: Worker | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private raf = 0;
  private running = false;
  private startWall = 0;
  private simTime = 0;
  private duration = 0;
  /** 推演时钟起点（负的预燃时刻） */
  private clockStart = 0;
  /** 已播放的墙钟秒数（含预燃段） */
  private elapsed = 0;
  private events: SimEvent[] = [];
  private plan: ShowPlan | null = null;
  private designs = new Map<string, ShellDesign>();
  private particleView: Float32Array = new Float32Array(MAX_PARTICLES * STRIDE);
  private particleCount = 0;
  private hud: { time: HTMLElement; shots: HTMLElement; dud: HTMLElement; low: HTMLElement; wind: HTMLElement } | null = null;
  private playBtn: HTMLButtonElement | null = null;
  private finished = false;
  private firedBursts = new Set<string>();
  private firedLaunches = new Set<string>();

  constructor(root: HTMLElement) {
    this.root = root;
  }

  mount(): void {
    this.render();
  }

  unmount(): void {
    this.stop();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    cancelAnimationFrame(this.raf);
    audio.stopMusic();
  }

  private render(): void {
    clearNode(this.root);
    const page = el('div', { class: 'page' });
    const stage = el('div', { class: 'live-stage' });
    this.canvas = el('canvas') as HTMLCanvasElement;
    stage.append(this.canvas);

    // HUD
    const track = store.shows[0] ? getTrack(store.shows[0].trackId) : null;
    const hud = el('div', { class: 'hud' });
    const timeV = el('span', { class: 'v' }, '0.0 s');
    const shotsV = el('span', { class: 'v' }, '0');
    const dudV = el('span', { class: 'v', style: 'color:var(--bad)' }, '0');
    const lowV = el('span', { class: 'v', style: 'color:var(--warn)' }, '0');
    const windV = el('span', { class: 'v' }, '—');
    hud.append(
      el('div', { class: 'row' }, el('span', {}, '推演时间'), timeV),
      el('div', { class: 'row' }, el('span', {}, '已开花'), shotsV),
      el('div', { class: 'row' }, el('span', {}, '哑弹'), dudV),
      el('div', { class: 'row' }, el('span', {}, '低空开花'), lowV),
      el('div', { class: 'row' }, el('span', {}, '高空风'), windV),
      el('div', { class: 'muted', style: 'margin-top:6px' }, `红线为安全线 ${SAFETY_LINE}m`),
    );
    stage.append(hud);
    this.hud = { time: timeV, shots: shotsV, dud: dudV, low: lowV, wind: windV };

    // 选场次
    const sel = el('select') as HTMLSelectElement;
    sel.style.width = 'auto';
    for (const s of store.shows) {
      const o = el('option', { value: s.id }, `${s.name}（${s.shots.length} 发）`);
      sel.append(o);
    }
    const dock = el('div', { class: 'controls-dock' });
    this.playBtn = el('button', { class: 'btn primary' }, '▶ 开始燃放') as HTMLButtonElement;
    const resetBtn = el('button', { class: 'btn' }, '⟲ 重置') as HTMLButtonElement;
    const reportBtn = el('button', { class: 'btn' }, '前往结算') as HTMLButtonElement;
    const muteBtn = el('button', { class: 'btn' }, audio.muted ? '🔇 已静音' : '🔊 声音') as HTMLButtonElement;
    dock.append(sel, this.playBtn, resetBtn, reportBtn, muteBtn);
    stage.append(dock);

    this.playBtn.addEventListener('click', () => (this.running ? this.pause() : this.play()));
    resetBtn.addEventListener('click', () => this.reset(sel.value));
    reportBtn.addEventListener('click', () => {
      document.querySelector<HTMLElement>('.tab[data-page="report"]')?.click();
    });
    muteBtn.addEventListener('click', () => {
      audio.setMuted(!audio.muted);
      muteBtn.textContent = audio.muted ? '🔇 已静音' : '🔊 声音';
    });
    sel.addEventListener('change', () => this.reset(sel.value));

    page.append(stage);
    this.root.append(page);

    requestAnimationFrame(() => {
      try {
        this.renderer = new FireworksRenderer(this.canvas!);
      } catch (e) {
        toast((e as Error).message, 'error');
      }
      this.reset(sel.value);
    });
    if (track) void 0;
  }

  private reset(showId: string): void {
    this.stop();
    const plan = store.shows.find((s) => s.id === showId) ?? store.shows[0];
    if (!plan) {
      toast('还没有保存任何编排，先去编排页', 'error');
      return;
    }
    this.plan = structuredClone(plan);
    this.designs = new Map(store.shells.map((s) => [s.id, s]));
    this.events = [];
    this.simTime = 0;
    this.elapsed = 0;
    this.clockStart = 0;
    this.finished = false;
    this.firedBursts.clear();
    this.firedLaunches.clear();
    if (this.worker) this.worker.terminate();
    this.worker = new Worker(new URL('../sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerReady | WorkerOutFrame>) => this.onWorkerMsg(ev.data);
    const msg: WorkerIn = {
      type: 'init',
      plan: this.plan,
      designs: [...this.designs.values()],
      seed: 20260217,
    };
    this.worker.postMessage(msg);
    this.hud!.wind.textContent = `${this.plan.wind.speed.toFixed(1)} m/s ${Math.round((this.plan.wind.dir * 180) / Math.PI)}°`;
    this.playBtn!.textContent = '▶ 开始燃放';
    this.renderer?.clear();
    this.loop();
  }

  private onWorkerMsg(msg: WorkerReady | WorkerOutFrame): void {
    if (msg.type === 'ready') {
      this.duration = msg.duration;
      this.clockStart = msg.clockStart;
      this.renderer?.setPalette(msg.palette);
      return;
    }
    this.particleView = new Float32Array(msg.buffer);
    this.particleCount = msg.particleCount;
    this.simTime = msg.time;
    for (const ev of msg.events) this.handleEvent(ev);
    if (msg.finished && !this.finished) {
      this.finished = true;
      this.running = false;
      this.playBtn!.textContent = '✓ 燃放结束（可结算）';
      audio.stopMusic();
      toast('整场燃放结束，去安全结算页查看收入', 'success', 5000);
    }
  }

  private handleEvent(ev: SimEvent): void {
    this.events.push(ev);
    const design = this.plan && this.designs.get(this.plan.shots.find((s) => s.id === ev.shotId)?.shellId ?? '');
    switch (ev.type) {
      case 'launch':
        if (!this.firedLaunches.has(ev.shotId)) {
          this.firedLaunches.add(ev.shotId);
          audio.playLaunch();
        }
        break;
      case 'burst':
      case 'lowBurst':
        if (!this.firedBursts.has(ev.shotId)) {
          this.firedBursts.add(ev.shotId);
          audio.playBurst(design?.caliber ?? 4);
        }
        break;
      case 'dud':
        audio.playDud();
        break;
      default:
        break;
    }
    this.updateHud();
  }

  private updateHud(): void {
    if (!this.hud) return;
    // HUD 显示音乐时间轴：t<0 的预燃段单独标注
    const label = this.simTime < 0 ? `预燃 ${this.simTime.toFixed(1)} s` : `${this.simTime.toFixed(1)} / ${this.duration.toFixed(0)} s`;
    this.hud.time.textContent = label;
    this.hud.shots.textContent = String(this.events.filter((e) => e.type === 'burst' || e.type === 'lowBurst').length);
    this.hud.dud.textContent = String(this.events.filter((e) => e.type === 'dud').length);
    this.hud.low.textContent = String(this.events.filter((e) => e.type === 'lowBurst').length);
  }

  private play(): void {
    if (!this.worker || !this.plan) return;
    void audio.resume();
    if (!this.running && this.elapsed === 0) {
      // 音乐在预燃段结束（推演时钟走到 0）时才响起
      audio.startMusic(this.plan.trackId, -this.clockStart);
      this.startWall = performance.now();
    } else {
      // 继续播放：保留已走的 elapsed
      this.startWall = performance.now() - this.elapsed * 1000;
      if (this.simTime < 0) audio.startMusic(this.plan.trackId, -this.simTime);
    }
    this.running = true;
    this.playBtn!.textContent = '⏸ 暂停';
  }

  private pause(): void {
    this.running = false;
    this.playBtn!.textContent = '▶ 继续';
    audio.stopMusic();
  }

  private stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.running && this.worker && this.plan) {
      this.elapsed = (performance.now() - this.startWall) / 1000;
      // 墙钟 elapsed 映射到推演时钟：clockStart 通常为负
      const target = Math.min(this.clockStart + this.elapsed, this.duration + 2);
      const msg: WorkerIn = { type: 'tick', targetTime: target };
      this.worker.postMessage(msg);
    }
    if (this.renderer) this.renderer.render(this.particleView, this.particleCount);
    this.updateHud();
  };

  get collectedEvents(): SimEvent[] {
    return this.events;
  }

  get currentPlan(): ShowPlan | null {
    return this.plan;
  }
}
