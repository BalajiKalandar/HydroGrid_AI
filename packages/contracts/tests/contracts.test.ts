import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { caseConfig } from '../src/config.js';
import { metricRecord,runRequest,comparisonRequest,simulationStep,simulationSummary,physicalEvent,observation,aiAssessment,forecastRequest,forecastInput } from '../src/v1.js';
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
 const pumped={...step,distribution_pumping_w:1.2e6,water_distribution_pumping_w:2.7e5,irrigation_pumping_w:9.3e5,
  pumping_lower_stage_m:538.2,residual_pumping_power_w:0};
 assert.ok(simulationStep.safeParse(pumped).success,'DR-001 pumping fields');
 assert.equal(simulationStep.safeParse({...pumped,irrigation_pumping_w:-1}).success,false);
 assert.equal(physicalEvent.safeParse({event_type:'pump_trip',target_asset_code:'PMP001',start_offset_h:0,duration_h:1,parameters:{}}).success,false);
});
test('observations use null only with missing quality',()=>{
 const o={observation_id:'11111111-1111-5111-8111-111111111111',sensor_id:'22222222-2222-5222-8222-222222222222',asset_id:'33333333-3333-5333-8333-333333333333',
  asset_code:'HG001-P4-MZN001',simulation_run_id:'44444444-4444-5444-8444-444444444444',scenario_id:'SCN-009',step_index:0,timestamp_utc:'2025-01-15T01:00:00Z',
  metric_code:'flow',observed_value:0.023,unit:'m3/s',quality_flag:'good',received_at_utc:'2025-01-15T01:00:00Z',sequence_number:0,dataset_version:'x',
  provenance:'simulated_observation',schema_version:'1.0.0'};
 assert.ok(observation.safeParse(o).success);
 assert.ok(observation.safeParse({...o,observed_value:null,quality_flag:'missing'}).success);
 assert.equal(observation.safeParse({...o,observed_value:null}).success,false);
 assert.equal(observation.safeParse({...o,provenance:'calculated'}).success,false);
});
test('AI assessments must cite retrieved evidence and validate executable actions',()=>{
 const e='11111111-1111-5111-8111-111111111111';
 const a={assessment_id:'22222222-2222-5222-8222-222222222222',simulation_run_id:'33333333-3333-5333-8333-333333333333',question:'q',step_index:0,intents:['leak'],
  affected_asset_ids:[],summary:'s',findings:[{finding_id:'44444444-4444-5444-8444-444444444444',statement:'f',status:'confirmed',evidence_refs:[e]}],
  evidence_refs:[{evidence_id:e,tool:'get_active_anomalies',args:{},retrieved_at_utc:'2025-01-01T00:00:00Z',summary:'x'}],probable_causes:[],cross_phase_impacts:[],
  recommended_actions:[],constraint_status:{},confidence_level:'medium',limitations:['l'],generated_by:'g',llm_used:false,provenance:'calculated',schema_version:'1.0.0',
  created_at_utc:'2025-01-01T00:00:00Z'};
 assert.ok(aiAssessment.safeParse(a).success);
 assert.equal(aiAssessment.safeParse({...a,findings:[{...a.findings[0],evidence_refs:['55555555-5555-5555-8555-555555555555']}]}).success,false);
 assert.equal(aiAssessment.safeParse({...a,recommended_actions:[{action:'x',rationale:'',requires_human_approval:true,executable:true,validation:null}]}).success,false);
 assert.equal(aiAssessment.safeParse({...a,recommended_actions:[{action:'x',rationale:'',requires_human_approval:false,executable:false,validation:null}]}).success,false);
 assert.equal(aiAssessment.safeParse({...a,evidence_refs:[{...a.evidence_refs[0],tool:'actuate_pump'}]}).success,false);
});
test('forecast requests need 24 h of history and bounded manual input',()=>{
 assert.equal(forecastRequest.safeParse({as_of_step:22}).success,false);
 assert.equal(forecastRequest.safeParse({as_of_step:72}).success,false);
 assert.equal(forecastRequest.safeParse({as_of_step:30,manual_pump_fraction:1.2}).success,false);
 assert.equal(forecastRequest.safeParse({as_of_step:30,future_steps:[]}).success,false,'strict: no extra fields');
 assert.ok(forecastRequest.safeParse({as_of_step:23}).success);
});
test('forecast input history must be 24 contiguous hourly rows ending at the cutoff',()=>{
 const hour=(i:number)=>new Date(Date.UTC(2025,0,15,i)).toISOString().replace('.000Z','Z');
 const row=(i:number)=>({step_index:i,timestamp_utc:hour(i),interval_end_utc:hour(i+1),upper_storage_start_m3:6e7,upper_storage_end_m3:6e7,
  lower_storage_end_m3:5e6,transit_to_upper_end_m3:0,transit_to_lower_end_m3:0,upper_recycled_end_m3:0,natural_inflow_m3:100,rainfall_mm:0,
  poa_w_m2:0,air_temperature_c:20,upper_evaporation_m3:1,load_demand_w:{residential:1,commercial:1,industrial:1,agricultural:1,station_auxiliary:1,water_infrastructure:1},
  water_demand_m3:{environment:1,municipal:1,industrial:1,agricultural:1},hydro_unit_status:['standby','standby'],pump_unit_status:['standby','standby'],
  distribution_transformers_available:2,grid_outage:false});
 const input={schema_version:'1.0.0',simulation_run_id:'11111111-1111-4111-8111-111111111111',scenario_id:'SCN-001',as_of_step:23,
  dispatch_mode:'hybrid',history:Array.from({length:24},(_,i)=>row(i))};
 assert.ok(forecastInput.safeParse(input).success);
 assert.equal(forecastInput.safeParse({...input,as_of_step:24}).success,false,'history must end at cutoff');
 assert.equal(forecastInput.safeParse({...input,history:input.history.slice(1)}).success,false,'24 rows');
 assert.equal(forecastInput.safeParse({...input,history:[...input.history.slice(0,23),{...row(23),timestamp_utc:hour(24),interval_end_utc:hour(25)}]}).success,false,'contiguous');
 assert.equal(forecastInput.safeParse({...input,dispatch_mode:'manual'}).success,false,'manual needs fraction');
 assert.equal(forecastInput.safeParse({...input,history:[...input.history.slice(0,23),{...row(23),active_events:[]}]}).success,false,'no extra history fields');
});

test('AC load flow is an opt-in boolean and its summary is strictly typed',()=>{
 const request={schema_version:'1.0.0',scenario_id:'SCN-001',dispatch_mode:'hybrid',duration_hours:24,start_utc:'2025-04-17T00:00:00Z'};
 assert.ok(runRequest.safeParse(request).success);
 assert.ok(runRequest.safeParse({...request,ac_load_flow:true}).success);
 assert.equal(runRequest.safeParse({...request,ac_load_flow:'yes'}).success,false);
 const base={energy_wh:{},water_m3:{},storage_m3:{},steps_with_unserved_load:0,steps_with_water_shortfall:0,flags:[],reasons:[]};
 const ac={solver:'pandapower_newton_raphson_ac_verification',network_status:'provisional_screening_parameters_not_approved',steps_solved:20,steps_de_energised:4,
  steps_with_violations:1,steps_with_warnings:2,violation_counts:{transformer_overload:1},min_voltage_pu:0.96,max_voltage_pu:1.0,
  max_line_loading_fraction:0.3,max_transformer_loading_fraction:1.04,ac_losses_wh:1,simplified_losses_wh:2,ac_net_export_wh:-3,
  max_abs_pcc_delta_vs_simplified_w:4,max_abs_residual_active_w:0.001,max_abs_residual_reactive_var:0.002};
 assert.ok(simulationSummary.safeParse(base).success);
 assert.ok(simulationSummary.safeParse({...base,electrical_ac:ac}).success);
 assert.ok(simulationSummary.safeParse({...base,electrical_ac:{...ac,min_voltage_pu:null,max_voltage_pu:null}}).success);
 assert.equal(simulationSummary.safeParse({...base,electrical_ac:{...ac,unexpected:1}}).success,false);
 assert.equal(simulationSummary.safeParse({...base,electrical_ac:{...ac,steps_solved:-1}}).success,false);
});

test('hydraulic network is an opt-in boolean and its summary is strictly typed',()=>{
 const request={schema_version:'1.0.0',scenario_id:'SCN-009',dispatch_mode:'hybrid',duration_hours:24,start_utc:'2025-04-17T00:00:00Z'};
 assert.ok(runRequest.safeParse({...request,hydraulic_network:true,ac_load_flow:true}).success);
 assert.equal(runRequest.safeParse({...request,hydraulic_network:1}).success,false);
 const base={energy_wh:{},water_m3:{},storage_m3:{},steps_with_unserved_load:0,steps_with_water_shortfall:0,flags:[],reasons:[]};
 const hyd={solver:'wntr_steady_state_hydraulic_verification',network_status:'provisional_screening_parameters_not_approved',steps_solved:24,
  steps_with_violations:0,steps_with_warnings:0,violation_counts:{},min_service_pressure_m:24.4,max_service_pressure_m:39.4,
  max_velocity_m_s:1.0,max_required_lift_m:177.6,hydraulic_pumping_wh:5.6e7,simplified_pumping_wh:5.6e7,engine_pumping_wh:5.6e7,max_abs_pumping_delta_vs_engine_w:0.4,service_delivered_delta_m3:0,
  leakage_delta_m3:166.4,max_continuity_residual_m3_s:0};
 assert.ok(simulationSummary.safeParse({...base,hydraulic:hyd}).success);
 const {engine_pumping_wh:_e,max_abs_pumping_delta_vs_engine_w:_m,...preDr001}=hyd;
 assert.ok(simulationSummary.safeParse({...base,hydraulic:{...preDr001,simplified_pumping_wh:1.1e7}}).success,'pre-DR-001 stored summary');
 assert.equal(simulationSummary.safeParse({...base,hydraulic:{...hyd,extra:1}}).success,false);
 assert.equal(simulationSummary.safeParse({...base,hydraulic:{...hyd,max_required_lift_m:'high'}}).success,false);
});
