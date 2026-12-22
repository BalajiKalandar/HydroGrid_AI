import copy
import hashlib
import json
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from .config_contract import CaseConfig

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / 'data' / 'synthetic'

# Project Studio: a compiled project bundle ({file name: document}) overrides data/synthetic for the
# duration of a request. Without a bundle every read is the built-in HG-001 configuration, unchanged.
_BUNDLE: ContextVar[dict | None] = ContextVar('hydrogrid_bundle', default=None)


@contextmanager
def bundle_scope(bundle):
    token = _BUNDLE.set(bundle)
    try:
        yield
    finally:
        _BUNDLE.reset(token)


def active_bundle():
    return _BUNDLE.get()


def bundle_key():
    """Cache key for derived data: 'HG-001' for the built-in case, else the bundle's content hash."""
    b = _BUNDLE.get()
    return 'HG-001' if b is None else b['__bundle_sha256__']


def read_config(name='case.json'):
    b = _BUNDLE.get()
    if b is not None:
        if name not in b:
            raise FileNotFoundError(f'{name} is not part of the project bundle')
        return copy.deepcopy(b[name])
    return json.loads((DATA / name).read_text(encoding='utf-8'))

def canonical_sha256(value):
    """SHA-256 of UTF-8 canonical JSON (sorted keys, compact separators); see manifest hash_encoding."""
    text = json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(text.encode('utf-8')).hexdigest()

def load_case():
    return CaseConfig.model_validate(read_config()).model_dump()

def stage_m(storage, reservoir):
    if storage < 0:
        raise ValueError('Negative storage')
    return reservoir['bottom_elevation_m'] + (storage / reservoir['volume_coefficient_m']) ** 0.5

def area_m2(storage, reservoir):
    return 2 * reservoir['volume_coefficient_m'] * (stage_m(storage, reservoir) - reservoir['bottom_elevation_m'])
