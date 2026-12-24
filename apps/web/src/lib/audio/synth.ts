/**
 * Original procedural sounds (A3/A4/A2): every sound in HydroGrid AI is generated here from oscillators and filtered
 * noise. No recordings, downloads or CDN. Equipment sounds are representative textures driven by engine levels;
 * they do not model measured acoustics, RPM or machine health.
 */
import type { LoopKind } from './mixPlan.ts';

export interface NoiseBank { white: AudioBuffer; pink: AudioBuffer; brown: AudioBuffer }

/** Two seconds of each noise colour (generated once per AudioContext; a few milliseconds of work). */
export function makeNoise(ctx: BaseAudioContext): NoiseBank {
  const len = Math.floor(ctx.sampleRate * 2);
  const mk = (fill: (d: Float32Array) => void) => { const b = ctx.createBuffer(1, len, ctx.sampleRate); fill(b.getChannelData(0)); return b; };
  const white = mk(d => { for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; });
  const pink = mk(d => {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
  });
  const brown = mk(d => { let last = 0; for (let i = 0; i < d.length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; } });
  // Fade the buffer ends into each other so the loop point is seamless.
  for (const b of [white, pink, brown]) {
    const d = b.getChannelData(0), n = Math.floor(ctx.sampleRate * 0.05);
    for (let i = 0; i < n; i++) { const k = i / n; const a = d[i], z = d[d.length - n + i]; d[i] = a * k + z * (1 - k); }
  }
  return { white, pink, brown };
}

export interface LoopVoice { set(level: number): void; stop(at: number): void }

/** Build one loop recipe feeding `out`. `set(level)` moves filters/pitch smoothly with the engine level (0–1). */
export function createLoop(ctx: AudioContext, kind: LoopKind, out: AudioNode, noise: NoiseBank): LoopVoice {
  const nodes: AudioScheduledSourceNode[] = [];
  const t0 = ctx.currentTime;
  const src = (buf: AudioBuffer) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = Math.random(); nodes.push(s); s.start(t0, Math.random() * 1.5); return s; };
  const osc = (type: OscillatorType, f: number) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; nodes.push(o); o.start(t0); return o; };
  const filt = (type: BiquadFilterType, f: number, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
  const gain = (g: number) => { const n = ctx.createGain(); n.gain.value = g; return n; };
  const lfo = (rate: number, depth: number, target: AudioParam) => { const o = osc('sine', rate); const g = gain(depth); o.connect(g).connect(target); };
  const ramp = (p: AudioParam, v: number) => p.setTargetAtTime(v, ctx.currentTime, 0.4);
  const chain = (...n: AudioNode[]) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
  let set: (l: number) => void = () => {};

  switch (kind) {
    case 'rain': {
      const lp = filt('lowpass', 3000), hiss = gain(0.12);
      chain(src(noise.pink), filt('highpass', 450), lp, out);
      chain(src(noise.white), filt('bandpass', 6500, 0.8), hiss, out);
      set = l => { ramp(lp.frequency, 2200 + l * 6000); ramp(hiss.gain, 0.05 + l * 0.18); };
      break;
    }
    case 'river': {
      const g = gain(0.8), lp = filt('lowpass', 650);
      chain(src(noise.brown), lp, g, out); lfo(0.11, 0.18, g.gain);
      chain(src(noise.pink), filt('bandpass', 1400, 1.4), gain(0.06), out);
      set = l => ramp(lp.frequency, 450 + l * 700);
      break;
    }
    case 'spill': {
      const lp = filt('lowpass', 1800);
      chain(src(noise.brown), filt('highpass', 60), gain(0.9), out);
      chain(src(noise.pink), filt('bandpass', 700, 0.5), lp, gain(0.7), out);
      set = l => ramp(lp.frequency, 1200 + l * 3200);
      break;
    }
    case 'waves': {
      // Wind-driven waves on open water: a low swell body, a breaking wash on each crest and fine lapping. The swell
      // rate, depth and brightness rise with the sea state (level 0 calm … 1 rough).
      const body = gain(0.4), lp = filt('lowpass', 500), wash = gain(0.02), bp = filt('bandpass', 2200, 0.6), lap = gain(0.05);
      chain(src(noise.brown), lp, body, out);
      chain(src(noise.pink), bp, wash, out);
      chain(src(noise.white), filt('highpass', 4000), filt('lowpass', 9000), lap, out);
      const swell = osc('sine', 0.16), depthBody = gain(0.25), depthWash = gain(0.02);
      swell.connect(depthBody).connect(body.gain); swell.connect(depthWash).connect(wash.gain);
      const chop = osc('sine', 1.3), depthLap = gain(0.02); chop.connect(depthLap).connect(lap.gain);
      set = l => {
        ramp(swell.frequency, 0.12 + l * 0.3); ramp(lp.frequency, 380 + l * 1100); ramp(body.gain, 0.3 + l * 0.45); ramp(depthBody.gain, 0.12 + l * 0.4);
        ramp(wash.gain, 0.01 + l * 0.22); ramp(depthWash.gain, 0.01 + l * 0.22); ramp(bp.frequency, 1500 + l * 1800);
        ramp(lap.gain, 0.03 + l * 0.05); ramp(chop.frequency, 0.9 + l * 1.6); ramp(depthLap.gain, 0.01 + l * 0.04);
      };
      break;
    }
    case 'reservoir': {
      const g = gain(0.6);
      chain(src(noise.brown), filt('lowpass', 320), g, out); lfo(0.07, 0.35, g.gain);
      break;
    }
    case 'turbine': {
      const whine = osc('sine', 260), wg = gain(0.035);
      chain(whine, wg, out);
      chain(src(noise.brown), filt('lowpass', 170), gain(0.9), out);
      chain(osc('sawtooth', 50), filt('lowpass', 260), gain(0.05), out); // 50 Hz grid hum of the generator
      chain(osc('sine', 100), gain(0.06), out);
      set = l => { ramp(whine.frequency, 200 + l * 260); ramp(wg.gain, 0.015 + l * 0.04); };
      break;
    }
    case 'penstock': {
      const lp = filt('lowpass', 500);
      chain(src(noise.brown), filt('bandpass', 260, 0.7), lp, gain(0.8), out);
      set = l => ramp(lp.frequency, 380 + l * 600);
      break;
    }
    case 'inverter': {
      const g = gain(0.012);
      chain(osc('sine', 3150), g, out);
      chain(osc('triangle', 100), gain(0.03), out);
      chain(src(noise.pink), filt('bandpass', 5200, 6), gain(0.05), out);
      set = l => ramp(g.gain, 0.006 + l * 0.014);
      break;
    }
    case 'transformer': {
      // Magnetostriction hum at twice the 50 Hz grid frequency with harmonics; loading raises the upper harmonics.
      const h3 = gain(0.08), h4 = gain(0.04);
      chain(osc('sine', 100), gain(0.22), out);
      chain(osc('sine', 200), gain(0.1), out);
      chain(osc('sine', 300), h3, out);
      chain(osc('sine', 400), h4, out);
      set = l => { ramp(h3.gain, 0.04 + l * 0.08); ramp(h4.gain, 0.015 + l * 0.05); };
      break;
    }
    case 'pump': {
      const lp = filt('lowpass', 240), bp = gain(0.25);
      chain(osc('sawtooth', 24.5), lp, gain(0.18), out); // blade-pass ripple (representative)
      chain(osc('sine', 100), gain(0.07), out);
      chain(src(noise.pink), filt('bandpass', 900, 1.1), bp, out);
      set = l => { ramp(lp.frequency, 180 + l * 220); ramp(bp.gain, 0.12 + l * 0.25); };
      break;
    }
    case 'delivery': {
      const g = gain(0.5);
      chain(src(noise.pink), filt('bandpass', 750, 1.3), g, out); lfo(0.3, 0.1, g.gain);
      break;
    }
    case 'tank': {
      const g = gain(0.6);
      chain(src(noise.brown), filt('bandpass', 480, 0.9), g, out); lfo(0.55, 0.25, g.gain);
      break;
    }
  }
  return {
    set,
    stop: at => { for (const n of nodes) { try { n.stop(at); } catch { /* already stopped */ } } },
  };
}

/** A note of a transient pattern: start offset (s), duration (s), frequency (Hz). */
export interface Note { t: number; d: number; f: number; type?: OscillatorType; g?: number; f2?: number }

/** Play a short pattern with soft attack/release envelopes; returns the end time and a stop function. */
export function playNotes(ctx: AudioContext, out: AudioNode, notes: Note[], peak = 0.5): { end: number; stop: () => void } {
  const t0 = ctx.currentTime + 0.02;
  const oscs: OscillatorNode[] = [];
  let end = t0;
  for (const n of notes) {
    const o = ctx.createOscillator(); o.type = n.type ?? 'sine'; o.frequency.setValueAtTime(n.f, t0 + n.t);
    if (n.f2) o.frequency.linearRampToValueAtTime(n.f2, t0 + n.t + n.d);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    const g = ctx.createGain(); const p = peak * (n.g ?? 1);
    g.gain.setValueAtTime(0, t0 + n.t);
    g.gain.linearRampToValueAtTime(p, t0 + n.t + Math.min(0.02, n.d / 4));
    g.gain.setTargetAtTime(0, t0 + n.t + n.d * 0.6, n.d * 0.18);
    o.connect(lp).connect(g).connect(out);
    o.start(t0 + n.t); o.stop(t0 + n.t + n.d + 0.3);
    oscs.push(o); end = Math.max(end, t0 + n.t + n.d + 0.3);
  }
  return { end, stop: () => { for (const o of oscs) { try { o.stop(); } catch { /* done */ } } } };
}

/** Illustrative thunder: a long low noise burst (only with the explicit illustrative option and heavy rain). */
export function thunder(ctx: AudioContext, out: AudioNode, noise: NoiseBank) {
  const s = ctx.createBufferSource(); s.buffer = noise.brown; s.loop = true;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 140;
  const g = ctx.createGain(); const t = ctx.currentTime;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9, t + 0.25); g.gain.setTargetAtTime(0, t + 0.8, 1.1);
  s.connect(lp).connect(g).connect(out); s.start(t); s.stop(t + 6);
}
