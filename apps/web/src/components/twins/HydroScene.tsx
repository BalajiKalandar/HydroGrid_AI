import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { hydroState } from '../../lib/twins.ts';
import { Beacon, C, canvasTexture, concreteMap, FlowParticles, Ground, Hall, Pickable, PipeSupports, Rock, Spinner, STATUS_COLOR, Tag, Water } from './primitives.tsx';
import { LevelGroup, LIVE_PREVIEW, PREVIEW_FILL, SpillSheet, Spray, useEased, type TwinPreview } from './waterFx.tsx';

type State = ReturnType<typeof hydroState>;
const mw = (w: number) => `${(w / 1e6).toFixed(2)} MW`;

/** Gravity dam: board-formed concrete profile with crest road, parapets, lamp posts and a gated spillway bay. */
/** Radial gate that lifts about its trunnion while the spillway passes water. */
function RadialGate({ x, open }: { x: number; open: number }) {
  const g = useRef<THREE.Group>(null);
  const v = useEased(open, 1.2);
  useFrame(() => { if (g.current) g.current.rotation.x = -0.55 * v.current; });
  return (
    <group position={[x, 7.2, -2.6]}>
      <group ref={g}>
        <mesh rotation={[0, Math.PI / 2, 0]}><cylinderGeometry args={[2.4, 2.4, 1.6, 24, 1, true, Math.PI * 0.08, Math.PI * 0.28]} /><meshStandardMaterial color={C.machine} metalness={0.5} roughness={0.4} side={THREE.DoubleSide} /></mesh>
        <mesh position={[0, -0.2, 1.2]} rotation={[0.6, 0, 0]}><boxGeometry args={[0.12, 0.12, 2.6]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>
      </group>
    </group>
  );
}

/** Staff gauge on the upstream dam face: the water line reads against its 1-unit marks (model units, not metres). */
function StaffGauge({ position }: { position: [number, number, number] }) {
  const tex = canvasTexture('staff-gauge', 64, 576, (ctx, w, h) => {
    ctx.fillStyle = '#f4f4f0'; ctx.fillRect(0, 0, w, h);
    const unit = h / 9;
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = i % 2 ? '#c81e1e' : '#111827';
      for (let k = 0; k < 5; k++) ctx.fillRect(k % 2 ? w * 0.5 : 4, h - (i + 1) * unit + k * unit / 5, w * 0.45, unit / 10);
    }
  });
  return (
    <group position={position}>
      <mesh position={[0, 4.6, 0]}><boxGeometry args={[0.5, 9.2, 0.06]} /><meshStandardMaterial map={tex} color="#ffffff" roughness={0.6} /></mesh>
    </group>
  );
}

function Dam({ spill }: { spill: number }) {
  const spilling = spill > 0;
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
        {[-2.08, 0, 2.08].map(x => <RadialGate key={x} x={x} open={spill} />)}
        {/* Chute falls from the gate sill (upstream, high) to the stilling basin (downstream, low) */}
        <mesh position={[0, 4.4, 1.6]} rotation={[0.62, 0, 0]} receiveShadow><boxGeometry args={[6.6, 0.4, 11]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
        {[-3.3, 3.3].map(x => <mesh key={x} position={[x, 4.9, 1.6]} rotation={[0.62, 0, 0]}><boxGeometry args={[0.3, 1.2, 11]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
        {/* Water: over the crest, down the chute, white water in the basin, then the outfall channel to the lower reservoir */}
        <SpillSheet size={[6.2, 2.4]} position={[0, 7.72, -4.1]} intensity={spill} speed={0.8} repeat={[1, 0.6]} />
        <group position={[0, 4.4, 1.6]} rotation={[0.62, 0, 0]}>
          <SpillSheet size={[6.2, 11]} position={[0, 0.23, 0]} intensity={spill} speed={2.4} />
        </group>
        <mesh position={[0, 0.15, 8.2]} receiveShadow><boxGeometry args={[7, 0.3, 4.4]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
        <Spray position={[0, 0.45, 6.6]} intensity={spill} spread={[6, 1.6]} count={70} height={1.4} />
        <SpillSheet size={[6.2, 4.2]} position={[0, 0.34, 8.2]} intensity={spill} speed={1.6} repeat={[1, 1.2]} />
        {[-2.5, 2.5].map(x => <mesh key={x} position={[x, 0.45, 12.4]} castShadow><boxGeometry args={[0.3, 0.9, 5]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
        <SpillSheet size={[4.6, 5]} position={[0, 0.3, 12.4]} intensity={spill} speed={1.3} repeat={[1, 1.4]} />
        <Tag position={[0, 11.5, -3]} title="Spillway 1 · upper reservoir" value={spilling ? 'gates open · spilling to lower reservoir' : 'gates closed'} tone={spilling ? 'alarm' : 'muted'} anchor={[0, 10, -3]} />
      </Pickable>
    </group>
  );
}

/** Lower embankment dam (DAM002) with Spillway 2 (SPW002): ogee crest, chute and the river channel downstream. */
function LowerDam({ spill }: { spill: number }) {
  const map = concreteMap([4, 1]);
  const section = (length: number, cx: number) => {
    const sh = new THREE.Shape();
    sh.moveTo(-2.6, -1.6); sh.lineTo(3.2, -1.6); sh.lineTo(0.6, 1.6); sh.lineTo(-0.6, 1.6); sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: length, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    g.translate(cx + length / 2, 0, 0);
    return g;
  };
  const left = useMemo(() => section(35.5, -6.25), []); // eslint-disable-line react-hooks/exhaustive-deps
  const right = useMemo(() => section(7.1, 20.45), []); // eslint-disable-line react-hooks/exhaustive-deps
  const spilling = spill > 0;
  return (
    <group>
      <Pickable code="HG001-P1-DAM002" size={[48, 3.2, 5.8]} position={[0, 0, 24]}>
        {[left, right].map((g, i) => <mesh key={i} geometry={g} castShadow receiveShadow><meshStandardMaterial color="#6f6a5f" roughness={1} flatShading /></mesh>)}
        <mesh position={[-6.25, 1.62, 0]}><boxGeometry args={[35.5, 0.06, 1.1]} /><meshStandardMaterial color="#3a3d41" roughness={0.9} /></mesh>
      </Pickable>
      <Pickable code="HG001-P1-SPW002" size={[5.6, 3.6, 7]} position={[14.2, 0, 24.5]}>
        {[-2.75, 2.75].map(x => <mesh key={x} position={[x, 0.2, -0.5]} castShadow><boxGeometry args={[0.5, 3.6, 4]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
        <mesh position={[0, -0.5, -1.2]} receiveShadow><boxGeometry args={[5, 2.2, 1.6]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
        <mesh position={[0, 1.9, -0.6]}><boxGeometry args={[6, 0.16, 1.2]} /><meshStandardMaterial color={C.darkSteel} metalness={0.6} /></mesh>
        <group position={[0, -0.45, 1.4]} rotation={[0.4, 0, 0]}>
          <mesh receiveShadow><boxGeometry args={[5, 0.3, 5.4]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
          <SpillSheet size={[4.8, 5.4]} position={[0, 0.17, 0]} intensity={spill} speed={2.2} repeat={[1, 1.6]} />
        </group>
        <SpillSheet size={[4.8, 1.6]} position={[0, 0.66, -1.2]} intensity={spill} speed={0.9} repeat={[1, 0.5]} />
        <Spray position={[0, -1.45, 4.2]} intensity={spill} spread={[4.6, 1.4]} count={50} height={1.1} />
        <Tag position={[0, 5, -0.5]} anchor={[0, 2.2, -0.5]} title="Spillway 2 · lower reservoir" value={spilling ? 'spilling downstream' : 'below crest · no spill'} tone={spilling ? 'alarm' : 'muted'} />
      </Pickable>
      {/* Downstream valley floor and river (spill leaves the system here) */}
      <mesh position={[0, -2.1, 34]} receiveShadow><boxGeometry args={[60, 1, 18]} /><meshStandardMaterial color={C.ground} roughness={0.95} /></mesh>
      <Water size={[6.5, 16]} position={[14.2, -1.55, 35]} amp={0.03} opacity={0.8} />
      <SpillSheet size={[5, 14]} position={[14.2, -1.47, 35.5]} intensity={spill} speed={1.4} repeat={[1, 3.5]} opacity={0.75} />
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

export function HydroScene({ s, preview = LIVE_PREVIEW }: { s: State; preview?: TwinPreview }) {
  // Visual preview (labelled in the UI) may override the drawn level / spill; engine values on the panels are unchanged.
  const lvl = preview.level;
  const upperFill = lvl === 'live' ? (preview.spill ? Math.max(0.97, s.upper_fill) : s.upper_fill) : PREVIEW_FILL[lvl];
  const upperSpill = lvl === 'low' ? 0 : preview.spill || lvl === 'high' || s.spill_m3 > 0 ? 1 : 0;
  const lowerSpill = preview.spill || s.lower_spill_m3 > 0 ? 1 : 0;
  const lowerFill = preview.spill ? Math.max(0.97, s.lower_fill) : s.lower_fill;
  const upperY = 3 + 5.5 * Math.min(1, upperFill);
  const lowerY = 0.15 + 0.6 * Math.min(1, lowerFill);
  const previewing = lvl !== 'live' || preview.spill;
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
      {/* Reservoir bed and back bank: the shoreline moves along the bank as the level rises and falls */}
      <mesh position={[0, 0.04, -11]} receiveShadow><boxGeometry args={[44, 0.08, 16]} /><meshStandardMaterial color="#544a3f" roughness={1} /></mesh>
      <mesh position={[0, 5, -17.2]} rotation={[0.9, 0, 0]} receiveShadow><boxGeometry args={[46, 0.6, 13]} /><meshStandardMaterial color="#6b5d4b" roughness={1} flatShading /></mesh>
      <StaffGauge position={[6, 0, -2.78]} />
      {/* Upper reservoir behind the dam, level from storage ÷ registry capacity (or the labelled preview) */}
      <LevelGroup y={upperY}>
        <Water size={[44, 16]} position={[0, 0, -11]} color={C.waterDeep} amp={0.06} />
        <Tag position={[-2, 2.6, -10]} anchor={[-2, 0.1, -10]} title={lvl === 'live' && !preview.spill ? 'Upper reservoir level' : `Preview · ${lvl === 'high' || (lvl === 'live' && preview.spill) ? 'high water (full supply)' : 'low water (drawdown)'} · visual only`}
          value={`${previewing ? 'engine: ' : ''}${s.upper_level_m.toFixed(2)} m · ${(s.upper_fill * 100).toFixed(1)} %`} tone={previewing ? 'alarm' : 'default'} />
      </LevelGroup>
      <Dam spill={upperSpill} />
      <LowerDam spill={lowerSpill} />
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
      <FlowParticles path={[[14.2, 8.2, -4.4], [14.2, 7.8, -2.9], [14.2, 4.4, 1.6], [14.2, 1.4, 6], [14.2, 0.55, 9], [14.2, 0.45, 14.5]]} level={upperSpill * 0.85} color="#dbeafe" count={34} size={0.16} />
      {/* Powerhouse: slab, portal-frame hall with crane, cut-away front */}
      <mesh position={[0, 0.1, 9]} receiveShadow><boxGeometry args={[17, 0.2, 8]} /><meshStandardMaterial map={concreteMap([4, 2])} color="#ffffff" roughness={0.9} /></mesh>
      <Pickable code="HG001-P2-HPS001" size={[16, 7, 7.4]} position={[0, 0, 9]}>
        <Hall size={[16, 7, 7.4]} />
      </Pickable>
      <Unit x={-3.8} unit={s.units[0]} spiral={spiral} />
      <Unit x={3.8} unit={s.units[1]} spiral={spiral} />
      {/* Tailrace channel walls and lower reservoir */}
      {[-9, 9].map(xx => <mesh key={xx} position={[xx, 0.6, 16]} castShadow><boxGeometry args={[0.5, 1.4, 6]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>)}
      <LevelGroup y={lowerY}>
        <Water size={[44, 9]} position={[0, 0, 18]} amp={0.04} />
        <Tag position={[-12, 2.6, 18]} anchor={[-12, 0.1, 18]} title="Lower reservoir level" value={`${s.lower_level_m.toFixed(2)} m · gross head ${s.gross_head_m.toFixed(1)} m`} />
      </LevelGroup>
    </group>
  );
}
