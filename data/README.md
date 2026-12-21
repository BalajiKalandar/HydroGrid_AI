# Data
Approved L0 inputs are case.json, geography.json and config/*.json, with hashes
in manifest.json. Legacy generators read legacy/case-v0.json and write only to
data/generated/legacy; do not mix these fixtures with new engineering truth.
Synthetic case parameters in synthetic/case.json. Run scripts/generate_demo.py for deterministic daily reservoir records. Generated data is ignored by git. Future adapters must preserve provenance, units and timestamps. No real coordinates or industrial measurements are claimed.
