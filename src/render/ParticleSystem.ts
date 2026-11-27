// 粒子驱动：把 Worker 推演的离散轨迹在渲染帧上插值，生成珠体火星与拖尾
import type { NightRenderer, Particle } from './NightRenderer';

export interface CompactBeadInfo {
  points: number;
  color: [number, number, number];
  colorEnd: [number, number, number];
  burnTime: number;
  trail: number;
}

export interface CompactShot {
  shotId: number;
  fireTime: number;
  /** 相对点火的升空耗时 s */
  ascentDuration: number;
  /** 绝对开花时刻 s（相对曲目开始） */
  burstTime: number;
  burstX: number;
  burstY: number;
  apexY: number;
  bloomDiameter: number;
  dud: boolean;
  lowBurst: boolean;
  beadCount: number;
  beadInfo: CompactBeadInfo[];
  ascent: Float32Array;
  /** 哑弹坠落轨迹（绝对坐标，交错 x,y,t），正常弹为空 */
  fall: Float32Array;
  trackData: Float32Array;
  cost: number;
}

interface ActiveBead {
  shot: CompactShot;
  info: CompactBeadInfo;
  /** 在 trackData 中的起始下标（float 下标） */
  offset: number;
  cursor: number;
}

interface ActiveShell {
  shot: CompactShot;
  cursor: number;
}

interface FallingShell {
  shot: CompactShot;
  cursor: number;
}

// 确定性伪随机（避免每帧 Math.random 造成闪烁不一致）
function rand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export class ParticleSystem {
  private beads: ActiveBead[] = [];
  private shells: ActiveShell[] = [];
  private falling: FallingShell[] = [];
  private launched = new Set<number>();
  private sparkSeed = 1;

  constructor(private renderer: NightRenderer) {}

  reset(): void {
    this.beads = [];
    this.shells = [];
    this.falling = [];
    this.launched.clear();
  }

  /** 推进到 showTime（秒），shots 需按 burstTime 排序 */
  update(showTime: number, shots: CompactShot[]): void {
    const r = this.renderer;

    for (const shot of shots) {
      // 1. 升空阶段（哑弹也要画出升空）
      if (showTime >= shot.fireTime && !this.launched.has(shot.shotId)) {
        this.launched.add(shot.shotId);
        this.shells.push({ shot, cursor: 0 });
      }

      // 2. 开爆：激活珠子；哑弹转入坠落跟踪
      if (showTime >= shot.burstTime && !this.beads.some((b) => b.shot === shot)) {
        if (shot.dud) {
          if (shot.fall.length && !this.falling.some((f) => f.shot === shot)) {
            this.falling.push({ shot, cursor: 0 });
          }
        } else {
          let offset = 0;
          for (const info of shot.beadInfo) {
            this.beads.push({ shot, info, offset, cursor: 0 });
            offset += info.points * 3;
          }
        }
      }
    }

    // 升空弹体拖尾
    this.shells = this.shells.filter((shell) => {
      const { shot, } = shell;
      const asc = shot.ascent;
      const localT = showTime - shot.fireTime;
      while (shell.cursor + 3 < asc.length && asc[shell.cursor + 2] < localT) shell.cursor += 3;
      const i = shell.cursor;
      if (i + 2 >= asc.length) return false;
      const t0 = asc[i + 2];
      const t1 = asc[i + 5] ?? t0;
      const f = t1 > t0 ? Math.min(1, (localT - t0) / (t1 - t0)) : 1;
      const x = asc[i] + ((asc[i + 3] ?? asc[i]) - asc[i]) * f;
      const y = asc[i + 1] + ((asc[i + 4] ?? asc[i + 1]) - asc[i + 1]) * f;
      r.add({ x, y, r: 1, g: 0.85, b: 0.5, size: 3.2, alpha: 0.95 });
      // 升空金尾
      for (let k = 0; k < 3; k++) {
        const s = this.sparkSeed++;
        r.add({
          x: x + (rand(s) - 0.5) * 0.8,
          y: y - rand(s + 9) * 2.2,
          r: 1, g: 0.7, b: 0.3, size: 1.6 + rand(s + 3), alpha: 0.5 * rand(s + 5),
        });
      }
      return localT <= shell.shot.ascentDuration + 0.05;
    });

    // 哑弹：完整弹体从顶点冒烟坠落（绝对坐标轨迹，时间相对点火）
    this.falling = this.falling.filter((fs) => {
      const data = fs.shot.fall;
      const localT = showTime - fs.shot.fireTime;
      while (fs.cursor + 3 < data.length && data[fs.cursor + 5] !== undefined && data[fs.cursor + 5] < localT) {
        fs.cursor += 3;
      }
      const i = fs.cursor;
      if (i + 2 >= data.length) return false;
      const t0 = data[i + 2];
      const t1 = data[i + 5] ?? t0;
      const f = t1 > t0 ? Math.min(1, (localT - t0) / (t1 - t0)) : 1;
      const x = data[i] + ((data[i + 3] ?? data[i]) - data[i]) * f;
      const y = data[i + 1] + ((data[i + 4] ?? data[i + 1]) - data[i + 1]) * f;
      // 暗红弹体 + 稀疏黑烟火星
      r.add({ x, y, r: 0.9, g: 0.35, b: 0.2, size: 3.4, alpha: 0.9 });
      for (let k = 0; k < 2; k++) {
        const s = this.sparkSeed++;
        r.add({
          x: x + (rand(s) - 0.5) * 1.2,
          y: y + rand(s + 2) * 1.5,
          r: 0.5, g: 0.35, b: 0.3, size: 1.4 + rand(s + 4), alpha: 0.35 * rand(s + 6),
        });
      }
      // 落地撞击闪光
      if (y <= 0.5) {
        r.add({ x, y: 1, r: 1, g: 0.6, b: 0.3, size: 6, alpha: 0.7 });
        return false;
      }
      return localT <= (data[data.length - 1] ?? 0);
    });

    // 珠子火星与拖尾
    this.beads = this.beads.filter((ab) => {
      const { shot, info } = ab;
      const data = shot.trackData;
      const localT = showTime - shot.burstTime;
      if (localT < 0) return true;

      // 采样间隔 0.05s，每点 3 float；第 n 点的时间为 (n+1)*0.05
      const idx = (n: number) => ab.offset + n * 3;
      while (ab.cursor + 1 < info.points && this.pointTime(ab, ab.cursor + 1) <= localT) {
        ab.cursor++;
      }
      if (ab.cursor >= info.points) return false;

      const c0 = ab.cursor;
      const c1 = Math.min(info.points - 1, c0 + 1);
      const t0 = this.pointTime(ab, c0);
      const t1 = this.pointTime(ab, c1);
      const f = t1 > t0 ? Math.min(1, Math.max(0, (localT - t0) / (t1 - t0))) : 1;

      const x0 = data[idx(c0)], y0 = data[idx(c0) + 1], l0 = data[idx(c0) + 2];
      const x1 = data[idx(c1)], y1 = data[idx(c1) + 1], l1 = data[idx(c1) + 2];
      const x = shot.burstX + x0 + (x1 - x0) * f;
      const y = shot.burstY + y0 + (y1 - y0) * f;
      const life = Math.max(0, l0 + (l1 - l0) * f);
      if (life <= 0 && localT > info.burnTime) return false;

      const [r1, g1, b1] = info.color;
      const [r2, g2, b2] = info.colorEnd;
      const mixK = 1 - life;
      const cr = r1 + (r2 - r1) * mixK;
      const cg = g1 + (g2 - g1) * mixK;
      const cb = b1 + (b2 - b1) * mixK;

      const headSize = 3.4 + 2.6 * life;
      const head: Particle = { x, y, r: cr, g: cg, b: cb, size: headSize, alpha: 0.95 * Math.max(0.25, life) };
      r.add(head);

      // 拖尾：沿速度反方向撒火星，数量与 trail 强度挂钩
      if (info.trail > 0 && life > 0) {
        const vx = (x1 - x0) / 0.05;
        const vy = (y1 - y0) / 0.05;
        const n = Math.round(info.trail * 4);
        for (let k = 0; k < n; k++) {
          const s = this.sparkSeed++;
          const back = 0.4 + rand(s) * 1.6;
          const jitter = 0.7;
          r.add({
            x: x - vx * 0.02 * back + (rand(s + 1) - 0.5) * jitter,
            y: y - vy * 0.02 * back + (rand(s + 2) - 0.5) * jitter - rand(s + 7) * 0.5,
            r: cr * (0.9 + rand(s + 4) * 0.1),
            g: cg, b: cb * 0.8,
            size: 1.2 + rand(s + 6) * 1.8,
            alpha: info.trail * (0.25 + 0.45 * life) * rand(s + 8),
          });
        }
      }

      // 熄灭瞬间的余烬
      if (life <= 0.05 && localT <= info.burnTime + 0.6) {
        const s = this.sparkSeed++;
        r.add({ x, y, r: 0.9, g: 0.45, b: 0.2, size: 1.4 + rand(s) * 1.2, alpha: 0.35 });
      }

      return localT <= info.burnTime + 0.65;
    });
  }

  private pointTime(_ab: ActiveBead, cursor: number): number {
    // 轨迹采样从第一个采样点开始（sampleInterval=0.05）
    return (cursor + 1) * 0.05;
  }

  get activeCount(): number {
    return this.beads.length;
  }
}
