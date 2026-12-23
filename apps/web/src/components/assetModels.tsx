/**
 * Detailed illustrative 3D models for the Asset Explorer viewer, one per registry asset type (sub-typed by asset code).
 * Each model fits roughly a 4 × 4 footprint and 4 units of height at scale 1, origin on the ground. Shapes are
 * representative (not engineering dimensions); motion and glow follow the selected engine step only.
 */
import { useMemo, useRef, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Step } from '../lib/types.ts';
import { C, concreteMap, corrugatedMap, moduleMap, Water } from './twins/primitives.tsx';

type V3 = [number, number, number];
const steel = { color: C.steel, metalness: 0.75, roughness: 0.32 };
const dark = { color: C.darkSteel, metalness: 0.7, roughness: 0.38 };
const paint = (color: string, rough = 0.45) => ({ color, metalness: 0.35, roughness: rough });

function Box({ s, p = [0, 0, 0], m, r }: { s: V3; p?: V3; m: THREE.MeshStandardMaterialParameters; r?: V3 }) {
  return <mesh position={p} rotation={r} castShadow receiveShadow><boxGeometry args={s} /><meshStandardMaterial {...m} /></mesh>;
}
function Cyl({ r, h, p = [0, 0, 0], m, rot, seg = 24, r2 }: { r: number; h: number; p?: V3; m: THREE.MeshStandardMaterialParameters; rot?: V3; seg?: number; r2?: number }) {
  return <mesh position={p} rotation={rot} castShadow receiveShadow><cylinderGeometry args={[r, r2 ?? r, h, seg]} /><meshStandardMaterial {...m} /></mesh>;
}
function Spin({ on, axis = 'y', speed = 5, children }: { on: boolean; axis?: 'x' | 'y' | 'z'; speed?: number; children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useFrame((_, dt) => { if (g.current && on) g.current.rotation[axis] += dt * speed; });
  return <group ref={g}>{children}</group>;
}
const concrete = (rep: [number, number] = [1, 1]) => ({ map: concreteMap(rep), color: '#ffffff', roughness: 0.92 });

// ---------------------------------------------------------------- water bodies and civil works
function Reservoir() {
  return (
    <group>
      {/* Earth embankment ring with stone pitching, inner water body */}
      <mesh position={[0, 0.35, 0]} receiveShadow castShadow><cylinderGeometry args={[2.2, 2.6, 0.7, 48, 1, true]} /><meshStandardMaterial color="#5b5a4f" roughness={1} side={THREE.DoubleSide} /></mesh>
      <mesh position={[0, 0.7, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[2.05, 2.25, 48]} /><meshStandardMaterial color="#8a877a" roughness={1} /></mesh>
      <Water size={[4, 4]} position={[0, 0.55, 0]} amp={0.02} />
      <mesh position={[0, 0.56, 0]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[2.06, 48]} /><meshStandardMaterial color={C.waterDeep} transparent opacity={0.55} /></mesh>
      {/* Level gauge staff and intake tower stub */}
      <Cyl r={0.05} h={1.4} p={[1.6, 0.7, 0.9]} m={paint('#f8fafc')} seg={8} />
      {[0, 1, 2, 3, 4].map(i => <Box key={i} s={[0.12, 0.03, 0.02]} p={[1.66, 0.25 + i * 0.25, 0.9]} m={paint(i % 2 ? '#ef4444' : '#f8fafc')} />)}
      <Cyl r={0.35} h={1.6} p={[-1.2, 0.8, -0.8]} m={concrete()} seg={20} />
      <Box s={[0.9, 0.08, 0.25]} p={[-1.75, 1.55, -1.05]} m={dark} r={[0, 0.6, 0]} />
    </group>
  );
}

function Catchment() {
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(4.4, 4.4, 40, 40);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const col: number[] = [];
    const lo = new THREE.Color('#2f4a2a'), hi = new THREE.Color('#8b7d5a');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const ridge = 0.9 * Math.exp(-((x + 1.2) ** 2) / 1.6) + 0.7 * Math.exp(-((z - 1.3) ** 2) / 1.2) + 0.25 * Math.sin(x * 2.1) * Math.cos(z * 1.7);
      const valley = Math.exp(-((x - z * 0.3 - 0.4) ** 2) / 0.12) * 0.45;
      const y = Math.max(0, ridge - valley) * 0.9;
      pos.setY(i, y);
      const c = lo.clone().lerp(hi, Math.min(1, y / 1.1));
      col.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  }, []);
  const stream = useMemo(() => new THREE.CatmullRomCurve3([-2, -1, 0, 1, 2].map(z => new THREE.Vector3(z * 0.3 + 0.4 + 0.15 * Math.sin(z * 2), 0.05, z))), []);
  return (
    <group>
      <mesh geometry={geo} receiveShadow castShadow><meshStandardMaterial vertexColors roughness={1} flatShading /></mesh>
      <mesh><tubeGeometry args={[stream, 40, 0.06, 6, false]} /><meshStandardMaterial color={C.flow} emissive={C.flow} emissiveIntensity={0.35} /></mesh>
      {/* Rain gauge */}
      <Cyl r={0.06} h={0.5} p={[-1.6, 0.75, -1.4]} m={paint('#e5e7eb')} seg={10} />
    </group>
  );
}

function Dam() {
  return (
    <group>
      {/* Curved gravity dam: stepped downstream face, crest road with parapets */}
      {[0, 1, 2, 3].map(i => (
        <mesh key={i} position={[0, 0.4 + i * 0.75, -0.6 + i * 0.25]} castShadow receiveShadow>
          <cylinderGeometry args={[4.2, 4.2, 0.75, 48, 1, false, Math.PI - 0.55, 1.1]} /><meshStandardMaterial {...concrete([4, 1])} side={THREE.DoubleSide} />
        </mesh>
      ))}
      <Box s={[3.9, 0.2, 0.8]} p={[0, 3.25, 0.25]} m={concrete([4, 1])} />
      <Box s={[3.9, 0.25, 0.06]} p={[0, 3.45, 0.62]} m={paint('#d4d4d8')} />
      <Box s={[3.9, 0.25, 0.06]} p={[0, 3.45, -0.12]} m={paint('#d4d4d8')} />
      <Water size={[4.2, 2.2]} position={[0, 2.9, -1.5]} amp={0.02} />
      {/* Bottom outlet with jet */}
      <Cyl r={0.18} h={0.6} p={[0.8, 0.35, 1.0]} m={dark} rot={[Math.PI / 2, 0, 0]} seg={14} />
    </group>
  );
}

function Spillway() {
  return (
    <group>
      {/* Ogee crest with three radial gates, chute and stilling basin */}
      <Box s={[3, 1.6, 1]} p={[0, 0.8, -1.4]} m={concrete([3, 1])} />
      {[-1, 0, 1].map(i => (
        <group key={i} position={[i * 0.95, 1.65, -1.1]}>
          <mesh rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.75, 0.75, 0.8, 18, 1, true, -0.4, 0.8]} /><meshStandardMaterial {...paint('#1e6fb3')} side={THREE.DoubleSide} /></mesh>
          <Box s={[0.12, 0.9, 0.6]} p={[0.46, 0.15, -0.1]} m={concrete()} />
        </group>
      ))}
      <Box s={[3, 0.25, 0.6]} p={[0, 2.55, -1.45]} m={concrete([3, 1])} />
      <mesh position={[0, 0.65, 0.3]} rotation={[0.55, 0, 0]} receiveShadow><boxGeometry args={[2.8, 0.12, 2.6]} /><meshStandardMaterial {...concrete([3, 2])} /></mesh>
      <Box s={[0.15, 0.7, 2.6]} p={[-1.45, 0.85, 0.3]} m={concrete()} r={[0.55, 0, 0]} />
      <Box s={[0.15, 0.7, 2.6]} p={[1.45, 0.85, 0.3]} m={concrete()} r={[0.55, 0, 0]} />
      <Box s={[3, 0.2, 1.1]} p={[0, 0.1, 1.9]} m={concrete([3, 1])} />
      {[-0.9, -0.3, 0.3, 0.9].map(x => <Box key={x} s={[0.25, 0.25, 0.25]} p={[x, 0.3, 1.8]} m={concrete()} />)}
    </group>
  );
}

function Intake() {
  return (
    <group>
      <Water size={[4, 2]} position={[0, 0.45, -1]} amp={0.02} />
      <Cyl r={0.7} h={3.2} p={[0, 1.6, -0.9]} m={concrete([2, 2])} seg={24} />
      {/* Trash rack bars round the tower foot */}
      {Array.from({ length: 16 }, (_, i) => { const a = (i / 16) * Math.PI * 2; return <Box key={i} s={[0.04, 0.9, 0.04]} p={[Math.cos(a) * 0.74, 0.55, -0.9 + Math.sin(a) * 0.74]} m={dark} />; })}
      <Box s={[1.6, 0.6, 1.6]} p={[0, 3.5, -0.9]} m={paint('#cbd5e1', 0.6)} />
      <Box s={[1.8, 0.1, 1.8]} p={[0, 3.85, -0.9]} m={paint('#475569')} />
      {/* Access bridge to the bank and gate hoist */}
      <Box s={[0.5, 0.12, 2.2]} p={[0, 3.25, 0.9]} m={concrete()} />
      {[0.4, 1.4].map(z => <Box key={z} s={[0.12, 3.2, 0.12]} p={[0, 1.6, z]} m={concrete()} />)}
      <Box s={[0.3, 0.5, 0.3]} p={[0.45, 4.1, -0.9]} m={paint(C.safety)} />
      <Cyl r={0.4} h={1.2} p={[0, 0.25, 1.4]} m={steel} rot={[Math.PI / 2, 0, 0]} seg={16} />
    </group>
  );
}

function Outlet() {
  return (
    <group>
      <Box s={[2.2, 1.4, 1.4]} p={[0, 0.7, -1]} m={concrete([2, 1])} />
      <Cyl r={0.3} h={1.6} p={[0, 0.5, 0.2]} m={steel} rot={[Math.PI / 2, 0, 0]} seg={18} />
      {/* Howell-Bunger style cone valve and discharge apron */}
      <Cyl r={0.42} h={0.5} p={[0, 0.5, 1.15]} m={paint('#1e6fb3')} rot={[Math.PI / 2, 0, 0]} r2={0.3} seg={18} />
      <Box s={[2.2, 0.1, 1.6]} p={[0, 0.05, 1.8]} m={concrete([2, 1])} />
      <Water size={[1.8, 1.4]} position={[0, 0.12, 1.9]} amp={0.04} />
      <Box s={[0.6, 0.5, 0.5]} p={[0.75, 1.65, -1]} m={paint('#e2e8f0')} />
    </group>
  );
}

function PipeSection({ code }: { code: string }) {
  const penstock = /PST/.test(code);
  const curve = useMemo(() => new THREE.CatmullRomCurve3(penstock
    ? [new THREE.Vector3(-2.2, 2.6, 0), new THREE.Vector3(-0.5, 1.5, 0), new THREE.Vector3(1.2, 0.6, 0), new THREE.Vector3(2.2, 0.5, 0)]
    : [new THREE.Vector3(-2.2, 0.55, 0), new THREE.Vector3(0, 0.6, 0), new THREE.Vector3(2.2, 0.55, 0)]), [penstock]);
  const geo = useMemo(() => new THREE.TubeGeometry(curve, 48, 0.32, 20, false), [curve]);
  const rings = useMemo(() => [0.1, 0.3, 0.5, 0.7, 0.9].map(u => ({ p: curve.getPointAt(u), t: curve.getTangentAt(u) })), [curve]);
  return (
    <group>
      <mesh geometry={geo} castShadow><meshStandardMaterial {...(penstock ? paint('#3f4f63', 0.35) : steel)} /></mesh>
      {rings.map(({ p, t }, i) => (
        <group key={i} position={p} quaternion={new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), t)}>
          <mesh castShadow><cylinderGeometry args={[0.4, 0.4, 0.1, 24]} /><meshStandardMaterial {...dark} /></mesh>
        </group>
      ))}
      {/* Saddles / anchor blocks */}
      {rings.map(({ p }, i) => <Box key={`s${i}`} s={[0.5, Math.max(0.1, p.y - 0.25), 0.8]} p={[p.x, Math.max(0.05, p.y - 0.25) / 2, 0]} m={concrete()} />)}
      {penstock && <Box s={[0.9, 0.9, 1.1]} p={[-0.5, 0.45, 0]} m={concrete()} />}
    </group>
  );
}

// ---------------------------------------------------------------- machines
function Turbine({ running }: { running: boolean }) {
  return (
    <group>
      <Box s={[3.6, 0.3, 3.6]} p={[0, 0.15, 0]} m={concrete([2, 2])} />
      {/* Spiral case (spiral torus of decreasing section), stay ring, head cover, shaft */}
      {Array.from({ length: 10 }, (_, i) => {
        const a0 = (i / 10) * Math.PI * 1.8, r = 0.48 - i * 0.025;
        return <mesh key={i} position={[0, 1.1, 0]} rotation={[Math.PI / 2, 0, a0]} castShadow>
          <torusGeometry args={[1.25, r, 14, 10, Math.PI * 0.2]} /><meshStandardMaterial {...paint('#2f5f93', 0.35)} metalness={0.55} /></mesh>;
      })}
      <Cyl r={0.45} h={1.6} p={[1.25 + 0.8, 1.1, -0.2]} m={paint('#2f5f93', 0.35)} rot={[0, 0, Math.PI / 2]} seg={20} />
      <Cyl r={0.8} h={0.35} p={[0, 1.1, 0]} m={dark} seg={32} />
      {/* Cutaway: runner with Francis blades, visible through the open crown */}
      <group position={[0, 1.15, 0]}>
        <Spin on={running} speed={6}>
          {Array.from({ length: 13 }, (_, i) => <mesh key={i} rotation={[0, (i / 13) * Math.PI * 2, 0.5]} position={[0, 0, 0]}><boxGeometry args={[0.04, 0.42, 0.55]} /><meshStandardMaterial color={C.copper} metalness={0.85} roughness={0.25} /></mesh>)}
          <Cyl r={0.18} h={0.5} m={paint('#b8bfc8')} seg={16} />
        </Spin>
      </group>
      <Cyl r={0.62} h={0.12} p={[0, 1.42, 0]} m={steel} seg={32} />
      <Cyl r={0.12} h={1.4} p={[0, 2.15, 0]} m={steel} seg={12} />
      {/* Draft tube cone below */}
      <Cyl r={0.55} h={0.8} p={[0, 0.55, 0]} m={paint('#475569')} r2={0.75} seg={24} />
      {/* Wicket gate servomotors */}
      {[-1, 1].map(s => <Cyl key={s} r={0.1} h={0.9} p={[s * 0.85, 1.55, 0.6]} m={paint(C.safety)} rot={[0, 0, Math.PI / 2]} seg={10} />)}
      <mesh position={[0, 2.95, 0]}><sphereGeometry args={[0.09, 12, 12]} /><meshBasicMaterial color={running ? C.ok : C.off} /></mesh>
    </group>
  );
}

function Generator({ running }: { running: boolean }) {
  return (
    <group>
      <Box s={[3.4, 0.3, 3.4]} p={[0, 0.15, 0]} m={concrete([2, 2])} />
      {/* Stator frame with cooling fins, upper bracket arms, exciter on top */}
      <Cyl r={1.35} h={1.3} p={[0, 0.95, 0]} m={paint('#4b5563', 0.4)} seg={40} />
      {Array.from({ length: 24 }, (_, i) => { const a = (i / 24) * Math.PI * 2; return <Box key={i} s={[0.08, 1.2, 0.3]} p={[Math.cos(a) * 1.4, 0.95, Math.sin(a) * 1.4]} r={[0, -a, 0]} m={dark} />; })}
      <Cyl r={1.1} h={0.18} p={[0, 1.7, 0]} m={steel} seg={40} />
      {Array.from({ length: 6 }, (_, i) => <Box key={i} s={[1.3, 0.14, 0.16]} p={[Math.cos((i / 6) * Math.PI * 2) * 0.7, 1.86, Math.sin((i / 6) * Math.PI * 2) * 0.7]} r={[0, -(i / 6) * Math.PI * 2, 0]} m={paint(C.safety)} />)}
      <Spin on={running} speed={5}>
        <Cyl r={0.45} h={0.6} p={[0, 2.25, 0]} m={paint('#6b7280')} seg={24} />
        <Box s={[0.1, 0.5, 0.92]} p={[0, 2.25, 0]} m={dark} />
      </Spin>
      {/* Terminal box and busduct leaving the pit */}
      <Box s={[0.7, 0.7, 0.5]} p={[1.65, 0.75, 0.8]} m={paint('#94a3b8')} />
      <Box s={[1.2, 0.3, 0.3]} p={[2.1, 1.05, 0.8]} m={paint('#a78bfa')} />
      <mesh position={[0, 2.7, 0]}><sphereGeometry args={[0.09, 12, 12]} /><meshBasicMaterial color={running ? C.ok : C.off} /></mesh>
    </group>
  );
}

function PumpSet({ running }: { running: boolean }) {
  return (
    <group>
      <Box s={[4, 0.3, 1.6]} p={[0, 0.15, 0]} m={concrete([2, 1])} />
      <Box s={[3.8, 0.08, 1.3]} p={[0, 0.34, 0]} m={dark} />
      {/* Volute casing, suction and discharge nozzles */}
      <mesh position={[-1.1, 1.05, 0]} rotation={[0, Math.PI / 2, 0]} castShadow><torusGeometry args={[0.5, 0.25, 14, 32, Math.PI * 1.8]} /><meshStandardMaterial {...paint('#2f5f93', 0.35)} /></mesh>
      <Cyl r={0.5} h={0.45} p={[-1.1, 1.05, 0]} m={paint('#2f5f93', 0.35)} rot={[0, 0, Math.PI / 2]} seg={24} />
      <Cyl r={0.28} h={0.9} p={[-1.85, 1.05, 0]} m={steel} rot={[0, 0, Math.PI / 2]} seg={16} />
      <Cyl r={0.22} h={1.1} p={[-1.1, 1.95, 0]} m={steel} seg={16} />
      <Cyl r={0.3} h={0.18} p={[-1.1, 2.15, 0]} m={paint('#ef4444')} seg={18} />
      {/* Coupling guard and ribbed motor with fan cowl */}
      <Cyl r={0.25} h={0.5} p={[-0.45, 1.05, 0]} m={paint(C.safety)} rot={[0, 0, Math.PI / 2]} seg={16} />
      <Cyl r={0.55} h={1.7} p={[0.75, 1.05, 0]} m={paint(C.motor)} rot={[0, 0, Math.PI / 2]} seg={28} />
      {Array.from({ length: 14 }, (_, i) => { const a = (i / 14) * Math.PI * 2; return <Box key={i} s={[1.5, 0.04, 0.08]} p={[0.75, 1.05 + Math.sin(a) * 0.57, Math.cos(a) * 0.57]} r={[a, 0, 0]} m={dark} />; })}
      <group position={[1.75, 1.05, 0]}><Spin on={running} axis="x" speed={10}>
        <Cyl r={0.52} h={0.3} m={dark} rot={[0, 0, Math.PI / 2]} seg={24} />
        {[0, 1, 2].map(i => <Box key={i} s={[0.32, 0.9, 0.06]} r={[(i / 3) * Math.PI, 0, 0]} m={paint('#9ca3af')} />)}
      </Spin></group>
      <Box s={[0.45, 0.3, 0.4]} p={[0.6, 1.75, 0]} m={paint(C.motor)} />
      <mesh position={[0.6, 2.05, 0]}><sphereGeometry args={[0.08, 12, 12]} /><meshBasicMaterial color={running ? C.pump : C.off} /></mesh>
    </group>
  );
}

// ---------------------------------------------------------------- buildings and plants
function Building({ w, d, h, roof = '#475569', wall = '#cbd5e1', doors = 2 }: { w: number; d: number; h: number; roof?: string; wall?: string; doors?: number }) {
  return (
    <group>
      <mesh position={[0, h / 2, 0]} castShadow receiveShadow><boxGeometry args={[w, h, d]} /><meshStandardMaterial map={corrugatedMap([w * 2, h])} color={wall} metalness={0.3} roughness={0.55} /></mesh>
      <mesh position={[0, h + 0.18, 0]} rotation={[0, 0, 0]} castShadow><boxGeometry args={[w + 0.15, 0.08, d + 0.15]} /><meshStandardMaterial color={roof} metalness={0.4} roughness={0.5} /></mesh>
      {Array.from({ length: doors }, (_, i) => <Box key={i} s={[0.7, 1, 0.04]} p={[-w / 2 + (i + 1) * (w / (doors + 1)), 0.5, d / 2 + 0.02]} m={paint('#64748b')} />)}
      {Array.from({ length: Math.floor(w / 0.6) }, (_, i) => <Box key={`w${i}`} s={[0.35, 0.22, 0.03]} p={[-w / 2 + 0.4 + i * 0.6, h - 0.35, d / 2 + 0.02]} m={{ color: '#9cc3e0', emissive: '#38bdf8', emissiveIntensity: 0.15, metalness: 0.2, roughness: 0.1 }} />)}
      {[-w / 3, 0, w / 3].map(x => <Cyl key={x} r={0.12} h={0.25} p={[x, h + 0.35, 0]} m={dark} seg={10} />)}
    </group>
  );
}

function Powerhouse({ running }: { running: boolean }) {
  return (
    <group>
      <Box s={[4.2, 0.25, 3.4]} p={[0, 0.12, 0]} m={concrete([3, 2])} />
      <group position={[0, 0.25, -0.3]}><Building w={3.6} d={2.4} h={2.3} doors={2} /></group>
      {/* Tailrace channel and penstock entries at the back */}
      <Water size={[3.6, 0.8]} position={[0, 0.2, 1.35]} amp={0.05} />
      {[-0.9, 0.9].map(x => <Cyl key={x} r={0.22} h={1.4} p={[x, 0.9, -1.9]} m={paint('#3f4f63')} rot={[Math.PI / 2.5, 0, 0]} seg={14} />)}
      {/* Step-up transformer bay beside the hall */}
      <group position={[1.6, 0.25, 1.35]} scale={0.35}><Transformer /></group>
      <mesh position={[-1.6, 2.9, 0.95]}><sphereGeometry args={[0.08, 12, 12]} /><meshBasicMaterial color={running ? C.ok : C.off} /></mesh>
    </group>
  );
}

function PumpHouse({ running }: { running: boolean }) {
  return (
    <group>
      <Box s={[4, 0.25, 3.4]} p={[0, 0.12, 0]} m={concrete([3, 2])} />
      <group position={[0, 0.25, 0]}><Building w={3.4} d={2.4} h={2} doors={1} wall="#d6d3cc" /></group>
      {/* Suction sump in front, discharge header leaving the side */}
      <Box s={[3.4, 0.2, 0.7]} p={[0, 0.1, 1.55]} m={concrete()} />
      <Water size={[3.2, 0.55]} position={[0, 0.18, 1.55]} amp={0.03} />
      <Cyl r={0.25} h={1.4} p={[2.3, 1.2, 0]} m={steel} rot={[0, 0, Math.PI / 2]} seg={16} />
      <mesh position={[-1.4, 2.6, 1.22]}><sphereGeometry args={[0.08, 12, 12]} /><meshBasicMaterial color={running ? C.pump : C.off} /></mesh>
    </group>
  );
}

function Transformer() {
  return (
    <group>
      <Box s={[2.6, 0.25, 2]} p={[0, 0.12, 0]} m={concrete([2, 1])} />
      <Box s={[1.6, 1.5, 1.1]} p={[0, 1.0, 0]} m={paint('#7a8a7a', 0.5)} />
      {/* Radiator banks */}
      {[-1, 1].map(s => Array.from({ length: 7 }, (_, i) => <Box key={`${s}${i}`} s={[0.04, 1.2, 0.5]} p={[s * 1.0 + s * i * 0.07, 0.95, 0]} m={paint('#6b7a6b')} />))}
      {/* Conservator, bushings with porcelain sheds */}
      <Cyl r={0.2} h={1.2} p={[0, 2.05, -0.35]} m={paint('#7a8a7a')} rot={[0, 0, Math.PI / 2]} seg={16} />
      {[-0.5, 0, 0.5].map(x => (
        <group key={x} position={[x, 1.75, 0.25]}>
          {Array.from({ length: 5 }, (_, i) => <Cyl key={i} r={0.1} h={0.06} p={[0, i * 0.12, 0]} m={{ color: C.porcelain, roughness: 0.3, metalness: 0.1 }} seg={12} />)}
          <Cyl r={0.04} h={0.7} p={[0, 0.3, 0]} m={steel} seg={8} />
        </group>
      ))}
      {[-0.4, 0.4].map(x => <Box key={x} s={[0.15, 0.45, 0.15]} p={[x, 1.95, 0.6]} m={{ color: C.porcelain, roughness: 0.3 }} />)}
      <Box s={[0.4, 0.5, 0.25]} p={[0.55, 0.55, 0.65]} m={paint('#94a3b8')} />
    </group>
  );
}

function Insulator({ p, h = 0.6 }: { p: V3; h?: number }) {
  return <group position={p}>{Array.from({ length: 6 }, (_, i) => <Cyl key={i} r={0.09} h={0.05} p={[0, i * (h / 6), 0]} m={{ color: C.porcelain, roughness: 0.3 }} seg={12} />)}</group>;
}

function Busbar() {
  return (
    <group>
      <Box s={[4, 0.1, 2.4]} p={[0, 0.05, 0]} m={{ color: '#4b5057', roughness: 1 }} />
      {[-1.6, 0, 1.6].map(x => (
        <group key={x}>
          <Box s={[0.12, 2.4, 0.12]} p={[x, 1.2, -0.8]} m={paint('#9ca3af')} />
          <Box s={[0.12, 2.4, 0.12]} p={[x, 1.2, 0.8]} m={paint('#9ca3af')} />
          <Box s={[0.1, 0.1, 1.8]} p={[x, 2.4, 0]} m={paint('#9ca3af')} />
          {[-0.5, 0, 0.5].map(z => <Insulator key={z} p={[x, 2.05, z]} h={0.35} />)}
        </group>
      ))}
      {[-0.5, 0, 0.5].map(z => <Cyl key={z} r={0.04} h={3.4} p={[0, 2.05, z]} m={{ color: C.copper, metalness: 0.9, roughness: 0.25 }} rot={[0, 0, Math.PI / 2]} seg={8} />)}
    </group>
  );
}

function FeederBay() {
  return (
    <group>
      <Box s={[3.6, 0.1, 1.8]} p={[0, 0.05, 0]} m={{ color: '#4b5057', roughness: 1 }} />
      {/* Circuit breaker, disconnectors, CTs on supports, outgoing line pole */}
      {[-1.3, -0.4, 0.5].map((x, k) => (
        <group key={x} position={[x, 0, 0]}>
          {[-0.4, 0, 0.4].map(z => (
            <group key={z}>
              <Box s={[0.1, 1.2, 0.1]} p={[0, 0.6, z]} m={paint('#9ca3af')} />
              {k === 0 ? <Cyl r={0.12} h={0.7} p={[0, 1.55, z]} m={paint('#94a3b8')} seg={12} /> : <Insulator p={[0, 1.2, z]} h={0.45} />}
            </group>
          ))}
        </group>
      ))}
      <Cyl r={0.12} h={3.2} p={[1.4, 1.6, 0]} m={concrete()} seg={10} />
      <Box s={[0.1, 0.1, 1.2]} p={[1.4, 3.05, 0]} m={dark} />
      {[-0.5, 0, 0.5].map(z => <Insulator key={z} p={[1.4, 2.75, z]} h={0.3} />)}
    </group>
  );
}

function SubstationYard() {
  return (
    <group>
      <Box s={[4.4, 0.08, 3.6]} p={[0, 0.04, 0]} m={{ color: '#55595f', roughness: 1 }} />
      <group position={[-1, 0, -0.6]} scale={0.6}><Transformer /></group>
      <group position={[1, 0, -0.6]} scale={0.6}><Transformer /></group>
      <group position={[0, 0, 1]} scale={[0.9, 0.7, 0.5]}><Busbar /></group>
      {/* Perimeter fence and control building */}
      {[-2.15, 2.15].map(x => <Box key={x} s={[0.03, 0.6, 3.5]} p={[x, 0.3, 0]} m={{ color: '#9ca3af', transparent: true, opacity: 0.5 }} />)}
      <group position={[1.6, 0, 1.4]} scale={0.3}><Building w={3} d={2} h={2} doors={1} /></group>
    </group>
  );
}

function LatticeTower() {
  return (
    <group>
      {[[-0.6, -0.6], [0.6, -0.6], [0.6, 0.6], [-0.6, 0.6]].map(([x, z], i) => (
        <mesh key={i} position={[x * 0.55, 2, z * 0.55]} rotation={[z * 0.14, 0, -x * 0.14]} castShadow><boxGeometry args={[0.07, 4, 0.07]} /><meshStandardMaterial color="#9ca3af" metalness={0.6} /></mesh>
      ))}
      {[0.6, 1.5, 2.4, 3.3].map(y => <Box key={y} s={[1 - y * 0.12, 0.05, 1 - y * 0.12]} p={[0, y, 0]} m={{ color: '#9ca3af', wireframe: true }} />)}
      {[3.2, 3.8].map((y, k) => <Box key={y} s={[k ? 1.6 : 2.4, 0.08, 0.1]} p={[0, y, 0]} m={paint('#9ca3af')} />)}
      {[-1.1, 0, 1.1].map(x => <Insulator key={x} p={[x, 2.75, 0]} h={0.4} />)}
      <Box s={[0.9, 0.6, 0.6]} p={[2, 0.3, 0]} m={paint('#cbd5e1')} />
    </group>
  );
}

function FloatingArray({ on }: { on: boolean }) {
  const tex = moduleMap([1, 1]);
  return (
    <group>
      <Water size={[4.6, 4.6]} position={[0, 0.15, 0]} amp={0.02} />
      {Array.from({ length: 5 }, (_, r) => Array.from({ length: 6 }, (_, c) => (
        <group key={`${r}${c}`} position={[-1.75 + c * 0.7, 0.25, -1.6 + r * 0.8]}>
          <Box s={[0.62, 0.08, 0.66]} m={{ color: C.hdpe, roughness: 0.7 }} />
          <mesh position={[0, 0.16, 0]} rotation={[-0.2, 0, 0]} castShadow><boxGeometry args={[0.56, 0.03, 0.5]} /><meshStandardMaterial map={tex} color="#ffffff" metalness={0.4} roughness={0.25} emissive="#1e3a8a" emissiveIntensity={on ? 0.25 : 0} /></mesh>
        </group>
      )))}
      {/* Anchoring lines */}
      {[[-2.2, -2.2], [2.2, -2.2], [2.2, 2.2], [-2.2, 2.2]].map(([x, z], i) => <Cyl key={i} r={0.02} h={0.9} p={[x * 0.92, 0.2, z * 0.92]} m={dark} rot={[Math.PI / 2.6, Math.atan2(x, z), 0]} seg={6} />)}
    </group>
  );
}

function SolarPlant({ on }: { on: boolean }) {
  return (
    <group>
      <group scale={0.85} position={[0, 0, -0.4]}><FloatingArray on={on} /></group>
      {/* Shore inverter station */}
      <Box s={[1.4, 0.8, 0.7]} p={[1.2, 0.4, 1.9]} m={paint('#e5e7eb')} />
      <Box s={[0.5, 0.6, 0.5]} p={[0.1, 0.3, 1.9]} m={paint('#7a8a7a')} />
    </group>
  );
}

function Tank() {
  return (
    <group>
      <Cyl r={1.5} h={0.2} p={[0, 0.1, 0]} m={concrete()} seg={40} />
      <Cyl r={1.3} h={2.4} p={[0, 1.4, 0]} m={{ map: corrugatedMap([8, 2]), color: '#cfd8e3', metalness: 0.5, roughness: 0.4 }} seg={40} />
      <mesh position={[0, 2.85, 0]} castShadow><coneGeometry args={[1.35, 0.5, 40]} /><meshStandardMaterial {...paint('#94a3b8')} /></mesh>
      {/* Caged ladder, level indicator, outlet valve */}
      <Box s={[0.3, 2.6, 0.05]} p={[1.35, 1.4, 0]} m={{ color: C.safety, wireframe: true }} />
      <Box s={[0.06, 2.0, 0.06]} p={[0.9, 1.3, 1.0]} m={paint('#1e6fb3')} />
      <Cyl r={0.15} h={0.8} p={[0, 0.45, 1.6]} m={steel} rot={[Math.PI / 2, 0, 0]} seg={14} />
      <Cyl r={0.2} h={0.12} p={[0, 0.45, 1.9]} m={paint('#ef4444')} rot={[Math.PI / 2, 0, 0]} seg={14} />
    </group>
  );
}

function TreatmentPlant() {
  return (
    <group>
      <Box s={[4.4, 0.1, 4]} p={[0, 0.05, 0]} m={concrete([3, 3])} />
      {/* Clarifiers with rotating bridge, rectangular filter beds, chemical building */}
      {[[-1.1, -0.9], [1.1, -0.9]].map(([x, z], i) => (
        <group key={i} position={[x, 0, z]}>
          <Cyl r={0.9} h={0.5} p={[0, 0.3, 0]} m={concrete()} seg={36} />
          <mesh position={[0, 0.52, 0]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[0.84, 36]} /><meshStandardMaterial color="#2a7fb8" emissive="#38bdf8" emissiveIntensity={0.12} roughness={0.2} /></mesh>
          <Spin on speed={0.3}><Box s={[1.7, 0.08, 0.12]} p={[0, 0.65, 0]} m={paint('#cbd5e1')} /></Spin>
        </group>
      ))}
      {[-1.2, -0.4, 0.4, 1.2].map(x => (
        <group key={x} position={[x, 0, 0.8]}>
          <Box s={[0.7, 0.45, 0.9]} p={[0, 0.27, 0]} m={concrete()} />
          <mesh position={[0, 0.5, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[0.6, 0.8]} /><meshStandardMaterial color="#3a8fbf" roughness={0.2} /></mesh>
        </group>
      ))}
      <group position={[0, 0.1, 1.75]} scale={0.45}><Building w={4} d={1} h={1.4} doors={2} /></group>
    </group>
  );
}

function Town({ night }: { night: boolean }) {
  const blocks = useMemo(() => Array.from({ length: 14 }, (_, i) => ({ x: ((i * 37) % 9) * 0.45 - 1.8, z: ((i * 53) % 7) * 0.55 - 1.6, h: 0.5 + ((i * 29) % 5) * 0.35 })), []);
  return (
    <group>
      <Box s={[4.4, 0.06, 4]} p={[0, 0.03, 0]} m={{ color: '#3a3d42', roughness: 1 }} />
      {blocks.map((b, i) => <Box key={i} s={[0.36, b.h, 0.42]} p={[b.x, b.h / 2, b.z]} m={{ color: i % 3 ? '#a8a29e' : '#cbd5e1', roughness: 0.8, emissive: '#fde68a', emissiveIntensity: night ? 0.3 : 0 }} />)}
      {/* Elevated water tower */}
      <Cyl r={0.06} h={1.6} p={[1.6, 0.8, 1.4]} m={concrete()} seg={8} />
      <Cyl r={0.35} h={0.45} p={[1.6, 1.8, 1.4]} m={paint('#94a3b8')} seg={20} />
    </group>
  );
}

function Fields() {
  return (
    <group>
      {Array.from({ length: 3 }, (_, r) => Array.from({ length: 3 }, (_, c) => (
        <Box key={`${r}${c}`} s={[1.3, 0.05, 1.3]} p={[-1.4 + c * 1.4, 0.03, -1.4 + r * 1.4]} m={{ color: ['#4d6b2e', '#7a8a3a', '#9b8a4a'][(r + c) % 3], roughness: 1 }} />
      )))}
      {/* Centre-pivot irrigation and canal */}
      <Cyl r={0.06} h={0.5} p={[0, 0.25, 0]} m={steel} seg={8} />
      <Box s={[1.9, 0.05, 0.05]} p={[0.95, 0.5, 0]} m={steel} />
      <Box s={[0.25, 0.08, 4.2]} p={[2.15, 0.04, 0]} m={{ color: C.water, roughness: 0.2 }} />
    </group>
  );
}

function Industrial({ night }: { night: boolean }) {
  return (
    <group>
      <Box s={[4.4, 0.06, 4]} p={[0, 0.03, 0]} m={{ color: '#3a3d42', roughness: 1 }} />
      <group position={[-0.8, 0, -0.6]}><Building w={2.2} d={1.6} h={1.3} doors={2} wall="#b6bcc4" /></group>
      <group position={[1.2, 0, 0.9]}><Building w={1.4} d={1.2} h={1} doors={1} wall="#a8a29e" /></group>
      <Cyl r={0.15} h={2.6} p={[0.6, 1.3, -1.3]} m={paint('#9ca3af')} r2={0.2} seg={14} />
      {[-1.4, -0.9].map(x => <Cyl key={x} r={0.3} h={0.9} p={[x, 0.45, 1.3]} m={paint('#cbd5e1')} seg={16} />)}
      <mesh position={[0.6, 2.7, -1.3]}><sphereGeometry args={[0.06, 8, 8]} /><meshBasicMaterial color={night ? '#ef4444' : '#7f1d1d'} /></mesh>
    </group>
  );
}

function MonitoringMast({ color }: { color: string }) {
  return (
    <group>
      <Box s={[1, 0.1, 1]} p={[0, 0.05, 0]} m={concrete()} />
      <Cyl r={0.05} h={3} p={[0, 1.55, 0]} m={steel} seg={10} />
      {/* Solar panel, logger cabinet, antenna, sensor head with status light */}
      <mesh position={[0.35, 2.3, 0]} rotation={[0, 0, -0.6]}><boxGeometry args={[0.6, 0.03, 0.45]} /><meshStandardMaterial map={moduleMap()} color="#ffffff" metalness={0.4} roughness={0.3} /></mesh>
      <Box s={[0.4, 0.55, 0.25]} p={[0, 1.0, 0.18]} m={paint('#e5e7eb')} />
      <Cyl r={0.015} h={0.9} p={[0, 3.45, 0]} m={dark} seg={6} />
      <Cyl r={0.12} h={0.25} p={[-0.3, 2.8, 0]} m={paint('#f8fafc')} seg={14} rot={[0, 0, Math.PI / 2]} />
      <Box s={[0.4, 0.03, 0.03]} p={[-0.15, 2.8, 0]} m={dark} />
      <mesh position={[0, 3.1, 0]}><sphereGeometry args={[0.07, 12, 12]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.4} /></mesh>
    </group>
  );
}

function Generic({ color }: { color: string }) {
  return <group><Box s={[2, 1.2, 1.4]} p={[0, 0.6, 0]} m={paint('#cbd5e1')} /><Box s={[2.1, 0.1, 1.5]} p={[0, 1.25, 0]} m={{ color, emissive: color, emissiveIntensity: 0.15 }} /></group>;
}

/** Engine-driven state for an asset at the selected step (running flags only; no values are invented). */
export function assetRunning(type: string, code: string, step?: Step) {
  const unit = Number(code.match(/(\d{3})$/)?.[1] ?? 1) - 1;
  if (type === 'turbine' || /GEN\d{3}$/.test(code)) return (step?.hydro_unit_power_w?.[unit] ?? 0) > 0;
  if (type === 'pump') return (step?.pump_unit_flow_m3_s?.[unit] ?? 0) > 0;
  if (/HPS/.test(code)) return (step?.hydro_unit_power_w ?? []).some(v => v > 0);
  if (/RPS/.test(code)) return (step?.pump_unit_flow_m3_s ?? []).some(v => v > 0);
  if (type === 'solar' || /SPP/.test(code)) return (step?.solar_ac_w ?? 0) > 0;
  return false;
}

/** Detailed illustrative model for one registry asset. */
export function AssetModel({ type, code, color, step, isDay }: { type: string; code: string; color: string; step?: Step; isDay: boolean }) {
  const on = assetRunning(type, code, step);
  switch (type) {
    case 'reservoir': return <Reservoir />;
    case 'catchment': return <Catchment />;
    case 'spillway': return <Spillway />;
    case 'pipe': return <PipeSection code={code} />;
    case 'turbine': return <Turbine running={on} />;
    case 'pump': return <PumpSet running={on} />;
    case 'transformer': return <Transformer />;
    case 'bus': return <Busbar />;
    case 'feeder': return <FeederBay />;
    case 'grid': return <LatticeTower />;
    case 'solar': return <FloatingArray on={on} />;
    case 'tank': return <Tank />;
    case 'treatment': return <TreatmentPlant />;
    case 'monitoring_station': return <MonitoringMast color={color} />;
    case 'equipment':
      if (/DAM/.test(code)) return <Dam />;
      if (/INT/.test(code)) return <Intake />;
      if (/OUT/.test(code)) return <Outlet />;
      if (/GEN/.test(code)) return <Generator running={on} />;
      return <Generic color={color} />;
    case 'facility':
      if (/HPS/.test(code)) return <Powerhouse running={on} />;
      if (/RPS/.test(code)) return <PumpHouse running={on} />;
      if (/SUB/.test(code)) return <SubstationYard />;
      if (/SPP/.test(code)) return <SolarPlant on={on} />;
      return <group><Building w={3} d={2} h={1.8} /></group>;
    case 'consumer':
      if (/AZN/.test(code)) return <Fields />;
      if (/IND/.test(code)) return <Industrial night={!isDay} />;
      return <Town night={!isDay} />;
    default: return <Generic color={color} />;
  }
}

// ---------------------------------------------------------------- connections
export const LINK_STYLE: Record<string, { color: string; label: string }> = {
  hydraulic_connects: { color: '#38bdf8', label: 'Hydraulic (pipe / channel)' },
  electrical_connects: { color: '#fde047', label: 'Electrical (cable / line)' },
  mechanical_connects: { color: '#cbd5e1', label: 'Mechanical (shaft)' },
  monitors: { color: '#2dd4bf', label: 'Monitoring (data link)' },
  contains: { color: '#94a3b8', label: 'Contains (part of)' },
};

/** Moving markers along a curve: water parcels, power pulses or data packets (speed is a visual cue only). */
function Movers({ curve, color, count, size, speed, active }: { curve: THREE.Curve<THREE.Vector3>; color: string; count: number; size: number; speed: number; active: boolean }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const tmp = useMemo(() => new THREE.Object3D(), []);
  const t = useRef(0);
  useFrame((_, dt) => {
    if (!mesh.current) return;
    if (active) t.current = (t.current + dt * speed) % 1;
    for (let i = 0; i < count; i++) {
      tmp.position.copy(curve.getPointAt((t.current + i / count) % 1));
      tmp.scale.setScalar(active ? 1 : 0.001);
      tmp.updateMatrix();
      mesh.current.setMatrixAt(i, tmp.matrix);
    }
    mesh.current.instanceMatrix.needsUpdate = true;
  });
  return <instancedMesh ref={mesh} args={[undefined, undefined, count]}><sphereGeometry args={[size, 10, 10]} /><meshBasicMaterial color={color} toneMapped={false} /></instancedMesh>;
}

/**
 * Physical-looking connection from the selected asset (origin) to a neighbour: a steel pipe on saddles, an overhead
 * cable sagging between poles, a shaft, a data link, or a ground marking. `from`/`to` give the flow direction.
 */
export function Link({ to, relation, outgoing, active }: { to: V3; relation: string; outgoing: boolean; active: boolean }) {
  const a = new THREE.Vector3(0, 0, 0), b = new THREE.Vector3(...to);
  const dir = b.clone().sub(a).setY(0).normalize();
  const start = a.clone().add(dir.clone().multiplyScalar(2.8)), end = b.clone().sub(dir.clone().multiplyScalar(1.9));
  const [p0, p1] = outgoing ? [start, end] : [end, start];
  const style = LINK_STYLE[relation] ?? LINK_STYLE.contains;
  const curve = useMemo(() => {
    const mid = p0.clone().lerp(p1, 0.5);
    if (relation === 'hydraulic_connects') return new THREE.CatmullRomCurve3([p0.clone().setY(0.45), mid.clone().setY(0.6), p1.clone().setY(0.45)]);
    if (relation === 'electrical_connects') return new THREE.QuadraticBezierCurve3(p0.clone().setY(2.6), mid.clone().setY(1.8), p1.clone().setY(2.6));
    if (relation === 'mechanical_connects') return new THREE.LineCurve3(p0.clone().setY(1.0), p1.clone().setY(1.0));
    if (relation === 'monitors') return new THREE.QuadraticBezierCurve3(p0.clone().setY(1.8), mid.clone().setY(3.4), p1.clone().setY(2.6));
    return new THREE.LineCurve3(p0.clone().setY(0.04), p1.clone().setY(0.04));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to[0], to[2], relation, outgoing]);
  const tube = useMemo(() => {
    const r = relation === 'hydraulic_connects' ? 0.26 : relation === 'mechanical_connects' ? 0.12 : relation === 'electrical_connects' ? 0.025 : relation === 'monitors' ? 0.015 : 0.03;
    return new THREE.TubeGeometry(curve, 40, r, relation === 'hydraulic_connects' ? 16 : 6, false);
  }, [curve, relation]);
  const saddles = relation === 'hydraulic_connects' ? [0.2, 0.4, 0.6, 0.8].map(u => curve.getPointAt(u)) : [];
  const poles = relation === 'electrical_connects' ? [p0, p1] : [];
  return (
    <group userData={{ keepMaterial: true }}>
      <mesh geometry={tube} castShadow userData={{ keepMaterial: true }}>
        <meshStandardMaterial color={relation === 'hydraulic_connects' ? '#4f7fa8' : relation === 'mechanical_connects' ? '#9ca3af' : style.color}
          metalness={relation === 'hydraulic_connects' || relation === 'mechanical_connects' ? 0.75 : 0.2} roughness={0.35}
          emissive={relation === 'monitors' || relation === 'contains' ? style.color : '#000000'} emissiveIntensity={0.5}
          transparent={relation === 'contains'} opacity={relation === 'contains' ? 0.6 : 1} />
      </mesh>
      {saddles.map((p, i) => <mesh key={i} position={[p.x, (p.y - 0.2) / 2, p.z]} userData={{ keepMaterial: true }}><boxGeometry args={[0.22, Math.max(0.05, p.y - 0.2), 0.42]} /><meshStandardMaterial color="#6b6f74" roughness={0.9} /></mesh>)}
      {poles.map((p, i) => <mesh key={i} position={[p.x, 1.35, p.z]} castShadow userData={{ keepMaterial: true }}><cylinderGeometry args={[0.06, 0.08, 2.7, 8]} /><meshStandardMaterial color="#8b8f95" roughness={0.8} /></mesh>)}
      {relation !== 'contains' && <Movers curve={curve} color={style.color} active={active}
        count={relation === 'hydraulic_connects' ? 7 : relation === 'monitors' ? 3 : 5}
        size={relation === 'hydraulic_connects' ? 0.12 : 0.07} speed={relation === 'electrical_connects' ? 0.6 : relation === 'monitors' ? 0.45 : 0.25} />}
    </group>
  );
}
