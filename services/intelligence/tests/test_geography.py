import json
from pathlib import Path
import numpy as np
import pytest
from shapely.geometry import shape,Point
from app.geography import catchments,TO_UTM,TO_WGS,E0,N0,conditioned_drainage,reservoir_curves,basin_radius,CENTERS,utm
from app.registry import registry,identity,validate,identity_digest,summary
from app.config import load_case,read_config
from app.forcing import hydrology_step,weather,forcing
from app.generate import write_json

def test_registry_identity_topology_and_ratings():
    assets,edges,sensors=registry()
    assert len(assets)==84
    assert len([a for a in assets if a['asset_type']=='monitoring_station'])==20
    assert len(sensors)==60
    assert registry()==(assets,edges,sensors)
    assert all(a['asset_id']==identity(a['asset_code']) for a in assets)
    assert sum(a['design_parameters'].get('rated_power_w',0) for a in assets if a['asset_type']=='turbine')==12e6
    assert sum(a['design_parameters'].get('rated_power_w',0) for a in assets if a['asset_type']=='pump')==10e6
    assert sum(a['design_parameters'].get('dc_capacity_w',0) for a in assets if a['asset_type']=='solar')==10e6
    c=load_case(); permanent=Point(*utm(*CENTERS['upper'])).buffer(basin_radius(1e7,c['upper']),quad_segs=64)
    assert all(permanent.contains(shape(a['geometry'])) for a in assets if a['asset_type']=='solar')
    bad=assets.copy();bad[0]={**assets[0],'parent_asset_id':assets[0]['asset_id']}
    with pytest.raises(ValueError): validate(bad,edges,sensors)

def test_catchment_areas_and_crs():
    cs=catchments()
    assert sum(shape(f['geometry']).area for f in cs)==pytest.approx(150e6,rel=.001)
    assert TO_WGS.transform(E0,N0)==pytest.approx((73.45,18.5),abs=1e-8)
    for f in cs: assert shape(f['geometry']).area==pytest.approx(f['properties']['target_area_m2'],rel=.001)

def test_physical_dem_not_mutated_by_conditioning():
    dem=np.array([[10.,9.,8.],[9.,0.,7.],[8.,7.,6.]])
    original=dem.copy();filled,down=conditioned_drainage(dem)
    assert np.array_equal(dem,original)
    assert filled[1,1]>=6
    assert filled.ravel()[down[1,1]]<filled[1,1]

def test_connected_reservoir_curve_calibration(tmp_path):
    records,errors=reservoir_curves(tmp_path)
    for name in ['upper','lower']:
        rows=[r for r in records if r['reservoir']==name]
        assert all(b['storage_m3']>=a['storage_m3'] for a,b in zip(rows,rows[1:]))
        assert max(v['storage_relative_error'] for v in errors[name])<.01
        assert max(v['area_relative_error'] for v in errors[name])<.05

def test_no_rain_still_releases_stored_runoff():
    state=(np.ones(5)*50,np.ones(5)*100,np.ones(5)*10)
    after,q,et,deep,residual=hydrology_step(np.zeros(5),0,state)
    assert np.all(q>0)
    assert np.max(np.abs(residual))<1e-8
    assert all(np.all(s>=0) for s in after)

def test_weather_monthly_conservation_and_night():
    w=weather(2025)
    assert len(w)==8760
    from app.config import read_config
    for month,target in enumerate(read_config('config/weather.json')['monthly_rainfall_mm'],1):
        assert w[w.timestamp_utc.str[5:7]==f'{month:02}'].rainfall_mm.sum()==pytest.approx(target)
    assert np.all(w.poa_w_m2>=0)
    assert w[w.ghi_w_m2==0].poa_w_m2.max()==0
    assert w.reference_et_mm.sum()==pytest.approx(1200)
    assert w.equals(weather(2025))

def test_registry_matches_committed_manifest():
    assets,edges,sensors=registry()
    manifest=read_config('assets/registry-manifest.json')
    assert manifest['accepted'] is True and manifest['status'] == 'accepted_representative_mvp'
    assert summary(assets,edges,sensors)==manifest['counts']
    assert identity_digest(assets,edges,sensors)==manifest['identity_sha256']

def test_normal_year_runoff_screening_and_annual_water_balance():
    w,h,v=forcing()
    assert len(h)==43800 and h.subcatchment_id.nunique()==5
    assert v['screening_passed'] is True
    assert .30<=v['runoff_fraction']<=.55
    assert h.residual_mm.abs().max()<1e-8
    assert (h[['soil_mm','groundwater_mm','routing_mm','runoff_m3']]>=0).all().all()
    # Independent annual closure in m3: rain - ET - deep loss - runoff == change in stores.
    areas=np.array(read_config('geography.json')['subcatchment_area_targets_m2'])
    stores=lambda s: float(sum(np.asarray(x)@areas for x in s)/1000)
    change=stores(v['final_stores_mm'])-stores(v['initial_stores_mm'])
    residual=v['rainfall_m3']-v['actual_et_m3']-v['deep_loss_m3']-v['runoff_m3']-change
    assert abs(residual)<=max(.01,1e-9*v['rainfall_m3'])
    assert v['runoff_m3']==pytest.approx(h.runoff_m3.sum())

def test_failure_reports_serialize_numpy_values(tmp_path):
    path=tmp_path/'failed.json'
    write_json(path,{'passed':np.False_,'fraction':np.float64(.7),'stores':np.zeros(2)})
    assert json.loads(path.read_text())=={'passed':False,'fraction':.7,'stores':[0.0,0.0]}
