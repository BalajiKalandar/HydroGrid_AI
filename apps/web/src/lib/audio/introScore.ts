/**
 * Intro score (cinematic soundtrack for the 3D opening). Entirely procedural, in the app's single AudioContext:
 * a dark D-minor storm (wind, a distant thunder bed, heavy strikes on every lightning flash, rain) that turns to
 * D major the moment runoff reaches the project area: a rising chime, then a warm piano-like melody with echo (one
 * motif per chapter) over the pad and sub bass, a soft beat once the turbines run, river rush, turbine spin-up,
 * electrical shimmer and crackle, a "life" arpeggio as water reaches the farms, a pump heartbeat on the return,
 * chapter booms, risers into the reveals and a long final D.
 * It follows the story clock (`update(t, playing)`), so pause, chapter jumps and Skip stay in sync. Illustrative
 * sound design, not recordings or measurements.
 */
import { CHAPTERS, STARTS, chapterAt, levels, progress } from '../introStory.ts';
import type { NoiseBank } from './synth.ts';

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
/**
 * Pad voicing (5 voices) and bass per chapter, MIDI notes. The storm is D minor (Dm, Bb); when the water reaches the
 * project area the harmony turns to D major (Bb → D) and stays bright: D, A, Bm, G, A, D.
 */
const CHORDS: { pad: number[]; bass: number }[] = [
  { pad: [50, 57, 62, 64, 69], bass: 38 }, // clouds   Dm(add9)
  { pad: [50, 58, 62, 65, 70], bass: 34 }, // rain     Bb/D
  { pad: [50, 57, 62, 66, 69], bass: 38 }, // runoff   D
  { pad: [52, 57, 61, 64, 69], bass: 45 }, // generate A
  { pad: [50, 54, 59, 62, 66], bass: 47 }, // transmit Bm
  { pad: [50, 55, 59, 62, 67], bass: 43 }, // supply   G
  { pad: [52, 57, 61, 64, 69], bass: 45 }, // return   A
  { pad: [57, 62, 66, 69, 74], bass: 38 }, // overview D
];
/** Melody, one 16-step (eighth-note) motif per chapter from runoff on; 0 = rest. D major, 96 BPM. */
const EIGHTH = 60 / 96 / 2;
const MELODY: (number[] | null)[] = [
  null, null,
  [69, 0, 74, 0, 78, 76, 74, 0, 81, 0, 78, 0, 76, 0, 74, 0],   // runoff: the theme
  [76, 0, 81, 0, 85, 0, 83, 81, 76, 0, 81, 0, 83, 85, 81, 0],  // generate
  [78, 0, 74, 0, 71, 0, 74, 78, 83, 0, 81, 0, 78, 0, 74, 0],   // transmit
  [79, 0, 83, 0, 86, 0, 83, 81, 79, 0, 74, 0, 79, 81, 83, 0],  // supply
  [69, 73, 76, 81, 0, 85, 0, 88, 76, 81, 85, 0, 83, 0, 81, 0], // return: climbing
  [86, 0, 81, 0, 78, 0, 81, 0, 86, 0, 0, 0, 0, 0, 0, 0],       // overview: resolve on a long D
];
const RUNOFF = CHAPTERS.findIndex(c => c.id === 'runoff');
const GENERATE = CHAPTERS.findIndex(c => c.id === 'generate');
const OVERVIEW = CHAPTERS.findIndex(c => c.id === 'overview');
const RISERS = ['generate', 'overview'].map(id => CHAPTERS.findIndex(c => c.id === id));

function impulse(ctx: BaseAudioContext, seconds = 3.6, decay = 2.6) {
  const len = Math.floor(ctx.sampleRate * seconds), b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay;
  }
  return b;
}

export class IntroScore {
  private nodes: AudioScheduledSourceNode[] = [];
  private out: GainNode;
  private gate: GainNode;
  private reverb: ConvolverNode;
  private wet: GainNode;
  private padFilter: BiquadFilterNode;
  private padOsc: OscillatorNode[] = [];
  private bassOsc: OscillatorNode;
  private layer: Record<'wind' | 'rumble' | 'rain' | 'river' | 'hum' | 'shimmer' | 'pad' | 'bass', GainNode>;
  private echo: DelayNode;
  private seqStart = 0;
  private seqStep = 0;
  private humOsc: OscillatorNode[] = [];
  private chapter = -1;
  private lastFlash = 0;
  private nextArp = 0;
  private arpStep = 0;
  private risen = new Set<number>();
  private stopped = false;

  constructor(private ctx: AudioContext, destination: AudioNode, private noise: NoiseBank) {
    const now = ctx.currentTime;
    this.gate = this.gain(1); this.gate.connect(destination);
    this.out = this.gain(0); this.out.connect(this.gate);
    this.out.gain.setTargetAtTime(0.9, now, 0.6);
    this.reverb = ctx.createConvolver(); this.reverb.buffer = impulse(ctx);
    this.wet = this.gain(0.55); this.reverb.connect(this.wet).connect(this.out);
    const layer = (g: number, send = 0.3) => { const n = this.gain(g); n.connect(this.out); if (send) { const s = this.gain(send); n.connect(s).connect(this.reverb); } return n; };
    this.layer = { wind: layer(0, 0.4), rumble: layer(0, 0.3), rain: layer(0, 0.15), river: layer(0, 0.2), hum: layer(0, 0.25), shimmer: layer(0, 0.6), pad: layer(0, 0.7), bass: layer(0, 0.2) };

    // Pad: five voices, two detuned oscillators each, through one lowpass and a slow breathing LFO.
    this.padFilter = this.filter('lowpass', 420, 0.9); this.padFilter.connect(this.layer.pad);
    const breathe = this.osc('sine', 0.09); const depth = this.gain(160); breathe.connect(depth).connect(this.padFilter.frequency);
    CHORDS[0].pad.forEach((m, i) => {
      const pan = ctx.createStereoPanner(); pan.pan.value = -0.6 + i * 0.3; pan.connect(this.padFilter);
      for (const [type, cents] of [['sawtooth', -7], ['triangle', 6]] as const) {
        const o = this.osc(type, hz(m)); o.detune.value = cents; const g = this.gain(type === 'sawtooth' ? 0.05 : 0.08); o.connect(g).connect(pan); this.padOsc.push(o);
      }
    });
    this.bassOsc = this.osc('sine', hz(CHORDS[0].bass)); this.bassOsc.connect(this.layer.bass);

    // Wind: band-passed pink noise with a slow sweep.
    const wind = this.filter('bandpass', 650, 0.8); this.loop(noise.pink).connect(wind).connect(this.layer.wind);
    const sweep = this.osc('sine', 0.07); const sweepDepth = this.gain(380); sweep.connect(sweepDepth).connect(wind.frequency);
    // Distant thunder bed: very low brown noise with two slow, uneven swells.
    const rumble = this.gain(0.7); this.loop(noise.brown).connect(this.filter('lowpass', 140)).connect(rumble).connect(this.layer.rumble);
    [[0.13, 0.35], [0.31, 0.2]].forEach(([f, d]) => { const o = this.osc('sine', f); const g = this.gain(d); o.connect(g).connect(rumble.gain); });
    // Melody echo: dotted-eighth feedback delay into the reverb.
    this.echo = ctx.createDelay(1.5); this.echo.delayTime.value = EIGHTH * 1.5;
    const fb = this.gain(0.32), echoOut = this.gain(0.45);
    this.echo.connect(fb).connect(this.echo); this.echo.connect(this.filter('lowpass', 3200)).connect(echoOut);
    echoOut.connect(this.out); const es = this.gain(0.5); echoOut.connect(es).connect(this.reverb);
    // Rain: pink hiss plus a white sparkle band.
    this.loop(noise.pink).connect(this.filter('highpass', 500)).connect(this.filter('lowpass', 5200)).connect(this.layer.rain);
    const sparkle = this.gain(0.25); this.loop(noise.white).connect(this.filter('bandpass', 7200, 0.9)).connect(sparkle).connect(this.layer.rain);
    // River and penstock rush: low brown noise with a slow surge.
    const surge = this.gain(0.8); this.loop(noise.brown).connect(this.filter('lowpass', 700)).connect(surge).connect(this.layer.river);
    const surgeLfo = this.osc('sine', 0.13); const sd = this.gain(0.2); surgeLfo.connect(sd).connect(surge.gain);
    // Turbine hum: harmonic stack on D with a gentle amplitude flutter; pitch rises with spin-up.
    [[hz(38), 0.5], [hz(50), 0.35], [hz(57), 0.18], [hz(62), 0.08]].forEach(([f, g]) => { const o = this.osc('sine', f * 0.6); const n = this.gain(g); o.connect(n).connect(this.layer.hum); this.humOsc.push(o); });
    const flutter = this.osc('sine', 5.5); const fd = this.gain(0.12); flutter.connect(fd).connect(this.layer.hum.gain);
    // Electrical shimmer: high partials with tremolo.
    const trem = this.gain(0.5); [1760, 2217, 2637, 3520].forEach(f => this.osc('sine', f).connect(this.gain(0.2)).connect(trem));
    trem.connect(this.layer.shimmer); const tl = this.osc('sine', 9); const td = this.gain(0.45); tl.connect(td).connect(trem.gain);

    this.nextArp = now + 0.5;
  }

  // ---------------------------------------------------------------- building blocks
  private gain(v: number) { const g = this.ctx.createGain(); g.gain.value = v; return g; }
  private filter(type: BiquadFilterType, f: number, q = 0.7) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  private osc(type: OscillatorType, f: number) { const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(); this.nodes.push(o); return o; }
  private loop(buf: AudioBuffer) { const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(0, Math.random() * 1.5); this.nodes.push(s); return s; }
  private level(g: GainNode, v: number, tau = 0.25) { g.gain.setTargetAtTime(v, this.ctx.currentTime, tau); }
  /** One-shot through the mix (and reverb); the source stops itself. */
  private shot(src: AudioScheduledSourceNode, chain: AudioNode, at: number, dur: number, send = 0.6) {
    chain.connect(this.out);
    if (send) { const s = this.gain(send); chain.connect(s).connect(this.reverb); }
    src.start(at); src.stop(at + dur + 0.1);
  }

  /** Cinematic boom: sub drop plus a dark noise thump. */
  private boom(at: number, size = 1) {
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(72, at); o.frequency.exponentialRampToValueAtTime(30, at + 2.4);
    const g = this.gain(0); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.55 * size, at + 0.02); g.gain.exponentialRampToValueAtTime(0.001, at + 2.6);
    o.connect(g); this.shot(o, g, at, 2.6, 0.5);
    const n = this.ctx.createBufferSource(); n.buffer = this.noise.brown;
    const lp = this.filter('lowpass', 260); const ng = this.gain(0); ng.gain.setValueAtTime(0.0001, at); ng.gain.linearRampToValueAtTime(0.5 * size, at + 0.03); ng.gain.exponentialRampToValueAtTime(0.001, at + 1.2);
    n.connect(lp).connect(ng); this.shot(n, ng, at, 1.2, 0.8);
  }

  /** Thunder: a crack, then a rolling low rumble that closes its filter; heavy strikes add a sub-bass punch. */
  private thunder(at: number, size = 1, heavy = false) {
    if (heavy) {
      const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(58, at); o.frequency.exponentialRampToValueAtTime(28, at + 2.2);
      const g = this.gain(0); g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(0.7 * size, at + 0.05); g.gain.exponentialRampToValueAtTime(0.001, at + 2.4);
      o.connect(g); this.shot(o, g, at, 2.4, 0.4);
    }
    const crack = this.ctx.createBufferSource(); crack.buffer = this.noise.white;
    const hp = this.filter('highpass', 1800); const cg = this.gain(0); cg.gain.setValueAtTime(0.35 * size, at); cg.gain.exponentialRampToValueAtTime(0.001, at + 0.18);
    crack.connect(hp).connect(cg); this.shot(crack, cg, at, 0.2, 0.9);
    const roll = this.ctx.createBufferSource(); roll.buffer = this.noise.brown; roll.loop = true;
    const len = heavy ? 5 : 3.6;
    const lp = this.filter('lowpass', heavy ? 1300 : 900); lp.frequency.setValueAtTime(heavy ? 1300 : 900, at + 0.1); lp.frequency.exponentialRampToValueAtTime(90, at + len - 0.4);
    const rg = this.gain(0); rg.gain.setValueAtTime(0.0001, at + 0.08); rg.gain.linearRampToValueAtTime(0.75 * size, at + 0.3);
    if (heavy) { rg.gain.linearRampToValueAtTime(0.45 * size, at + 1.1); rg.gain.linearRampToValueAtTime(0.65 * size, at + 1.6); }
    rg.gain.exponentialRampToValueAtTime(0.001, at + len);
    roll.connect(lp).connect(rg); this.shot(roll, rg, at + 0.08, len, 0.7);
  }

  /** Riser into a reveal: noise sweeping up and a gliding saw, peaking at `end`. */
  private riser(start: number, end: number) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noise.white; n.loop = true;
    const bp = this.filter('bandpass', 300, 1.2); bp.frequency.setValueAtTime(300, start); bp.frequency.exponentialRampToValueAtTime(6000, end);
    const g = this.gain(0); g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(0.22, end); g.gain.exponentialRampToValueAtTime(0.0001, end + 0.25);
    n.connect(bp).connect(g); this.shot(n, g, start, end - start + 0.3, 0.6);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(hz(50), start); o.frequency.exponentialRampToValueAtTime(hz(62), end);
    const lp = this.filter('lowpass', 1200); const og = this.gain(0); og.gain.setValueAtTime(0.0001, start); og.gain.exponentialRampToValueAtTime(0.06, end); og.gain.exponentialRampToValueAtTime(0.0001, end + 0.2);
    o.connect(lp).connect(og); this.shot(o, og, start, end - start + 0.25, 0.5);
  }

  /** Bell-like pluck (inharmonic partials) for the arpeggio and the final resolve. */
  private bell(at: number, midi: number, vel = 0.12, decay = 1.6, pan = 0) {
    const p = this.ctx.createStereoPanner(); p.pan.value = pan;
    [[1, 1], [2.01, 0.35], [3.98, 0.12]].forEach(([mult, amp]) => {
      const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.value = hz(midi) * mult;
      const g = this.gain(0); g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(vel * amp, at + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, at + decay / mult);
      o.connect(g).connect(p); o.start(at); o.stop(at + decay + 0.1);
    });
    p.connect(this.out); const s = this.gain(0.7); p.connect(s).connect(this.reverb);
  }

  /** Lead voice: a warm felt-piano tone (soft partials) doubled an octave down, sent to the echo and reverb. */
  private piano(at: number, midi: number, vel: number, decay = 1.5, pan = 0) {
    const p = this.ctx.createStereoPanner(); p.pan.value = pan;
    const lp = this.filter('lowpass', 4200); lp.connect(p);
    [[1, 1], [2, 0.32], [3, 0.12], [4.02, 0.04]].forEach(([mult, amp]) => {
      const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.value = hz(midi) * mult;
      const g = this.gain(0); g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(vel * amp, at + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, at + decay / Math.sqrt(mult));
      o.connect(g).connect(lp); o.start(at); o.stop(at + decay + 0.1);
    });
    const low = this.ctx.createOscillator(); low.type = 'triangle'; low.frequency.value = hz(midi - 12);
    const lg = this.gain(0); lg.gain.setValueAtTime(0.0001, at); lg.gain.linearRampToValueAtTime(vel * 0.3, at + 0.04); lg.gain.exponentialRampToValueAtTime(0.0001, at + decay * 0.8);
    low.connect(lg).connect(lp); low.start(at); low.stop(at + decay);
    p.connect(this.out); p.connect(this.echo); const s = this.gain(0.45); p.connect(s).connect(this.reverb);
  }

  /** Rising chime run: the moment the water reaches the project area. */
  private chime(at: number) { [74, 78, 81, 86, 90, 93].forEach((m, k) => this.bell(at + k * 0.07, m, 0.06, 2.4, -0.5 + k * 0.2)); }

  /** Soft beat: kick on beats, shaker on off-beats, a brushed snare on 2 and 4 later in the story. */
  private kick(at: number, vel: number) {
    const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(130, at); o.frequency.exponentialRampToValueAtTime(44, at + 0.14);
    const g = this.gain(0); g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(0.32 * vel, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
    o.connect(g); this.shot(o, g, at, 0.32, 0.08);
  }
  private shaker(at: number, vel: number) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noise.white;
    const g = this.gain(0); g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(0.045 * vel, at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
    n.connect(this.filter('highpass', 7000)).connect(g); this.shot(n, g, at, 0.08, 0.15);
  }
  private snare(at: number, vel: number) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noise.white;
    const g = this.gain(0); g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(0.09 * vel, at + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    n.connect(this.filter('bandpass', 1900, 0.8)).connect(g); this.shot(n, g, at, 0.18, 0.4);
  }

  /** Pump heartbeat: a low double thump. */
  private pulse(at: number, vel: number, pitch: number) {
    for (const [dt, v] of [[0, 1], [0.22, 0.6]] as const) {
      const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(pitch * 1.4, at + dt); o.frequency.exponentialRampToValueAtTime(pitch, at + dt + 0.12);
      const g = this.gain(0); g.gain.setValueAtTime(0.0001, at + dt); g.gain.linearRampToValueAtTime(0.45 * vel * v, at + dt + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, at + dt + 0.35);
      o.connect(g); this.shot(o, g, at + dt, 0.4, 0.25);
    }
  }

  // ---------------------------------------------------------------- driven by the story clock
  update(t: number, playing: boolean) {
    if (this.stopped) return;
    const now = this.ctx.currentTime, L = levels(t), i = chapterAt(t);
    this.level(this.out, playing ? 0.9 : 0.3, 0.3);

    if (i !== this.chapter) {
      const prev = this.chapter;
      this.chapter = i;
      const ch = CHORDS[i];
      // Chords glide (portamento) on a chapter change; a jump backwards resets the riser memory.
      ch.pad.forEach((m, v) => { for (let k = 0; k < 2; k++) this.padOsc[v * 2 + k].frequency.setTargetAtTime(hz(m), now, 0.35); });
      this.bassOsc.frequency.setTargetAtTime(hz(ch.bass), now, 0.3);
      if (i < prev) this.risen = new Set([...this.risen].filter(r => r <= i));
      if (prev !== -1 && i > 0 && playing) this.boom(now + 0.01, CHAPTERS[i].id === 'overview' ? 1.2 : 0.75);
      if (CHAPTERS[i].id === 'overview' && playing) ch.pad.forEach((m, v) => this.bell(now + 0.15 + v * 0.11, m + 12, 0.07, 4.5, -0.6 + v * 0.3));
      if (i === RUNOFF && prev < RUNOFF && playing) this.chime(now + 0.05);
      // Each chapter's motif starts on its first beat.
      this.seqStart = now + 0.08; this.seqStep = 0;
    }
    // Risers ending exactly on the reveal chapters.
    for (const r of RISERS) {
      const lead = STARTS[r] - t;
      if (playing && lead > 0.2 && lead < 1.7 && !this.risen.has(r)) { this.risen.add(r); this.riser(now, now + lead); }
    }
    // Thunder on each lightning flash (rising edge), a beat later as sound travels.
    if (playing && L.flash > 0.55 && this.lastFlash <= 0.55) {
      const inClouds = CHAPTERS[i].id === 'clouds';
      this.thunder(now + (inClouds ? 0.05 : 0.12), inClouds ? 1.35 : Math.min(1.2, L.flash), inClouds || L.flash > 0.9);
    }
    this.lastFlash = L.flash;

    // Continuous layers.
    const story = playing ? 1 : 0.6;
    this.level(this.layer.pad, (0.55 + 0.25 * L.day + 0.2 * L.overview) * story, 0.5);
    this.padFilter.frequency.setTargetAtTime(380 + 1900 * L.day + 1400 * L.overview, now, 0.6);
    this.level(this.layer.bass, (0.16 + 0.08 * L.turbine) * story, 0.5);
    this.level(this.layer.rumble, L.storm * 0.55 * story, 0.6);
    this.level(this.layer.wind, Math.max(0, L.clouds - 0.35) * 0.55 * (1 - 0.7 * L.day) * story, 0.6);
    this.level(this.layer.rain, L.rain * 0.38 * story, 0.3);
    this.level(this.layer.river, (L.flow * 0.32 + L.turbine * 0.12 + L.returnFlow * 0.1) * story, 0.5);
    this.level(this.layer.hum, L.turbine * 0.07 * story, 0.4);
    this.humOsc.forEach((o, k) => o.frequency.setTargetAtTime([hz(38), hz(50), hz(57), hz(62)][k] * (0.6 + 0.4 * L.turbine), now, 0.5));
    this.level(this.layer.shimmer, L.lights * 0.018 * (1 - 0.6 * L.overview) * story, 0.4);

    // Electrical crackle while power is being distributed.
    if (playing && L.lights > 0.2 && L.overview < 0.5 && Math.random() < 0.06) {
      const n = this.ctx.createBufferSource(); n.buffer = this.noise.white;
      const g = this.gain(0); g.gain.setValueAtTime(0.06 * L.lights, now); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.03 + Math.random() * 0.04);
      const p = this.ctx.createStereoPanner(); p.pan.value = Math.random() * 1.6 - 0.8;
      n.connect(this.filter('highpass', 3000)).connect(g).connect(p); this.shot(n, p, now, 0.08, 0.3);
    }
    // "Life" arpeggio: water reaching people and farms, then the closed loop and the resolve.
    const arp = 0.45 * Math.max(L.green * (1 - 0.4 * L.returnFlow), L.returnFlow * 0.7);
    if (playing && arp > 0.05) {
      while (this.nextArp < now + 0.12) {
        const notes = CHORDS[i].pad, m = notes[[0, 2, 4, 3, 1, 3, 2, 4][this.arpStep % 8]] + 12;
        this.bell(Math.max(this.nextArp, now), m, 0.05 * arp, 1.2, Math.sin(this.arpStep * 0.9) * 0.5);
        this.arpStep++; this.nextArp = Math.max(this.nextArp, now) + 0.19;
      }
    } else this.nextArp = now + 0.1;
    // Melody and beat on a shared eighth-note grid, restarted at each chapter (no catch-up burst after a pause).
    const motif = MELODY[i];
    if (playing && motif) {
      if (this.seqStart + this.seqStep * EIGHTH < now - 0.1) this.seqStep = Math.ceil((now - this.seqStart) / EIGHTH);
      while (this.seqStart + this.seqStep * EIGHTH < now + 0.15) {
        const at = this.seqStart + this.seqStep * EIGHTH, k = this.seqStep % 16, note = motif[k];
        const last = i === OVERVIEW && k === 8;
        if (note) this.piano(at, note, (k % 4 === 0 ? 0.13 : 0.1) * (i === RUNOFF ? 0.6 + 0.4 * progress(t, 'runoff') : 1), last ? 4.5 : 1.5, Math.sin(this.seqStep * 0.7) * 0.25);
        if (i >= GENERATE && i < OVERVIEW) {
          const beat = 0.5 + 0.5 * L.turbine;
          if (k % 2 === 0) this.kick(at, beat * (k % 8 === 0 ? 1 : 0.7)); else this.shaker(at, beat);
          if (i >= GENERATE + 2 && (k === 4 || k === 12)) this.snare(at, beat);
          // Return pumping heartbeat on the half-bar, rising in pitch as the water climbs.
          if (CHAPTERS[i].id === 'return' && k % 4 === 0) this.pulse(at, Math.max(0.3, L.returnFlow), 46 + 14 * L.returnFlow);
        }
        this.seqStep++;
      }
    }
  }

  /** Hidden tabs are silent (audio guide); the story clock also stops while hidden. */
  setHidden(hidden: boolean) { this.gate.gain.setTargetAtTime(hidden ? 0 : 1, this.ctx.currentTime, 0.05); }

  /** Fade out and release every node. */
  stop(fade = 1.2) {
    if (this.stopped) return;
    this.stopped = true;
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(0, now, Math.max(0.01, fade / 4));
    setTimeout(() => {
      for (const n of this.nodes) { try { n.stop(); } catch { /* already stopped */ } }
      try { this.gate.disconnect(); } catch { /* ignore */ }
    }, fade * 1000 + 200);
  }
}
