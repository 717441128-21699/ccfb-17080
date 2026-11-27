// 燃放编排：按升空时间倒推点火时刻、安全线校验、重叠检测、结算评分
import { CALIBERS, SAFE_BURST_HEIGHT, recipeById, trackById } from './data';
import { predictShell, type WindEnv } from './physics';
import type { ShellDesign, ShowPlan, ScheduledShot, Settlement, ShotSimulation } from '../types';

export interface TimingInfo {
  ascentTime: number;
  burstHeight: number;
  bloomDiameter: number;
  driftX: number;
  safe: boolean;
}

const timingCache = new Map<string, TimingInfo>();

/** 取弹种的时序参数（无随机的预测值，与 Worker 实算共用同一积分器） */
export function getTiming(design: ShellDesign, wind: WindEnv): TimingInfo {
  const key = `${design.id}|${design.caliber}|${design.liftCharge}|${design.burstCharge}|${wind.speed.toFixed(1)}|${wind.dir.toFixed(2)}|${design.beads.length}`;
  const hit = timingCache.get(key);
  if (hit) return hit;
  const p = predictShell(design, wind);
  const info: TimingInfo = {
    ascentTime: p.ascentTime,
    burstHeight: p.burstHeight,
    bloomDiameter: p.bloomDiameter,
    driftX: p.driftX,
    safe: p.burstHeight >= SAFE_BURST_HEIGHT,
  };
  timingCache.set(key, info);
  return info;
}

/**
 * 按节拍倒推点火时刻：fireTime = beat − ascentTime
 * Worker 实算 ascent 与预测同积分器，残差仅来自 dt=0.01 的量化（≤0.01s），满足 0.1s 精度
 * 返回 null 表示该拍早于弹种最小点火时刻（曲目开头来不及升空），应跳过此拍
 */
export function fireTimeForBeat(beat: number, design: ShellDesign, wind: WindEnv): number | null {
  const { ascentTime } = getTiming(design, wind);
  const fire = Math.round((beat - ascentTime) * 100) / 100;
  return fire >= 0 ? fire : null;
}

/** 最近的节拍点 */
export function nearestBeat(beatList: number[], t: number): number {
  return beatList.reduce((best, b) => (Math.abs(b - t) < Math.abs(best - t) ? b : best), beatList[0]);
}

export interface ValidationIssue {
  shotId: number;
  kind: 'low-burst' | 'overlap' | 'dud-risk' | 'out-of-track';
  message: string;
}

/** 保存前校验：低空开花一律拦截；重叠与越界给出提示（重叠影响评分，不强制拦截） */
export function validatePlan(
  plan: ShowPlan,
  designs: ShellDesign[],
): { ok: boolean; issues: ValidationIssue[] } {
  const wind: WindEnv = { speed: plan.windSpeed, dir: plan.windDir };
  const designMap = new Map(designs.map((d) => [d.id, d]));
  const track = trackById(plan.trackId);
  const issues: ValidationIssue[] = [];
  let blocking = false;

  for (const shot of plan.shots) {
    const design = designMap.get(shot.designId);
    if (!design) continue;
    const timing = getTiming(design, wind);
    if (!timing.safe) {
      blocking = true;
      issues.push({
        shotId: shot.id, kind: 'low-burst',
        message: `第 ${shot.id} 发「${design.name}」预计开花 ${timing.burstHeight.toFixed(0)}m，低于安全线 ${SAFE_BURST_HEIGHT}m，禁止保存`,
      });
    }
    if (shot.fireTime < 0 || shot.fireTime + timing.ascentTime > track.duration) {
      issues.push({
        shotId: shot.id, kind: 'out-of-track',
        message: `第 ${shot.id} 发开花点落在曲目时长之外`,
      });
    }
  }

  // 重叠：两发的开花时间窗相交且空间上挤在同一区域
  const enriched = plan.shots.map((s) => {
    const design = designMap.get(s.designId)!;
    const timing = getTiming(design, wind);
    return { shot: s, design, timing, burstAt: s.fireTime + timing.ascentTime };
  });
  for (let i = 0; i < enriched.length; i++) {
    for (let j = i + 1; j < enriched.length; j++) {
      const a = enriched[i];
      const b = enriched[j];
      const dt = Math.abs(a.burstAt - b.burstAt);
      // 花在空中的持续时间取两弹药方最长燃烧
      const windowA = maxBurn(a.design);
      const windowB = maxBurn(b.design);
      if (dt < Math.min(windowA, windowB) * 0.7) {
        const dx = (a.shot.offsetX ?? 0) - (b.shot.offsetX ?? 0);
        const reach = (a.timing.bloomDiameter + b.timing.bloomDiameter) / 4;
        if (Math.abs(dx) < reach) {
          issues.push({
            shotId: b.shot.id, kind: 'overlap',
            message: `第 ${b.shot.id} 发与第 ${a.shot.id} 发间隔 ${dt.toFixed(2)}s，花团会糊在一起`,
          });
        }
      }
    }
  }

  return { ok: !blocking, issues };
}

function maxBurn(design: ShellDesign): number {
  let m = 1;
  for (const b of design.beads) m = Math.max(m, recipeById(b.recipeId).burnTime);
  return m;
}

/** 一发弹的直接成本 */
export function shellCost(design: ShellDesign): number {
  let c = CALIBERS[design.caliber].baseCost + design.liftCharge * 0.8 + design.burstCharge * 1.2;
  for (const b of design.beads) c += recipeById(b.recipeId).cost;
  return Math.round(c);
}

export interface ScoringInput {
  plan: ShowPlan;
  sim: ShotSimulation[];
  designs: ShellDesign[];
}

/**
 * 结算评分
 * - 喝彩分：节拍吻合度、花径体量、花型层次（珠环数）、无重叠
 * - 安全分：哑弹、低空开花重扣
 * - 收入 = 基础演出费 × 系数 − 成本
 */
export function settle({ plan, sim, designs }: ScoringInput): Settlement {
  const track = trackById(plan.trackId);
  const designMap = new Map(designs.map((d) => [d.id, d]));
  const shotMap = new Map(plan.shots.map((s) => [s.id, s]));

  let totalCost = 0;
  let rhythmPoints = 0;
  let sizePoints = 0;
  let layerPoints = 0;
  let dudCount = 0;
  let lowBurstCount = 0;
  let overlapCount = 0;

  for (const s of sim) {
    const shot = shotMap.get(s.shotId);
    const design = shot ? designMap.get(shot.designId) : undefined;
    if (!shot || !design) continue;
    totalCost += shellCost(design);

    if (s.dud) {
      dudCount++;
      continue;
    }

    // 节拍吻合：偏差 0.1s 内满分，0.5s 以上零分
    const nearest = nearestBeat(track.beats, s.burstTime);
    const err = Math.abs(s.burstTime - nearest);
    rhythmPoints += err <= 0.1 ? 1 : err <= 0.25 ? 0.7 : err <= 0.5 ? 0.3 : 0;

    // 体量分：花径相对口径基准归一
    const ref = CALIBERS[design.caliber].cavityRadius;
    sizePoints += Math.min(1, s.bloomDiameter / (ref * 0.9));

    // 层次分：不同径向距离的珠环越多越高分
    const radii = new Set(design.beads.map((b) => Math.round(b.r / 8)));
    layerPoints += Math.min(1, radii.size / 4);
  }

  // 重叠检测（按实算开花时刻）
  const live = sim.filter((s) => !s.dud).sort((a, b) => a.burstTime - b.burstTime);
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (b.burstTime - a.burstTime > 3) break;
      const da = designMap.get(shotMap.get(a.shotId)!.designId)!;
      const db = designMap.get(shotMap.get(b.shotId)!.designId)!;
      const windowA = maxBurn(da);
      const windowB = maxBurn(db);
      if (b.burstTime - a.burstTime < Math.min(windowA, windowB) * 0.7) {
        const sa = shotMap.get(a.shotId)!;
        const sb = shotMap.get(b.shotId)!;
        const reach = (a.bloomDiameter + b.bloomDiameter) / 4;
        if (Math.abs((sa.offsetX ?? 0) - (sb.offsetX ?? 0)) < reach) overlapCount++;
      }
    }
  }

  lowBurstCount = sim.filter((s) => s.lowBurst && !s.dud).length;

  const n = Math.max(1, sim.length);
  const rhythm = rhythmPoints / n;
  const size = sizePoints / n;
  const layers = layerPoints / n;
  const densityPenalty = Math.max(0, 1 - overlapCount / n);

  const cheerScore = Math.round(
    100 * (0.45 * rhythm + 0.25 * size + 0.2 * layers + 0.1 * densityPenalty),
  );

  // 安全分：满分 100，每发哑弹 −8，每发低空 −20
  const safetyScore = Math.max(0, Math.round(100 - dudCount * 8 - lowBurstCount * 20));

  const baseFee = 8000 + sim.length * 450;
  const coefficient = 0.5 + (cheerScore / 100) * 0.9 + (safetyScore / 100) * 0.4;
  const income = Math.round(baseFee * coefficient - totalCost);

  return {
    totalCost,
    cheerScore,
    safetyScore,
    income,
    dudCount,
    lowBurstCount,
    overlapCount,
  };
}

/** 编排页自动排程：把弹种依次挂到节拍点上，追加到已有编排之后 */
export function autoSchedule(
  designSeq: ShellDesign[],
  trackId: string,
  wind: WindEnv,
  existing: ScheduledShot[],
): ScheduledShot[] {
  const track = trackById(trackId);
  let nextId = existing.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  const out = [...existing];

  // 从已有编排最后占用的拍点之后继续铺，避免重复调用时压到同一拍
  const timingOf = (d: ShellDesign) => getTiming(d, wind);
  const lastBurst = existing.reduce((m, s) => {
    const d = designSeq.find((x) => x.id === s.designId);
    if (!d) return m;
    return Math.max(m, s.fireTime + timingOf(d).ascentTime);
  }, 0);
  let beatIdx = track.beats.findIndex((b) => b > lastBurst);
  if (beatIdx < 0) beatIdx = 0;

  for (const design of designSeq) {
    while (beatIdx < track.beats.length) {
      const beat = track.beats[beatIdx++];
      const fire = fireTimeForBeat(beat, design, wind);
      if (fire === null) continue; // 曲目开头来不及升空，跳过该拍
      out.push({
        id: nextId++,
        fireTime: fire,
        designId: design.id,
        tubeIndex: (out.length) % 6,
        offsetX: ((out.length % 3) - 1) * 18,
      });
      break;
    }
  }
  return out;
}
