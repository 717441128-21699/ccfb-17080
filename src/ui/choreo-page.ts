import { MIN_SAVE_ALT, MORTAR_X, SAFETY_LINE } from '../core/constants.ts';
import { predictShell } from '../core/prediction.ts';
import { computeLaunchAt, snapToBeat, validatePlan, type ValidationIssue } from '../core/show.ts';
import { store } from '../core/store.ts';
import { getTrack, timeToBeat, beatToTime } from '../core/tracks.ts';
import type { ShellDesign, Shot, ShowPlan, WindState } from '../types.ts';
import { clearNode, el, fmt, rgbCss, toast } from './dom.ts';
import { getCompound } from '../core/compounds.ts';

export class ChoreoPage {
  private root: HTMLElement;
  private plan: ShowPlan;
  private selectedShellId: string;
  private issues: ValidationIssue[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    this.plan = store.shows[0] ? structuredClone(store.shows[0]) : this.freshPlan();
    this.selectedShellId = store.shells[0]?.id ?? '';
  }

  private freshPlan(): ShowPlan {
    return {
      id: `show-${Date.now().toString(36)}`,
      name: '新场次',
      trackId: 'lantern-opening',
      wind: { dir: 0.3, speed: 2 },
      shots: [],
      budgetCap: 60000,
    };
  }

  private get track() {
    return getTrack(this.plan.trackId);
  }

  private get designs(): Map<string, ShellDesign> {
    return new Map(store.shells.map((s) => [s.id, s]));
  }

  mount(): void {
    this.revalidate();
    this.render();
  }

  private revalidate(): void {
    this.issues = validatePlan(this.plan, this.designs);
  }

  private render(): void {
    clearNode(this.root);
    const page = el('div', { class: 'page' });
    page.append(el('div', { class: 'grid-3' }, this.renderLeft(), this.renderTimeline(), this.renderRight()));
    this.root.append(page);
  }

  private renderLeft(): HTMLElement {
    const panel = el('div', { class: 'panel' });
    panel.append(el('h2', {}, '场次设置'));

    const nameInput = el('input', { value: this.plan.name }) as HTMLInputElement;
    nameInput.addEventListener('input', () => (this.plan.name = nameInput.value));
    panel.append(el('label', { class: 'field' }, el('span', {}, '场次名称'), nameInput));

    const showSel = el('select') as HTMLSelectElement;
    for (const s of store.shows) {
      const o = el('option', { value: s.id }, s.name);
      if (s.id === this.plan.id) o.setAttribute('selected', 'selected');
      showSel.append(o);
    }
    showSel.addEventListener('change', () => {
      const p = store.shows.find((x) => x.id === showSel.value);
      if (p) {
        this.plan = structuredClone(p);
        this.revalidate();
        this.render();
      }
    });
    panel.append(el('label', { class: 'field' }, el('span', {}, '读取已存场次'), showSel));

    const trackSel = el('select') as HTMLSelectElement;
    for (const t of [getTrack('lantern-opening'), getTrack('dragon-dance'), getTrack('moon-finale')]) {
      const o = el('option', { value: t.id }, `${t.name}（${t.bpm} BPM · ${t.duration}s）`);
      if (t.id === this.plan.trackId) o.setAttribute('selected', 'selected');
      trackSel.append(o);
    }
    trackSel.addEventListener('change', () => {
      this.plan.trackId = trackSel.value;
      this.plan.shots = [];
      this.revalidate();
      this.render();
    });
    panel.append(el('label', { class: 'field' }, el('span', {}, '晚会曲目'), trackSel));
    panel.append(el('p', { class: 'muted' }, this.track.description));

    // 风
    panel.append(el('h3', {}, '高空风（30m 以上风带）'));
    const compass = el('div', { class: 'wind-compass' });
    const arrow = el('div', { class: 'wind-arrow' });
    arrow.style.transform = `translate(-50%, -100%) rotate(${this.plan.wind.dir + Math.PI / 2}rad)`;
    compass.append(arrow);
    panel.append(compass);
    this.appendRange(panel, '风速', `${this.plan.wind.speed.toFixed(1)} m/s`, 0, 12, 0.1, this.plan.wind.speed, (v) => {
      this.plan.wind.speed = v;
      arrow.style.transform = `translate(-50%, -100%) rotate(${this.plan.wind.dir + Math.PI / 2}rad)`;
    });
    this.appendRange(panel, '风向', `${Math.round((this.plan.wind.dir * 180) / Math.PI)}°`, 0, Math.PI * 2, 0.05, this.plan.wind.dir, (v) => {
      this.plan.wind.dir = v;
      arrow.style.transform = `translate(-50%, -100%) rotate(${v + Math.PI / 2}rad)`;
    });

    // 弹型选择
    panel.append(el('h3', {}, '选用礼花弹'));
    const shellList = el('div', { class: 'shell-list' });
    for (const s of store.shells) {
      const p = predictShell(s);
      const color0 = s.stars[0] ? getCompound(s.stars[0].compoundId).color : ([1, 1, 1] as [number, number, number]);
      const item = el(
        'div',
        { class: `shell-item ${this.selectedShellId === s.id ? 'selected' : ''}` },
        el('div', {}, el('div', {}, el('span', { class: 'compound-swatch', style: `color:${rgbCss(color0)};background:${rgbCss(color0)}` }), s.name), el('div', { class: 'meta' }, `${s.caliber}" · 升 ${p.ascentTime.toFixed(2)}s · 高 ${p.burstAlt.toFixed(0)}m · ¥${fmt(s.cost)}`)),
      );
      item.addEventListener('click', () => {
        this.selectedShellId = s.id;
        this.render();
      });
      shellList.append(item);
    }
    panel.append(shellList);
    return panel;
  }

  private appendRange(parent: HTMLElement, label: string, text: string, min: number, max: number, step: number, value: number, fn: (v: number) => void): void {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) }) as HTMLInputElement;
    const span = el('span', {}, label, el('strong', { style: 'margin-left:auto' }, text));
    input.addEventListener('input', () => {
      const v = Number(input.value);
      span.querySelector('strong')!.textContent = text.includes('m/s') ? `${v.toFixed(1)} m/s` : `${Math.round((v * 180) / Math.PI)}°`;
      fn(v);
    });
    parent.append(el('label', { class: 'field' }, span, input));
  }

  private renderTimeline(): HTMLElement {
    const panel = el('div', { class: 'panel' });
    panel.append(el('h2', {}, `时间轴 · 每拍 ${(60 / this.track.bpm).toFixed(2)}s（点击轨道添加，吸附近拍位）`));
    const wrap = el('div', { class: 'timeline-wrap' });
    const tl = el('div', { class: 'timeline' });
    const duration = this.track.duration;
    const rowH = 44;
    tl.style.height = `${MORTAR_X.length * rowH + 30}px`;

    // 拍号线
    const totalBeats = Math.ceil((duration * this.track.bpm) / 60);
    for (let b = 0; b <= totalBeats; b++) {
      const t = beatToTime(this.track, b);
      const line = el('div', { class: `tl-beat ${this.track.drumBeats.includes(b) ? 'drum' : ''}` });
      line.style.left = `${(t / duration) * 100}%`;
      if (this.track.drumBeats.includes(b)) line.title = `第 ${b} 拍（鼓点）`;
      tl.append(line);
    }
    // 筒位行
    MORTAR_X.forEach((mx, i) => {
      const row = el('div', { class: 'tl-row' });
      row.style.top = `${i * rowH}px`;
      row.style.height = `${rowH}px`;
      row.append(el('span', { class: 'tag', style: 'position:absolute;left:6px;top:12px;z-index:1' }), `筒 ${i + 1} (x=${mx}m)`);
      tl.append(row);
    });

    // 盛开窗口 + 弹点
    for (const shot of this.plan.shots) {
      const design = this.designs.get(shot.shellId);
      if (!design) continue;
      const p = predictShell(design);
      const color0 = design.stars[0] ? getCompound(design.stars[0].compoundId).color : ([1, 1, 1] as [number, number, number]);
      const bloom = el('div', { class: 'tl-bloom' });
      bloom.style.left = `${(shot.burstAt / duration) * 100}%`;
      bloom.style.width = `${(p.bloomDuration / duration) * 100}%`;
      bloom.style.top = `${shot.mortar * rowH + rowH / 2}px`;
      bloom.style.background = rgbCss(color0);
      tl.append(bloom);

      const dot = el('div', { class: 'tl-shot' });
      dot.style.left = `${(shot.burstAt / duration) * 100}%`;
      dot.style.top = `${shot.mortar * rowH + rowH / 2}px`;
      dot.style.background = rgbCss(color0);
      dot.title = `${design.name} · 开花 ${shot.burstAt.toFixed(2)}s · 点火 ${shot.launchAt.toFixed(2)}s`;
      dot.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.plan.shots = this.plan.shots.filter((x) => x.id !== shot.id);
        this.revalidate();
        this.render();
      });
      tl.append(dot);
    }

    // 点击添加
    tl.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).classList.contains('tl-shot')) return;
      const rect = tl.getBoundingClientRect();
      const t = ((ev.clientX - rect.left) / rect.width) * duration;
      const mortar = Math.min(MORTAR_X.length - 1, Math.max(0, Math.floor((ev.clientY - rect.top) / rowH)));
      const snapped = snapToBeat(this.plan.trackId, t);
      const design = this.designs.get(this.selectedShellId);
      if (!design) return toast('弹型库为空，先去设计页保存弹型', 'error');
      const pred = predictShell(design);
      if (pred.burstAlt < MIN_SAVE_ALT) {
        toast(`${design.name} 开花高度不足 ${MIN_SAVE_ALT}m，不能排入场次`, 'error');
        return;
      }
      const shot: Shot = {
        id: `shot-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`,
        shellId: design.id,
        burstAt: snapped,
        mortar,
        launchAt: 0,
      };
      shot.launchAt = computeLaunchAt(design, snapped);
      this.plan.shots.push(shot);
      this.revalidate();
      this.render();
    });
    wrap.append(tl);
    panel.append(wrap);

    // 点火倒推表
    panel.append(el('h3', {}, '点火时刻表（按各口径升空时间倒推，开花对齐拍点）'));
    const table = el('table', { class: 'data' });
    table.append(el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, '弹型'), el('th', {}, '筒'), el('th', {}, '拍位'), el('th', {}, '点火 s'), el('th', {}, '开花 s'), el('th', {}, '高度 m'), el('th', {}, '残差 s'))));
    const tbody = el('tbody');
    const sorted = [...this.plan.shots].sort((a, b) => a.burstAt - b.burstAt);
    sorted.forEach((shot, i) => {
      const design = this.designs.get(shot.shellId);
      if (!design) return;
      const p = predictShell(design);
      const residual = Math.abs(shot.launchAt + p.ascentTime - shot.burstAt);
      const tr = el('tr', {});
      tr.append(
        el('td', {}, String(i + 1)),
        el('td', {}, design.name),
        el('td', {}, String(shot.mortar + 1)),
        el('td', {}, String(Math.round(timeToBeat(this.track, shot.burstAt)))),
        el('td', {}, shot.launchAt.toFixed(2)),
        el('td', {}, shot.burstAt.toFixed(2)),
        el('td', { style: p.burstAlt < SAFETY_LINE ? 'color:var(--bad)' : p.burstAlt < MIN_SAVE_ALT ? 'color:var(--warn)' : 'color:var(--good)' }, p.burstAlt.toFixed(0)),
        el('td', { style: residual > 0.1 ? 'color:var(--bad)' : 'color:var(--good)' }, residual.toFixed(3)),
      );
      tbody.append(tr);
    });
    table.append(tbody);
    panel.append(table);
    return panel;
  }

  private renderRight(): HTMLElement {
    const panel = el('div', { class: 'panel' });
    panel.append(el('h2', {}, '安全校验与保存'));

    const errors = this.issues.filter((i) => i.level === 'error');
    const warnings = this.issues.filter((i) => i.level === 'warning');
    if (!this.issues.length) panel.append(el('div', { class: 'issue', style: 'background:rgba(74,222,128,.1);border:1px solid rgba(74,222,128,.4);color:#86efac' }, '✓ 全部弹次开花高度达标、点火残差 < 0.1s，可以保存'));
    errors.forEach((i) => panel.append(el('div', { class: 'issue error' }, `✕ ${i.message}`)));
    warnings.forEach((i) => panel.append(el('div', { class: 'issue warning' }, `⚠ ${i.message}`)));

    // 成本统计
    let cost = 0;
    for (const shot of this.plan.shots) {
      const d = this.designs.get(shot.shellId);
      if (d) cost += predictShell(d).cost;
    }
    panel.append(el('h3', {}, '预算'));
    const over = cost > this.plan.budgetCap;
    panel.append(
      el('div', { class: 'pred-grid' },
        el('div', { class: 'pred-cell' }, el('div', { class: 'k' }, '弹次'), el('div', { class: 'v' }, String(this.plan.shots.length))),
        el('div', { class: 'pred-cell' }, el('div', { class: 'k' }, '预计成本'), el('div', { class: `v ${over ? 'bad' : ''}` }, `¥${fmt(cost)}`)),
      ),
    );

    const saveBtn = el('button', { class: 'btn primary', style: 'margin-top:12px' }, errors.length ? '存在红线问题，禁止保存' : '保存编排');
    saveBtn.disabled = errors.length > 0;
    saveBtn.addEventListener('click', () => {
      if (errors.length) return;
      // 保存前重新统一倒推一次点火时刻
      for (const shot of this.plan.shots) {
        const d = this.designs.get(shot.shellId);
        if (d) shot.launchAt = computeLaunchAt(d, shot.burstAt);
      }
      store.saveShow(structuredClone(this.plan));
      toast(`编排「${this.plan.name}」已保存，共 ${this.plan.shots.length} 发`, 'success');
    });
    const newBtn = el('button', { class: 'btn', style: 'margin-top:8px' }, '新建空场次');
    newBtn.addEventListener('click', () => {
      this.plan = this.freshPlan();
      this.revalidate();
      this.render();
    });
    panel.append(saveBtn, newBtn);

    panel.append(el('h3', {}, '规则说明'));
    const rules = el('div', { class: 'muted', style: 'line-height:1.8' });
    for (const line of [
      `开花高度低于 ${MIN_SAVE_ALT}m 的弹次禁止保存（安全线 ${SAFETY_LINE}m）`,
      '点火时刻 = 开花拍点 − 标称升空时间，残差要求 ≤ 0.1s',
      '同筒位两发间隔小于半朵花的维持时间会糊片，扣喝彩分',
      '高空风把整朵花沿风向吹移，风越大漂移越明显',
      '实弹有 0.8% 哑弹率与 ±3% 初速散差，低空开花扣安全分',
    ]) {
      rules.append(el('div', {}, `• ${line}`));
    }
    panel.append(rules);
    return panel;
  }
}
