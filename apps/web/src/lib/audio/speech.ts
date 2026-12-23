/**
 * Speech (A5): Web Speech API, local-first. A bounded priority queue of short utterances; one speaks at a time.
 *  - local voices (localService) are preferred; network voices are used only with the explicit remote-voices consent,
 *    and never in Offline quality mode (the spoken text would leave the device);
 *  - every utterance carries a generation token, so callbacks after cancel/scope change are ignored;
 *  - volume follows master × voice; critical alarms preempt speech; mute cancels it.
 * No extra LLM call: answers are spoken as displayed (see speakable.ts).
 */
import { chunks } from './speakable.ts';
import { useAudioRuntime, type SpeechState } from './runtime.ts';

export interface SpeechRequest { id: string; kind: SpeechState['kind']; text: string; priority: number; expires?: number }

export interface SpeechEnv {
  synth?: SpeechSynthesis;
  Utterance?: typeof SpeechSynthesisUtterance;
}

const MAX_QUEUE = 4;

export class SpeechManager {
  private env: SpeechEnv;
  private queue: SpeechRequest[] = [];
  private generation = 0;
  private current: SpeechRequest | null = null;
  volume = 0.6;
  rate = 1;
  voiceURI: string | null = null;
  allowRemote = false;
  offline = false;

  constructor(env: SpeechEnv = typeof window !== 'undefined' ? { synth: window.speechSynthesis, Utterance: window.SpeechSynthesisUtterance } : {}) {
    this.env = env;
    env.synth?.addEventListener?.('voiceschanged', () => this.refreshAvailability());
    this.refreshAvailability();
  }

  get supported() { return !!(this.env.synth && this.env.Utterance); }

  voices(): SpeechSynthesisVoice[] { return this.env.synth?.getVoices?.() ?? []; }
  /** English voices this session may use (local always; network only with consent and not offline). */
  usableVoices(): SpeechSynthesisVoice[] {
    const v = this.voices().filter(x => /^en/i.test(x.lang));
    return v.filter(x => x.localService || (this.allowRemote && !this.offline));
  }
  refreshAvailability() {
    if (!this.supported) { useAudioRuntime.getState().set({ speech: 'none' }); return; }
    const en = this.voices().filter(x => /^en/i.test(x.lang));
    useAudioRuntime.getState().set({ speech: en.some(x => x.localService) ? 'local' : en.length ? 'remote-only' : this.voices().length ? 'none' : 'unknown' });
  }
  private pickVoice(): SpeechSynthesisVoice | null {
    const usable = this.usableVoices();
    return usable.find(v => v.voiceURI === this.voiceURI) ?? usable.find(v => v.localService) ?? usable[0] ?? null;
  }

  /** Queue an utterance. Returns false when no permitted voice exists (the UI then shows "unavailable"). */
  speak(req: SpeechRequest): boolean {
    if (!this.supported || this.volume <= 0) return false;
    if (!this.pickVoice() && this.voices().length) return false;
    this.queue = this.queue.filter(q => q.id !== req.id);
    if (req.priority > (this.current?.priority ?? -1) && this.current) this.cancelCurrent();
    this.queue.push(req);
    this.queue.sort((a, b) => b.priority - a.priority);
    if (this.queue.length > MAX_QUEUE) this.queue.length = MAX_QUEUE;
    useAudioRuntime.getState().set({ queue: this.queue.length });
    if (!this.current) this.next();
    return true;
  }

  private next() {
    const now = Date.now();
    this.queue = this.queue.filter(q => !q.expires || q.expires > now);
    const req = this.queue.shift();
    useAudioRuntime.getState().set({ queue: this.queue.length });
    if (!req || !this.env.synth || !this.env.Utterance) { this.current = null; useAudioRuntime.getState().set({ speaking: null }); return; }
    this.current = req;
    const gen = ++this.generation;
    const parts = chunks(req.text);
    const voice = this.pickVoice();
    useAudioRuntime.getState().set({ speaking: { id: req.id, kind: req.kind, paused: false } });
    parts.forEach((text, i) => {
      const u = new this.env.Utterance!(text);
      if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'en-IN';
      u.volume = Math.max(0, Math.min(1, this.volume)); u.rate = this.rate; u.pitch = 1;
      const done = () => { if (gen !== this.generation) return; if (i === parts.length - 1) { this.current = null; this.next(); } };
      u.onend = done;
      u.onerror = () => { if (gen !== this.generation) return; this.generation++; this.current = null; this.next(); };
      this.env.synth!.speak(u);
    });
  }

  private cancelCurrent() { this.generation++; this.current = null; try { this.env.synth?.cancel(); } catch { /* ignore */ } }

  /** Stop everything (mute, scope change, logout, stop button). */
  cancelAll() { this.queue = []; this.cancelCurrent(); useAudioRuntime.getState().set({ speaking: null, queue: 0 }); }
  /** Stop one request (e.g. the answer being read changed). */
  cancel(id: string) {
    this.queue = this.queue.filter(q => q.id !== id);
    if (this.current?.id === id) { this.cancelCurrent(); this.next(); }
  }
  /** Drop queued and current items of a kind (presentation exit, announcements on scope change). */
  cancelKind(kind: SpeechState['kind']) {
    this.queue = this.queue.filter(q => q.kind !== kind);
    if (this.current?.kind === kind) { this.cancelCurrent(); this.next(); }
  }
  pause() { if (!this.current) return; try { this.env.synth?.pause(); } catch { /* unsupported */ } const s = useAudioRuntime.getState().speaking; if (s) useAudioRuntime.getState().set({ speaking: { ...s, paused: true } }); }
  resume() { try { this.env.synth?.resume(); } catch { /* unsupported */ } const s = useAudioRuntime.getState().speaking; if (s) useAudioRuntime.getState().set({ speaking: { ...s, paused: false } }); }
  get busy() { return !!this.current; }
}
