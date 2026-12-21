"""Illustrative hourly dispatch comparison, not a calibrated plant model."""
import json, math
from pathlib import Path
from datetime import datetime, timedelta, timezone
ROOT = Path(__file__).resolve().parents[1]
C = json.loads((ROOT / "data/synthetic/legacy/case-v0.json").read_text())
DT = C["dispatch"]["stepSeconds"]
R, W, G = C["reservoir"], C["water"], C["grid"]
K = 1000 * 9.81 * W["pumpHeadM"] / W["pumpEfficiency"] / 1e6
def simulate(mode):
    u, l = R["initialStorageM3"], W["initialLowerStorageM3"]
    rows = []
    for h in range(48):
        before = u + l
        solar = C["solar"]["capacityMWp"] * max(0, math.sin(math.pi * ((h % 24)-6)/12)) if 6 <= h%24 <= 18 else 0
        demand = 18 if 18 <= h%24 <= 22 else 5
        inflow = 2 * DT
        u += inflow
        spill = max(0, u-R["capacityM3"])
        u -= spill
        discharge = min(10*DT, C["hydro"]["maxDischargeM3s"]*DT, max(0,u-R["minStorageM3"]))
        u -= discharge
        l += discharge + spill
        downstream = min(l,W["essentialDemandM3s"]*DT)
        l -= downstream
        overflow = max(0,l-W["lowerStorageCapacityM3"])
        l -= overflow
        hydro = 1000*9.81*(discharge/DT)*R["nominalHeadM"]*C["hydro"]["efficiency"]/1e6
        total = solar + hydro
        max_volume = min(max(0,l-W["minLowerStorageM3"]),max(0,R["capacityM3"]*R["pumpingCutoffFraction"]-u),W["maxPumpFlowM3s"]*DT)
        limit = min(total,W["maxPumpPowerMW"],max_volume/DT*K)
        target = min(demand,G["maxExportMW"])
        if mode == "water_priority": requested = total
        elif mode == "grid_priority": requested = max(0,total-target)
        elif mode == "manual": requested = total*C["dispatch"]["manualPumpFraction"]
        else: requested = max(0,total-target*(0.6 if u/R["capacityM3"] < 0.5 else 1))
        pump = min(limit,requested)
        grid = min(target,total-pump)
        # In priority modes use otherwise curtailed surplus for feasible pumping.
        if mode in ("water_priority","grid_priority","hybrid"):
            pump = min(limit,max(pump,total-grid))
        returned = pump/K*DT
        u += returned
        l -= returned
        curtailed = max(0,total-pump-grid)
        assert abs(total-pump-grid-curtailed)<1e-8
        assert abs(before+inflow-downstream-overflow-u-l)<1e-5
        assert 0 <= u <= R["capacityM3"]+1e-6 and 0 <= l <= W["lowerStorageCapacityM3"]+1e-6
        rows.append(dict(timestamp=(datetime(2025,1,1,tzinfo=timezone.utc)+timedelta(hours=h)).isoformat(),scenarioId=mode,assetId="HG-001",provenance="synthetic",solarMW=solar,hydroMW=hydro,pumpMW=pump,gridMW=grid,curtailedMW=curtailed,gridShortfallMW=max(0,demand-grid),returnedWaterM3=returned,upperStorageM3=u,lowerStorageM3=l,inflowM3=inflow,turbineDischargeM3=discharge,upperSpillM3=spill,downstreamM3=downstream,lowerOverflowM3=overflow))
    return rows
if __name__ == "__main__":
    out=ROOT/"data/generated/legacy"
    out.mkdir(parents=True,exist_ok=True)
    results={mode:simulate(mode) for mode in ("water_priority","grid_priority","hybrid","manual")}
    (out/"dispatch.json").write_text(json.dumps(results,indent=2))
    print("Generated 192 hourly records across four modes")
