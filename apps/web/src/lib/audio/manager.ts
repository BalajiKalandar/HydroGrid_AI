/**
 * Intelligent Audio manager (A1–A6). One lazily created AudioContext and one registered sink for the whole app.
 *
 *   events + snapshots ─▶ handle() ─▶ alarm/notification scheduler ─┐
 *                                    loop planner (mixPlan) ─────────┼─▶ category buses ─▶ duck ─▶ master ─▶ limiter ─▶ out
 *                                    spatial frames (GIS / 3D) ──────┘        speech (Web Speech, separate, same volumes)
 *
 * Silent by default: no AudioContext, buffers or timers exist until enable() runs from a user gesture. Mute stops
 * every loop, transient, repeat and utterance immediately. Audio never changes simulation inputs or acknowledgements.
 */
import { SEVERITY_RANK, type AlarmRef, type AudioEvent, type AudioSink, type Severity } from '../audioEvents.ts';
import { usePrefs } from '../preferences.ts';
import { alarmAnnouncement, jobAnnouncement, projectAnnouncement } from './announce.ts';
import { planLoops, type LoopKind, type PlannedLoop } from './mixPlan.ts';
import { ALARM, duration, ESCALATION, INTRO, NOTIFY, PREVIEW_TICK, RECOVERY, shift, signatureFor } from './patterns.ts';
import { AUDIO_CATEGORIES, categoryGain, sliderGain, type AudioCategory } from './prefs.ts';
import { audioPrefs, useAudioPrefs, useAudioRuntime } from './runtime.ts';
import type { AcousticSnapshot } from './snapshot.ts';
import { speakable } from './speakable.ts';
import { SpeechManager } from './speech.ts';
import { IntroScore } from './introScore.ts';
import { createLoop, makeNoise, playNotes, thunder, type LoopVoice, type Note, type NoiseBank } from './synth.ts';

interface Loop { plan: PlannedLoop; voice: LoopVoice; out: GainNode; pan: StereoPannerNode }
interface Transient { stop: () => void; priority: number; timer: number }
export type SpatialOwner = 'gis' | 'twin' | 'site';
interface SpatialFrame { owner: SpatialOwner; at: number; sources: Map<string, { pan: number; gain: number }> }

export const MAX_TRANSIENTS = 4;
const CRITICAL_REPEAT_MS = 7000;
const MAX_CRITICAL_REPEATS = 4;
const SPATIAL_STALE_MS = 2500;
const OWNER_RANK: Record<SpatialOwner, number> = { gis: 1, site: 2, twin: 3 };

export class AudioManager implements AudioSink {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private duck: GainNode | null = null;
  private bus = new Map<AudioCategory, GainNode>();
  private noise: NoiseBank | null = null;
  private loops = new Map<string, Loop>();
  /** Illustrative ambience for a twin's visual water preview (owner-initiated, labelled; never run state). */
  private previewLoops: PlannedLoop[] = [];
  private transients = new Set<Transient>();
  private lastTone = new Map<string, number>();
  private repeats = new Map<string, { alarm: AlarmRef; count: number }>();
  private repeatTimer: number | null = null;
  private thunderTimer: number | null = null;
  private pending = new Set<number>();
  private snapshot: AcousticSnapshot | null = null;
  private playing = false;
  private screen = 'overview';
  private step = 0;
  private hidden = typeof document !== 'undefined' && document.hidden;
  private spatial: SpatialFrame | null = null;
  private enabled = false;
  private scopeGen = 0;
  private cleanup: (() => void)[] = [];
  private introScore: IntroScore | null = null;
  readonly speech = new SpeechManager();

  constructor(private createContext: () => AudioContext = () => new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)()) {
    if (typeof document !== 'undefined') {
      const onVis = () => { this.hidden = document.hidden; if (this.hidden) this.speech.cancelAll(); this.introScore?.setHidden(this.hidden); this.refreshLoops(); };
      document.addEventListener('visibilitychange', onVis);
      this.cleanup.push(() => document.removeEventListener('visibilitychange', onVis));
    }
    this.cleanup.push(useAudioPrefs.subscribe(() => this.applyPrefs()));
    this.cleanup.push(usePrefs.subscribe((s, p) => { if (s.quality !== p.quality) this.applyPrefs(); }));
    this.applyPrefs();
  }

  get isEnabled() { return this.enabled; }

  // ---------------------------------------------------------------- lifecycle
  /** Start audio. Call from a user gesture (click/keypress): browsers block audio started any other way. */
  async enable(): Promise<boolean> {
    const rt = useAudioRuntime.getState();
    if (rt.status === 'unsupported') return false;
    rt.set({ status: 'loading' });
    try {
      if (!this.ctx) this.build();
      const resumed = this.ctx!.resume();
      await Promise.race([resumed, new Promise(r => setTimeout(r, 1500))]);
      if (this.ctx!.state !== 'running') { rt.set({ status: 'blocked', lastError: 'The browser did not allow audio to start. Click Enable again.' }); return false; }
      this.enabled = true;
      rt.set({ status: 'enabled', lastError: undefined });
      this.applyPrefs();
      this.refreshLoops();
      return true;
    } catch (e) {
      rt.set({ status: 'blocked', lastError: String((e as Error)?.message ?? e).slice(0, 160) });
      return false;
    }
  }

  /** Mute: stop everything immediately and suspend the context (it is kept for a fast re-enable). */
  disable() {
    this.enabled = false;
    this.stopAll(0.03);
    this.speech.cancelAll();
    try { void this.ctx?.suspend(); } catch { /* ignore */ }
    useAudioRuntime.getState().set({ status: useAudioRuntime.getState().status === 'unsupported' ? 'unsupported' : 'muted', loops: 0, transients: 0 });
  }

  /** Full teardown (HMR, app unmount): close the context and drop every listener. */
  dispose() {
    this.disable();
    for (const c of this.cleanup) c();
    this.cleanup = [];
    try { void this.ctx?.close(); } catch { /* ignore */ }
    this.ctx = null; this.bus.clear(); this.noise = null;
  }

  private build() {
    const ctx = this.createContext();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10; limiter.knee.value = 6; limiter.ratio.value = 12; limiter.attack.value = 0.003; limiter.release.value = 0.25;
    const master = ctx.createGain(); master.gain.value = 0;
    const duck = ctx.createGain(); duck.gain.value = 1;
    master.connect(limiter).connect(ctx.destination);
    duck.connect(master);
    for (const { id } of AUDIO_CATEGORIES) {
      const g = ctx.createGain(); g.gain.value = 0;
      g.connect(id === 'environment' || id === 'equipment' ? duck : master);
      this.bus.set(id, g);
    }
    this.ctx = ctx; this.master = master; this.duck = duck;
    this.noise = makeNoise(ctx);
  }

  // ---------------------------------------------------------------- mixer
  applyPrefs() {
    const p = audioPrefs();
    this.speech.volume = this.enabled ? categoryGain(p, 'voice') ** 0.5 : 0; // utterance volume is already perceptual
    this.speech.rate = p.rate; this.speech.voiceURI = p.voiceURI; this.speech.allowRemote = p.remoteVoices;
    this.speech.offline = usePrefs.getState().quality === 'offline';
    this.speech.refreshAvailability();
    if (!p.categories.voice.on) this.speech.cancelAll();
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.enabled ? sliderGain(p.master) : 0, t, 0.05);
    for (const { id } of AUDIO_CATEGORIES) this.bus.get(id)!.gain.setTargetAtTime(p.categories[id].on ? sliderGain(p.categories[id].volume) : 0, t, 0.05);
    if (!p.thunder) this.stopThunder();
    if (!p.spatial) { this.spatial = null; useAudioRuntime.getState().set({ spatial: 'off' }); }
    this.applySpatial();
  }

  private stopAll(fade: number) {
    for (const id of [...this.loops.keys()]) this.stopLoop(id, fade);
    for (const tr of this.transients) { tr.stop(); clearTimeout(tr.timer); }
    this.transients.clear();
    for (const t of this.pending) clearTimeout(t);
    this.pending.clear();
    if (this.repeatTimer !== null) { clearInterval(this.repeatTimer); this.repeatTimer = null; }
    this.stopThunder();
    this.stopIntroScore(fade);
    useAudioRuntime.getState().set({ loops: 0, transients: 0 });
  }

  // ---------------------------------------------------------------- intro score
  /**
   * Start the cinematic intro soundtrack (lib/audio/introScore.ts) on the master bus. Only after `enable()` from a
   * user gesture; returns null while audio is off. The caller drives it with `update(t, playing)`.
   */
  startIntroScore(): IntroScore | null {
    if (!this.enabled || !this.ctx || !this.master || !this.noise) return null;
    this.introScore?.stop(0.3);
    this.introScore = new IntroScore(this.ctx, this.master, this.noise);
    this.introScore.setHidden(this.hidden);
    return this.introScore;
  }
  stopIntroScore(fade = 1.2) { this.introScore?.stop(fade); this.introScore = null; }
  get introScoreRunning() { return this.introScore !== null; }

  // ---------------------------------------------------------------- continuous loops
  private refreshLoops() {
    if (!this.enabled || !this.ctx || !this.noise) return;
    const plan = [...planLoops(this.snapshot, { screen: this.screen, playing: this.playing, visible: !this.hidden }), ...(this.hidden ? [] : this.previewLoops)];
    const want = new Map(plan.map(l => [l.id, l]));
    for (const id of [...this.loops.keys()]) if (!want.has(id)) this.stopLoop(id, 1.2);
    for (const l of plan) {
      let loop = this.loops.get(l.id);
      if (!loop) {
        const out = this.ctx.createGain(); out.gain.value = 0;
        const pan = this.ctx.createStereoPanner();
        out.connect(pan).connect(this.bus.get(l.category)!);
        loop = { plan: l, voice: createLoop(this.ctx, l.kind, out, this.noise), out, pan };
        this.loops.set(l.id, loop);
      }
      loop.plan = l;
      loop.voice.set(l.level);
      this.levelLoop(loop, 0.6);
    }
    this.manageThunder();
    useAudioRuntime.getState().set({ loops: this.loops.size });
  }

  private levelLoop(loop: Loop, tau: number) {
    if (!this.ctx) return;
    const s = this.spatialFor(loop.plan.asset);
    const t = this.ctx.currentTime;
    loop.out.gain.setTargetAtTime(loop.plan.level * s.gain, t, tau);
    loop.pan.pan.setTargetAtTime(s.pan, t, 0.15);
  }

  private stopLoop(id: string, fade: number) {
    const loop = this.loops.get(id);
    if (!loop || !this.ctx) { this.loops.delete(id); return; }
    const t = this.ctx.currentTime;
    loop.out.gain.cancelScheduledValues(t);
    loop.out.gain.setTargetAtTime(0, t, fade / 4);
    loop.voice.stop(t + fade + 0.1);
    const out = loop.out;
    const timer = window.setTimeout(() => { try { out.disconnect(); } catch { /* gone */ } this.pending.delete(timer); }, (fade + 0.3) * 1000);
    this.pending.add(timer);
    this.loops.delete(id);
  }

  private manageThunder() {
    const heavy = this.snapshot?.rain?.band === 'heavy' && this.playing && !this.hidden && audioPrefs().thunder;
    if (!heavy) { this.stopThunder(); return; }
    if (this.thunderTimer !== null) return;
    const schedule = () => {
      this.thunderTimer = window.setTimeout(() => {
        this.thunderTimer = null;
        if (this.enabled && this.ctx && this.noise && this.snapshot?.rain?.band === 'heavy' && this.playing && audioPrefs().thunder) {
          thunder(this.ctx, this.bus.get('environment')!, this.noise);
          schedule();
        }
      }, 20000 + Math.random() * 30000);
    };
    schedule();
  }
  private stopThunder() { if (this.thunderTimer !== null) { clearTimeout(this.thunderTimer); this.thunderTimer = null; } }

  /** Twin water preview ambience (waves, reservoir, spill). Plays while visible, independent of the timeline. */
  setPreviewLoops(loops: PlannedLoop[]) {
    this.previewLoops = loops.map(l => ({ ...l, id: `preview:${l.id}` }));
    this.refreshLoops();
  }

  // ---------------------------------------------------------------- spatial
  /** GIS / 3D adapters publish per-asset pan and gain (throttled by the caller). Last fresh visible owner wins. */
  setSpatial(owner: SpatialOwner, sources: Map<string, { pan: number; gain: number }>) {
    // One audible spatial view: a fresh frame from a more focused view (twin > site block > GIS) is not overridden.
    const cur = this.spatial;
    if (cur && cur.owner !== owner && OWNER_RANK[cur.owner] > OWNER_RANK[owner] && Date.now() - cur.at < 1000) return;
    this.spatial = { owner, at: Date.now(), sources };
    useAudioRuntime.getState().set({ spatial: audioPrefs().spatial ? owner : 'off' });
    this.applySpatial();
  }
  clearSpatial(owner: SpatialOwner) {
    if (this.spatial?.owner !== owner) return;
    this.spatial = null;
    useAudioRuntime.getState().set({ spatial: audioPrefs().spatial ? 'flat' : 'off' });
    this.applySpatial();
  }
  private spatialFor(asset?: string): { pan: number; gain: number } {
    const f = this.spatial;
    if (!asset || !f || !audioPrefs().spatial || Date.now() - f.at > SPATIAL_STALE_MS) return { pan: 0, gain: 1 };
    // Sources outside the active view stay audible as a quieter, centred bed (aggregated, not silenced).
    return f.sources.get(asset) ?? { pan: 0, gain: 0.45 };
  }
  private applySpatial() { for (const l of this.loops.values()) this.levelLoop(l, 0.25); }

  // ---------------------------------------------------------------- transients
  private play(category: AudioCategory, notes: Note[], o: { priority: number; key: string; minGapMs?: number; peak?: number }): boolean {
    if (!this.enabled || !this.ctx || this.hidden || !notes.length) return false;
    if (!audioPrefs().categories[category].on) return false;
    const now = Date.now();
    if (now - (this.lastTone.get(o.key) ?? 0) < (o.minGapMs ?? 400)) { this.drop(); return false; }
    if (this.transients.size >= MAX_TRANSIENTS) {
      const lowest = [...this.transients].sort((a, b) => a.priority - b.priority)[0];
      if (lowest.priority >= o.priority) { this.drop(); return false; }
      lowest.stop(); clearTimeout(lowest.timer); this.transients.delete(lowest);
    }
    this.lastTone.set(o.key, now);
    const r = playNotes(this.ctx, this.bus.get(category)!, notes, o.peak ?? 0.5);
    const tr: Transient = { stop: r.stop, priority: o.priority, timer: 0 };
    tr.timer = window.setTimeout(() => { this.transients.delete(tr); useAudioRuntime.getState().set({ transients: this.transients.size }); }, (r.end - this.ctx.currentTime) * 1000 + 50);
    this.transients.add(tr);
    useAudioRuntime.getState().set({ transients: this.transients.size });
    return true;
  }
  private drop() { const rt = useAudioRuntime.getState(); rt.set({ dropped: rt.dropped + 1 }); }

  private duckFor(seconds: number) {
    if (!this.ctx || !this.duck) return;
    const t = this.ctx.currentTime;
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setTargetAtTime(0.25, t, 0.05);
    this.duck.gain.setTargetAtTime(1, t + seconds, 0.6);
  }

  private later(ms: number, fn: () => void) {
    const gen = this.scopeGen;
    const t = window.setTimeout(() => { this.pending.delete(t); if (gen === this.scopeGen && this.enabled) fn(); }, ms);
    this.pending.add(t);
  }

  private announce(id: string, text: string | null, priority: number, delayMs: number) {
    const p = audioPrefs();
    if (!text || !p.announce || !p.categories.voice.on) return;
    this.later(delayMs, () => this.speech.speak({ id, kind: 'announce', text, priority, expires: Date.now() + 20000 }));
  }

  private alarm(a: AlarmRef, kind: 'raise' | 'escalate' | 'recover', from?: Severity, coalesced = 0) {
    const rank = SEVERITY_RANK[a.severity];
    let notes: Note[];
    if (kind === 'recover') notes = RECOVERY;
    else {
      const base = kind === 'escalate' ? [...ESCALATION, ...shift(ALARM[a.severity], duration(ESCALATION) + 0.15)] : ALARM[a.severity];
      notes = [...base, ...shift(signatureFor(a.category), duration(base) + 0.12)];
    }
    const critical = a.severity === 'critical' && kind !== 'recover';
    if (critical) { this.duckFor(3); this.speech.cancelKind('answer'); this.speech.cancelKind('narration'); }
    const played = this.play('alarms', notes, { priority: kind === 'recover' ? 5 : 10 + rank, key: `alarm:${a.anomaly_id}:${kind}`, minGapMs: 1000 });
    if (critical && !a.acknowledged) { this.repeats.set(a.anomaly_id, { alarm: a, count: 0 }); this.ensureRepeat(); }
    if (played) {
      const extra = coalesced > 0 ? ` ${coalesced} more alarms in this interval are shown on screen.` : '';
      this.announce(`alarm:${a.anomaly_id}:${kind}`, alarmAnnouncement(a, kind, from) + extra, 5 + rank, duration(notes) * 1000 + 250);
    }
  }

  private ensureRepeat() {
    if (this.repeatTimer !== null) return;
    this.repeatTimer = window.setInterval(() => {
      if (!this.enabled || !this.playing || this.hidden) return;
      for (const [id, r] of this.repeats) {
        if (this.step < r.alarm.detected_step || this.step > r.alarm.end_step || r.count >= MAX_CRITICAL_REPEATS) { this.repeats.delete(id); continue; }
        r.count++;
        this.play('alarms', ALARM.critical, { priority: 14, key: `repeat:${id}`, minGapMs: CRITICAL_REPEAT_MS - 500 });
        this.duckFor(2);
      }
      if (!this.repeats.size && this.repeatTimer !== null) { clearInterval(this.repeatTimer); this.repeatTimer = null; }
    }, CRITICAL_REPEAT_MS);
  }

  /** Explicit, labelled preview of a category (never sounds like a real alarm: preceded by a double tick). */
  preview(category: AudioCategory) {
    if (!this.enabled) return false;
    if (category === 'voice') return this.speech.speak({ id: 'preview', kind: 'announce', text: 'HydroGrid voice preview. This is a test.', priority: 1 });
    if (category === 'alarms') return this.play('alarms', [...PREVIEW_TICK, ...shift(ALARM.moderate, 0.25)], { priority: 1, key: 'preview:alarms', minGapMs: 800 });
    if (category === 'notifications') return this.play('notifications', [...PREVIEW_TICK, ...shift(NOTIFY.success, 0.25)], { priority: 1, key: 'preview:notifications', minGapMs: 800 });
    // Environment / equipment: a short sample loop, clearly separate from the live mix.
    if (!this.ctx || !this.noise) return false;
    const out = this.ctx.createGain(); out.gain.value = 0;
    out.connect(this.bus.get(category)!);
    const v = createLoop(this.ctx, category === 'environment' ? 'rain' : 'turbine', out, this.noise);
    v.set(0.6);
    const t = this.ctx.currentTime;
    out.gain.setTargetAtTime(0.7, t, 0.1); out.gain.setTargetAtTime(0, t + 2, 0.2);
    v.stop(t + 3);
    return true;
  }

  /**
   * Asset audition (Asset Explorer): a 4-second illustrative sample of the selected asset's state at the current hour,
   * on demand only. 'idle' when the run shows the asset not operating (silence is the honest answer).
   */
  audition(code: string): 'playing' | 'idle' | 'muted' | 'none' {
    if (!this.enabled || !this.ctx || !this.noise) return 'muted';
    const s = this.snapshot;
    if (!s) return 'none';
    const c = code.replace('-GEN', '-TRB');
    let kind: LoopKind | null = null, level = 0, cat: 'equipment' | 'environment' = 'equipment';
    const t = s.turbines.find(u => u.code === c), p = s.returnPumps.find(u => u.code === code), x = s.transformers.find(u => u.code === code);
    if (t) { kind = 'turbine'; level = t.running ? 0.3 + 0.7 * t.load : 0; }
    else if (p) { kind = 'pump'; level = p.running ? 0.3 + 0.7 * p.load : 0; }
    else if (x) { kind = 'transformer'; level = x.energised ? 0.3 + 0.55 * Math.min(1, x.loading) : 0; }
    else if (/-P2-(SPP|FPV)/.test(code)) { kind = 'inverter'; level = s.inverter > 0 ? 0.25 + 0.6 * s.inverter : 0; }
    else if (/-P1-SPW/.test(code)) { kind = 'spill'; cat = 'environment'; level = s.spill > 0 ? 0.35 + 0.65 * s.spill : 0; }
    else if (/-P1-(PST|INT)/.test(code)) { kind = 'penstock'; cat = 'environment'; level = s.penstock > 0 ? 0.2 + 0.5 * s.penstock : 0; }
    else if (/-P4-(WTP|ITP|STP|ETP)/.test(code)) { kind = 'pump'; level = s.distributionPumping > 0 ? 0.2 + 0.5 * s.distributionPumping : 0; }
    else if (/-P1-(RES|CAT|OUT|SCT)/.test(code)) { kind = 'river'; cat = 'environment'; level = s.river ? 0.2 + 0.6 * s.river : 0; }
    if (!kind) return 'none';
    if (level <= 0) return 'idle';
    const out = this.ctx.createGain(); out.gain.value = 0; out.connect(this.bus.get(cat)!);
    const v = createLoop(this.ctx, kind, out, this.noise); v.set(level);
    const t0 = this.ctx.currentTime;
    out.gain.setTargetAtTime(Math.min(1, level), t0, 0.15); out.gain.setTargetAtTime(0, t0 + 3.4, 0.2);
    v.stop(t0 + 4.4);
    return 'playing';
  }

  // ---------------------------------------------------------------- events
  handle(e: AudioEvent): void {
    switch (e.type) {
      case 'scope.change':
        this.scopeGen++;
        this.stopAll(0.4);
        this.repeats.clear();
        this.speech.cancelAll();
        this.snapshot = null; this.step = 0;
        return;
      case 'session.end':
        this.scopeGen++;
        this.disable();
        return;
      case 'ui.navigate':
        this.screen = e.screen; this.refreshLoops(); return;
      case 'timeline.play':
        this.playing = e.playing;
        if (!e.playing) this.speech.cancelKind('announce');
        this.refreshLoops(); return;
      case 'timeline.step':
        this.step = e.step;
        for (const [id, r] of this.repeats) if (e.step < r.alarm.detected_step || e.step > r.alarm.end_step) this.repeats.delete(id);
        return;
      case 'state.snapshot':
        this.snapshot = e.snapshot; this.playing = e.playing; this.refreshLoops(); return;
      case 'alarm.raised':
        if (e.alarm) this.alarm(e.alarm, 'raise', undefined, e.coalesced ?? 0);
        else this.play('alarms', ALARM[e.severity], { priority: 10 + SEVERITY_RANK[e.severity], key: `legacy:${e.asset_code}:${e.category}`, minGapMs: 1000 });
        return;
      case 'alarm.escalated': this.alarm(e.alarm, 'escalate', e.from); return;
      case 'alarm.recovered': this.alarm(e.alarm, 'recover'); return;
      case 'alarm.acknowledged': this.repeats.delete(e.anomaly_id); return;
      case 'job.status': {
        if (e.status !== 'completed' && e.status !== 'failed' && e.status !== 'cancelled') return;
        const played = this.play('notifications', e.status === 'completed' ? NOTIFY.success : e.status === 'failed' ? NOTIFY.failure : NOTIFY.neutral, { priority: 4, key: `job:${e.job_id}:${e.status}`, minGapMs: 2000 });
        if (played) this.announce(`job:${e.job_id}`, jobAnnouncement(e.kind, e.status), 4, 700);
        return;
      }
      case 'project.action': {
        const played = this.play('notifications', e.outcome === 'success' ? NOTIFY.success : NOTIFY.failure, { priority: 4, key: `project:${e.action}:${e.outcome}`, minGapMs: 1500 });
        if (played) this.announce(`project:${e.action}`, projectAnnouncement(e.action, e.outcome), 4, 700);
        return;
      }
      case 'ai.state':
        if (e.state === 'answered') this.play('notifications', NOTIFY.neutral, { priority: 3, key: 'ai', minGapMs: 1500, peak: 0.35 });
        else if (e.state === 'error') this.play('notifications', NOTIFY.failure, { priority: 3, key: 'ai', minGapMs: 1500, peak: 0.35 });
        return;
      case 'speech.request': {
        if (!this.enabled) return;
        this.speech.cancelKind('answer');
        const ok = this.speech.speak({ id: e.answer_id, kind: 'answer', text: speakable(e.text), priority: 2 });
        if (!ok) useAudioRuntime.getState().set({ lastError: 'No permitted voice is available for read-aloud (see Settings → Audio → Voice).' });
        return;
      }
      case 'speech.stop': this.speech.cancelAll(); return;
      case 'intro.stage': { const n = INTRO[e.stage]; if (n) this.play('notifications', n, { priority: 2, key: `intro:${e.stage}`, minGapMs: 300, peak: 0.3 }); return; }
      case 'presentation.chapter':
        this.speech.cancelKind('narration');
        if (e.narration && audioPrefs().narration && this.enabled) this.speech.speak({ id: `chapter:${e.chapter}`, kind: 'narration', text: speakable(e.narration), priority: 3 });
        return;
      case 'presentation.exit': this.speech.cancelKind('narration'); return;
      default: return;
    }
  }

  /** Development diagnostics (no text content). */
  diagnostics() {
    return { context: this.ctx?.state ?? 'none', enabled: this.enabled, loops: [...this.loops.keys()], transients: this.transients.size,
      repeats: this.repeats.size, spatial: this.spatial?.owner ?? null, screen: this.screen, playing: this.playing, speechBusy: this.speech.busy };
  }
}

// ---------------------------------------------------------------- singleton (StrictMode / HMR safe)
const KEY = '__hydrogridAudioManager';
type Holder = { [KEY]?: AudioManager };
export function getAudioManager(): AudioManager {
  const g = globalThis as Holder;
  if (!g[KEY]) g[KEY] = new AudioManager();
  return g[KEY]!;
}
export function disposeAudioManager() {
  const g = globalThis as Holder;
  g[KEY]?.dispose();
  delete g[KEY];
}
