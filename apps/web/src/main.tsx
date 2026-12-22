import React, { Suspense, lazy, useMemo, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Bot, ChevronsLeft, ChevronsRight, Droplets, FolderKanban, Globe, ListChecks, Network, Scale, Settings2, ShieldCheck, Upload, Waves, Zap, type LucideIcon } from 'lucide-react';
import './style.css';
import { useApp, type ScreenId } from './store.ts';
import { useAcknowledgements, useAnomalies, useReady } from './api.ts';
import { RunBar, StepTimeline } from './components/RunBar.tsx';
import { AuthGate, UserChip } from './components/Auth.tsx';
import { Status } from './components/ui.tsx';
import { activeAt } from './lib/health.ts';
import { PHASE_COLOR } from './lib/palette.ts';
import { NeedsVersion, ProjectSelector, ScopeCaption } from './screens/ProjectStudio.tsx';
// Each screen is its own chunk, loaded on first visit (or on hover / focus of its nav button), so the shell and the
// default screen do not wait for the other six screens, the Cesium map or the equipment twins.
function screen<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) {
  let pending: Promise<unknown> | undefined;
  const preload = () => (pending ??= load());
  return { view: lazy(() => load().then(m => ({ default: m[name] }))), preload };
}
const Overview = screen(() => import('./screens/Overview.tsx'), 'Overview');
const Watershed = screen(() => import('./screens/Watershed.tsx'), 'Watershed');
const Generation = screen(() => import('./screens/Generation.tsx'), 'Generation');
const Electrical = screen(() => import('./screens/Electrical.tsx'), 'Electrical');
const Water = screen(() => import('./screens/Water.tsx'), 'Water');
const Operations = screen(() => import('./screens/Operations.tsx'), 'Operations');
const CentralAI = screen(() => import('./screens/CentralAI.tsx'), 'CentralAI');
const studio = () => import('./screens/ProjectStudio.tsx');
const Projects = screen(studio, 'Projects');
const Workspace = screen(studio, 'DataWorkspace');
const Validation = screen(studio, 'DataValidation');
const Twin = screen(studio, 'TwinConfiguration');
const Jobs = screen(studio, 'Jobs');

type LazyScreen = ReturnType<typeof screen>;
interface ScreenDef { id: ScreenId; label: string; caption: string; icon: LucideIcon; view: LazyScreen; phase?: number; studio?: boolean }
const GROUPS: { title: string; screens: ScreenDef[] }[] = [
  { title: 'Project Studio', screens: [
    { id: 'projects', label: 'Projects', caption: 'Create · duplicate · switch', icon: FolderKanban, view: Projects, studio: true },
    { id: 'workspace', label: 'Data Workspace', caption: 'Templates · uploads', icon: Upload, view: Workspace, studio: true },
    { id: 'validation', label: 'Data Validation', caption: 'Six layers · assumptions', icon: ShieldCheck, view: Validation, studio: true },
    { id: 'twin', label: 'Twin Configuration', caption: 'Versions · assets', icon: Settings2, view: Twin, studio: true },
    { id: 'jobs', label: 'Simulation Jobs', caption: 'Queue · logs · cancel', icon: ListChecks, view: Jobs, studio: true },
  ] },
  { title: 'System', screens: [{ id: 'overview', label: 'Overview', caption: 'Integrated GIS twin', icon: Globe, view: Overview }] },
  { title: 'Phases', screens: [
    { id: 'watershed', label: 'P1 Watershed', caption: 'Catchment · reservoirs', icon: Droplets, view: Watershed, phase: 1 },
    { id: 'generation', label: 'P2 Generation', caption: 'Hydro · floating solar', icon: Zap, view: Generation, phase: 2 },
    { id: 'electrical', label: 'P3 Electrical', caption: 'Substation · grid', icon: Network, view: Electrical, phase: 3 },
    { id: 'water', label: 'P4 Water', caption: 'Distribution · pumping', icon: Waves, view: Water, phase: 4 },
  ] },
  { title: 'Control room', screens: [
    { id: 'operations', label: 'Operations', caption: 'Dispatch comparison', icon: Scale, view: Operations },
    { id: 'ai', label: 'Central AI', caption: 'Evidence assistant', icon: Bot, view: CentralAI },
  ] },
];
const SCREENS = GROUPS.flatMap(g => g.screens);
const preload = (id: ScreenId) => void SCREENS.find(s => s.id === id)?.view.preload();

function App() {
  const { screen, setScreen, navCollapsed, toggleNav, runId, step } = useApp();
  const ready = useReady();
  const anomalies = useAnomalies(runId);
  const acks = useAcknowledgements(runId);
  const unacked = (anomalies.data ?? []).filter(a => !acks.data?.some(k => k.anomaly_id === a.anomaly_id)).length;
  const alarmsByPhase = useMemo(() => {
    const out: Record<number, number> = {};
    for (const a of activeAt(anomalies.data ?? [], step)) out[a.phase_id] = (out[a.phase_id] ?? 0) + 1;
    return out;
  }, [anomalies.data, step]);
  const def = SCREENS.find(s => s.id === screen) ?? SCREENS.find(s => s.id === 'overview')!;
  const View = def.view.view;
  return (
    <div className="flex h-screen flex-col">
      <header className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-line bg-panel px-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-gradient-to-br from-sky-500 to-cyan-600 shadow-[0_0_12px_rgba(56,189,248,0.35)]">
            <Waves size={18} className="text-white" />
          </div>
          <div className="min-w-0 leading-tight">
            <h1 className="text-[15px] font-semibold tracking-wide text-ink">HydroGrid AI</h1>
            <div className="truncate text-[11px] text-ink-3"><ScopeCaption /></div>
          </div>
          <div className="ml-3 hidden items-center gap-3 border-l border-line pl-4 lg:flex">
            {ready.data?.ready ? <Status kind="ok">API ready</Status>
              : <Status kind={ready.isLoading ? 'info' : 'alarm'}>{ready.isLoading ? 'Connecting…' : 'API not ready'}</Status>}
            <Status kind="warn">Simulated · no actuation</Status>
            {unacked > 0 && <Status kind="alarm">{unacked} alarm{unacked > 1 ? 's' : ''} not acknowledged</Status>}
          </div>
        </div>
        <div className="flex items-center gap-3"><ProjectSelector /><RunBar /><UserChip /></div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className={`flex shrink-0 flex-col border-r border-line bg-panel transition-[width] ${navCollapsed ? 'w-14' : 'w-56'}`} aria-label="Screens">
          <div className="flex-1 overflow-y-auto px-2 py-3">
            {GROUPS.map(g => (
              <div key={g.title} className="mb-4">
                {!navCollapsed && <div className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-3">{g.title}</div>}
                {g.screens.map(({ id, label, caption, icon: Icon, phase }) => {
                  const active = screen === id;
                  const alarms = phase ? alarmsByPhase[phase] ?? 0 : 0;
                  return (
                    <button key={id} onClick={() => setScreen(id)} onMouseEnter={() => preload(id)} onFocus={() => preload(id)} aria-current={active ? 'page' : undefined} aria-label={label} title={label}
                      className={`group relative mb-0.5 flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors ${active ? 'bg-sky-500/10 text-ink' : 'text-ink-2 hover:bg-panel-3 hover:text-ink'}`}>
                      {active && <span className="absolute inset-y-1 left-0 w-[3px] rounded-full bg-accent" aria-hidden />}
                      <span className="relative grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-panel-2"
                        style={phase ? { borderColor: `${PHASE_COLOR[phase]}66` } : undefined}>
                        <Icon size={15} style={phase ? { color: PHASE_COLOR[phase] } : undefined} className={phase ? '' : active ? 'text-accent' : ''} />
                        {alarms > 0 && <span className="hg-pulse absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-crit px-1 text-[9px] font-bold text-white">{alarms}</span>}
                      </span>
                      {!navCollapsed && (
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium">{label}</span>
                          <span className="block truncate text-[11px] text-ink-3">{caption}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <button onClick={toggleNav} className="flex items-center justify-center gap-2 border-t border-line py-2 text-xs text-ink-3 hover:text-ink" aria-label={navCollapsed ? 'Expand navigation' : 'Collapse navigation'}>
            {navCollapsed ? <ChevronsRight size={14} /> : <><ChevronsLeft size={14} /> Collapse</>}
          </button>
        </nav>
        <main className="workspace-grid min-w-0 flex-1 overflow-y-auto p-5">
          <Suspense fallback={<div className="p-6 text-sm text-ink-3" role="status">Loading screen…</div>}>{def.studio ? <View /> : <NeedsVersion key={def.id}><View /></NeedsVersion>}</Suspense>
        </main>
      </div>
      <StepTimeline />
    </div>
  );
}

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><QueryClientProvider client={queryClient}><AuthGate><App /></AuthGate></QueryClientProvider></React.StrictMode>,
);
