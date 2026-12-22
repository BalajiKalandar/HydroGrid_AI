"""Representative registry; immutable UUIDv5 identities and explicit physical ports."""
import math
from uuid import UUID,uuid5
from shapely.geometry import Point,Polygon,mapping,shape
from .config import load_case,read_config,active_bundle,bundle_key
from .geography import utm,terrain,CENTERS,catchments,basin_radius,exchange

NAMESPACE=UUID(read_config('geography.json')['uuid_namespace'])
VERSION='HG001-assets-v1.0.0'
_NS={}

def identity(key):
    """Stable UUIDv5 per (project namespace, case, slot code); the built-in HG-001 identities are unchanged."""
    k=bundle_key()
    if k not in _NS:
        geo=read_config('geography.json'); _NS[k]=(UUID(geo['uuid_namespace']),geo.get('case_id','HG-001'))
    ns,case=_NS[k]
    return str(uuid5(ns,f'{case}/'+key))

def registry():
    b=active_bundle()
    if b is not None:
        r=read_config('registry.json')
        return r['assets'],r['connections'],r['sensors']
    return _hg001_registry()

def _hg001_registry():
    c=load_case(); assets=[]; edges=[]
    def add(phase,code,name,x,y,kind='equipment',parent=None,design=None,geom=None):
        full=f'HG001-P{phase}-{code}'
        ports=[]  # Populate only actual connection ports after resolving the graph.
        a=dict(asset_id=identity(full),asset_code=full,case_id='HG-001',phase_id=phase,
            parent_asset_id=identity(parent) if parent else None,asset_type=kind,name=name,
            geometry=geom or {'type':'Point','coordinates':utm(x,y)},horizontal_crs='EPSG:32643',
            elevation_m=float(terrain(x,y)),vertical_datum_id='HG001-VD-01',design_parameters=design or {},
            criticality='high' if kind in ['reservoir','turbine','pump','transformer'] else 'medium',
            model_ref=None,simulation_ref=full,provenance='synthetic_generated',schema_version='1.0.0',dataset_version=VERSION,ports=ports)
        assets.append(a)
        if parent: connect(parent,full,'contains')
        return full
    def connect(source,target,kind='hydraulic_connects'):
        domains={'hydraulic_connects':'water','electrical_connects':'power','mechanical_connects':'shaft','monitors':'signal'}
        prefix=domains.get(kind)
        edges.append(dict(connection_id=identity(f'{kind}/{source}/{target}'),source_asset_id=identity(source),
            source_port_id=prefix+'_out' if prefix else None,target_asset_id=identity(target),target_port_id=prefix+'_in' if prefix else None,
            connection_type=kind,directionality='directed',design_parameters={'routing':'provisional_waypoints'},provenance='synthetic_generated'))
    upper=add(1,'RES001','Upper reservoir',*CENTERS['upper'],kind='reservoir',design={'capacity_m3':1e8},geom=mapping(Point(*utm(*CENTERS['upper'])).buffer(basin_radius(1e8,c['upper']),quad_segs=64)))
    lower=add(1,'RES002','Lower reservoir',*CENTERS['lower'],kind='reservoir',design={'capacity_m3':1e7},geom=mapping(Point(*utm(*CENTERS['lower'])).buffer(basin_radius(1e7,c['lower']),quad_segs=64)))
    cat=add(1,'CAT001','Fictional land catchment',-4500,6500,kind='catchment',design={'area_m2':150e6,'aggregation_only':True})
    for i,f in enumerate(catchments()):
        code=add(1,f'SCT{i+1:03}',f'Subcatchment {i+1}',-4500,6000,kind='catchment',parent=cat,design={'area_m2':f['properties']['target_area_m2']},geom=f['geometry']); connect(code,upper)
    for i,(x,y) in enumerate([(-3300,0),(5100,-1500)]):
        add(1,f'DAM{i+1:03}',f'Conceptual dam {i+1}',x,y,parent=upper if i==0 else lower)
        spill=add(1,f'SPW{i+1:03}',f'Spillway {i+1}',x,y+50,kind='spillway')
        connect(upper if i==0 else lower,spill)
        if i==0: connect(spill,lower)
    intake=add(1,'INT001','Upper intake',-3600,0)
    penstock=add(1,'PST001','Aggregate penstock route',0,-500,kind='pipe',geom={'type':'LineString','coordinates':[utm(-3600,0),utm(-2000,-300),utm(2500,-1000),utm(4300,-1500)]},design={'max_flow_m3_s':30,'hydraulic_loss_reference_m':2})
    env=add(1,'OUT001','Environmental downstream outlet',6500,-2000)
    connect(upper,intake);connect(intake,penstock);connect(lower,env)
    hps=add(2,'HPS001','Hydro station',4300,-1500,kind='facility',design={'aggregation_only':True})
    generators=[]; turbines=[]
    for i in range(2):
        t=add(2,f'TRB{i+1:03}',f'Francis turbine {i+1}',4300+i*40,-1500,kind='turbine',parent=hps,design={'rated_power_w':6e6,'max_flow_m3_s':15})
        g=add(2,f'GEN{i+1:03}',f'Synchronous generator {i+1}',4300+i*40,-1450,parent=hps,design={'voltage_v':11000})
        connect(penstock,t);connect(t,lower);connect(t,g,'mechanical_connects');generators.append(g);turbines.append(t)
    spp=add(2,'SPP001','Floating solar plant',-4500,0,kind='facility',design={'dc_capacity_w':1e7,'ac_capacity_w':8e6,'aggregation_only':True})
    solar=[]
    for i in range(10):
        x=-4750+(i%5)*110; y=-150+(i//5)*180
        geom=mapping(Polygon([utm(x,y),utm(x+100,y),utm(x+100,y+150),utm(x,y+150),utm(x,y)]))
        solar.append(add(2,f'FPV{i+1:03}',f'FPV block {i+1}',x,y,kind='solar',parent=spp,design={'dc_capacity_w':1e6,'ac_capacity_w':800000},geom=geom))
    sub=add(3,'SUB001','Pooling substation',4600,-1300,kind='facility')
    bus=add(3,'BUS001','11 kV pooling bus',4600,-1300,kind='bus',parent=sub,design={'voltage_v':11000})
    bus33=add(3,'BUS002','33 kV regional bus',5000,-1600,kind='bus',design={'voltage_v':33000})
    trf=add(3,'TRF001','Main transformer',4800,-1400,kind='transformer',design={'rating_va':30e6})
    pcc=add(3,'GRD001','Grid point of connection',8000,-1000,kind='grid',design={'import_limit_w':15e6,'export_limit_w':25e6})
    connect(bus,trf,'electrical_connects');connect(trf,bus33,'electrical_connects');connect(bus33,pcc,'electrical_connects')
    for source in generators+solar: connect(source,bus,'electrical_connects')
    for i in range(2):
        t=add(3,f'TRF{i+2:03}',f'Distribution transformer {i+1}',5600+i*500,-2500,kind='transformer',design={'rating_va':10e6})
        connect(bus33,t,'electrical_connects')
    feeders=[]
    for i in range(3):
        f=add(3,f'FDR{i+1:03}',f'Representative feeder {i+1}',5400+i*300,-2300,kind='feeder');connect(bus,f,'electrical_connects');feeders.append(f)
    rps=add(4,'RPS001','Return pumping station',4700,-1500,kind='facility',design={'aggregation_only':True})
    pipe=add(4,'RPL001','Dedicated return pipeline',0,-700,kind='pipe',geom={'type':'LineString','coordinates':[utm(4700,-1500),utm(2500,-1800),utm(-2000,-800),utm(-4500,0)]},design={'max_flow_m3_s':20,'delay_steps':1})
    pumps=[]
    for i in range(2):
        p=add(4,f'PMP{i+1:03}',f'Return pump {i+1}',4700+i*40,-1500,kind='pump',parent=rps,design={'rated_power_w':5e6,'max_flow_m3_s':10})
        connect(lower,p);connect(p,pipe);connect(feeders[i],p,'electrical_connects');pumps.append(p)
    connect(pipe,upper)
    plants={}
    for i,(code,name,cap) in enumerate([('WTP001','Municipal treatment',10000),('ITP001','Industrial treatment',8000),('STP001','Municipal wastewater',8000),('ETP001','Industrial wastewater',6000)]):
        plants[code]=add(4,code,name,5500+i*200,-2800,kind='treatment',design={'capacity_m3_day':cap})
        if i<2: connect(lower,plants[code])
        connect(feeders[2],plants[code],'electrical_connects')
    zones=[]
    for i in range(4):
        x=5500+(i%2)*900; y=-4000-(i//2)*1000
        tank=add(4,f'SRV{i+1:03}',f'Municipal service tank {i+1}',x,y+100,kind='tank',design={'capacity_m3':1000})
        zone=add(4,f'MZN{i+1:03}',f'Municipal zone {i+1}',x,y,kind='consumer',design={'population':12500},geom=mapping(Point(*utm(x,y)).buffer(350,quad_segs=8)))
        connect(plants['WTP001'],tank);connect(tank,zone);connect(zone,plants['STP001']);connect(feeders[2],zone,'electrical_connects');zones.append(zone)
    tank=add(4,'SRV005','Industrial service tank',7600,-3500,kind='tank',design={'capacity_m3':2000})
    industrial=add(4,'IND001','Ten industrial facilities (aggregate)',7600,-4000,kind='consumer',design={'facility_count':10})
    connect(plants['ITP001'],tank);connect(tank,industrial);connect(industrial,plants['ETP001']);connect(feeders[2],industrial,'electrical_connects')
    for i in range(5):
        x=3500+i*1100;y=-7800
        zone=add(4,f'AZN{i+1:03}',f'Agricultural zone {i+1}',x,y,kind='consumer',design={'area_m2':4e6},geom=mapping(Polygon([utm(x-500,y-2000),utm(x+500,y-2000),utm(x+500,y+2000),utm(x-500,y+2000),utm(x-500,y-2000)])))
        connect(lower,zone);connect(feeders[2],zone,'electrical_connects')
    targets={1:[('MST001',cat),('MST012',upper),('MST013',lower),('MST018',intake),('MST020',env)],
        2:[('MST001',turbines[0]),('MST002',turbines[1]),('MST003',generators[0]),('MST009',solar[0]),('WST001',spp)],
        3:[('MST001',bus),('MST003',trf),('MST004',pcc),('MST005','HG001-P3-TRF002'),('MST018',feeders[0])],
        4:[('MST001',pumps[0]),('MST002',pumps[1]),('MST007',pipe),('MST020',zones[0]),('MST024',industrial)]}
    sensors=[]
    for phase,items in targets.items():
        for station_code,target in items:
            parent=next(a for a in assets if a['asset_code']==target)
            centroid=shape(parent['geometry']).centroid
            from .geography import E0,N0
            station=add(phase,station_code,f'Monitor {parent["name"]}',centroid.x-E0,centroid.y-N0,kind='monitoring_station')
            connect(station,target,'monitors')
            metrics={1:[('storage','m3'),('level','m'),('flow','m3/s')],2:[('power','W'),('temperature','degC'),('vibration','mm/s')],3:[('voltage','V'),('power','W'),('loading','fraction')],4:[('flow','m3/s'),('pressure','m'),('power','W')]}[phase]
            if station_code=='WST001' or (phase==2 and station_code=='MST009'):
                metrics=[('irradiance','W/m2'),('temperature','degC'),('power','W')]
            if phase==1 and station_code=='MST001':
                metrics=[('rainfall','mm'),('temperature','degC'),('soil_moisture','fraction')]
            elif phase==1 and station_code in ['MST018','MST020']:
                metrics=[('flow','m3/s'),('pressure','m'),('temperature','degC')]
            for metric,unit in metrics:
                sensors.append({'sensor_id':identity(station+'/'+metric),'station_asset_id':identity(station),'monitored_asset_id':identity(target),'metric_code':metric,'unit':unit,'sampling_interval_s':3600,'provenance':'synthetic_assumed','schema_version':'1.0.0'})
    by_id={a['asset_id']:a for a in assets}
    domains={'water':'hydraulic','power':'electrical','shaft':'mechanical','signal':'monitoring'}
    for edge in edges:
        for side in ['source','target']:
            p=edge[side+'_port_id']
            if p:
                a=by_id[edge[side+'_asset_id']]
                if p not in {v['port_id'] for v in a['ports']}:
                    a['ports'].append({'port_id':p,'domain':domains[p.split('_')[0]]})
    validate(assets,edges,sensors)
    return assets,edges,sensors

def identity_digest(assets,edges,sensors):
    """Float-free hash of immutable identities and topology; geometry is excluded so library rounding cannot mask ID drift."""
    from .config import canonical_sha256
    return canonical_sha256({
        'assets':sorted((a['asset_id'],a['asset_code'],a['parent_asset_id'] or '',a['asset_type']) for a in assets),
        'connections':sorted((e['connection_id'],e['source_asset_id'],e['source_port_id'] or '',e['target_asset_id'],e['target_port_id'] or '',e['connection_type']) for e in edges),
        'sensors':sorted((s['sensor_id'],s['station_asset_id'],s['monitored_asset_id'],s['metric_code'],s['unit']) for s in sensors)})

def summary(assets,edges,sensors):
    count=lambda items,key: {k:sum(1 for i in items if i[key]==k) for k in sorted({i[key] for i in items})}
    return {'assets':len(assets),'connections':len(edges),'sensors':len(sensors),
        'monitoring_stations':sum(1 for a in assets if a['asset_type']=='monitoring_station'),
        'assets_by_phase':{str(k):v for k,v in count(assets,'phase_id').items()},
        'connections_by_type':count(edges,'connection_type')}

def validate(assets,edges,sensors):
    from .contracts import Asset,Connection
    for a in assets: Asset.model_validate(a)
    for e in edges: Connection.model_validate(e)
    by_id={a['asset_id']:a for a in assets}
    if not 60<=len(assets)<=100 or len(by_id)!=len(assets): raise ValueError('Representative count/identity failed')
    if len({a['asset_code'] for a in assets})!=len(assets): raise ValueError('Duplicate code')
    for a in assets:
        if not shape(a['geometry']).is_valid: raise ValueError('Invalid geometry')
        seen={a['asset_id']}; parent=a['parent_asset_id']
        while parent:
            if parent in seen or parent not in by_id: raise ValueError('Invalid parent hierarchy')
            seen.add(parent);parent=by_id[parent]['parent_asset_id']
    for e in edges:
        for side in ['source','target']:
            a=by_id[e[side+'_asset_id']]
            if e[side+'_port_id'] is not None and e[side+'_port_id'] not in {p['port_id'] for p in a['ports']}: raise ValueError('Missing port')
        if e['connection_type'].endswith('_connects'):
            domain=e['connection_type'].split('_')[0]
            for side in ['source','target']:
                if not any(p['port_id']==e[side+'_port_id'] and p['domain']==domain for p in by_id[e[side+'_asset_id']]['ports']):
                    raise ValueError('Physical port domain mismatch')
    if len(sensors)!=60 or len({s['sensor_id'] for s in sensors})!=60: raise ValueError('Sensor inventory failed')
    for s in sensors:
        if s['station_asset_id'] not in by_id or s['monitored_asset_id'] not in by_id: raise ValueError('Sensor target missing')
