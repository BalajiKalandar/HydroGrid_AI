import * as THREE from 'three';
import type { solarState } from '../../lib/twins.ts';
import { C, FlowParticles, Pickable, Tag, Water } from './primitives.tsx';

type State = ReturnType<typeof solarState>;
const DARK = new THREE.Color('#0b1a33');
const LIT = new THREE.Color('#2b7fd8');

/** One floating block: pontoon platform with tilted module rows; brightness follows block AC ÷ registry AC capacity. */
function Block({ b, position, irradiance }: { b: State['blocks'][number]; position: [number, number, number]; irradiance: number }) {
  const color = DARK.clone().lerp(LIT, Math.min(1, b.output));
  return (
    <Pickable code={b.code} size={[6.4, 1.2, 4.4]} position={position}>
      <mesh position={[0, 0.15, 0]} castShadow receiveShadow><boxGeometry args={[6.4, 0.3, 4.4]} /><meshStandardMaterial color="#d7dde3" roughness={0.8} /></mesh>
      {Array.from({ length: 4 }, (_, r) => (
        <mesh key={r} position={[0, 0.55, -1.5 + r * 1]} rotation={[-0.21, 0, 0]} castShadow>
          <boxGeometry args={[6, 0.06, 0.85]} />
          <meshStandardMaterial color={color} metalness={0.5} roughness={0.25} emissive={LIT} emissiveIntensity={0.35 * Math.min(1, b.output) * (0.4 + 0.6 * irradiance)} />
        </mesh>
      ))}
      <Tag position={[0, 1.8, 0]} title={`Block ${Number(b.code.slice(-3))}`} value={`${(b.ac_w / 1e3).toFixed(0)} kW`} tone={b.ac_w > 0 ? 'default' : 'muted'} />
    </Pickable>
  );
}

export function SolarScene({ s }: { s: State }) {
  const positions: [number, number, number][] = s.blocks.map((_, i) => [-14 + (i % 5) * 7, 0, i < 5 ? -3 : 2.5]);
  const skid: [number, number, number] = [0, 0.8, 12];
  return (
    <group>
      <directionalLight position={[8, 20, 6]} intensity={0.4 + 2.2 * s.irradiance} color="#fff4d6" castShadow />
      <Water size={[48, 26]} position={[0, 0, 0]} color={C.waterDeep} opacity={0.95} />
      <mesh position={[0, -0.6, 14]} receiveShadow><boxGeometry args={[48, 1, 8]} /><meshStandardMaterial color={C.ground} roughness={1} /></mesh>
      {s.blocks.map((b, i) => <Block key={b.code} b={b} position={positions[i]} irradiance={s.irradiance} />)}
      {/* Collector cables from each block to the plant skid; power particles follow block output */}
      {s.blocks.map((b, i) => (
        <FlowParticles key={b.code} path={[[positions[i][0], 0.4, positions[i][2] + 2.2], [positions[i][0] * 0.5, 0.4, 8], [skid[0], 0.8, skid[2] - 1.2]]} level={Math.min(1, b.output)} color={C.power} count={8} size={0.12} />
      ))}
      <Pickable code="HG001-P2-SPP001" size={[5, 2.4, 2.6]} position={[skid[0], 0, skid[2]]}>
        <mesh position={[0, 1.2, 0]} castShadow><boxGeometry args={[5, 2.4, 2.6]} /><meshStandardMaterial color="#3a4c5e" metalness={0.3} roughness={0.6} /></mesh>
      </Pickable>
      <Tag position={[skid[0], 3.6, skid[2]]} title="Plant AC (inverters + collector)" value={`${(s.ac_w / 1e6).toFixed(2)} MW · clipped ${(s.clipped_w / 1e6).toFixed(2)} MW`} />
      {/* Weather station mast */}
      <Pickable code="HG001-P2-WST001" size={[0.6, 5, 0.6]} position={[-12, 0, 13]}>
        <mesh position={[0, 2.5, 0]}><cylinderGeometry args={[0.08, 0.1, 5, 8]} /><meshStandardMaterial color={C.steel} /></mesh>
        <mesh position={[0, 5, 0]}><boxGeometry args={[1, 0.15, 0.6]} /><meshStandardMaterial color={C.steel} /></mesh>
      </Pickable>
      <Tag position={[-12, 6.2, 13]} title="Plane-of-array irradiance · cell temp." value={`${s.poa_w_m2.toFixed(0)} W/m² · ${s.cell_temperature_c.toFixed(1)} °C`} />
    </group>
  );
}
