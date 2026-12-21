import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Bot, Droplets, Globe, Network, Scale, Waves, Zap, type LucideIcon } from 'lucide-react';
import './style.css';
import { useApp, type ScreenId } from './store.ts';
import { useReady } from './api.ts';
import { RunBar, StepTimeline } from './components/RunBar.tsx';
import { Badge } from './components/ui.tsx';
import { Overview } from './screens/Overview.tsx';
import { Watershed } from './screens/Watershed.tsx';
import { Generation } from './screens/Generation.tsx';
import { Electrical } from './screens/Electrical.tsx';
import { Water } from './screens/Water.tsx';
import { Operations } from './screens/Operations.tsx';
import { CentralAI } from './screens/CentralAI.tsx';

const SCREENS: { id: ScreenId; label: string; icon: LucideIcon; view: () => React.JSX.Element }[] = [
  { id: 'overview', label: 'Overview', icon: Globe, view: Overview },
  { id: 'watershed', label: 'P1 Watershed', icon: Droplets, view: Watershed },
  { id: 'generation', label: 'P2 Generation', icon: Zap, view: Generation },
  { id: 'electrical', label: 'P3 Electrical', icon: Network, view: Electrical },
  { id: 'water', label: 'P4 Water', icon: Waves, view: Water },
  { id: 'operations', label: 'Operations', icon: Scale, view: Operations },
  { id: 'ai', label: 'Central AI', icon: Bot, view: CentralAI },
];

function App() {
  const { screen, setScreen } = useApp();
  const ready = useReady();
  const View = SCREENS.find(s => s.id === screen)!.view;
  return (
    <div className="flex h-screen flex-col">
      <header className="relative flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-bold text-slate-900">HydroGrid AI</h1>
          <Badge tone="amber">HG-001 · fictional synthetic case · simulated, no actuation</Badge>
          <Badge tone={ready.data?.ready ? 'green' : 'red'}>{ready.data?.ready ? 'API ready' : ready.isLoading ? 'Connecting…' : 'API not ready'}</Badge>
        </div>
        <RunBar />
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="w-48 shrink-0 border-r border-slate-200 bg-white p-2">
          {SCREENS.map(({ id, label, icon: Icon }) => (
            <button key={id} onClick={() => setScreen(id)} aria-current={screen === id ? 'page' : undefined}
              className={`mb-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${screen === id ? 'bg-blue-50 font-medium text-blue-800' : 'text-slate-700 hover:bg-slate-50'}`}>
              <Icon size={16} />{label}
            </button>
          ))}
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto p-4"><View /></main>
      </div>
      <StepTimeline />
    </div>
  );
}

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><QueryClientProvider client={queryClient}><App /></QueryClientProvider></React.StrictMode>,
);
