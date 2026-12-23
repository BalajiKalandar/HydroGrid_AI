import { useMemo } from 'react';
import * as THREE from 'three';
import type { pumpingState } from '../../lib/twins.ts';
import { Beacon, C, concreteMap, FlowParticles, Ground, Hall, Pickable, PipeSupports, Spinner, STATUS_COLOR, Tag, Water } from './primitives.tsx';

type State = ReturnType<typeof pumpingState>;

/**
 * Horizontal pump set on a baseplate: suction bell from the sump, volute casing with discharge nozzle, impeller
 * (spins with load), coupling guard, ribbed TEFC motor with fan cowl and terminal box, and a discharge valve.
 */
function PumpSet({ p, z }: { p: State['pumps'][number]; z: number }) {
  const color = p.tripped ? C.crit : STATUS_COLOR[p.status];
  const fault = p.status === 'faulted' || p.tripped;
  const load = Math.min(1, p.load);
  return (
    <group position={[0, 0, z]}>
      <mesh position={[0, 0.25, 0]} castShadow receiveShadow><boxGeometry args={[7.4, 0.5, 2.6]} /><meshStandardMaterial map={concreteMap([2, 1])} color="#ffffff" roughness={0.9} /></mesh>
      <mesh position={[0, 0.56, 0]} castShadow><boxGeometry args={[7, 0.12, 2.2]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.35} /></mesh>
      <Pickable code={p.code} size={[6.6, 2.8, 2.4]} position={[0, 0.6, 0]}>
        {/* Suction pipe and bell */}
        <mesh position={[-3.6, 1.3, 0]} rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.5, 0.5, 1.6, 20]} /><meshStandardMaterial color={C.machine} metalness={0.55} roughness={0.35} /></mesh>
        {/* Volute (open torus round the impeller eye) and discharge nozzle */}
        <mesh position={[-2.2, 1.3, 0]} rotation={[0, Math.PI / 2, 0]} castShadow><torusGeometry args={[0.85, 0.42, 16, 40, Math.PI * 1.8]} /><meshStandardMaterial color={C.machine} metalness={0.55} roughness={0.35} /></mesh>
        <mesh position={[-2.2, 1.3, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.85, 0.85, 0.75, 28]} /><meshStandardMaterial color={C.machine} metalness={0.55} roughness={0.35} /></mesh>
        <mesh position={[-2.2, 2.55, 0.0]} castShadow><cylinderGeometry args={[0.38, 0.38, 1.2, 18]} /><meshStandardMaterial color={C.machine} metalness={0.55} roughness={0.35} /></mesh>
        <group position={[-2.2, 1.3, 0]}>
          <Spinner load={load} axis="x" speed={9}>
            {Array.from({ length: 6 }, (_, i) => (
              <mesh key={i} rotation={[(i / 6) * Math.PI * 2, 0, 0]} position={[-0.42, 0, 0]}>
                <boxGeometry args={[0.06, 1.1, 0.16]} /><meshStandardMaterial color={C.copper} metalness={0.8} roughness={0.25} />
              </mesh>
            ))}
          </Spinner>
        </group>
        {/* Bearing housing, shaft, coupling guard */}
        <mesh position={[-1.25, 1.3, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.32, 0.38, 0.8, 18]} /><meshStandardMaterial color={C.machine} metalness={0.5} roughness={0.4} /></mesh>
        <mesh position={[-0.45, 1.3, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.42, 0.42, 0.8, 18, 1, false, 0, Math.PI]} /><meshStandardMaterial color={C.safety} metalness={0.3} roughness={0.5} side={THREE.DoubleSide} /></mesh>
        {/* Motor: ribbed frame, fan cowl, terminal box */}
        <mesh position={[1.4, 1.3, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[0.95, 0.95, 2.8, 32]} />
          <meshStandardMaterial color={C.motor} metalness={0.45} roughness={0.42} emissive={color} emissiveIntensity={p.status === 'running' ? 0.04 + 0.14 * load : 0} />
        </mesh>
        {Array.from({ length: 16 }, (_, i) => {
          const a = (i / 16) * Math.PI * 2;
          return <mesh key={i} position={[1.4, 1.3 + Math.sin(a) * 0.98, Math.cos(a) * 0.98]} rotation={[a, 0, 0]}><boxGeometry args={[2.5, 0.06, 0.12]} /><meshStandardMaterial color={C.darkSteel} metalness={0.6} roughness={0.4} /></mesh>;
        })}
        <mesh position={[3.05, 1.3, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.92, 0.98, 0.5, 28]} /><meshStandardMaterial color={C.darkSteel} metalness={0.6} roughness={0.4} /></mesh>
        <mesh position={[1.2, 2.45, 0]} castShadow><boxGeometry args={[0.8, 0.5, 0.7]} /><meshStandardMaterial color={C.motor} metalness={0.4} roughness={0.5} /></mesh>
      </Pickable>
      <mesh position={[-2.2, 4.3, 0]}><cylinderGeometry args={[0.38, 0.38, 2.0, 18]} /><meshStandardMaterial color="#5a6470" metalness={0.75} roughness={0.3} /></mesh>
      {/* Discharge valve (wheel) on the riser */}
      <group position={[-2.2, 4.0, 0]}>
        <mesh><cylinderGeometry args={[0.5, 0.5, 0.35, 20]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.3} /></mesh>
        <mesh position={[0.6, 0, 0]} rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[0.32, 0.04, 8, 24]} /><meshStandardMaterial color={C.crit} metalness={0.4} /></mesh>
      </group>
      <Beacon color={color} position={[1.2, 3.1, 0]} blink={fault} />
      <Tag position={[0.5, z < 0 ? 8.4 : 6.2, 0]} anchor={[0.5, 3.4, 0]} title={`Return pump ${p.code.slice(-1)} · ${p.tripped ? 'tripped' : p.status}`}
        value={`${(p.power_w / 1e6).toFixed(2)} MW · ${p.flow_m3_s.toFixed(2)} m³/s`} tone={fault ? 'alarm' : p.status === 'running' ? 'default' : 'muted'} />
      {/* Suction from the sump and discharge riser to the header */}
      <FlowParticles path={[[-10, 1.0, 0], [-6, 1.9, 0], [-3.4, 1.9, 0]]} level={load} color={C.flow} count={10} size={0.12} />
      <FlowParticles path={[[-2.2, 3.2, 0], [-2.2, 4.6, 0], [-2.2, 5.3, -z]]} level={load} color={C.pump} count={10} size={0.12} />
    </group>
  );
}

export function PumpingScene({ s }: { s: State }) {
  const pipeline: [number, number, number][] = [[-2.2, 5.3, 0], [6, 5.3, 0], [10, 5.6, 0], [16, 8.4, -2], [24, 13, -5]];
  const curve = useMemo(() => new THREE.CatmullRomCurve3(pipeline.slice(1).map(p => new THREE.Vector3(...p))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []);
  const tube = useMemo(() => new THREE.TubeGeometry(curve, 64, 0.5, 16, false), [curve]);
  const map = concreteMap([3, 1]);
  const sumpY = 0.1 + 0.6 * Math.min(1, s.lower_fill);
  return (
    <group>
      <Ground size={[60, 32]} position={[4, 0, 0]} />
      {/* Hillside the return main climbs */}
      <mesh position={[22, 3.5, -4]} rotation={[0, 0, 0.32]} receiveShadow castShadow><boxGeometry args={[18, 8, 14]} /><meshStandardMaterial color="#3b3f44" roughness={1} flatShading /></mesh>
      {/* Lower reservoir sump with intake bay walls and screen; level from storage ÷ registry capacity */}
      {[-9, 9].map(zz => <mesh key={zz} position={[-14, 0.8, zz * 0.95]} castShadow><boxGeometry args={[9, 1.8, 0.5]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
      <mesh position={[-9.6, 0.8, 0]} castShadow><boxGeometry args={[0.5, 1.8, 17.6]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
      {Array.from({ length: 22 }, (_, i) => <mesh key={i} position={[-10.1, 0.9, -8 + i * 0.75]}><boxGeometry args={[0.05, 1.6, 0.05]} /><meshStandardMaterial color={C.darkSteel} metalness={0.8} /></mesh>)}
      <Water size={[9, 17]} position={[-14, sumpY, 0]} amp={0.03} />
      <Tag position={[-15, 4.2, -6]} anchor={[-15, sumpY + 0.1, -6]} title="Lower reservoir (suction)" value={`${s.lower_level_m.toFixed(2)} m · ${(s.lower_fill * 100).toFixed(1)} %`} />
      {/* Pump hall */}
      <mesh position={[-1, 0.08, 0]} receiveShadow><boxGeometry args={[15, 0.16, 13]} /><meshStandardMaterial map={concreteMap([4, 3])} color="#ffffff" roughness={0.9} /></mesh>
      <Pickable code="HG001-P4-RPS001" size={[14, 7, 12]} position={[-1, 0, 0]}>
        <Hall size={[14, 7, 12]} />
      </Pickable>
      {s.pumps.map((p, i) => <PumpSet key={p.code} p={p} z={i === 0 ? -3 : 3} />)}
      {/* Discharge header joining both risers, then out through the wall */}
      <mesh position={[-2.2, 5.3, 0]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.42, 0.42, 6.6, 18]} /><meshStandardMaterial color="#5a6470" metalness={0.75} roughness={0.3} /></mesh>
      <mesh position={[1.9, 5.3, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.5, 0.5, 8.2, 18]} /><meshStandardMaterial color="#5a6470" metalness={0.75} roughness={0.3} /></mesh>
      {/* Return main up the hill on saddles */}
      <Pickable code="HG001-P4-RPL001" size={[2, 2, 2]} position={[15, 7.5, -1.5]}>
        <mesh geometry={tube} position={[-15, -7.5, 1.5]} castShadow><meshStandardMaterial color="#5a6470" metalness={0.75} roughness={0.3} /></mesh>
      </Pickable>
      <PipeSupports curve={curve} every={0.16} radius={0.5} />
      <FlowParticles path={pipeline} level={s.pipeline_load} color={C.pump} count={34} />
      <Tag position={[18, 14.5, -3]} anchor={[18, 9.8, -3]} title="Return main → upper reservoir (arrives next hour)" value={`${s.flow_m3_s.toFixed(2)} m³/s · head ${s.head_m ? `${s.head_m.toFixed(1)} m` : '—'}`} tone={s.flow_m3_s > 0 ? 'default' : 'muted'} />
    </group>
  );
}
