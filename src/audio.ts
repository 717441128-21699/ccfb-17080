import { getTrack } from './core/tracks.ts';
import type { TrackDef } from './types.ts';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** 极简 WebAudio 合成器：旋律方波+滤波，鼓点噪声+低频正弦 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private scheduled: number[] = [];
  private startedAt = 0;
  private track: TrackDef | null = null;
  private nextNoteIdx = 0;
  private timer: number | null = null;
  private running = false;
  muted = false;

  ensure(): void {
    if (this.ctx) return;
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);
    this.musicGain = this.ctx.createGain();
    this.musicGain.gain.value = 0.35;
    this.musicGain.connect(this.master);
    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = 0.8;
    this.sfxGain.connect(this.master);
  }

  async resume(): Promise<void> {
    this.ensure();
    if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05);
    }
  }

  startMusic(trackId: string, delaySec = 0): void {
    this.ensure();
    void this.resume();
    this.stopMusic();
    this.track = getTrack(trackId);
    this.startedAt = this.ctx!.currentTime + 0.08 + Math.max(0, delaySec);
    this.nextNoteIdx = 0;
    this.running = true;
    this.pump();
  }

  stopMusic(): void {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.scheduled = [];
  }

  get musicTime(): number {
    if (!this.ctx || !this.running) return 0;
    return this.ctx.currentTime - this.startedAt;
  }

  private pump = (): void => {
    if (!this.ctx || !this.track || !this.running) return;
    const beatDur = 60 / this.track.bpm;
    const horizon = 0.6;
    const now = this.ctx.currentTime;
    while (this.nextNoteIdx < this.track.melody.length) {
      const [beat, midi] = this.track.melody[this.nextNoteIdx];
      const when = this.startedAt + beat * beatDur;
      if (when > now + horizon) break;
      if (midi >= 0 && when >= now - 0.05) this.playTone(midiToFreq(midi), when, beatDur * 0.9);
      this.nextNoteIdx++;
    }
    // 鼓点：每次 pump 检查未来窗口内的鼓
    for (const beat of this.track.drumBeats) {
      const when = this.startedAt + beat * beatDur;
      const token = Math.round(when * 100);
      if (when > now && when < now + horizon && !this.scheduled.includes(token)) {
        this.scheduled.push(token);
        this.playKick(when);
      }
    }
    if (this.scheduled.length > 200) this.scheduled.splice(0, 100);
    if (this.timer === null) this.timer = window.setInterval(this.pump, 120);
  };

  private playTone(freq: number, when: number, dur: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, when);
    filter.frequency.exponentialRampToValueAtTime(600, when + dur);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.28, when + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain!);
    osc.start(when);
    osc.stop(when + dur + 0.05);
  }

  private playKick(when: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, when);
    osc.frequency.exponentialRampToValueAtTime(42, when + 0.12);
    gain.gain.setValueAtTime(0.5, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.22);
    osc.connect(gain);
    gain.connect(this.musicGain!);
    osc.start(when);
    osc.stop(when + 0.25);
  }

  /** 发射"咻"声：上扬滑音 + 噪声 */
  playLaunch(): void {
    this.ensure();
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(900, t + 0.7);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.12, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 700;
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(t);
    osc.stop(t + 0.85);
  }

  /** 爆炸轰鸣：低频正弦下坠 + 白噪声爆开，口径越大越沉 */
  playBurst(caliber: number): void {
    this.ensure();
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const scale = caliber / 6;
    // 低频 body
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(90 * scale, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.5);
    og.gain.setValueAtTime(0.55 * Math.min(1.2, scale), t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    osc.connect(og);
    og.connect(this.sfxGain!);
    osc.start(t);
    osc.stop(t + 1);
    // 噪声 crack
    const len = Math.floor(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const nf = ctx.createBiquadFilter();
    nf.type = 'lowpass';
    nf.frequency.value = 1800;
    const ng = ctx.createGain();
    ng.gain.value = 0.35;
    noise.connect(nf);
    nf.connect(ng);
    ng.connect(this.sfxGain!);
    noise.start(t);
  }

  /** 哑弹闷响 */
  playDud(): void {
    this.ensure();
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 70;
    g.gain.setValueAtTime(0.25, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(g);
    g.connect(this.sfxGain!);
    osc.start(t);
    osc.stop(t + 0.3);
  }
}

export const audio = new AudioEngine();
