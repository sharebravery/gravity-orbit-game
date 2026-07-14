import Phaser from 'phaser';
import { WIDTH as W, HEIGHT as H } from '../constants';
import { audio } from '../utils/audio';

// ---------- 调参 ----------
const CFG = {
  G: 1,                  // 引力常数
  SOFTENING: 600,        // 软化项,避免靠近行星时引力爆炸
  MAX_ACCEL: 4000,
  MAX_SPEED: 900,
  MAX_AIM_DIST: 220,     // 拖拽最大有效距离(px)
  LAUNCH_POWER: 2.6,     // 拖拽距离 -> 发射速度
  BALL_RADIUS: 9,
  STAR_RADIUS: 11,
  PREDICT_STEPS: 150,    // 弹道预测步数
  PREDICT_DT: 1 / 120,   // 预测/物理子步长(秒)
  PLANET_MASS_K: 3000,   // mass ≈ radius^2 * k
  TRAIL_FREQ: 12,        // 尾迹发射间隔(ms)
};

const PLANET_COLORS = [0x5b8cff, 0xff5b9e, 0x5bffb0, 0xffb05b, 0xb05bff, 0x5bdcff];
const BALL_TINT = 0x8fe9ff;
const STAR_TINT = 0xffe066;
const PAD_TINT = 0x66ffcc;

interface Planet {
  x: number;
  y: number;
  radius: number;
  mass: number;
  color: number;
  core: Phaser.GameObjects.Arc;
  glow: Phaser.GameObjects.Image;
}

interface Star {
  x: number;
  y: number;
  collected: boolean;
  image: Phaser.GameObjects.Image;
}

type Phase = 'aiming' | 'flying' | 'won';

export class GameScene extends Phaser.Scene {
  private ball!: Phaser.GameObjects.Image;
  private ballVel = new Phaser.Math.Vector2();

  private planets: Planet[] = [];
  private stars: Star[] = [];
  private decor: Phaser.GameObjects.GameObject[] = [];
  private pad = { x: 90, y: H / 2 };

  private aimG!: Phaser.GameObjects.Graphics;
  private trailEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;
  private burstEmitter!: Phaser.GameObjects.Particles.ParticleEmitter;

  private phase: Phase = 'aiming';
  private aiming = false;
  private totalStars = 0;
  private collected = 0;
  private launches = 0;
  private startTime = 0;

  private hudText!: Phaser.GameObjects.Text;
  private winStatText!: Phaser.GameObjects.Text;
  private winGroup!: Phaser.GameObjects.Container;

  constructor() {
    super('GameScene');
  }

  create() {
    this.makeTextures();
    this.drawBackground();
    this.createEmitters();
    this.createUI();
    this.ball = this.add.image(this.pad.x, this.pad.y, 'glow')
      .setTint(BALL_TINT)
      .setScale(30 / 64)
      .setBlendMode('ADD')
      .setDepth(5);
    this.bindInput();
    this.startLevel();
  }

  // ---------- 纹理(零图片资源,全程序生成) ----------
  private makeTextures() {
    this.makeRadial('glow', 64);
    this.makeRadial('particle', 16);
    this.makeStarfield('starfield', W, H, 240);
    this.makeStarfield('starfield2', W, H, 90);
  }

  private makeRadial(key: string, size: number) {
    if (this.textures.exists(key)) return;
    const tex = this.textures.createCanvas(key, size, size);
    if (!tex) return;
    const ctx = tex.context;
    const c = size / 2;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.25, 'rgba(255,255,255,0.85)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.3)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    tex.refresh();
  }

  private makeStarfield(key: string, w: number, h: number, count: number) {
    if (this.textures.exists(key)) return;
    const tex = this.textures.createCanvas(key, w, h);
    if (!tex) return;
    const ctx = tex.context;
    for (let i = 0; i < count; i++) {
      const x = Math.random() * w;
      const y = Math.random() * h;
      const r = Math.random() * 1.3 + 0.2;
      const a = Math.random() * 0.6 + 0.2;
      ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    tex.refresh();
  }

  // ---------- 背景 ----------
  private drawBackground() {
    this.add.image(0, 0, 'starfield').setOrigin(0, 0).setAlpha(0.85);
    this.add.image(0, 0, 'starfield2').setOrigin(0, 0).setAlpha(0.6);
  }

  // ---------- 粒子发射器 ----------
  private createEmitters() {
    this.trailEmitter = this.add.particles(0, 0, 'particle', {
      speed: 0,
      lifespan: 420,
      scale: { start: 0.7, end: 0 },
      alpha: { start: 0.7, end: 0 },
      blendMode: 'ADD',
      tint: BALL_TINT,
      frequency: CFG.TRAIL_FREQ,
      emitting: false,
    });
    this.trailEmitter.setDepth(5);

    this.burstEmitter = this.add.particles(0, 0, 'particle', {
      speed: { min: 60, max: 220 },
      lifespan: 600,
      scale: { start: 0.9, end: 0 },
      alpha: { start: 1, end: 0 },
      blendMode: 'ADD',
      tint: STAR_TINT,
      emitting: false,
    });
    this.burstEmitter.setDepth(6);
  }

  // ---------- UI ----------
  private createUI() {
    this.aimG = this.add.graphics();
    this.aimG.setDepth(7);

    this.hudText = this.add.text(16, 12, '', {
      fontFamily: 'monospace',
      fontSize: '18px',
      color: '#cfe6ff',
    }).setDepth(20);

    this.add.text(W / 2, H - 18, '拖拽光球瞄准,松手发射    空格 召回    R 重开', {
      fontFamily: 'system-ui, sans-serif',
      fontSize: '13px',
      color: '#6f7fa3',
    }).setOrigin(0.5).setDepth(20);

    this.winGroup = this.add.container(0, 0).setDepth(30).setVisible(false);
    const veil = this.add.rectangle(0, 0, W, H, 0x05060f, 0.72).setOrigin(0, 0);
    const panel = this.add.rectangle(W / 2, H / 2, 420, 220, 0x101628, 0.95)
      .setStrokeStyle(2, 0x3a4a78);
    const title = this.add.text(W / 2, H / 2 - 60, '通关', {
      fontFamily: 'system-ui, sans-serif',
      fontSize: '34px',
      color: '#8fe9ff',
    }).setOrigin(0.5);
    this.winStatText = this.add.text(W / 2, H / 2 - 8, '', {
      fontFamily: 'monospace',
      fontSize: '18px',
      color: '#cfe6ff',
      align: 'center',
    }).setOrigin(0.5);
    const btn = this.add.text(W / 2, H / 2 + 58, '再来一局', {
      fontFamily: 'system-ui, sans-serif',
      fontSize: '20px',
      color: '#05060f',
      backgroundColor: '#8fe9ff',
      padding: { x: 22, y: 10 },
    }).setOrigin(0.5).setInteractive({ useHandCursor: true });
    btn.on('pointerup', () => this.startLevel());
    this.winGroup.add([veil, panel, title, this.winStatText, btn]);
  }

  // ---------- 输入 ----------
  private bindInput() {
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      if (this.phase === 'won') return;
      if (this.phase === 'flying') {
        this.endLaunch();
        return;
      }
      this.aiming = true;
      this.drawAim(p);
    });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      if (this.aiming) this.drawAim(p);
    });
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      if (!this.aiming) return;
      this.aiming = false;
      this.tryLaunch(p);
    });
    this.input.keyboard?.on('keydown', (e: KeyboardEvent) => {
      if (e.code === 'KeyR') {
        e.preventDefault();
        this.startLevel();
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (this.phase === 'flying') this.endLaunch();
      }
    });
  }

  // ---------- 关卡 ----------
  private startLevel() {
    this.clearLevel();
    this.generateLevel();
    this.totalStars = this.stars.length;
    this.collected = 0;
    this.launches = 0;
    this.startTime = this.time.now;
    this.ballVel.set(0, 0);
    this.resetBallToPad();
    this.phase = 'aiming';
    this.aimG.clear();
    this.winGroup.setVisible(false);
    this.trailEmitter.stop();
    this.updateHUD();
  }

  private clearLevel() {
    for (const p of this.planets) {
      p.core.destroy();
      p.glow.destroy();
    }
    this.planets = [];
    for (const s of this.stars) s.image.destroy();
    this.stars = [];
    for (const o of this.decor) o.destroy();
    this.decor = [];
  }

  private generateLevel() {
    this.pad = { x: 90, y: H / 2 };
    this.createPad(this.pad.x, this.pad.y);

    // 行星:2-4 颗,避开发射台与彼此
    const planetCount = Phaser.Math.Between(2, 4);
    let tries = 0;
    while (this.planets.length < planetCount && tries < 400) {
      tries++;
      const radius = Phaser.Math.Between(26, 54);
      const x = Phaser.Math.Between(300, W - 90);
      const y = Phaser.Math.Between(90, H - 90);
      if (Phaser.Math.Distance.Between(x, y, this.pad.x, this.pad.y) < radius + 140) continue;
      let ok = true;
      for (const p of this.planets) {
        if (Phaser.Math.Distance.Between(x, y, p.x, p.y) < radius + p.radius + 80) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const mass = radius * radius * CFG.PLANET_MASS_K * Phaser.Math.FloatBetween(0.8, 1.4);
      const color = Phaser.Utils.Array.GetRandom(PLANET_COLORS);
      this.createPlanet(x, y, radius, mass, color);
    }

    // 星星:3-6 颗,避开行星/发射台/彼此
    const starCount = Phaser.Math.Between(3, 6);
    tries = 0;
    while (this.stars.length < starCount && tries < 600) {
      tries++;
      const x = Phaser.Math.Between(180, W - 60);
      const y = Phaser.Math.Between(60, H - 60);
      if (Phaser.Math.Distance.Between(x, y, this.pad.x, this.pad.y) < 90) continue;
      let ok = true;
      for (const p of this.planets) {
        if (Phaser.Math.Distance.Between(x, y, p.x, p.y) < p.radius + 44) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (const s of this.stars) {
        if (Phaser.Math.Distance.Between(x, y, s.x, s.y) < 80) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      this.createStar(x, y);
    }
  }

  private createPad(x: number, y: number) {
    const glow = this.add.image(x, y, 'glow')
      .setTint(PAD_TINT).setScale(54 / 64).setBlendMode('ADD').setAlpha(0.55);
    const ring = this.add.circle(x, y, 14, 0x000000, 0).setStrokeStyle(2, PAD_TINT, 0.9);
    this.tweens.add({ targets: glow, alpha: 0.3, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
    this.tweens.add({ targets: ring, scale: 1.25, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
    this.decor.push(glow, ring);
  }

  private createPlanet(x: number, y: number, radius: number, mass: number, color: number) {
    const glow = this.add.image(x, y, 'glow')
      .setTint(color).setScale((radius * 2.6) / 64).setBlendMode('ADD').setAlpha(0.5);
    const core = this.add.circle(x, y, radius, color, 1);
    core.setStrokeStyle(2, 0xffffff, 0.18);
    const hi = this.add.image(x - radius * 0.3, y - radius * 0.3, 'glow')
      .setTint(0xffffff).setScale(radius / 64).setBlendMode('ADD').setAlpha(0.5);
    this.decor.push(hi);
    this.planets.push({ x, y, radius, mass, color, core, glow });
  }

  private createStar(x: number, y: number) {
    const image = this.add.image(x, y, 'glow')
      .setTint(STAR_TINT).setScale(22 / 64).setBlendMode('ADD');
    this.tweens.add({
      targets: image,
      scale: 26 / 64,
      alpha: 0.75,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.inOut',
    });
    this.stars.push({ x, y, collected: false, image });
  }

  private resetBallToPad() {
    this.ball.setPosition(this.pad.x, this.pad.y);
    this.ballVel.set(0, 0);
  }

  // ---------- 瞄准与发射 ----------
  private getLaunchVel(p: Phaser.Input.Pointer): Phaser.Math.Vector2 {
    const dx = this.ball.x - p.x;
    const dy = this.ball.y - p.y;
    const raw = Math.hypot(dx, dy);
    if (raw < 1) return new Phaser.Math.Vector2();
    const len = Math.min(raw, CFG.MAX_AIM_DIST);
    const speed = len * CFG.LAUNCH_POWER;
    return new Phaser.Math.Vector2((dx / raw) * speed, (dy / raw) * speed);
  }

  private drawAim(p: Phaser.Input.Pointer) {
    this.aimG.clear();
    const dx = this.ball.x - p.x;
    const dy = this.ball.y - p.y;
    const raw = Math.hypot(dx, dy);
    if (raw < 4) return;
    const len = Math.min(raw, CFG.MAX_AIM_DIST);
    const dirx = dx / raw;
    const diry = dy / raw;
    const power = len / CFG.MAX_AIM_DIST; // 0..1

    // 橡皮筋拖拽线
    this.aimG.lineStyle(2, 0x3a4a78, 0.8);
    this.aimG.lineBetween(this.ball.x, this.ball.y, p.x, p.y);

    // 预测弹道(渐隐虚点,颜色随力度从青转红)
    const vel = this.getLaunchVel(p);
    const pts = this.simulate(this.ball.x, this.ball.y, vel.x, vel.y);
    const col = Phaser.Display.Color.GetColor(
      Math.round(120 + 135 * power),
      Math.round(233 - 120 * power),
      Math.round(255 - 150 * power),
    );
    for (let i = 0; i < pts.length; i++) {
      const a = 0.85 * (1 - i / pts.length);
      this.aimG.fillStyle(col, a);
      this.aimG.fillCircle(pts[i].x, pts[i].y, 2.4);
    }

    // 发射方向箭头
    const arrowLen = 18 + power * 46;
    const ax = this.ball.x + dirx * arrowLen;
    const ay = this.ball.y + diry * arrowLen;
    this.aimG.lineStyle(3, 0x8fe9ff, 0.95);
    this.aimG.lineBetween(this.ball.x, this.ball.y, ax, ay);
    const ang = Math.atan2(diry, dirx);
    this.aimG.beginPath();
    this.aimG.moveTo(ax, ay);
    this.aimG.lineTo(ax - Math.cos(ang - 0.5) * 10, ay - Math.sin(ang - 0.5) * 10);
    this.aimG.moveTo(ax, ay);
    this.aimG.lineTo(ax - Math.cos(ang + 0.5) * 10, ay - Math.sin(ang + 0.5) * 10);
    this.aimG.strokePath();
  }

  // 弹道预测:与真实物理用同一套公式和子步长,保证虚线贴合实际轨迹
  private simulate(x: number, y: number, vx: number, vy: number): { x: number; y: number }[] {
    const pts: { x: number; y: number }[] = [];
    let px = x, py = y, pvx = vx, pvy = vy;
    for (let i = 0; i < CFG.PREDICT_STEPS; i++) {
      let ax = 0, ay = 0;
      for (const p of this.planets) {
        const dx = p.x - px, dy = p.y - py;
        const distSq = dx * dx + dy * dy + CFG.SOFTENING;
        const inv = 1 / Math.sqrt(distSq);
        let a = (CFG.G * p.mass) / distSq;
        if (a > CFG.MAX_ACCEL) a = CFG.MAX_ACCEL;
        ax += dx * inv * a;
        ay += dy * inv * a;
      }
      pvx += ax * CFG.PREDICT_DT;
      pvy += ay * CFG.PREDICT_DT;
      const sp = Math.hypot(pvx, pvy);
      if (sp > CFG.MAX_SPEED) {
        pvx = (pvx / sp) * CFG.MAX_SPEED;
        pvy = (pvy / sp) * CFG.MAX_SPEED;
      }
      px += pvx * CFG.PREDICT_DT;
      py += pvy * CFG.PREDICT_DT;
      if (px < -40 || px > W + 40 || py < -40 || py > H + 40) break;
      let hit = false;
      for (const p of this.planets) {
        if ((p.x - px) ** 2 + (p.y - py) ** 2 < (p.radius + CFG.BALL_RADIUS) ** 2) {
          hit = true;
          break;
        }
      }
      if (hit) break;
      if (i % 2 === 0) pts.push({ x: px, y: py });
    }
    return pts;
  }

  private tryLaunch(p: Phaser.Input.Pointer) {
    const vel = this.getLaunchVel(p);
    if (vel.length() < 30) {
      this.aimG.clear();
      return;
    }
    this.ballVel.copy(vel);
    this.phase = 'flying';
    this.launches++;
    this.trailEmitter.start();
    this.aimG.clear();
    audio.launch();
    this.updateHUD();
  }

  // ---------- 主循环 ----------
  update(_time: number, delta: number) {
    if (this.phase !== 'flying') return;

    // 子步长积分,与弹道预测一致,保证轨道稳定且贴合虚线
    let dt = Math.min(delta / 1000, 0.05);
    const steps = Math.max(1, Math.ceil(dt / CFG.PREDICT_DT));
    const sdt = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.stepPhysics(sdt);
    }

    this.trailEmitter.setPosition(this.ball.x, this.ball.y);
    this.checkCollisions();

    if (this.ball.x < -40 || this.ball.x > W + 40 || this.ball.y < -40 || this.ball.y > H + 40) {
      this.endLaunch();
    }
  }

  private stepPhysics(dt: number) {
    let ax = 0, ay = 0;
    for (const p of this.planets) {
      const dx = p.x - this.ball.x, dy = p.y - this.ball.y;
      const distSq = dx * dx + dy * dy + CFG.SOFTENING;
      const inv = 1 / Math.sqrt(distSq);
      let a = (CFG.G * p.mass) / distSq;
      if (a > CFG.MAX_ACCEL) a = CFG.MAX_ACCEL;
      ax += dx * inv * a;
      ay += dy * inv * a;
    }
    this.ballVel.x += ax * dt;
    this.ballVel.y += ay * dt;
    const sp = Math.hypot(this.ballVel.x, this.ballVel.y);
    if (sp > CFG.MAX_SPEED) {
      this.ballVel.x = (this.ballVel.x / sp) * CFG.MAX_SPEED;
      this.ballVel.y = (this.ballVel.y / sp) * CFG.MAX_SPEED;
    }
    this.ball.x += this.ballVel.x * dt;
    this.ball.y += this.ballVel.y * dt;
  }

  private checkCollisions() {
    for (const s of this.stars) {
      if (s.collected) continue;
      if (Phaser.Math.Distance.Between(this.ball.x, this.ball.y, s.x, s.y) < CFG.STAR_RADIUS + CFG.BALL_RADIUS) {
        this.collectStar(s);
      }
    }
    for (const p of this.planets) {
      if (Phaser.Math.Distance.Between(this.ball.x, this.ball.y, p.x, p.y) < p.radius + CFG.BALL_RADIUS) {
        this.crashBall();
        return;
      }
    }
  }

  private collectStar(s: Star) {
    s.collected = true;
    s.image.setVisible(false);
    this.burstEmitter.emitParticleAt(s.x, s.y, 18);
    this.cameras.main.shake(80, 0.003);
    audio.collect();
    this.collected++;
    this.updateHUD();
    if (this.collected >= this.totalStars) this.win();
  }

  private crashBall() {
    this.cameras.main.shake(160, 0.006);
    this.burstEmitter.emitParticleAt(this.ball.x, this.ball.y, 14);
    audio.crash();
    this.endLaunch();
  }

  private endLaunch() {
    if (this.phase !== 'flying') return;
    this.phase = 'aiming';
    this.trailEmitter.stop();
    this.resetBallToPad();
    this.aimG.clear();
  }

  private win() {
    this.phase = 'won';
    this.trailEmitter.stop();
    this.ballVel.set(0, 0);
    const elapsed = (this.time.now - this.startTime) / 1000;
    this.winStatText.setText(
      `星星  ${this.collected}/${this.totalStars}\n发射  ${this.launches} 次\n用时  ${elapsed.toFixed(1)} 秒`,
    );
    this.winGroup.setVisible(true);
    audio.win();
  }

  private updateHUD() {
    this.hudText.setText(`星星 ${this.collected}/${this.totalStars}    发射 ${this.launches}`);
  }
}
