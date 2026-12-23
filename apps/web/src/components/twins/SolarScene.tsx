import { useLayoutEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import type { solarState } from '../../lib/twins.ts';
import { C, concreteMap, corrugatedMap, FlowParticles, moduleMap, Pickable, Spinner, Tag, useTwin, Water } from './primitives.tsx';

type State = ReturnType<typeof solarState>;
const BW = 6.4, BD = 4.6;

/** HDPE float grid under one block (instanced). */
function Floats() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const nx = 9, nz = 7;
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    let i = 0;
    for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      o.position.set(-BW / 2 + 0.36 + x * ((BW - 0.72) / (nx - 1)), 0.08, -BD / 2 + 0.33 + z * ((BD - 0.66) / (nz - 1)));
      o.updateMatrix(); ref.current!.setMatrixAt(i++, o.matrix);
    }
    ref.current!.instanceMatrix.needsUpdate = true;
  }, []);
  return <instancedMesh ref={ref} args={[undefined, undefined, nx * nz]} castShadow receiveShadow><boxGeometry args={[0.62, 0.22, 0.56]} /><meshStandardMaterial color={C.hdpe} roughness={0.7} /></instancedMesh>;
}

/**
 * One floating block: float grid, four tilted module rows with a cell texture, a centre walkway and a combiner box.
 * Module glow follows block AC ÷ registry AC capacity; the light follows plane-of-array irradiance.
 */
function Block({ b, position, irradiance }: { b: State['blocks'][number]; position: [number, number, number]; irradiance: number }) {
  const map = moduleMap([3, 1]);
  const out = Math.min(1, b.output);
  const t = useTwin();
  // Per-block tags only for the block in focus (selected, hovered or alarmed) so ten tags don't pile up
  const showTag = t.selected === b.code || t.hovered === b.code || t.alarms.has(b.code);
  return (
    <Pickable code={b.code} size={[BW, 1.2, BD]} position={position}>
      <Floats />
      {Array.from({ length: 4 }, (_, r) => (
        <group key={r} position={[0, 0.52, -1.65 + r * 1.1]} rotation={[-0.21, 0, 0]}>
          <mesh castShadow>
            <boxGeometry args={[5.8, 0.05, 0.9]} />
            <meshPhysicalMaterial map={map} color="#ffffff" metalness={0.35} roughness={0.18} clearcoat={1} clearcoatRoughness={0.05}
              emissive="#3b6fd8" emissiveIntensity={0.25 * out * (0.4 + 0.6 * irradiance)} />
          </mesh>
          <mesh position={[0, -0.2, 0.3]}><boxGeometry args={[5.6, 0.36, 0.05]} /><meshStandardMaterial color={C.galvanised} metalness={0.7} roughness={0.35} /></mesh>
        </group>
      ))}
      <mesh position={[0, 0.22, BD / 2 - 0.12]}><boxGeometry args={[BW - 0.4, 0.06, 0.32]} /><meshStandardMaterial color="#9aa0a6" roughness={0.8} /></mesh>
      <mesh position={[BW / 2 - 0.4, 0.55, BD / 2 - 0.15]} castShadow><boxGeometry args={[0.5, 0.6, 0.3]} /><meshStandardMaterial color="#c3c8cd" metalness={0.3} roughness={0.5} /></mesh>
      {showTag && <Tag position={[0, 2.4, 0]} anchor={[0, 0.9, 0]} title={`Block ${Number(b.code.slice(-3))}`} value={`${(b.ac_w / 1e3).toFixed(0)} kW · ${(out * 100).toFixed(0)} %`} tone={b.ac_w > 0 ? 'default' : 'muted'} />}
    </Pickable>
  );
}

export function SolarScene({ s }: { s: State }) {
  const positions: [number, number, number][] = s.blocks.map((_, i) => [-14.4 + (i % 5) * 7.2, 0, i < 5 ? -4 : 1.6]);
  const skid: [number, number, number] = [3, 0.8, 15.2];
  const sun = 0.25 + 2.2 * s.irradiance;
  // Floating cable route: block combiners → main float → shore.
  const route = useMemo(() => [[-14, 0.25, 5.2], [0, 0.25, 6.4], [2.5, 0.25, 10], [3, 0.8, 13.6]] as [number, number, number][], []);
  const cladding = corrugatedMap([3, 1]);
  return (
    <group>
      <directionalLight position={[10, 20, 8]} intensity={sun} color="#fff4d6" castShadow />
      <Water size={[60, 30]} position={[0, 0, -1]} color={C.waterDeep} opacity={0.94} amp={0.05} />
      {/* Embankment and shore pad */}
      <mesh position={[0, -0.2, 14.5]} rotation={[0.18, 0, 0]} receiveShadow><boxGeometry args={[60, 1.4, 4]} /><meshStandardMaterial color="#3b3f44" roughness={1} flatShading /></mesh>
      <mesh position={[0, 0.3, 17.5]} receiveShadow><boxGeometry args={[60, 1, 6]} /><meshStandardMaterial map={concreteMap([8, 1])} color="#ffffff" roughness={0.95} /></mesh>
      {s.blocks.map((b, i) => <Block key={b.code} b={b} position={positions[i]} irradiance={s.irradiance} />)}
      {/* Mooring lines to seabed anchors */}
      {[[-18.2, -6.6], [18.2, -6.6], [-18.2, 4.2], [18.2, 4.2], [0, -7]].map(([x, z], i) => (
        <Line key={i} points={[[x * 0.94, 0.15, z * 0.94], [x * 1.12, -1.2, z * 1.12 - (z < 0 ? 2 : -2)]]} color="#c7ccd1" lineWidth={1} transparent opacity={0.6} />
      ))}
      {/* Floating cable with buoys */}
      <Line points={route} color="#1f2328" lineWidth={3} />
      {route.slice(0, 3).map((p, i) => <mesh key={i} position={[p[0], 0.25, p[2]]}><sphereGeometry args={[0.28, 12, 12]} /><meshStandardMaterial color={C.pump} roughness={0.5} /></mesh>)}
      {/* Collector power from each block to the inverter station (particles follow block output) */}
      {s.blocks.map((b, i) => (
        <FlowParticles key={b.code} path={[[positions[i][0], 0.4, positions[i][2] + 2.3], [positions[i][0] * 0.4, 0.35, 7], [2.5, 0.35, 10], [skid[0], 0.9, skid[2] - 1.4]]} level={Math.min(1, b.output)} color={C.power} count={8} size={0.1} />
      ))}
      {/* Shore inverter station: containerised inverters, step-up transformer, fence */}
      <Pickable code="HG001-P2-SPP001" size={[6.2, 2.8, 2.6]} position={[skid[0], 0.8, skid[2]]}>
        <mesh position={[0, 1.3, 0]} castShadow><boxGeometry args={[6, 2.6, 2.44]} /><meshStandardMaterial map={cladding} color="#e6e9ec" metalness={0.4} roughness={0.5} /></mesh>
        {[-1.8, 0, 1.8].map(x => <mesh key={x} position={[x, 1.6, 1.23]}><planeGeometry args={[1.2, 1.6]} /><meshStandardMaterial color="#3a4048" metalness={0.5} roughness={0.4} /></mesh>)}
        <mesh position={[4.2, 1, 0]} castShadow><boxGeometry args={[1.6, 2, 1.6]} /><meshStandardMaterial color="#6b737c" metalness={0.5} roughness={0.4} /></mesh>
        {[-0.4, 0, 0.4].map(x => <mesh key={x} position={[4.2 + x, 2.3, 0]}><cylinderGeometry args={[0.06, 0.1, 0.6, 8]} /><meshStandardMaterial color={C.porcelain} roughness={0.4} /></mesh>)}
      </Pickable>
      {Array.from({ length: 12 }, (_, i) => <mesh key={i} position={[skid[0] - 4.5 + i * 0.9, 1.6, skid[2] + 2.3]}><cylinderGeometry args={[0.04, 0.04, 1.6, 6]} /><meshStandardMaterial color={C.galvanised} metalness={0.7} /></mesh>)}
      <mesh position={[skid[0] + 0.45, 1.6, skid[2] + 2.3]}><planeGeometry args={[10, 1.5]} /><meshStandardMaterial color={C.galvanised} transparent opacity={0.18} side={THREE.DoubleSide} /></mesh>
      <Tag position={[skid[0], 5.6, skid[2]]} anchor={[skid[0], 3.6, skid[2]]} title={`Plant AC · ${s.blocks.length} blocks (hover a block for detail)`} value={`${(s.ac_w / 1e6).toFixed(2)} MW · clipped ${(s.clipped_w / 1e6).toFixed(2)} MW`} />
      {/* Weather station: mast, pyranometer arm, cup anemometer */}
      <Pickable code="HG001-P2-WST001" size={[0.8, 5.4, 0.8]} position={[-12, 0.8, 15.6]}>
        <mesh position={[0, 2.6, 0]}><cylinderGeometry args={[0.07, 0.1, 5.2, 8]} /><meshStandardMaterial color={C.galvanised} metalness={0.7} /></mesh>
        <mesh position={[0.5, 4.4, 0]}><boxGeometry args={[1, 0.06, 0.06]} /><meshStandardMaterial color={C.galvanised} metalness={0.7} /></mesh>
        <mesh position={[1, 4.5, 0]}><sphereGeometry args={[0.14, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2]} /><meshPhysicalMaterial color="#ffffff" transmission={0.6} roughness={0.05} /></mesh>
        <group position={[0, 5.3, 0]}>
          <Spinner load={0}>{/* static: the twin has no wind series */}
            {[0, 1, 2].map(i => <group key={i} rotation={[0, (i * Math.PI * 2) / 3, 0]}><mesh position={[0.3, 0, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.015, 0.015, 0.6, 4]} /><meshStandardMaterial color={C.darkSteel} /></mesh>
              <mesh position={[0.6, 0, 0]}><sphereGeometry args={[0.08, 8, 8]} /><meshStandardMaterial color="#e5e7eb" /></mesh></group>)}
          </Spinner>
        </group>
      </Pickable>
      <Tag position={[-12, 8.2, 15.6]} anchor={[-12, 6.2, 15.6]} title="Plane-of-array irradiance · cell temp." value={`${s.poa_w_m2.toFixed(0)} W/m² · ${s.cell_temperature_c.toFixed(1)} °C`} />
    </group>
  );
}
