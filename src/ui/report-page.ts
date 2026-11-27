import { predictShell } from '../core/prediction.ts';
import { scoreShow } from '../core/show.ts';
import { store } from '../core/store.ts';
import { getTrack } from '../core/tracks.ts';
import type { ShowPlan, ShowReport, SimEvent } from '../types.ts';
import { clearNode, el, fmt, toast } from './dom.ts';

export class ReportPage {
  private root: HTMLElement;
  private report: ShowReport | null = null;
  /** 实况页采集到的事件，由 main 注入；没有则用离线推演补一份 */
  private liveEvents: SimEvent[] = [];
  private livePlan: ShowPlan | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  setLiveData(plan: ShowPlan | null, events: SimEvent[]): void {
    this.livePlan = plan;
    this.liveEvents = events;
  }

  mount(): void {
    this.render();
  }

  private render(): void {
    clearNode(this.root);
    const page = el('div', { class: 'page' });

    const sel = el('select') as HTMLSelectElement;
    sel.style.maxWidth = '320px';
    for (const s of store.shows) sel.append(el('option', { value: s.id }, s.name));
    if (this.livePlan) sel.value = this.livePlan.id;
    const runBtn = el('button', { class: 'btn primary small', style: 'width:auto' }, '离线推演并结算');
    const bar = el('div', { class: 'btn-row' }, sel, runBtn);
    page.append(el('div', { class: 'panel' }, el('h2', {}, '选择场次'), bar));

    runBtn.addEventListener('click', () => {
      const plan = store.shows.find((s) => s.id === sel.value);
      if (!plan) return;
      void this.runOffline(plan);
    });

    if (this.livePlan && this.liveEvents.length) {
      this.report = this.buildReport(this.livePlan, this.liveEvents);
    }
    if (this.report) page.append(this.renderReport(this.report));
    else {
      page.append(el('div', { class: 'panel muted' }, '在夜空实况页完整燃放后会自动带事件来结算；也可以选场次点「离线推演并结算」（后台快速跑完整场弹道）。'));
    }
    this.root.append(page);
  }

  /** 离线快速推演：直接在主线程实例化仿真器跑到结束（Worker 之外的备用通道） */
  private async runOffline(plan: ShowPlan): Promise<void> {
    toast('正在推演全场弹道…', 'info');
    const { ShowSimulator } = await import('../core/simulation.ts');
    const designs = [...store.shells];
    const sim = new ShowSimulator(plan, designs, 20260217);
    const events: SimEvent[] = [];
    const step = 0.1;
    while (true) {
      const r = sim.stepTo(sim.time + step);
      events.push(...r.events);
      if (r.finished || sim.time > sim.duration + 5) break;
      if (sim.time > sim.duration + 60) break; // 安全阀
    }
    this.report = this.buildReport(plan, events);
    this.render();
  }

  private buildReport(plan: ShowPlan, events: SimEvent[]): ShowReport {
    const designs = new Map(store.shells.map((s) => [s.id, s]));
    return scoreShow({ plan, designs, events });
  }

  private renderReport(r: ShowReport): HTMLElement {
    const panel = el('div', { class: 'panel' });
    const track = getTrack(r.trackId);
    panel.append(el('h2', {}, `结算报告 · 《${track.name}》`));

    const hero = el('div', { class: 'report-hero' });
    hero.append(
      this.scoreCell('安全分', r.safetyScore, r.safetyScore >= 85 ? 'var(--good)' : r.safetyScore >= 60 ? 'var(--warn)' : 'var(--bad)'),
      this.scoreCell('喝彩分', r.applauseScore, r.applauseScore >= 80 ? 'var(--good)' : r.applauseScore >= 60 ? 'var(--warn)' : 'var(--bad)'),
      this.scoreCell('总收入', r.income, 'var(--accent)', `¥${fmt(r.income)}`),
      this.scoreCell('净利润', r.profit, r.profit >= 0 ? 'var(--good)' : 'var(--bad)', `¥${fmt(r.profit)}`),
    );
    panel.append(hero);

    const grid = el('div', { class: 'pred-grid', style: 'margin-top:14px' });
    const cell = (k: string, v: string, cls = '') => el('div', { class: 'pred-cell' }, el('div', { class: 'k' }, k), el('div', { class: `v ${cls}` }, v));
    grid.append(
      cell('总弹次', String(r.totalShots)),
      cell('哑弹', String(r.dudCount), r.dudCount ? 'bad' : 'good'),
      cell('低空开花', String(r.lowBurstCount), r.lowBurstCount ? 'warn' : 'good'),
      cell('火星落地', String(r.groundHitCount), r.groundHitCount ? 'warn' : 'good'),
      cell('平均同步误差', `${r.avgSyncError.toFixed(3)} s`, r.avgSyncError <= 0.1 ? 'good' : 'bad'),
      cell('最大同步误差', `${r.maxSyncError.toFixed(3)} s`, r.maxSyncError <= 0.1 ? 'good' : 'warn'),
      cell('平均直径偏差', `${(r.avgDiameterError * 100).toFixed(1)} %`, r.avgDiameterError <= 0.1 ? 'good' : 'warn'),
      cell('糊片次数', String(r.overlapCount), r.overlapCount ? 'warn' : 'good'),
      cell('物料成本', `¥${fmt(r.cost)}`),
    );
    panel.append(grid);

    // 事件流水
    panel.append(el('h3', {}, '险情事件流水'));
    const danger = r.events.filter((e) => e.type !== 'launch' && e.type !== 'burst' && e.type !== 'bloomGone');
    if (!danger.length) {
      panel.append(el('div', { class: 'muted' }, '无险情，全场安全。'));
    } else {
      const table = el('table', { class: 'data' });
      table.append(el('thead', {}, el('tr', {}, el('th', {}, '时间 s'), el('th', {}, '类型'), el('th', {}, '筒位'), el('th', {}, '高度 m'))));
      const tbody = el('tbody');
      for (const e of danger.slice(0, 60)) {
        tbody.append(el('tr', {},
          el('td', {}, e.t.toFixed(2)),
          el('td', { style: e.type === 'dud' ? 'color:var(--bad)' : 'color:var(--warn)' }, this.eventLabel(e.type)),
          el('td', {}, String(e.mortar + 1)),
          el('td', {}, e.alt !== undefined ? e.alt.toFixed(1) : '—'),
        ));
      }
      table.append(tbody);
      panel.append(table);
    }

    // 收款
    const collect = el('button', { class: 'btn primary', style: 'margin-top:14px' }, '确认收款并入厂库账');
    collect.addEventListener('click', () => {
      store.applyRevenue(r.profit);
      collect.disabled = true;
      collect.textContent = '已入账';
      toast(`净利润 ¥${fmt(r.profit)} 已入厂库资金`, 'success');
    });
    panel.append(collect);

    // 直径偏差明细（验证预测 vs 实测 ≤10%）
    panel.append(el('h3', {}, '开花直径：设计预测 vs 实况实测'));
    const t2 = el('table', { class: 'data' });
    t2.append(el('thead', {}, el('tr', {}, el('th', {}, '弹型'), el('th', {}, '预测 m'), el('th', {}, '实测 m'), el('th', {}, '偏差'))));
    const tb2 = el('tbody');
    const plan = this.livePlan ?? store.shows.find((s) => s.id === r.trackId);
    for (const e of r.events.filter((x) => x.type === 'bloomGone')) {
      const shot = plan?.shots.find((s) => s.id === e.shotId);
      const design = shot && store.getShell(shot.shellId);
      if (!design || !e.diameter) continue;
      const predicted = predictShell(design).bloomDiameter;
      const err = Math.abs(e.diameter - predicted) / predicted;
      tb2.append(el('tr', {},
        el('td', {}, design.name),
        el('td', {}, predicted.toFixed(1)),
        el('td', {}, e.diameter.toFixed(1)),
        el('td', { style: err <= 0.1 ? 'color:var(--good)' : 'color:var(--bad)' }, `${(err * 100).toFixed(1)} %`),
      ));
    }
    t2.append(tb2);
    panel.append(t2);
    return panel;
  }

  private scoreCell(label: string, value: number, color: string, text?: string): HTMLElement {
    return el('div', { class: 'pred-cell score-ring' },
      el('div', { class: 'k' }, label),
      el('div', { class: 'num', style: `color:${color}` }, text ?? String(value)),
    );
  }

  private eventLabel(t: string): string {
    return { dud: '哑弹（未出筒）', lowBurst: '低空开花', groundHit: '火星落地', bloomGone: '花谢' }[t] ?? t;
  }
}
