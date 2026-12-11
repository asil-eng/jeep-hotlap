// Procedural engine / tyre / surface audio with WebAudio (no sample files needed).
export class CarAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.55;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp); comp.connect(ctx.destination);

    // engine: sawtooth + sub square through a resonant low-pass, plus a little distortion
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.Q.value = 2.5;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    const shaper = ctx.createWaveShaper(); shaper.curve = makeDistortion(6);
    this.osc1 = ctx.createOscillator(); this.osc1.type = 'sawtooth';
    this.osc2 = ctx.createOscillator(); this.osc2.type = 'square';
    this.osc3 = ctx.createOscillator(); this.osc3.type = 'triangle';
    const g1 = ctx.createGain(); g1.gain.value = 0.5;
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    const g3 = ctx.createGain(); g3.gain.value = 0.35;
    this.osc1.connect(g1); this.osc2.connect(g2); this.osc3.connect(g3);
    g1.connect(shaper); g2.connect(shaper); g3.connect(shaper);
    shaper.connect(this.engFilter); this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
    this.osc1.start(); this.osc2.start(); this.osc3.start();

    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const mkNoise = () => { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.start(); return s; };

    // tyre squeal: tonal triangle with vibrato + band-passed noise
    this.sqGain = ctx.createGain(); this.sqGain.gain.value = 0;
    this.sqOsc = ctx.createOscillator(); this.sqOsc.type = 'triangle'; this.sqOsc.frequency.value = 720;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 7; const lfoG = ctx.createGain(); lfoG.gain.value = 25;
    lfo.connect(lfoG); lfoG.connect(this.sqOsc.frequency); lfo.start();
    const sqBand = ctx.createBiquadFilter(); sqBand.type = 'bandpass'; sqBand.frequency.value = 1100; sqBand.Q.value = 3;
    const sqOscG = ctx.createGain(); sqOscG.gain.value = 0.18;
    this.sqOsc.connect(sqOscG); sqOscG.connect(this.sqGain);
    mkNoise().connect(sqBand); sqBand.connect(this.sqGain);
    this.sqGain.connect(this.master); this.sqOsc.start();

    // surface rumble (grass / gravel / kerbs)
    this.rumbleGain = ctx.createGain(); this.rumbleGain.gain.value = 0;
    this.rumbleFilter = ctx.createBiquadFilter(); this.rumbleFilter.type = 'lowpass'; this.rumbleFilter.frequency.value = 300;
    mkNoise().connect(this.rumbleFilter); this.rumbleFilter.connect(this.rumbleGain); this.rumbleGain.connect(this.master);

    // wind
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    const wf = ctx.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 600; wf.Q.value = 0.5;
    mkNoise().connect(wf); wf.connect(this.windGain); this.windGain.connect(this.master);

    // impacts
    this.noiseBuf = noise;
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }

  update(car, paused) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, tc = 0.03;
    if (paused) {
      this.engGain.gain.setTargetAtTime(0, t, 0.1); this.sqGain.gain.setTargetAtTime(0, t, 0.1);
      this.rumbleGain.gain.setTargetAtTime(0, t, 0.1); this.windGain.gain.setTargetAtTime(0, t, 0.1);
      return;
    }
    const rpm = car.rpm, thr = car.throttleEff;
    const f0 = rpm / 60 * 3; // V6 firing frequency
    this.osc1.frequency.setTargetAtTime(f0, t, tc);
    this.osc2.frequency.setTargetAtTime(f0 * 0.5, t, tc);
    this.osc3.frequency.setTargetAtTime(f0 * 1.5, t, tc);
    this.engFilter.frequency.setTargetAtTime(250 + rpm * 0.25 + thr * 1800, t, tc);
    this.engGain.gain.setTargetAtTime(0.16 + thr * 0.16 + rpm / 60000, t, tc);

    const speed = car.vel.length();
    let slip = 0, rumble = 0, contacts = 0;
    for (const w of car.wheels) {
      if (!w.contact) continue; contacts++;
      const s = Math.max(0, (w.slip - 0.75) * 1.4) + w.slipLong * 0.8;
      slip = Math.max(slip, Math.min(1, s));
      rumble += w.rumble || 0;
    }
    const sqv = speed > 3 && contacts ? slip * 0.35 * Math.min(1, speed / 10) : 0;
    this.sqGain.gain.setTargetAtTime(sqv, t, 0.05);
    this.sqOsc.frequency.setTargetAtTime(650 + slip * 200, t, 0.1);
    this.rumbleGain.gain.setTargetAtTime(Math.min(0.6, rumble / 4 * Math.min(1, speed / 15) * 0.6), t, 0.05);
    this.rumbleFilter.frequency.setTargetAtTime(120 + speed * 6, t, 0.1);
    this.windGain.gain.setTargetAtTime(Math.min(0.25, speed * speed / 12000), t, 0.1);
  }

  beep(freq, dur = 0.18, vol = 0.35) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = freq;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.setValueAtTime(vol, t + dur - 0.03); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(f); f.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }

  impact(strength) {
    if (!this.ctx || strength < 0.05) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    const g = ctx.createGain(); g.gain.setValueAtTime(Math.min(1, strength), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(t, Math.random()); s.stop(t + 0.4);
  }
}

function makeDistortion(k) {
  const n = 1024, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i * 2 / n - 1; c[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
  return c;
}
