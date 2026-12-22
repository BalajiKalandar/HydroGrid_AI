import type { substationState } from '../../lib/twins.ts';
import { loadingBand } from '../../lib/twins.ts';
import { BAND_COLOR, Beacon, C, FlowParticles, Pickable, Tag } from './primitives.tsx';

type State = ReturnType<typeof substationState>;
const pct = (f: number) => `${(f * 100).toFixed(0)} %`;

/** Oil-immersed transformer: tank, radiator fins, HV bushings and conservator. Tank glow = loading band. */
function Transformer({ code, scale, loading, out, label, position }: { code: string; scale: number; loading: number; out: boolean; label: string; position: [number, number, number] }) {
  const band = out ? 'limit' : loadingBand(loading);
  const glow = BAND_COLOR[band];
  const w = 4 * scale, h = 3.4 * scale, d = 3 * scale;
  return (
    <group position={position}>
      <Pickable code={code} size={[w + 1.4 * scale, h + 1.6 * scale, d]}>
        <mesh position={[0, h / 2, 0]} castShadow>
          <boxGeometry args={[w, h, d]} />
          <meshStandardMaterial color={out ? '#2a3038' : '#56626e'} metalness={0.4} roughness={0.5} emissive={glow} emissiveIntensity={out ? 0.15 : 0.05 + 0.35 * Math.min(1, loading)} />
        </mesh>
        {[-1, 1].map(side => Array.from({ length: 6 }, (_, i) => (
          <mesh key={`${side}-${i}`} position={[side * (w / 2 + 0.35 * scale), h * 0.45, -d / 2 + 0.3 * scale + i * (d - 0.6 * scale) / 5]}>
            <boxGeometry args={[0.6 * scale, h * 0.75, 0.08 * scale]} /><meshStandardMaterial color="#6b7783" metalness={0.5} />
          </mesh>
        )))}
        {[-1, 0, 1].map(i => (
          <mesh key={i} position={[i * w * 0.28, h + 0.6 * scale, 0]}><cylinderGeometry args={[0.14 * scale, 0.22 * scale, 1.2 * scale, 12]} /><meshStandardMaterial color="#c9b79c" roughness={0.4} /></mesh>
        ))}
        <mesh position={[0, h + 0.4 * scale, -d / 2 - 0.2 * scale]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.35 * scale, 0.35 * scale, w * 0.8, 16]} /><meshStandardMaterial color="#56626e" metalness={0.4} /></mesh>
      </Pickable>
      <Beacon color={glow} position={[w / 2, h + 0.3, d / 2]} blink={out || band === 'limit'} />
      <Tag position={[0, h + 2.2 * scale, 0]} title={label} value={out ? 'OUT OF SERVICE' : `loading ${pct(loading)}`} tone={out || band === 'limit' ? 'alarm' : 'default'} />
    </group>
  );
}

function Gantry({ x, z, height = 6, width = 4 }: { x: number; z: number; height?: number; width?: number }) {
  return (
    <group position={[x, 0, z]}>
      {[-width / 2, width / 2].map(dx => <mesh key={dx} position={[dx, height / 2, 0]}><boxGeometry args={[0.25, height, 0.25]} /><meshStandardMaterial color={C.steel} metalness={0.6} /></mesh>)}
      <mesh position={[0, height, 0]}><boxGeometry args={[width + 0.4, 0.25, 0.25]} /><meshStandardMaterial color={C.steel} metalness={0.6} /></mesh>
    </group>
  );
}

function Bus({ code, from, to, y, energised }: { code: string; from: number; to: number; y: number; energised: boolean }) {
  const len = Math.abs(to - from);
  return (
    <Pickable code={code} size={[len, 0.6, 0.6]} position={[(from + to) / 2, y - 0.3, 0]}>
      <mesh position={[0, 0.3, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.12, 0.12, len, 10]} />
        <meshStandardMaterial color={energised ? '#e2c58f' : '#555'} emissive={energised ? C.power : '#000'} emissiveIntensity={energised ? 0.25 : 0} metalness={0.7} />
      </mesh>
    </Pickable>
  );
}

export function SubstationScene({ s }: { s: State }) {
  const energised = !s.gridOutage;
  const exportLine: [number, number, number][] = [[10, 6, 0], [15, 6.3, 0], [21, 6.6, 0]];
  return (
    <group>
      <mesh position={[0, -0.5, 2]} receiveShadow><boxGeometry args={[48, 1, 26]} /><meshStandardMaterial color="#26313c" roughness={1} /></mesh>
      {/* 11 kV pooling bus (left) and 33 kV regional bus (right) */}
      <Gantry x={-14} z={0} /><Gantry x={-6} z={0} />
      <group position={[0, 0, 0]}><Bus code="HG001-P3-BUS001" from={-16} to={-4} y={6} energised={energised} /></group>
      <Gantry x={4} z={0} /><Gantry x={12} z={0} />
      <Bus code="HG001-P3-BUS002" from={2} to={14} y={6} energised={energised} />
      <Tag position={[-10, 7.4, 0]} title="11 kV pooling bus" value={energised ? 'energised' : 'de-energised'} tone={energised ? 'default' : 'alarm'} />
      <Tag position={[8, 7.4, 0]} title="33 kV regional bus" value={energised ? 'energised' : 'de-energised'} tone={energised ? 'default' : 'alarm'} />
      {/* Main step-up transformer between the buses */}
      <Transformer code={s.main.code} scale={1} loading={s.main.loading} out={s.main.out} label={`Main TRF ${(s.main.rating_va / 1e6).toFixed(0)} MVA`} position={[-1, 0, 6]} />
      <FlowParticles path={[[-4, 6, 0.2], [-2, 4, 4], [0, 4, 4], [2, 6, 0.2]]} level={energised ? Math.min(1, s.main.loading) : 0} color={C.power} count={14} size={0.14} />
      {/* Distribution transformers fed from the 33 kV bus */}
      {s.distribution.map((t, i) => (
        <group key={t.code}>
          <Transformer code={t.code} scale={0.65} loading={t.loading} out={t.out} label={`T${i + 2} 10 MVA`} position={[6 + i * 6, 0, 8]} />
          <FlowParticles path={[[6 + i * 6, 6, 0.2], [6 + i * 6, 3.5, 5]]} level={t.out || !energised ? 0 : Math.min(1, t.loading)} color={C.power} count={6} size={0.12} />
        </group>
      ))}
      {/* Point of common coupling: outgoing line; particle direction follows export (out) / import (in) */}
      <Pickable code="HG001-P3-GRD001" size={[4, 7, 1]} position={[20, 0, 0]}>
        <group position={[-20, 0, 0]}><Gantry x={20} z={0} height={7} /></group>
      </Pickable>
      <FlowParticles path={s.direction === 'import' ? [...exportLine].reverse() : exportLine} level={energised && s.direction !== 'none' ? Math.max(0.15, Math.min(1, s.pcc_load)) : 0} color={s.direction === 'import' ? '#9887ef' : '#00a888'} count={16} />
      <Tag position={[19, 8.6, 0]} title={s.gridOutage ? 'PCC · GRID OUTAGE' : `PCC ${s.direction}`} value={s.direction === 'import' ? `← ${(s.import_w / 1e6).toFixed(2)} MW` : s.direction === 'export' ? `→ ${(s.export_w / 1e6).toFixed(2)} MW` : '0 MW'}
        tone={s.gridOutage ? 'alarm' : 'default'} />
      {/* Feeder cubicles off the 11 kV bus */}
      {['HG001-P3-FDR001', 'HG001-P3-FDR002', 'HG001-P3-FDR003'].map((code, i) => (
        <Pickable key={code} code={code} size={[1.6, 2.2, 1.2]} position={[-15 + i * 3.5, 0, 6]}>
          <mesh position={[0, 1.1, 0]} castShadow><boxGeometry args={[1.6, 2.2, 1.2]} /><meshStandardMaterial color="#4a5866" metalness={0.3} /></mesh>
          <Tag position={[0, 3, 0]} title={`Feeder ${i + 1}`} />
        </Pickable>
      ))}
    </group>
  );
}
