"""Validate before atomic publication. Bulk generated artifacts never enter git."""
import argparse
import hashlib
import importlib.metadata
import json
import os
import shutil
import tempfile
from pathlib import Path
import numpy as np
import pandas as pd
from shapely.geometry import shape,mapping
from .config import ROOT,DATA,read_config
from .geography import raster,conditioned_drainage,reservoir_curves,catchments,exchange,validate_catchment_drainage
from .registry import registry,VERSION
from .forcing import forcing

def _json_native(value):
    # NumPy scalars/arrays (e.g. validation booleans) must not abort failure reports.
    if isinstance(value,np.generic): return value.item()
    if isinstance(value,np.ndarray): return value.tolist()
    raise TypeError(f'Object of type {type(value).__name__} is not JSON serializable')

def write_json(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,sort_keys=True,indent=2,allow_nan=False,default=_json_native)+'\n',encoding='utf-8')

def fingerprint():
    files=sorted(DATA.glob('*.json'))+sorted((DATA/'config').glob('*.json'))+sorted((ROOT/'services/intelligence/app').glob('*.py'))+[ROOT/'services/intelligence/uv.lock']
    h=hashlib.sha256()
    for p in files:
        h.update(str(p.relative_to(ROOT)).replace('\\','/').encode());h.update(p.read_bytes())
    for pkg in ['numpy','pvlib','rasterio','pyproj','shapely','pyarrow']:
        h.update((pkg+importlib.metadata.version(pkg)).encode())
    return h.hexdigest()

def generate():
    base=ROOT/'data/generated';base.mkdir(parents=True,exist_ok=True)
    key=fingerprint(); final=base/('HG001-'+key[:16])
    if final.exists():
        manifest=json.loads((final/'manifest.json').read_text())
        if any(hashlib.sha256((final/p).read_bytes()).hexdigest()!=h for p,h in manifest['files'].items()):
            raise ValueError('Cached artifact checksum mismatch; publication stopped')
        write_json(base/'current.json',{'directory':final.name,'input_hash':key})
        return final
    staging=Path(tempfile.mkdtemp(prefix='.staging-'+key[:16]+'-',dir=base))
    z,_=raster(staging/'dem_regional.tif',30000,100)
    raster(staging/'dem_engineering.tif',20000,100)
    filled,downstream=conditioned_drainage(z)
    np.savez_compressed(staging/'drainage.npz',conditioned_elevation_m=filled,downstream_cell_index=downstream)
    drainage=validate_catchment_drainage(filled,downstream)
    if not drainage['passed']:
        write_json(staging/'failed-drainage.json',drainage)
        raise ValueError(f'Drainage acceptance failed: {drainage}')
    curves,errors=reservoir_curves(staging)
    pd.DataFrame(curves).to_parquet(staging/'reservoir_curves.parquet',index=False)
    cs=catchments()
    write_json(staging/'catchments.geojson',{'type':'FeatureCollection','features':[{**f,'geometry':exchange(f['geometry'])} for f in cs]})
    assets,connections,sensors=registry()
    for phase in range(1,5): write_json(staging/f'assets/phase-{phase:02}.json',[a for a in assets if a['phase_id']==phase])
    write_json(staging/'assets/connections.json',connections)
    write_json(staging/'assets/sensors.json',sensors)
    write_json(staging/'assets.geojson',{'type':'FeatureCollection','features':[{'type':'Feature','id':a['asset_id'],'geometry':exchange(a['geometry']),'properties':{k:v for k,v in a.items() if k not in ['geometry','ports']}} for a in assets]})
    weather,hydrology,hydro_validation=forcing()
    if not hydro_validation['screening_passed']:
        write_json(staging/'failed-hydrology.json',hydro_validation)
        raise ValueError(f'Normal runoff screening outside range: {hydro_validation["runoff_fraction"]}')
    weather.to_parquet(staging/'weather_hourly.parquet',index=False)
    hydrology.to_parquet(staging/'hydrology_hourly.parquet',index=False)
    hydrology[['timestamp_utc','subcatchment_id','rainfall_mm']].to_parquet(staging/'weather_subcatchment.parquet',index=False)
    daily=hydrology.assign(date=hydrology.timestamp_utc.str[:10]).groupby(['date','subcatchment_id'],as_index=False).agg(runoff_m3=('runoff_m3','sum'),rainfall_mm=('rainfall_mm','sum'))
    daily.to_parquet(staging/'hydrology_daily.parquet',index=False)
    files={p.relative_to(staging).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(staging.rglob('*')) if p.is_file() and not p.name.startswith('failed-')}
    manifest={'schema_version':'1.0.0','dataset_version':'HG001-inputs-v1.0.0','registry_version':VERSION,'case_id':'HG-001','seed':1001,
        'input_hash':key,'files':files,'counts':{'assets':len(assets),'connections':len(connections),'stations':20,'sensors':len(sensors),'weather':len(weather),'hydrology':len(hydrology)},
        'accepted':True,'provenance':'synthetic_generated','curve_calibration':errors,'drainage':drainage,'hydrology':hydro_validation,
        'crs':{'physical':'EPSG:32643','exchange':'EPSG:4326','vertical':'HG001-VD-01','ellipsoid_offset_m':None},
        'versions':{p:importlib.metadata.version(p) for p in ['numpy','pvlib','rasterio','pyproj','shapely','pyarrow']},
        'limitations':['Fictional prescribed catchment partitions; conditioned D8 verifies upper reachability, not surveyed delineation','Reservoir curves calibrated from 5 m samples; regional/engineering DEM 100 m','Nominal hydraulic routes and equipment placement, not construction design','Vertical ellipsoid offset unresolved; display must label synthetic heights']}
    write_json(staging/'manifest.json',manifest)
    os.replace(staging,final)
    # Publish pointer only after all artifacts passed; os.replace is atomic on same filesystem.
    write_json(base/'current.pending.json',{'directory':final.name,'input_hash':key})
    os.replace(base/'current.pending.json',base/'current.json')
    return final

if __name__=='__main__':
    print(generate())
