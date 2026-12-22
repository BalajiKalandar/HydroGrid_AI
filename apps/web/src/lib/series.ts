import type { Step } from './types.ts';
import { istShort } from './format.ts';

const MW = 1e6;
const MCM = 1e6;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Chart-ready series (display units) from engine step records; one value per hourly interval. */
export function stepSeries(steps: Step[]) {
  const col = (f: (s: Step) => number) => steps.map(f);
  return {
    labels: steps.map(s => istShort(s.timestamp_utc)),
    upperMcm: col(s => s.upper_storage_end_m3 / MCM),
    lowerMcm: col(s => s.lower_storage_end_m3 / MCM),
    naturalInflowM3: col(s => s.natural_inflow_m3),
    rainfallMm: col(s => s.rainfall_mm),
    upperSpillM3: col(s => s.upper_spill_m3),
    lowerSpillM3: col(s => s.lower_spill_m3),
    turbineReleaseM3: col(s => s.turbine_release_m3),
    pumpWithdrawalM3: col(s => s.pump_withdrawal_m3),
    hydroMw: col(s => s.hydro_power_w / MW),
    hydroUnitMw: [0, 1].map(i => col(s => (s.hydro_unit_power_w[i] ?? 0) / MW)),
    solarMw: col(s => s.solar_ac_w / MW),
    solarClippedMw: col(s => s.solar_clipped_w / MW),
    pumpMw: col(s => s.pump_power_w / MW),
    importMw: col(s => s.import_w / MW),
    exportMw: col(s => s.export_w / MW),
    lossesMw: col(s => s.losses_w / MW),
    unservedMw: col(s => sum(Object.values(s.load_unserved_w)) / MW),
    loadMw: (category: string) => col(s => (s.load_served_w[category] ?? 0) / MW),
    loadGroupMw: (keys: string[]) => col(s => keys.reduce((a, k) => a + (s.load_served_w[k] ?? 0), 0) / MW),
    waterDistributionPumpingMw: col(s => (s.water_distribution_pumping_w ?? 0) / MW),
    irrigationPumpingMw: col(s => (s.irrigation_pumping_w ?? 0) / MW),
    netHeadM: col(s => s.hydro_net_head_m ?? Number.NaN),
    grossHeadM: col(s => s.gross_head_m),
    distributionLoading: col(s => s.distribution_transformer_loading_fraction),
    mainLoading: col(s => s.main_transformer_loading_fraction),
    supplyDeliveredM3: (category: keyof Step['supply']) => col(s => s.supply[category].delivered_m3),
    supplyShortfallM3: (category: keyof Step['supply']) => col(s => s.supply[category].shortfall_m3),
    leakageM3: col(s => s.supply.municipal.leakage_m3),
    distributionPumpingMw: col(s => s.distribution_pumping_w / MW),
  };
}

/** Electrical bus check for display: sources minus uses should be ~0 (engine already validates). */
export function busMismatchW(s: Step): number {
  return s.generation_used_w + s.import_w - sum(Object.values(s.load_served_w)) - s.export_w - s.losses_w;
}
