/**
 * A6 spatial audio for React Three Fiber scenes (site block, engineering twins, asset explorer). One shared audio
 * manager (no THREE.AudioListener, no extra AudioContext): this probe only computes per-asset pan and relative gain
 * from the active camera, at most 8 times a second, and publishes them to the manager. Scene units are representative
 * model units, not verified metres, so attenuation is relative and labelled as such. When the canvas stops rendering
 * (off screen, hidden) the frame goes stale and the manager falls back to the flat mix.
 */
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { getAudioManager, type SpatialOwner } from '../lib/audio/manager.ts';
import { audioPrefs, useAudioRuntime } from '../lib/audio/runtime.ts';
import { panGain, strongest } from '../lib/audio/spatial.ts';

const Anchors = createContext<Map<string, THREE.Object3D> | null>(null);

export function SpatialAudio({ owner, sources = [], refDistance, maxDistance, children }: {
  owner: SpatialOwner; sources?: { code: string; position: [number, number, number] }[]; refDistance: number; maxDistance: number; children?: ReactNode;
}) {
  const anchors = useMemo(() => new Map<string, THREE.Object3D>(), []);
  const camera = useThree(s => s.camera);
  const last = useRef(0);
  const tmp = useMemo(() => ({ pos: new THREE.Vector3(), right: new THREE.Vector3(), w: new THREE.Vector3() }), []);
  useEffect(() => () => getAudioManager().clearSpatial(owner), [owner]);
  useFrame(() => {
    const now = performance.now();
    if (now - last.current < 125) return;
    last.current = now;
    if (!audioPrefs().spatial || useAudioRuntime.getState().status !== 'enabled') return;
    camera.getWorldPosition(tmp.pos);
    tmp.right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    const listener = { position: tmp.pos.toArray() as [number, number, number], right: tmp.right.toArray() as [number, number, number] };
    const entries: [string, { pan: number; gain: number }][] = sources.map(s => [s.code, panGain(listener, s.position, refDistance, maxDistance)]);
    for (const [code, obj] of anchors) { obj.getWorldPosition(tmp.w); entries.push([code, panGain(listener, tmp.w.toArray() as [number, number, number], refDistance, maxDistance)]); }
    if (entries.length) getAudioManager().setSpatial(owner, strongest(entries, 16));
  });
  return <Anchors.Provider value={anchors}>{children}</Anchors.Provider>;
}

/** Marks an asset's position inside a scene for spatial audio (no visual output). */
export function AudioAnchor({ code }: { code: string }) {
  const map = useContext(Anchors);
  const ref = useRef<THREE.Group>(null);
  useEffect(() => {
    if (!map || !ref.current) return;
    map.set(code, ref.current);
    return () => { if (map.get(code) === ref.current) map.delete(code); };
  }, [map, code]);
  return <group ref={ref} />;
}
