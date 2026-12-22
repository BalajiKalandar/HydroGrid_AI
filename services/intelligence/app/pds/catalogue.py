"""HG-PDS v1.0 dataset catalogue — the single machine-readable source for schemas, the data dictionary,
templates and validation. Served at GET /pds/catalogue; the API and web consume it from there.

Requirement codes: R required, C conditional (rule in `condition`), O optional.
Column `required`: True, False or 'conditional' (rule in the column's `condition`).
Units follow §3.1: SI base units, efficiencies as fractions 0–1, timestamps ISO 8601 UTC.
"""

SCHEMA_VERSION = '1.0.0'
KIT_ROOT = 'HydroGrid_Project_Data_Kit_v1'
PROVENANCE = ['synthetic', 'measured', 'estimated', 'derived']
PHASES = [1, 2, 3, 4]

ASSET_TYPES = {
    # asset_type: (phase, engine role or None, description)
    'catchment': (1, 'catchment', 'Land catchment or sub-catchment draining to the upper reservoir'),
    'reservoir': (1, 'reservoir', 'Reservoir; upper/lower role given in reservoirs.csv'),
    'dam': (1, None, 'Dam structure (descriptive)'),
    'spillway': (1, None, 'Spillway (descriptive)'),
    'intake': (1, None, 'Upper intake'),
    'outlet': (1, None, 'Environmental release outlet'),
    'hydropower_plant': (2, 'hydro_plant', 'Hydro station (aggregate)'),
    'penstock': (2, 'penstock', 'Penstock from upper intake to turbines'),
    'turbine': (2, 'turbine', 'Hydro turbine unit'),
    'generator': (2, 'generator', 'Synchronous generator coupled to a turbine'),
    'solar_plant': (2, 'solar_plant', 'Floating solar plant (aggregate)'),
    'solar_block': (2, 'solar_block', 'Floating solar block'),
    'inverter': (2, 'inverter', 'Solar inverter'),
    'substation': (3, None, 'Substation (descriptive container)'),
    'bus': (3, 'bus', 'Electrical bus'),
    'transformer': (3, 'transformer', 'Power transformer'),
    'transmission_line': (3, 'line', 'Overhead line or cable'),
    'grid_connection': (3, 'grid', 'Point of common coupling'),
    'feeder': (3, 'feeder', 'Distribution feeder'),
    'switchgear': (3, None, 'Breaker or switch'),
    'electrical_load': (3, 'load', 'Aggregated electrical load'),
    'pump_station': (4, None, 'Pump station (descriptive container)'),
    'pump': (4, 'pump', 'Pump; category in pumps.csv'),
    'pipeline': (4, 'pipe', 'Pipeline; detail in pipes.csv'),
    'treatment_plant': (4, 'treatment', 'Water or wastewater treatment plant'),
    'service_tank': (4, 'tank', 'Service reservoir / tank'),
    'water_node': (4, 'node', 'Hydraulic junction'),
    'demand_zone': (4, 'demand_zone', 'Municipal, industrial or agricultural demand zone'),
    'monitoring_station': (0, None, 'Monitoring station hosting sensors'),
}


def col(name, type_, unit=None, required=True, minimum=None, maximum=None, enum=None, description='', example=None,
        condition=None, references=None, exclusive_minimum=None):
    out = {'name': name, 'type': type_, 'unit': unit, 'required': required, 'description': description}
    for k, v in (('minimum', minimum), ('maximum', maximum), ('exclusive_minimum', exclusive_minimum), ('enum', enum),
                 ('example', example), ('condition', condition), ('references', references)):
        if v is not None:
            out[k] = v
    return out


ID = lambda name, ref=None, desc='', required=True, example=None: col(
    name, 'string', required=required, references=ref, description=desc, example=example)
TS = col('timestamp_utc', 'timestamp', description='ISO 8601 UTC, start of interval', example='2025-06-01T00:00:00Z')
EFF = lambda name, desc, required=True, example=None: col(name, 'number', 'fraction', required, exclusive_minimum=0,
                                                         maximum=1, description=desc, example=example)
POS = lambda name, unit, desc, required=True, example=None, condition=None: col(
    name, 'number', unit, required, exclusive_minimum=0, description=desc, example=example, condition=condition)
NONNEG = lambda name, unit, desc, required=True, example=None, condition=None: col(
    name, 'number', unit, required, minimum=0, description=desc, example=example, condition=condition)
STATUS = col('normal_status', 'enum', enum=['in_service', 'out_of_service'], description='Normal operating status',
             example='in_service')
PROV = col('data_provenance', 'enum', enum=PROVENANCE, description='Where the values came from', example='synthetic')


def ds(path, phase, requirement, fmt, description, columns=None, condition=None, keys=None, geometry=None,
       time_series=False, engine_use=None, json_schema=None):
    return {'dataset_id': path.split('/')[-1].split('.')[0], 'path': path, 'phase_id': phase,
            'requirement': requirement, 'format': fmt, 'description': description, 'columns': columns or [],
            'condition': condition, 'primary_key': keys or [], 'geometry': geometry, 'time_series': time_series,
            'engine_use': engine_use, 'json_schema': json_schema}


A = 'assets.asset_id'
DATASETS = [
    # ---- 00 common ----------------------------------------------------------------------------------------
    ds('manifest.json', 0, 'R', 'json', 'Package manifest: project identity, CRS, timezone, enabled phases, dataset list and hashes.',
       engine_use='Project identity and conventions', json_schema={
           'required': ['schema_version', 'project_code', 'project_name', 'data_mode', 'timezone', 'geographic_crs',
                        'engineering_crs', 'vertical_datum', 'enabled_phases', 'simulation_step_seconds'],
           'properties': {
               'schema_version': {'const': SCHEMA_VERSION},
               'project_code': {'type': 'string', 'pattern': r'^[A-Z]{2,4}-\d{3}$'},
               'project_name': {'type': 'string', 'minLength': 1, 'maxLength': 120},
               'data_mode': {'enum': ['synthetic', 'measured', 'mixed']},
               'timezone': {'type': 'string', 'description': 'IANA zone, display only'},
               'geographic_crs': {'const': 'EPSG:4326'},
               'engineering_crs': {'type': 'string', 'pattern': r'^EPSG:\d{4,5}$'},
               'vertical_datum': {'type': 'string'},
               'enabled_phases': {'type': 'array', 'items': {'enum': PHASES}},
               'simulation_step_seconds': {'const': 3600},
               'datasets': {'type': 'array', 'description': 'Optional: [{path, schema_version, data_provenance, sha256}]'}}}),
    ds('README.md', 0, 'R', 'markdown', 'Kit documentation (free text; not parsed for engineering values).'),
    ds('00_common/assets.csv', 0, 'R', 'table', 'Asset registry: every physical asset with a project-unique ID.', keys=['asset_id'],
       engine_use='Registry, GIS, engine role assignment', columns=[
           ID('asset_id', desc='Project-unique ID (letters, digits, - and _)', example='UR-01'),
           col('asset_name', 'string', description='Human readable name', example='Upper reservoir'),
           col('asset_type', 'enum', enum=list(ASSET_TYPES), description='See data dictionary asset types', example='reservoir'),
           col('phase_id', 'integer', minimum=0, maximum=4, description='1 watershed, 2 generation, 3 electrical, 4 water, 0 monitoring', example=1),
           ID('parent_asset_id', A, 'Containing asset, if any', required=False),
           col('longitude_deg', 'number', 'deg', minimum=-180, maximum=180, description='WGS84 longitude', example=73.42),
           col('latitude_deg', 'number', 'deg', minimum=-90, maximum=90, description='WGS84 latitude', example=18.51),
           col('elevation_m', 'number', 'm', 'conditional', condition='Required for reservoirs, pumps, turbines, tanks, treatment plants and water nodes', description='Ground elevation above the declared vertical datum'),
           col('operational_status', 'enum', enum=['planned', 'in_service', 'out_of_service', 'decommissioned'], example='in_service'),
           PROV]),
    ds('00_common/connections.csv', 0, 'R', 'table', 'Directed connections between assets.', keys=['connection_id'],
       engine_use='Topology checks (L5) and role resolution', columns=[
           ID('connection_id', example='C-001'), ID('from_asset_id', A), ID('to_asset_id', A),
           col('connection_type', 'enum', enum=['hydraulic', 'electrical', 'mechanical', 'monitoring', 'containment']),
           col('relationship', 'string', required=False, description='Free-text qualifier, e.g. feeds, drains_to'),
           col('direction', 'enum', enum=['directed', 'bidirectional'], example='directed'),
           ID('network_asset_id', A, 'Pipe or line asset carrying the connection', required=False)]),
    ds('00_common/study_area.geojson', 0, 'R', 'geojson', 'Study area boundary (one Polygon/MultiPolygon, WGS84).',
       geometry=['Polygon', 'MultiPolygon'], engine_use='GIS framing, spatial checks (L4)'),
    ds('00_common/sensors.csv', 0, 'O', 'table', 'Sensor registry.', keys=['sensor_id'], columns=[
        ID('sensor_id'), ID('asset_id', A, 'Monitored asset'), ID('station_id', A, 'Monitoring station', required=False),
        col('metric', 'enum', enum=['storage', 'level', 'flow', 'pressure', 'power', 'voltage', 'loading', 'temperature',
                                     'irradiance', 'rainfall', 'vibration', 'soil_moisture']),
        col('unit', 'string', example='m3/s'), POS('sampling_interval_s', 's', 'Sampling interval'),
        col('expected_min', 'number', required=False), col('expected_max', 'number', required=False), PROV]),
    ds('00_common/monitoring_stations.csv', 0, 'O', 'table', 'Monitoring stations.', keys=['station_id'], columns=[
        ID('station_id', A), col('station_name', 'string'), col('longitude_deg', 'number', 'deg', minimum=-180, maximum=180),
        col('latitude_deg', 'number', 'deg', minimum=-90, maximum=90)]),
    ds('00_common/assumptions.json', 0, 'C', 'json', 'Provisional engineering assumptions; each needs explicit approval before a run.',
       condition='Required when any engine parameter is not supplied by another dataset', engine_use='Fills engine parameters only after approval',
       json_schema={'type': 'array', 'items': {'required': ['parameter', 'value', 'unit', 'justification'],
                                               'properties': {'parameter': {'type': 'string'}, 'value': {},
                                                              'unit': {'type': 'string'}, 'justification': {'type': 'string'},
                                                              'approved': {'type': 'boolean'}, 'version': {'type': 'string'}}}}),
    # ---- 01 watershed -------------------------------------------------------------------------------------
    ds('01_watershed/dem.tif', 1, 'R', 'geotiff', 'Digital elevation model (single band, metres, declared CRS and NoData).',
       engine_use='Terrain display, elevation consistency (L4)'),
    ds('01_watershed/catchments.geojson', 1, 'R', 'geojson', 'Catchment polygons; property catchment_id matches assets.csv.',
       geometry=['Polygon', 'MultiPolygon'], engine_use='Catchment area'),
    ds('01_watershed/catchment_parameters.csv', 1, 'R', 'table', 'Rainfall-runoff parameters per catchment.', keys=['catchment_id'],
       engine_use='Hydrology model', columns=[
           ID('catchment_id', A), POS('area_m2', 'm2', 'Catchment area', example=150e6),
           EFF('runoff_coefficient', 'Event runoff coefficient (screening reference only; the engine computes runoff)', required=False, example=0.45),
           POS('soil_capacity_mm', 'mm', 'Soil moisture capacity', example=150),
           POS('infiltration_rate_mm_h', 'mm/h', 'Infiltration capacity', example=8),
           POS('surface_response_hours', 'h', 'Surface routing time constant', example=6),
           POS('groundwater_recession_days', 'd', 'Baseflow recession constant', example=45),
           EFF('groundwater_percolation_fraction_per_day', 'Soil-to-groundwater percolation per day', required=False),
           col('deep_loss_fraction_per_day', 'number', '1/d', False, minimum=0, maximum=1, description='Regional groundwater loss per day')]),
    ds('01_watershed/rivers.geojson', 1, 'O', 'geojson', 'Drainage lines (display only).', geometry=['LineString', 'MultiLineString']),
    ds('01_watershed/weather.csv', 1, 'R', 'table', 'Hourly weather per catchment.', keys=['timestamp_utc', 'catchment_id'], time_series=True,
       engine_use='Rainfall and temperature climatology for forcing', columns=[
           TS, ID('catchment_id', A), NONNEG('rainfall_mm', 'mm', 'Rainfall in the interval'),
           col('air_temperature_c', 'number', 'degC', minimum=-60, maximum=60),
           col('relative_humidity_pct', 'number', '%', required=False, minimum=0, maximum=100),
           NONNEG('wind_speed_m_s', 'm/s', 'Wind speed', required=False),
           NONNEG('evaporation_mm', 'mm', 'Reference evaporation in the interval', required=False)]),
    ds('01_watershed/reservoirs.csv', 1, 'R', 'table', 'Reservoir capacities and operating limits.', keys=['asset_id'],
       engine_use='Reservoir storage model', columns=[
           ID('asset_id', A), col('reservoir_role', 'enum', enum=['upper', 'lower'], example='upper'),
           POS('capacity_m3', 'm3', 'Full supply storage', example=1e8), POS('min_storage_m3', 'm3', 'Dead storage', example=1e7),
           POS('initial_storage_m3', 'm3', 'Default initial storage', example=6e7),
           col('crest_elevation_m', 'number', 'm', required=False), NONNEG('max_spillway_flow_m3_s', 'm3/s', 'Spillway capacity', required=False),
           NONNEG('environmental_release_m3_s', 'm3/s', 'Mandatory environmental release', example=0.5),
           POS('normal_min_storage_m3', 'm3', 'Lower bound of the normal operating band'),
           POS('normal_max_storage_m3', 'm3', 'Upper bound of the normal operating band'),
           POS('pumping_cutoff_storage_m3', 'm3', 'Storage above which pumping into (upper) or out of (lower) stops'),
           col('flood_elevation_m', 'number', 'm', required=False, description='Flood warning elevation')]),
    ds('01_watershed/reservoir_curves.csv', 1, 'R', 'table', 'Elevation-area-storage curve points (≥3 per reservoir, strictly increasing).',
       keys=['reservoir_id', 'elevation_m'], engine_use='Fitted stage-storage relation', columns=[
           ID('reservoir_id', A), col('elevation_m', 'number', 'm'), NONNEG('area_m2', 'm2', 'Water surface area'),
           NONNEG('storage_m3', 'm3', 'Stored volume')]),
    ds('01_watershed/reservoir_inflow.csv', 1, 'C', 'table', 'External inflow series.', condition='Required when simulation_config.inflow_source = external',
       keys=['timestamp_utc', 'reservoir_id'], time_series=True, columns=[TS, ID('reservoir_id', A), NONNEG('inflow_m3_s', 'm3/s', 'Mean inflow')]),
    ds('01_watershed/historical_reservoir_levels.csv', 1, 'O', 'table', 'Observed levels (reference only; no calibration).',
       keys=['timestamp_utc', 'reservoir_id'], time_series=True, columns=[TS, ID('reservoir_id', A), col('level_m', 'number', 'm')]),
    # ---- 02 generation ------------------------------------------------------------------------------------
    ds('02_generation/hydropower_plants.csv', 2, 'R', 'table', 'Hydro stations.', keys=['asset_id'], columns=[
        ID('asset_id', A), ID('upper_reservoir_id', A), ID('lower_reservoir_id', A), ID('bus_id', '03_electrical/buses.asset_id', 'Connection bus'),
        POS('installed_capacity_w', 'W', 'Sum of unit ratings', example=12e6)]),
    ds('02_generation/turbines.csv', 2, 'R', 'table', 'Turbine units (supported: exactly 2).', keys=['asset_id'], engine_use='Hydro model',
       columns=[ID('asset_id', A), ID('plant_id', A), col('turbine_type', 'enum', enum=['francis', 'kaplan', 'pelton', 'other']),
                POS('rated_power_w', 'W', 'Electrical rating', example=6e6), POS('rated_head_m', 'm', 'Net rated head', example=48),
                POS('min_head_m', 'm', 'Minimum operating head', example=30), POS('max_head_m', 'm', 'Maximum operating head', example=80),
                POS('rated_flow_m3_s', 'm3/s', 'Rated flow', example=15), POS('min_flow_m3_s', 'm3/s', 'Minimum stable flow', example=6),
                POS('max_flow_m3_s', 'm3/s', 'Maximum flow', example=15),
                EFF('efficiency_fraction', 'Turbine hydraulic efficiency only (generator separate)', example=0.9),
                EFF('generator_efficiency_fraction', 'Generator efficiency', example=0.96)]),
    ds('02_generation/turbine_efficiency.csv', 2, 'C', 'table', 'Efficiency points.', condition='Optional detail; engine uses constant efficiency',
       keys=['asset_id', 'flow_m3_s'], columns=[ID('asset_id', A), NONNEG('flow_m3_s', 'm3/s', 'Flow'), EFF('efficiency_fraction', 'Efficiency')]),
    ds('02_generation/penstocks.csv', 2, 'R', 'table', 'Penstocks.', keys=['asset_id'], engine_use='Hydro head loss', columns=[
        ID('asset_id', A), ID('from_asset_id', A), ID('to_asset_id', A), POS('length_m', 'm', 'Length'), POS('diameter_m', 'm', 'Inner diameter', required=False),
        NONNEG('head_loss_m_at_reference', 'm', 'Head loss at reference flow', example=2),
        POS('reference_flow_m3_s', 'm3/s', 'Reference flow for the loss', example=30)]),
    ds('02_generation/penstocks.geojson', 2, 'C', 'geojson', 'Penstock routes.', condition='Recommended for GIS display', geometry=['LineString']),
    ds('02_generation/solar_blocks.geojson', 2, 'R', 'geojson', 'FPV block footprints; property asset_id.', geometry=['Polygon']),
    ds('02_generation/solar_modules.csv', 2, 'R', 'table', 'Module configuration per block (supported: 1–10 blocks).', keys=['solar_block_id'],
       engine_use='Solar model', columns=[
           ID('solar_block_id', A), col('module_type', 'string'), col('module_count', 'integer', minimum=1),
           POS('module_rated_power_w', 'W', 'STC rating', example=625),
           col('temperature_coefficient_per_c', 'number', '1/degC', minimum=-0.01, maximum=0, example=-0.003),
           col('tilt_deg', 'number', 'deg', minimum=0, maximum=90, example=10), col('azimuth_deg', 'number', 'deg', minimum=0, maximum=360, example=180)]),
    ds('02_generation/inverters.csv', 2, 'R', 'table', 'Inverters.', keys=['asset_id'], engine_use='Solar AC limit', columns=[
        ID('asset_id', desc='Network element ID (may also appear in assets.csv)'), ID('solar_block_id', A), POS('ac_rating_w', 'W', 'AC rating'), EFF('efficiency_fraction', 'Inverter efficiency'),
        ID('bus_id', '03_electrical/buses.asset_id')]),
    ds('02_generation/solar_weather.csv', 2, 'R', 'table', 'Hourly plane-of-array or GHI irradiance and temperature.', keys=['timestamp_utc'],
       time_series=True, engine_use='Solar resource climatology', columns=[
           TS, NONNEG('ghi_w_m2', 'W/m2', 'Global horizontal irradiance'), col('air_temperature_c', 'number', 'degC', minimum=-60, maximum=60),
           NONNEG('wind_speed_m_s', 'm/s', 'Wind speed', required=False)]),
    ds('02_generation/generation_history.csv', 2, 'O', 'table', 'Measured generation (reference only).', keys=['timestamp_utc', 'asset_id'],
       time_series=True, columns=[TS, ID('asset_id', A), col('power_w', 'number', 'W'), col('energy_wh', 'number', 'Wh', required=False)]),
    # ---- 03 electrical ------------------------------------------------------------------------------------
    ds('03_electrical/buses.csv', 3, 'R', 'table', 'Buses.', keys=['asset_id'], columns=[
        ID('asset_id', desc='Network element ID (may also appear in assets.csv)'), POS('nominal_voltage_v', 'V', 'Nominal voltage', example=11000),
        col('bus_role', 'enum', enum=['grid', 'pooling', 'regional', 'distribution', 'terminal'], example='pooling',
            description='grid = PCC slack; terminal = transformer primary node')]),
    ds('03_electrical/transformers.csv', 3, 'R', 'table', 'Transformers (supported: 1 main + 2 distribution).', keys=['asset_id'],
       engine_use='Grid limits', columns=[
           ID('asset_id', A), ID('hv_bus_id', '03_electrical/buses.asset_id'), ID('lv_bus_id', '03_electrical/buses.asset_id'), col('transformer_role', 'enum', enum=['main', 'distribution']),
           POS('rated_capacity_va', 'VA', 'Rating'), POS('hv_voltage_v', 'V', 'HV voltage'), POS('lv_voltage_v', 'V', 'LV voltage'),
           POS('impedance_pct', '%', 'Short-circuit impedance', required='conditional', condition='Required for AC verification'),
           NONNEG('resistance_pct', '%', 'Resistance', required=False), NONNEG('no_load_loss_w', 'W', 'No-load loss', required=False),
           NONNEG('no_load_current_pct', '%', 'Magnetising current', required=False), STATUS]),
    ds('03_electrical/transmission_lines.csv', 3, 'R', 'table', 'Lines.', keys=['asset_id'], columns=[
        ID('asset_id', desc='Network element ID (may also appear in assets.csv)'), ID('from_bus_id', '03_electrical/buses.asset_id'), ID('to_bus_id', '03_electrical/buses.asset_id'), POS('length_m', 'm', 'Length'),
        NONNEG('resistance_ohm_per_km', 'ohm/km', 'Resistance'), NONNEG('reactance_ohm_per_km', 'ohm/km', 'Reactance'),
        NONNEG('capacitance_nf_per_km', 'nF/km', 'Capacitance', required=False), POS('max_current_a', 'A', 'Thermal limit')]),
    ds('03_electrical/electrical_loads.csv', 3, 'R', 'table', 'Aggregated loads by category.', keys=['asset_id'], engine_use='Demand categories',
       columns=[ID('asset_id', desc='Network element ID (may also appear in assets.csv)'), ID('bus_id', '03_electrical/buses.asset_id'),
                col('category', 'enum', enum=['residential', 'commercial', 'industrial', 'agricultural', 'station_auxiliary', 'water_infrastructure',
                                               'return_pump', 'water_distribution_pumping', 'irrigation_pumping'],
                    description='The last three are computed by the engine from flow and lift: leave their power columns empty'),
                POS('average_active_power_w', 'W', 'Design-day average', required='conditional', condition='Required for profiled categories'),
                POS('peak_active_power_w', 'W', 'Design-day peak', required='conditional', condition='Required for profiled categories'),
                col('peak_hour_local', 'number', 'h', 'conditional', minimum=0, maximum=24, condition='Required for profiled categories'),
                col('power_factor', 'number', '-', exclusive_minimum=0, maximum=1, example=0.95),
                col('priority', 'integer', required=False, minimum=1, maximum=9, description='Informational; shedding follows dispatch_config.load_shed_order')]),
    ds('03_electrical/electrical_demand.csv', 3, 'R', 'table', 'Hourly demand per load.', keys=['timestamp_utc', 'load_id'], time_series=True,
       engine_use='Daily demand profile per category', columns=[
           TS, ID('load_id', '03_electrical/electrical_loads.asset_id'), NONNEG('active_power_w', 'W', 'Active power'), col('reactive_power_var', 'number', 'var', required=False)]),
    ds('03_electrical/grid_connection.json', 3, 'R', 'json', 'Point of common coupling and exchange limits.', engine_use='Import/export limits',
       json_schema={'required': ['asset_id', 'bus_id', 'import_limit_w', 'export_limit_w', 'frequency_hz'],
                    'properties': {'asset_id': {'type': 'string'}, 'bus_id': {'type': 'string'},
                                   'import_limit_w': {'type': 'number', 'minimum': 0}, 'export_limit_w': {'type': 'number', 'minimum': 0},
                                   'frequency_hz': {'enum': [50, 60]}, 'power_factor_target': {'type': 'number'},
                                   'voltage_min_pu': {'type': 'number'}, 'voltage_max_pu': {'type': 'number'},
                                   'loading_warning_fraction': {'type': 'number'}, 'loading_limit_fraction': {'type': 'number'}}}),
    ds('03_electrical/electrical_network.geojson', 3, 'C', 'geojson', 'Line routes.', condition='Recommended for GIS display', geometry=['LineString']),
    ds('03_electrical/switchgear.csv', 3, 'C', 'table', 'Switchgear.', condition='Required when switching devices are modelled', keys=['asset_id'],
       columns=[ID('asset_id', A), ID('from_asset_id', A), ID('to_asset_id', A), col('normal_state', 'enum', enum=['closed', 'open'])]),
    ds('03_electrical/electrical_telemetry.csv', 3, 'O', 'table', 'Measured electrical telemetry.', time_series=True,
       columns=[TS, ID('sensor_id', '00_common/sensors.sensor_id'), col('value', 'number'), col('unit', 'string')]),
    # ---- 04 water -----------------------------------------------------------------------------------------
    ds('04_water_distribution/water_nodes.csv', 4, 'R', 'table', 'Hydraulic nodes.', keys=['asset_id'], columns=[
        ID('asset_id', desc='Network element ID (may also appear in assets.csv)'), col('elevation_m', 'number', 'm'),
        col('node_role', 'enum', enum=['reservoir_source', 'clearwell', 'treatment_inlet', 'tank_inlet', 'tank', 'demand', 'irrigation_offtake', 'junction']),
        ID('served_asset_id', A, 'Asset this node belongs to (reservoir, plant, tank or zone)', required='conditional'),
        NONNEG('required_residual_pressure_m', 'm', 'Minimum residual head at the node', required=False),
        col('fixed_head_m', 'number', 'm', 'conditional', condition='Required for clearwell nodes')]),
    ds('04_water_distribution/pipes.csv', 4, 'R', 'table', 'Pipes.', keys=['asset_id'], engine_use='Dynamic lift and friction (DR-001)', columns=[
        ID('asset_id', desc='Network element ID (may also appear in assets.csv)'), ID('from_node_id', '04_water_distribution/water_nodes.asset_id'), ID('to_node_id', '04_water_distribution/water_nodes.asset_id'), POS('length_m', 'm', 'Length'), POS('diameter_m', 'm', 'Inner diameter'),
        col('roughness_model', 'enum', enum=['hazen_williams']), POS('roughness_coefficient', '-', 'Hazen-Williams C', example=120),
        NONNEG('minor_loss_coefficient', '-', 'Sum of minor loss K', required=False), STATUS]),
    ds('04_water_distribution/pipelines.geojson', 4, 'C', 'geojson', 'Pipe routes.', condition='Recommended for GIS display', geometry=['LineString']),
    ds('04_water_distribution/pumps.csv', 4, 'R', 'table', 'Pumps (supported: exactly 2 return pumps).', keys=['asset_id'], engine_use='Pumping energy',
       columns=[ID('asset_id', A), ID('from_node_id', '04_water_distribution/water_nodes.asset_id', required=False), ID('to_node_id', '04_water_distribution/water_nodes.asset_id', required=False),
                col('pump_category', 'enum', enum=['return', 'raw', 'treated', 'irrigation']),
                POS('rated_power_w', 'W', 'Motor rating'), POS('rated_head_m', 'm', 'Rated head'), POS('rated_flow_m3_s', 'm3/s', 'Rated flow'),
                POS('max_flow_m3_s', 'm3/s', 'Maximum flow'), EFF('efficiency_fraction', 'Pump hydraulic efficiency'),
                EFF('motor_efficiency_fraction', 'Motor efficiency', required='conditional'),
                EFF('drive_efficiency_fraction', 'Drive efficiency', required='conditional'), STATUS]),
    ds('04_water_distribution/pump_curves.csv', 4, 'C', 'table', 'Pump curve points.', condition='Optional detail; engine uses rated point',
       keys=['asset_id', 'flow_m3_s'], columns=[ID('asset_id', A), NONNEG('flow_m3_s', 'm3/s', 'Flow'), POS('head_m', 'm', 'Head'),
                                                  EFF('efficiency_fraction', 'Efficiency', required=False)]),
    ds('04_water_distribution/treatment_plants.csv', 4, 'R', 'table', 'Treatment plants.', keys=['asset_id'], engine_use='Treatment capacity and energy',
       columns=[ID('asset_id', A), col('plant_role', 'enum', enum=['municipal_water', 'industrial_water', 'municipal_wastewater', 'industrial_wastewater']),
                POS('capacity_m3_day', 'm3/d', 'Input capacity'), NONNEG('specific_energy_wh_m3', 'Wh/m3', 'Specific energy', required=False),
                EFF('recovery_fraction', 'Output/input', required=False),
                POS('design_output_m3_day', 'm3/d', 'Design treated output', required='conditional', condition='Required for water plants')]),
    ds('04_water_distribution/service_tanks.csv', 4, 'C', 'table', 'Service tanks.', condition='Required when demand zones are served via tanks',
       keys=['asset_id'], columns=[ID('asset_id', A), col('service', 'enum', enum=['municipal', 'industrial']), col('elevation_m', 'number', 'm'),
                                   POS('capacity_m3', 'm3', 'Capacity'), NONNEG('initial_volume_m3', 'm3', 'Initial volume'),
                                   ID('zone_id', A, 'Zone supplied'), col('operating_head_m', 'number', 'm', description='Hydraulic grade at operating level'),
                                   EFF('target_fraction', 'Refill target as a fraction of capacity', required=False),
                                   col('reserve_fraction', 'number', 'fraction', False, minimum=0, maximum=1, description='Emergency reserve')]),
    ds('04_water_distribution/demand_zones.csv', 4, 'R', 'table', 'Demand zones (supported: 4 municipal, 1 industrial, 1–5 agricultural).',
       keys=['asset_id'], engine_use='Population, service efficiencies and zone counts', columns=[
           ID('asset_id', A), col('demand_category', 'enum', enum=['municipal', 'industrial', 'agricultural']),
           col('population', 'integer', '-', 'conditional', minimum=0, condition='Required for municipal zones'),
           col('households', 'integer', '-', 'conditional', minimum=0, condition='Required for municipal zones'),
           col('facility_count', 'integer', '-', 'conditional', minimum=1, condition='Required for industrial zones'),
           POS('area_m2', 'm2', 'Irrigated area', required='conditional', condition='Required for agricultural zones'),
           EFF('distribution_efficiency_fraction', 'Delivered / withdrawn (irrigation efficiency for agricultural zones)')]),
    ds('04_water_distribution/water_demand.csv', 4, 'R', 'table', 'Hourly water demand.', keys=['timestamp_utc', 'demand_node_id', 'demand_category'],
       time_series=True, engine_use='Daily delivered volumes per category', columns=[
           TS, ID('demand_node_id', A), col('demand_category', 'enum', enum=['municipal', 'industrial', 'agricultural']),
           NONNEG('demand_m3_s', 'm3/s', 'Mean delivered demand')]),
    ds('04_water_distribution/irrigation_zones.geojson', 4, 'C', 'geojson', 'Irrigation polygons; property asset_id.',
       condition='Required when agricultural demand is present', geometry=['Polygon', 'MultiPolygon']),
    ds('04_water_distribution/return_pumping.json', 4, 'R', 'json', 'Return pumping configuration.', engine_use='Return pump limits',
       json_schema={'required': ['pump_ids', 'pipeline_id', 'from_reservoir_id', 'to_reservoir_id', 'nominal_head_m', 'delay_steps'],
                    'properties': {'pump_ids': {'type': 'array'}, 'pipeline_id': {'type': 'string'}, 'from_reservoir_id': {'type': 'string'},
                                   'to_reservoir_id': {'type': 'string'}, 'nominal_head_m': {'type': 'number'},
                                   'head_loss_m_at_reference': {'type': 'number'}, 'reference_flow_m3_s': {'type': 'number'},
                                   'delay_steps': {'type': 'integer', 'minimum': 0, 'maximum': 3},
                                   'min_head_m': {'type': 'number'}, 'max_head_m': {'type': 'number'}}}),
    ds('04_water_distribution/water_telemetry.csv', 4, 'O', 'table', 'Measured water telemetry.', time_series=True,
       columns=[TS, ID('sensor_id', '00_common/sensors.sensor_id'), col('value', 'number'), col('unit', 'string')]),
    # ---- 05 telemetry -------------------------------------------------------------------------------------
    ds('05_telemetry/telemetry.csv', 0, 'O', 'table', 'Measured observations (kept separate from simulated data).', time_series=True,
       keys=['timestamp_utc', 'sensor_id', 'metric'], columns=[
           TS, ID('sensor_id', '00_common/sensors.sensor_id'), col('metric', 'string'), col('value', 'number'), col('unit', 'string'),
           col('quality', 'enum', enum=['good', 'suspect', 'bad', 'missing'])]),
    ds('05_telemetry/fault_history.csv', 0, 'O', 'table', 'Fault records.', columns=[
        ID('fault_id'), ID('asset_id', A), col('start_utc', 'timestamp'), col('end_utc', 'timestamp', required=False),
        col('fault_type', 'string'), col('description', 'string', required=False)]),
    ds('05_telemetry/maintenance_history.csv', 0, 'O', 'table', 'Maintenance records.', columns=[
        ID('work_order_id'), ID('asset_id', A), col('date_utc', 'timestamp'), col('activity', 'string'), col('notes', 'string', required=False)]),
    # ---- 06/07 knowledge ----------------------------------------------------------------------------------
    ds('06_documents/document_index.csv', 0, 'C', 'table', 'Document metadata.', condition='Required when documents are included', keys=['document_id'],
       columns=[ID('document_id'), ID('asset_id', A, required=False), col('phase_id', 'integer', minimum=0, maximum=4),
                col('file_path', 'string', example='06_documents/om_manual.pdf'), col('document_type', 'string'), col('revision', 'string'),
                col('effective_date', 'timestamp', required=False), col('approval_status', 'enum', enum=['draft', 'approved', 'superseded']), PROV]),
    ds('07_inspection/inspection_index.csv', 0, 'C', 'table', 'Inspection image metadata.', condition='Required when images are included',
       keys=['image_id'], columns=[ID('image_id'), ID('asset_id', A), col('file_path', 'string'), col('captured_utc', 'timestamp'),
                                   col('inspection_type', 'string'), PROV]),
    # ---- 08 simulation ------------------------------------------------------------------------------------
    ds('08_simulation/simulation_config.json', 0, 'R', 'json', 'Default simulation window and solver flags.', engine_use='Run defaults',
       json_schema={'required': ['default_start_utc', 'default_duration_hours', 'inflow_source'],
                    'properties': {'default_start_utc': {'type': 'string'}, 'default_duration_hours': {'type': 'integer', 'minimum': 1, 'maximum': 72},
                                   'inflow_source': {'enum': ['calculated', 'external']}, 'ac_load_flow': {'type': 'boolean'},
                                   'hydraulic_network': {'type': 'boolean'}, 'seed': {'type': 'integer'},
                                   'weather_year': {'const': 2025, 'description': 'T1 engines simulate the 2025 calendar'}}}),
    ds('08_simulation/initial_conditions.json', 0, 'R', 'json', 'Initial reservoir and tank state.', json_schema={
        'required': ['upper_storage_m3', 'lower_storage_m3'],
        'properties': {'upper_storage_m3': {'type': 'number'}, 'lower_storage_m3': {'type': 'number'},
                       'tank_initial_fraction': {'type': 'number', 'minimum': 0, 'maximum': 1}}}),
    ds('08_simulation/dispatch_config.json', 0, 'R', 'json', 'Dispatch constraints and priorities.', engine_use='Dispatch policy',
       json_schema={'required': ['default_mode', 'load_shed_order'],
                    'properties': {'default_mode': {'enum': ['water_priority', 'grid_priority', 'hybrid', 'manual']},
                                   'load_shed_order': {'type': 'array'}, 'hybrid_storage_band_m3': {'type': 'number'},
                                   'hybrid_pump_fraction_at_target': {'type': 'number', 'minimum': 0, 'maximum': 1},
                                   'seasonal_upper_target_m3': {'type': 'array', 'minItems': 12, 'maxItems': 12}}}),
    ds('08_simulation/scenarios.json', 0, 'R', 'json', 'Reusable scenario templates (events reference project asset IDs).',
       json_schema={'type': 'array', 'items': {'required': ['scenario_id', 'name', 'duration_hours'],
                                               'properties': {'scenario_id': {'pattern': r'^SCN-\d{3}$'}, 'template': {'type': 'string'}}}}),
    ds('08_simulation/events.csv', 0, 'C', 'table', 'Asset-targeted events for scenarios.', condition='Required when scenarios reference events',
       keys=['event_id'], columns=[
           ID('event_id'), col('scenario_id', 'string'),
           col('event_type', 'enum', enum=['turbine_trip', 'pump_trip', 'grid_outage', 'transformer_outage', 'pipeline_leak']),
           ID('target_asset_id', A), col('start_hour', 'integer', minimum=0), col('duration_hours', 'integer', minimum=1),
           NONNEG('leak_m3_s', 'm3/s', 'Leak magnitude', required='conditional', condition='Required for pipeline_leak (0 < x ≤ 0.1)')]),
]

BY_PATH = {d['path']: d for d in DATASETS}

# Tested topology limits (T1). Anything outside is rejected by L6 readiness, never silently adapted.
TOPOLOGY_LIMITS = {
    'reservoirs': {'upper': 1, 'lower': 1},
    # T2 (feature D): 1-4 identical turbines and 1-4 identical return pumps; other counts stay fixed.
    'turbines': {'min': 1, 'max': 4},
    'return_pumps': {'min': 1, 'max': 4},
    'solar_blocks': {'min': 1, 'max': 10},
    'main_transformers': {'min': 1, 'max': 1},
    'distribution_transformers': {'min': 2, 'max': 2},
    'municipal_zones': {'min': 4, 'max': 4},
    'industrial_zones': {'min': 1, 'max': 1},
    'agricultural_zones': {'min': 1, 'max': 5},
    'treatment_plants': ['municipal_water', 'industrial_water', 'municipal_wastewater', 'industrial_wastewater'],
}

LIMITS = {
    'max_file_bytes': 50 * 1024 * 1024,
    'max_zip_bytes': 100 * 1024 * 1024,
    'max_zip_entries': 500,
    'max_uncompressed_bytes': 400 * 1024 * 1024,
    'max_compression_ratio': 100,
    'max_table_rows': 500_000,
    'max_xlsx_sheets': 60,
    'allowed_extensions': ['csv', 'xlsx', 'json', 'geojson', 'tif', 'tiff', 'pdf', 'md', 'txt', 'jpg', 'jpeg', 'png', 'zip'],
}


def catalogue():
    return {'schema_version': SCHEMA_VERSION, 'kit_root': KIT_ROOT, 'provenance': PROVENANCE,
            'asset_types': {k: {'phase_id': p, 'engine_role': r, 'description': d} for k, (p, r, d) in ASSET_TYPES.items()},
            'datasets': DATASETS, 'topology_limits': TOPOLOGY_LIMITS, 'limits': LIMITS,
            'validation_layers': {'L1': 'File', 'L2': 'Schema', 'L3': 'Quality', 'L4': 'Spatial', 'L5': 'Engineering', 'L6': 'Readiness'}}
