import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';

/** Scene-wide context: which asset is selected, which have active detector alarms, and how to pick one. */
export interface TwinCtx { selected?: string; alarms: Set<string>; pick: (code: string) => void; hover: (code?: string) => void; hovered?: string }
export const TwinContext = createContext<TwinCtx>({ alarms: new Set(), pick: () => {}, hover: () => {} });
export const useTwin = () => useContext(TwinContext);

export const C = {
  concrete: '#7b8794', steel: '#9aa7b4', darkSteel: '#46525e', water: '#1c6fb8', waterDeep: '#0f3f6e', ground: '#1a2530',
  panel: '#13284a', accent: '#38bdf8', ok: '#22c55e', warn: '#fbb315', crit: '#ef4444', off: '#6f8296', copper: '#c27c4a', power: '#fde047', pump: '#e76624',
} as const;

export const STATUS_COLOR: Record<string, string> = { running: C.ok, standby: C.off, off: C.off, faulted: C.crit };
export const BAND_COLOR: Record<string, string> = { idle: C.off, normal: C.ok, warning: C.warn, limit: C.crit };

/**
 * Clickable equipment group tied to a registry asset code. Draws a wireframe halo: accent when selected,
 * pulsing red when a detector alarm is active on the asset, faint on hover.
 */
export function Pickable({ code, size, position, children }: { code: string; size: [number, number, number]; position?: [number, number, number]; children: ReactNode }) {
  const t = useTwin();
  const halo = useRef<THREE.LineSegments>(null);
  const alarm = t.alarms.has(code);
  const selected = t.selected === code;
  const hovered = t.hovered === code;
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0] * 1.08, size[1] * 1.08, size[2] * 1.08)), [size]);
  useFrame(({ clock }) => {
    if (!halo.current) return;
    const m = halo.current.material as THREE.LineBasicMaterial;
    m.opacity = alarm ? 0.45 + 0.55 * Math.abs(Math.sin(clock.elapsedTime * 3)) : selected ? 1 : hovered ? 0.6 : 0;
  });
  return (
    <group position={position}
      onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); t.pick(code); }}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); t.hover(code); document.body.style.cursor = 'pointer'; }}
      onPointerOut={() => { t.hover(undefined); document.body.style.cursor = 'default'; }}>
      {children}
      <lineSegments ref={halo} geometry={edges} position={[0, size[1] / 2, 0]}>
        <lineBasicMaterial color={alarm ? C.crit : C.accent} transparent opacity={0} depthTest={false} />
      </lineSegments>
    </group>
  );
}

/** Particles moving along a polyline path; count and speed follow the engine flow fraction (0 = hidden). */
export function FlowParticles({ path, level, color, count = 28, size = 0.18 }: { path: [number, number, number][]; level: number; color: string; count?: number; size?: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const curve = useMemo(() => new THREE.CatmullRomCurve3(path.map(p => new THREE.Vector3(...p)), false, 'catmullrom', 0.05), [path]);
  const tmp = useMemo(() => new THREE.Object3D(), []);
  const offset = useRef(0);
  useFrame((_, dt) => {
    if (!mesh.current) return;
    offset.current = (offset.current + dt * (0.04 + 0.22 * level)) % 1;
    for (let i = 0; i < count; i++) {
      const u = (i / count + offset.current) % 1;
      curve.getPointAt(u, tmp.position);
      tmp.scale.setScalar(level > 0 ? 1 : 0);
      tmp.updateMatrix();
      mesh.current.setMatrixAt(i, tmp.matrix);
    }
    mesh.current.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} visible={level > 0}>
      <sphereGeometry args={[size, 8, 8]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </instancedMesh>
  );
}

/** Rotating machinery: angular speed is proportional to load (visual cue only, not shaft speed). */
export function Spinner({ load, axis = 'y', children }: { load: number; axis?: 'x' | 'y' | 'z'; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => { if (ref.current) ref.current.rotation[axis] += dt * 6 * Math.min(1, load); });
  return <group ref={ref}>{children}</group>;
}

/** Status lamp with optional blinking for faults. */
export function Beacon({ color, position, blink = false }: { color: string; position: [number, number, number]; blink?: boolean }) {
  const ref = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => { if (ref.current) ref.current.opacity = blink ? 0.3 + 0.7 * Math.abs(Math.sin(clock.elapsedTime * 4)) : 1; });
  return (
    <mesh position={position}>
      <sphereGeometry args={[0.22, 16, 16]} />
      <meshBasicMaterial ref={ref} color={color} transparent toneMapped={false} />
    </mesh>
  );
}

/**
 * Scene label rendered to a canvas texture on a sprite (pure three.js: no extra React roots, so canvases
 * can mount and unmount cleanly). Always faces the camera and draws on top.
 */
function labelTexture(title: string, value: string | undefined, tone: 'default' | 'alarm' | 'muted') {
  const scale = 2;
  const pad = 10 * scale, titleSize = 13 * scale, valueSize = 16 * scale, gap = 3 * scale;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const titleFont = `500 ${titleSize}px Inter, Segoe UI, sans-serif`;
  const valueFont = `600 ${valueSize}px Inter, Segoe UI, sans-serif`;
  ctx.font = titleFont;
  let width = ctx.measureText(title).width;
  if (value) { ctx.font = valueFont; width = Math.max(width, ctx.measureText(value).width); }
  canvas.width = Math.ceil(width + pad * 2);
  canvas.height = Math.ceil(pad * 2 + titleSize + (value ? gap + valueSize : 0));
  const bg = tone === 'alarm' ? 'rgba(127,29,29,0.92)' : 'rgba(10,16,24,0.88)';
  const border = tone === 'alarm' ? '#ef4444' : tone === 'muted' ? '#233243' : '#33475c';
  ctx.fillStyle = bg;
  ctx.strokeStyle = border;
  ctx.lineWidth = 2 * scale;
  ctx.beginPath();
  ctx.roundRect(scale, scale, canvas.width - 2 * scale, canvas.height - 2 * scale, 6 * scale);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = titleFont;
  ctx.fillStyle = tone === 'muted' ? '#6f8296' : '#a3b3c3';
  ctx.fillText(title, canvas.width / 2, pad);
  if (value) {
    ctx.font = valueFont;
    ctx.fillStyle = tone === 'muted' ? '#a3b3c3' : '#e6edf3';
    ctx.fillText(value, canvas.width / 2, pad + titleSize + gap);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function Tag({ position, title, value, tone = 'default' }: { position: [number, number, number]; title: string; value?: string; tone?: 'default' | 'alarm' | 'muted' }) {
  const texture = useMemo(() => labelTexture(title, value, tone), [title, value, tone]);
  useEffect(() => () => texture.dispose(), [texture]);
  const image = texture.image as HTMLCanvasElement;
  // Constant on-screen size (sizeAttenuation off): height in view units at distance 1 (fov 38° ≈ 0.69 of the view).
  const height = value ? 0.056 : 0.034;
  return (
    <sprite position={position} scale={[height * (image.width / image.height), height, 1]} renderOrder={10}>
      <spriteMaterial map={texture} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} />
    </sprite>
  );
}

/** Water surface plane with a slow shimmer. */
export function Water({ size, position, color = C.water, opacity = 0.85 }: { size: [number, number]; position: [number, number, number]; color?: string; opacity?: number }) {
  const ref = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(({ clock }) => { if (ref.current) ref.current.emissiveIntensity = 0.12 + 0.05 * Math.sin(clock.elapsedTime * 0.8); });
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={position} receiveShadow>
      <planeGeometry args={size} />
      <meshStandardMaterial ref={ref} color={color} emissive={color} emissiveIntensity={0.12} transparent opacity={opacity} roughness={0.15} metalness={0.1} />
    </mesh>
  );
}

export function useHover() {
  const [hovered, setHovered] = useState<string>();
  return { hovered, setHovered };
}
