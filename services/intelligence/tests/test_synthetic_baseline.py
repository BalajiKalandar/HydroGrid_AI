"""Smoke checks for the existing illustrative baseline, not P0 acceptance tests."""
import runpy
from pathlib import Path

import pytest

DEMO = runpy.run_path(
    str(Path(__file__).resolve().parents[3] / "scripts/generate_dispatch_demo.py")
)


@pytest.mark.parametrize("mode", ["water_priority", "grid_priority", "hybrid", "manual"])
def test_baseline_conservation(mode):
    rows = DEMO["simulate"](mode)
    case = DEMO["C"]
    upper = case["reservoir"]["initialStorageM3"]
    lower = case["water"]["initialLowerStorageM3"]
    assert len(rows) == 48
    for row in rows:
        assert row["provenance"] == "synthetic"
        assert row["upperStorageM3"] == pytest.approx(
            upper + row["inflowM3"] - row["turbineDischargeM3"]
            - row["upperSpillM3"] + row["returnedWaterM3"], abs=1e-6, rel=0
        )
        assert row["lowerStorageM3"] == pytest.approx(
            lower + row["turbineDischargeM3"] + row["upperSpillM3"]
            - row["downstreamM3"] - row["lowerOverflowM3"]
            - row["returnedWaterM3"], abs=1e-6, rel=0
        )
        assert row["solarMW"] + row["hydroMW"] == pytest.approx(
            row["pumpMW"] + row["gridMW"] + row["curtailedMW"], abs=1e-8, rel=0
        )
        upper, lower = row["upperStorageM3"], row["lowerStorageM3"]
