import json
from pathlib import Path
from .config_contract import CaseConfig

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / 'data' / 'synthetic'

def read_config(name='case.json'):
    return json.loads((DATA / name).read_text(encoding='utf-8'))

def load_case():
    return CaseConfig.model_validate(read_config()).model_dump()

def stage_m(storage, reservoir):
    if storage < 0:
        raise ValueError('Negative storage')
    return reservoir['bottom_elevation_m'] + (storage / reservoir['volume_coefficient_m']) ** 0.5

def area_m2(storage, reservoir):
    return 2 * reservoir['volume_coefficient_m'] * (stage_m(storage, reservoir) - reservoir['bottom_elevation_m'])
