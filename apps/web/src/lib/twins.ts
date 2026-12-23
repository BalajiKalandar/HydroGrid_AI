import type { Step } from './types.ts';

/**
 * Engineering digital-twin model: which equipment view an asset belongs to, and the view state derived
 * from one engine step. All values are copied from the step record or registry design parameters; the
 * only derived quantities are fractions of a registry rating (used for colour and animation speed).
 */
export type TwinKind = 'hydro' | 'solar' | 'substation' | 'pumping';

export const TWIN_TITLE: Record<TwinKind, string> = {
  hydro: 'Dam and hydropower station', solar: 'Floating solar plant', substation: 'Pooling substation and grid connection', pumping: 'Return pumping station',
};
export const TWIN_PHASE: Record<TwinKind, 1 | 2 | 3 | 4> = { hydro: 2, solar: 2, substation: 3, pumping: 4 };

const RULES: [RegExp, TwinKind][] = [
  [/^HG001-P1-(DAM00\d|INT001|PST001|SPW001)$/, 'hydro'],
  [/^HG001-P2-(TRB00\d|GEN00\d|HPS001)$/, 'hydro'],
  [/^HG001-P2-(FPV0\d\d|SPP001|WST001)$/, 'solar'],
  [/^HG001-P3-(SUB001|TRF00\d|BUS00\d|GRD001|FDR00\d)$/, 'substation'],
  [/^HG001-P4-(RPS001|PMP00\d|RPL001)$/, 'pumping'],
];

export function twinKindFor(code: string | undefined): TwinKind | undefined {
  if (!code) return undefined;
  return RULES.find(([re]) => re.test(code))?.[1];
}

/** Asset codes rendered as components of each twin (for click-to-select and alarm halos). */
export const TWIN_ASSETS: Record<TwinKind, string[]> = {
  hydro: ['HG001-P1-DAM001', 'HG001-P1-INT001', 'HG001-P1-PST001', 'HG001-P2-HPS001', 'HG001-P2-TRB001', 'HG001-P2-TRB002', 'HG001-P2-GEN001', 'HG001-P2-GEN002', 'HG001-P1-SPW001', 'HG001-P1-DAM002', 'HG001-P1-SPW002'],
  solar: [...Array.from({ length: 10 }, (_, i) => `HG001-P2-FPV${String(i + 1).padStart(3, '0')}`), 'HG001-P2-SPP001', 'HG001-P2-WST001'],
  substation: ['HG001-P3-BUS001', 'HG001-P3-TRF001', 'HG001-P3-BUS002', 'HG001-P3-TRF002', 'HG001-P3-TRF003', 'HG001-P3-GRD001', 'HG001-P3-FDR001', 'HG001-P3-FDR002', 'HG001-P3-FDR003'],
  pumping: ['HG001-P4-RPS001', 'HG001-P4-PMP001', 'HG001-P4-PMP002', 'HG001-P4-RPL001'],
};

export type UnitStatus = 'running' | 'standby' | 'faulted' | 'off';
export type Design = Record<string, Record<string, number | string | boolean>>;

const rating = (design: Design, code: string, key: string, fallback: number) => {
  const v = design[code]?.[key];
  return typeof v === 'number' && v > 0 ? v : fallback;
};
const frac = (v: number, of: number) => (of > 0 ? Math.max(0, Math.min(1.2, v / of)) : 0);
const status = (s: string | undefined): UnitStatus => (s === 'running' || s === 'faulted' || s === 'standby' ? s : 'off');
const event = (step: Step, type: string, target?: string) => (step.active_events ?? []).some(e => e.event_type === type && (!target || e.target_asset_code === target));

export function hydroState(step: Step, design: Design = {}) {
  return {
    units: step.hydro_unit_power_w.map((_, i) => {
      const code = `HG001-P2-TRB00${i + 1}`;
      const rated = rating(design, code, 'rated_power_w', 6e6);
      const power = step.hydro_unit_power_w[i] ?? 0;
      return { code, generator: `HG001-P2-GEN00${i + 1}`, status: status(step.hydro_unit_status[i]), power_w: power, rated_w: rated,
        load: frac(power, rated), flow_m3_s: step.hydro_unit_flow_m3_s[i] ?? 0, tripped: event(step, 'turbine_trip', code) };
    }),
    penstock_flow_m3_s: step.hydro_flow_m3_s,
    penstock_load: frac(step.hydro_flow_m3_s, rating(design, 'HG001-P1-PST001', 'max_flow_m3_s', 30)),
    upper_level_m: step.upper_level_end_m, lower_level_m: step.lower_level_end_m,
    upper_fill: frac(step.upper_storage_end_m3, rating(design, 'HG001-P1-RES001', 'capacity_m3', 1e8)),
    lower_fill: frac(step.lower_storage_end_m3, rating(design, 'HG001-P1-RES002', 'capacity_m3', 1e7)),
    gross_head_m: step.gross_head_m, net_head_m: step.hydro_net_head_m, spill_m3: step.upper_spill_m3, lower_spill_m3: step.lower_spill_m3,
  };
}

export function solarState(step: Step, design: Design = {}) {
  const upper_fill = frac(step.upper_storage_end_m3, rating(design, 'HG001-P1-RES001', 'capacity_m3', 1e8));
  const blocks = step.solar_block_ac_w.map((ac, i) => {
    const code = `HG001-P2-FPV${String(i + 1).padStart(3, '0')}`;
    const cap = rating(design, code, 'ac_capacity_w', 8e5);
    return { code, ac_w: ac, capacity_w: cap, output: frac(ac, cap) };
  });
  return { blocks, upper_fill, upper_level_m: step.upper_level_end_m, ac_w: step.solar_ac_w, dc_w: step.solar_dc_w, clipped_w: step.solar_clipped_w, curtailed_w: step.curtailed_solar_w,
    poa_w_m2: step.poa_w_m2, cell_temperature_c: step.solar_cell_temperature_c, irradiance: Math.max(0, Math.min(1, step.poa_w_m2 / 1000)) };
}

export function substationState(step: Step, design: Design = {}) {
  const gridOutage = event(step, 'grid_outage');
  const main = { code: 'HG001-P3-TRF001', loading: step.main_transformer_loading_fraction, rating_va: rating(design, 'HG001-P3-TRF001', 'rating_va', 3e7), out: gridOutage };
  const distribution = ['HG001-P3-TRF002', 'HG001-P3-TRF003'].map(code => {
    const out = event(step, 'transformer_outage', code);
    return { code, loading: out ? 0 : step.distribution_transformer_loading_fraction, out };
  });
  const net = step.export_w - step.import_w;
  return { main, distribution, gridOutage, import_w: step.import_w, export_w: step.export_w, net_w: net,
    direction: (net > 1 ? 'export' : net < -1 ? 'import' : 'none') as 'export' | 'import' | 'none',
    pcc_load: frac(Math.abs(net), net >= 0 ? rating(design, 'HG001-P3-GRD001', 'export_limit_w', 2.5e7) : rating(design, 'HG001-P3-GRD001', 'import_limit_w', 1.5e7)),
    losses_w: step.losses_w };
}

export function pumpingState(step: Step, design: Design = {}) {
  const pumps = step.pump_unit_power_w.map((_, i) => {
    const code = `HG001-P4-PMP00${i + 1}`;
    const rated = rating(design, code, 'rated_power_w', 5e6);
    const power = step.pump_unit_power_w[i] ?? 0;
    return { code, status: status(step.pump_unit_status[i]), power_w: power, rated_w: rated, load: frac(power, rated),
      flow_m3_s: step.pump_unit_flow_m3_s?.[i] ?? 0, tripped: event(step, 'pump_trip', code) };
  });
  return { pumps, flow_m3_s: step.pump_flow_m3_s, head_m: step.pump_head_m, pipeline_load: frac(step.pump_flow_m3_s, rating(design, 'HG001-P4-RPL001', 'max_flow_m3_s', 20)),
    lower_fill: frac(step.lower_storage_end_m3, rating(design, 'HG001-P1-RES002', 'capacity_m3', 1e7)), lower_level_m: step.lower_level_end_m };
}

/** Loading colour band used on every twin (spec: warning 80 %, continuous limit 100 %). */
export function loadingBand(fraction: number): 'idle' | 'normal' | 'warning' | 'limit' {
  if (fraction <= 1e-6) return 'idle';
  if (fraction >= 1 - 1e-9) return 'limit';
  return fraction >= 0.8 ? 'warning' : 'normal';
}
