# ADR 0005: Approved design contracts and isolated legacy fixtures

Date: 2026-12-21. Status: implementation decision within approved M0 scope.

The approved design is data/synthetic/case.json (HG001-config-v1.0.0), using
snake_case and explicit SI units. Existing package exports remain v0 compatibility;
new consumers use the v1 namespace from packages/contracts. Python counterparts
live inside the existing intelligence application. Both runtimes validate the same
metric fixture. No parallel root contract package or service is introduced.

Legacy generators now read data/synthetic/legacy/case-v0.json and write only to
data/generated/legacy. Output byte hashes are recorded and regression-tested.
They must never be used as the new authoritative simulation engine. The explicit
legacy adapter requires registered IDs and labels legacy synthetic output assumed,
not calculated engineering truth. Old generated root files are historical only.

M0 inputs include geography, weather, hydrology, demand, telemetry and scenarios.
Asset manifest remains draft until M1 validation. Stable UUIDv5 namespace is
7760d429-7d92-5ab8-b5b6-e4d56987625f; immutable registration keys use case plus
asset code. This fixes an open implementation parameter without changing capacity.

Provisional values are marked separately from approved equipment ratings: head
envelopes, hydraulic losses at reference flow, one-step travel times, seepage,
lower local catchment (zero until delineated), exposed basin runoff, distribution
head/efficiency, electrical loss surrogate and disabled reuse without quality
evidence. Lower flood/crest and vertical ellipsoid offset remain null. Solver
selection and geography acceptance must be resolved in subsequent gates; these
inputs are not calibrated engineering results. No physical infrastructure control.
