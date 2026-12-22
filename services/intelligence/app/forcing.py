"""Seeded forcing and mass-conserving warmup; no observed or forecast truth claims.

Project bundles may carry uploaded full-year 2025 hourly weather and solar series (config/forcing_series.json);
those are used as given for the run year. The warm-up year is always synthetic, calibrated to the monthly climatology."""
import hashlib
import numpy as np
import pandas as pd
import pvlib
from .config import active_bundle, read_config


def uploaded_series():
    """Uploaded hourly series of the active project bundle, or None (built-in HG-001, or incomplete coverage)."""
    b = active_bundle()
    return (b or {}).get('config/forcing_series.json')

def rng(name):
    base=read_config('config/weather.json').get('seed',1001)
    seed=int.from_bytes(hashlib.sha256((f'{base}/'+name).encode()).digest()[:8],'little')
    return np.random.Generator(np.random.PCG64(seed))

def weather(year):
    cfg=read_config('config/weather.json'); geo=read_config('geography.json')
    t=pd.date_range(f'{year}-01-01',f'{year+1}-01-01',freq='h',inclusive='left',tz='UTC')
    r=rng(f'weather/{year}'); rain=np.zeros(len(t))
    for month,target in enumerate(cfg['monthly_rainfall_mm'],1):
        idx=np.flatnonzero(t.month==month)
        storm=r.gamma(.8,1,len(idx))*(r.random(len(idx))<(.30 if 6<=month<=9 else .08))
        if storm.sum()==0: storm[0]=1
        rain[idx]=target*storm/storm.sum()
    s=uploaded_series() if year==2025 else None
    ws,ss=(s or {}).get('weather'),(s or {}).get('solar')
    if ws:
        areas=np.array(geo['subcatchment_area_targets_m2'],dtype=float)
        rain=np.average(np.array(ws['rainfall_mm_by_catchment'],dtype=float),axis=0,weights=areas)
    location=pvlib.location.Location(geo['anchor_lon_lat'][1],geo['anchor_lon_lat'][0],altitude=geo.get('solar_site_altitude_m',600),tz='UTC')
    midpoint=t+pd.Timedelta(minutes=30)
    pos=location.get_solarposition(midpoint)
    clear=location.get_clearsky(midpoint,model='ineichen')
    cloud=np.clip(.83-.07*rain-r.uniform(0,.15,len(t)),.15,1)
    ghi=np.array(ss['ghi_w_m2'],dtype=float) if ss else clear.ghi.to_numpy()*cloud
    # Decompose using pvlib ERBS rather than inventing AC or irradiance solver results.
    irradiance=pvlib.irradiance.erbs(ghi,pos.apparent_zenith.to_numpy(),midpoint.dayofyear.to_numpy())
    night=pos.apparent_zenith.to_numpy()>=90
    dni=np.where(night,0,irradiance['dni']); dhi=np.where(night,0,irradiance['dhi']); ghi=np.where(night,0,ghi)
    sol=read_config('case.json')['solar']
    poa=pvlib.irradiance.get_total_irradiance(sol['tilt_deg'],sol['azimuth_deg'],pos.apparent_zenith.to_numpy(),pos.azimuth.to_numpy(),dni,ghi,dhi)['poa_global']
    hour=(t.hour.to_numpy()+6)%24
    temp=24+4*np.sin(2*np.pi*(t.dayofyear.to_numpy()-50)/365)+5*np.sin(2*np.pi*(hour-9)/24)-np.minimum(rain,8)*.2
    rh=np.clip(65+rain*3+15*np.cos(2*np.pi*hour/24),35,100)
    wind=1.5+r.uniform(0,2,len(t))
    if ws:
        temp=np.array(ws['air_temperature_c'],dtype=float)
        if ws.get('relative_humidity_pct'): rh=np.array(ws['relative_humidity_pct'],dtype=float)
        if ws.get('wind_speed_m_s'): wind=np.array(ws['wind_speed_m_s'],dtype=float)
    # Solar cell temperature and wind come from the solar resource file when it is uploaded.
    cell_temp=np.array(ss['air_temperature_c'],dtype=float) if ss else temp
    cell_wind=np.array(ss['wind_speed_m_s'],dtype=float) if ss and ss.get('wind_speed_m_s') else wind
    # FAO56 hourly reference ET, normalized to the explicit annual synthetic design target.
    es=.6108*np.exp(17.27*temp/(temp+237.3)); ea=es*rh/100
    delta=4098*es/(temp+237.3)**2; pressure=101.3*((293-.0065*600)/293)**5.26; gamma=.000665*pressure
    rs=ghi*.0036; clear_rs=clear.ghi.to_numpy()*.0036
    ratio=np.clip(np.divide(rs,clear_rs,out=np.full(len(t),.5),where=clear_rs>0),.3,1)
    longwave=4.903e-9/24*(temp+273.16)**4*(.34-.14*np.sqrt(ea))*(1.35*ratio-.35)
    net=.77*rs-longwave
    et=np.maximum(0,(.408*delta*net+gamma*37/(temp+273)*wind*(es-ea))/(delta+gamma*(1+.34*wind)))
    et*=cfg['annual_reference_et_mm']/et.sum()
    if ws and ws.get('reference_et_mm'):
        et=np.array(ws['reference_et_mm'],dtype=float)  # uploaded evaporation is used as given, not renormalised
    return pd.DataFrame({'timestamp_utc':t.strftime('%Y-%m-%dT%H:%M:%SZ'),'rainfall_mm':rain,'temperature_c':cell_temp,
        'relative_humidity_fraction':rh/100,'wind_m_s':cell_wind,'pressure_pa':pressure*1000,'ghi_w_m2':ghi,'dni_w_m2':dni,'dhi_w_m2':dhi,'poa_w_m2':np.maximum(0,poa),
        'reference_et_mm':et,'open_water_evap_mm':et*1.1,'provenance':'project_upload' if (ws or ss) else 'synthetic_generated'})

def hydrology_step(rain,et,state,config=None):
    q=config or read_config('config/hydrology.json')
    soil,ground,route=[np.array(v,dtype=float,copy=True) for v in state]
    before=soil+ground+route
    infiltration=np.minimum(rain,np.minimum(q['infiltration_rate_mm_h'],np.maximum(0,q['soil_capacity_mm']-soil)))
    surface=rain-infiltration;soil+=infiltration
    eta=np.minimum(soil,et);soil-=eta
    recharge=soil*q['groundwater_percolation_fraction_per_day']/24;soil-=recharge;ground+=recharge
    base=ground*(1-np.exp(-1/(24*q['groundwater_recession_days'])));ground-=base
    deep=ground*q['deep_loss_fraction_per_day']/24;ground-=deep
    route+=surface+base
    discharge=route*(1-np.exp(-1/q['surface_response_hours']));route-=discharge
    residual=before+rain-eta-deep-discharge-soil-ground-route
    if np.max(np.abs(residual))>1e-8: raise ValueError('Hydrology conservation failed')
    return (soil,ground,route),discharge,eta,deep,residual

def forcing():
    geo=read_config('geography.json'); wcfg=read_config('config/weather.json')
    hydro_config=read_config('config/hydrology.json')
    areas=np.array(geo['subcatchment_area_targets_m2']);factors=np.array(wcfg['subcatchment_rain_factors'])
    factors/=np.average(factors,weights=areas)
    n=len(areas)
    state=(np.full(n,75.),np.full(n,50.),np.zeros(n))
    warm=weather(2024)
    for row in warm.itertuples(index=False):
        state,*_=hydrology_step(row.rainfall_mm*factors,row.reference_et_mm,state,hydro_config)
    initial=[v.tolist() for v in state]
    w=weather(2025);records=[];total_runoff=0.;total_rain=0.;total_et=0.;total_deep=0.
    ws=(uploaded_series() or {}).get('weather')
    by_catchment=np.array(ws['rainfall_mm_by_catchment'],dtype=float) if ws else None
    if by_catchment is not None and by_catchment.shape!=(n,len(w)):
        raise ValueError('Uploaded rainfall series does not match the sub-catchments')
    for step,row in enumerate(w.itertuples(index=False)):
        rainfall=by_catchment[:,step] if by_catchment is not None else row.rainfall_mm*factors
        state,discharge,eta,deep,residual=hydrology_step(rainfall,row.reference_et_mm,state,hydro_config)
        for i in range(n):
            volume=float(discharge[i]*areas[i]/1000)
            records.append(dict(step_index=step,timestamp_utc=row.timestamp_utc,subcatchment_id=f'SCT{i+1:03}',rainfall_mm=float(rainfall[i]),runoff_m3=volume,
                actual_et_mm=float(eta[i]),deep_loss_mm=float(deep[i]),soil_mm=float(state[0][i]),groundwater_mm=float(state[1][i]),routing_mm=float(state[2][i]),residual_mm=float(residual[i]),provenance='calculated'))
            total_runoff+=volume;total_rain+=float(rainfall[i]*areas[i]/1000)
            total_et+=float(eta[i]*areas[i]/1000);total_deep+=float(deep[i]*areas[i]/1000)
    fraction=float(total_runoff/total_rain)
    # Native Python types only: this dict is written to JSON manifests and failure reports.
    return w,pd.DataFrame(records),{'warmup_hours':len(warm),'initial_stores_mm':initial,'final_stores_mm':[v.tolist() for v in state],
        'rainfall_m3':total_rain,'runoff_m3':total_runoff,'actual_et_m3':total_et,'deep_loss_m3':total_deep,
        'runoff_fraction':fraction,'runoff_screening_range':[.30,.55],
        'screening_passed':bool(.30<=fraction<=.55),'et_method':'FAO56_hourly_normalized_to_design_annual_reference_ET',
        'solar_method':'pvlib_Ineichen_ERBS_isotropic_POA','calibrated_to_real_data':False,
        'forcing_source':{'weather':'project_upload_hourly' if ws else 'synthetic_from_monthly_climatology',
                          'solar':'project_upload_ghi_ERBS_POA' if (uploaded_series() or {}).get('solar') else 'clear_sky_with_synthetic_cloud',
                          'warmup':'synthetic_from_monthly_climatology'}}
