// 夜空实况页：WebGL2 粒子回放 Worker 推演结果，含播放控制、实况计分板
import { NightRenderer } from '../render/NightRenderer';
import { ParticleSystem, type CompactShot } from '../render/ParticleSystem';
import { runSimulation } from './simManager';
import { settle } from '../game/scheduling';
import { trackById } from '../game/data';
import { simResult, planSignature } from '../game/simResult';
import { store } from '../game/store';
import type { GamePage } from './GamePage';
import type { Settlement, ShotSimulation } from '../types';
import { h, toast, clearChildren } from './dom';

export class LivePage implements GamePage {
  readonly el: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private renderer: NightRenderer | null = null;
  private particles: ParticleSystem | null = null;
  private compact: CompactShot[] = [];
  private sim: ShotSimulation[] = [];
  private settlement: Settlement | null = null;
  private raf = 0;
  private playing = false;
  private showTime = 0;
  private lastFrame = 0;
  private speed = 1;
  private hud!: HTMLElement;
  private metaWrap!: HTMLElement;
  private timeLabel!: HTMLElement;
  private progress!: HTMLInputElement;
  private playBtn!: HTMLButtonElement;
  private loading = true;
  private duration = 30;
  private mounted = false;
  private simStarted = false;
  private planSignature = '';

  constructor() {
    this.el = h('div', { class: 'page', style: 'flex-direction:column' });
    this.build();
    store.subscribe(() => {
      if (store.get().page === 'live') this.refreshHudStatic();
    });
  }

  private get state() {
    return store.get();
  }

  private build(): void {
    const track = trackById(this.state.plan.trackId);
    this.duration = track.duration;

    const stage = h('div', {
      class: 'panel', style: 'flex:1;min-height:0;padding:8px;position:relative;display:flex',
    });
    this.canvas = h('canvas', { style: 'flex:1;width:100%;border-radius:10px' });
    stage.append(this.canvas);

    this.hud = h('div', {
      style: 'position:absolute;top:16px;left:16px;display:flex;flex-direction:column;gap:6px;pointer-events:none',
    });
    this.metaWrap = h('div', {
      style: 'position:absolute;top:16px;right:16px;text-align:right;pointer-events:none',
    });
    stage.append(this.hud, this.metaWrap);

    const controls = h('div', { class: 'panel', style: 'flex:none;display:flex;align-items:center;gap:14px' });
    this.playBtn = h('button', { class: 'btn primary', onclick: () => this.togglePlay() }, '▶ 播放');
    this.timeLabel = h('span', { class: 'mono muted', style: 'min-width:96px' }, '0.0 / -- s');
    this.progress = h('input', {
      type: 'range', min: 0, max: String(this.duration), step: 0.05, value: '0',
      style: 'flex:1',
      oninput: (e: Event) => {
        this.showTime = Number((e.target as HTMLInputElement).value);
        this.seek(this.showTime);
      },
    });
    const speedSel = h('select', {
      style: 'width:90px',
      onchange: (e: Event) => { this.speed = Number((e.target as HTMLSelectElement).value); },
    }, ...[0.5, 1, 2].map((v) => h('option', { value: String(v), selected: v === 1 }, `${v}×`)));
    controls.append(
      this.playBtn,
      this.timeLabel,
      this.progress,
      speedSel,
      h('button', { class: 'btn', onclick: () => { this.showTime = 0; this.seek(0); } }, '⏮ 回到开头'),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          if (!this.settlement) { toast('推演尚未完成', 'bad'); return; }
          store.update((s) => { s.page = 'settle'; });
        },
      }, '安全结算 →'),
    );

    this.el.append(stage, controls);
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    // 编排发生过变化则作废旧推演，重新跑 Worker
    const sig = planSignature(this.state.plan);
    if (this.simStarted && sig !== this.planSignature) {
      this.simStarted = false;
      this.compact = [];
      this.sim = [];
      this.settlement = null;
      this.loading = true;
      this.showTime = 0;
      this.playing = false;
      this.playBtn.textContent = '▶ 播放';
      this.particles?.reset();
    }
    this.planSignature = sig;
    this.duration = trackById(this.state.plan.trackId).duration;
    this.progress.max = String(this.duration);
    this.refreshMeta();
    requestAnimationFrame(() => {
      if (!this.renderer) {
        this.renderer = new NightRenderer(this.canvas, 24000);
        this.renderer.camera = { halfWidth: 130, bottomY: -10, topY: 200 };
        this.particles = new ParticleSystem(this.renderer);
      }
      this.lastFrame = performance.now();
      const loop = (now: number) => {
        if (!this.mounted) return;
        this.raf = requestAnimationFrame(loop);
        const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
        this.lastFrame = now;
        if (this.playing && !this.loading) {
          this.showTime += dt * this.speed;
          if (this.showTime >= this.duration) {
            this.showTime = this.duration;
            this.playing = false;
            this.playBtn.textContent = '▶ 重播';
          }
          this.progress.value = String(this.showTime);
        }
        this.drawFrame();
      };
      this.raf = requestAnimationFrame(loop);
    });
    if (!this.simStarted) {
      this.simStarted = true;
      void this.startSim();
    }
  }

  unmount(): void {
    this.mounted = false;
    cancelAnimationFrame(this.raf);
  }

  private refreshMeta(): void {
    const track = trackById(this.state.plan.trackId);
    clearChildren(this.metaWrap);
    this.metaWrap.append(
      h('div', { class: 'hint' }, track.name),
      h('div', { class: 'hint' },
        `风 ${this.state.plan.windSpeed.toFixed(1)} m/s · 风向 ${Math.round(this.state.plan.windDir * 180 / Math.PI)}° · 共 ${this.state.plan.shots.length} 发`),
    );
  }

  private refreshHudStatic(): void {
    this.refreshMeta();
  }

  private async startSim(): Promise<void> {
    try {
      const seed = 20260212; // 固定种子：同一编排每次推演结果一致
      const { result, compact } = await runSimulation(this.state.plan, this.state.designs, seed);
      this.sim = result.shots;
      this.compact = compact;
      this.settlement = settle({ plan: this.state.plan, sim: this.sim, designs: this.state.designs });
      simResult.set({
        settlement: this.settlement, sim: this.sim, compact: this.compact,
        signature: this.planSignature,
      });
      this.loading = false;
      toast(`推演完成：${this.sim.length} 发，哑弹 ${this.settlement.dudCount}、低空 ${this.settlement.lowBurstCount}`, 'good');
    } catch (e) {
      this.loading = false;
      toast(`推演失败：${(e as Error).message}`, 'bad', 4000);
    }
  }

  private drawFrame(): void {
    if (!this.renderer || !this.particles) return;
    const r = this.renderer;
    r.clear();
    r.addSafeLine();
    this.drawGround(r);
    if (!this.loading) {
      this.particles.update(this.showTime, this.compact);
    }
    r.flush();
    this.updateHud();
    this.timeLabel.textContent = `${this.showTime.toFixed(1)} / ${this.duration.toFixed(0)} s`;
  }

  private drawGround(r: NightRenderer): void {
    for (let x = -r.camera.halfWidth; x <= r.camera.halfWidth; x += 6) {
      r.add({ x, y: 0, r: 0.9, g: 0.6, b: 0.3, size: 2, alpha: 0.5 });
    }
    for (let t = 0; t < 6; t++) {
      const x = (t % 3 - 1) * 18;
      r.add({ x, y: 1.2, r: 0.5, g: 0.7, b: 1, size: 3.5, alpha: 0.8 });
    }
    for (let i = 0; i < 24; i++) {
      const x = -110 + i * 9.5;
      r.add({ x, y: -2 - (i % 3), r: 1, g: 0.75, b: 0.45, size: 1.6, alpha: 0.4 });
    }
  }

  private updateHud(): void {
    if (!this.sim.length) {
      clearChildren(this.hud);
      this.hud.append(h('div', { class: 'hint' }, this.loading ? 'Worker 弹道推演中…' : '无数据'));
      return;
    }
    const fired = this.sim.filter((s) => s.burstTime <= this.showTime);
    const duds = fired.filter((s) => s.dud).length;
    const low = fired.filter((s) => s.lowBurst && !s.dud).length;
    clearChildren(this.hud);
    this.hud.append(
      this.hudStat('已开花', `${fired.length}/${this.sim.length}`),
      this.hudStat('哑弹', String(duds), duds ? 'var(--bad)' : undefined),
      this.hudStat('低空开花', String(low), low ? 'var(--bad)' : undefined),
      h('div', { class: 'hint' }, '红色虚线为 60m 安全线'),
    );
  }

  private hudStat(k: string, v: string, color?: string): HTMLElement {
    return h('div', {
      style: 'background:rgba(10,14,28,0.72);border:1px solid var(--line);border-radius:8px;padding:5px 12px;font-variant-numeric:tabular-nums',
    },
      h('span', { class: 'muted', style: 'font-size:12px;margin-right:8px' }, k),
      h('strong', { style: color ? `color:${color}` : '' }, v),
    );
  }

  private seek(t: number): void {
    this.showTime = t;
    this.particles?.reset();
  }

  private togglePlay(): void {
    if (this.loading) return;
    this.playing = !this.playing;
    if (this.playing && this.showTime >= this.duration) this.showTime = 0;
    this.playBtn.textContent = this.playing ? '⏸ 暂停' : '▶ 播放';
  }
}
