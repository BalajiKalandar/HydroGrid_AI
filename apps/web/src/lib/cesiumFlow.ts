import * as Cesium from 'cesium';

/**
 * Animated flow material for polylines: bright pulses travel from the first to the last position.
 * Registered once in Cesium's material cache (standard custom-MaterialProperty pattern).
 */
const TYPE = 'HydroGridFlowLine';
let registered = false;
let motion = true;

/** Reduced motion: pulses stay at fixed positions (direction still readable from the dash pattern). */
export function setFlowMotion(on: boolean) { motion = on; }

const SOURCE = `
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float t = fract(materialInput.st.s * repeat - phase * speed);
  float pulse = smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.18, 0.38, t));
  material.diffuse = color.rgb;
  material.emission = color.rgb * pulse * 0.55;
  material.alpha = color.a * (0.18 + 0.82 * pulse);
  return material;
}`;

function register() {
  if (registered) return;
  registered = true;
  // Material._materialCache is the documented extension point used by custom MaterialProperty types.
  (Cesium.Material as unknown as { _materialCache: { addMaterial: (t: string, m: unknown) => void } })._materialCache.addMaterial(TYPE, {
    fabric: { type: TYPE, uniforms: { color: new Cesium.Color(1, 1, 1, 1), speed: 1, repeat: 8, phase: 0 }, source: SOURCE },
    translucent: () => true,
  });
}

export class FlowMaterialProperty {
  readonly definitionChanged = new Cesium.Event();
  readonly isConstant = false;
  constructor(readonly color: Cesium.Color, readonly speed: number, readonly repeat: number) { register(); }
  getType() { return TYPE; }
  getValue(_time: Cesium.JulianDate, result: Record<string, unknown> = {}) {
    result.color = this.color;
    result.speed = this.speed;
    result.repeat = this.repeat;
    result.phase = motion ? (performance.now() / 1000) % 10_000 : 0;
    return result;
  }
  equals(other: unknown) { return other === this; }
}
