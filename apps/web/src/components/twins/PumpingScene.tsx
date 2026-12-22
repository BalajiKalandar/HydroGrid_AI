import { useMemo } from 'react';
import * as THREE from 'three';
import type { pumpingState } from '../../lib/twins.ts';
import { Beacon, C, FlowParticles, Pickable, Spinner, STATUS_COLOR, Tag, Water } from './primitives.tsx';

type State = ReturnType<typeof pumpingState>;

/** Horizontal end-suction pump set: volute + impeller (spins with load) + coupling + motor. */
function PumpSet({ p, z }: { p: State['pumps'][number]; z: number }) {
  const color = p.tripped ? C.crit : STATUS_COLOR[p.status];
  return (
    <group position={[0, 0, z]}>
      <mesh position={[0, 0.3, 0]} receiveShadow><boxGeometry args={[7, 0.6, 2.6]} /><meshStandardMaterial color="#3b4753" /></mesh>
      <Pickable code={p.code} size={[6.2, 2.6, 2.4]} position={[0, 0.6, 0]}>
        <mesh position={[-1.8, 1.3, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[1.15, 1.15, 0.9, 32]} /><meshStandardMaterial color="#2e6aa8" metalness={0.5} roughness={0.35} />
        </mesh>
        <group position={[-1.8, 1.3, 0]}>
          <Spinner load={p.load} axis="x">
            {Array.from({ length: 6 }, (_, i) => (
              <mesh key={i} rotation={[(i / 6) * Math.PI * 2, 0, 0]} position={[-0.5, 0, 0]}>
                <boxGeometry args={[0.1, 1.6, 0.18]} /><meshStandardMaterial color={C.copper} metalness={0.7} />
              </mesh>
            ))}
          </Spinner>
        </group>
        <mesh position={[-0.6, 1.3, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.15, 0.15, 1.4, 12]} /><meshStandardMaterial color={C.darkSteel} metalness={0.8} /></mesh>
        <mesh position={[1.4, 1.3, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[0.95, 0.95, 2.8, 28]} />
          <meshStandardMaterial color="#56626e" metalness={0.4} roughness={0.45} emissive={color} emissiveIntensity={p.status === 'running' ? 0.1 + 0.25 * Math.min(1, p.load) : 0.02} />
        </mesh>
      </Pickable>
      <Beacon color={color} position={[1.4, 3.1, 0]} blink={p.status === 'faulted' || p.tripped} />
      <Tag position={[0, 4.2, 0]} title={`Return pump ${p.code.slice(-1)} · ${p.tripped ? 'TRIPPED' : p.status}`}
        value={`${(p.power_w / 1e6).toFixed(2)} MW · ${p.flow_m3_s.toFixed(2)} m³/s`} tone={p.status === 'faulted' || p.tripped ? 'alarm' : p.status === 'running' ? 'default' : 'muted'} />
      {/* Suction from the sump and discharge riser to the header */}
      <FlowParticles path={[[-9, 0.8, 0], [-5, 1.3, 0], [-2.4, 1.3, 0]]} level={Math.min(1, p.load)} color={C.accent} count={10} size={0.13} />
      <FlowParticles path={[[-1.8, 2.4, 0], [-1.8, 4, 0], [3, 4, z > 0 ? -z * 0.6 : -z * 0.6]]} level={Math.min(1, p.load)} color={C.pump} count={10} size={0.13} />
    </group>
  );
}

export function PumpingScene({ s }: { s: State }) {
  const pipeline: [number, number, number][] = [[3, 4, 0], [8, 4.2, 0], [14, 7, -2], [22, 12, -5]];
  const tube = useMemo(() => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pipeline.map(p => new THREE.Vector3(...p))), 48, 0.5, 14, false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []);
  return (
    <group>
      <mesh position={[2, -0.5, 0]} receiveShadow><boxGeometry args={[46, 1, 22]} /><meshStandardMaterial color={C.ground} roughness={1} /></mesh>
      {/* Lower reservoir sump; level from storage ÷ registry capacity */}
      <Water size={[8, 18]} position={[-14, 0.1 + 0.6 * Math.min(1, s.lower_fill), 0]} />
      <Tag position={[-14, 2.2, -6]} title="Lower reservoir (suction)" value={`${s.lower_level_m.toFixed(2)} m · ${(s.lower_fill * 100).toFixed(1)} %`} />
      <Pickable code="HG001-P4-RPS001" size={[14, 6, 12]} position={[-1, 0, 0]}>
        <mesh position={[0, 3, 0]}><boxGeometry args={[14, 6, 12]} /><meshStandardMaterial color="#5b7a99" transparent opacity={0.08} depthWrite={false} /></mesh>
      </Pickable>
      {s.pumps.map((p, i) => <PumpSet key={p.code} p={p} z={i === 0 ? -3 : 3} />)}
      {/* Discharge header into the dedicated return pipeline up to the upper reservoir */}
      <Pickable code="HG001-P4-RPL001" size={[2, 2, 2]} position={[12, 5.5, -1]}>
        <mesh geometry={tube} position={[-12, -5.5, 1]} castShadow><meshStandardMaterial color={C.darkSteel} metalness={0.6} roughness={0.4} /></mesh>
      </Pickable>
      <FlowParticles path={pipeline} level={s.pipeline_load} color={C.pump} count={30} />
      <Tag position={[16, 10.5, -3]} title="Return pipeline → upper reservoir (arrives next hour)" value={`${s.flow_m3_s.toFixed(2)} m³/s · head ${s.head_m ? `${s.head_m.toFixed(1)} m` : '—'}`} tone={s.flow_m3_s > 0 ? 'default' : 'muted'} />
    </group>
  );
}
