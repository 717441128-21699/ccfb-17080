// 礼花弹剖面图编辑器（Canvas 2D）：放珠、拖环、擦除、移动
import { CALIBERS, recipeById } from '../game/data';
import type { CaliberId, EffectBead, ShellDesign } from '../types';

export type EditTool = 'place' | 'ring' | 'move' | 'erase';

export interface EditorCallbacks {
  onChange: (beads: EffectBead[]) => void;
  getTool: () => EditTool;
  getRecipeId: () => string;
  getBeadSize: () => number;
}

const TWO_PI = Math.PI * 2;

export class SectionEditor {
  private ctx: CanvasRenderingContext2D;
  private dragMode: 'none' | 'ring' | 'move' | 'erase' = 'none';
  private ringStart: { r: number; theta: number } | null = null;
  private movingId: number | null = null;
  private nextId = 1;
  private hover: { r: number; theta: number } | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private getDesign: () => ShellDesign,
    private cb: EditorCallbacks,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.ctx = ctx;
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
  }

  private get spec() {
    return CALIBERS[this.getDesign().caliber];
  }

  /** 画布像素 ↔ 弹体毫米坐标（圆心在画布中心） */
  private get scale(): number {
    const spec = this.spec;
    return (Math.min(this.canvas.clientWidth, this.canvas.clientHeight) * 0.42) / (spec.shellDiameter / 2);
  }

  private toPolar(ev: PointerEvent): { r: number; theta: number; x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const px = ev.clientX - rect.left - rect.width / 2;
    const py = -(ev.clientY - rect.top - rect.height / 2); // y 翻转
    return { x: px, y: py, r: Math.hypot(px, py) / this.scale, theta: Math.atan2(py, px) };
  }

  private findBeadAt(r: number, theta: number): EffectBead | null {
    const beads = this.getDesign().beads;
    let best: EffectBead | null = null;
    let bestD = Infinity;
    for (const b of beads) {
      const dx = b.r * Math.cos(b.theta) - r * Math.cos(theta);
      const dy = b.r * Math.sin(b.theta) - r * Math.sin(theta);
      const d = Math.hypot(dx, dy);
      if (d < b.size + 3 && d < bestD) {
        best = b;
        bestD = d;
      }
    }
    return best;
  }

  private onDown = (ev: PointerEvent): void => {
    const p = this.toPolar(ev);
    const design = this.getDesign();
    const tool = this.cb.getTool();
    const cavity = this.spec.cavityRadius;

    if (tool === 'place') {
      if (p.r > cavity) return;
      const bead: EffectBead = {
        id: this.nextId++,
        r: p.r,
        theta: p.theta,
        size: this.cb.getBeadSize(),
        recipeId: this.cb.getRecipeId(),
      };
      this.nextId = Math.max(this.nextId, ...design.beads.map((b) => b.id), 0) + 1;
      bead.id = this.nextId - 1;
      this.cb.onChange([...design.beads, bead].slice(-this.spec.maxBeads));
    } else if (tool === 'ring') {
      if (p.r > cavity) return;
      this.dragMode = 'ring';
      this.ringStart = p;
    } else if (tool === 'move') {
      const target = this.findBeadAt(p.r, p.theta);
      if (target) {
        this.dragMode = 'move';
        this.movingId = target.id;
      }
    } else if (tool === 'erase') {
      this.dragMode = 'erase';
      this.eraseAt(p.r, p.theta);
    }
  };

  private onMove = (ev: PointerEvent): void => {
    const p = this.toPolar(ev);
    this.hover = p;
    if (this.dragMode === 'erase') {
      this.eraseAt(p.r, p.theta);
    } else if (this.dragMode === 'move' && this.movingId !== null) {
      const design = this.getDesign();
      const r = Math.min(p.r, this.spec.cavityRadius);
      this.cb.onChange(design.beads.map((b) => (b.id === this.movingId ? { ...b, r, theta: p.theta } : b)));
    }
  };

  private onUp = (): void => {
    if (this.dragMode === 'ring' && this.ringStart) {
      const design = this.getDesign();
      const r = this.ringStart.r;
      const existing = design.beads.length;
      const room = this.spec.maxBeads - existing;
      // 环上珠子数按周长/珠径估算，最少 8 颗
      const n = Math.max(8, Math.min(room, Math.floor((TWO_PI * r) / (this.cb.getBeadSize() * 2.2))));
      const added: EffectBead[] = [];
      const startId = Math.max(this.nextId, ...design.beads.map((b) => b.id + 1), 1);
      for (let i = 0; i < n; i++) {
        added.push({
          id: startId + i,
          r,
          theta: (i / n) * TWO_PI + this.ringStart.theta,
          size: this.cb.getBeadSize(),
          recipeId: this.cb.getRecipeId(),
        });
      }
      this.nextId = startId + n;
      this.cb.onChange([...design.beads, ...added].slice(0, this.spec.maxBeads));
    }
    this.dragMode = 'none';
    this.ringStart = null;
    this.movingId = null;
  };

  private eraseAt(r: number, theta: number): void {
    const design = this.getDesign();
    const target = this.findBeadAt(r, theta);
    if (target) this.cb.onChange(design.beads.filter((b) => b.id !== target.id));
  }

  // ---------- 绘制 ----------

  render(): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const spec = this.spec;
    const design = this.getDesign();
    const s = this.scale;

    // 弹壳外壁
    ctx.beginPath();
    ctx.arc(cx, cy, (spec.shellDiameter / 2) * s, 0, TWO_PI);
    ctx.fillStyle = '#1b2340';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#5b6ba3';
    ctx.stroke();

    // 装珠腔边界
    ctx.beginPath();
    ctx.arc(cx, cy, spec.cavityRadius * s, 0, TWO_PI);
    ctx.fillStyle = '#10162b';
    ctx.fill();
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#3a4a7a';
    ctx.stroke();
    ctx.setLineDash([]);

    // 中心开爆药
    const burstR = Math.max(6, spec.cavityRadius * 0.16);
    const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, burstR * s);
    grad.addColorStop(0, '#ffd9a0');
    grad.addColorStop(0.6, '#c2410c');
    grad.addColorStop(1, '#5b2208');
    ctx.beginPath();
    ctx.arc(cx, cy, burstR * s, 0, TWO_PI);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 参考环
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    for (const f of [0.33, 0.55, 0.78]) {
      ctx.beginPath();
      ctx.arc(cx, cy, spec.cavityRadius * f * s, 0, TWO_PI);
      ctx.stroke();
    }

    // 十字方位线
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.beginPath();
    ctx.moveTo(cx - spec.cavityRadius * s, cy);
    ctx.lineTo(cx + spec.cavityRadius * s, cy);
    ctx.moveTo(cx, cy - spec.cavityRadius * s);
    ctx.lineTo(cx, cy + spec.cavityRadius * s);
    ctx.stroke();

    // 珠子
    for (const bead of design.beads) {
      const bx = cx + bead.r * Math.cos(bead.theta) * s;
      const by = cy - bead.r * Math.sin(bead.theta) * s;
      const recipe = recipeById(bead.recipeId);
      const [r, g, b] = recipe.color;
      const radiusPx = Math.max(2.5, bead.size * s * 0.9);
      const bg = ctx.createRadialGradient(bx - radiusPx * 0.3, by - radiusPx * 0.3, radiusPx * 0.1, bx, by, radiusPx);
      bg.addColorStop(0, `rgba(255,255,255,0.85)`);
      bg.addColorStop(0.35, `rgb(${r * 255 | 0},${g * 255 | 0},${b * 255 | 0})`);
      bg.addColorStop(1, `rgb(${r * 120 | 0},${g * 120 | 0},${b * 120 | 0})`);
      ctx.beginPath();
      ctx.arc(bx, by, radiusPx, 0, TWO_PI);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // 拖环预览
    if (this.dragMode === 'ring' && this.ringStart) {
      ctx.beginPath();
      ctx.arc(cx, cy, this.ringStart.r * s, 0, TWO_PI);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255,179,71,0.8)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 悬停提示（放置模式下显示落点）
    if (this.hover && this.cb.getTool() === 'place' && this.hover.r <= spec.cavityRadius) {
      const hx = cx + this.hover.r * Math.cos(this.hover.theta) * s;
      const hy = cy - this.hover.r * Math.sin(this.hover.theta) * s;
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(2.5, this.cb.getBeadSize() * s * 0.9), 0, TWO_PI);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 容量提示
    ctx.fillStyle = design.beads.length >= spec.maxBeads ? '#f87171' : '#9aa5c4';
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`效果珠 ${design.beads.length}/${spec.maxBeads}`, w - 12, h - 12);
  }

  clearBeads(): void {
    this.cb.onChange([]);
  }
}

/** 新建弹种时的工厂 */
export function emptyDesign(id: string, name: string, caliber: CaliberId): ShellDesign {
  const spec = CALIBERS[caliber];
  return {
    id,
    name,
    caliber,
    liftCharge: Math.round((spec.liftRange[0] + spec.liftRange[1]) / 2),
    burstCharge: Math.round((spec.burstRange[0] + spec.burstRange[1]) / 2),
    beads: [],
  };
}
