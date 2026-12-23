/** U7 Project Studio visuals: project thumbnails from each project's own DEM, lifecycle rings and the studio stepper. */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Database, FlaskConical, Lock, ShieldCheck } from 'lucide-react';
import { api, type ProjectListItem } from '../api.ts';
import { hillshadeDataUrl } from '../lib/demImagery.ts';
import { usePrefs } from '../lib/preferences.ts';
import type { VersionTerrain } from '../lib/terrain.ts';
import { useApp, type ScreenId } from '../store.ts';

/** Same cache key as useTerrain, so the active version's terrain is fetched once. */
const useVersionTerrain = (versionId?: string | null) => useQuery({ queryKey: ['terrain', versionId], enabled: !!versionId, staleTime: Infinity, retry: 0,
  queryFn: () => api<VersionTerrain>(`/api/versions/${versionId}/terrain`) });

/** Hillshade of the project's latest frozen version DEM; an honest placeholder when there is no version or DEM. */
export function ProjectThumb({ project, className = 'h-28' }: { project: ProjectListItem; className?: string }) {
  const terrain = useVersionTerrain(project.latest_version_id);
  const theme = usePrefs(p => p.theme);
  const url = useMemo(() => (terrain.data?.grid && terrain.data.source !== 'flat_fallback' ? hillshadeDataUrl(terrain.data.grid, theme === 'light' ? 'light' : 'dark') : undefined), [terrain.data, theme]);
  const note = !project.latest_version_id ? 'no frozen version' : terrain.isLoading ? 'loading DEM…' : url ? (terrain.data?.source === 'project_dem' ? 'project DEM' : 'synthetic DEM') : 'no DEM in this version';
  return (
    <div className={`relative overflow-hidden rounded-lg border border-line ${className}`} style={{ background: 'linear-gradient(135deg, var(--color-panel-3), var(--color-panel-2))' }}>
      {url ? <img src={url} alt={`Terrain of ${project.project_code}`} className="h-full w-full object-cover opacity-90" />
        : <div className="grid h-full w-full place-items-center font-display text-3xl font-bold tracking-tight text-ink-3/50" aria-hidden>{project.project_code}</div>}
      <span className="absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-slate-200">{note}</span>
    </div>
  );
}

export type Stage = { id: string; label: string; done: boolean; screen: ScreenId; icon: typeof Database };

/** Lifecycle stages derived only from the project list fields the API returns. */
export function stagesFor(p: Pick<ProjectListItem, 'builtin' | 'dataset_count' | 'latest_version' | 'latest_run'> & { latest_validation: { ready: boolean } | null }): Stage[] {
  return [
    { id: 'data', label: 'Data', done: p.builtin || p.dataset_count > 0, screen: 'workspace', icon: Database },
    { id: 'valid', label: 'Validated', done: p.builtin || !!p.latest_validation?.ready, screen: 'validation', icon: ShieldCheck },
    { id: 'version', label: 'Frozen version', done: !!p.latest_version, screen: 'twin', icon: Lock },
    { id: 'run', label: 'Simulated', done: !!p.latest_run, screen: 'jobs', icon: FlaskConical },
  ];
}

/** Ring with one segment per lifecycle stage. */
export function LifecycleRing({ stages, size = 44 }: { stages: Stage[]; size?: number }) {
  const r = 18, c = 2 * Math.PI * r, seg = c / stages.length;
  const done = stages.filter(s => s.done).length;
  return (
    <svg viewBox="0 0 44 44" width={size} height={size} role="img" aria-label={`${done} of ${stages.length} lifecycle stages complete`}>
      {stages.map((s, i) => (
        <circle key={s.id} cx={22} cy={22} r={r} fill="none" strokeWidth={4} strokeLinecap="butt"
          stroke={s.done ? 'var(--color-accent)' : 'var(--color-panel-3)'} strokeDasharray={`${seg - 3} ${c - seg + 3}`} strokeDashoffset={-i * seg} transform="rotate(-90 22 22)" />
      ))}
      <text x={22} y={26} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--color-ink)">{done}/{stages.length}</text>
    </svg>
  );
}

/** Stepper across the studio screens for the active project; each step opens its screen. */
export function StudioStepper({ stages }: { stages: Stage[] }) {
  const { screen, setScreen } = useApp();
  return (
    <ol className="flex flex-wrap items-center gap-1" aria-label="Project lifecycle">
      {stages.map((s, i) => {
        const Icon = s.done ? Check : s.icon;
        const here = screen === s.screen;
        return (
          <li key={s.id} className="flex items-center gap-1">
            {i > 0 && <span className={`h-px w-6 ${stages[i - 1].done ? 'bg-accent' : 'bg-line-strong'}`} aria-hidden />}
            <button onClick={() => setScreen(s.screen)} aria-current={here ? 'step' : undefined}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${here ? 'border-accent bg-accent/15 text-accent' : s.done ? 'border-accent/40 text-ink-2 hover:text-ink' : 'border-line-strong text-ink-3 hover:text-ink-2'}`}>
              <Icon size={12} aria-hidden />{s.label}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
