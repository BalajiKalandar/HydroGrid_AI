import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { caseConfig } from '../src/config.js';
import { metricRecord,runRequest,comparisonRequest,simulationStep,physicalEvent } from '../src/v1.js';
import { adaptLegacyWatershed } from '../src/legacy.js';
const read=(url:URL)=>JSON.parse(readFileSync(url,'utf8'));
const config=read(new URL('../../../data/synthetic/case.json',import.meta.url));
const metric=read(new URL('./metric-fixture.json',import.meta.url));
test('approved configuration has capacities and consistent storage',()=>{
 const c=caseConfig.parse(config);
 assert.equal(c.hydro.unit_count*c.hydro.rated_power_w_per_unit,12e6);
 assert.equal(c.pump.unit_count*c.pump.rated_power_w_per_unit,10e6);
 assert.equal(c.grid.import_limit_w,15e6);
 assert.equal(c.solar.ac_capacity_w,8e6);
 assert.equal(caseConfig.safeParse({...config,lower:{...config.lower,initial_storage_m3:0}}).success,false);
 assert.equal(caseConfig.safeParse({...config,pump:{...config.pump,pump_efficiency:1.2}}).success,false);
});
test('canonical metric uses UTC, finite SI values and missing semantics',()=>{
 assert.ok(metricRecord.safeParse(metric).success);
 for(const changes of [{value:null},{quality_flag:'missing'},{unit:'MW'},{provenance:'synthetic'},{timestamp_utc:'2025-01-01T05:30:00+05:30'},{value:NaN},{asset_id:'HG-001'}])
  assert.equal(metricRecord.safeParse({...metric,...changes}).success,false);
 assert.ok(metricRecord.safeParse({...metric,value:null,quality_flag:'missing'}).success);
});
test('manual requests cannot bypass bounded input',()=>{
 const request={schema_version:'1.0.0',scenario_id:'SCN-001',dispatch_mode:'manual',duration_hours:48,start_utc:metric.timestamp_utc};
 assert.equal(runRequest.safeParse(request).success,false);
 assert.equal(runRequest.safeParse({...request,manual_pump_fraction:1.1}).success,false);
 assert.ok(runRequest.safeParse({...request,manual_pump_fraction:.5}).success);
});
test('legacy adapter is explicit and never labels old data calculated',()=>{
 const output=adaptLegacyWatershed({scenarioId:'baseline',assetId:'HG-001',timestamp:metric.timestamp_utc,provenance:'synthetic',storageM3:10,inflowM3s:1,surfaceAreaM2:20,waterLevelM:5,permissibleReleaseM3s:1},metric);
 assert.equal(output.provenance,'synthetic_assumed');
 assert.equal(output.dataset_version,'legacy-v0-adapted');
});
test('comparison requests need distinct modes and a manual fraction',()=>{
 const base={schema_version:'1.0.0',scenario_id:'SCN-004',start_utc:metric.timestamp_utc,duration_hours:24};
 assert.ok(comparisonRequest.safeParse({...base,modes:['water_priority','grid_priority']}).success);
 assert.equal(comparisonRequest.safeParse({...base,modes:['hybrid','hybrid']}).success,false);
 assert.equal(comparisonRequest.safeParse({...base,modes:['manual','hybrid']}).success,false);
 assert.equal(comparisonRequest.safeParse({...base,modes:['water_priority']}).success,false);
});
test('simulation steps reject simultaneous import and export and negative storage',()=>{
 const zero=0,step={step_index:0,timestamp_utc:'2025-01-15T00:00:00Z',interval_end_utc:'2025-01-15T01:00:00Z',
  upper_storage_start_m3:6e7,upper_storage_end_m3:6e7,lower_storage_start_m3:5e6,lower_storage_end_m3:5e6,transit_to_upper_end_m3:zero,
  transit_to_lower_end_m3:zero,turbine_release_m3:zero,pump_withdrawal_m3:zero,upper_spill_m3:zero,lower_spill_m3:zero,supply_withdrawal_m3:zero,
  hydro_power_w:zero,solar_ac_w:zero,pump_power_w:zero,import_w:1,export_w:zero,losses_w:zero,load_demand_w:{},load_served_w:{},load_unserved_w:{},
  hydro_unit_status:['standby'],pump_unit_status:['faulted'],reasons:[],flags:[],residual_upper_m3:0,residual_lower_m3:0,residual_system_m3:0,
  residual_electricity_w:0,extra_diagnostic:42};
 assert.ok(simulationStep.safeParse(step).success);
 assert.equal(simulationStep.safeParse({...step,export_w:1}).success,false);
 assert.equal(simulationStep.safeParse({...step,lower_storage_end_m3:-1}).success,false);
 assert.equal(physicalEvent.safeParse({event_type:'pump_trip',target_asset_code:'PMP001',start_offset_h:0,duration_h:1,parameters:{}}).success,false);
});
