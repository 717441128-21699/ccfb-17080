// 礼花弹设计页：弹种列表 + 剖面编辑器 + 药方工具 + 物理预测
// 架构：DOM 只搭建一次，store 变化时做定向刷新，避免拖动滑块/珠子时重建节点
import { CALIBERS, CALIBER_ORDER, RECIPES, recipeById } from '../game/data';
import { getTiming } from '../game/scheduling';
import { dudProbability } from '../game/physics';
import { store } from '../game/store';
import type { CaliberId, EffectBead, ShellDesign } from '../types';
import type { GamePage } from './GamePage';
import { SectionEditor, emptyDesign, type EditTool } from './SectionEditor';
import { BloomPreview } from './BloomPreview';
import { h, toast, clearChildren } from './dom';

export class DesignPage implements GamePage {
  readonly el: HTMLElement;
  private editor!: SectionEditor;
  private preview!: BloomPreview;
  private tool: EditTool = 'place';
  private recipeId = RECIPES[0].id;
  private beadSize = 6;
  private raf = 0;

  private listWrap!: HTMLElement;
  private nameInput!: HTMLInputElement;
  private caliberBadge!: HTMLElement;
  private toolWrap!: HTMLElement;
  private recipeWrap!: HTMLElement;
  private beadSizeVal!: HTMLElement;
  private chargeWrap!: HTMLElement;
  private predictWrap!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private canvasWrap!: HTMLElement;
  private newCaliberSel!: HTMLSelectElement;
  private renderedCaliber: CaliberId | null = null;

  private mounted = false;

  constructor() {
    this.el = h('div', { class: 'page' });
    this.build();
    store.subscribe(() => this.refresh());
    this.refresh();
  }

  mount(): void {
    if (this.mounted) {
      // 从隐藏恢复：刷新一次数据即可，渲染循环不受 display 影响
      this.refresh();
      return;
    }
    this.mounted = true;
    requestAnimationFrame(() => {
      this.editor = new SectionEditor(this.canvas, () => this.design, {
        onChange: (beads) => this.patch({ beads }),
        getTool: () => this.tool,
        getRecipeId: () => this.recipeId,
        getBeadSize: () => this.beadSize,
      });
      const wind = this.wind;
      this.preview = new BloomPreview(this.design, wind.speed, wind.dir);
      this.canvasWrap.append(this.preview.el);
      const loop = () => {
        if (!this.mounted) return;
        this.editor.render();
        this.preview.render();
        this.raf = requestAnimationFrame(loop);
      };
      loop();
    });
  }

  unmount(): void {
    this.mounted = false;
    cancelAnimationFrame(this.raf);
  }

  private get state() {
    return store.get();
  }

  private get wind() {
    return { speed: this.state.plan.windSpeed, dir: this.state.plan.windDir };
  }

  private get design(): ShellDesign {
    return this.state.designs.find((x) => x.id === this.state.selectedDesignId) ?? this.state.designs[0];
  }

  // ---------- 一次性骨架 ----------

  private build(): void {
    const design = this.design;
    this.beadSize = CALIBERS[design.caliber].defaultBeadSize;

    this.listWrap = h('div', { class: 'scroll-thin', style: 'display:flex;flex-direction:column;gap:6px' });
    const left = h('div', { class: 'panel scroll-thin', style: 'width:240px;flex:none' },
      h('h3', {}, '弹种库'),
      this.listWrap,
      h('div', { style: 'margin-top:12px;display:flex;flex-direction:column;gap:8px' },
        (() => {
          this.newCaliberSel = h('select', {}, ...CALIBER_ORDER.map((c) => h('option', { value: c }, CALIBERS[c].label)));
          return h('div', { class: 'col gap6' }, h('label', { class: 'muted' }, '新弹口径'), this.newCaliberSel,
            h('button', {
              class: 'btn primary',
              onclick: () => this.createDesign(this.newCaliberSel.value as CaliberId),
            }, '＋ 新建礼花弹'));
        })(),
      ),
    );

    this.canvasWrap = h('div', {
      class: 'panel',
      style: 'flex:1;display:flex;flex-direction:column;min-width:0',
    });
    this.nameInput = h('input', {
      style: 'flex:1;font-size:16px;font-weight:700;background:transparent;border:none;color:var(--fg);border-bottom:1px solid var(--line)',
      onchange: (e: Event) => this.patch({ name: (e.target as HTMLInputElement).value }),
    });
    this.caliberBadge = h('span', { class: 'badge' });
    this.canvasWrap.append(
      h('div', { class: 'row' }, this.nameInput, this.caliberBadge),
      (this.canvas = h('canvas', { style: 'flex:1;min-height:380px;cursor:crosshair;touch-action:none' })),
    );

    const right = h('div', { class: 'panel scroll-thin', style: 'width:300px;flex:none' });
    this.toolWrap = h('div', {});
    this.recipeWrap = h('div', { class: 'col gap6' });
    this.chargeWrap = h('div', {});
    this.predictWrap = h('div', {});
    this.beadSizeVal = h('span', { class: 'val' });
    right.append(
      h('h3', {}, '编辑工具'),
      this.toolWrap,
      h('h3', {}, '效果珠药方'),
      this.recipeWrap,
      h('div', { class: 'row' },
        h('label', {}, '珠径 mm'),
        h('input', {
          type: 'range', min: 3, max: 14, step: 1, value: String(this.beadSize),
          oninput: (e: Event) => {
            this.beadSize = Number((e.target as HTMLInputElement).value);
            this.beadSizeVal.textContent = String(this.beadSize);
          },
        }),
        this.beadSizeVal,
      ),
      h('div', { class: 'flex gap6' },
        h('button', { class: 'btn', onclick: () => this.fillRing() }, '补一整圈'),
        h('button', { class: 'btn danger', onclick: () => this.editor?.clearBeads() }, '清空珠子'),
      ),
      h('h3', {}, '装药参数'),
      this.chargeWrap,
      h('h3', {}, '物理预测'),
      this.predictWrap,
    );

    this.el.append(left, this.canvasWrap, right);
  }

  // ---------- 定向刷新 ----------

  private refresh(): void {
    this.refreshList();
    const design = this.design;
    if (document.activeElement !== this.nameInput) this.nameInput.value = design.name;
    this.caliberBadge.textContent = CALIBERS[design.caliber].label;
    if (this.renderedCaliber !== design.caliber) {
      this.renderedCaliber = design.caliber;
      this.beadSize = CALIBERS[design.caliber].defaultBeadSize;
      this.beadSizeVal.textContent = String(this.beadSize);
      this.rebuildChargeControls();
    }
    this.refreshTools();
    this.refreshRecipes();
    this.refreshPrediction();
    this.preview?.update(design, this.wind.speed, this.wind.dir);
  }

  private refreshList(): void {
    const design = this.design;
    clearChildren(this.listWrap);
    this.listWrap.append(
      ...this.state.designs.map((d) =>
        h('div', {
          class: `shell-item ${d.id === design.id ? 'active' : ''}`,
          onclick: () => store.update((s) => { s.selectedDesignId = d.id; }),
        },
          h('div', {},
            h('div', {}, d.name),
            h('div', { class: 'meta' }, `${CALIBERS[d.caliber].label} · ${d.beads.length} 珠`),
          ),
          h('button', {
            class: 'btn danger', style: 'padding:3px 8px;font-size:11px',
            onclick: (e: Event) => {
              e.stopPropagation();
              this.deleteDesign(d.id);
            },
          }, '删'),
        ),
      ),
    );
  }

  private refreshTools(): void {
    const tools: [EditTool, string][] = [
      ['place', '放珠'], ['ring', '拖环'], ['move', '移动'], ['erase', '擦除'],
    ];
    clearChildren(this.toolWrap);
    this.toolWrap.append(
      h('div', { class: 'flex gap6', style: 'flex-wrap:wrap' },
        ...tools.map(([t, label]) =>
          h('button', {
            class: `btn ${this.tool === t ? 'primary' : ''}`,
            onclick: () => { this.tool = t; this.refreshTools(); },
          }, label),
        ),
      ),
    );
  }

  private refreshRecipes(): void {
    clearChildren(this.recipeWrap);
    this.recipeWrap.append(
      ...RECIPES.map((r) => {
        const [cr, cg, cb] = r.color;
        const chip = h('div', {
          class: `chip ${this.recipeId === r.id ? 'active' : ''}`,
          style: 'width:100%;justify-content:flex-start',
          onclick: () => { this.recipeId = r.id; this.refreshRecipes(); },
        },
          h('span', { class: 'swatch', style: `background:rgb(${cr * 255 | 0},${cg * 255 | 0},${cb * 255 | 0})` }),
          h('span', { style: 'flex:1' }, r.name),
          h('span', { class: 'muted' }, `${r.burnTime}s`),
        );
        chip.title = r.desc;
        return chip;
      }),
    );
  }

  private rebuildChargeControls(): void {
    const design = this.design;
    const spec = CALIBERS[design.caliber];
    const slider = (
      label: string, value: number, range: [number, number], unit: string,
      key: 'liftCharge' | 'burstCharge',
    ) => h('div', { class: 'row' },
      h('label', {}, label),
      h('input', {
        type: 'range', min: range[0], max: range[1], step: 1, value: String(value),
        oninput: (e: Event) => this.patch({ [key]: Number((e.target as HTMLInputElement).value) } as Partial<ShellDesign>),
      }),
      h('span', { class: 'val' }, `${value}${unit}`),
    );
    clearChildren(this.chargeWrap);
    this.chargeWrap.append(
      slider('发射药', design.liftCharge, spec.liftRange, 'g', 'liftCharge'),
      slider('开爆药', design.burstCharge, spec.burstRange, 'g', 'burstCharge'),
      h('div', { class: 'hint' },
        '发射药决定升空高度，多了飞过顶点才开花、少了低空砸场；开爆药决定花径大小。',
      ),
    );
  }

  private refreshPrediction(): void {
    const design = this.design;
    const timing = getTiming(design, this.wind);
    const dudP = dudProbability(design);
    const cost = this.shellCost(design);
    clearChildren(this.predictWrap);
    this.predictWrap.append(
      h('div', { class: 'stat-grid' },
        this.stat('开花高度', `${timing.burstHeight.toFixed(0)} m`, timing.safe ? 'good' : 'bad'),
        this.stat('升空时间', `${timing.ascentTime.toFixed(2)} s`),
        this.stat('预测花径', `${timing.bloomDiameter.toFixed(1)} m`, 'accent'),
        this.stat('哑弹概率', `${(dudP * 100).toFixed(1)} %`, dudP > 0.025 ? 'warn' : ''),
        this.stat('风偏位移', `${timing.driftX.toFixed(1)} m`),
        this.stat('单弹成本', `${cost} 元`),
      ),
      h('div', {
        class: 'hint',
        style: `margin-top:8px;color:${timing.safe ? 'var(--good)' : 'var(--bad)'}`,
      }, timing.safe
        ? '✓ 高于安全线 60m，可进入编排'
        : '✗ 低于安全线 60m，此弹禁止排入晚会，请加大发射药'),
    );
    // 装药滑块数值跟随（节点不重建，只改文字与值）
    const ranges = this.chargeWrap.querySelectorAll('input[type=range]');
    const vals = this.chargeWrap.querySelectorAll('.val');
    if (ranges.length === 2) {
      (ranges[0] as HTMLInputElement).value = String(design.liftCharge);
      (ranges[1] as HTMLInputElement).value = String(design.burstCharge);
      vals[0].textContent = `${design.liftCharge}g`;
      vals[1].textContent = `${design.burstCharge}g`;
    }
  }

  private stat(k: string, v: string, cls = ''): HTMLElement {
    return h('div', { class: 'stat' },
      h('div', { class: 'k' }, k),
      h('div', { class: `v ${cls}` }, v),
    );
  }

  private shellCost(design: ShellDesign): number {
    let c = CALIBERS[design.caliber].baseCost + design.liftCharge * 0.8 + design.burstCharge * 1.2;
    for (const b of design.beads) c += recipeById(b.recipeId).cost;
    return Math.round(c);
  }

  private patch(p: Partial<ShellDesign>): void {
    store.update((s) => {
      const d = s.designs.find((x) => x.id === s.selectedDesignId);
      if (d) Object.assign(d, p);
    });
  }

  private createDesign(caliber: CaliberId): void {
    const id = `shell-${Date.now().toString(36)}`;
    const d = emptyDesign(id, `新弹 ${this.state.designs.length + 1}`, caliber);
    store.update((s) => {
      s.designs.push(d);
      s.selectedDesignId = id;
    });
    toast('已新建空弹，开始在剖面图摆珠子吧');
  }

  private deleteDesign(id: string): void {
    if (this.state.designs.length <= 1) {
      toast('至少保留一个弹种', 'bad');
      return;
    }
    if (this.state.plan.shots.some((s) => s.designId === id)) {
      toast('该弹已排入晚会，请先在编排页移除', 'bad');
      return;
    }
    store.update((s) => {
      s.designs = s.designs.filter((d) => d.id !== id);
      if (s.selectedDesignId === id) s.selectedDesignId = s.designs[0].id;
    });
    toast('弹种已删除', 'good');
  }

  private fillRing(): void {
    const design = this.design;
    const spec = CALIBERS[design.caliber];
    const r = spec.cavityRadius * 0.7;
    const room = spec.maxBeads - design.beads.length;
    if (room <= 0) {
      toast('装珠腔已满', 'bad');
      return;
    }
    const n = Math.max(8, Math.min(room, Math.floor((Math.PI * 2 * r) / (this.beadSize * 2.2))));
    const startId = Math.max(0, ...design.beads.map((b) => b.id)) + 1;
    const beads: EffectBead[] = Array.from({ length: n }, (_, i) => ({
      id: startId + i,
      r,
      theta: (i / n) * Math.PI * 2,
      size: this.beadSize,
      recipeId: this.recipeId,
    }));
    this.patch({ beads: [...design.beads, ...beads].slice(0, spec.maxBeads) });
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.editor?.dispose();
    this.preview?.dispose();
  }
}
