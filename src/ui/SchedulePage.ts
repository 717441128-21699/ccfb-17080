// 燃放编排页：曲目/风况选择、节拍时间轴、按升空时间倒推点火、保存前安全校验
// DOM 一次搭建，store 变化时定向刷新，保证风速滑块拖动与时间轴交互不中断
import { CALIBERS, recipeById, trackById, TRACKS } from '../game/data';
import { autoSchedule, fireTimeForBeat, getTiming, validatePlan } from '../game/scheduling';
import { store } from '../game/store';
import type { ShellDesign, ShowPlan } from '../types';
import type { GamePage } from './GamePage';
import { h, toast, clearChildren } from './dom';

export class SchedulePage implements GamePage {
  readonly el: HTMLElement;
  private timeline!: HTMLElement;
  private issuesWrap!: HTMLElement;
  private designListWrap!: HTMLElement;
  private infoWrap!: HTMLElement;
  private trackSel!: HTMLSelectElement;
  private windSpeedLbl!: HTMLLabelElement;
  private windDirLbl!: HTMLLabelElement;
  private selectedBeat: number | null = null;

  constructor() {
    this.el = h('div', { class: 'page', style: 'flex-direction:column' });
    this.build();
    store.subscribe(() => this.refresh());
    this.refresh();
  }

  mount(): void {
    this.refresh();
  }

  unmount(): void {
    // 无定时器/GL 资源，无需处理
  }

  private get state() {
    return store.get();
  }

  private get plan(): ShowPlan {
    return this.state.plan;
  }

  private design(id: string): ShellDesign | undefined {
    return this.state.designs.find((d) => d.id === id);
  }

  private build(): void {
    this.trackSel = h('select', {
      style: 'width:230px',
      onchange: (e: Event) => store.update((s) => {
        s.plan.trackId = (e.target as HTMLSelectElement).value;
        s.plan.shots = [];
      }),
    }, ...TRACKS.map((t) => h('option', { value: t.id }, `${t.name}（${t.bpm} BPM）`)));

    this.windSpeedLbl = h('label', { class: 'muted' });
    this.windDirLbl = h('label', { class: 'muted' });

    const bar = h('div', { class: 'panel', style: 'flex:none;display:flex;gap:18px;align-items:center;flex-wrap:wrap' });
    bar.append(
      h('div', { class: 'col gap6' }, h('label', { class: 'muted' }, '晚会曲目'), this.trackSel),
      h('div', { class: 'col gap6' }, this.windSpeedLbl,
        h('input', {
          type: 'range', min: 0, max: 14, step: 0.5, value: String(this.plan.windSpeed), style: 'width:150px',
          oninput: (e: Event) => store.update((s) => { s.plan.windSpeed = Number((e.target as HTMLInputElement).value); }),
        })),
      h('div', { class: 'col gap6' }, this.windDirLbl,
        h('input', {
          type: 'range', min: 0, max: 360, step: 15, value: String(this.plan.windDir * 180 / Math.PI), style: 'width:150px',
          oninput: (e: Event) => store.update((s) => { s.plan.windDir = Number((e.target as HTMLInputElement).value) * Math.PI / 180; }),
        })),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: () => this.autoFill() }, '一键铺排（弹种轮流上拍）'),
      h('button', { class: 'btn danger', onclick: () => store.update((s) => { s.plan.shots = []; }) }, '清空编排'),
      h('button', { class: 'btn primary', onclick: () => this.save() }, '保存并推演'),
    );

    this.infoWrap = h('div', {});
    const info = h('div', { class: 'panel', style: 'flex:none' }, this.infoWrap);

    this.timeline = h('div', { style: 'flex:1;min-height:260px;position:relative;overflow:auto' });
    const timelinePanel = h('div', {
      class: 'panel scroll-thin', style: 'flex:1;min-height:0;display:flex;flex-direction:column',
    },
      h('h3', {}, '节拍时间轴（点节拍选点，再点弹种即按升空时间倒推点火）'),
      this.timeline,
    );

    this.designListWrap = h('div', { class: 'scroll-thin', style: 'display:flex;flex-direction:column;gap:6px' });
    this.issuesWrap = h('div', {});
    const bottom = h('div', { style: 'flex:none;display:flex;gap:12px;height:230px' },
      h('div', { class: 'panel scroll-thin', style: 'width:330px' },
        h('h3', {}, '弹种（点击挂到选中节拍）'),
        this.designListWrap,
      ),
      h('div', { class: 'panel scroll-thin', style: 'flex:1' },
        h('h3', {}, '保存前校验'),
        this.issuesWrap,
      ),
    );

    this.el.append(bar, info, timelinePanel, bottom);
  }

  private refresh(): void {
    const track = trackById(this.plan.trackId);
    if (this.trackSel.value !== this.plan.trackId) this.trackSel.value = this.plan.trackId;
    this.windSpeedLbl.textContent = `高空风速：${this.plan.windSpeed}m/s`;
    this.windDirLbl.textContent = `风向：${Math.round(this.plan.windDir * 180 / Math.PI)}°`;

    clearChildren(this.infoWrap);
    this.infoWrap.append(
      h('div', { class: 'flex gap10', style: 'align-items:baseline;flex-wrap:wrap' },
        h('strong', {}, track.name),
        h('span', { class: 'muted' }, `${track.bpm} BPM · 时长 ${track.duration}s · ${track.beats.length} 个重拍点`),
      ),
      h('div', { class: 'hint', style: 'margin-top:4px' }, track.desc),
    );

    this.drawTimeline();
    this.refreshDesignList();
    this.refreshIssues();
  }

  private refreshDesignList(): void {
    clearChildren(this.designListWrap);
    this.designListWrap.append(
      ...this.state.designs.map((d) => {
        const timing = getTiming(d, { speed: this.plan.windSpeed, dir: this.plan.windDir });
        return h('div', {
          class: 'shell-item',
          onclick: () => this.addShot(d),
        },
          h('div', {},
            h('div', {}, d.name),
            h('div', { class: 'meta' },
              `${CALIBERS[d.caliber].label} · 升空 ${timing.ascentTime.toFixed(2)}s · 花径 ${timing.bloomDiameter.toFixed(0)}m`),
          ),
          h('span', { class: `badge ${timing.safe ? 'good' : 'bad'}` }, timing.safe ? '安全' : '低空'),
        );
      }),
    );
  }

  private drawTimeline(): void {
    const tl = this.timeline;
    clearChildren(tl);
    const track = trackById(this.plan.trackId);
    const rowH = 44;
    const labelW = 64;
    const widthPx = Math.max(tl.clientWidth - 24, track.duration * 26);
    const pxPerSec = widthPx / track.duration;

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', String(widthPx + labelW));
    svg.setAttribute('height', String(rowH * 5 + 30));
    svg.style.display = 'block';

    for (let sec = 0; sec <= track.duration; sec += 5) {
      const x = labelW + sec * pxPerSec;
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', String(x)); line.setAttribute('x2', String(x));
      line.setAttribute('y1', '0'); line.setAttribute('y2', String(rowH * 5 + 18));
      line.setAttribute('stroke', sec % 10 === 0 ? '#3a4a7a' : '#232b48');
      svg.append(line);
      const txt = document.createElementNS(svgNS, 'text');
      txt.setAttribute('x', String(x + 3)); txt.setAttribute('y', '14');
      txt.setAttribute('fill', '#9aa5c4'); txt.setAttribute('font-size', '11');
      txt.textContent = `${sec}s`;
      svg.append(txt);
    }

    for (let tube = 0; tube < 6; tube++) {
      const y = 24 + tube * rowH;
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', String(labelW)); rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(widthPx)); rect.setAttribute('height', String(rowH - 6));
      rect.setAttribute('fill', tube % 2 ? '#141a2e' : '#10162b');
      rect.setAttribute('stroke', '#2a3556');
      svg.append(rect);
      const lbl = document.createElementNS(svgNS, 'text');
      lbl.setAttribute('x', '6'); lbl.setAttribute('y', String(y + rowH / 2 - 2));
      lbl.setAttribute('fill', '#9aa5c4'); lbl.setAttribute('font-size', '11');
      lbl.textContent = `${tube + 1}号筒`;
      svg.append(lbl);
    }

    for (const beat of track.beats) {
      const x = labelW + beat * pxPerSec;
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', String(x)); line.setAttribute('x2', String(x));
      line.setAttribute('y1', '20'); line.setAttribute('y2', String(24 + rowH * 5 - 6));
      line.setAttribute('stroke', this.selectedBeat === beat ? '#ffb347' : 'rgba(255,179,71,0.35)');
      line.setAttribute('stroke-width', this.selectedBeat === beat ? '2' : '1');
      svg.append(line);
      const hit = document.createElementNS(svgNS, 'rect');
      hit.setAttribute('x', String(x - 6)); hit.setAttribute('y', '20');
      hit.setAttribute('width', '12'); hit.setAttribute('height', String(rowH * 5));
      hit.setAttribute('fill', 'transparent');
      hit.style.cursor = 'pointer';
      hit.addEventListener('click', () => {
        this.selectedBeat = this.selectedBeat === beat ? null : beat;
        this.drawTimeline();
      });
      svg.append(hit);
    }

    for (const shot of this.plan.shots) {
      const d = this.design(shot.designId);
      if (!d) continue;
      const timing = getTiming(d, { speed: this.plan.windSpeed, dir: this.plan.windDir });
      const x0 = labelW + shot.fireTime * pxPerSec;
      const x1 = labelW + (shot.fireTime + timing.ascentTime) * pxPerSec;
      const y = 24 + shot.tubeIndex * rowH + 4;

      const asc = document.createElementNS(svgNS, 'line');
      asc.setAttribute('x1', String(x0)); asc.setAttribute('x2', String(x1));
      asc.setAttribute('y1', String(y + 14)); asc.setAttribute('y2', String(y + 14));
      asc.setAttribute('stroke', '#60a5fa'); asc.setAttribute('stroke-width', '2');
      asc.setAttribute('stroke-dasharray', '3 3');
      svg.append(asc);

      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', String(x1)); dot.setAttribute('cy', String(y + 14));
      dot.setAttribute('r', '9');
      dot.setAttribute('fill', timing.safe ? '#f0932b' : '#f87171');
      dot.setAttribute('stroke', '#fff3'); dot.setAttribute('stroke-width', '1');
      const title = document.createElementNS(svgNS, 'title');
      title.textContent = `${d.name}｜点火 ${shot.fireTime.toFixed(2)}s｜开花 ${(shot.fireTime + timing.ascentTime).toFixed(2)}s｜高度 ${timing.burstHeight.toFixed(0)}m`;
      dot.append(title);
      svg.append(dot);

      const maxBurn = d.beads.reduce((m, b) => Math.max(m, recipeById(b.recipeId).burnTime), 1.5);
      const win = document.createElementNS(svgNS, 'rect');
      win.setAttribute('x', String(x1)); win.setAttribute('y', String(y + 8));
      win.setAttribute('width', String(maxBurn * pxPerSec)); win.setAttribute('height', '12');
      win.setAttribute('fill', 'rgba(240,147,43,0.18)');
      svg.append(win);

      const hit = document.createElementNS(svgNS, 'rect');
      hit.setAttribute('x', String(x0 - 4)); hit.setAttribute('y', String(y));
      hit.setAttribute('width', String(Math.max(20, x1 - x0 + 18))); hit.setAttribute('height', String(rowH - 14));
      hit.setAttribute('fill', 'transparent');
      hit.style.cursor = 'pointer';
      hit.addEventListener('click', () => this.removeShot(shot.id));
      svg.append(hit);
    }

    tl.append(svg);
  }

  private addShot(d: ShellDesign): void {
    if (this.selectedBeat === null) {
      toast('请先在时间轴上点选一个节拍点', 'bad');
      return;
    }
    const wind = { speed: this.plan.windSpeed, dir: this.plan.windDir };
    const timing = getTiming(d, wind);
    if (!timing.safe) {
      toast(`「${d.name}」开花高度 ${timing.burstHeight.toFixed(0)}m 低于安全线，不能排入`, 'bad');
      return;
    }
    const fire = fireTimeForBeat(this.selectedBeat, d, wind);
    if (fire === null) {
      toast(`该拍点早于「${d.name}」的最小点火时刻（需先升空 ${timing.ascentTime.toFixed(2)}s）`, 'bad');
      return;
    }
    const nextId = this.plan.shots.reduce((m, s) => Math.max(m, s.id), 0) + 1;
    const tube = this.pickTube(fire);
    store.update((s) => {
      s.plan.shots.push({
        id: nextId, fireTime: fire, designId: d.id,
        tubeIndex: tube, offsetX: (tube % 3 - 1) * 18,
      });
    });
    toast(`已排在 ${this.selectedBeat.toFixed(1)}s 拍，点火时刻倒推为 ${fire.toFixed(2)}s`, 'good');
    this.selectedBeat = null;
  }

  private pickTube(fire: number): number {
    for (let tube = 0; tube < 6; tube++) {
      const busy = this.plan.shots.some((s) => s.tubeIndex === tube && Math.abs(s.fireTime - fire) < 2.5);
      if (!busy) return tube;
    }
    return 0;
  }

  private removeShot(id: number): void {
    store.update((s) => { s.plan.shots = s.plan.shots.filter((x) => x.id !== id); });
  }

  private autoFill(): void {
    const wind = { speed: this.plan.windSpeed, dir: this.plan.windDir };
    const usable = this.state.designs.filter((d) => getTiming(d, wind).safe);
    if (!usable.length) {
      toast('没有满足安全线的弹种', 'bad');
      return;
    }
    const track = trackById(this.plan.trackId);
    const seq: ShellDesign[] = [];
    for (let i = 0; i < track.beats.length; i++) seq.push(usable[i % usable.length]);
    store.update((s) => {
      s.plan.shots = autoSchedule(seq, s.plan.trackId, wind, s.plan.shots);
    });
    toast(`已铺排 ${track.beats.length} 发，点火时刻按各口径升空时间倒推`, 'good');
  }

  private refreshIssues(): void {
    const { ok, issues } = validatePlan(this.plan, this.state.designs);
    clearChildren(this.issuesWrap);
    if (!this.plan.shots.length) {
      this.issuesWrap.append(h('div', { class: 'hint' }, '还没有排任何发次。'));
      return;
    }
    this.issuesWrap.append(
      h('div', { class: 'flex gap6', style: 'margin-bottom:8px;align-items:center' },
        h('span', { class: `badge ${ok ? 'good' : 'bad'}` }, ok ? '通过安全拦截' : '存在禁排项'),
        h('span', { class: 'muted' }, `共 ${this.plan.shots.length} 发`),
      ),
      ...issues.map((iss) => h('div', {
        class: 'hint',
        style: `color:${iss.kind === 'low-burst' ? 'var(--bad)' : iss.kind === 'overlap' ? 'var(--warn)' : 'var(--info)'}`,
      }, `· ${iss.message}`)),
    );
  }

  private save(): void {
    const { ok, issues } = validatePlan(this.plan, this.state.designs);
    if (!this.plan.shots.length) {
      toast('空编排无法保存', 'bad');
      return;
    }
    if (!ok) {
      const low = issues.filter((i) => i.kind === 'low-burst');
      toast(`安全拦截：${low.length} 发低空开花，禁止保存`, 'bad', 3600);
      return;
    }
    store.update((s) => { s.page = 'live'; });
    toast('编排已保存，进入夜空实况推演', 'good');
  }
}
