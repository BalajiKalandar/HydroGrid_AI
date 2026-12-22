"""Procedural fictional geography. UTM is authoritative; display heights are synthetic."""
import heapq
import math
import numpy as np
import rasterio
from rasterio.transform import from_origin
from pyproj import Transformer
from shapely.geometry import Polygon, Point, mapping
from shapely.ops import transform
from .config import load_case, read_config, stage_m

GEO = read_config('geography.json')
TO_UTM = Transformer.from_crs(4326,32643,always_xy=True)
TO_WGS = Transformer.from_crs(32643,4326,always_xy=True)
E0,N0 = TO_UTM.transform(*GEO['anchor_lon_lat'])
CENTERS = {'upper':(-4500.0,0.0),'lower':(4500.0,-1500.0)}

def utm(x,y): return [E0+x,N0+y]

def exchange(geometry):
    from shapely.geometry import shape
    return mapping(transform(TO_WGS.transform,shape(geometry)))

def basin_radius(storage,reservoir):
    return math.sqrt(2*reservoir['volume_coefficient_m']*(stage_m(storage,reservoir)-reservoir['bottom_elevation_m'])/math.pi)

def terrain(x,y):
    c=load_case()
    x,y=np.asarray(x),np.asarray(y)
    r=np.hypot(x-CENTERS['upper'][0],y-CENTERS['upper'][1])
    # Hillslopes toward upper basin; lower valley lies east, beyond upper catchment.
    z=np.minimum(1100.,605+np.maximum(0,r-1184)*.05)
    z=np.where(x>3000, np.minimum(z,550+.015*np.abs(y+1500)+.012*np.abs(x-4500)),z)
    for name,(cx,cy) in CENTERS.items():
        q=c[name]; rr=np.hypot(x-cx,y-cy)
        bowl=q['bottom_elevation_m']+math.pi*rr**2/(2*q['volume_coefficient_m'])
        z=np.where(rr<=800,np.minimum(z,bowl),z) if name=='lower' else np.minimum(z,bowl)
    # Explicit conceptual spill corridor: upper flood sill to lower full level.
    # This is terrain connectivity, not a certified hydraulic spill rating.
    ax,ay=-3316.,0.; bx,by=4500.,-1500.
    f=np.clip(((x-ax)*(bx-ax)+(y-ay)*(by-ay))/((bx-ax)**2+(by-ay)**2),0,1)
    distance=np.hypot(x-(ax+f*(bx-ax)),y-(ay+f*(by-ay)))
    corridor=605+f*(stage_m(1e7,c['lower'])-605)+distance*.4
    z=np.minimum(z,corridor)
    # Lower spill/environment discharge has a real downhill route to the domain
    # boundary; otherwise priority flood would create a false 676 m inland lake.
    t=np.clip((x-4500)/10500,0,1)
    downstream=stage_m(1e7,c['lower'])+t*(400-stage_m(1e7,c['lower']))
    downstream+=np.hypot(x-(4500+t*10500),y+1500)*.4
    z=np.minimum(z,downstream)
    return np.maximum(400,z)

def catchments():
    c=load_case(); cx,cy=CENTERS['upper']
    inner=basin_radius(121e6,c['upper'])
    # Upstream land lies west of the upper reservoir. The east side is reserved
    # for the spill corridor and lower basin, not counted as upper land catchment.
    outer=math.sqrt(inner**2+2*150e6/math.pi)
    result=[]; angle=math.pi/2
    for i,area in enumerate(GEO['subcatchment_area_targets_m2']):
        end=angle+math.pi*area/150e6
        arc=np.linspace(angle,end,121)
        ring=[utm(cx+outer*math.cos(a),cy+outer*math.sin(a)) for a in arc]
        ring += [utm(cx+inner*math.cos(a),cy+inner*math.sin(a)) for a in arc[::-1]]
        ring.append(ring[0]); poly=Polygon(ring)
        result.append({'type':'Feature','geometry':mapping(poly),'properties':{'subcatchment_id':f'SCT{i+1:03}',
            'target_area_m2':area,'area_m2':poly.area,'provenance':'synthetic_generated',
            'delineation':'prescribed_radial_design_partition; D8 diagnostic separately'}})
        angle=end
    return result

def raster(path,extent,resolution,center=(0,0)):
    width=int(extent/resolution); cx,cy=center
    xs=cx-extent/2+(np.arange(width)+.5)*resolution
    ys=cy+extent/2-(np.arange(width)+.5)*resolution
    xx,yy=np.meshgrid(xs,ys); z=terrain(xx,yy).astype('float64')
    affine=from_origin(E0+cx-extent/2,N0+cy+extent/2,resolution,resolution)
    with rasterio.open(path,'w',driver='GTiff',height=width,width=width,count=1,dtype='float64',crs='EPSG:32643',transform=affine,compress='deflate') as dst:
        dst.write(z,1)
        dst.update_tags(provenance='synthetic_generated',vertical_datum='HG001-VD-01')
    return z,affine

def conditioned_drainage(z):
    """Priority flood with deterministic flat resolution; physical DEM never modified."""
    rows,cols=z.shape; seen=np.zeros(z.shape,dtype=bool); filled=z.copy(); heap=[]
    for r in range(rows):
        for col in [0,cols-1]:
            if not seen[r,col]: seen[r,col]=True; heapq.heappush(heap,(z[r,col],r,col))
    for col in range(cols):
        for r in [0,rows-1]:
            if not seen[r,col]: seen[r,col]=True; heapq.heappush(heap,(z[r,col],r,col))
    downstream=np.full(z.shape,-1,dtype=np.int32)
    while heap:
        level,r,col=heapq.heappop(heap)
        for dr,dc in [(-1,-1),(-1,0),(-1,1),(0,-1),(0,1),(1,-1),(1,0),(1,1)]:
            rr,cc=r+dr,col+dc
            if 0<=rr<rows and 0<=cc<cols and not seen[rr,cc]:
                seen[rr,cc]=True
                filled[rr,cc]=max(z[rr,cc],level+1e-6)
                downstream[rr,cc]=r*cols+col
                heapq.heappush(heap,(filled[rr,cc],rr,cc))
    # Choose steepest of eight strictly lower neighbours, preserving an acyclic exit.
    for r in range(1,rows-1):
        for col in range(1,cols-1):
            slopes=[]
            for dr,dc in [(-1,-1),(-1,0),(-1,1),(0,-1),(0,1),(1,-1),(1,0),(1,1)]:
                slope=(filled[r,col]-filled[r+dr,col+dc])/math.hypot(dr,dc)
                if slope>0: slopes.append((slope,(r+dr)*cols+col+dc))
            if slopes: downstream[r,col]=max(slopes)[1]
    return filled,downstream

def reservoir_curves(output):
    """Connected inundation on 5 m basin samples of the same procedural terrain."""
    from scipy.ndimage import label
    c=load_case(); records=[]; errors={}
    for name in ['upper','lower']:
        q=c[name]; extent=2800 if name=='upper' else 1600
        dem,_=raster(output/f'dem_{name}_basin.tif',extent,5,CENTERS[name])
        reference=[stage_m(q[k],q) for k in ['min_storage_m3','initial_storage_m3','full_storage_m3']]
        top=q['flood_elevation_m'] or reference[-1]
        levels=sorted(set(np.arange(q['bottom_elevation_m'],top+.00001,.25).tolist()+reference+[top]))
        seed=np.unravel_index(np.argmin(dem),dem.shape)
        for elevation in levels:
            labels,_=label(dem<elevation)
            region=(labels==labels[seed]) if labels[seed]>0 else np.zeros(dem.shape,dtype=bool)
            volume=float(np.sum(np.where(region,elevation-dem,0))*25)
            area=float(region.sum()*25)
            records.append({'reservoir':name,'elevation_m':elevation,'storage_m3':volume,'area_m2':area,'provenance':'calculated'})
        checks=[]
        for volume in [q['min_storage_m3'],q['initial_storage_m3'],q['full_storage_m3']]:
            level=stage_m(volume,q); row=min(records[-len(levels):],key=lambda r:abs(r['elevation_m']-level))
            expected_area=2*q['volume_coefficient_m']*(level-q['bottom_elevation_m'])
            checks.append({'storage_relative_error':abs(row['storage_m3']/volume-1),'area_relative_error':abs(row['area_m2']/expected_area-1)})
        errors[name]=checks
        if any(v['storage_relative_error']>.01 or v['area_relative_error']>.05 for v in checks):
            raise ValueError(f'{name} terrain-derived reservoir curve failed calibration: {checks}')
    return records,errors

def validate_catchment_drainage(filled,downstream,resolution=100):
    from shapely import contains_xy
    from shapely.geometry import shape
    n=filled.shape[0]; coords=-n*resolution/2+(np.arange(n)+.5)*resolution
    x,y=np.meshgrid(coords,coords[::-1])
    radius=basin_radius(121e6,load_case()['upper'])
    reaches=(np.hypot(x+4500,y)<=radius).ravel()
    ds=downstream.ravel()
    for idx in np.argsort(filled.ravel()):
        if ds[idx]>=0: reaches[idx] |= reaches[ds[idx]]
    results=[]
    for f in catchments():
        mask=contains_xy(shape(f['geometry']),x+E0,y+N0)
        reached_area=float(np.count_nonzero(mask & reaches.reshape(x.shape))*resolution**2)
        target=f['properties']['target_area_m2']
        results.append({'subcatchment_id':f['properties']['subcatchment_id'],'d8_upper_contributing_area_m2':reached_area,'target_area_m2':target,'relative_error':abs(reached_area/target-1)})
    total=sum(r['d8_upper_contributing_area_m2'] for r in results)
    passed=abs(total/150e6-1)<=.05 and all(r['relative_error']<=.10 for r in results)
    return {'passed':passed,'total_contributing_area_m2':total,'subcatchments':results,'method':'prescribed_partitions_verified_by_conditioned_D8_reachability'}

def terrain_grid(size=161, extent=30000.0):
    """R1: synthetic DEM on a regular WGS84 grid (rows north -> south) for display; UTM remains authoritative."""
    half=extent/2
    corners=[TO_WGS.transform(E0+sx*half,N0+sy*half) for sx in (-1,1) for sy in (-1,1)]
    west,east=min(c[0] for c in corners),max(c[0] for c in corners)
    south,north=min(c[1] for c in corners),max(c[1] for c in corners)
    lon=np.linspace(west,east,size); lat=np.linspace(north,south,size)
    lo,la=np.meshgrid(lon,lat)
    e,n=TO_UTM.transform(lo,la)
    z=terrain(np.asarray(e)-E0,np.asarray(n)-N0)
    return {'crs':'EPSG:4326','west':west,'south':south,'east':east,'north':north,'width':size,'height':size,
            'heights_m':np.round(z,1).ravel().tolist(),'vertical_datum_id':'HG001-VD-01',
            'provenance':'synthetic_generated','min_m':float(z.min()),'max_m':float(z.max()),
            'note':'Procedural fictional terrain; heights are synthetic and the ellipsoid offset is unresolved.'}

def catchment_collection():
    """R2: prescribed synthetic subcatchments in exchange CRS (EPSG:4326)."""
    return {'type':'FeatureCollection','features':[{**f,'geometry':exchange(f['geometry'])} for f in catchments()]}
