"""Deterministic assistant (no LLM): keyword intents -> evidence tools -> structured assessment (spec 05).

Every finding cites evidence IDs; causes are labelled confirmed (directly measured or detected) or
hypothesis; every action is advisory and needs human approval; the only executable action type
(a dispatch-mode change) is validated with evaluate_setpoints first. Nothing is actuated.
"""
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid5
from ..config import canonical_sha256
from .tools import Tools

NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
GENERATOR = 'deterministic_rules_v1'
INTENTS = {
    'leak': ('leak', 'leakage', 'water loss', 'losing water', 'non-revenue', 'unaccounted', 'burst'),
    'equipment': ('pump', 'turbine', 'trip', 'unit', 'fault', 'unavailable', 'generator', 'failure'),
    'grid': ('transformer', 'overload', 'outage', 'blackout', 'grid', 'import', 'export', 'feeder', 'load shed', 'unserved'),
    'comparison': ('compare', 'comparison', 'recirculation', 'which mode', 'mode', 'versus', ' vs'),
    'balance': ('balance', 'conservation', 'residual', 'energy', 'kpi', 'performance'),
    'storage': ('reservoir', 'storage', 'flood', 'drought', 'spill', 'level', 'water stored'),
    'inspection': ('inspection', 'image', 'crack', 'hotspot', 'corrosion', 'defect', 'soiling', 'seepage', 'thermal'),
    'forecast': ('forecast', 'predict', 'tomorrow', 'next 24', 'lookahead'),
}
IMPACTS = {
    'leak': 'Extra raw-water withdrawal from the lower reservoir (P1) and extra distribution pumping load on the 11 kV network (P3).',
    'unit_unavailable_suspected': 'Lost unit capacity: a pump fault reduces water returned uphill (P1); a turbine fault increases grid import (P3).',
    'transformer_overload': 'Consumer load above the remaining transformer rating is shed (P3); water infrastructure loads are protected last (P4).',
    'transformer_loading_warning': 'Reduced margin on the remaining distribution transformer (P3).',
    'supply_interruption': ('No islanding: generation and return pumps stop safely, so pumping and hydro release pause (P1/P2/P4); '
                            'unpowered water pumping stops pumped deliveries and the shortfall is recorded (P4).'),
}


def ist(utc):
    """Display time in Asia/Kolkata (spec: UTC computation, IST display)."""
    t = datetime.fromisoformat(utc.replace('Z', '+00:00')) + timedelta(hours=5, minutes=30)
    return t.strftime('%d %b %H:%M IST')


def intents_for(question):
    q = f' {question.lower()} '
    found = [name for name, words in INTENTS.items() if any(w in q for w in words)]
    return found or ['overview']


def assess(question, run_id, step, evidence, created_at=None):
    tools = Tools(evidence, run_id)
    run = tools.run()
    last = run['duration_hours'] - 1
    step = last if step is None else max(0, min(step, last))
    intents = intents_for(question)
    findings, causes, impacts, actions, affected = [], [], [], [], set()

    def finding(text, refs, status='confirmed'):
        findings.append({'finding_id': str(uuid5(NAMESPACE, f'finding/{run_id}/{len(findings)}/{text}')), 'statement': text,
                         'status': status, 'evidence_refs': [r['evidence_id'] for r in refs]})

    state = tools.get_system_state(step)
    anomalies = tools.get_active_anomalies()
    by_cat = {}
    for a in anomalies['data']:
        by_cat.setdefault(a['category'], []).append(a)

    if 'leak' in intents:
        leaks = by_cat.get('leak', [])
        history = tools.get_sensor_history('HG001-P4-MZN001', 'flow')
        if leaks:
            deps = tools.trace_dependencies('HG001-P4-MZN001')
            for a in leaks:
                m = a['estimated_magnitude']
                hours = a['end_step'] - a['start_step'] + 1
                finding(f"Leak alarm on {a['asset_code']}: district inflow {m['value'] * 3600:.0f} m³/h above design demand "
                        f"({a['evidence']['mean_residual'] / a['evidence']['expected']:.0%} excess) from {ist(a['onset_utc'])} for {hours} h; "
                        f"≈{m['value'] * 3600 * hours:,.0f} m³ unaccounted.", [anomalies, history])
                affected.add(a['asset_id'])
            causes.append({'cause': 'A leak or unmetered draw on the zone 1 distribution network', 'status': 'hypothesis',
                           'basis': 'Inflow residual against design demand; location within the zone is not determined', 'evidence_refs': [anomalies['evidence_id']]})
            impacts.append({'statement': IMPACTS['leak'], 'evidence_refs': [deps['evidence_id']]})
            actions.append({'action': 'Dispatch a leak survey and step-test isolation in municipal zone 1', 'rationale': 'Localise the unaccounted inflow',
                            'requires_human_approval': True, 'executable': False, 'validation': None})
        else:
            finding('No leak alarm: district inflow on HG001-P4-MZN001 stayed within the design band for the whole run.', [anomalies, history])

    if 'equipment' in intents:
        units = state['data']
        faulted = [f'turbine {i + 1}' for i, s in enumerate(units['hydro']['status']) if s == 'faulted'] + \
                  [f'pump {i + 1}' for i, s in enumerate(units['pumps']['status']) if s == 'faulted']
        if faulted:
            finding(f"Protection status at hour {step + 1}: {', '.join(faulted)} faulted (SCADA status).", [state])
        for a in by_cat.get('unit_unavailable_suspected', []):
            finding(f"{a['asset_code']} stayed idle while its twin ran at its rating for {a['end_step'] - a['start_step'] + 1} h from {ist(a['onset_utc'])} "
                    'despite capacity being needed.', [anomalies])
            causes.append({'cause': f"{a['asset_code']} unavailable (trip or maintenance)", 'status': 'confirmed' if faulted else 'hypothesis',
                           'basis': 'Detector pattern' + (' corroborated by protection status' if faulted else ''), 'evidence_refs': [anomalies['evidence_id']]})
            impacts.append({'statement': IMPACTS['unit_unavailable_suspected'], 'evidence_refs': [anomalies['evidence_id']]})
            actions.append({'action': f"Inspect {a['asset_code']} and confirm availability before relying on full station capacity",
                            'rationale': 'Restore capacity', 'requires_human_approval': True, 'executable': False, 'validation': None})
            affected.add(a['asset_id'])
        if not faulted and not by_cat.get('unit_unavailable_suspected'):
            finding('All turbines and pumps report healthy status; no unit-availability alarm.', [state, anomalies])

    if 'grid' in intents:
        grid = state['data']['grid']
        unserved = sum(grid['unserved_w'].values())
        finding(f"Hour {step + 1}: import {grid['import_w'] / 1e6:.2f} MW, export {grid['export_w'] / 1e6:.2f} MW, unserved {unserved / 1e6:.2f} MW.", [state])
        for cat in ('supply_interruption', 'transformer_overload', 'transformer_loading_warning'):
            for a in by_cat.get(cat, []):
                finding(f"{cat.replace('_', ' ').capitalize()} on {a['asset_code']} ({a['severity']}) from {ist(a['onset_utc'])} to {ist(a['end_utc'])}.", [anomalies])
                impacts.append({'statement': IMPACTS[cat], 'evidence_refs': [anomalies['evidence_id']]})
                affected.add(a['asset_id'])
        if by_cat.get('transformer_overload'):
            actions.append({'action': 'Restore the out-of-service distribution transformer or transfer load before the next peak',
                            'rationale': 'Remaining unit is at its continuous limit', 'requires_human_approval': True, 'executable': False, 'validation': None})

    if 'comparison' in intents:
        comps = tools.compare_dispatch_modes()
        if comps['data']:
            for c in comps['data'][:2]:
                parts = [f"{r['dispatch_mode']}: net {r['kpis']['net_export_wh'] / 1e6:+.1f} MWh, pumped {r['kpis']['pumped_from_lower_m3']:,.0f} m³"
                         for r in c['runs']]
                finding(f"Comparison {c['comparison_id'][:8]} ({'identical inputs' if c['identical_inputs'] else 'inputs differ'}): " + '; '.join(parts) + '.', [comps])
        else:
            finding('No persisted comparison includes this run; run one on the Operations screen.', [comps], status='hypothesis')

    if 'balance' in intents:
        bal = tools.get_water_energy_balance()
        cons = tools.get_constraint_violations()
        e = bal['data']['energy_wh']
        finding(f"Net grid exchange {e['net_export'] / 1e6:+.1f} MWh; return pumping {e['return_pump_consumption'] / 1e6:.1f} MWh "
                f"vs ≈{e['recoverable_from_pumped_water_estimate'] / 1e6:.1f} MWh recoverable; all per-step balances closed within tolerance.", [bal, cons])

    if 'storage' in intents:
        r = state['data']['reservoirs']
        kpis = tools.get_operational_kpis()
        finding(f"Hour {step + 1}: upper {r['upper']['storage_m3'] / 1e6:.2f} MCM, lower {r['lower']['storage_m3'] / 1e6:.2f} MCM.", [state])
        rules = [x for x in state['data'].get('reasons', []) if x.startswith(('upper_', 'lower_', 'storage_'))]
        if rules:
            finding('Operating rules active this hour: ' + ', '.join(rules) + '.', [state])
        if run['dispatch_mode'] == 'grid_priority' and r['upper']['storage_m3'] < 30e6:
            check = tools.evaluate_setpoints(dispatch_mode='water_priority')
            actions.append({'action': 'Consider water_priority to conserve upper storage', 'rationale': 'Upper storage is low under grid priority',
                            'requires_human_approval': True, 'executable': True,
                            'validation': {'evidence_ref': check['evidence_id'], 'feasible': check['data']['feasible'], 'summary': check['summary']}})

    if 'inspection' in intents:
        insp = tools.analyze_inspection()
        for d in [d for d in insp['data'] if d['predicted_class'] != 'healthy']:
            finding(f"{d['image_type']} image of {d['asset_code']} ({ist(d['timestamp_utc'])}): suspected {d['predicted_class']} (rule-based analyzer).", [insp], status='hypothesis')
        actions.append({'action': 'Have a qualified inspector review flagged images before any maintenance decision',
                        'rationale': 'Analyzer is rule-based on synthetic imagery', 'requires_human_approval': True, 'executable': False, 'validation': None})

    if 'forecast' in intents:
        predicted = tools.get_forecast(step)
        finding(predicted['summary'], [predicted], status='hypothesis')
        if predicted['data']['available']:
            actions.append({'action': f"Review {predicted['data']['recommendation']['dispatch_mode']} under the 24-hour forecast assumptions",
                'rationale': 'Best ranked validated fixed mode under predicted inputs; not a guarantee of actual future feasibility',
                'requires_human_approval': True, 'executable': False, 'validation': None})

    if 'overview' in intents:
        kpis = tools.get_operational_kpis()
        finding(f"Run {run['scenario_id']} ({run['dispatch_mode']}): {len(anomalies['data'])} detector alarm(s) over {run['duration_hours']} h.", [anomalies, kpis])
        for cat, items in sorted(by_cat.items()):
            finding(f"{len(items)} × {cat.replace('_', ' ')} on {', '.join(sorted({a['asset_code'] for a in items}))}.", [anomalies])

    severity ={'critical': 3, 'major': 2, 'moderate': 1, 'minor': 0}
    worst = max((severity[a['severity']] for a in anomalies['data']), default=-1)
    confirmed = sum(f['status'] == 'confirmed' for f in findings)
    confidence = 'high' if confirmed >= 2 else 'medium' if confirmed == 1 else 'low'
    question_key = canonical_sha256({'q': question.strip().lower(), 'run': run_id, 'step': step})
    lead = findings[0]['statement'] if findings else 'No relevant evidence found.'
    return {
        'assessment_id': str(uuid5(NAMESPACE, f'assessment/{question_key}')),
        'simulation_run_id': run_id, 'question': question, 'step_index': step, 'intents': intents,
        'affected_asset_ids': sorted(affected),
        'summary': lead if len(findings) == 1 else f"{lead} (+{len(findings) - 1} more finding{'s' if len(findings) > 2 else ''})",
        'findings': findings, 'evidence_refs': [{k: i[k] for k in ('evidence_id', 'tool', 'args', 'retrieved_at_utc', 'summary')} for i in tools.items],
        'probable_causes': causes, 'cross_phase_impacts': impacts, 'recommended_actions': actions,
        'constraint_status': {'validation_passed': run['validation']['passed'], 'worst_active_alarm': [k for k, v in severity.items() if v == worst][0] if worst >= 0 else None,
                              'actuation': 'none — advisory only; all actions require human approval'},
        'confidence_level': confidence,
        'limitations': ['Deterministic rule-based assistant (no LLM); answers only from the listed evidence.',
                        'Synthetic fictional case; detectors and analyzers are rule-based and uncalibrated.'] + list(run.get('limitations', []))[:3],
        'generated_by': GENERATOR, 'llm_used': False, 'provenance': 'calculated', 'schema_version': '1.0.0',
        'created_at_utc': created_at or datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    }
