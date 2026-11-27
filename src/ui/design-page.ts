import { CALIBER_TABLE, MIN_SAVE_ALT, SAFETY_LINE } from '../core/constants.ts';
import { COMPOUNDS, getCompound } from '../core/compounds.ts';
import { checkOverlap, designFromPattern, emptyDesign, PATTERNS } from '../core/layout.ts';
import { predictShell, type FullPrediction } from '../core/prediction.ts';
import { burstSpeed, shellCost, shellMassKg } from '../core/physics.ts';
import { store } from '../core/store.ts';
import type { Caliber, ShellDesign, StarDef } from '../types.ts';
import { clearNode, el, fmt, rgbCss, toast } from './dom.ts';

export class DesignPage {
  private root: HTMLElement;
  private design: ShellDesign;
  private prediction: FullPrediction | null = null;
  private selectedCompound = COMPOUNDS[0].id;
  private selectedSize = 8;
  private selectedStarId: string | null = null;
  private mode: 'add' | 'move' | 'delete' = 'add';

  constructor(root: HTMLElement) {
    this.root = root;
    this.design = store.shells[0] ? structuredClone(store.shells[0]) : emptyDesign(3);
    this.design.id = this.design.builtIn ? this.cloneId() : this.design.id;
    this.design.builtIn = false;
  }

  private cloneId(): string {
    return `shell-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  }

  mount(): void {
    this.render();
    this.redrawCanvas();
    this.updatePrediction();
  }

  private render(): void {
    clearNode(this.root);
    const page = el('div', { class: 'page' });
    page.append(
      this.renderShellList(),
      el('div', { class: 'grid-2' }, this.renderEditor(), this.renderRight()),
    );
    this.root.append(page);
  }

  private renderShellList(): HTMLElement {
    const panel = el('div', { class: 'panel' });
    panel.append(el('h2', {}, '弹型库（内置弹可另存为新弹）'));
    const list = el('div', { class: 'shell-list' });
    for (const s of store.shells) {
      const item = el(
        'div',
        { class: 'shell-item' },
        el('div', {}, el('div', {}, s.name), el('div', { class: 'meta' }, `${s.stars.length} 珠 · ¥${fmt(s.cost)}`)),
        el('span', { class: 'tag cal' }, `${s.caliber} 英寸`),
      );
      item.addEventListener('click', () => {
        this.design = structuredClone(s);
        this.design.id = s.builtIn ? this.cloneId() : s.id;
        this.design.builtIn = false;
        this.selectedStarId = null;
        this.render();
        this.redrawCanvas();
        this.updatePrediction();
      });
      list.append(item);
    }
    panel.append(list);

    panel.append(el('h3', {}, '花型模板快速装填'));
    const tplRow = el('div', { class: 'pill-row' });
    for (const tpl of PATTERNS) {
      const pill = el('div', { class: 'pill' }, tpl.name);
      pill.title = tpl.description;
      pill.addEventListener('click', () => {
        const d = designFromPattern(tpl, this.design.caliber);
        d.id = this.cloneId();
        d.liftPct = this.design.liftPct;
        d.burstCharge = this.design.burstCharge;
        d.fuseMode = this.design.fuseMode;
        d.fuseTime = this.design.fuseTime;
        this.design = d;
        this.selectedStarId = null;
        this.render();
        this.redrawCanvas();
        this.updatePrediction();
      });
      tplRow.append(pill);
    }
    panel.append(tplRow);
    return panel;
  }

  private renderEditor(): HTMLElement {
    const panel = el('div', { class: 'panel' });
    panel.append(el('h2', {}, '剖面图 · 摆效果珠'));
    const canvas = el('canvas', { class: 'draw', width: '640', height: '640' }) as HTMLCanvasElement;
    canvas.style.aspectRatio = '1';
    panel.append(canvas);
    requestAnimationFrame(() => {
      this.redrawCanvas();
      this.bindCanvas(canvas);
    });

    const modeRow = el('div', { class: 'btn-row', style: 'margin-top:10px' });
    for (const m of ['add', 'move', 'delete'] as const) {
      const label = m === 'add' ? '＋ 放珠' : m === 'move' ? '↔ 移动' : '✕ 删除';
      const b = el('button', { class: `btn small ${this.mode === m ? 'primary' : ''}` }, label);
      b.addEventListener('click', () => {
        this.mode = m;
        this.render();
        this.redrawCanvas();
      });
      modeRow.append(b);
    }
    panel.append(modeRow);
    panel.append(
      el('p', { class: 'muted', style: 'margin:8px 0 0' }, '在弹壳圆内点击放珠；移动模式下拖动珠子改变角度与半径；点外圈为外圈珠，靠近中心为内圈珠。'),
    );
    return panel;
  }

  private renderRight(): HTMLElement {
    const wrap = el('div', { style: 'display:flex;flex-direction:column;gap:14px;min-height:0' });

    // 参数面板
    const param = el('div', { class: 'panel' });
    param.append(el('h2', {}, '弹壳与装药'));
    const nameInput = el('input', { value: this.design.name }) as HTMLInputElement;
    nameInput.addEventListener('input', () => {
      this.design.name = nameInput.value;
    });
    param.append(el('label', { class: 'field' }, el('span', {}, '弹型名称'), nameInput));

    const calSel = el('select') as HTMLSelectElement;
    for (const c of [3, 4, 6, 8] as Caliber[]) {
      const o = el('option', { value: String(c) }, `${c} 英寸（最多 ${CALIBER_TABLE[c].maxStars} 珠）`);
      if (c === this.design.caliber) o.setAttribute('selected', 'selected');
      calSel.append(o);
    }
    calSel.addEventListener('change', () => {
      const newCal = Number(calSel.value) as Caliber;
      const d = emptyDesign(newCal);
      d.id = this.cloneId();
      d.name = this.design.name;
      d.stars = this.design.stars;
      this.design = d;
      this.selectedStarId = null;
      this.render();
      this.redrawCanvas();
      this.updatePrediction();
    });
    param.append(el('label', { class: 'field' }, el('span', {}, '发射筒口径'), calSel));

    this.appendSlider(param, '发射药量', `${this.design.liftPct}%`, 50, 150, 1, this.design.liftPct, (v) => {
      this.design.liftPct = v;
      this.updatePrediction();
    }, (v) => `${v}%`);
    this.appendSlider(param, '开爆药量', `${this.design.burstCharge} g`, 30, CALIBER_TABLE[this.design.caliber].refBurstCharge * 1.6, 5, this.design.burstCharge, (v) => {
      this.design.burstCharge = v;
      this.updatePrediction();
    }, (v) => `${v} g`);

    const fuseSel = el('select') as HTMLSelectElement;
    for (const [v, label] of [['auto', '顶点自动开花（推荐）'], ['timed', '定时引信']] as const) {
      const o = el('option', { value: v }, label);
      if (this.design.fuseMode === v) o.setAttribute('selected', 'selected');
      fuseSel.append(o);
    }
    fuseSel.addEventListener('change', () => {
      this.design.fuseMode = fuseSel.value as 'auto' | 'timed';
      this.updatePrediction();
      this.render();
    });
    param.append(el('label', { class: 'field' }, el('span', {}, '引信'), fuseSel));
    if (this.design.fuseMode === 'timed') {
      this.appendSlider(param, '引信秒数', `${this.design.fuseTime.toFixed(2)} s`, 0.5, 8, 0.05, this.design.fuseTime, (v) => {
        this.design.fuseTime = v;
        this.updatePrediction();
      }, (v) => `${v.toFixed(2)} s`);
    }

    // 药方选择
    param.append(el('h3', {}, '效果珠药方'));
    const compRow = el('div', { class: 'pill-row' });
    for (const c of COMPOUNDS) {
      const pill = el('div', { class: `pill ${this.selectedCompound === c.id ? 'active' : ''}` });
      pill.append(el('span', { class: 'compound-swatch', style: `color:${rgbCss(c.color)};background:${rgbCss(c.color)}` }), c.name);
      pill.title = c.description;
      pill.addEventListener('click', () => {
        this.selectedCompound = c.id;
        if (this.selectedStarId) {
          const star = this.design.stars.find((s) => s.id === this.selectedStarId);
          if (star) star.compoundId = c.id;
          this.redrawCanvas();
          this.updatePrediction();
        }
        this.render();
      });
      compRow.append(pill);
    }
    param.append(compRow);

    const sizeSel = el('select') as HTMLSelectElement;
    for (const sz of [6, 8, 10]) {
      const o = el('option', { value: String(sz) }, `珠径 ${sz} mm`);
      if (sz === this.selectedSize) o.setAttribute('selected', 'selected');
      sizeSel.append(o);
    }
    sizeSel.addEventListener('change', () => {
      this.selectedSize = Number(sizeSel.value);
      if (this.selectedStarId) {
        const star = this.design.stars.find((s) => s.id === this.selectedStarId);
        if (star) star.size = this.selectedSize;
        this.redrawCanvas();
        this.updatePrediction();
      }
    });
    param.append(el('label', { class: 'field', style: 'margin-top:8px' }, el('span', {}, '新珠尺寸 / 选中珠尺寸'), sizeSel));

    const problems = checkOverlap(this.design.stars, this.design.caliber);
    for (const p of problems) param.append(el('div', { class: 'issue warning' }, p));
    if (this.design.stars.length > CALIBER_TABLE[this.design.caliber].maxStars) {
      param.append(el('div', { class: 'issue error' }, `珠子数超过弹壳容量 ${CALIBER_TABLE[this.design.caliber].maxStars}`));
    }

    wrap.append(param);

    // 预测面板
    wrap.append(this.renderPrediction());

    // 保存
    const saveRow = el('div', { class: 'btn-row' });
    const saveBtn = el('button', { class: 'btn primary' }, '保存到弹型库');
    saveBtn.addEventListener('click', () => {
      if (!this.design.stars.length) return toast('弹壳里一颗珠子都没有，先放珠', 'error');
      if (this.design.stars.length > CALIBER_TABLE[this.design.caliber].maxStars) return toast('珠子数超出弹壳容量', 'error');
      if (checkOverlap(this.design.stars, this.design.caliber).length) return toast('珠子互相挤压或超出弹壳，调整布局', 'error');
      this.design.cost = shellCost(this.design);
      store.saveShell(structuredClone(this.design));
      toast(`已保存「${this.design.name}」，单弹成本 ¥${fmt(this.design.cost)}`, 'success');
    });
    const newBtn = el('button', { class: 'btn' }, '新建空白弹');
    newBtn.addEventListener('click', () => {
      this.design = emptyDesign(this.design.caliber);
      this.design.id = this.cloneId();
      this.selectedStarId = null;
      this.render();
      this.redrawCanvas();
      this.updatePrediction();
    });
    const delBtn = el('button', { class: 'btn danger' }, '删除此弹型');
    delBtn.addEventListener('click', () => {
      if (this.design.builtIn) return toast('内置弹型不可删除', 'error');
      store.deleteShell(this.design.id);
      toast('已删除', 'success');
      this.design = emptyDesign(this.design.caliber);
      this.design.id = this.cloneId();
      this.render();
      this.redrawCanvas();
      this.updatePrediction();
    });
    saveRow.append(saveBtn, newBtn, delBtn);
    wrap.append(el('div', { class: 'panel' }, saveRow));
    return wrap;
  }

  private appendSlider(
    parent: HTMLElement,
    label: string,
    valueText: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onChange: (v: number) => void,
    format: (v: number) => string = (v) => String(v),
  ): void {
    const out = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) }) as HTMLInputElement;
    const valSpan = el('span', {}, valueText);
    out.addEventListener('input', () => {
      const v = Number(out.value);
      valSpan.textContent = format(v);
      onChange(v);
    });
    parent.append(el('label', { class: 'field' }, el('span', {}, label, valSpan), out));
  }

  private renderPrediction(): HTMLElement {
    const panel = el('div', { class: 'panel' });
    panel.append(el('h2', {}, '开爆预测（与实况同一套积分）'));
    const grid = el('div', { class: 'pred-grid', id: 'pred-grid' });
    panel.append(grid);
    const preview = el('canvas', { class: 'draw', width: '640', height: '360' }) as HTMLCanvasElement;
    preview.style.marginTop = '10px';
    panel.append(preview);
    requestAnimationFrame(() => this.drawPreview(preview));
    this._previewCanvas = preview;
    return panel;
  }

  private _previewCanvas: HTMLCanvasElement | null = null;

  private updatePrediction(): void {
    if (!this.design.stars.length) {
      this.prediction = null;
    } else {
      this.prediction = predictShell(this.design);
    }
    const grid = document.getElementById('pred-grid');
    if (grid) {
      clearNode(grid);
      this.fillPrediction(grid);
    }
    if (this._previewCanvas) this.drawPreview(this._previewCanvas);
  }

  private fillPrediction(grid: HTMLElement): void {
    const p = this.prediction;
    const cell = (k: string, v: string, cls = '') =>
      el('div', { class: 'pred-cell' }, el('div', { class: 'k' }, k), el('div', { class: `v ${cls}` }, v));
    if (!p) {
      grid.append(cell('开花高度', '—'), cell('升空时间', '—'), cell('开花直径', '—'), cell('维持时间', '—'));
      return;
    }
    const altCls = p.burstAlt < SAFETY_LINE ? 'bad' : p.burstAlt < MIN_SAVE_ALT ? 'warn' : 'good';
    grid.append(
      cell('开花高度 m', p.burstAlt.toFixed(1), altCls),
      cell('升空时间 s', p.ascentTime.toFixed(2)),
      cell('开花直径 m', p.bloomDiameter.toFixed(1)),
      cell('花型维持 s', p.bloomDuration.toFixed(1)),
      cell('弹体质量 kg', shellMassKg(this.design).toFixed(2)),
      cell('开爆爆速 m/s', burstSpeed(this.design).toFixed(1)),
      cell('珠子数量', String(p.starCount)),
      cell('单弹成本', `¥${fmt(p.cost)}`),
    );
  }

  // ---------- 剖面图绘制 ----------
  private redrawCanvas(): void {
    const canvas = this.root.querySelector('canvas.draw') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const cx = W / 2;
    const cy = H / 2;
    const spec = CALIBER_TABLE[this.design.caliber];
    const R = Math.min(W, H) * 0.42;

    // 弹壳壁
    ctx.strokeStyle = '#5a6aa0';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();
    // 内壁虚线
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = '#39456f';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.94, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // 中心开爆药
    const chargeR = R * Math.min(0.28, 0.12 + this.design.burstCharge / 2000);
    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, chargeR);
    grad.addColorStop(0, '#fff3c4');
    grad.addColorStop(0.5, '#ffb347');
    grad.addColorStop(1, '#7a3b10');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, chargeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fde9b8';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('开爆药', cx, cy + 3);

    // 半径参考圈
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    for (const f of [0.33, 0.66]) {
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.94 * f, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 珠子
    const inner = spec.innerRadius * 1000;
    for (const star of this.design.stars) {
      const px = cx + Math.cos(star.angle) * star.radius * R * 0.94;
      const py = cy + Math.sin(star.angle) * star.radius * R * 0.94;
      const compound = getCompound(star.compoundId);
      const pr = Math.max(5, (star.size / inner) * R * 0.5);
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(compound.color);
      ctx.shadowColor = rgbCss(compound.color);
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;
      if (star.id === this.selectedStarId) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  private bindCanvas(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d')!;
    const toPolar = (ev: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * canvas.width - canvas.width / 2;
      const y = ((ev.clientY - rect.top) / rect.height) * canvas.height - canvas.height / 2;
      const R = Math.min(canvas.width, canvas.height) * 0.42 * 0.94;
      const angle = Math.atan2(y, x);
      const radius = Math.min(1, Math.hypot(x, y) / R);
      return { angle, radius, x, y };
    };
    const hitStar = (ev: MouseEvent): StarDef | null => {
      const { x, y } = toPolar(ev);
      const R = Math.min(canvas.width, canvas.height) * 0.42 * 0.94;
      let best: StarDef | null = null;
      let bestD = 14;
      for (const star of this.design.stars) {
        const sx = Math.cos(star.angle) * star.radius * R;
        const sy = Math.sin(star.angle) * star.radius * R;
        const d = Math.hypot(x - sx, y - sy);
        if (d < bestD) {
          bestD = d;
          best = star;
        }
      }
      return best;
    };

    let dragging: StarDef | null = null;
    canvas.addEventListener('click', (ev) => {
      const hit = hitStar(ev);
      if (this.mode === 'delete') {
        if (hit) {
          this.design.stars = this.design.stars.filter((s) => s.id !== hit.id);
          this.selectedStarId = null;
          this.redrawCanvas();
          this.updatePrediction();
        }
        return;
      }
      if (hit) {
        this.selectedStarId = hit.id;
        this.selectedCompound = hit.compoundId;
        this.selectedSize = hit.size;
        this.render();
        this.redrawCanvas();
        return;
      }
      if (this.mode === 'add') {
        if (this.design.stars.length >= CALIBER_TABLE[this.design.caliber].maxStars) {
          toast('弹壳已装满', 'error');
          return;
        }
        const { angle, radius } = toPolar(ev);
        this.design.stars.push({
          id: `star-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e5)}`,
          compoundId: this.selectedCompound,
          size: this.selectedSize,
          angle,
          radius: Math.max(0.12, radius),
        });
        this.redrawCanvas();
        this.updatePrediction();
      }
    });
    canvas.addEventListener('mousedown', (ev) => {
      if (this.mode === 'move') dragging = hitStar(ev);
    });
    window.addEventListener('mousemove', (ev) => {
      if (!dragging) return;
      const rect = canvas.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * canvas.width - canvas.width / 2;
      const y = ((ev.clientY - rect.top) / rect.height) * canvas.height - canvas.height / 2;
      const R = Math.min(canvas.width, canvas.height) * 0.42 * 0.94;
      dragging.angle = Math.atan2(y, x);
      dragging.radius = Math.max(0.12, Math.min(1, Math.hypot(x, y) / R));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      this.redrawCanvas();
    });
    window.addEventListener('mouseup', () => {
      if (dragging) {
        dragging = null;
        this.updatePrediction();
      }
    });
  }

  // ---------- 预测轨迹预览 ----------
  private drawPreview(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d')!;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!this.prediction) {
      ctx.fillStyle = '#6b76a0';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('放入效果珠后显示开爆轨迹预测', W / 2, H / 2);
      return;
    }
    const p = this.prediction;
    const maxR = Math.max(10, p.bloomDiameter / 2) * 1.15;
    const scale = (Math.min(W, H) * 0.42) / maxR;
    const cx = W / 2;
    const cy = H * 0.62;

    // 包络圆
    ctx.strokeStyle = 'rgba(255,179,71,0.25)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, p.bloomDiameter * 0.5 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const trace of p.traces) {
      const compound = getCompound(trace.compoundId);
      ctx.lineWidth = 1.4;
      for (let i = 1; i < trace.points.length; i++) {
        const a = trace.points[i - 1];
        const b = trace.points[i];
        ctx.strokeStyle = rgbCss(compound.color);
        ctx.globalAlpha = 0.25 + b.life01 * 0.65;
        ctx.beginPath();
        ctx.moveTo(cx + a.x * scale, cy - a.y * scale);
        ctx.lineTo(cx + b.x * scale, cy - b.y * scale);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    // 中心点
    ctx.fillStyle = '#ffd98a';
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#9aa5c8';
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`预测直径 ${p.bloomDiameter.toFixed(1)} m · 维持 ${p.bloomDuration.toFixed(1)} s`, W / 2, H - 14);
  }
}
