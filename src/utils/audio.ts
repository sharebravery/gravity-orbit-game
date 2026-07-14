// 轻量 WebAudio 合成音效,无外部音频文件。
// 首次在用户手势(点击/按键)中调用时自动创建并 resume AudioContext。

type WindowWithWebkit = Window & { webkitAudioContext?: typeof AudioContext };

class AudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  private ensure(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as WindowWithWebkit).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  setMuted(m: boolean) {
    this.muted = m;
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  launch() {
    this.tone(180, 0.22, 'triangle', 0.22);
    this.tone(90, 0.22, 'sine', 0.12);
  }

  collect() {
    this.tone(880, 0.1, 'sine', 0.2);
    this.tone(1320, 0.12, 'sine', 0.14, 0.05);
  }

  crash() {
    this.tone(120, 0.28, 'sawtooth', 0.2);
    this.tone(70, 0.3, 'square', 0.1, 0.02);
  }

  win() {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.2, 'triangle', 0.22, i * 0.12));
  }
}

export const audio = new AudioEngine();
