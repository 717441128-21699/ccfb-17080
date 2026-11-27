// 安全结算页：喝彩分、安全分、成本、收入与逐发明细
import { CALIBERS, trackById } from '../game/data';
import { shellCost } from '../game/scheduling';
import { simResult } from '../game/simResult';
import { store } from '../game/store';
import type { Settlement, ShotSimulation } from '../types';
import type { CompactShot } from '../render/ParticleSystem';
import type { GamePage } from './GamePage';
import { h, clearChildren } from './dom';

export class SettlePage implements GamePage {
  readonly el: HTMLElement;
  private tableWrap!: HTMLElement;

  constructor(
    private getSettlement: () => Settlement | null,
    private getSim: () => ShotSimulation[],
    private getCompact: () => CompactShot[],
  ) {
    this.el = h('div', { class: 'page', style: 'flex-direction:column' });
    this.render();
    store.subscribe(() => {
      if (store.get().page === 'settle') this.render();
    });
  }

  mount(): void {
    this.render();
  }

  unmount(): void {
    // 无需要释放的资源
  }

  private get state() {
    return store.get();
  }

  private render(): void {
    clearChildren(this.el);
    const data = this.getSettlement();
    const track = trackById(this.state.plan.trackId);
    const fresh = simResult.isFresh();

    if (!data) {
      this.el.append(h('div', { class: 'panel' },
        h('h3', {}, '尚无推演结果'),
        h('div', { class: 'hint' }, '请先在「夜空实况」页完成整场推演。'),
        h('button', {
          class: 'btn primary', style: 'margin-top:12px',
          onclick: () => store.update((s) => { s.page = 'live'; }),
        }, '去推演'),
      ));
      return;
    }

    const head = h('div', { class: 'panel' },
      h('div', { class: 'flex gap10', style: 'align-items:baseline;flex-wrap:wrap' },
        h('h3', { style: 'margin:0;font-size:17px' }, `元宵晚会燃放结算 · ${track.name}`),
        h('span', { class: 'muted' }, `${this.state.plan.shots.length} 发 · 风 ${this.state.plan.windSpeed}m/s`),
      ),
    );

    const staleBanner = fresh ? null : h('div', {
      class: 'panel',
      style: 'border-color:var(--warn);background:rgba(251,191,36,0.08)',
    },
      h('div', { style: 'color:var(--warn);font-weight:600' }, '⚠ 编排已修改，以下为上一次推演的旧结果'),
      h('div', { class: 'hint', style: 'margin-top:4px' }, '请到「夜空实况」页重新推演后再结算。'),
      h('button', {
        class: 'btn primary', style: 'margin-top:8px',
        onclick: () => store.update((s) => { s.page = 'live'; }),
      }, '去重新推演'),
    );

    const scoreCards = h('div', { class: 'panel', style: 'flex:none' },
      h('h3', {}, '总分卡'),
      h('div', { class: 'stat-grid', style: 'grid-template-columns:repeat(4,1fr)' },
        this.card('观众喝彩', data.cheerScore, data.cheerScore >= 75 ? 'good' : data.cheerScore >= 50 ? 'warn' : 'bad'),
        this.card('安全评分', data.safetyScore, data.safetyScore >= 90 ? 'good' : data.safetyScore >= 70 ? 'warn' : 'bad'),
        this.card('燃放成本', data.totalCost, 'accent', '元'),
        this.card('晚会收入', data.income, data.income > 0 ? 'good' : 'bad', '元'),
      ),
      h('div', { class: 'flex gap10', style: 'margin-top:12px;flex-wrap:wrap' },
        this.tag(`哑弹 ${data.dudCount} 发`, data.dudCount ? 'bad' : 'good'),
        this.tag(`低空开花 ${data.lowBurstCount} 发`, data.lowBurstCount ? 'bad' : 'good'),
        this.tag(`花团重叠 ${data.overlapCount} 处`, data.overlapCount ? 'warn' : 'good'),
      ),
    );

    const tablePanel = h('div', { class: 'panel scroll-thin', style: 'flex:1;min-height:0' },
      h('h3', {}, '逐发明细'),
      (this.tableWrap = h('div', { style: 'overflow:auto' })),
    );

    this.el.append(head, ...(staleBanner ? [staleBanner] : []), scoreCards, tablePanel);
    this.drawTable();
  }

  private card(k: string, v: number, cls: string, unit = '分'): HTMLElement {
    return h('div', { class: 'stat' },
      h('div', { class: 'k' }, k),
      h('div', { class: `v ${cls}` }, `${v}${unit}`),
    );
  }

  private tag(text: string, cls: 'good' | 'bad' | 'warn'): HTMLElement {
    return h('span', { class: `badge ${cls}` }, text);
  }

  private drawTable(): void {
    const sim = this.getSim();
    const compact = this.getCompact();
    const compactMap = new Map(compact.map((c) => [c.shotId, c]));
    const designMap = new Map(this.state.designs.map((d) => [d.id, d]));
    const shotMap = new Map(this.state.plan.shots.map((s) => [s.id, s]));
    const beatList = trackById(this.state.plan.trackId).beats;

    const rows = sim.map((s) => {
      const shot = shotMap.get(s.shotId);
      const design = shot ? designMap.get(shot.designId) : undefined;
      if (!shot || !design) return null;
      const nearest = beatList.reduce((b, x) => (Math.abs(x - s.burstTime) < Math.abs(b - s.burstTime) ? x : b), beatList[0]);
      const beatErr = Math.abs(s.burstTime - nearest);
      const c = compactMap.get(s.shotId);
      return { s, shot, design, beatErr, cost: c?.cost ?? shellCost(design) };
    }).filter((x): x is NonNullable<typeof x> => x !== null);

    const table = h('table', { class: 'grid' });
    table.append(h('thead', {}, h('tr', {},
      ...['发次', '弹种', '口径', '点火(s)', '开花(s)', '拍点偏差', '高度(m)', '花径(m)', '状态', '成本(元)']
        .map((t) => h('th', {}, t)),
    )));
    const tbody = h('tbody', {});
    for (const r of rows) {
      const status = r.s.dud
        ? h('span', { class: 'badge bad' }, '哑弹')
        : r.s.lowBurst
          ? h('span', { class: 'badge bad' }, '低空')
          : h('span', { class: 'badge good' }, '正常');
      tbody.append(h('tr', {},
        h('td', {}, String(r.shot.id)),
        h('td', {}, r.design.name),
        h('td', {}, CALIBERS[r.design.caliber].label),
        h('td', {}, r.shot.fireTime.toFixed(2)),
        h('td', {}, r.s.burstTime.toFixed(2)),
        h('td', { style: `color:${r.beatErr <= 0.1 ? 'var(--good)' : r.beatErr <= 0.25 ? 'var(--warn)' : 'var(--bad)'}` },
          `${r.beatErr.toFixed(2)}`),
        h('td', { style: `color:${r.s.lowBurst ? 'var(--bad)' : ''}` }, r.s.burstY.toFixed(0)),
        h('td', {}, r.s.bloomDiameter.toFixed(1)),
        h('td', {}, status),
        h('td', {}, String(r.cost)),
      ));
    }
    table.append(tbody);
    clearChildren(this.tableWrap);
    this.tableWrap.append(table);
  }
}
