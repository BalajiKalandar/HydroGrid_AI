"""Shared deterministic forcing for a run window: the M1 2025 weather and warmed-up hydrology.

Every mode of a comparison reads the same rows, so forcing and initial state are identical across modes.
Forcing is realized synthetic weather, never a forecast; it is recomputed deterministically (seed 1001).
"""
from datetime import datetime, timedelta, timezone
from ..config import bundle_key
from ..forcing import forcing

YEAR_START = datetime(2025, 1, 1, tzinfo=timezone.utc)
YEAR_END = datetime(2026, 1, 1, tzinfo=timezone.utc)


_CACHE: dict = {}


def annual_forcing():
    """Per-bundle cache (HG-001 plus a few recent project bundles)."""
    key = bundle_key()
    if key not in _CACHE:
        if len(_CACHE) >= 4:
            _CACHE.pop(next(k for k in _CACHE if k != 'HG-001'))
        _CACHE[key] = _annual_forcing()
    return _CACHE[key]


def _annual_forcing():
    weather, hydrology, _ = forcing()
    inflow = hydrology.groupby('step_index', sort=True).runoff_m3.sum().to_numpy()
    columns = ['timestamp_utc', 'rainfall_mm', 'temperature_c', 'wind_m_s', 'poa_w_m2', 'open_water_evap_mm']
    rows = weather[columns].to_dict('records')
    for row, q in zip(rows, inflow):
        row['natural_inflow_m3'] = float(q)
    return tuple(rows)


def window(start, duration_hours):
    """Forcing rows for [start, start + duration); the window must lie inside the 2025 forcing year."""
    end = start + timedelta(hours=duration_hours)
    if start < YEAR_START or end > YEAR_END:
        raise ValueError('Run window must lie within the 2025 synthetic forcing year')
    first = int((start - YEAR_START).total_seconds() // 3600)
    rows = annual_forcing()[first:first + duration_hours]
    if rows[0]['timestamp_utc'] != start.strftime('%Y-%m-%dT%H:%M:%SZ'):
        raise ValueError('Forcing index misaligned with run start')
    return rows
