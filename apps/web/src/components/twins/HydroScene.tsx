import { useMemo } from 'react';
import * as THREE from 'three';
import type { hydroState } from '../../lib/twins.ts';
import { Beacon, C, FlowParticles, Pickable, Spinner, STATUS_COLOR, Tag, Water } from './primitives.tsx';

type State = ReturnType<typeof hydroState>;
const mw = (w: number) => `${(w / 1e6).toFixed(2)} MW`;

/** Dam cross-section (gravity profile) extruded along the crest. */
function Dam() {
  const geometry = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(5, 0); s.lineTo(1.4, 9); s.lineTo(0, 9); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 34, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    g.translate(17, 0, 0);
    return g;
  }, []);
  return (
    <Pickable code="HG001-P1-DAM001" size={[34, 9, 5]} position={[0, 0, -2.5]}>
      <mesh geometry={geometry} position={[0, 0, 0]} castShadow receiveShadow>
        <meshStandardMaterial color={C.concrete} roughness={0.9} />
      </mesh>
    </Pickable>
  );
}

function Unit({ x, unit }: { x: number; unit: State['units'][number] }) {
  const color = unit.tripped ? C.crit : STATUS_COLOR[unit.status];
  return (
    <group position={[x, 0, 9]}>
      <Pickable code={unit.code} size={[3.6, 2.4, 3.6]}>
        {/* Spiral casing with the runner inside */}
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 1.2, 0]} castShadow>
          <torusGeometry args={[1.3, 0.45, 16, 40]} />
          <meshStandardMaterial color={C.steel} metalness={0.6} roughness={0.35} />
        </mesh>
        <group position={[0, 1.2, 0]}>
          <Spinner load={unit.load}>
            <mesh><cylinderGeometry args={[0.75, 0.75, 0.35, 24]} /><meshStandardMaterial color={C.copper} metalness={0.7} roughness={0.3} /></mesh>
            {Array.from({ length: 7 }, (_, i) => (
              <mesh key={i} rotation={[0, (i / 7) * Math.PI * 2, 0]} position={[Math.cos((i / 7) * Math.PI * 2) * 0.55, 0, -Math.sin((i / 7) * Math.PI * 2) * 0.55]}>
                <boxGeometry args={[0.5, 0.3, 0.08]} /><meshStandardMaterial color={C.copper} metalness={0.7} roughness={0.3} />
              </mesh>
            ))}
          </Spinner>
        </group>
      </Pickable>
      {/* Shaft and generator */}
      <mesh position={[0, 2.3, 0]}><cylinderGeometry args={[0.18, 0.18, 1.4, 12]} /><meshStandardMaterial color={C.darkSteel} metalness={0.8} /></mesh>
      <Pickable code={unit.generator} size={[2.8, 1.8, 2.8]} position={[0, 2.9, 0]}>
        <mesh position={[0, 0.9, 0]} castShadow>
          <cylinderGeometry args={[1.3, 1.3, 1.8, 32]} />
          <meshStandardMaterial color="#2f4b66" metalness={0.4} roughness={0.5} emissive={color} emissiveIntensity={unit.status === 'running' ? 0.12 + 0.25 * unit.load : 0.02} />
        </mesh>
      </Pickable>
      <Beacon color={color} position={[0, 5.1, 0]} blink={unit.status === 'faulted' || unit.tripped} />
      <Tag position={[0, 6.2, 0]} title={`Unit ${unit.code.slice(-1)} · ${unit.tripped ? 'TRIPPED' : unit.status}`} value={`${mw(unit.power_w)} · ${unit.flow_m3_s.toFixed(1)} m³/s`}
        tone={unit.status === 'faulted' || unit.tripped ? 'alarm' : unit.status === 'running' ? 'default' : 'muted'} />
      {/* Draft tube to tailrace */}
      <FlowParticles path={[[0, 0.6, 1], [0, 0.4, 3.5], [0, 0.3, 6]]} level={unit.load} color={C.accent} count={12} size={0.14} />
    </group>
  );
}

export function HydroScene({ s }: { s: State }) {
  const upperY = 3 + 5.5 * Math.min(1, s.upper_fill);
  const lowerY = 0.15 + 0.6 * Math.min(1, s.lower_fill);
  const penstock: [number, number, number][] = [[-6, upperY - 1.5, -6], [-6, 8.6, -2.6], [-6, 5, 1.5], [-5, 1.4, 6], [0, 1.2, 7]];
  const tube = useMemo(() => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(penstock.map(p => new THREE.Vector3(...p))), 64, 0.55, 16, false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [upperY]);
  return (
    <group>
      <mesh position={[0, -0.5, 3]} receiveShadow><boxGeometry args={[44, 1, 34]} /><meshStandardMaterial color={C.ground} roughness={1} /></mesh>
      {/* Upper reservoir behind the dam, level from storage ÷ registry capacity */}
      <Water size={[34, 12]} position={[0, upperY, -9]} color={C.waterDeep} />
      <Tag position={[10, upperY + 1.2, -9]} title="Upper reservoir level" value={`${s.upper_level_m.toFixed(2)} m · ${(s.upper_fill * 100).toFixed(1)} %`} />
      <Dam />
      {/* Intake tower */}
      <Pickable code="HG001-P1-INT001" size={[1.6, 9, 1.6]} position={[-6, 0, -5]}>
        <mesh position={[0, 4.5, 0]} castShadow><cylinderGeometry args={[0.8, 0.9, 9, 20]} /><meshStandardMaterial color={C.concrete} roughness={0.8} /></mesh>
      </Pickable>
      {/* Penstock */}
      <Pickable code="HG001-P1-PST001" size={[2, 2, 2]} position={[-5.5, 4.2, 1.8]}>
        <mesh geometry={tube} position={[5.5, -4.2, -1.8]} castShadow><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.4} /></mesh>
      </Pickable>
      <FlowParticles path={penstock} level={s.penstock_load} color={C.accent} count={36} />
      <Tag position={[-9, 6.5, 0.5]} title="Penstock flow" value={`${s.penstock_flow_m3_s.toFixed(1)} m³/s`} tone={s.penstock_flow_m3_s > 0 ? 'default' : 'muted'} />
      {/* Manifold to both units */}
      <mesh position={[0, 1.2, 7.2]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.45, 0.45, 8, 16]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>
      {/* Spillway chute */}
      <Pickable code="HG001-P1-SPW001" size={[3, 1, 9]} position={[13, 0, 2]}>
        <mesh position={[0, 4.5, 0]} rotation={[-0.75, 0, 0]}><boxGeometry args={[3, 0.4, 12]} /><meshStandardMaterial color={C.concrete} roughness={0.9} /></mesh>
      </Pickable>
      <FlowParticles path={[[13, 9, -3], [13, 5, 2], [13, 0.6, 8]]} level={s.spill_m3 > 0 ? 0.8 : 0} color="#93c5fd" count={20} />
      {/* Powerhouse shell (transparent so the units are visible) */}
      <Pickable code="HG001-P2-HPS001" size={[15, 6.4, 7]} position={[0, 0, 9]}>
        <mesh position={[0, 3.2, 0]}>
          <boxGeometry args={[15, 6.4, 7]} />
          <meshStandardMaterial color="#5b7a99" transparent opacity={0.1} depthWrite={false} />
        </mesh>
      </Pickable>
      <Unit x={-3.8} unit={s.units[0]} />
      <Unit x={3.8} unit={s.units[1]} />
      {/* Tailrace / lower reservoir */}
      <Water size={[34, 8]} position={[0, lowerY, 17]} />
      <Tag position={[10, lowerY + 1.2, 17]} title="Lower reservoir level" value={`${s.lower_level_m.toFixed(2)} m · head ${s.gross_head_m.toFixed(1)} m`} />
    </group>
  );
}
