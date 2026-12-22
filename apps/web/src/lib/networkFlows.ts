import type { Step } from './types.ts';

/**
 * Maps a registry connection (source → target asset codes) to the engine value that drives it at one
 * step. Values are taken directly from the step record (SI units); nothing is estimated. A link with no
 * engine mapping returns null and is drawn as static topology. A negative value means the transfer runs
 * target → source (e.g. grid import on the PCC link).
 */
export type Medium = 'water' | 'power' | 'shaft';
export interface LinkFlow {
  medium: Medium;
  /** Signed SI value (m³/s for water, W for power). */
  value: number;
  unit: 'm³/s' | 'W';
  /** Engine field(s) the value comes from, shown in tooltips. */
  basis: string;
  /** True when one aggregate engine value is shown on several parallel links (no per-link split exists). */
  aggregate?: boolean;
}

const H = 3600;
const idx = (code: string) => Number(code.slice(-3)) - 1;
const sum = (v: Record<string, number>, keys: string[]) => keys.reduce((a, k) => a + (v[k] ?? 0), 0);
const water = (value: number, basis: string, aggregate = false): LinkFlow => ({ medium: 'water', value, unit: 'm³/s', basis, aggregate });
const power = (value: number, basis: string, aggregate = false): LinkFlow => ({ medium: 'power', value, unit: 'W', basis, aggregate });

export function linkFlow(source: string, target: string, type: string, s: Step): LinkFlow | null {
  const sp = s.supply;
  if (type === 'mechanical_connects' && /TRB00\d/.test(source)) {
    const i = idx(source);
    return { medium: 'shaft', value: s.hydro_unit_power_w[i] ?? 0, unit: 'W', basis: `hydro_unit_power_w[${i}]` };
  }
  if (type === 'hydraulic_connects') {
    if (/P1-SCT00\d/.test(source)) return water(s.natural_inflow_m3 / H, 'natural_inflow_m3 (whole catchment)', true);
    if (source === 'HG001-P1-RES001' && target === 'HG001-P1-INT001') return water(s.hydro_flow_m3_s, 'hydro_flow_m3_s');
    if (source === 'HG001-P1-INT001') return water(s.hydro_flow_m3_s, 'hydro_flow_m3_s');
    if (source === 'HG001-P1-PST001') { const i = idx(target); return water(s.hydro_unit_flow_m3_s[i] ?? 0, `hydro_unit_flow_m3_s[${i}]`); }
    if (/P2-TRB00\d/.test(source)) { const i = idx(source); return water(s.hydro_unit_flow_m3_s[i] ?? 0, `hydro_unit_flow_m3_s[${i}]`); }
    if (source === 'HG001-P1-RES001' && target === 'HG001-P1-SPW001') return water(s.upper_spill_m3 / H, 'upper_spill_m3');
    if (source === 'HG001-P1-SPW001') return water(s.upper_spill_m3 / H, 'upper_spill_m3');
    if (source === 'HG001-P1-RES002' && target === 'HG001-P1-SPW002') return water(s.lower_spill_m3 / H, 'lower_spill_m3');
    if (source === 'HG001-P1-RES002' && /P4-PMP00\d/.test(target)) { const i = idx(target); return water(s.pump_unit_flow_m3_s?.[i] ?? 0, `pump_unit_flow_m3_s[${i}]`); }
    if (/P4-PMP00\d/.test(source)) { const i = idx(source); return water(s.pump_unit_flow_m3_s?.[i] ?? 0, `pump_unit_flow_m3_s[${i}]`); }
    if (source === 'HG001-P4-RPL001') return water(s.pump_flow_m3_s, 'pump_flow_m3_s');
    if (source === 'HG001-P1-RES002' && target === 'HG001-P1-OUT001') return water(sp.environment.delivered_m3 / H, 'supply.environment.delivered_m3');
    if (source === 'HG001-P1-RES002' && target === 'HG001-P4-WTP001') return water(sp.municipal.withdrawal_m3 / H, 'supply.municipal.withdrawal_m3');
    if (source === 'HG001-P4-WTP001') return water(sp.municipal.conveyed_m3 / 4 / H, 'supply.municipal.conveyed_m3 ÷ 4 zones (engine splits evenly)');
    if (/P4-SRV00[1-4]/.test(source)) return water(sp.municipal.delivered_m3 / 4 / H, 'supply.municipal.delivered_m3 ÷ 4 zones (engine splits evenly)');
    if (source === 'HG001-P1-RES002' && target === 'HG001-P4-ITP001') return water(sp.industrial.withdrawal_m3 / H, 'supply.industrial.withdrawal_m3');
    if (source === 'HG001-P4-ITP001') return water(sp.industrial.conveyed_m3 / H, 'supply.industrial.conveyed_m3');
    if (source === 'HG001-P4-SRV005') return water(sp.industrial.delivered_m3 / H, 'supply.industrial.delivered_m3');
    if (source === 'HG001-P1-RES002' && /P4-AZN/.test(target)) return water(sp.agricultural.conveyed_m3 / H, 'supply.agricultural.conveyed_m3 (all five zones)', true);
    if (/P4-MZN/.test(source)) return water((s.wastewater?.municipal?.generated_m3 ?? 0) / H, 'wastewater.municipal.generated_m3 (all zones)', true);
    if (source === 'HG001-P4-IND001') return water((s.wastewater?.industrial?.generated_m3 ?? 0) / H, 'wastewater.industrial.generated_m3');
    return null;
  }
  if (type === 'electrical_connects') {
    const served = s.load_served_w;
    if (/P2-GEN00\d/.test(source)) { const i = idx(source); return power(s.hydro_unit_power_w[i] ?? 0, `hydro_unit_power_w[${i}]`); }
    if (/P2-FPV0\d\d/.test(source)) { const i = idx(source); return power(s.solar_block_ac_w[i] ?? 0, `solar_block_ac_w[${i}]`); }
    // DR-001: distribution and irrigation pumping are separate plant-side 11 kV loads on BUS001.
    const local11 = sum(served, ['return_pump', 'water_infrastructure', 'water_distribution_pumping', 'irrigation_pumping', 'station_auxiliary']);
    if (source === 'HG001-P3-BUS001' && target === 'HG001-P3-TRF001') return power(s.generation_used_w - local11, 'generation_used_w − 11 kV local loads');
    if (source === 'HG001-P3-TRF001') return power(s.generation_used_w - local11, 'generation_used_w − 11 kV local loads');
    if (source === 'HG001-P3-BUS002' && target === 'HG001-P3-GRD001') return power(s.export_w - s.import_w, 'export_w − import_w');
    if (source === 'HG001-P3-BUS002' && /TRF00[23]/.test(target)) {
      const outage = (s.active_events ?? []).some(e => e.event_type === 'transformer_outage' && e.target_asset_code === target);
      const dist = sum(served, ['residential', 'commercial', 'industrial', 'agricultural']);
      return power(outage ? 0 : dist / Math.max(1, s.distribution_transformers_available), 'distribution load ÷ units in service', true);
    }
    if (source === 'HG001-P3-BUS001' && target === 'HG001-P3-FDR001') return power(s.pump_unit_power_w[0] ?? 0, 'pump_unit_power_w[0]');
    if (source === 'HG001-P3-FDR001') return power(s.pump_unit_power_w[0] ?? 0, 'pump_unit_power_w[0]');
    if (source === 'HG001-P3-BUS001' && target === 'HG001-P3-FDR002') return power(s.pump_unit_power_w[1] ?? 0, 'pump_unit_power_w[1]');
    if (source === 'HG001-P3-FDR002') return power(s.pump_unit_power_w[1] ?? 0, 'pump_unit_power_w[1]');
    if (source === 'HG001-P3-BUS001' && target === 'HG001-P3-FDR003') return power(sum(served, ['water_infrastructure', 'water_distribution_pumping', 'irrigation_pumping']), 'load_served_w water_infrastructure + water_distribution_pumping + irrigation_pumping', true);
    if (source === 'HG001-P3-FDR003') {
      if (/P4-(WTP|STP|ITP|ETP)/.test(target)) return power(sum(served, ['water_infrastructure', 'water_distribution_pumping']), 'load_served_w water_infrastructure + water_distribution_pumping (all plants)', true);
      if (/P4-MZN/.test(target)) return power(sum(served, ['residential', 'commercial']), 'load_served_w residential + commercial (all zones)', true);
      if (/P4-AZN/.test(target)) return power(sum(served, ['agricultural', 'irrigation_pumping']), 'load_served_w agricultural + irrigation_pumping (all zones)', true);
      if (target === 'HG001-P4-IND001') return power(served.industrial ?? 0, 'load_served_w.industrial');
    }
    return null;
  }
  return null;
}

/** 0..1 activity used only for animation speed/width (log-scaled; never displayed as a value). */
export function activity(f: LinkFlow): number {
  const v = Math.abs(f.value);
  if (v <= (f.unit === 'W' ? 1 : 1e-6)) return 0;
  const ref = f.unit === 'W' ? 1e4 : 1e-3; // 10 kW or 1 L/s → 0
  const top = f.unit === 'W' ? 2e7 : 30;   // 20 MW or 30 m³/s → 1
  return Math.min(1, Math.max(0.08, Math.log(v / ref) / Math.log(top / ref)));
}

export function formatFlow(f: LinkFlow): string {
  const v = Math.abs(f.value);
  if (f.unit === 'W') return v >= 1e6 ? `${(v / 1e6).toFixed(2)} MW` : `${(v / 1e3).toFixed(0)} kW`;
  return v >= 1 ? `${v.toFixed(2)} m³/s` : `${(v * H).toFixed(0)} m³/h`;
}
