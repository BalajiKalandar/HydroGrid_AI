"""R7/R8 backend fixes: limitation wording and main transformer loading basis."""
from app.simulation import engine


def test_limitations_match_verification():
    assert engine.run_limitations(False, False) == engine.LIMITATIONS
    ac = engine.run_limitations(True, False)
    assert not any('not an AC load flow' in x for x in ac)
    assert ac[-len(engine.AC_LIMITATIONS):] == engine.AC_LIMITATIONS
    hyd = engine.run_limitations(False, True)
    assert not any('not a WNTR' in x for x in hyd)
    assert any('not an AC load flow' in x for x in hyd)


def test_main_transformer_loading_is_11_to_33kv_transfer():
    from tests.test_acflow import request  # noqa: shared run request helper
    r = engine.run_simulation(request('SCN-001', 'hybrid', 24, False))
    grid = engine.load_case()['grid']
    case_va_pf = grid['main_transformer_va'] * grid['power_factor_target']
    for s in r['steps']:
        plant = sum(s['load_served_w'].get(k, 0.0) for k in engine.PLANT_11KV_LOADS)
        expected = abs(s['generation_used_w'] - plant) / case_va_pf
        assert abs(s['main_transformer_loading_fraction'] - expected) < 1e-6 * max(1, expected)
