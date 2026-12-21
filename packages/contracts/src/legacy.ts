import { watershedOutput } from "./index.js";
import { metricRecord } from "./v1.js";

/** Explicit adaptation with caller-supplied registered IDs; never creates solver truth. */
export function adaptLegacyWatershed(input: unknown, ids: {asset_id:string; simulation_run_id:string; scenario_id:string}) {
  const old = watershedOutput.parse(input);
  if (old.provenance !== "synthetic") throw new Error("Only the synthetic legacy fixture is supported");
  return metricRecord.parse({schema_version:"1.0.0",dataset_version:"legacy-v0-adapted",case_id:"HG-001",
    asset_id:ids.asset_id,simulation_run_id:ids.simulation_run_id,scenario_id:ids.scenario_id,
    step_index:0,timestamp_utc:old.timestamp,provenance:"synthetic_assumed",
    metric_code:"reservoir.storage",value:old.storageM3,unit:"m3",quality_flag:"estimated"});
}
