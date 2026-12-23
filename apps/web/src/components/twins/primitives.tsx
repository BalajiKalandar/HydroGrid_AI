import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Scene-wide context: which asset is selected, which have active detector alarms, and how to pick one. */
export interface TwinCtx { selected?: string; alarms: Set<string>; pick: (code: string) => void; hover: (code?: string) => void; hovered?: string; particles?: number; reduced?: boolean;
  /** Show the floating state tags (toolbar toggle). */ labels?: boolean;
  /** Fly the camera to a world-space point (double-click on a component). */ focusOn?: (point: THREE.Vector3) => void;
  /** Component list: every pickable group registers itself so the list can fly to it. */ register?: (code: string, obj: THREE.Object3D | null) => void;
  /** Component list "highlight all": outline every selectable component. */ showAll?: boolean }
export const TwinContext = createContext<TwinCtx>({ alarms: new Set(), pick: () => {}, hover: () => {} });
export const useTwin = () => useContext(TwinContext);

/** Material palette: industrial paint and plant materials in the HydroGrid graphite / indigo identity. */
export const C = {
  concrete: '#9a9d9f', concreteDark: '#6f7376', steel: '#b4bcc6', darkSteel: '#3d444d', galvanised: '#a7adb3',
  water: '#1b6aa3', waterDeep: '#0c3a63', ground: '#15181c', gravel: '#2a2d31',
  machine: '#2f5f93', motor: '#4b5563', safety: '#e0b42a', hdpe: '#d9dde1', porcelain: '#8a5a3c',
  panel: '#13284a', accent: '#8ea2ff', ok: '#22c55e', warn: '#fbb315', crit: '#ef4444', off: '#6f7680',
  copper: '#c27c4a', power: '#fde047', pump: '#f97316', flow: '#38bdf8',
} as const;

export const STATUS_COLOR: Record<string, string> = { running: C.ok, standby: C.off, off: C.off, faulted: C.crit };
export const BAND_COLOR: Record<string, string> = { idle: C.off, normal: C.ok, warning: C.warn, limit: C.crit };

/**
 * Clickable equipment group tied to a registry asset code. Draws a wireframe halo: indigo when selected,
 * pulsing red when a detector alarm is active on the asset, faint on hover.
 */
export function Pickable({ code, size, position, children }: { code: string; size: [number, number, number]; position?: [number, number, number]; children: ReactNode }) {
  const t = useTwin();
  const halo = useRef<THREE.LineSegments>(null);
  const alarm = t.alarms.has(code);
  const selected = t.selected === code;
  const hovered = t.hovered === code;
  const group = useRef<THREE.Group>(null);
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0] * 1.08, size[1] * 1.08, size[2] * 1.08)), [size]);
  useEffect(() => () => edges.dispose(), [edges]);
  const { register } = t;
  useEffect(() => { register?.(code, group.current); return () => register?.(code, null); }, [register, code]);
  useFrame(({ clock }) => {
    if (!halo.current) return;
    const m = halo.current.material as THREE.LineBasicMaterial;
    m.opacity = alarm ? 0.45 + 0.55 * Math.abs(Math.sin(clock.elapsedTime * 3)) : selected ? 1 : hovered ? 0.85 : t.showAll ? 0.4 : 0;
  });
  return (
    <group ref={group} position={position}
      onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); t.pick(code); }}
      onDoubleClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); t.pick(code); t.focusOn?.(e.point.clone()); }}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); t.hover(code); document.body.style.cursor = 'pointer'; }}
      onPointerOut={() => { t.hover(undefined); document.body.style.cursor = 'default'; }}>
      {children}
      <lineSegments ref={halo} geometry={edges} position={[0, size[1] / 2, 0]}>
        <lineBasicMaterial color={alarm ? C.crit : C.accent} transparent opacity={0} depthTest={false} toneMapped={false} />
      </lineSegments>
    </group>
  );
}

/**
 * Comet-shaped particles moving along a polyline; count and speed follow the engine flow fraction (0 = hidden).
 * Each particle is stretched along the path tangent; the bright unlit colour feeds the bloom pass.
 */
export function FlowParticles({ path, level, color, count = 28, size = 0.18 }: { path: [number, number, number][]; level: number; color: string; count?: number; size?: number }) {
  const t = useTwin();
  const n = Math.max(3, Math.round(count * (t.particles ?? 1)));
  const mesh = useRef<THREE.InstancedMesh>(null);
  const curve = useMemo(() => new THREE.CatmullRomCurve3(path.map(p => new THREE.Vector3(...p)), false, 'catmullrom', 0.05), [path]);
  const tmp = useMemo(() => new THREE.Object3D(), []);
  const tan = useMemo(() => new THREE.Vector3(), []);
  const offset = useRef(0);
  useFrame((_, dt) => {
    if (!mesh.current) return;
    offset.current = (offset.current + (t.reduced ? 0 : dt) * (0.04 + 0.22 * level)) % 1;
    for (let i = 0; i < n; i++) {
      const u = (i / n + offset.current) % 1;
      curve.getPointAt(u, tmp.position);
      curve.getTangentAt(u, tan);
      tmp.lookAt(tmp.position.x + tan.x, tmp.position.y + tan.y, tmp.position.z + tan.z);
      const s = level > 0 ? 1 : 0;
      tmp.scale.set(s, s, s * (1.6 + 1.8 * level));
      tmp.updateMatrix();
      mesh.current.setMatrixAt(i, tmp.matrix);
    }
    mesh.current.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, n]} visible={level > 0 && t.particles !== 0} frustumCulled={false}>
      <sphereGeometry args={[size, 10, 8]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </instancedMesh>
  );
}

/** Rotating machinery: angular speed is proportional to load (visual cue only, not shaft speed). */
export function Spinner({ load, axis = 'y', speed = 6, children }: { load: number; axis?: 'x' | 'y' | 'z'; speed?: number; children: ReactNode }) {
  const t = useTwin();
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => { if (ref.current && !t.reduced) ref.current.rotation[axis] += dt * speed * Math.min(1, load); });
  return <group ref={ref}>{children}</group>;
}

/** Status lamp with a glow shell; blinks for faults. */
export function Beacon({ color, position, blink = false }: { color: string; position: [number, number, number]; blink?: boolean }) {
  const ref = useRef<THREE.MeshBasicMaterial>(null);
  const t = useTwin();
  useFrame(({ clock }) => { if (ref.current) ref.current.opacity = blink && !t.reduced ? 0.3 + 0.7 * Math.abs(Math.sin(clock.elapsedTime * 4)) : 1; });
  return (
    <group position={position}>
      <mesh position={[0, -0.22, 0]}><cylinderGeometry args={[0.16, 0.2, 0.2, 12]} /><meshStandardMaterial color={C.darkSteel} metalness={0.6} roughness={0.4} /></mesh>
      <mesh>
        <sphereGeometry args={[0.2, 16, 16]} />
        <meshBasicMaterial ref={ref} color={color} transparent toneMapped={false} />
      </mesh>
    </group>
  );
}

/**
 * Scene label rendered to a canvas texture on a sprite (pure three.js: no extra React roots). Graphite card with a tone
 * bar on the left, small-caps title and a monospaced value. Always faces the camera and draws on top. With `anchor`, a
 * thin leader line joins the label to the equipment.
 */
function labelTexture(title: string, value: string | undefined, tone: 'default' | 'alarm' | 'muted') {
  const scale = 2;
  const pad = 9 * scale, bar = 4 * scale, titleSize = 11 * scale, valueSize = 15 * scale, gap = 4 * scale;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const titleFont = `600 ${titleSize}px Inter, Segoe UI, sans-serif`;
  const valueFont = `600 ${valueSize}px "JetBrains Mono", Consolas, monospace`;
  const T = title.toUpperCase();
  ctx.font = titleFont;
  let width = ctx.measureText(T).width + T.length * 0.6 * scale;
  if (value) { ctx.font = valueFont; width = Math.max(width, ctx.measureText(value).width); }
  canvas.width = Math.ceil(width + pad * 2 + bar);
  canvas.height = Math.ceil(pad * 2 + titleSize + (value ? gap + valueSize : 0));
  const toneColor = tone === 'alarm' ? '#ef4444' : tone === 'muted' ? '#4b5058' : '#8ea2ff';
  ctx.fillStyle = tone === 'alarm' ? 'rgba(60,14,16,0.94)' : 'rgba(14,16,20,0.9)';
  ctx.strokeStyle = tone === 'alarm' ? '#ef4444' : 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1.5 * scale;
  ctx.beginPath();
  ctx.roundRect(scale, scale, canvas.width - 2 * scale, canvas.height - 2 * scale, 5 * scale);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = toneColor;
  ctx.fillRect(scale, scale * 4, bar, canvas.height - scale * 8);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = titleFont;
  ctx.fillStyle = tone === 'muted' ? '#6b717b' : '#9aa1ad';
  if ('letterSpacing' in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = `${0.6 * scale}px`;
  ctx.fillText(T, pad + bar, pad);
  if ('letterSpacing' in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = '0px';
  if (value) {
    ctx.font = valueFont;
    ctx.fillStyle = tone === 'muted' ? '#9aa1ad' : '#f3f4f6';
    ctx.fillText(value, pad + bar, pad + titleSize + gap);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function Tag({ position, title, value, tone = 'default', anchor }: { position: [number, number, number]; title: string; value?: string; tone?: 'default' | 'alarm' | 'muted'; anchor?: [number, number, number] }) {
  const t = useTwin();
  const texture = useMemo(() => labelTexture(title, value, tone), [title, value, tone]);
  useEffect(() => () => texture.dispose(), [texture]);
  if (t.labels === false && tone !== 'alarm') return null;
  const image = texture.image as HTMLCanvasElement;
  // Constant on-screen size (sizeAttenuation off): height in view units at distance 1 (fov 38° ≈ 0.69 of the view).
  const height = value ? 0.05 : 0.03;
  return (
    <group>
      {anchor && <Line points={[anchor, position]} color={tone === 'alarm' ? C.crit : '#7d8594'} lineWidth={1} transparent opacity={0.7} dashed dashSize={0.25} gapSize={0.15} />}
      {anchor && <mesh position={anchor}><sphereGeometry args={[0.09, 10, 10]} /><meshBasicMaterial color={tone === 'alarm' ? C.crit : C.accent} toneMapped={false} /></mesh>}
      <sprite position={position} scale={[height * (image.width / image.height), height, 1]} renderOrder={10}>
        <spriteMaterial map={texture} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} />
      </sprite>
    </group>
  );
}

/** Water surface with small travelling waves (vertex shader) and a clear-coated, reflective finish. */
export function Water({ size, position, color = C.water, opacity = 0.88, amp = 0.05 }: { size: [number, number]; position: [number, number, number]; color?: string; opacity?: number; amp?: number }) {
  const t = useTwin();
  const uniforms = useRef({ uTime: { value: 0 }, uAmp: { value: amp } });
  uniforms.current.uAmp.value = amp;
  // Scene clock (not a per-mesh accumulator) so floating bodies can follow the same surface with waveAt().
  useFrame(state => { if (!t.reduced) uniforms.current.uTime.value = state.clock.elapsedTime; });
  const segs: [number, number] = [Math.min(96, Math.max(8, Math.round(size[0] * 2))), Math.min(96, Math.max(8, Math.round(size[1] * 2)))];
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={position} receiveShadow>
      <planeGeometry args={[size[0], size[1], segs[0], segs[1]]} />
      <meshPhysicalMaterial color={color} transparent opacity={opacity} roughness={0.12} metalness={0.05} clearcoat={1} clearcoatRoughness={0.08}
        onBeforeCompile={shader => {
          Object.assign(shader.uniforms, uniforms.current);
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uAmp;')
            .replace('#include <begin_vertex>', `#include <begin_vertex>
              float hgW = sin(position.x * 0.9 + uTime * 1.3) * 0.6 + sin(position.y * 1.3 - uTime * 0.9) * 0.4 + sin((position.x + position.y) * 2.1 + uTime * 2.0) * 0.2;
              transformed.z += hgW * uAmp;`)
            .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
              objectNormal = normalize(vec3(-cos(position.x * 0.9 + uTime * 1.3) * 0.54 * uAmp * 6.0, -cos(position.y * 1.3 - uTime * 0.9) * 0.52 * uAmp * 6.0, 1.0));`);
        }} />
    </mesh>
  );
}

/**
 * CPU copy of the Water vertex wave (plane-local x, y = world x, posZ − world z) so floats can heave and tilt with
 * the rendered surface. Returns displacement in model units for the given amplitude.
 */
export function waveAt(x: number, y: number, t: number, amp: number) {
  return (Math.sin(x * 0.9 + t * 1.3) * 0.6 + Math.sin(y * 1.3 - t * 0.9) * 0.4 + Math.sin((x + y) * 2.1 + t * 2.0) * 0.2) * amp;
}

/** Procedural canvas textures (generated once per page; no image files). */
const textures = new Map<string, THREE.Texture>();
export function canvasTexture(key: string, w: number, h: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, repeat: [number, number] = [1, 1]) {
  const k = `${key}:${repeat.join('x')}`;
  let tex = textures.get(k);
  if (!tex) {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    draw(canvas.getContext('2d')!, w, h);
    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(...repeat);
    tex.anisotropy = 4;
    textures.set(k, tex);
  }
  return tex;
}

function noise(ctx: CanvasRenderingContext2D, w: number, h: number, alpha: number, seed = 1) {
  let s = seed;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < (w * h) / 6; i++) { const v = Math.floor(r() * 255); ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`; ctx.fillRect(r() * w, r() * h, 1.5, 1.5); }
}

/** Board-formed concrete: lift joints, faint form-tie dots and noise. */
export const concreteMap = (repeat: [number, number] = [1, 1]) => canvasTexture('concrete', 256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#a3a6a8'; ctx.fillRect(0, 0, w, h);
  noise(ctx, w, h, 0.08, 3);
  ctx.strokeStyle = 'rgba(40,44,48,0.35)'; ctx.lineWidth = 1.2;
  for (let y = 0; y <= h; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(40,44,48,0.12)';
  for (let x = 0; x <= w; x += 128) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  ctx.fillStyle = 'rgba(40,44,48,0.3)';
  for (let y = 32; y < h; y += 64) for (let x = 32; x < w; x += 64) ctx.fillRect(x - 1, y - 1, 2.5, 2.5);
}, repeat);

/** Crushed-stone yard surface. */
export const gravelMap = (repeat: [number, number] = [1, 1]) => canvasTexture('gravel', 256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#2f3236'; ctx.fillRect(0, 0, w, h);
  noise(ctx, w, h, 0.22, 7); noise(ctx, w, h, 0.12, 11);
}, repeat);

/** PV module face: dark cells with bus bars and a silver frame. */
export const moduleMap = (repeat: [number, number] = [1, 1]) => canvasTexture('module', 256, 128, (ctx, w, h) => {
  ctx.fillStyle = '#c9cfd6'; ctx.fillRect(0, 0, w, h);
  const cols = 12, rows = 6, m = 4;
  const cw = (w - 2 * m) / cols, ch = (h - 2 * m) / rows;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    ctx.fillStyle = '#10203a'; ctx.fillRect(m + c * cw + 0.6, m + r * ch + 0.6, cw - 1.2, ch - 1.2);
    ctx.fillStyle = 'rgba(160,180,210,0.25)'; ctx.fillRect(m + c * cw + cw / 2 - 0.4, m + r * ch + 1, 0.8, ch - 2);
  }
}, repeat);

/** Corrugated steel cladding. */
export const corrugatedMap = (repeat: [number, number] = [1, 1]) => canvasTexture('corrugated', 128, 64, (ctx, w, h) => {
  for (let x = 0; x < w; x++) { const v = 150 + 40 * Math.sin((x / w) * Math.PI * 16); ctx.fillStyle = `rgb(${v * 0.62},${v * 0.66},${v * 0.72})`; ctx.fillRect(x, 0, 1, h); }
}, repeat);

/** Ground pad with a measured 1-unit grid in the HydroGrid survey style. */
export function Ground({ size, position = [0, 0, 0], map = 'plain', color = C.ground }: { size: [number, number]; position?: [number, number, number]; map?: 'plain' | 'gravel' | 'concrete'; color?: string }) {
  const tex = map === 'gravel' ? gravelMap([size[0] / 6, size[1] / 6]) : map === 'concrete' ? concreteMap([size[0] / 8, size[1] / 8]) : undefined;
  return (
    <group position={position}>
      <mesh position={[0, -0.5, 0]} receiveShadow>
        <boxGeometry args={[size[0], 1, size[1]]} />
        <meshStandardMaterial color={tex ? '#ffffff' : color} map={tex} roughness={0.95} />
      </mesh>
      <gridHelper args={[Math.max(...size), Math.max(...size) / 2, '#3a4150', '#23272e']} position={[0, 0.005, 0]} />
    </group>
  );
}

/** Steel portal-frame hall with glazed side walls, open front (cut-away) and an overhead travelling crane. */
export function Hall({ size, position = [0, 0, 0] }: { size: [number, number, number]; position?: [number, number, number] }) {
  const [w, h, d] = size;
  const bays = Math.max(2, Math.round(w / 3.2));
  const cols: number[] = Array.from({ length: bays + 1 }, (_, i) => -w / 2 + (i * w) / bays);
  const roof = corrugatedMap([w / 2, 1]);
  return (
    <group position={position}>
      {cols.map(x => [-d / 2, d / 2].map(z => (
        <mesh key={`${x}:${z}`} position={[x, h / 2, z]} castShadow><boxGeometry args={[0.28, h, 0.28]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.35} /></mesh>
      )))}
      {cols.map(x => <mesh key={`r${x}`} position={[x, h + 0.35, 0]} rotation={[0, Math.PI / 2, 0]}><boxGeometry args={[d + 0.3, 0.22, 0.22]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>)}
      {/* Roof: two pitched sheets, semi-transparent so the plant stays visible from above */}
      {[-1, 1].map(s => (
        <mesh key={s} position={[0, h + 0.75, (s * d) / 4]} rotation={[s * 0.16, 0, 0]}>
          <boxGeometry args={[w + 0.6, 0.06, d / 2 + 0.4]} />
          <meshStandardMaterial map={roof} color="#ffffff" metalness={0.5} roughness={0.5} transparent opacity={0.28} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {/* Back and side glazing */}
      <mesh position={[0, h / 2, -d / 2]}><planeGeometry args={[w, h]} /><meshPhysicalMaterial color="#9fb4d0" transparent opacity={0.1} roughness={0.05} metalness={0.2} depthWrite={false} side={THREE.DoubleSide} /></mesh>
      {[-1, 1].map(s => <mesh key={`g${s}`} position={[(s * w) / 2, h / 2, 0]} rotation={[0, Math.PI / 2, 0]}><planeGeometry args={[d, h]} /><meshPhysicalMaterial color="#9fb4d0" transparent opacity={0.1} roughness={0.05} depthWrite={false} side={THREE.DoubleSide} /></mesh>)}
      {/* Crane rails, bridge girder and hook block */}
      {[-1, 1].map(s => <mesh key={`cr${s}`} position={[0, h - 0.6, (s * (d / 2 - 0.4))]}><boxGeometry args={[w, 0.2, 0.3]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} /></mesh>)}
      <mesh position={[-w * 0.18, h - 0.35, 0]} castShadow><boxGeometry args={[0.55, 0.45, d - 0.6]} /><meshStandardMaterial color={C.safety} metalness={0.3} roughness={0.5} /></mesh>
      <mesh position={[-w * 0.18, h - 0.75, d * 0.1]}><boxGeometry args={[0.7, 0.35, 0.7]} /><meshStandardMaterial color={C.safety} metalness={0.3} roughness={0.5} /></mesh>
      <mesh position={[-w * 0.18, h - 1.9, d * 0.1]}><cylinderGeometry args={[0.03, 0.03, 2, 6]} /><meshStandardMaterial color={C.darkSteel} /></mesh>
      <mesh position={[-w * 0.18, h - 2.95, d * 0.1]}><boxGeometry args={[0.3, 0.3, 0.2]} /><meshStandardMaterial color={C.safety} /></mesh>
    </group>
  );
}

/** Concrete anchor blocks and pipe saddles along a pipeline curve. */
export function PipeSupports({ curve, every = 0.18, radius }: { curve: THREE.Curve<THREE.Vector3>; every?: number; radius: number }) {
  const items = useMemo(() => {
    const out: { p: THREE.Vector3; q: THREE.Quaternion }[] = [];
    for (let u = every / 2; u < 1; u += every) {
      const p = curve.getPointAt(u), t = curve.getTangentAt(u);
      out.push({ p, q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), t.normalize()) });
    }
    return out;
  }, [curve, every]);
  const map = concreteMap([1, 1]);
  return (
    <group>
      {items.map(({ p, q }, i) => (
        <group key={i}>
          <mesh position={[p.x, p.y + 0.02, p.z]} quaternion={q}><torusGeometry args={[radius + 0.06, 0.07, 8, 24]} /><meshStandardMaterial color={C.darkSteel} metalness={0.7} roughness={0.35} /></mesh>
          <mesh position={[p.x, (p.y - radius) / 2 - 0.05, p.z]} castShadow><boxGeometry args={[radius * 2.4, Math.max(0.2, p.y - radius + 0.1), radius * 1.6]} /><meshStandardMaterial map={map} color="#ffffff" roughness={0.9} /></mesh>
        </group>
      ))}
    </group>
  );
}

/** Low-poly rock mass for abutments and banks (flat-shaded, deterministic). */
export function Rock({ position, scale, seed = 1 }: { position: [number, number, number]; scale: [number, number, number]; seed?: number }) {
  const geo = useMemo(() => {
    // Smooth value noise on the vertex direction (not per vertex), so faces stay coherent
    const g = (() => { const b = new THREE.IcosahedronGeometry(1, 3); b.deleteAttribute("normal"); b.deleteAttribute("uv"); return mergeVertices(b); })();
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = (x: number, y: number, z: number) => Math.sin(x * 2.1 + seed) * Math.cos(z * 1.7 + seed * 0.7) + 0.5 * Math.sin(y * 3.3 + x * 1.3 + seed * 1.9);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const k = 0.9 + 0.12 * n(x, y, z);
      p.setXYZ(i, x * k, Math.max(-0.15, y) * k * (y > 0.6 ? 0.85 : 1), z * k);
    }
    g.computeVertexNormals();
    return g;
  }, [seed]);
  return <mesh geometry={geo} position={position} scale={scale} castShadow receiveShadow><meshStandardMaterial color="#5a5e60" roughness={0.95} flatShading /></mesh>;
}

export function useHover() {
  const [hovered, setHovered] = useState<string>();
  return { hovered, setHovered };
}
