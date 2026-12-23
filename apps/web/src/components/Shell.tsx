import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { audioAvailable } from '../lib/audioEvents.ts';
import { usePresentation } from './Presentation.tsx';
import { useFps } from './FpsMeter.tsx';
import { Presentation as PresentIcon, Clock, Command, CornerDownLeft, Expand, FolderKanban, Gauge, Hash, Keyboard, Moon, Pause, Play, Search, Settings, Shrink, SlidersHorizontal, Sun, Volume2, VolumeX, Zap, type LucideIcon } from 'lucide-react';
import { useAnomalies, useAssets, useProjects, useReady, useRuns, useSteps } from '../api.ts';
import { useApp, type ScreenId } from '../store.ts';
import { activeAt } from '../lib/health.ts';
import { istLabel, MODE_LABEL } from '../lib/format.ts';
import { MODE_COLOR, PHASE_COLOR } from '../lib/palette.ts';
import { QUALITIES, THEMES, usePrefs, type MotionPref, type Theme } from '../lib/preferences.ts';
import { Badge, Drawer, IconButton, Kbd, Segmented } from './ui.tsx';

export interface NavScreen { id: ScreenId; label: string; caption: string; icon: LucideIcon; phase?: number }
const PHASE_SCREEN: Record<number, ScreenId> = { 1: 'watershed', 2: 'generation', 3: 'electrical', 4: 'water' };

/** Shell-level UI flags (palette and settings drawer) shared by the header, the keyboard handler and the mobile nav. */
export const useShell = create<{ palette: boolean; settings: boolean; intro: boolean; setPalette: (v: boolean) => void; setSettings: (v: boolean) => void; setIntro: (v: boolean) => void }>(set => ({
  palette: false, settings: false, intro: false, setPalette: palette => set({ palette }), setSettings: settings => set({ settings }), setIntro: intro => set({ intro }),
}));

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** Global shortcuts: Ctrl/⌘+K palette, Space play/pause, ←/→ step, Home/End, ? help. Ignored while typing in a field. */
export function useGlobalKeys(stepCount: number) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const shell = useShell.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); shell.setPalette(!shell.palette); return; }
      if (e.defaultPrevented || typing(e.target) || e.ctrlKey || e.metaKey || e.altKey || shell.palette || shell.settings) return;
      const app = useApp.getState();
      if (!stepCount) return;
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); if (app.step >= stepCount - 1) app.setStep(0); app.setPlaying(!app.playing); }
      else if (e.key === 'ArrowRight' && !(e.target instanceof HTMLInputElement)) app.setStep(Math.min(stepCount - 1, app.step + 1));
      else if (e.key === 'ArrowLeft' && !(e.target instanceof HTMLInputElement)) app.setStep(Math.max(0, app.step - 1));
      else if (e.key === 'Home') app.setStep(0);
      else if (e.key === 'End') app.setStep(stepCount - 1);
      else if (e.key === '?') shell.setSettings(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepCount]);
}

/** Header chip: label above value, used for scenario, simulated time and connectivity. */
function Chip({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="shrink-0 leading-tight" title={title}>
      <div className="text-[9.5px] font-semibold uppercase tracking-[0.16em] text-ink-3">{label}</div>
      <div className="whitespace-nowrap text-[12px] font-medium text-ink">{children}</div>
    </div>
  );
}

/** Live context strip: scenario + dispatch mode, simulated time, API and alarm state. Every value comes from the active run. */
export function HeaderContext() {
  const { runId, step, playing } = useApp();
  const steps = useSteps(runId);
  const ready = useReady();
  const anomalies = useAnomalies(runId);
  const s = steps.data?.[Math.min(step, (steps.data?.length ?? 1) - 1)];
  const active = activeAt(anomalies.data ?? [], step).length;
  const api = ready.data?.ready ? { c: 'bg-ok', t: 'Online' } : ready.isLoading ? { c: 'bg-accent', t: 'Connecting' } : { c: 'bg-crit', t: 'Not ready' };
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      {s && <Chip label={playing ? 'Simulated time · playing' : 'Simulated time'}>
        <span className="tabular-nums">{istLabel(s.timestamp_utc)}</span>
      </Chip>}
      <Chip label="System"><span className="inline-flex items-center gap-1.5" data-api-ready={ready.data?.ready ? "true" : "false"}><span className={`h-2 w-2 rounded-full ${api.c}`} aria-hidden />API {api.t}</span></Chip>
      <Chip label="Alarms" title="Detector alarms active at the selected hour (simulated evidence)">
        {active > 0 ? <span className="inline-flex items-center gap-1.5 text-red-300"><span className="hg-ring h-2 w-2 rounded-full bg-crit" aria-hidden />{active} active</span>
          : <span className="text-ink-2">None</span>}
      </Chip>
    </div>
  );
}

/** Right-hand header tools: search, audio (disabled until A0–A7), theme, settings, fullscreen. */
export function HeaderTools() {
  const { setPalette, setSettings } = useShell();
  const theme = usePrefs(s => s.theme), set = usePrefs(s => s.set);
  const [full, setFull] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const nextTheme: Record<Theme, Theme> = { cinematic: 'light', light: 'contrast', contrast: 'cinematic' };
  return (
    <div className="flex items-center gap-1">
      <button onClick={() => setPalette(true)} className="hidden items-center gap-2 rounded-lg border border-line bg-panel-2/70 px-2.5 py-1.5 text-xs text-ink-3 transition-colors hover:border-line-strong hover:text-ink md:flex" aria-label="Search and commands (Ctrl+K)">
        <Search size={14} /> <span className="hidden lg:inline">Search</span> <Kbd>Ctrl K</Kbd>
      </button>
      <IconButton className="md:hidden" label="Search and commands" icon={Search} onClick={() => setPalette(true)} />
      <IconButton label="Audio: not available yet (Intelligent Audio A0–A7 is a separate release)" icon={VolumeX} disabled />
      <IconButton label={`Theme: ${THEMES.find(t => t.id === theme)?.label}. Switch to ${THEMES.find(t => t.id === nextTheme[theme])?.label}`}
        icon={theme === 'light' ? Sun : theme === 'contrast' ? Gauge : Moon} onClick={() => set({ theme: nextTheme[theme] })} />
      <IconButton label="Presentation mode: guided tour over real runs" icon={PresentIcon} onClick={() => usePresentation.getState().set(true)} />
      <IconButton label="Settings and help" icon={Settings} onClick={() => setSettings(true)} />
      <IconButton className="hidden sm:grid" label={full ? 'Exit fullscreen' : 'Fullscreen'} icon={full ? Shrink : Expand}
        onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined)} />
    </div>
  );
}

interface PaletteItem { id: string; group: string; label: string; hint?: string; icon: LucideIcon; color?: string; run: () => void; keywords?: string }

/** Ctrl+K: screens, projects, assets, scenarios (their runs), simulation hours and commands, filtered as you type. */
export function CommandPalette({ screens }: { screens: NavScreen[] }) {
  const { palette, setPalette, setSettings } = useShell();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const app = useApp();
  const projects = useProjects();
  const assets = useAssets();
  const runs = useRuns();
  const steps = useSteps(app.runId);
  const prefs = usePrefs();
  useEffect(() => { if (palette) { setQ(''); setSel(0); } }, [palette]);
  const close = () => setPalette(false);
  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    for (const s of screens) out.push({ id: `screen:${s.id}`, group: 'Screens', label: s.label, hint: s.caption, icon: s.icon, color: s.phase ? PHASE_COLOR[s.phase] : undefined, run: () => app.setScreen(s.id) });
    const count = steps.data?.length ?? 0;
    const hour = q.trim().match(/^(?:h|hour)?\s*(\d{1,3})$/i);
    if (hour && count) {
      const n = Math.min(count, Math.max(1, Number(hour[1])));
      const s = steps.data![n - 1];
      out.push({ id: `hour:${n}`, group: 'Simulation hour', label: `Go to hour ${n} of ${count}`, hint: istLabel(s.timestamp_utc), icon: Clock, run: () => app.setStep(n - 1), keywords: q });
    }
    out.push(
      { id: 'cmd:play', group: 'Commands', label: app.playing ? 'Pause playback' : 'Play simulation', icon: app.playing ? Pause : Play, run: () => app.setPlaying(!app.playing), keywords: 'timeline start stop' },
      { id: 'cmd:first', group: 'Commands', label: 'Restart timeline from hour 1', icon: Clock, run: () => app.setStep(0) },
      ...THEMES.filter(t => t.id !== prefs.theme).map(t => ({ id: `theme:${t.id}`, group: 'Commands', label: `Theme: ${t.label}`, hint: t.hint, icon: t.id === 'light' ? Sun : t.id === 'contrast' ? Gauge : Moon, run: () => prefs.set({ theme: t.id }), keywords: 'appearance dark light contrast' })),
      { id: 'cmd:motion', group: 'Commands', label: prefs.motion === 'reduced' ? 'Allow motion' : 'Reduce motion', icon: Zap, run: () => prefs.set({ motion: prefs.motion === 'reduced' ? 'system' : 'reduced' }), keywords: 'animation accessibility' },
      { id: 'cmd:present', group: 'Commands', label: 'Start presentation mode', icon: PresentIcon, run: () => usePresentation.getState().set(true), keywords: 'jury demo tour guided' },
      { id: 'cmd:fps', group: 'Commands', label: 'Toggle performance meter (FPS)', icon: Gauge, run: () => useFps.getState().toggle(), keywords: 'fps frame rate performance' },
      { id: 'cmd:intro', group: 'Commands', label: 'Replay cinematic intro', icon: Play, run: () => useShell.getState().setIntro(true), keywords: 'introduction globe tour' },
      { id: 'cmd:settings', group: 'Commands', label: 'Settings, quality and help', icon: SlidersHorizontal, run: () => setSettings(true), keywords: 'preferences keyboard shortcuts' },
      { id: 'cmd:nav', group: 'Commands', label: app.navCollapsed ? 'Expand navigation' : 'Collapse navigation', icon: Command, run: () => app.toggleNav() },
    );
    for (const p of projects.data ?? []) out.push({ id: `project:${p.project_id}`, group: 'Projects', label: `${p.project_code} · ${p.name}`, hint: p.latest_version ? `v${p.latest_version} · ${p.data_mode}` : 'no frozen version', icon: FolderKanban,
      run: () => app.setScope(p.project_id, p.latest_version_id ?? undefined), keywords: p.description });
    const scen = new Map<string, NonNullable<typeof runs.data>[number]>();
    for (const r of runs.data ?? []) if (!scen.has(r.scenario_id)) scen.set(r.scenario_id, r);
    for (const r of scen.values()) out.push({ id: `scenario:${r.scenario_id}`, group: 'Scenarios (latest run)', label: `${r.scenario_id} · ${r.scenario_name}`, hint: `${MODE_LABEL[r.dispatch_mode]} · ${r.duration_hours} h`, icon: Hash, color: MODE_COLOR[r.dispatch_mode],
      run: () => app.setRun(r.simulation_run_id) });
    for (const f of assets.data?.features ?? []) {
      const p = f.properties;
      out.push({ id: `asset:${f.id}`, group: 'Assets', label: p.name, hint: `${p.asset_code} · ${p.asset_type.replace(/_/g, ' ')}`, icon: Gauge, color: PHASE_COLOR[p.phase_id],
        run: () => { app.setScreen(PHASE_SCREEN[p.phase_id] ?? 'overview'); app.setAsset(f.id); }, keywords: `${p.asset_code} ${p.asset_type}` });
    }
    return out;
  }, [screens, projects.data, assets.data, runs.data, steps.data, q, app, prefs, setSettings]);
  const filtered = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (i: PaletteItem) => terms.every(t => `${i.label} ${i.hint ?? ''} ${i.group} ${i.keywords ?? ''}`.toLowerCase().includes(t)) || i.id.startsWith('hour:');
    const res = terms.length ? items.filter(hit) : items.filter(i => i.group !== 'Assets');
    return res.slice(0, 60);
  }, [items, q]);
  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => { list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const choose = (i?: PaletteItem) => { if (!i) return; close(); i.run(); };
  let lastGroup = '';
  return (
    <Drawer open={palette} onClose={close} side="center" width="w-[640px]" title={<span className="inline-flex items-center gap-2"><Command size={14} className="text-accent" /> Go to anything</span>}>
      <div className="border-b border-line p-3">
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Screens, projects, assets, scenarios, “hour 18”, commands…"
          aria-label="Search" aria-controls="palette-list" aria-activedescendant={filtered[sel] ? `pi-${sel}` : undefined} className="w-full px-3 py-2.5 text-sm"
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel(i => Math.min(filtered.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(i => Math.max(0, i - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); choose(filtered[sel]); }
          }} />
      </div>
      <div ref={list} id="palette-list" role="listbox" className="max-h-[52vh] overflow-y-auto p-2">
        {!filtered.length && <p className="p-4 text-center text-sm text-ink-3">Nothing matches “{q}”.</p>}
        {filtered.map((it, i) => {
          const head = it.group !== lastGroup ? (lastGroup = it.group) : null;
          return (
            <div key={it.id}>
              {head && <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-3">{head}</div>}
              <button id={`pi-${i}`} data-i={i} role="option" aria-selected={i === sel} onMouseMove={() => setSel(i)} onClick={() => choose(it)}
                className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left ${i === sel ? 'bg-accent/12 ring-1 ring-accent/35' : ''}`}>
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-panel-2"><it.icon size={14} style={it.color ? { color: it.color } : undefined} className={it.color ? '' : 'text-ink-2'} /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-[13px] text-ink">{it.label}</span>{it.hint && <span className="block truncate text-[11px] text-ink-3">{it.hint}</span>}</span>
                {i === sel && <CornerDownLeft size={13} className="text-ink-3" aria-hidden />}
              </button>
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-[11px] text-ink-3"><Kbd>↑↓</Kbd> move <Kbd>Enter</Kbd> open <Kbd>Esc</Kbd> close</div>
    </Drawer>
  );
}

const SHORTCUTS: [string, string][] = [['Ctrl / ⌘ + K', 'Search and commands'], ['Space', 'Play / pause the timeline'], ['← →', 'Previous / next simulated hour'],
  ['Home / End', 'First / last hour'], ['?', 'This panel'], ['Esc', 'Close dialogs']];

function PerfToggle() {
  const { on, toggle } = useFps();
  return <label className="mt-2 flex items-center gap-2 text-xs text-ink-2"><input type="checkbox" checked={on} onChange={toggle} />Show performance meter (measured frames per second)</label>;
}

const AUDIO_CATEGORIES = ['Alarms (by severity)', 'Voice announcements', 'AI read-aloud', 'Rain and wind ambience', 'Water and spillway', 'Turbines and generators', 'Transformers', 'Pumps'];

/**
 * Audio control layout for the A0–A7 release. Every control is disabled while no audio engine is registered, and the
 * reason is stated; audio stays muted until a future engine exists and the user explicitly enables it.
 */
function AudioControls() {
  const available = audioAvailable();
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-line-strong p-3 text-xs text-ink-3">
        <Volume2 size={15} className="mt-0.5 shrink-0" aria-hidden />
        <span>{available ? 'Audio engine connected.' : 'Not available yet: Intelligent Audio (A0–A7) is a separate release. These controls show the planned layout and are disabled; no sound is played and nothing is recorded.'}</span>
      </div>
      <fieldset disabled={!available} className="space-y-1.5 opacity-60" aria-label="Audio settings (unavailable)">
        <label className="flex items-center justify-between text-xs text-ink-2"><span className="font-medium">Master audio</span><input type="checkbox" checked={false} readOnly aria-label="Master audio (muted)" /></label>
        <label className="flex items-center gap-2 text-xs text-ink-2"><span className="w-24">Master volume</span><input type="range" min={0} max={100} value={0} readOnly className="flex-1" aria-label="Master volume" /></label>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-1">
          {AUDIO_CATEGORIES.map(c => <label key={c} className="flex items-center gap-1.5 text-[11px] text-ink-3"><input type="checkbox" checked={false} readOnly />{c}</label>)}
        </div>
      </fieldset>
    </div>
  );
}

/** Settings and help: theme, motion, rendering quality, external basemap consent, audio placeholder, shortcuts, data honesty notes. */
export function SettingsDrawer() {
  const { settings, setSettings } = useShell();
  const prefs = usePrefs();
  const close = () => setSettings(false);
  return (
    <Drawer open={settings} onClose={close} title="Settings and help">
      <div className="space-y-5 p-4 text-sm">
        <Section title="Theme"><Segmented label="Theme" value={prefs.theme} options={THEMES} onChange={t => prefs.set({ theme: t })} />
          <p className="mt-1.5 text-xs text-ink-3">{THEMES.find(t => t.id === prefs.theme)?.hint}. Status colours keep their meaning and always carry an icon or label.</p></Section>
        <Section title="Motion"><Segmented<MotionPref> label="Motion" value={prefs.motion} onChange={m => prefs.set({ motion: m })}
          options={[{ id: 'system', label: 'Follow system' }, { id: 'reduced', label: 'Reduced' }, { id: 'full', label: 'Full' }]} />
          <p className="mt-1.5 text-xs text-ink-3">Reduced motion stops decorative animation, camera flights and particles. Simulation playback still steps hour by hour.</p></Section>
        <Section title="Rendering quality"><Segmented label="Rendering quality" value={prefs.quality} options={QUALITIES} onChange={q => prefs.set({ quality: q, ...(q === 'offline' ? { externalMaps: false } : {}) })} />
          <p className="mt-1.5 text-xs text-ink-3">{QUALITIES.find(q => q.id === prefs.quality)?.hint}.</p>
          <PerfToggle /></Section>
        <Section title="Introduction">
          <button className="rounded-lg border border-line-strong px-3 py-1.5 text-xs text-ink-2 hover:border-accent hover:text-ink" onClick={() => { close(); useShell.getState().setIntro(true); }}>Replay cinematic intro</button>
          <p className="mt-1.5 text-xs text-ink-3">Shown once on first visit; it never blocks the workspace (Skip, Esc or Enter).</p>
        </Section>
        <Section title="Map tiles">
          <label className="flex items-start gap-2.5 text-ink-2">
            <input type="checkbox" className="mt-1" checked={prefs.externalMaps} disabled={prefs.quality === 'offline'} onChange={e => prefs.set({ externalMaps: e.target.checked })} />
            <span>Allow external basemap tiles (OpenStreetMap, Esri imagery, CARTO, OpenTopoMap, EOX Sentinel‑2).
              <span className="block text-xs text-ink-3">Tile requests tell the provider which area you are viewing. Off by default; the engineering basemap works fully offline. No project data is sent.</span></span>
          </label>
        </Section>
        <Section title="Audio">
          <AudioControls />
        </Section>
        <Section title="Keyboard shortcuts">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">{SHORTCUTS.map(([k, v]) => [<dt key={k}><Kbd>{k}</Kbd></dt>, <dd key={`${k}d`} className="text-ink-2">{v}</dd>])}</dl>
        </Section>
        <Section title="About the data">
          <ul className="list-disc space-y-1 pl-4 text-xs text-ink-2">
            <li>Every value comes from the deterministic simulation engine or uploaded project data. Simulated values are labelled; nothing is a live field measurement.</li>
            <li>Alarms come from detectors run on simulated observations. AI recommendations are advisory and need human approval; HydroGrid never actuates equipment.</li>
            <li>Illustrative 3D geometry and synthetic terrain are labelled as such on each view.</li>
          </ul>
          <div className="mt-2 flex flex-wrap gap-1.5"><Badge tone="amber">Simulated · no actuation</Badge><Badge tone="violet">Advisory AI</Badge></div>
        </Section>
      </div>
    </Drawer>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h4 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-3">{title}</h4>{children}</section>;
}

/** Bottom navigation on phones: the five main destinations plus search for everything else. */
export function MobileNav({ items, current, onGo }: { items: NavScreen[]; current: ScreenId; onGo: (id: ScreenId) => void }) {
  const setPalette = useShell(s => s.setPalette);
  return (
    <nav aria-label="Screens" className="glass-strong z-30 grid shrink-0 grid-cols-6 border-t border-line md:hidden">
      {items.map(({ id, label, icon: Icon, phase }) => (
        <button key={id} onClick={() => onGo(id)} aria-current={current === id ? 'page' : undefined}
          className={`flex flex-col items-center gap-0.5 py-2 text-[10px] ${current === id ? 'text-accent' : 'text-ink-3'}`}>
          <Icon size={18} style={phase && current !== id ? { color: PHASE_COLOR[phase] } : undefined} />{label.split(' ')[0]}
        </button>
      ))}
      <button onClick={() => setPalette(true)} className="flex flex-col items-center gap-0.5 py-2 text-[10px] text-ink-3"><Keyboard size={18} />More</button>
    </nav>
  );
}
