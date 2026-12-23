import { useMemo } from 'react';
import * as THREE from 'three';
import type { hydroState } from '../../lib/twins.ts';
import { Beacon, C, concreteMap, FlowParticles, Ground, Hall, Pickable, PipeSupports, Rock, Spinner, STATUS_COLOR, Tag, Water } from './primitives.tsx';

type State = ReturnType<typeof hydroState>;
const mw = (w: number) => `${(w / 1e6).toFixed(2)} MW`;

/** Gravity dam: board-formed concrete profile with crest road, parapets, lamp posts and a gated spillway bay. */
function Dam({ spilling }: { spilling: boolean }) {
  const map = concreteMap([6, 1.4]);
  const geometry = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(5.4, 0); s.lineTo(1.7, 9); s.lineTo(0, 9); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 28, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    g.translate(11, 0, 0);
    return g;
  }, []);
  return (
    <group>
      <Pickable code="HG001-P1-DAM001" size={[28, 9, 5.4]} position={[-3, 0, -2.5]}>
        <mesh geometry={geometry} castShadow receiveShadow><meshStandardMaterial map={map} color="#ffffff" roughness={0.88} /></mesh>
        {/* Crest road, parapets and lamp posts */}
        <mesh position={[-3, 9.08, 0.85]} receiveShadow><boxGeometry args={[28, 0.16, 1.7]} /><meshStandardMaterial color="#3a3d41" roughness={0.9} /></mesh>
        {[0.05, 1.65].map(z => <mesh key={z} position={[-3, 9.45, z]} castShadow><boxGeometry args={[28, 0.6, 0.18]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
        {Array.from({ length: 6 }, (_, i) => (
          <group key={i} position={[-15 + i * 5, 9.2, 1.65]}>
            <mesh position={[0, 0.9, 0]}><cylinderGeometry args={[0.05, 0.06, 1.8, 6]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>
            <mesh position={[0, 1.85, 0]}><boxGeometry args={[0.3, 0.1, 0.2]} /><meshBasicMaterial color="#ffe9b0" toneMapped={false} /></mesh>
          </group>
        ))}
      </Pickable>
      {/* Spillway: three bays between piers, radial gates, chute and flip bucket */}
      <Pickable code="HG001-P1-SPW001" size={[6.5, 9, 12]} position={[14.2, 0, 1.5]}>
        {[-3.1, -1.05, 1.05, 3.1].map(x => <mesh key={x} position={[x, 5, -4]} castShadow><boxGeometry args={[0.5, 10, 4]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
        {[-2.08, 0, 2.08].map(x => (
          <group key={x} position={[x, 7.2, -2.6]}>
            <mesh rotation={[0, Math.PI / 2, 0]}><cylinderGeometry args={[2.4, 2.4, 1.6, 24, 1, true, Math.PI * 0.08, Math.PI * 0.28]} /><meshStandardMaterial color={C.machine} metalness={0.5} roughness={0.4} side={THREE.DoubleSide} /></mesh>
            <mesh position={[0, -0.2, 1.2]} rotation={[0.6, 0, 0]}><boxGeometry args={[0.12, 0.12, 2.6]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>
          </group>
        ))}
        <mesh position={[0, 4.4, 1.6]} rotation={[-0.62, 0, 0]} receiveShadow><boxGeometry args={[6.6, 0.4, 11]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
        {[-3.3, 3.3].map(x => <mesh key={x} position={[x, 4.9, 1.6]} rotation={[-0.62, 0, 0]}><boxGeometry args={[0.3, 1.2, 11]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
        <Tag position={[0, 11.5, -3]} title="Spillway" value={spilling ? 'spilling' : 'gates closed'} tone={spilling ? 'alarm' : 'muted'} anchor={[0, 10, -3]} />
      </Pickable>
    </group>
  );
}

/** Spiral casing as a tube of decreasing radius wound round the runner. */
function spiralGeometry() {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * Math.PI * 1.75;
    const r = 1.6 - 0.25 * (i / 40);
    pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, 0.42, 14, false);
}

function Unit({ x, unit, spiral }: { x: number; unit: State['units'][number]; spiral: THREE.TubeGeometry }) {
  const color = unit.tripped ? C.crit : STATUS_COLOR[unit.status];
  const fault = unit.status === 'faulted' || unit.tripped;
  return (
    <group position={[x, 0, 9]}>
      {/* Machine pit and floor ring */}
      <mesh position={[0, 0.05, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[1.9, 2.3, 40]} /><meshStandardMaterial color={C.safety} roughness={0.6} /></mesh>
      <Pickable code={unit.code} size={[4, 1.6, 4]}>
        <mesh geometry={spiral} position={[0, 0.9, 0]} castShadow><meshStandardMaterial color={C.machine} metalness={0.55} roughness={0.35} /></mesh>
        {/* Wicket gates ring and runner (spins with load) */}
        <mesh position={[0, 0.9, 0]}><cylinderGeometry args={[1.05, 1.05, 0.55, 28, 1, true]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.3} side={THREE.DoubleSide} /></mesh>
        <group position={[0, 0.9, 0]}>
          <Spinner load={unit.load}>
            <mesh><cylinderGeometry args={[0.55, 0.7, 0.4, 24]} /><meshStandardMaterial color={C.copper} metalness={0.8} roughness={0.25} /></mesh>
            {Array.from({ length: 9 }, (_, i) => (
              <mesh key={i} rotation={[0.35, (i / 9) * Math.PI * 2, 0]} position={[Math.cos((i / 9) * Math.PI * 2) * 0.62, 0, -Math.sin((i / 9) * Math.PI * 2) * 0.62]}>
                <boxGeometry args={[0.42, 0.32, 0.05]} /><meshStandardMaterial color={C.copper} metalness={0.8} roughness={0.25} />
              </mesh>
            ))}
          </Spinner>
        </group>
      </Pickable>
      {/* Shaft, generator stator with cooling ribs, upper bracket and exciter */}
      <mesh position={[0, 2.1, 0]}><cylinderGeometry args={[0.16, 0.16, 1.4, 12]} /><meshStandardMaterial color={C.steel} metalness={0.9} roughness={0.2} /></mesh>
      <Pickable code={unit.generator} size={[3.2, 2.6, 3.2]} position={[0, 2.7, 0]}>
        <mesh position={[0, 1.0, 0]} castShadow>
          <cylinderGeometry args={[1.35, 1.45, 2, 40]} />
          <meshStandardMaterial color={C.machine} metalness={0.45} roughness={0.4} emissive={color} emissiveIntensity={unit.status === 'running' ? 0.05 + 0.18 * unit.load : 0.0} />
        </mesh>
        {Array.from({ length: 20 }, (_, i) => {
          const a = (i / 20) * Math.PI * 2;
          return <mesh key={i} position={[Math.cos(a) * 1.47, 1.0, Math.sin(a) * 1.47]} rotation={[0, -a, 0]}><boxGeometry args={[0.1, 1.7, 0.08]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.35} /></mesh>;
        })}
        {[0, 1, 2, 3].map(i => <mesh key={i} position={[0, 2.08, 0]} rotation={[0, (i * Math.PI) / 4, 0]}><boxGeometry args={[3.1, 0.14, 0.22]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>)}
        <mesh position={[0, 2.45, 0]} castShadow><cylinderGeometry args={[0.55, 0.6, 0.6, 24]} /><meshStandardMaterial color={C.motor} metalness={0.5} roughness={0.4} /></mesh>
      </Pickable>
      <Beacon color={color} position={[0.9, 5.6, 0.9]} blink={fault} />
      <Tag position={[0, 7.4, 0]} anchor={[0, 5.3, 0]} title={`Unit ${unit.code.slice(-1)} · ${unit.tripped ? 'tripped' : unit.status}`} value={`${mw(unit.power_w)} · ${unit.flow_m3_s.toFixed(1)} m³/s`}
        tone={fault ? 'alarm' : unit.status === 'running' ? 'default' : 'muted'} />
      {/* Draft tube to the tailrace */}
      <FlowParticles path={[[0, 0.5, 1.2], [0, 0.3, 3.5], [0, 0.25, 7]]} level={unit.load} color={C.flow} count={14} size={0.12} />
    </group>
  );
}

export function HydroScene({ s }: { s: State }) {
  const upperY = 3 + 5.5 * Math.min(1, s.upper_fill);
  const lowerY = 0.15 + 0.6 * Math.min(1, s.lower_fill);
  const penstock: [number, number, number][] = [[-7, Math.min(upperY - 1.2, 7.2), -6.2], [-7, 8.6, -2.6], [-7, 5.2, 1.6], [-6, 1.6, 5.6], [-3.8, 0.9, 7.3]];
  const curve = useMemo(() => new THREE.CatmullRomCurve3(penstock.map(p => new THREE.Vector3(...p))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [upperY]);
  const tube = useMemo(() => new THREE.TubeGeometry(curve, 80, 0.55, 18, false), [curve]);
  const spiral = useMemo(() => spiralGeometry(), []);
  const map = concreteMap([3, 1]);
  return (
    <group>
      <Ground size={[60, 42]} position={[0, 0, 4]} />
      {/* Valley sides */}
      <Rock position={[-21, 0, -4]} scale={[7, 10, 9]} seed={2} />
      <Rock position={[22, 0, -5]} scale={[6, 11, 9]} seed={5} />
      <Rock position={[-24, 0, 12]} scale={[6, 4, 10]} seed={8} />
      {/* Upper reservoir behind the dam, level from storage ÷ registry capacity */}
      <Water size={[44, 16]} position={[0, upperY, -11]} color={C.waterDeep} amp={0.06} />
      <Tag position={[6, upperY + 2.6, -10]} anchor={[6, upperY + 0.1, -10]} title="Upper reservoir level" value={`${s.upper_level_m.toFixed(2)} m · ${(s.upper_fill * 100).toFixed(1)} %`} />
      <Dam spilling={s.spill_m3 > 0} />
      {/* Intake tower with trash rack and access bridge */}
      <Pickable code="HG001-P1-INT001" size={[2, 10, 2]} position={[-7, 0, -6.5]}>
        <mesh position={[0, 5, 0]} castShadow><cylinderGeometry args={[0.95, 1.05, 10, 24]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.85} /></mesh>
        <mesh position={[0, 10.4, 0]} castShadow><boxGeometry args={[2.4, 0.9, 2.4]} /><meshStandardMaterial color={C.motor} metalness={0.4} roughness={0.5} /></mesh>
        {Array.from({ length: 9 }, (_, i) => <mesh key={i} position={[-0.8 + i * 0.2, 2.5, -1.02]}><boxGeometry args={[0.05, 4, 0.05]} /><meshStandardMaterial color={C.darkSteel} metalness={0.8} /></mesh>)}
        <mesh position={[0, 9.4, 2.4]}><boxGeometry args={[0.9, 0.12, 4]} /><meshStandardMaterial color={C.darkSteel} metalness={0.6} /></mesh>
      </Pickable>
      {/* Penstock on saddles and anchor blocks */}
      <Pickable code="HG001-P1-PST001" size={[2, 2, 2]} position={[-6.5, 4.2, 1.8]}>
        <mesh geometry={tube} position={[6.5, -4.2, -1.8]} castShadow><meshStandardMaterial color="#5a6470" metalness={0.75} roughness={0.32} /></mesh>
      </Pickable>
      <PipeSupports curve={curve} every={0.2} radius={0.55} />
      <FlowParticles path={penstock} level={s.penstock_load} color={C.flow} count={40} />
      <Tag position={[-15, 10.5, 1]} anchor={[-8, 5.2, 1.6]} title="Penstock flow" value={`${s.penstock_flow_m3_s.toFixed(1)} m³/s · net head ${s.net_head_m != null ? s.net_head_m.toFixed(1) : '—'} m`} tone={s.penstock_flow_m3_s > 0 ? 'default' : 'muted'} />
      {/* Manifold to both units */}
      <mesh position={[0, 0.9, 7.3]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.45, 0.45, 8.4, 18]} /><meshStandardMaterial color="#5a6470" metalness={0.75} roughness={0.32} /></mesh>
      <FlowParticles path={[[16, 9.2, -3.5], [16, 5.5, 1.5], [16, 1.2, 7], [16, 0.5, 9]]} level={s.spill_m3 > 0 ? 0.85 : 0} color="#dbeafe" count={34} size={0.16} />
      {/* Powerhouse: slab, portal-frame hall with crane, cut-away front */}
      <mesh position={[0, 0.1, 9]} receiveShadow><boxGeometry args={[17, 0.2, 8]} /><meshStandardMaterial map={concreteMap([4, 2])} color="#ffffff" roughness={0.9} /></mesh>
      <Pickable code="HG001-P2-HPS001" size={[16, 7, 7.4]} position={[0, 0, 9]}>
        <Hall size={[16, 7, 7.4]} />
      </Pickable>
      <Unit x={-3.8} unit={s.units[0]} spiral={spiral} />
      <Unit x={3.8} unit={s.units[1]} spiral={spiral} />
      {/* Tailrace channel walls and lower reservoir */}
      {[-9, 9].map(xx => <mesh key={xx} position={[xx, 0.6, 16]} castShadow><boxGeometry args={[0.5, 1.4, 6]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
      <Water size={[44, 9]} position={[0, lowerY, 18]} amp={0.04} />
      <Tag position={[12, lowerY + 2.6, 18]} anchor={[12, lowerY + 0.1, 18]} title="Lower reservoir level" value={`${s.lower_level_m.toFixed(2)} m · gross head ${s.gross_head_m.toFixed(1)} m`} />
    </group>
  );
}
