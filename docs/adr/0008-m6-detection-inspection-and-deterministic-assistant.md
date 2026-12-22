# ADR 0008: M6 observation-only detection, procedural inspection and deterministic assistant

Date: 2026-12-21. Status: implementation decision within approved M6 scope; user chose
"deterministic now, decide the LLM provider later" and "procedural synthetic images".

## Context
Spec 05 requires leak/anomaly detection whose expected values are available at detection time
(never hidden truth), representative inspection, validated AI evidence tools with citations, and
a working no-LLM fallback. The LLM provider is undecided; no imagery exists.

## Decision
- L4 telemetry: every registry sensor reads engine truth through the approved 1-sigma noise
  table, seeded per run and sensor. Metrics the fallback solvers do not compute (voltage,
  vibration, equipment temperature, soil moisture, distribution pressure) are null with quality
  `missing`, never invented.
- Detectors take only observations plus design configuration (`detect(observations, case, meta)`).
  Rules: district-meter inflow residual (leak), twin-unit saturation (unit unavailable),
  transformer loading thresholds, PCC/generation collapse (supply interruption). Scoring against
  scenario events is a separate function; a test proves erasing all ground truth leaves the
  detections identical. SCN-008's outage moved to TRF003 because only TRF002 is instrumented.
- Inspection: 16 procedural images (512 px, deliberate deviation from 1024 px), checksum-verified
  into MinIO with metadata, ground-truth annotation and rule-based analysis in PostgreSQL.
  Analyzer thresholds were set on the same images; agreement is reported as a consistency check.
- AI: the 12 spec tools read persisted evidence from the API (intelligence never touches the
  database). An observability filter removes injected events and unmetered leak volumes; the
  UI also shows leaks only via detector alarms. A deterministic assistant routes questions to
  tools and returns the spec response; every finding must cite retrieved evidence, causes are
  labelled confirmed/hypothesis, every action requires human approval, and executable actions
  are validated with a non-persisted engine evaluation. Assessments are stored per run.

## Consequences
An LLM can later sit behind the same tools and schema without changing evidence handling.
Faults without an observable signature (an idle unit's trip) are reported as missed, not hidden.
No forecasting tool yet; detectors and the analyzer are rule-based and uncalibrated.
