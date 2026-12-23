import { useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { HfFields } from './data.ts';
import { colour } from './plots.tsx';

/**
 * Runner geometry from the CFD grid: every blade is the solved passage's blade surface (suction side, j = 0 of the periodic
 * single-passage solution, replicated Z times for display), coloured by static pressure. Crown and band are lathed
 * from the meridional hub/shroud curves. Thickness, seals, casing and guide vanes are not modelled (see geometry manifest).
 */
export function Runner3D({ surface, range }: { surface: HfFields['surface']; range: [number, number] }) {
  const blade = useMemo(() => {
    const P = surface.blade_points, V = surface.blade_p_pa;
    const ni = P.length, nk = P[0].length;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const cell = (i: number, k: number) => V[Math.min(V.length - 1, Math.max(0, i))][Math.min(V[0].length - 1, Math.max(0, k))];
    for (let i = 0; i < ni; i++) for (let k = 0; k < nk; k++) {
      pos.push(...P[i][k]);
      const v = (cell(i - 1, k - 1) + cell(i, k - 1) + cell(i - 1, k) + cell(i, k)) / 4;
      const c = colour((v - range[0]) / (range[1] - range[0] || 1), 'seq');
      col.push(c[0] / 255, c[1] / 255, c[2] / 255);
    }
    for (let i = 0; i < ni - 1; i++) for (let k = 0; k < nk - 1; k++) {
      const a = i * nk + k, b = (i + 1) * nk + k;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }, [surface, range]);
  const lathe = (rz: number[][]) => new THREE.LatheGeometry(rz.map(([r, z]) => new THREE.Vector2(r, z)), 96);
  const crown = useMemo(() => lathe(surface.crown_rz), [surface]);
  const band = useMemo(() => lathe(surface.band_rz), [surface]);
  const Z = surface.blades;
  return (
    <Canvas frameloop="demand" camera={{ position: [2.4, 1.2, 2.4], fov: 40 }} dpr={[1, 2]} className="!h-[380px] rounded-md bg-[#0b1220]">
      <ambientLight intensity={0.6} />
      <directionalLight position={[3, 4, 2]} intensity={1.2} />
      <group rotation={[-Math.PI / 2, 0, 0]}>
        {Array.from({ length: Z }, (_, n) => (
          <mesh key={n} geometry={blade} rotation={[0, 0, (2 * Math.PI * n) / Z]}>
            <meshStandardMaterial vertexColors side={THREE.DoubleSide} roughness={0.55} metalness={0.2} />
          </mesh>
        ))}
      </group>
      <mesh geometry={crown}><meshStandardMaterial color="#64748b" side={THREE.DoubleSide} transparent opacity={0.35} /></mesh>
      <mesh geometry={band}><meshStandardMaterial color="#94a3b8" side={THREE.DoubleSide} transparent opacity={0.18} /></mesh>
      <OrbitControls enableDamping={false} makeDefault />
    </Canvas>
  );
}
