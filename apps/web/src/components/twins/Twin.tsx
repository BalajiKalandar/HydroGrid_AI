import { Component, lazy, Suspense, type ReactNode } from 'react';
import type { TwinKind } from '../../lib/twins.ts';
import type { Step } from '../../lib/types.ts';
import { Empty } from '../ui.tsx';

// Three.js / React Three Fiber are loaded on demand so the main bundle (Cesium + ECharts) does not grow.
const EquipmentTwin = lazy(() => import('./EquipmentTwin.tsx'));

class WebGlBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <Empty>3D view unavailable (WebGL could not start in this browser). All values remain on the 2D panels.</Empty> : this.props.children; }
}

export function Twin(props: { kind: TwinKind; step: Step; height?: number; panel?: boolean; hour?: number; compact?: boolean }) {
  return (
    <WebGlBoundary>
      <Suspense fallback={<div className="grid place-items-center rounded-md border border-line bg-[#070b11] text-xs text-ink-3" style={{ height: props.height ?? 420 }}>Loading 3D twin…</div>}>
        <EquipmentTwin {...props} />
      </Suspense>
    </WebGlBoundary>
  );
}
