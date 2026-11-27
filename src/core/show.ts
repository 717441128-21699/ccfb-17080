import { MIN_SAVE_ALT, SAFETY_LINE, SHOW_PREROLL } from './constants.ts';
import { predictShell } from './prediction.ts';
import { getTrack, beatToTime } from './tracks.ts';
import type { ShellDesign, Shot, ShowPlan, ShowReport, SimEvent } from '../types.ts';

export interface ValidationIssue {
  level: 'error' | 'warning';
  shotId?: string;
  message: string;
}

/**
 * 按口径标称升空时间倒推点火时刻：
 * launchAt = burstAt - 标称升空时间（无偏差标准条件预测值）
 * 允许为负：真实演出在音乐起前 SHOW_PREROLL 秒就可以先点火出筒。
 */
export function computeLaunchAt(design: ShellDesign, burstAt: number): number {
  const p = predictShell(design);
  return burstAt - p.ascentTime;
}

/** 给一发弹补算 launchAt */
export function scheduleShot(shot: Shot, designs: Map<string, ShellDesign>): Shot {
  const design = designs.get(shot.shellId);
  if (!design) return shot;
  return { ...shot, launchAt: computeLaunchAt(design, shot.burstAt) };
}

/** 把开花时刻吸附到最近的鼓点/节拍，偏差为 0（落在拍子上） */
export function snapToBeat(trackId: string, time: number): number {
  const track = getTrack(trackId);
  const beat = Math.round((time / 60) * track.bpm);
  return beatToTime(track, Math.max(0, Math.min(beat, track.duration * track.bpm / 60)));
}

/** 编排保存前的安全校验。error 存在则禁止保存 */
export function validatePlan(plan: ShowPlan, designs: Map<string, ShellDesign>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const track = getTrack(plan.trackId);

  for (const shot of plan.shots) {
    const design = designs.get(shot.shellId);
    if (!design) {
      issues.push({ level: 'error', shotId: shot.id, message: '存在已删除弹型的编排项' });
      continue;
    }
    const p = predictShell(design);
    if (p.burstAlt < MIN_SAVE_ALT) {
      issues.push({
        level: 'error',
        shotId: shot.id,
        message: `${design.name} 预计开花高度 ${p.burstAlt.toFixed(0)}m，低于保存红线 ${MIN_SAVE_ALT}m（安全线 ${SAFETY_LINE}m），请加大发射药`,
      });
    } else if (p.burstAlt < SAFETY_LINE + 20) {
      issues.push({
        level: 'warning',
        shotId: shot.id,
        message: `${design.name} 开花高度 ${p.burstAlt.toFixed(0)}m，距安全线余量偏小`,
      });
    }
    if (shot.burstAt > track.duration) {
      issues.push({ level: 'error', shotId: shot.id, message: '开花时刻超出曲目时长' });
    }
    // 同步校验：倒推点火与目标拍点的残差
    const launch = computeLaunchAt(design, shot.burstAt);
    if (Math.abs(launch + p.ascentTime - shot.burstAt) > 0.1) {
      issues.push({ level: 'error', shotId: shot.id, message: '点火倒推残差超过 0.1s' });
    }
    if (launch < -SHOW_PREROLL) {
      issues.push({
        level: 'error',
        shotId: shot.id,
        message: `${design.name} 需要在音乐起前 ${(-launch).toFixed(1)}s 点火，超出 ${SHOW_PREROLL}s 预燃窗口，请把开花拍点后移`,
      });
    }
  }

  // 重叠检测：两发的盛开窗口交叠且空间位置接近 → 糊成一片
  const sorted = [...plan.shots].sort((a, b) => a.burstAt - b.burstAt);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const da = designs.get(a.shellId);
    if (!da) continue;
    const pa = predictShell(da);
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      const db = designs.get(b.shellId);
      if (!db) continue;
      const gap = b.burstAt - a.burstAt;
      const pb = predictShell(db);
      const windowA = pa.bloomDuration * 0.7;
      if (gap > windowA) break;
      const sameArea = Math.abs(a.mortar - b.mortar) <= 1;
      if (sameArea && gap < Math.min(pa.bloomDuration, pb.bloomDuration) * 0.5) {
        issues.push({
          level: 'warning',
          shotId: a.id,
          message: `两发在 ${a.burstAt.toFixed(1)}s / ${b.burstAt.toFixed(1)}s 间隔过近，前一朵没散就挤上来，容易糊片`,
        });
      }
    }
  }
  return issues;
}

// ---------- 结算评分 ----------

export interface ScoreInputs {
  plan: ShowPlan;
  designs: Map<string, ShellDesign>;
  events: SimEvent[];
}

export function scoreShow({ plan, designs, events }: ScoreInputs): ShowReport {
  const track = getTrack(plan.trackId);
  const duds = events.filter((e) => e.type === 'dud');
  const lowBursts = events.filter((e) => e.type === 'lowBurst');
  const groundHits = events.filter((e) => e.type === 'groundHit');
  const bursts = events.filter((e) => e.type === 'burst');
  const gones = events.filter((e) => e.type === 'bloomGone');

  // 同步误差：实际开花时刻 vs 编排拍点
  const syncErrors: number[] = [];
  const shotMap = new Map(plan.shots.map((s) => [s.id, s]));
  for (const ev of bursts) {
    const shot = shotMap.get(ev.shotId);
    if (shot) syncErrors.push(Math.abs(ev.t - shot.burstAt));
  }
  const avgSyncError = syncErrors.length ? syncErrors.reduce((a, b) => a + b, 0) / syncErrors.length : 0;
  const maxSyncError = syncErrors.length ? Math.max(...syncErrors) : 0;

  // 直径偏差：实测中位数直径 vs 设计页预测
  const diameterErrors: number[] = [];
  for (const ev of gones) {
    const shot = shotMap.get(ev.shotId);
    const design = shot && designs.get(shot.shellId);
    if (design && ev.diameter) {
      const predicted = predictShell(design).bloomDiameter;
      diameterErrors.push(Math.abs(ev.diameter - predicted) / predicted);
    }
  }
  const avgDiameterError = diameterErrors.length
    ? diameterErrors.reduce((a, b) => a + b, 0) / diameterErrors.length
    : 0;

  // 重叠糊片计数（实际盛开窗口）
  let overlapCount = 0;
  const sortedBursts = [...bursts].sort((a, b) => a.t - b.t);
  for (let i = 0; i < sortedBursts.length; i++) {
    for (let j = i + 1; j < sortedBursts.length; j++) {
      const a = sortedBursts[i];
      const b = sortedBursts[j];
      const da = designs.get(shotMap.get(a.shotId)?.shellId ?? '');
      const db = designs.get(shotMap.get(b.shotId)?.shellId ?? '');
      if (!da || !db) continue;
      if (b.t - a.t > predictShell(da).bloomDuration * 0.7) break;
      const sa = shotMap.get(a.shotId);
      const sb = shotMap.get(b.shotId);
      if (sa && sb && Math.abs(sa.mortar - sb.mortar) <= 1) overlapCount++;
    }
  }

  // 安全分：100 起扣
  let safetyScore = 100;
  safetyScore -= duds.length * 6;
  safetyScore -= lowBursts.length * 15;
  safetyScore -= groundHits.length * 8;
  safetyScore = Math.max(0, safetyScore);

  // 喝彩分：同步准 + 花型丰富 + 无糊片 + 踩鼓点
  let applauseScore = 60;
  applauseScore += Math.max(0, 30 - avgSyncError * 200);
  const compoundSet = new Set<string>();
  for (const s of plan.shots) {
    const d = designs.get(s.shellId);
    d?.stars.forEach((st) => compoundSet.add(st.compoundId));
  }
  applauseScore += Math.min(12, compoundSet.size * 1.8);
  // 踩中鼓点的比例
  let onDrum = 0;
  for (const shot of plan.shots) {
    const beat = Math.round((shot.burstAt / 60) * track.bpm);
    if (track.drumBeats.includes(beat)) onDrum++;
  }
  applauseScore += plan.shots.length ? (onDrum / plan.shots.length) * 12 : 0;
  applauseScore -= overlapCount * 4;
  applauseScore -= duds.length * 3;
  applauseScore = Math.max(0, Math.min(100, applauseScore));

  // 成本与收入
  let cost = 0;
  for (const shot of plan.shots) {
    const d = designs.get(shot.shellId);
    if (d) cost += predictShell(d).cost;
  }
  // 收入：县政府按弹次付基础燃放费，喝彩与安全决定奖金，成本由设计装药决定
  const baseIncome = plan.shots.length * 620;
  const qualityBonus = (applauseScore / 100) * plan.shots.length * 520;
  const safetyBonus = (safetyScore / 100) * 2600;
  const income = Math.round(baseIncome + qualityBonus + safetyBonus);
  const profit = income - cost;

  return {
    trackId: plan.trackId,
    totalShots: plan.shots.length,
    dudCount: duds.length,
    lowBurstCount: lowBursts.length,
    groundHitCount: groundHits.length,
    avgSyncError,
    maxSyncError,
    avgDiameterError,
    overlapCount,
    safetyScore: Math.round(safetyScore),
    applauseScore: Math.round(applauseScore),
    cost,
    income,
    profit,
    events,
  };
}
