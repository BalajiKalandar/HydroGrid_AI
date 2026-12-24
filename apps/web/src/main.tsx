import React, { Suspense, lazy, useMemo, useState, type ComponentType } from 'react';
import { useAudioBridge } from './lib/audioBridge.ts';
import { PresentationMode, usePresentation } from './components/Presentation.tsx';
import { FpsMeter } from './components/FpsMeter.tsx';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LogoMark } from './components/Logo.tsx';
import { Bot, Box, ChevronDown, ChevronsLeft, ChevronsRight, Droplets, FolderKanban, Globe, LifeBuoy, ListChecks, Network, Presentation, Scale, Settings2, ShieldCheck, Upload, Waves, Zap, type LucideIcon } from 'lucide-react';
import './style.css';
import { useApp, type ScreenId } from './store.ts';
import { useAcknowledgements, useAnomalies, useSteps } from './api.ts';
import { RunBar } from './components/RunBar.tsx';
import { Timeline } from './components/Timeline.tsx';
import { CommandPalette, HeaderContext, HeaderTools, MobileNav, SettingsDrawer, useGlobalKeys, useShell, type NavScreen } from './components/Shell.tsx';
import { applyPrefs, usePrefs } from './lib/preferences.ts';
import { AuthGate, UserChip } from './components/Auth.tsx';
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
const Explorer = screen(() => import('./screens/AssetExplorer.tsx'), 'AssetExplorer');
const studio = () => import('./screens/ProjectStudio.tsx');
const Projects = screen(studio, 'Projects');
const Workspace = screen(studio, 'DataWorkspace');
const Validation = screen(studio, 'DataValidation');
const Twin = screen(studio, 'TwinConfiguration');
const Jobs = screen(studio, 'Jobs');
const PresentationFilesView = screen(() => import('./screens/PresentationFiles.tsx'), 'PresentationFiles');

type LazyScreen = ReturnType<typeof screen>;
interface ScreenDef extends NavScreen { view: LazyScreen; studio?: boolean }
// Main navigation (U1 information architecture). Project Studio folds its five tools under one entry; the four phases
// keep their engineering names; Settings and Help opens the drawer. Asset Explorer (U8) sits after the phases.
const STUDIO: ScreenDef[] = [
  { id: 'projects', label: 'Projects', caption: 'Create · duplicate · switch', icon: FolderKanban, view: Projects, studio: true },
  { id: 'workspace', label: 'Data Workspace', caption: 'Templates · uploads', icon: Upload, view: Workspace, studio: true },
  { id: 'validation', label: 'Data Validation', caption: 'Six layers · assumptions', icon: ShieldCheck, view: Validation, studio: true },
  { id: 'twin', label: 'Twin Configuration', caption: 'Versions · assets', icon: Settings2, view: Twin, studio: true },
  { id: 'jobs', label: 'Simulation Jobs', caption: 'Queue · logs · cancel', icon: ListChecks, view: Jobs, studio: true },
  { id: 'presentation', label: 'Presentation Files', caption: 'Poster · SRS · demo video', icon: Presentation, view: PresentationFilesView, studio: true },
];
const MAIN: ScreenDef[] = [
  { id: 'overview', label: 'Overview', caption: 'Integrated digital twin', icon: Globe, view: Overview },
  { id: 'watershed', label: 'Watershed and Reservoir', caption: 'P1 · catchment · storage', icon: Droplets, view: Watershed, phase: 1 },
  { id: 'generation', label: 'Hybrid Power Generation', caption: 'P2 · hydro · floating solar', icon: Zap, view: Generation, phase: 2 },
  { id: 'electrical', label: 'Electrical Transmission', caption: 'P3 · substation · grid', icon: Network, view: Electrical, phase: 3 },
  { id: 'water', label: 'Water Distribution and Pumped Storage', caption: 'P4 · supply · return pumping', icon: Waves, view: Water, phase: 4 },
  { id: 'explorer', label: 'Asset Explorer', caption: 'Hierarchy · 3D · inspector', icon: Box, view: Explorer },
  { id: 'operations', label: 'Operations and Simulation', caption: 'Dispatch · comparisons · forecast', icon: Scale, view: Operations },
  { id: 'ai', label: 'Central AI', caption: 'Evidence assistant', icon: Bot, view: CentralAI },
];
const SCREENS = [...MAIN, ...STUDIO];
const MOBILE = MAIN.filter(s => ['overview', 'watershed', 'generation', 'electrical', 'water'].includes(s.id));
const preload = (id: ScreenId) => void SCREENS.find(s => s.id === id)?.view.preload();
const Intro = lazy(() => import('./components/Intro.tsx'));

function NavButton({ def, active, collapsed, alarms, onGo, child = false }: { def: NavScreen; active: boolean; collapsed: boolean; alarms?: number; onGo: () => void; child?: boolean }) {
  const { id, label, caption, icon: Icon, phase } = def;
  return (
    <button onClick={onGo} onMouseEnter={() => preload(id)} onFocus={() => preload(id)} aria-current={active ? 'page' : undefined} aria-label={label} title={label}
      className={`group relative mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-2 ${child ? 'py-1.5' : 'py-2'} text-left transition-colors ${active ? 'bg-accent/10 text-ink' : 'text-ink-2 hover:bg-panel-3/70 hover:text-ink'}`}>
      {active && <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-accent shadow-[0_0_10px_var(--glow)]" aria-hidden />}
      <span className={`relative grid shrink-0 place-items-center rounded-lg border bg-panel-2/80 transition-colors ${child ? 'h-6 w-6' : 'h-8 w-8'} ${active ? 'border-accent/50' : 'border-line group-hover:border-line-strong'}`}
        style={phase ? { borderColor: `${PHASE_COLOR[phase]}${active ? 'aa' : '55'}`, boxShadow: active ? `0 0 14px -4px ${PHASE_COLOR[phase]}` : undefined } : undefined}>
        <Icon size={child ? 13 : 15} style={phase ? { color: PHASE_COLOR[phase] } : undefined} className={phase ? '' : active ? 'text-accent' : ''} />
        {!!alarms && <span className="hg-pulse absolute -right-1.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-crit px-1 text-[9px] font-bold text-white" aria-label={`${alarms} active alarms`}>{alarms}</span>}
      </span>
      {!collapsed && (
        <span className="min-w-0">
          <span className={`block truncate font-medium ${child ? 'text-[12.5px]' : 'text-[13px]'}`}>{label}</span>
          {!child && <span className="block truncate text-[11px] text-ink-3">{caption}</span>}
        </span>
      )}
    </button>
  );
}

function App() {
  const { screen, setScreen, navCollapsed, toggleNav, runId, step } = useApp();
  const setSettings = useShell(s => s.setSettings);
  const introReplay = useShell(s => s.intro), setIntro = useShell(s => s.setIntro);
  const setPrefs = usePrefs(s => s.set);
  // Decided once per page load: always on the first visit, then only if the user chose "every reload" in Settings.
  const [bootIntro, setBootIntro] = useState(() => { const p = usePrefs.getState(); return !p.introSeen || p.introEveryLoad; });
  const showIntro = introReplay || bootIntro;
  const anomalies = useAnomalies(runId);
  const acks = useAcknowledgements(runId);
  const steps = useSteps(runId);
  useGlobalKeys(steps.data?.length ?? 0);
  useAudioBridge();
  const presenting = usePresentation(s => s.on);
  const [studioOpen, setStudioOpen] = useState(true);
  const unacked = (anomalies.data ?? []).filter(a => !acks.data?.some(k => k.anomaly_id === a.anomaly_id)).length;
  const alarmsByPhase = useMemo(() => {
    const out: Record<number, number> = {};
    for (const a of activeAt(anomalies.data ?? [], step)) out[a.phase_id] = (out[a.phase_id] ?? 0) + 1;
    return out;
  }, [anomalies.data, step]);
  const def = SCREENS.find(s => s.id === screen) ?? SCREENS.find(s => s.id === 'overview')!;
  const View = def.view.view;
  const inStudio = !!def.studio;
  return (
    <div className="flex h-[100dvh] flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[80] focus:rounded focus:bg-panel focus:px-3 focus:py-2">Skip to content</a>
      <header className="glass-strong relative z-30 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-3 py-2 md:h-16 md:flex-nowrap md:px-4 md:py-0">
        <div className="flex min-w-0 flex-1 basis-0 items-center gap-3 md:flex-none md:basis-auto">
          <div className="shrink-0"><LogoMark size={36} /></div>
          <div className="min-w-0 leading-tight">
            <h1 className="text-[16px] font-semibold tracking-tight text-ink">HydroGrid <span className="text-gradient">AI</span></h1>
            <div className="max-w-56 truncate text-[11px] text-ink-3"><ScopeCaption /></div>
          </div>
        </div>
        <div className="order-3 flex w-full min-w-0 items-center gap-2 overflow-x-auto md:order-none md:w-auto md:overflow-visible md:border-l md:border-line md:pl-4"><ProjectSelector /><RunBar /></div>
        <div className="hidden min-w-0 flex-1 justify-center overflow-hidden 2xl:flex"><HeaderContext /></div>
        <div className="ml-auto flex items-center gap-1 md:ml-0">
          {unacked > 0 && <button onClick={() => setScreen('operations')} className="mr-1 hidden items-center gap-1.5 rounded-full border border-crit/40 bg-crit/10 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-crit/20 lg:inline-flex"
            title="Detector alarms in this run not yet acknowledged by an operator"><span className="h-1.5 w-1.5 rounded-full bg-crit" aria-hidden />{unacked} unacknowledged</button>}
          <HeaderTools /><UserChip />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className={`glass hidden shrink-0 flex-col border-r border-line transition-[width] duration-300 ${presenting ? '' : 'md:flex'} ${navCollapsed ? 'w-16' : 'w-64'}`} aria-label="Screens">
          <div className="flex-1 overflow-y-auto px-2 py-3">
            {MAIN.slice(0, 1).map(d => <NavButton key={d.id} def={d} active={screen === d.id} collapsed={navCollapsed} onGo={() => setScreen(d.id)} />)}
            <div className="mb-0.5">
              <button onClick={() => { if (!inStudio) setScreen('projects'); setStudioOpen(o => (inStudio ? !o : true)); }} aria-expanded={studioOpen} title="Project Studio"
                className={`group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${inStudio ? 'text-ink' : 'text-ink-2 hover:bg-panel-3/70 hover:text-ink'}`}>
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border bg-panel-2/80 ${inStudio ? 'border-accent/50 text-accent' : 'border-line'}`}><FolderKanban size={15} /></span>
                {!navCollapsed && <><span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium">Project Studio</span><span className="block truncate text-[11px] text-ink-3">Data · validation · versions · jobs</span></span>
                  <ChevronDown size={14} className={`text-ink-3 transition-transform ${studioOpen ? '' : '-rotate-90'}`} /></>}
              </button>
              {studioOpen && <div className={navCollapsed ? '' : 'ml-4 border-l border-line pl-2'}>
                {STUDIO.map(d => <NavButton key={d.id} child def={d} active={screen === d.id} collapsed={navCollapsed} onGo={() => setScreen(d.id)} />)}
              </div>}
            </div>
            {!navCollapsed && <div className="mb-1.5 mt-3 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-3">Engineering phases</div>}
            {MAIN.filter(d => d.phase).map(d => <NavButton key={d.id} def={d} active={screen === d.id} collapsed={navCollapsed} alarms={alarmsByPhase[d.phase!]} onGo={() => setScreen(d.id)} />)}
            {!navCollapsed && <div className="mb-1.5 mt-3 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-3">Control room</div>}
            {MAIN.filter(d => !d.phase && d.id !== 'overview').map(d => <NavButton key={d.id} def={d} active={screen === d.id} collapsed={navCollapsed} onGo={() => setScreen(d.id)} />)}
          </div>
          <div className="border-t border-line p-2">
            <button onClick={() => setSettings(true)} title="Settings and Help" aria-label="Settings and Help" className="mb-1 flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-panel-3/70 hover:text-ink">
              <span className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-panel-2/80"><LifeBuoy size={15} /></span>{!navCollapsed && 'Settings and Help'}
            </button>
            <button onClick={toggleNav} className="flex w-full items-center justify-center gap-2 py-1 text-xs text-ink-3 hover:text-ink" aria-label={navCollapsed ? 'Expand navigation' : 'Collapse navigation'}>
              {navCollapsed ? <ChevronsRight size={14} /> : <><ChevronsLeft size={14} /> Collapse</>}
            </button>
          </div>
        </nav>
        <main id="main" className="workspace-grid min-w-0 flex-1 overflow-y-auto p-3 md:p-5">
          <Suspense fallback={<div className="space-y-3 p-2" role="status" aria-label="Loading screen"><div className="skeleton h-10 w-72" /><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map(i => <div key={i} className="skeleton h-20" />)}</div><div className="skeleton h-80" /></div>}>
            <div key={def.id} className="hg-rise">{def.studio ? <View /> : <NeedsVersion key={def.id}><View /></NeedsVersion>}</div>
          </Suspense>
        </main>
      </div>
      <Timeline />
      <MobileNav items={MOBILE} current={screen} onGo={setScreen} />
      <CommandPalette screens={SCREENS} />
      <SettingsDrawer />
      <PresentationMode />
      <FpsMeter />
      {showIntro && <Suspense fallback={null}><Intro onDone={() => { setIntro(false); setBootIntro(false); setPrefs({ introSeen: true }); }} /></Suspense>}
    </div>
  );
}

applyPrefs();
const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><QueryClientProvider client={queryClient}><AuthGate><App /></AuthGate></QueryClientProvider></React.StrictMode>,
);
