import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import type { substationState } from '../../lib/twins.ts';
import { loadingBand } from '../../lib/twins.ts';
import { BAND_COLOR, Beacon, C, concreteMap, corrugatedMap, FlowParticles, Ground, Pickable, Spinner, Tag } from './primitives.tsx';

type State = ReturnType<typeof substationState>;
const pct = (f: number) => `${(f * 100).toFixed(0)} %`;
const steel = <meshStandardMaterial color={C.galvanised} metalness={0.75} roughness={0.35} />;

/** Porcelain insulator: stacked sheds on a core. */
function Insulator({ height = 1.4, r = 0.16, position }: { height?: number; r?: number; position: [number, number, number] }) {
  const sheds = Math.max(4, Math.round(height / 0.18));
  return (
    <group position={position}>
      <mesh position={[0, height / 2, 0]}><cylinderGeometry args={[r * 0.45, r * 0.5, height, 10]} /><meshStandardMaterial color={C.porcelain} roughness={0.35} /></mesh>
      {Array.from({ length: sheds }, (_, i) => <mesh key={i} position={[0, 0.12 + (i * (height - 0.2)) / (sheds - 1), 0]}><cylinderGeometry args={[r, r * 0.9, 0.05, 14]} /><meshStandardMaterial color={C.porcelain} roughness={0.35} /></mesh>)}
    </group>
  );
}

/** Lattice column: four legs with X bracing. */
function Lattice({ x, z, height = 7, w = 0.7 }: { x: number; z: number; height?: number; w?: number }) {
  const panels = Math.round(height / 1.1);
  return (
    <group position={[x, 0, z]}>
      {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b], i) => <mesh key={i} position={[(a * w) / 2, height / 2, (b * w) / 2]} castShadow><boxGeometry args={[0.08, height, 0.08]} />{steel}</mesh>)}
      {Array.from({ length: panels }, (_, k) => [0, 1].map(face => [1, -1].map(dir => (
        <mesh key={`${k}${face}${dir}`} position={face ? [w / 2, (k + 0.5) * (height / panels), 0] : [0, (k + 0.5) * (height / panels), w / 2]}
          rotation={face ? [dir * Math.atan2(height / panels, w), 0, 0] : [0, 0, dir * Math.atan2(height / panels, w)]}>
          <boxGeometry args={face ? [0.03, 0.03, Math.hypot(w, height / panels)] : [Math.hypot(w, height / panels), 0.03, 0.03]} />{steel}
        </mesh>
      ))))}
    </group>
  );
}

function Gantry({ x, z, height = 6.5, width = 4 }: { x: number; z: number; height?: number; width?: number }) {
  return (
    <group>
      <Lattice x={x - width / 2} z={z} height={height} />
      <Lattice x={x + width / 2} z={z} height={height} />
      <mesh position={[x, height + 0.05, z]} castShadow><boxGeometry args={[width + 0.9, 0.35, 0.5]} />{steel}</mesh>
    </group>
  );
}

/** Tubular busbar on post insulators. */
function Bus({ code, from, to, y, energised }: { code: string; from: number; to: number; y: number; energised: boolean }) {
  const len = Math.abs(to - from);
  const posts = Math.max(2, Math.round(len / 3) + 1);
  return (
    <group>
      {Array.from({ length: posts }, (_, i) => {
        const x = from + (i * (to - from)) / (posts - 1);
        return <group key={i}><mesh position={[x, (y - 1.4) / 2, 0]}><cylinderGeometry args={[0.1, 0.14, y - 1.4, 8]} />{steel}</mesh><Insulator position={[x, y - 1.4, 0]} height={1.3} /></group>;
      })}
      <Pickable code={code} size={[len, 0.6, 0.6]} position={[(from + to) / 2, y - 0.3, 0]}>
        <mesh position={[0, 0.3, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[0.12, 0.12, len, 14]} />
          <meshStandardMaterial color={energised ? '#d9c7a0' : '#55585c'} emissive={energised ? C.power : '#000'} emissiveIntensity={energised ? 0.18 : 0} metalness={0.85} roughness={0.25} />
        </mesh>
      </Pickable>
    </group>
  );
}

/** Bay equipment between bus and transformer: disconnector, SF6 breaker (three poles), current transformer. */
function Bay({ x, z0, z1, closed }: { x: number; z0: number; z1: number; closed: boolean }) {
  const zs = [z0 + (z1 - z0) * 0.22, z0 + (z1 - z0) * 0.5, z0 + (z1 - z0) * 0.78];
  return (
    <group>
      {/* Disconnector: two posts and a blade (open when de-energised) */}
      {[-0.4, 0.4].map(dx => <group key={dx}><mesh position={[x + dx, 0.9, zs[0]]}><boxGeometry args={[0.18, 1.8, 0.18]} />{steel}</mesh><Insulator position={[x + dx, 1.8, zs[0]]} height={1} r={0.12} /></group>)}
      <mesh position={[x, 2.95, zs[0]]} rotation={[0, 0, closed ? 0 : 0.9]}><boxGeometry args={[0.85, 0.06, 0.06]} /><meshStandardMaterial color={C.steel} metalness={0.9} roughness={0.2} /></mesh>
      {/* Breaker poles */}
      {[-0.5, 0, 0.5].map(dx => <group key={dx}>
        <mesh position={[x + dx, 0.75, zs[1]]}><boxGeometry args={[0.22, 1.5, 0.22]} />{steel}</mesh>
        <mesh position={[x + dx, 2.05, zs[1]]}><cylinderGeometry args={[0.14, 0.14, 1.1, 12]} /><meshStandardMaterial color="#cfd3d8" metalness={0.4} roughness={0.35} /></mesh>
        <Insulator position={[x + dx, 2.6, zs[1]]} height={0.9} r={0.13} />
      </group>)}
      <mesh position={[x, 0.6, zs[1] + 0.45]}><boxGeometry args={[1.4, 0.9, 0.4]} /><meshStandardMaterial color="#c8ccd1" metalness={0.3} roughness={0.5} /></mesh>
      {/* Current transformer */}
      <mesh position={[x, 0.9, zs[2]]}><boxGeometry args={[0.2, 1.8, 0.2]} />{steel}</mesh>
      <Insulator position={[x, 1.8, zs[2]]} height={1.2} r={0.15} />
      <mesh position={[x, 3.2, zs[2]]}><sphereGeometry args={[0.28, 14, 10]} /><meshStandardMaterial color="#9aa2aa" metalness={0.6} roughness={0.3} /></mesh>
    </group>
  );
}

/**
 * Oil-immersed transformer: tank with ribbed walls, two radiator banks with cooling fans (fan speed follows engine
 * loading: a visual cue), conservator on a stand, HV bushings with sheds, LV bushings. Tank glow = loading band.
 */
function Transformer({ code, scale, loading, out, label, position }: { code: string; scale: number; loading: number; out: boolean; label: string; position: [number, number, number] }) {
  const band = out ? 'limit' : loadingBand(loading);
  const glow = BAND_COLOR[band];
  const w = 3.6 * scale, h = 3.2 * scale, d = 2.6 * scale;
  const fins = 10;
  return (
    <group position={position}>
      <mesh position={[0, 0.2, 0]} receiveShadow><boxGeometry args={[w + 3.4 * scale, 0.4, d + 1.4 * scale]} /><meshStandardMaterial map={concreteMap([2, 1])} color="#ffffff" roughness={0.9} /></mesh>
      <Pickable code={code} size={[w + 2.6 * scale, h + 2 * scale, d]} position={[0, 0.4, 0]}>
        <mesh position={[0, h / 2, 0]} castShadow>
          <boxGeometry args={[w, h, d]} />
          <meshStandardMaterial color={out ? '#2a2e33' : '#5d6670'} metalness={0.45} roughness={0.45} emissive={glow} emissiveIntensity={out ? 0.12 : 0.03 + 0.18 * Math.min(1, loading)} />
        </mesh>
        {Array.from({ length: 7 }, (_, i) => <mesh key={i} position={[-w / 2 + (i + 0.5) * (w / 7), h / 2, d / 2 + 0.03]}><boxGeometry args={[0.06, h * 0.86, 0.06]} /><meshStandardMaterial color="#4b535c" metalness={0.5} /></mesh>)}
        {/* Radiator banks and fans */}
        {[-1, 1].map(side => (
          <group key={side} position={[side * (w / 2 + 0.75 * scale), h * 0.48, 0]}>
            {Array.from({ length: fins }, (_, i) => (
              <mesh key={i} position={[0, 0, -d / 2 + 0.15 + (i * (d - 0.3)) / (fins - 1)]} castShadow><boxGeometry args={[1.2 * scale, h * 0.8, 0.06]} /><meshStandardMaterial color="#76808a" metalness={0.55} roughness={0.4} /></mesh>
            ))}
            <group position={[0, -h * 0.48 + 0.25, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <mesh><torusGeometry args={[0.42 * scale, 0.04, 8, 24]} /><meshStandardMaterial color={C.darkSteel} /></mesh>
              <Spinner load={out ? 0 : Math.min(1, loading * 1.4)} axis="y" speed={14}>
                {[0, 1, 2].map(k => <mesh key={k} rotation={[0, (k * Math.PI * 2) / 3, 0]} position={[0.2 * scale, 0, 0]}><boxGeometry args={[0.36 * scale, 0.02, 0.12]} /><meshStandardMaterial color={C.darkSteel} metalness={0.6} /></mesh>)}
              </Spinner>
            </group>
          </group>
        ))}
        {/* Conservator on a stand */}
        <mesh position={[w * 0.3, h + 0.6 * scale, -d / 2 + 0.2]}><boxGeometry args={[0.12, 1.2 * scale, 0.12]} /><meshStandardMaterial color={C.darkSteel} /></mesh>
        <mesh position={[0, h + 1.2 * scale, -d / 2 + 0.2]} rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.38 * scale, 0.38 * scale, w * 0.85, 20]} /><meshStandardMaterial color="#5d6670" metalness={0.45} roughness={0.45} /></mesh>
        {/* HV and LV bushings */}
        {[-1, 0, 1].map(i => <Insulator key={`h${i}`} position={[i * w * 0.28, h, d * 0.15]} height={1.5 * scale} r={0.17 * scale} />)}
        {[-1, 0, 1].map(i => <Insulator key={`l${i}`} position={[i * w * 0.2, h, -d * 0.2]} height={0.7 * scale} r={0.12 * scale} />)}
      </Pickable>
      <Beacon color={glow} position={[w / 2 + 0.2, h + 0.9, d / 2]} blink={out || band === 'limit'} />
      <Tag position={[0, h + 4.4 * scale, 0]} anchor={[0, h + 1.9 * scale, 0]} title={label} value={out ? 'OUT OF SERVICE' : `loading ${pct(loading)}`} tone={out || band === 'limit' ? 'alarm' : 'default'} />
    </group>
  );
}

/** Conductor sag between two points (catenary approximated by a parabola). */
function sag(a: [number, number, number], b: [number, number, number], depth: number, n = 20): [number, number, number][] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - depth * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
  });
}

export function SubstationScene({ s }: { s: State }) {
  const energised = !s.gridOutage;
  const exportLine: [number, number, number][] = [[14, 6.4, 0], [19, 7.6, 0], [26, 10.5, 0]];
  const conductors = useMemo(() => [-0.8, 0, 0.8].map(dz => sag([14.5, 6.4, dz], [27, 11.5, dz * 1.4], 1.1)), []);
  const cladding = corrugatedMap([3, 1]);
  return (
    <group>
      <Ground size={[60, 34]} position={[1, 0, 3]} map="gravel" />
      {/* Perimeter fence */}
      {Array.from({ length: 30 }, (_, i) => <mesh key={i} position={[-27 + i * 1.9, 1.1, -10]}><cylinderGeometry args={[0.04, 0.04, 2.2, 6]} />{steel}</mesh>)}
      <mesh position={[1, 1.1, -10]}><planeGeometry args={[56, 2]} /><meshStandardMaterial color={C.galvanised} transparent opacity={0.14} side={THREE.DoubleSide} /></mesh>
      {/* 11 kV pooling bus (left) and 33 kV regional bus (right) */}
      <Gantry x={-14} z={0} /><Gantry x={-6} z={0} />
      <Bus code="HG001-P3-BUS001" from={-16.5} to={-3.5} y={6} energised={energised} />
      <Gantry x={5} z={0} /><Gantry x={13} z={0} />
      <Bus code="HG001-P3-BUS002" from={2.5} to={15.5} y={6} energised={energised} />
      <Tag position={[-10, 9.4, 0]} anchor={[-10, 6.2, 0]} title="11 kV pooling bus" value={energised ? 'energised' : 'de-energised'} tone={energised ? 'default' : 'alarm'} />
      <Tag position={[9, 9.4, 0]} anchor={[9, 6.2, 0]} title="33 kV regional bus" value={energised ? 'energised' : 'de-energised'} tone={energised ? 'default' : 'alarm'} />
      {/* Main step-up transformer bay between the buses */}
      <Bay x={-1} z0={0.6} z1={5.2} closed={energised && !s.main.out} />
      <Transformer code={s.main.code} scale={1} loading={s.main.loading} out={s.main.out} label={`Main TRF ${(s.main.rating_va / 1e6).toFixed(0)} MVA`} position={[-1, 0, 8.6]} />
      <FlowParticles path={[[-3.5, 6, 0.2], [-2, 4.6, 4], [0, 4.6, 4], [2.5, 6, 0.2]]} level={energised ? Math.min(1, s.main.loading) : 0} color={C.power} count={16} size={0.12} />
      {/* Distribution transformer bays off the 33 kV bus */}
      {s.distribution.map((t, i) => (
        <group key={t.code}>
          <Bay x={6 + i * 6} z0={0.6} z1={5.4} closed={energised && !t.out} />
          <Transformer code={t.code} scale={0.7} loading={t.loading} out={t.out} label={`T${i + 2} 10 MVA`} position={[6 + i * 6, 0, 8.8]} />
          <FlowParticles path={[[6 + i * 6, 6, 0.2], [6 + i * 6, 3.6, 4], [6 + i * 6, 3, 7.4]]} level={t.out || !energised ? 0 : Math.min(1, t.loading)} color={C.power} count={7} size={0.1} />
        </group>
      ))}
      {/* Point of common coupling: terminal tower and outgoing line; particle direction follows export / import */}
      <Pickable code="HG001-P3-GRD001" size={[4, 12, 2]} position={[25.5, 0, 0]}>
        <Lattice x={0} z={0} height={11.5} w={1.4} />
        {[-1, 1].map(sd => <mesh key={sd} position={[0, 10.8, sd * 1.4]}><boxGeometry args={[0.2, 0.2, 2.6]} />{steel}</mesh>)}
      </Pickable>
      {conductors.map((pts, i) => <Line key={i} points={pts} color="#b8bec6" lineWidth={1.2} />)}
      <FlowParticles path={s.direction === 'import' ? [...exportLine].reverse() : exportLine} level={energised && s.direction !== 'none' ? Math.max(0.15, Math.min(1, s.pcc_load)) : 0} color={s.direction === 'import' ? '#a78bfa' : '#10b981'} count={18} />
      <Tag position={[22, 14.4, 0]} anchor={[25.5, 11.8, 0]} title={s.gridOutage ? 'PCC · grid outage' : `PCC ${s.direction}`} value={s.direction === 'import' ? `← ${(s.import_w / 1e6).toFixed(2)} MW` : s.direction === 'export' ? `→ ${(s.export_w / 1e6).toFixed(2)} MW` : '0 MW'}
        tone={s.gridOutage ? 'alarm' : 'default'} />
      {/* Control building with 11 kV metal-clad switchgear lineup (feeders) in front */}
      <mesh position={[-15, 2, 9]} castShadow receiveShadow><boxGeometry args={[9, 4, 5]} /><meshStandardMaterial map={cladding} color="#e1e4e8" metalness={0.35} roughness={0.55} /></mesh>
      <mesh position={[-15, 4.1, 9]}><boxGeometry args={[9.4, 0.2, 5.4]} /><meshStandardMaterial color={C.darkSteel} metalness={0.5} /></mesh>
      {['HG001-P3-FDR001', 'HG001-P3-FDR002', 'HG001-P3-FDR003'].map((code, i) => (
        <Pickable key={code} code={code} size={[1.4, 2.4, 1.2]} position={[-18 + i * 1.6, 0, 5.6]}>
          <mesh position={[0, 1.2, 0]} castShadow><boxGeometry args={[1.4, 2.4, 1.2]} /><meshStandardMaterial color="#c9cdd2" metalness={0.35} roughness={0.45} /></mesh>
          <mesh position={[0, 1.5, 0.61]}><planeGeometry args={[1.1, 1.6]} /><meshStandardMaterial color="#b4b9bf" metalness={0.4} roughness={0.4} /></mesh>
          <mesh position={[0.35, 2.05, 0.62]}><circleGeometry args={[0.06, 12]} /><meshBasicMaterial color={energised ? C.ok : C.off} toneMapped={false} /></mesh>
        </Pickable>
      ))}
      <Tag position={[-16.4, 4.6, 5.6]} anchor={[-16.4, 2.5, 5.6]} title="11 kV feeders 1–3" value={energised ? 'closed' : 'de-energised'} tone={energised ? 'default' : 'alarm'} />
    </group>
  );
}
