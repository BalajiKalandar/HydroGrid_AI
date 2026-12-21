"""Phase 1: reservoir stage/area curves and surface fluxes (SI units, analytic design curves).

The analytic curves V=cd^2, A=2cd are the approved design; M1 terrain-derived curves
reproduce them within tolerance (<=1% storage, <=5% area), so the engine uses them directly.
"""
import math


def stage_m(volume_m3, r):
    if volume_m3 < -1e-6:
        raise ValueError('Negative reservoir storage')
    return r['bottom_elevation_m'] + math.sqrt(max(volume_m3, 0.0) / r['volume_coefficient_m'])


def area_m2(volume_m3, r):
    return 2 * r['volume_coefficient_m'] * (stage_m(volume_m3, r) - r['bottom_elevation_m'])


def footprint_m2(r):
    """Maximum footprint excluded from the land catchment: flood level, else full level (lower flood pending)."""
    top = r['flood_elevation_m'] if r['flood_elevation_m'] is not None else stage_m(r['full_storage_m3'], r)
    return 2 * r['volume_coefficient_m'] * (top - r['bottom_elevation_m'])


def surface_fluxes(volume_m3, r, *, rain_mm, evaporation_mm, seepage_fraction_per_day, exposed_runoff_fraction,
                   dt_s, evaporation_reduction_area_m2=0.0):
    """Direct rain on water, runoff from the exposed basin, open-water evaporation and stage-dependent seepage (m3)."""
    area = area_m2(volume_m3, r)
    exposed = max(0.0, footprint_m2(r) - area)
    evaporating_area = max(0.0, area - evaporation_reduction_area_m2)
    direct = rain_mm / 1000 * area
    runoff = rain_mm / 1000 * exposed * exposed_runoff_fraction
    seepage = volume_m3 * seepage_fraction_per_day * dt_s / 86400
    available = volume_m3 + direct + runoff
    evaporation = min(evaporation_mm / 1000 * evaporating_area, available)
    seepage = min(seepage, available - evaporation)
    return {'area_m2': area, 'direct_rain_m3': direct, 'exposed_runoff_m3': runoff,
            'evaporation_m3': evaporation, 'seepage_m3': seepage}
