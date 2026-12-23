import { Component, type ReactNode } from 'react';
import { MonitorX } from 'lucide-react';

let cached: boolean | undefined;
/** True when the browser can create a WebGL context (checked once). */
export function hasWebGL(): boolean {
  if (cached !== undefined) return cached;
  try {
    const c = document.createElement('canvas');
    cached = !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { cached = false; }
  return cached;
}

function Fallback({ height, what }: { height: number; what: string }) {
  return (
    <div className="grid place-items-center rounded-xl border border-line bg-panel-2 p-6 text-center" style={{ height }} role="status">
      <div className="max-w-sm">
        <MonitorX size={28} className="mx-auto text-ink-3" aria-hidden />
        <p className="mt-2 text-sm font-medium text-ink">{what} unavailable</p>
        <p className="mt-1 text-xs text-ink-3">WebGL could not start in this browser (disabled, unsupported or the GPU context was lost). Every value is still shown on the analytical panels; try the Low quality preset or another browser.</p>
      </div>
    </div>
  );
}

/** U10 graceful fallback for every WebGL view (Cesium map, site block, asset viewer, twins). */
export class GLBoundary extends Component<{ children: ReactNode; height?: number; what?: string }, { failed: boolean }> {
  state = { failed: !hasWebGL() };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <Fallback height={this.props.height ?? 480} what={this.props.what ?? '3D view'} /> : this.props.children; }
}
