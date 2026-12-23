// HTML labels anchored to 3D positions, without drei <Html>.
// drei's Html creates one React root per label and unmounts it synchronously inside a layout-effect cleanup, which
// React 19 reports ("Attempted to synchronously unmount a root…") and which can throw `removeChild NotFoundError` when
// the canvas leaves the page. Here the labels live in one ordinary React-DOM overlay next to the <Canvas>: <Label3D>
// (inside the canvas) registers an anchor object and its content, <LabelProjector> (inside the canvas) moves the DOM
// nodes every frame, and <LabelOverlay> (outside the canvas) renders them. The R3F <Canvas> bridges React context, so a
// single <LabelLayerProvider> around the canvas and the overlay connects the three.
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

interface Entry { obj: THREE.Object3D | null; node: ReactNode; z: number; style?: CSSProperties; el: HTMLDivElement | null }

class LabelLayer {
  entries = new Map<number, Entry>();
  private listeners = new Set<() => void>();
  private next = 1;
  version = 0;
  invalidate: (() => void) | undefined;
  id() { return this.next++; }
  notify() { this.version++; this.listeners.forEach(l => l()); this.invalidate?.(); }
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  snapshot = () => this.version;
}

const Ctx = createContext<LabelLayer | null>(null);

export function LabelLayerProvider({ children }: { children: ReactNode }) {
  const [layer] = useState(() => new LabelLayer());
  return <Ctx.Provider value={layer}>{children}</Ctx.Provider>;
}

/** Inside the canvas: an anchor at `position` (relative to the parent group) whose label shows centred on screen. */
export function Label3D({ position, z = 20, style, children }: { position: [number, number, number]; z?: number; style?: CSSProperties; children: ReactNode }) {
  const layer = useContext(Ctx);
  const ref = useRef<THREE.Group>(null);
  const [id] = useState(() => layer?.id() ?? 0);
  useEffect(() => {
    if (!layer) return;
    const prev = layer.entries.get(id);
    layer.entries.set(id, { obj: ref.current, node: children, z, style, el: prev?.el ?? null });
    layer.notify();
  });
  useEffect(() => () => { if (layer) { layer.entries.delete(id); layer.notify(); } }, [layer, id]);
  return <group ref={ref} position={position} />;
}

/** Inside the canvas: projects every anchor to screen space each frame. */
export function LabelProjector() {
  const layer = useContext(Ctx);
  const { camera, size, invalidate } = useThree();
  const v = useRef(new THREE.Vector3()).current;
  useEffect(() => { if (layer) { layer.invalidate = invalidate; invalidate(); return () => { layer.invalidate = undefined; }; } }, [layer, invalidate]);
  useFrame(() => {
    if (!layer) return;
    for (const e of layer.entries.values()) {
      if (!e.obj || !e.el) continue;
      e.obj.getWorldPosition(v).project(camera);
      const visible = v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1.2 && Math.abs(v.y) <= 1.2;
      e.el.style.visibility = visible ? 'visible' : 'hidden';
      if (visible) e.el.style.transform = `translate3d(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px, 0) translate(-50%, -50%)`;
    }
  });
  return null;
}

/** Outside the canvas, in the same positioned container: renders the label nodes. */
export function LabelOverlay() {
  const layer = useContext(Ctx);
  useSyncExternalStore(layer?.subscribe ?? noopSubscribe, layer?.snapshot ?? zero);
  if (!layer) return null;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {[...layer.entries].map(([key, e]) => (
        <div key={key} ref={el => { e.el = el; if (el) layer.invalidate?.(); }}
          style={{ position: 'absolute', left: 0, top: 0, zIndex: e.z, visibility: 'hidden', ...e.style }}>{e.node}</div>
      ))}
    </div>
  );
}

const noopSubscribe = () => () => {};
const zero = () => 0;
