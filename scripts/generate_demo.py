"""Deterministic illustrative daily reservoir balance; not a calibrated model."""
import json, random, math
from pathlib import Path
from datetime import date, timedelta
root = Path(__file__).resolve().parents[1]
case = json.loads((root / "data/synthetic/legacy/case-v0.json").read_text())
rng = random.Random(42)
storage = case["reservoir"]["initialStorageM3"]
capacity = case["reservoir"]["capacityM3"]
rows = []
for day in range(365):
    rainfall = max(0, 8 + 8 * math.cos((day-200)*2*math.pi/365) + rng.uniform(-5,5))
    inflow = rainfall / 1000 * 20_000_000 * 0.4
    release = min(storage + inflow, 60_000)
    spill = max(0, storage + inflow - release - capacity)
    storage += inflow - release - spill
    rows.append({"date":str(date(2025,1,1)+timedelta(days=day)), "assetId":"HG-001","scenarioId":"baseline","provenance":"synthetic","rainfallMm":round(rainfall,3),"inflowM3":inflow,"releaseM3":release,"spillM3":spill,"storageM3":storage})
out = root / "data/generated/legacy"
out.mkdir(parents=True, exist_ok=True)
(out / "reservoir.json").write_text(json.dumps(rows, indent=2))
print(f"Generated {len(rows)} synthetic daily records")
