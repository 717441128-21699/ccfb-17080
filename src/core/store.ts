import type { ShellDesign, ShowPlan } from '../types.ts';
import { designFromPattern, PATTERNS } from './layout.ts';
import { scheduleShot } from './show.ts';
import { CALIBER_TABLE } from './constants.ts';
import { getTrack, beatToTime } from './tracks.ts';
import { shellCost } from './physics.ts';

const LS_SHELLS = 'fw-shells-v1';
const LS_SHOWS = 'fw-shows-v1';
const LS_CASH = 'fw-cash-v1';

export interface StoreState {
  shells: ShellDesign[];
  shows: ShowPlan[];
  cash: number;
}

type Listener = () => void;

function builtInShells(): ShellDesign[] {
  const out: ShellDesign[] = [];
  const picks: [string, 3 | 4 | 6 | 8][] = [
    ['chrysanthemum', 3],
    ['double-heart', 4],
    ['willow', 6],
    ['brocade-crown', 8],
    ['dragon', 4],
  ];
  for (const [pid, caliber] of picks) {
    const tpl = PATTERNS.find((t) => t.id === pid)!;
    const d = designFromPattern(tpl, caliber);
    d.id = `builtin-${pid}`;
    d.builtIn = true;
    d.cost = shellCost(d);
    out.push(d);
  }
  return out;
}

function demoShow(shells: ShellDesign[]): ShowPlan {
  const track = getTrack('lantern-opening');
  const shots = [];
  const pick = (pid: string) => shells.find((s) => s.id === `builtin-${pid}`)!;
  let n = 0;
  for (const beat of track.drumBeats) {
    const t = beatToTime(track, beat);
    const tplCycle = ['chrysanthemum', 'double-heart', 'willow', 'dragon'];
    const shell = pick(tplCycle[n % tplCycle.length]);
    const shot = {
      id: `demo-shot-${n}`,
      shellId: shell.id,
      burstAt: t,
      mortar: n % 5,
      launchAt: 0,
    };
    shots.push(scheduleShot(shot, new Map(shells.map((s) => [s.id, s]))));
    n++;
  }
  return {
    id: 'demo-show',
    name: '元宵示范场',
    trackId: track.id,
    wind: { dir: 0.3, speed: 2.5 },
    shots,
    budgetCap: 60000,
  };
}

class Store {
  shells: ShellDesign[] = [];
  shows: ShowPlan[] = [];
  cash = 120000;
  private listeners = new Set<Listener>();

  init(): void {
    try {
      const rawShells = localStorage.getItem(LS_SHELLS);
      const rawShows = localStorage.getItem(LS_SHOWS);
      const rawCash = localStorage.getItem(LS_CASH);
      const builtins = builtInShells();
      this.shells = rawShells ? [...builtins, ...JSON.parse(rawShells)] : builtins;
      this.shows = rawShows ? JSON.parse(rawShows) : [demoShow(this.shells)];
      this.cash = rawCash ? Number(rawCash) : 120000;
    } catch {
      this.shells = builtInShells();
      this.shows = [demoShow(this.shells)];
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  private persist(): void {
    const customs = this.shells.filter((s) => !s.builtIn);
    localStorage.setItem(LS_SHELLS, JSON.stringify(customs));
    localStorage.setItem(LS_SHOWS, JSON.stringify(this.shows));
    localStorage.setItem(LS_CASH, String(this.cash));
  }

  saveShell(design: ShellDesign): void {
    design.cost = shellCost(design);
    const i = this.shells.findIndex((s) => s.id === design.id);
    if (i >= 0) this.shells[i] = { ...design };
    else this.shells.push({ ...design });
    this.persist();
    this.emit();
  }

  deleteShell(id: string): void {
    this.shells = this.shells.filter((s) => s.id !== id);
    this.persist();
    this.emit();
  }

  saveShow(plan: ShowPlan): void {
    const i = this.shows.findIndex((s) => s.id === plan.id);
    if (i >= 0) this.shows[i] = { ...plan };
    else this.shows.push({ ...plan });
    this.persist();
    this.emit();
  }

  deleteShow(id: string): void {
    this.shows = this.shows.filter((s) => s.id !== id);
    this.persist();
    this.emit();
  }

  applyRevenue(profit: number): void {
    this.cash += profit;
    this.persist();
    this.emit();
  }

  getShell(id: string): ShellDesign | undefined {
    return this.shells.find((s) => s.id === id);
  }

  caliberSpec(id: ShellDesign['caliber']) {
    return CALIBER_TABLE[id];
  }
}

export const store = new Store();
