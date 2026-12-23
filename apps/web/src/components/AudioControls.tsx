/**
 * Intelligent Audio controls (A1): header menu (compact) and the full Settings section. Controls only dispatch to the
 * audio engine and preference store; they never change simulation inputs or alarm acknowledgements.
 * Every page load starts muted; Enable is an explicit user gesture (browser autoplay rules).
 */
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Play, RotateCcw, Square, Volume1, Volume2, VolumeX } from 'lucide-react';
import { getAudioManager } from '../lib/audio/manager.ts';
import { AUDIO_CATEGORIES, AUDIO_PROFILES, applyProfile, type AudioCategory, type AudioProfile } from '../lib/audio/prefs.ts';
import { audioPrefs, useAudioPrefs, useAudioRuntime, type AudioStatus } from '../lib/audio/runtime.ts';
import { emitAudio } from '../lib/audioEvents.ts';
import { usePrefs } from '../lib/preferences.ts';
import { IconButton } from './ui.tsx';

const STATUS_TEXT: Record<AudioStatus, string> = {
  muted: 'Muted', loading: 'Starting…', enabled: 'On', blocked: 'Blocked by the browser', unsupported: 'Not supported in this browser',
};

/** Toggle audio from a user gesture. */
export async function toggleAudio() {
  const m = getAudioManager();
  if (useAudioRuntime.getState().status === 'enabled') m.disable(); else await m.enable();
}

function StatusLine() {
  const rt = useAudioRuntime();
  const Icon = rt.status === 'enabled' ? Volume2 : rt.status === 'loading' ? Loader2 : rt.status === 'blocked' || rt.status === 'unsupported' ? AlertTriangle : VolumeX;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-3" role="status" aria-live="polite">
      <span className="inline-flex items-center gap-1 font-medium text-ink-2"><Icon size={12} className={rt.status === 'loading' ? 'animate-spin' : ''} aria-hidden />Audio: {STATUS_TEXT[rt.status]}</span>
      {rt.status === 'enabled' && <span>{rt.loops} loop{rt.loops === 1 ? '' : 's'} · {rt.transients} cue{rt.transients === 1 ? '' : 's'}{rt.speaking ? ` · speaking${rt.speaking.paused ? ' (paused)' : ''}` : ''}</span>}
      {rt.status === 'enabled' && rt.spatial !== 'off' && <span>spatial: {rt.spatial === 'flat' ? 'no 3D/map view, flat mix' : rt.spatial === 'gis' ? 'GIS camera' : rt.spatial === 'twin' ? '3D twin camera' : 'site block camera'}</span>}
      {rt.lastError && <span className="text-warn">{rt.lastError}</span>}
    </div>
  );
}

function Slider({ label, value, onChange, disabled }: { label: string; value: number; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center gap-2 text-xs text-ink-2">
      <span className="w-24 shrink-0">{label}</span>
      <input type="range" min={0} max={100} step={1} value={value} disabled={disabled} onChange={e => onChange(Number(e.target.value))}
        className="flex-1 accent-[var(--color-accent,#8ea2ff)]" aria-label={`${label} volume`} aria-valuetext={`${value} percent`} />
      <span className="w-9 text-right font-mono tabular-nums text-ink-3">{value}%</span>
    </label>
  );
}

function EnableButton() {
  const status = useAudioRuntime(s => s.status);
  const on = status === 'enabled';
  return (
    <button onClick={() => void toggleAudio()} disabled={status === 'unsupported' || status === 'loading'} aria-pressed={on}
      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${on ? 'border border-line-strong text-ink-2 hover:border-accent hover:text-ink' : 'bg-accent-strong text-white hover:bg-accent'}`}>
      {on ? <VolumeX size={13} /> : <Volume2 size={13} />}{on ? 'Mute all' : status === 'blocked' ? 'Retry enable' : 'Enable audio'}
    </button>
  );
}

function Mixer({ full }: { full?: boolean }) {
  const p = useAudioPrefs();
  const enabled = useAudioRuntime(s => s.status === 'enabled');
  const setCat = (id: AudioCategory, patch: Partial<{ on: boolean; volume: number }>) =>
    p.update({ profile: 'custom', categories: { ...p.categories, [id]: { ...p.categories[id], ...patch } } });
  return (
    <div className="space-y-2">
      <Slider label="Master" value={p.master} onChange={v => p.update({ master: v })} />
      <label className="flex items-center gap-2 text-xs text-ink-2">
        <span className="w-24 shrink-0">Profile</span>
        <select className="w-full min-w-0 flex-1 rounded-md border border-line bg-panel-2 px-2 py-1 text-xs" value={p.profile} aria-label="Audio profile"
          onChange={e => useAudioPrefs.getState().replace(applyProfile(audioPrefs(), e.target.value as AudioProfile))}>
          {AUDIO_PROFILES.map(o => <option key={o.id} value={o.id} title={o.hint}>{o.label}</option>)}
        </select>
      </label>
      <p className="pl-[6.5rem] text-[11px] text-ink-3">{AUDIO_PROFILES.find(o => o.id === p.profile)?.hint}</p>
      <div className="space-y-1.5 border-t border-line pt-2">
        {AUDIO_CATEGORIES.map(c => (
          <div key={c.id} className="flex items-center gap-2">
            <input type="checkbox" checked={p.categories[c.id].on} onChange={e => setCat(c.id, { on: e.target.checked })} aria-label={`${c.label} on`} />
            <div className="min-w-0 flex-1"><Slider label={c.label} value={p.categories[c.id].volume} onChange={v => setCat(c.id, { volume: v })} disabled={!p.categories[c.id].on} /></div>
            {full && <button className="rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-3 hover:border-accent hover:text-ink disabled:opacity-40"
              disabled={!enabled || !p.categories[c.id].on} onClick={() => getAudioManager().preview(c.id)} title={`Preview: a short labelled test of ${c.label.toLowerCase()} (not a real event)`}
              aria-label={`Preview ${c.label}`}><Play size={10} className="inline" /> test</button>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Header audio button with a compact popover. */
export function AudioMenu() {
  const status = useAudioRuntime(s => s.status);
  const speaking = useAudioRuntime(s => s.speaking);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]')?.focus(); } };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const icon = status === 'enabled' ? (speaking ? Volume1 : Volume2) : status === 'blocked' || status === 'unsupported' ? AlertTriangle : VolumeX;
  return (
    <div className="relative" ref={ref}>
      <IconButton label={`Audio: ${STATUS_TEXT[status]}. Open audio controls (M mutes)`} icon={icon} active={status === 'enabled'} onClick={() => setOpen(o => !o)}
        aria-expanded={open} aria-haspopup="dialog" data-audio-status={status} />
      {open && (
        <div role="dialog" aria-label="Audio controls" className="fixed inset-x-2 top-14 z-50 max-h-[calc(100vh-4.5rem)] overflow-y-auto bg-panel sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[340px] space-y-3 rounded-xl border border-line p-3 shadow-2xl">
          <div className="flex items-center justify-between gap-2"><EnableButton />
            {speaking && <button className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-ink-2 hover:border-accent" onClick={() => emitAudio({ type: 'speech.stop' })}><Square size={11} />Stop speech</button>}</div>
          <StatusLine />
          <Mixer />
          <p className="text-[11px] leading-snug text-ink-3">Sound supplements the screen: every alarm and state stays visible with audio off. Equipment sounds are illustrative. Full options in Settings → Audio.</p>
        </div>
      )}
    </div>
  );
}

/** Full Settings → Audio section. */
export function AudioSettings() {
  const p = useAudioPrefs();
  const rt = useAudioRuntime();
  const offline = usePrefs(s => s.quality === 'offline');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const s = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
    if (!s) return;
    const load = () => setVoices(s.getVoices().filter(v => /^en/i.test(v.lang)));
    load(); s.addEventListener?.('voiceschanged', load);
    return () => s.removeEventListener?.('voiceschanged', load);
  }, []);
  const usable = voices.filter(v => v.localService || (p.remoteVoices && !offline));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><EnableButton />
        <button className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs text-ink-2 hover:border-accent" onClick={() => { getAudioManager().disable(); useAudioPrefs.getState().reset(); }}>
          <RotateCcw size={12} />Reset to safe defaults</button></div>
      <StatusLine />
      <Mixer full />
      <div className="space-y-1.5 border-t border-line pt-2 text-xs text-ink-2">
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={p.spatial} onChange={e => p.update({ spatial: e.target.checked })} />
          <span>Spatial audio<span className="block text-[11px] text-ink-3">Pan and soften equipment and water by the GIS or 3D camera. Alarms and voice are never spatialised. Relative, not acoustic modelling.</span></span></label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={p.thunder} onChange={e => p.update({ thunder: e.target.checked })} />
          <span>Illustrative thunder in heavy rain<span className="block text-[11px] text-ink-3">Off by default. Presentation ambience only, never a detected storm (the run has no lightning data).</span></span></label>
      </div>
      <div className="space-y-1.5 border-t border-line pt-2 text-xs text-ink-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Voice</div>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={p.announce} onChange={e => p.update({ announce: e.target.checked })} />
          <span>Spoken announcements<span className="block text-[11px] text-ink-3">Short sentences for alarms, escalation, recovery and finished jobs, from the event fields only.</span></span></label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={p.narration} onChange={e => p.update({ narration: e.target.checked })} />
          <span>Presentation narration<span className="block text-[11px] text-ink-3">Reads each chapter's real run facts; skipped when the chapter's run is missing. Advancing a chapter cancels the previous narration.</span></span></label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={p.remoteVoices} disabled={offline} onChange={e => p.update({ remoteVoices: e.target.checked })} />
          <span>Allow network voices<span className="block text-[11px] text-ink-3">Some browser voices are generated online: the spoken text (including AI answers) is then sent to the voice provider. Off by default; unavailable in Offline quality.</span></span></label>
        <label className="flex items-center gap-2"><span className="w-24 shrink-0">Voice</span>
          <select className="w-full min-w-0 flex-1 rounded-md border border-line bg-panel-2 px-2 py-1 text-xs" value={p.voiceURI ?? ''} onChange={e => p.update({ voiceURI: e.target.value || null })} aria-label="Speech voice">
            <option value="">{usable.length ? 'First local voice' : 'No permitted voice available'}</option>
            {usable.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang}{v.localService ? ', local' : ', network'})</option>)}
          </select></label>
        <label className="flex items-center gap-2"><span className="w-24 shrink-0">Rate</span>
          <input type="range" min={0.6} max={1.6} step={0.1} value={p.rate} onChange={e => p.update({ rate: Number(e.target.value) })} className="flex-1" aria-label="Speech rate" />
          <span className="w-9 text-right font-mono text-ink-3">{p.rate.toFixed(1)}×</span></label>
        <p className="text-[11px] text-ink-3">Speech: {rt.speech === 'local' ? 'local voice available' : rt.speech === 'remote-only' ? 'only network voices in this browser' : rt.speech === 'none' ? 'not available in this browser' : 'checking voices…'}. Voices differ between browsers and devices.</p>
      </div>
      <p className="text-[11px] leading-snug text-ink-3">
        Every page load starts muted. All sounds are generated in the browser (no downloads, no recordings, no microphone).
        Alarms sound once when forward playback reaches the detector's detection hour; seeking, jumps and run switches never replay
        history. A background tab is silent. Audio is not a certified alarm system and audibility is not guaranteed. Shortcut: <b>M</b> mutes or enables.
      </p>
    </div>
  );
}
