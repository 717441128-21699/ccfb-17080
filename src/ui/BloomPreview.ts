// 设计页开花预览：WebGL2 小窗，循环推演当前弹种炸开后的花型
import { NightRenderer, type Particle } from '../render/NightRenderer';
import { simulateShot } from '../game/physics';
import type { ShellDesign } from '../types';

const LOOP_TIME = 4.2;

export class BloomPreview {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private renderer: NightRenderer;
  private last = 0;
  private raf = 0;
  private sim: ReturnType<typeof simulateShot> | null = null;
  private design: ShellDesign;
  private windSpeed: number;
  private windDir: number;

  constructor(design: ShellDesign, windSpeed: number, windDir: number) {
    this.design = design;
    this.windSpeed = windSpeed;
    this.windDir = windDir;
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'width:100%;height:210px;border-radius:10px;border:1px solid var(--line)';
    this.el = document.createElement('div');
    this.el.style.marginTop = '10px';
    const title = document.createElement('div');
    title.className = 'hint';
    title.textContent = '开爆花型预览（与整场推演同一积分器）';
    this.el.append(title, this.canvas);
    this.renderer = new NightRenderer(this.canvas, 6000);
    this.renderer.camera = { halfWidth: 45, bottomY: -35, topY: 45 };
    this.rebuild();
    this.loop();
  }

  update(design: ShellDesign, windSpeed: number, windDir: number): void {
    const sig = `${design.id}|${design.burstCharge}|${design.liftCharge}|${design.beads.length}|${windSpeed}|${windDir}`;
    const oldSig = (this as { _sig?: string })._sig;
    if (sig === oldSig) return;
    (this as { _sig?: string })._sig = sig;
    this.design = design;
    this.windSpeed = windSpeed;
    this.windDir = windDir;
    this.rebuild();
  }

  private rebuild(): void {
    if (!this.design.beads.length) {
      this.sim = null;
      return;
    }
    this.sim = simulateShot(
      this.design,
      { wind: { speed: this.windSpeed, dir: this.windDir }, seed: 7, sampleInterval: 0.033 },
      1,
      0,
    );
  }

  private loop = (): void => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000 || 0.016);
    this.last = now;
    const t = (now / 1000) % LOOP_TIME;
    this.draw(t, dt);
    this.raf = requestAnimationFrame(this.loop);
  };

  private draw(t: number, _dt: number): void {
    const r = this.renderer;
    r.clear();
    if (!this.sim || this.sim.dud) {
      if (this.sim?.dud) {
        // 哑弹：只画一个坠落的亮点
        const y = 100 - 0.5 * 9.81 * t * t;
        r.add({ x: 0, y: Math.max(-35, y), r: 0.8, g: 0.5, b: 0.3, size: 3, alpha: 0.6 } as Particle);
      }
      r.flush();
      return;
    }
    // 开爆后 0.3 秒起播
    const localT = t - 0.3;
    if (localT < 0) {
      r.add({ x: 0, y: 38, r: 1, g: 0.8, b: 0.4, size: 3, alpha: 0.9 });
      r.flush();
      return;
    }
    const sim = this.sim;
    sim.tracks.forEach((track, bi) => {
      const info = sim.beadMeta[bi];
      // 找当前时间所在采样段
      let i = 0;
      while (i + 1 < track.length && (i + 1) * 0.033 < localT) i++;
      if (i >= track.length) return;
      const p = track[i];
      if (p.life <= 0 && localT > info.burnTime) return;
      const [cr, cg, cb] = info.color;
      const [er, eg, eb] = info.colorEnd;
      const mix = 1 - p.life;
      const col: [number, number, number] = [
        cr + (er - cr) * mix,
        cg + (eg - cg) * mix,
        cb + (eb - cb) * mix,
      ];
      r.add({
        x: p.x, y: p.y,
        r: col[0], g: col[1], b: col[2],
        size: 3 + 3 * p.life,
        alpha: Math.max(0.2, p.life) * 0.95,
      });
      // 拖尾：回采几个点
      if (info.trail > 0) {
        for (let k = 1; k <= 4; k++) {
          const q = track[Math.max(0, i - k)];
          if (!q || q.life <= 0) continue;
          r.add({
            x: q.x, y: q.y,
            r: col[0], g: col[1], b: col[2],
            size: 2.2 - k * 0.35,
            alpha: info.trail * p.life * (0.35 - k * 0.06),
          });
        }
      }
    });
    r.flush();
  }

  render(): void {
    this.renderer.resize();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    const ext = this.renderer.gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
  }
}
