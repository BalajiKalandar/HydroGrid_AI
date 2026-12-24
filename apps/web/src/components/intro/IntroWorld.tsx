/**
 * 3D opening sequence: an illustrative tabletop diorama of the HG-001 closed loop, driven by a presentation clock
 * (lib/introStory.ts). Rain falls from the cloud deck on the catchment, tributaries run to the upper reservoir, water
 * drops through the penstock to the hydro units, floating solar and hydro power flow to the substation and on to the
 * town, industry, farms and pumps, treated water reaches the same users, and return pumping lifts water back up.
 * Geometry is schematic, not to scale; counts on the overlay come from the asset registry.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { CHAPTERS, cameraAt, chapterAt, clamp01, levels, progress, smooth, type ChapterId, introSpeed } from '../../lib/introStory.ts';
const SPEED = introSpeed();

type Clock = MutableRefObject<number>;
const ClockCtx = createContext<Clock>({ current: 0 });
const useClock = () => useContext(ClockCtx);
const P = (t: number, id: ChapterId, a = 0, b = 1) => clamp01((progress(t, id) - a) / (b - a));

const WATER = '#38bdf8', RETURN = '#2dd4bf', POWER = '#fbbf24';

/* ------------------------------------------------------------------ terrain */
const g = (x: number, z: number, cx: number, cz: number, s: number, h: number) => h * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * s * s));
const noise = (x: number, z: number) => Math.sin(x * 0.31 + 1.7) * Math.cos(z * 0.27 - 0.4) * 0.5 + Math.sin(x * 0.73 - z * 0.61) * 0.25 + Math.sin(x * 1.9 + z * 1.3) * 0.08;
const HW = 46, HD = 38;
/** Terrain height (world units): northern mountains and catchment, a plateau holding the upper reservoir, an escarpment, lowlands. */
export function height(x: number, z: number) {
  const plateau = 5 * (1 - smooth((z - 2) / 5));
  let h = 0.45 + plateau + noise(x, z) * (z > 6 ? 0.22 : 0.5);
  h += g(x, z, -24, -27, 7, 15) + g(x, z, -8, -31, 8, 18) + g(x, z, 10, -27, 6.5, 13) + g(x, z, -36, -15, 6, 9) + g(x, z, 24, -22, 7, 8);
  h += Math.max(0, -z - 14) * 0.35 * (0.7 + 0.3 * noise(x * 1.3, z * 1.3));
  const rx = -6 + Math.sin(z * 0.18) * 2.5;
  const valley = Math.exp(-((x - rx) ** 2) / 10) * smooth((-z - 9) / 6);
  h -= valley * Math.max(0, h - 4.8) * 0.7;
  const du = ((x + 4) / 12) ** 2 + ((z + 5) / 5.8) ** 2;
  h = Math.min(h, 1.6 + 3.8 * du);
  const dl = ((x - 6) / 9) ** 2 + ((z - 16) / 4.2) ** 2;
  h = Math.min(h, -1.4 + 1.9 * dl);
  const fade = smooth(Math.min(HW - Math.abs(x), HD - Math.abs(z)) / 7);
  return h * fade - 0.6 * (1 - fade);
}

function Terrain({ catchment }: { catchment: MutableRefObject<number> }) {
  const clock = useClock();
  const uniforms = useRef({ uCatch: { value: 0 }, uTime: { value: 0 } });
  const geometry = useMemo(() => {
    const geo = new THREE.PlaneGeometry(HW * 2, HD * 2, 184, 152);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3), mask = new Float32Array(pos.count);
    const c = new THREE.Color(), lo = new THREE.Color('#3f6436'), mid = new THREE.Color('#6d7444'), high = new THREE.Color('#6f5f4c'), rock = new THREE.Color('#948d80'), bed = new THREE.Color('#4e4536');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i), h = height(x, z);
      pos.setY(i, h);
      const n = noise(x * 2.1, z * 2.1) * 0.08;
      if (h < 4.4 && z < 1.5 && z > -11.5 && Math.abs(x + 4) < 13) c.copy(bed);
      else if (h < 0.2 && z > 10) c.copy(bed);
      else if (h < 3) c.copy(lo).lerp(mid, clamp01(h / 3 + n));
      else if (h < 9) c.copy(mid).lerp(high, clamp01((h - 3) / 6 + n));
      else c.copy(high).lerp(rock, clamp01((h - 9) / 7 + n));
      colors.set([c.r, c.g, c.b], i * 3);
      mask[i] = smooth((-z - 10) / 4) * (h > 4.5 ? 1 : 0);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('catchment', new THREE.BufferAttribute(mask, 1));
    geo.computeVertexNormals();
    return geo;
  }, []);
  useFrame(() => { uniforms.current.uCatch.value = catchment.current; uniforms.current.uTime.value = clock.current; });
  return (
    <group>
      <mesh geometry={geometry} receiveShadow castShadow>
        <meshStandardMaterial vertexColors roughness={0.95} flatShading
          onBeforeCompile={shader => {
            Object.assign(shader.uniforms, uniforms.current);
            shader.vertexShader = shader.vertexShader
              .replace('#include <common>', '#include <common>\nattribute float catchment;\nvarying float vCatch;\nvarying float vHeight;')
              .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCatch = catchment;\nvHeight = position.y;');
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <common>', '#include <common>\nuniform float uCatch;\nuniform float uTime;\nvarying float vCatch;\nvarying float vHeight;')
              .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
                float hgContour = smoothstep(0.94, 1.0, 0.5 + 0.5 * sin(vHeight * 2.4 - uTime * 3.0));
                totalEmissiveRadiance += vec3(0.13, 0.62, 0.95) * uCatch * vCatch * (0.1 + 0.5 * hgContour);`);
          }} />
      </mesh>
      {/* Tabletop base */}
      <mesh position={[0, -3.2, 0]}><boxGeometry args={[HW * 2, 5.2, HD * 2]} /><meshStandardMaterial color="#1b1812" roughness={1} /></mesh>
    </group>
  );
}

/* ------------------------------------------------------------------ helpers */
/** Terrain-following route through [x, z] waypoints, `lift` above the ground, resampled every ~0.8 units. */
function groundRoute(pts: [number, number][], lift = 0.18): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
    const n = Math.max(2, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 0.8));
    for (let k = 0; k < n; k++) { const u = k / n; const x = x1 + (x2 - x1) * u, z = z1 + (z2 - z1) * u; out.push(new THREE.Vector3(x, height(x, z) + lift, z)); }
  }
  const [x, z] = pts[pts.length - 1];
  out.push(new THREE.Vector3(x, height(x, z) + lift, z));
  return out;
}
/** Overhead line through [x, z, mast height] supports with catenary sag between them. */
function aerialRoute(pts: [number, number, number][]): { points: THREE.Vector3[]; towers: THREE.Vector3[] } {
  const tops = pts.map(([x, z, m]) => new THREE.Vector3(x, Math.max(height(x, z), 0.3) + m, z));
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < tops.length - 1; i++) {
    const a = tops[i], b = tops[i + 1], sag = a.distanceTo(b) * 0.05;
    for (let k = 0; k < 10; k++) { const u = k / 10; points.push(new THREE.Vector3().lerpVectors(a, b, u).add(new THREE.Vector3(0, -sag * 4 * u * (1 - u), 0))); }
  }
  points.push(tops[tops.length - 1]);
  return { points, towers: tops.slice(1, -1) };
}

/**
 * Animated flow tube: dashes travel from the first to the last point; `reveal(t)` (0–1) draws the tube progressively
 * so a flow visibly "arrives". Additive-looking glow without lights (bloom picks it up).
 */
function FlowTube({ points, color, radius = 0.2, speed = 1.2, reveal, opacity = 0.95 }:
  { points: THREE.Vector3[]; color: string; radius?: number; speed?: number; reveal: (t: number) => number; opacity?: number }) {
  const clock = useClock();
  const { geometry, dash } = useMemo(() => {
    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.2);
    return { geometry: new THREE.TubeGeometry(curve, Math.min(400, points.length * 6), radius, 8, false), dash: curve.getLength() / 1.4 };
  }, [points, radius]);
  const material = useMemo(() => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { uTime: { value: 0 }, uReveal: { value: 0 }, uSpeed: { value: speed }, uDash: { value: dash }, uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uTime, uReveal, uSpeed, uDash, uOpacity; uniform vec3 uColor;
      void main() {
        if (vUv.x > uReveal) discard;
        float s = 0.5 + 0.5 * sin((vUv.x * uDash - uTime * uSpeed) * 6.2831);
        float head = smoothstep(uReveal - 0.05, uReveal, vUv.x) * step(uReveal, 0.999);
        gl_FragColor = vec4(uColor * (0.75 + 0.9 * smoothstep(0.35, 1.0, s) + 1.2 * head), uOpacity * mix(0.45, 1.0, s));
      }`,
  }), [color, speed, dash, opacity]);
  useLayoutEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  const mesh = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const r = reveal(clock.current);
    material.uniforms.uReveal.value = r;
    material.uniforms.uTime.value = clock.current;
    if (mesh.current) mesh.current.visible = r > 0.001;
  });
  return <mesh ref={mesh} geometry={geometry} material={material} renderOrder={3} />;
}

function Tower({ at }: { at: THREE.Vector3 }) {
  const base = Math.max(height(at.x, at.z), 0.3), h = at.y - base;
  return (
    <group position={[at.x, base, at.z]}>
      <mesh position={[0, h / 2, 0]}><cylinderGeometry args={[0.06, 0.2, h, 4]} /><meshStandardMaterial color="#9aa3ad" metalness={0.6} roughness={0.4} /></mesh>
      <mesh position={[0, h - 0.05, 0]}><boxGeometry args={[1.1, 0.06, 0.08]} /><meshStandardMaterial color="#9aa3ad" metalness={0.6} roughness={0.4} /></mesh>
    </group>
  );
}

const PHASE_DOT = ['#e5e7eb', '#38bdf8', '#fbbf24', '#a78bfa', '#34d399'];
interface LabelSpec { position: [number, number, number]; text: string; phase: number; show: boolean }

/**
 * Scene labels as plain DOM pills in one overlay layer, projected every frame (no per-label React roots).
 * Hidden when behind the camera; fade in and out with their chapter.
 */
function Labels({ layer, items }: { layer: RefObject<HTMLDivElement | null>; items: LabelSpec[] }) {
  const { camera, size } = useThree();
  const els = useRef<HTMLDivElement[]>([]);
  const v = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => {
    const root = layer.current;
    if (!root) return;
    els.current = items.map(() => {
      const el = document.createElement('div');
      el.className = 'absolute left-0 top-0 whitespace-nowrap rounded-full border bg-[#0b1016]/80 px-2.5 py-1 text-[11px] font-medium text-white/90 backdrop-blur-sm';
      el.style.transition = 'opacity 0.7s';
      el.style.opacity = '0';
      el.innerHTML = '<span class="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle"></span><span></span>';
      root.appendChild(el);
      return el;
    });
    return () => { els.current.forEach(el => el.remove()); els.current = []; };
  }, [layer, items.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    items.forEach((it, i) => {
      const el = els.current[i];
      if (!el) return;
      el.style.borderColor = `${PHASE_DOT[it.phase]}88`;
      (el.firstChild as HTMLElement).style.background = PHASE_DOT[it.phase];
      (el.lastChild as HTMLElement).textContent = it.text;
      el.dataset.show = it.show ? '1' : '0';
    });
  }, [items]);
  useFrame(() => {
    items.forEach((it, i) => {
      const el = els.current[i];
      if (!el) return;
      v.set(...it.position).project(camera);
      const visible = it.show && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      el.style.opacity = visible ? '1' : '0';
      el.style.transform = `translate(-50%, -50%) translate(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px)`;
    });
  });
  return null;
}

/* ------------------------------------------------------------------ sky, clouds, rain */
function Sky({ day }: { day: MutableRefObject<number> }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: { uDay: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vP; uniform float uDay;
      void main() {
        vec3 stormTop = vec3(0.02, 0.035, 0.07), stormHor = vec3(0.08, 0.11, 0.16);
        vec3 dayTop = vec3(0.04, 0.10, 0.20), dayHor = vec3(0.55, 0.42, 0.30);
        float k = smoothstep(-0.1, 0.5, vP.y);
        vec3 c = mix(mix(stormHor, dayHor, uDay), mix(stormTop, dayTop, uDay), k);
        gl_FragColor = vec4(c, 1.0);
      }`,
  }), []);
  useFrame(() => { mat.uniforms.uDay.value = day.current; });
  return <mesh material={mat} scale={400}><sphereGeometry args={[1, 32, 16]} /></mesh>;
}

function cloudTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  for (let i = 0; i < 9; i++) {
    const x = 34 + Math.random() * 60, y = 44 + Math.random() * 40, r = 22 + Math.random() * 26;
    const grd = ctx.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(255,255,255,0.55)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grd; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function Clouds({ density, flash }: { density: MutableRefObject<number>; flash: MutableRefObject<number> }) {
  const tex = useMemo(cloudTexture, []);
  const clouds = useMemo(() => Array.from({ length: 46 }, (_, i) => {
    const r = (k: number) => { const v = Math.sin(i * 91.7 + k * 47.3) * 43758.5; return v - Math.floor(v); };
    return { p: [-42 + r(1) * 76, 25 + r(2) * 11, -36 + r(3) * 50] as [number, number, number], s: 11 + r(4) * 12, drift: 0.2 + r(5) * 0.4 };
  }), []);
  const group = useRef<THREE.Group>(null);
  const mats = useRef<THREE.SpriteMaterial[]>([]);
  const clock = useClock();
  useFrame(() => {
    const d = density.current;
    const f = Math.min(1, flash.current);
    mats.current.forEach((m, i) => { if (m) { m.opacity = 0.75 * d; m.color.setScalar(0.45 + 0.4 * (1 - d * 0.6) + f * (i % 3 === 0 ? 1.6 : 0.8)); } });
    if (group.current) group.current.children.forEach((s, i) => { s.position.x = clouds[i].p[0] + Math.sin(clock.current * 0.15 + i) * 1.5 + clock.current * clouds[i].drift; });
  });
  return (
    <group ref={group}>
      {clouds.map((c, i) => (
        <sprite key={i} position={c.p} scale={[c.s, c.s * 0.55, 1]}>
          <spriteMaterial ref={(m: THREE.SpriteMaterial | null) => { if (m) mats.current[i] = m; }} map={tex} transparent depthWrite={false} opacity={0.75} fog={false} />
        </sprite>
      ))}
    </group>
  );
}

function Rain({ intensity, count }: { intensity: MutableRefObject<number>; count: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  const clock = useClock();
  const drops = useMemo(() => Array.from({ length: count }, (_, i) => {
    const r = (k: number) => { const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
    const x = -40 + r(1) * 64, z = -36 + r(2) * 34;
    return { x, z, floor: height(x, z), off: r(3), v: 0.8 + r(4) * 0.5 };
  }), [count]);
  const o = useMemo(() => new THREE.Object3D(), []);
  useFrame(() => {
    const m = mesh.current, a = intensity.current;
    if (!m) return;
    m.visible = a > 0.01;
    if (mat.current) mat.current.opacity = 0.55 * a;
    if (!m.visible) return;
    const t = clock.current;
    drops.forEach((d, i) => {
      const top = 27, range = top - d.floor;
      const y = top - (((t * 22 * d.v) / range + d.off) % 1) * range;
      o.position.set(d.x, y, d.z);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} frustumCulled={false}>
      <boxGeometry args={[0.035, 1.1, 0.035]} />
      <meshBasicMaterial ref={mat} color="#a8d4ff" transparent opacity={0} depthWrite={false} toneMapped={false} />
    </instancedMesh>
  );
}

/* ------------------------------------------------------------------ water bodies and plants */
function WaterBody({ center, size, level, color = '#1d5f8f' }: { center: [number, number]; size: [number, number]; level: MutableRefObject<number>; color?: string }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(() => { if (ref.current) ref.current.position.y = level.current; });
  return (
    <mesh ref={ref} position={[center[0], level.current, center[1]]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1}>
      <planeGeometry args={size} />
      <meshPhysicalMaterial color={color} transparent opacity={0.88} roughness={0.08} metalness={0.1} clearcoat={1} clearcoatRoughness={0.05} />
    </mesh>
  );
}

function FloatingSolar({ blocks, level, sun }: { blocks: number; level: MutableRefObject<number>; sun: MutableRefObject<number> }) {
  const g = useRef<THREE.Group>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const clock = useClock();
  const n = Math.max(1, Math.min(20, blocks));
  useFrame(() => {
    if (g.current) {
      g.current.position.y = level.current + 0.06;
      g.current.children.forEach((c, i) => { c.position.y = Math.sin(clock.current * 1.6 + i * 0.9) * 0.03; c.rotation.z = Math.sin(clock.current * 1.2 + i) * 0.02; });
    }
    if (mat.current) mat.current.emissiveIntensity = 0.15 + 0.9 * sun.current;
  });
  return (
    <group ref={g}>
      {Array.from({ length: n }, (_, i) => (
        <group key={i} position={[-1 + (i % 5) * 1.9, 0, -7.2 + Math.floor(i / 5) * 1.5]}>
          <mesh><boxGeometry args={[1.7, 0.06, 1.25]} /><meshStandardMaterial color="#c3c8cd" roughness={0.6} /></mesh>
          <mesh position={[0, 0.06, 0]} rotation={[-0.18, 0, 0]}><boxGeometry args={[1.55, 0.03, 1.05]} />
            <meshStandardMaterial ref={i === 0 ? mat : undefined} color="#1e3a8a" metalness={0.5} roughness={0.15} emissive="#3b82f6" emissiveIntensity={0.2} /></mesh>
        </group>
      ))}
    </group>
  );
}

function Rotor({ position, speed }: { position: [number, number, number]; speed: MutableRefObject<number> }) {
  const r = useRef<THREE.Mesh>(null);
  const m = useRef<THREE.MeshStandardMaterial>(null);
  useFrame((_, dt) => { if (r.current) r.current.rotation.y += dt * 9 * speed.current; if (m.current) m.current.emissiveIntensity = 0.1 + 1.6 * speed.current; });
  return (
    <group position={position}>
      <mesh><cylinderGeometry args={[0.62, 0.66, 0.55, 24]} /><meshStandardMaterial color="#4b5563" metalness={0.5} roughness={0.4} /></mesh>
      <mesh ref={r} position={[0, 0.32, 0]}><torusGeometry args={[0.42, 0.07, 8, 24, Math.PI * 1.6]} /><meshStandardMaterial ref={m} color="#fcd34d" emissive="#f59e0b" emissiveIntensity={0.1} /></mesh>
    </group>
  );
}

function at(x: number, z: number, lift = 0): [number, number, number] { return [x, Math.max(height(x, z), 0.3) + lift, z]; }

function Town({ lights }: { lights: MutableRefObject<number> }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const items = useMemo(() => {
    const list: { x: number; z: number; h: number; w: number }[] = [];
    for (let ix = 0; ix < 6; ix++) for (let iz = 0; iz < 6; iz++) {
      const r = Math.abs(Math.sin(ix * 12.3 + iz * 7.1) * 1000) % 1;
      list.push({ x: 20.5 + ix * 1.7 + (iz % 2) * 0.4, z: 19 + iz * 1.6, h: 0.6 + r * (ix > 1 && ix < 4 && iz > 1 && iz < 4 ? 3.2 : 1.4), w: 0.8 + r * 0.5 });
    }
    return list;
  }, []);
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    items.forEach((b, i) => { o.position.set(b.x, height(b.x, b.z) + b.h / 2, b.z); o.scale.set(b.w, b.h, b.w); o.updateMatrix(); mesh.current!.setMatrixAt(i, o.matrix); });
    mesh.current!.instanceMatrix.needsUpdate = true;
  }, [items]);
  useFrame(() => { if (mat.current) mat.current.emissiveIntensity = 0.02 + 0.28 * lights.current; });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, items.length]} castShadow>
      <boxGeometry />
      <meshStandardMaterial ref={mat} color="#d9d4c7" roughness={0.7} emissive="#fbbf24" emissiveIntensity={0.04} />
    </instancedMesh>
  );
}

function Fields({ green }: { green: MutableRefObject<number> }) {
  const plots = useMemo(() => {
    const out: { x: number; z: number; k: number }[] = [];
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) out.push({ x: -25 + c * 4.3, z: 19.5 + r * 3.6, k: (3 - c) * 0.18 + r * 0.06 });
    return out;
  }, []);
  const mats = useRef<THREE.MeshStandardMaterial[]>([]);
  const dry = useMemo(() => new THREE.Color('#8a7350'), []), wet = useMemo(() => new THREE.Color('#4f9a3c'), []);
  useFrame(() => mats.current.forEach((m, i) => m && m.color.copy(dry).lerp(wet, clamp01(green.current * 1.6 - plots[i].k))));
  return (
    <group>
      {plots.map((p, i) => (
        <mesh key={i} position={[p.x, height(p.x, p.z) + 0.06, p.z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[3.9, 3.2]} />
          <meshStandardMaterial ref={(m: THREE.MeshStandardMaterial | null) => { if (m) mats.current[i] = m; }} color="#8a7350" roughness={1} />
        </mesh>
      ))}
    </group>
  );
}

/* ------------------------------------------------------------------ the world */
export interface IntroCounts { subcatchments?: number; turbines?: number; fpv?: number; pumps?: number }

function World({ chapter, counts, particles, layer }: { chapter: number; counts: IntroCounts; particles: number; layer: RefObject<HTMLDivElement | null> }) {
  const clock = useClock();
  const { camera } = useThree();
  // Animated scalars, written once per frame from the story clock.
  const s = {
    catchment: useRef(0), rain: useRef(0), clouds: useRef(1), day: useRef(0), upper: useRef(2.3), lower: useRef(-0.8),
    turbine: useRef(0), sun: useRef(0), lights: useRef(0), green: useRef(0), flash: useRef(0),
  };
  const hemi = useRef<THREE.HemisphereLight>(null), sunLight = useRef<THREE.DirectionalLight>(null);
  const look = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const t = clock.current;
    const pose = cameraAt(t);
    const drift = Math.sin(t * 0.35) * 0.6;
    camera.position.set(pose.camera[0] + drift, pose.camera[1], pose.camera[2]);
    camera.lookAt(look.set(...pose.target));
    const L = levels(t);
    s.rain.current = L.rain; s.catchment.current = L.catchment; s.clouds.current = L.clouds; s.day.current = L.day;
    s.upper.current = L.upper; s.lower.current = L.lower; s.turbine.current = L.turbine; s.sun.current = L.sun;
    s.lights.current = L.lights; s.green.current = L.green; s.flash.current = L.flash;
    if (hemi.current) hemi.current.intensity = 0.35 + 0.45 * s.day.current + 2.4 * s.flash.current;
    if (sunLight.current) sunLight.current.intensity = 0.35 + 1.6 * s.day.current;
  });
  const id = CHAPTERS[chapter].id;
  const seen = (c: ChapterId) => CHAPTERS.findIndex(x => x.id === c) <= chapter;

  // Routes are static; reveal functions read the story clock.
  const R = useMemo(() => ({
    tribs: [
      groundRoute([[-24, -30], [-17, -24], [-10, -19], [-6.5, -14], [-5, -10.5]]),
      groundRoute([[-8, -34], [-7, -27], [-6.4, -20], [-6, -14.5]]),
      groundRoute([[10, -30], [5, -24], [-1, -19], [-4.6, -13.5]]),
      groundRoute([[-36, -16], [-26, -15.5], [-16, -14], [-8.5, -12]]),
      groundRoute([[24, -22], [16, -19], [8, -15], [1, -11.5]]),
    ],
    penstock: [new THREE.Vector3(-0.6, 3.2, -1.4), new THREE.Vector3(0, 5.6, 1.2), new THREE.Vector3(1, 4.4, 3.5), new THREE.Vector3(1.8, 2.2, 6.4), new THREE.Vector3(2.4, 1.2, 8.4)],
    tail: groundRoute([[3.4, 11], [4.4, 12.6], [5.2, 14]], 0.12),
    municipal: groundRoute([[9.5, 18.6], [11.5, 21.5], [13.5, 23], [19.5, 23], [23.5, 23]]),
    industry: groundRoute([[12, 15], [18, 13.2], [25, 9.5], [30.5, 7.4]]),
    canal: groundRoute([[0.5, 18.2], [-5, 19.6], [-10, 20.8], [-15, 21.2], [-26, 21.4]], 0.1),
    canal2: groundRoute([[-10, 20.8], [-10.5, 25], [-12, 28.6], [-26, 28.6]], 0.1),
    ret: groundRoute([[-4.2, 14.2], [-6, 10], [-7.6, 6], [-8.6, 2.6], [-9.4, 0], [-9.8, -2]], 0.35),
    hydroLine: aerialRoute([[3.5, 9.5, 2.4], [8, 8, 2.6], [13, 6.8, 2.6], [17, 6, 2.2]]),
    solarLine: aerialRoute([[7.6, -3.2, 0.6], [11, 0.5, 2.6], [14.6, 3.4, 2.6], [17.5, 5.2, 2.2]]),
    toTown: aerialRoute([[18.5, 7.2, 2.2], [21, 12, 2.6], [22.6, 16.5, 2.6], [23.6, 19.6, 2]]),
    toIndustry: aerialRoute([[19.4, 6.4, 2.2], [25, 6, 2.6], [30.5, 6.4, 2]]),
    toPumps: aerialRoute([[17.6, 7.6, 2.2], [11, 11.5, 2.6], [4, 12.8, 2.6], [-3.6, 14.4, 1.6]]),
    toFarms: aerialRoute([[-3.6, 14.4, 1.6], [-9, 16.4, 2.4], [-15, 18.2, 2]]),
    toTreat: aerialRoute([[18, 7.6, 2.2], [15.5, 15, 2.6], [13.2, 21.2, 2]]),
  }), []);
  // Floating cable from the array to the shore (follows the reservoir level, not the ground).
  const solarCable = useMemo(() => [new THREE.Vector3(5.5, 4.65, -6.2), new THREE.Vector3(6.8, 4.75, -4.6), new THREE.Vector3(7.6, 5.4, -3.2)], []);
  const labels = useMemo<LabelSpec[]>(() => {
    const live = id !== 'overview';
    return [
      { position: [-12, 20, -24], text: `Catchment${counts.subcatchments ? ` · ${counts.subcatchments} subcatchments` : ''}`, phase: 1, show: id === 'rain' || id === 'runoff' },
      { position: [-8, 7.5, -6], text: 'Upper reservoir', phase: 1, show: seen('runoff') && live },
      { position: [3.5, 7, -8.5], text: `Floating solar${counts.fpv ? ` · ${counts.fpv} blocks` : ''}`, phase: 2, show: seen('generate') && live },
      { position: [2.6, 5.2, 9.8], text: `Hydro plant${counts.turbines ? ` · ${counts.turbines} units` : ''}`, phase: 2, show: seen('generate') && live },
      { position: [6, 2.6, 16], text: 'Lower reservoir', phase: 1, show: seen('generate') && live },
      { position: [18, 4.6, 6.5], text: 'Substation', phase: 3, show: seen('transmit') && live },
      { position: [25, 5.5, 22], text: 'Municipal', phase: 4, show: seen('supply') && live },
      { position: [33, 5, 7], text: 'Industry', phase: 4, show: seen('supply') && live },
      { position: [-19, 3, 24], text: 'Agriculture', phase: 4, show: seen('supply') && live },
      { position: [12.6, 3, 22.4], text: 'Treatment', phase: 4, show: id === 'supply' },
      { position: [-6.5, 5, 9], text: `Return pumping${counts.pumps ? ` · ${counts.pumps} pumps` : ''}`, phase: 4, show: id === 'return' },
    ];
  }, [id, counts]); // eslint-disable-line react-hooks/exhaustive-deps
  const towers = [R.hydroLine, R.solarLine, R.toTown, R.toIndustry, R.toPumps, R.toFarms, R.toTreat].flatMap(r => r.towers);

  return (
    <>
      <Sky day={s.day} />
      <fog attach="fog" args={['#0b1220', 70, 190]} />
      <hemisphereLight ref={hemi} args={['#c6d4ff', '#2a2116', 0.35]} />
      <directionalLight ref={sunLight} position={[30, 40, 18]} color="#ffe2b8" intensity={0.4} />
      <Terrain catchment={s.catchment} />
      <Clouds density={s.clouds} flash={s.flash} />
      <Rain intensity={s.rain} count={Math.round(1500 * particles)} />

      {/* Phase 1: catchment rivers and the upper reservoir behind its dam */}
      {R.tribs.map((p, i) => <FlowTube key={i} points={p} color={WATER} radius={0.16 + (i === 1 ? 0.06 : 0)} speed={1.6} reveal={t => smooth(P(t, 'rain', 0.45) * 0.5 + P(t, 'runoff', 0, 0.6) * 0.5 - i * 0.03)} />)}
      <WaterBody center={[-4, -5]} size={[27, 13.5]} level={s.upper} />
      <mesh position={[-4, 2.9, 1.35]} castShadow><boxGeometry args={[19, 5.8, 1.1]} /><meshStandardMaterial color="#b9b5aa" roughness={0.9} /></mesh>
      <mesh position={[-0.6, 3.3, -1.4]}><cylinderGeometry args={[0.45, 0.5, 4, 16]} /><meshStandardMaterial color="#cfcac0" roughness={0.85} /></mesh>
      <FloatingSolar blocks={counts.fpv ?? 10} level={s.upper} sun={s.sun} />
      <FlowTube points={solarCable} color={POWER} radius={0.06} speed={2} reveal={t => P(t, 'generate', 0.5, 0.7)} />

      {/* Phase 2: penstock, powerhouse with two units, tailrace, lower reservoir */}
      <FlowTube points={R.penstock} color={WATER} radius={0.3} speed={2.4} reveal={t => P(t, 'generate', 0, 0.35)} />
      <group position={at(2.6, 9.8)}>
        <mesh position={[0, 0.9, 0]} castShadow><boxGeometry args={[4.6, 1.8, 2.8]} /><meshStandardMaterial color="#d6d1c4" roughness={0.8} /></mesh>
        <mesh position={[0, 1.86, 0]}><boxGeometry args={[4.8, 0.12, 3]} /><meshStandardMaterial color="#4b5563" roughness={0.6} /></mesh>
      </group>
      <Rotor position={[at(1.5, 9.8)[0], at(1.5, 9.8)[1] + 2.2, 9.8]} speed={s.turbine} />
      <Rotor position={[at(3.7, 9.8)[0], at(3.7, 9.8)[1] + 2.2, 9.8]} speed={s.turbine} />
      <FlowTube points={R.tail} color={WATER} radius={0.24} speed={1.8} reveal={t => P(t, 'generate', 0.3, 0.6)} />
      <WaterBody center={[6, 16]} size={[21, 10]} level={s.lower} />

      {/* Phase 3: substation and overhead lines */}
      <group position={at(18, 6.5)}>
        <mesh position={[0, 0.05, 0]} receiveShadow><boxGeometry args={[5.4, 0.1, 4.4]} /><meshStandardMaterial color="#9ca3af" roughness={0.95} /></mesh>
        {[-1.2, 1.2].map(x => <group key={x} position={[x, 0.55, 0.4]}>
          <mesh castShadow><boxGeometry args={[1.2, 1, 0.9]} /><meshStandardMaterial color="#6b7280" metalness={0.4} roughness={0.5} /></mesh>
          {[-0.3, 0, 0.3].map(b => <mesh key={b} position={[b, 0.7, 0]}><cylinderGeometry args={[0.05, 0.08, 0.5, 8]} /><meshStandardMaterial color="#f5f5f4" /></mesh>)}
        </group>)}
        {[-2.2, 2.2].map(x => <group key={x} position={[x, 0, -1.4]}>
          {[-0.8, 0.8].map(z => <mesh key={z} position={[0, 1.2, z]}><boxGeometry args={[0.1, 2.4, 0.1]} /><meshStandardMaterial color="#9aa3ad" metalness={0.6} /></mesh>)}
          <mesh position={[0, 2.35, 0]}><boxGeometry args={[0.1, 0.1, 1.7]} /><meshStandardMaterial color="#9aa3ad" metalness={0.6} /></mesh>
        </group>)}
      </group>
      {towers.map((p, i) => <Tower key={i} at={p} />)}
      <FlowTube points={R.hydroLine.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'generate', 0.45, 0.8)} />
      <FlowTube points={R.solarLine.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'generate', 0.65, 0.95)} />
      <FlowTube points={R.toTown.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'transmit', 0, 0.45)} />
      <FlowTube points={R.toIndustry.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'transmit', 0.15, 0.55)} />
      <FlowTube points={R.toTreat.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'transmit', 0.25, 0.65)} />
      <FlowTube points={R.toPumps.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'transmit', 0.35, 0.8)} />
      <FlowTube points={R.toFarms.points} color={POWER} radius={0.07} speed={2.6} reveal={t => P(t, 'transmit', 0.6, 1)} />

      {/* Phase 4: treatment, municipal town, industry, farms, return pumping */}
      <group position={at(12.6, 22.4)}>
        {[-0.9, 1.3].map(x => <group key={x} position={[x, 0.18, 0]}>
          <mesh><cylinderGeometry args={[1, 1, 0.36, 28]} /><meshStandardMaterial color="#bdb8ad" roughness={0.85} /></mesh>
          <mesh position={[0, 0.19, 0]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[0.88, 28]} /><meshStandardMaterial color="#3b82f6" roughness={0.2} /></mesh>
        </group>)}
        <mesh position={[0.2, 0.45, 1.6]} castShadow><boxGeometry args={[2.2, 0.9, 1]} /><meshStandardMaterial color="#e5e1d6" roughness={0.8} /></mesh>
      </group>
      <Town lights={s.lights} />
      <group position={at(33, 7)}>
        {[[-1.6, 0], [0.6, -0.4], [2.4, 1.6]].map(([x, z], i) => <mesh key={i} position={[x, 0.65, z]} castShadow><boxGeometry args={[1.8, 1.3, 2.4]} /><meshStandardMaterial color={i === 1 ? '#94a3b8' : '#a8a29e'} roughness={0.7} /></mesh>)}
        {[-2.6, -2.2].map(x => <mesh key={x} position={[x, 1.8, -1.4]}><cylinderGeometry args={[0.16, 0.22, 3.6, 10]} /><meshStandardMaterial color="#78716c" /></mesh>)}
        {[1.8, 2.9].map(x => <mesh key={x} position={[x, 0.5, -1.2]}><cylinderGeometry args={[0.45, 0.45, 1, 16]} /><meshStandardMaterial color="#d6d3d1" metalness={0.3} /></mesh>)}
      </group>
      <Fields green={s.green} />
      <FlowTube points={R.municipal} color={WATER} radius={0.14} speed={1.8} reveal={t => P(t, 'supply', 0, 0.5)} />
      <FlowTube points={R.industry} color={WATER} radius={0.14} speed={1.8} reveal={t => P(t, 'supply', 0.12, 0.6)} />
      <FlowTube points={R.canal} color={WATER} radius={0.2} speed={1.4} reveal={t => P(t, 'supply', 0.2, 0.7)} />
      <FlowTube points={R.canal2} color={WATER} radius={0.16} speed={1.4} reveal={t => P(t, 'supply', 0.45, 0.9)} />
      <group position={at(-4.2, 14.6)}>
        <mesh position={[0, 0.6, 0]} castShadow><boxGeometry args={[2, 1.2, 1.5]} /><meshStandardMaterial color="#d6d1c4" roughness={0.8} /></mesh>
        <mesh position={[0, 1.25, 0]}><boxGeometry args={[2.1, 0.1, 1.6]} /><meshStandardMaterial color="#0f766e" /></mesh>
      </group>
      <FlowTube points={R.ret} color={RETURN} radius={0.24} speed={2.2} reveal={t => P(t, 'return', 0, 0.65)} />

      {/* Labels appear as their chapter arrives */}
      <Labels layer={layer} items={labels} />
    </>
  );
}

/** Story clock: advances while playing, holds at the end, and reports chapter changes to the overlay. */
function Driver({ clock, playing, total, onChapter, onEnd }: { clock: Clock; playing: boolean; total: number; onChapter: (i: number) => void; onEnd: () => void }) {
  const last = useRef(-1), ended = useRef(false);
  useFrame((_, dt) => {
    if (playing) clock.current = Math.min(total, clock.current + Math.min(dt, 0.05) * SPEED);
    const c = chapterAt(clock.current);
    if (c !== last.current) { last.current = c; onChapter(c); }
    if (clock.current >= total && !ended.current) { ended.current = true; onEnd(); }
    if (clock.current < total) ended.current = false;
  });
  return null;
}

export default function IntroWorld({ clock, playing, total, chapter, counts, budget, onChapter, onEnd }:
  { clock: Clock; playing: boolean; total: number; chapter: number; counts: IntroCounts; budget: { dpr: number; bloom: boolean; particles: number; antialias: boolean };
    onChapter: (i: number) => void; onEnd: () => void }) {
  const layer = useRef<HTMLDivElement>(null);
  return (
    <div className="absolute inset-0">
    <Canvas dpr={budget.dpr} gl={{ antialias: budget.antialias, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.1 }}
      camera={{ position: [2, 70, 26], fov: 42, near: 0.5, far: 900 }} aria-hidden>
      <ClockCtx.Provider value={clock}>
        <Driver clock={clock} playing={playing} total={total} onChapter={onChapter} onEnd={onEnd} />
        <World chapter={chapter} counts={counts} particles={budget.particles} layer={layer} />
      </ClockCtx.Provider>
      {budget.bloom && <EffectComposer multisampling={0}><Bloom intensity={0.75} luminanceThreshold={0.7} luminanceSmoothing={0.25} mipmapBlur /><Vignette offset={0.28} darkness={0.6} /></EffectComposer>}
    </Canvas>
    <div ref={layer} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden />
    </div>
  );
}
