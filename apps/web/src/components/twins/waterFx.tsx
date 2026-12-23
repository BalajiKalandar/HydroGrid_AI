/**
 * Water effects shared by the hydro and solar twins: eased levels, an animated spill sheet (scrolling streak texture),
 * spray at the foot of a chute and a slack/taut mooring tether. All are visual cues driven by engine state or by an
 * explicit, labelled visual preview; none of them changes engine values.
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { canvasTexture, useTwin } from './primitives.tsx';

export type LevelPreview = 'live' | 'high' | 'low';
export type WavePreview = 'calm' | 'moderate' | 'rough';
export interface TwinPreview { level: LevelPreview; spill: boolean; waves: WavePreview }
export const LIVE_PREVIEW: TwinPreview = { level: 'live', spill: false, waves: 'moderate' };
/** Visual storage fraction for the level preview (illustrative bounds of the storage range, not operating rules). */
export const PREVIEW_FILL: Record<Exclude<LevelPreview, 'live'>, number> = { high: 1, low: 0.12 };
/** Water-shader amplitude for the illustrative sea state (the twin has no wind series). */
export const WAVE_AMP: Record<WavePreview, number> = { calm: 0.035, moderate: 0.09, rough: 0.2 };

/** A number that eases toward `target` every frame (snaps under reduced motion). Read `.current` inside useFrame. */
export function useEased(target: number, rate = 1.6) {
  const t = useTwin();
  const v = useRef(target);
  useFrame((_, dt) => {
    v.current = t.reduced ? target : v.current + (target - v.current) * Math.min(1, dt * rate);
  });
  return v;
}

/** Group whose y follows an eased value (water body, tag and anything floating on it move together). */
export function LevelGroup({ y, rate = 1.4, children }: { y: number; rate?: number; children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  const v = useEased(y, rate);
  useFrame(() => { if (g.current) g.current.position.y = v.current; });
  return <group ref={g} position={[0, y, 0]}>{children}</group>;
}

function streaks(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#5f8fb8';
  ctx.fillRect(0, 0, w, h);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 260; i++) {
    const x = rnd() * w, y = rnd() * h, len = 10 + rnd() * 46, a = 0.18 + rnd() * 0.55;
    ctx.strokeStyle = `rgba(235,245,255,${a})`;
    ctx.lineWidth = 0.8 + rnd() * 2.2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rnd() - 0.5) * 3, y + len); ctx.stroke();
    if (y + len > h) { ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x, y - h + len); ctx.stroke(); }
  }
}

/**
 * Flowing water sheet: a plane whose streak texture scrolls toward its local −v edge. `intensity` 0–1 fades it in and
 * speeds it up. Lay it with `rotation` so −v points downstream.
 */
export function SpillSheet({ size, position, rotation = [-Math.PI / 2, 0, 0], intensity, speed = 1.4, repeat = [1, 3], opacity = 0.9 }:
  { size: [number, number]; position: [number, number, number]; rotation?: [number, number, number]; intensity: number; speed?: number; repeat?: [number, number]; opacity?: number }) {
  const t = useTwin();
  const tex = useMemo(() => {
    const base = canvasTexture('spill-streaks', 128, 256, streaks);
    const c = base.clone();
    c.repeat.set(...repeat);
    c.needsUpdate = true;
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repeat[0], repeat[1]]);
  useEffect(() => () => tex.dispose(), [tex]);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const mesh = useRef<THREE.Mesh>(null);
  const k = useEased(intensity, 2);
  useFrame((_, dt) => {
    const a = k.current;
    if (mesh.current) mesh.current.visible = a > 0.02;
    if (mat.current) mat.current.opacity = opacity * Math.min(1, a * 1.4);
    if (!t.reduced) tex.offset.y += dt * speed * (0.35 + 0.65 * a);
  });
  return (
    <mesh ref={mesh} position={position} rotation={rotation} visible={intensity > 0} renderOrder={2}>
      <planeGeometry args={size} />
      <meshStandardMaterial ref={mat} map={tex} color="#ffffff" transparent opacity={0} depthWrite={false} roughness={0.25} metalness={0.05}
        emissive="#b9d7f0" emissiveIntensity={0.12} side={THREE.DoubleSide} />
    </mesh>
  );
}

/** White-water spray: instanced droplets thrown up and falling back over a footprint (`spread` x, z). */
export function Spray({ position, intensity, spread = [4, 1.5], count = 60, height = 1.6 }:
  { position: [number, number, number]; intensity: number; spread?: [number, number]; count?: number; height?: number }) {
  const t = useTwin();
  const n = Math.max(8, Math.round(count * (t.particles ?? 1)));
  const mesh = useRef<THREE.InstancedMesh>(null);
  const seeds = useMemo(() => Array.from({ length: n }, (_, i) => {
    const r = (k: number) => { const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
    return { x: (r(1) - 0.5) * spread[0], z: (r(2) - 0.5) * spread[1], ph: r(3), v: 0.6 + r(4) * 0.8, s: 0.06 + r(5) * 0.1 };
  }), [n, spread[0], spread[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  const o = useMemo(() => new THREE.Object3D(), []);
  const k = useEased(intensity, 2);
  useFrame(state => {
    const m = mesh.current;
    if (!m) return;
    const a = k.current;
    m.visible = a > 0.03 && t.particles !== 0;
    if (!m.visible) return;
    const time = state.clock.elapsedTime;
    seeds.forEach((p, i) => {
      const u = (time * p.v * 0.9 + p.ph) % 1;
      o.position.set(p.x * (0.6 + 0.4 * u), height * a * 4 * u * (1 - u), p.z + u * 0.8);
      const sc = p.s * (0.5 + a) * (1 - 0.6 * u);
      o.scale.set(sc, sc, sc);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, n]} position={position} frustumCulled={false}>
      <sphereGeometry args={[1, 8, 6]} />
      <meshStandardMaterial color="#f2f8ff" transparent opacity={0.75} roughness={0.4} depthWrite={false} />
    </instancedMesh>
  );
}

/** Thin rod between a moving point (read each frame) and a fixed anchor — used for mooring lines. */
export function Tether({ from, to, color = '#c7ccd1', radius = 0.025 }: { from: () => THREE.Vector3; to: [number, number, number]; color?: string; radius?: number }) {
  const mesh = useRef<THREE.Mesh>(null);
  const b = useMemo(() => new THREE.Vector3(...to), [to]);
  const up = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  const dir = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const a = from();
    dir.subVectors(a, b);
    const len = dir.length();
    m.position.copy(b).addScaledVector(dir, 0.5);
    m.scale.set(1, len, 1);
    m.quaternion.setFromUnitVectors(up, dir.normalize());
  });
  return <mesh ref={mesh}><cylinderGeometry args={[radius, radius, 1, 5]} /><meshStandardMaterial color={color} roughness={0.6} transparent opacity={0.75} /></mesh>;
}
