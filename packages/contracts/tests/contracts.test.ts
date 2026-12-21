import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { caseConfig } from '../src/config.js';
import { metricRecord,runRequest } from '../src/v1.js';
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
