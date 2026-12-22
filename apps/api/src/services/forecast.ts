import { v1 } from "@hydrogrid/contracts";

/** Whitelist historical fields before sending to intelligence. Never forward events, run summaries or future steps. */
function tankLevels(s: v1.SimulationStep) {
  const t = (s as { service_storage?: Record<string, { end_m3: number }> }).service_storage;
  return t?.municipal && t?.industrial ? { tank_municipal_end_m3: t.municipal.end_m3, tank_industrial_end_m3: t.industrial.end_m3 } : {};
}

export function projectForecastHistory(steps: v1.SimulationStep[]) {
  const direct = ["step_index","timestamp_utc","interval_end_utc","upper_storage_start_m3","upper_storage_end_m3",
    "lower_storage_end_m3","transit_to_upper_end_m3","transit_to_lower_end_m3","upper_recycled_end_m3",
    "natural_inflow_m3","rainfall_mm","poa_w_m2","air_temperature_c","upper_evaporation_m3",
    "hydro_unit_status","pump_unit_status","distribution_transformers_available"];
  return steps.map(s => v1.forecastHistory.parse({
    ...Object.fromEntries(direct.map(k => [k, s[k]])),
    load_demand_w:Object.fromEntries(["residential","commercial","industrial","agricultural","station_auxiliary","water_infrastructure"]
      .map(k=>[k,s.load_demand_w[k]])),
    water_demand_m3:Object.fromEntries(["environment","municipal","industrial","agricultural"]
      .map(k=>[k,(s.supply as Record<string,{target_delivery_m3:number}>)[k].target_delivery_m3])),
    grid_outage:s.reasons.includes("grid_outage_safe_shutdown_no_islanding"),
    // DR-002 tank levels at the cutoff hour; omitted for runs persisted before DR-002.
    ...tankLevels(s),
  }));
}
