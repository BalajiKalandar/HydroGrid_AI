import hashlib
import json
import subprocess
import sys
from copy import deepcopy
from pathlib import Path
import pytest
from pydantic import ValidationError
from app.config import ROOT, read_config, load_case, stage_m, canonical_sha256
from app.config_contract import CaseConfig
from app.contracts import MetricRecord, RunRequest

def test_approved_config():
    c = load_case()
    assert c['hydro']['unit_count']*c['hydro']['rated_power_w_per_unit'] == 12e6
    assert c['pump']['unit_count']*c['pump']['rated_power_w_per_unit'] == 10e6
    assert stage_m(60e6,c['upper'])-stage_m(5e6,c['lower']) == pytest.approx(50)
    assert c['hydro']['turbine_efficiency']*c['hydro']['generator_efficiency'] == pytest.approx(.864)
    assert c['pump']['pump_efficiency']*c['pump']['motor_efficiency']*c['pump']['drive_efficiency'] == pytest.approx(.799425)
    assert read_config('geography.json')['land_catchment_area_m2'] == 150e6
    assert sum(read_config('config/weather.json')['monthly_rainfall_mm']) == 2500
    bad=deepcopy(c); bad['lower']['initial_storage_m3']=0
    with pytest.raises(ValidationError): CaseConfig.model_validate(bad)

def test_shared_metric_fixture():
    m=json.loads((ROOT/'packages/contracts/tests/metric-fixture.json').read_text())
    MetricRecord.model_validate(m)
    for changes in [{'value':None},{'quality_flag':'missing'},{'unit':'MW'},{'provenance':'synthetic'},{'timestamp_utc':'2025-01-01T05:30:00+05:30'},{'value':float('nan')},{'asset_id':'HG-001'}]:
        with pytest.raises(ValidationError): MetricRecord.model_validate({**m,**changes})
    MetricRecord.model_validate({**m,'value':None,'quality_flag':'missing'})

def test_manual_request():
    r=dict(schema_version='1.0.0',scenario_id='SCN-001',dispatch_mode='manual',duration_hours=48,start_utc='2025-01-01T00:00:00Z')
    with pytest.raises(ValidationError): RunRequest.model_validate(r)
    with pytest.raises(ValidationError): RunRequest.model_validate({**r,'manual_pump_fraction':1.1})
    RunRequest.model_validate({**r,'manual_pump_fraction':.5})

def test_input_manifest_hashes_match_canonical_config():
    manifest=read_config('manifest.json')
    assert manifest['hash_encoding'].startswith('UTF-8 canonical JSON')
    assert len(manifest["files"])==10
    for name,digest in manifest['files'].items():
        assert canonical_sha256(read_config(name))==digest, f'{name} changed without updating data/synthetic/manifest.json'

def test_legacy_output_bytes_preserved():
    expected=read_config('legacy/manifest.json')['sha256']
    for script in ['generate_demo.py','generate_dispatch_demo.py']:
        subprocess.run([sys.executable,str(ROOT/'scripts'/script)],check=True)
    for name,digest in expected.items():
        assert hashlib.sha256((ROOT/'data/generated/legacy'/name).read_bytes()).hexdigest()==digest
