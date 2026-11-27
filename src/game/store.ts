// 全局状态：弹种库、晚会编排、推演结果，localStorage 持久化
import { PRESET_DESIGNS, TRACKS } from './data';
import type { ShellDesign, ShowPlan } from '../types';

export type PageId = 'design' | 'schedule' | 'live' | 'settle';

interface AppState {
  designs: ShellDesign[];
  plan: ShowPlan;
  page: PageId;
  selectedDesignId: string;
}

const STORAGE_KEY = 'fireworks-factory-v1';

function defaultState(): AppState {
  return {
    designs: structuredClone(PRESET_DESIGNS),
    plan: {
      trackId: TRACKS[0].id,
      windSpeed: 3,
      windDir: 0,
      shots: [],
    },
    page: 'design',
    selectedDesignId: PRESET_DESIGNS[0].id,
  };
}

function load(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as AppState;
    if (!parsed.designs?.length || !parsed.plan) return defaultState();
    return { ...defaultState(), ...parsed, page: 'design' };
  } catch {
    return defaultState();
  }
}

type Listener = (s: AppState) => void;

class Store {
  private state: AppState = load();
  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    for (const fn of this.listeners) fn(this.state);
  }

  update(mut: (draft: AppState) => void): void {
    const draft = structuredClone(this.state);
    mut(draft);
    this.state = draft;
    this.emit();
  }

  resetAll(): void {
    this.state = defaultState();
    this.emit();
  }
}

export const store = new Store();
