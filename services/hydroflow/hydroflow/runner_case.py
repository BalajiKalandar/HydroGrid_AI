"""
G2 runner case: steady incompressible RANS (simpleFoam, k-omega SST, wall functions), frozen rotor (MRF) on one
periodic blade passage of HG-SYN-F1 at fixed synchronous speed.

Boundary conditions (not over-constrained): prescribed volume flow and inlet flow angle (guide-vane opening) at the
vaneless-gap inlet, mean static pressure fixed at the outlet; the head across the runner control volume is SOLVED.
The pressure solved by simpleFoam is kinematic and excludes hydrostatics (no gravity term): it is the piezometric
pressure p* = (p + rho g z)/rho, so total head = p*/g + |c|^2/(2 g) already contains elevation.
"""
from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np

from . import foamdict as fd
from .geometry import NU, RHO, MeshSpec, RunnerParams, build_grid, derive, geometry_manifest
from .polymesh import rotational_cyclic, write_structured

# Synthetic guide-vane calibration (documented assumption): absolute inlet flow angle from tangential, linear in
# opening between closed-ish and fully open. It is NOT a measured wicket-gate characteristic.
ALPHA_MIN_DEG, ALPHA_MAX_DEG = 8.0, 34.0
TURB_INTENSITY = 0.03            # inlet turbulence intensity (sensitivity 1-5 % per spec)
MIX_LENGTH_FRACTION = 0.1        # of the distributor height


def alpha_deg(opening: float) -> float:
    return ALPHA_MIN_DEG + opening * (ALPHA_MAX_DEG - ALPHA_MIN_DEG)


@dataclass(frozen=True)
class OperatingPoint:
    flow_m3_s: float          # whole-unit discharge (all passages)
    opening: float            # guide-vane opening fraction 0..1 (synthetic calibration)
    mesh_level: int = 0
    iterations: int = 1500

    def key(self) -> dict:
        return asdict(self)


SOLVER = {
    'application': 'simpleFoam', 'distribution': 'OpenFOAM v2506 (OpenCFD/ESI)',
    'image': 'opencfd/openfoam-run:2506@sha256:690476d30ce93c50b7c8e75ff49fd59faa55b78fae72b90aaba54337f7e0afc5',
    'turbulence': 'RAS kOmegaSST, wall functions', 'rotation': 'MRF (frozen rotor), single passage, rotational cyclic',
    'schemes': 'stage 1 bounded upwind (U); stage 2 bounded linearUpwind (U); bounded upwind (k, omega); limited corrected 0.33',
    'algorithm': 'SIMPLE, 3 non-orthogonal correctors; stage 1 p 0.3 / U,k,omega 0.6, p relTol 0.01; stage 2 p 0.2 / U,k,omega 0.5, p relTol 0.001',
}


def build(case: Path, op: OperatingPoint, rp: RunnerParams | None = None) -> dict:
    rp = rp or derive()
    ms = MeshSpec.level(op.mesh_level)
    grid = build_grid(rp, ms)
    pts = grid.points
    Ni, Nj, Nk = pts.shape[0] - 1, pts.shape[1] - 1, pts.shape[2] - 1
    blade = np.zeros((Ni, Nk), bool)
    blade[grid.i_le:grid.i_te, :] = True
    reg = np.zeros((Ni, Nj), int)
    reg[grid.i_le:grid.i_te] = 1
    reg[grid.i_te:] = 2
    pitch_deg = math.degrees(grid.pitch)
    patches = [
        {'name': 'inlet', 'type': 'patch', 'side': 'i0'},
        {'name': 'outlet', 'type': 'patch', 'side': 'i1'},
        {'name': 'blade_ss', 'type': 'wall', 'side': 'j0', 'mask': blade},
        {'name': 'blade_ps', 'type': 'wall', 'side': 'j1', 'mask': blade},
        {'name': 'periodic_a', 'type': 'cyclic', 'side': 'j0', 'mask': ~blade, 'extra': rotational_cyclic('periodic_a', 'periodic_b', pitch_deg)},
        {'name': 'periodic_b', 'type': 'cyclic', 'side': 'j1', 'mask': ~blade, 'extra': rotational_cyclic('periodic_b', 'periodic_a', -pitch_deg)},
        {'name': 'crown_up', 'type': 'wall', 'side': 'k0', 'mask': reg == 0},
        {'name': 'crown_runner', 'type': 'wall', 'side': 'k0', 'mask': reg == 1},
        {'name': 'crown_down', 'type': 'wall', 'side': 'k0', 'mask': reg == 2},
        {'name': 'band_up', 'type': 'wall', 'side': 'k1', 'mask': reg == 0},
        {'name': 'band_runner', 'type': 'wall', 'side': 'k1', 'mask': reg == 1},
        {'name': 'band_down', 'type': 'wall', 'side': 'k1', 'mask': reg == 2},
    ]
    mesh = write_structured(case, pts, patches)

    # Inlet: uniform meridional (radially inward) velocity from the prescribed flow, tangential from the angle.
    q = 0.25 * (pts[0, :-1, :-1] + pts[0, 1:, :-1] + pts[0, 1:, 1:] + pts[0, :-1, 1:])   # (Nj, Nk, 3)
    q = q.reshape(-1, 3, order='F')                                                     # j fastest, as written
    r = np.hypot(q[:, 0], q[:, 1])
    er = np.stack([q[:, 0] / r, q[:, 1] / r, np.zeros_like(r)], 1)
    et = np.stack([-er[:, 1], er[:, 0], np.zeros_like(r)], 1)
    r_in = float(np.mean(r))
    area = 2 * math.pi * r_in * rp.b0
    cm = op.flow_m3_s / area
    a = math.radians(alpha_deg(op.opening))
    cu = cm / math.tan(a)
    U_in = -cm * er + cu * et
    speed = math.hypot(cm, cu)
    k_in = 1.5 * (TURB_INTENSITY * speed) ** 2
    L = MIX_LENGTH_FRACTION * rp.b0
    om_in = math.sqrt(k_in) / (0.09 ** 0.25 * L)

    walls = ['blade_ss', 'blade_ps', 'crown_up', 'crown_runner', 'crown_down', 'band_up', 'band_runner', 'band_down']
    cyc = {'periodic_a': {'type': 'cyclic'}, 'periodic_b': {'type': 'cyclic'}}
    vol = 'volVectorField'
    fd.field(case / '0/U', vol, 'U', '[0 1 -1 0 0 0 0]', 'uniform (0 0 0)', {
        'inlet': {'type': 'fixedValue', 'value': fd.vector_list(U_in)},
        'outlet': {'type': 'inletOutlet', 'inletValue': 'uniform (0 0 0)', 'value': 'uniform (0 0 0)'},
        **{w: {'type': 'fixedValue', 'value': 'uniform (0 0 0)'} for w in walls}, **cyc})
    fd.field(case / '0/p', 'volScalarField', 'p', '[0 2 -2 0 0 0 0]', 'uniform 0', {
        'inlet': {'type': 'zeroGradient'},
        'outlet': {'type': 'fixedMean', 'meanValue': 'constant 0', 'value': 'uniform 0'},
        **{w: {'type': 'zeroGradient'} for w in walls}, **cyc})
    fd.field(case / '0/k', 'volScalarField', 'k', '[0 2 -2 0 0 0 0]', f'uniform {k_in:.6g}', {
        'inlet': {'type': 'fixedValue', 'value': f'uniform {k_in:.6g}'},
        'outlet': {'type': 'inletOutlet', 'inletValue': f'uniform {k_in:.6g}', 'value': f'uniform {k_in:.6g}'},
        **{w: {'type': 'kqRWallFunction', 'value': f'uniform {k_in:.6g}'} for w in walls}, **cyc})
    fd.field(case / '0/omega', 'volScalarField', 'omega', '[0 0 -1 0 0 0 0]', f'uniform {om_in:.6g}', {
        'inlet': {'type': 'fixedValue', 'value': f'uniform {om_in:.6g}'},
        'outlet': {'type': 'inletOutlet', 'inletValue': f'uniform {om_in:.6g}', 'value': f'uniform {om_in:.6g}'},
        **{w: {'type': 'omegaWallFunction', 'value': f'uniform {om_in:.6g}'} for w in walls}, **cyc})
    fd.field(case / '0/nut', 'volScalarField', 'nut', '[0 2 -1 0 0 0 0]', 'uniform 0', {
        'inlet': {'type': 'calculated', 'value': 'uniform 0'}, 'outlet': {'type': 'calculated', 'value': 'uniform 0'},
        **{w: {'type': 'nutkWallFunction', 'value': 'uniform 0'} for w in walls}, **cyc})

    fd.write(case / 'constant/transportProperties', 'dictionary', 'transportProperties', {'transportModel': 'Newtonian', 'nu': NU})
    fd.write(case / 'constant/turbulenceProperties', 'dictionary', 'turbulenceProperties',
             {'simulationType': 'RAS', 'RAS': {'RASModel': 'kOmegaSST', 'turbulence': 'on', 'printCoeffs': 'on'}})
    fd.write(case / 'constant/MRFProperties', 'dictionary', 'MRFProperties', {'MRF1': {
        'cellZone': 'rotor', 'active': 'yes', 'nonRotatingPatches': ['inlet', 'outlet', 'crown_up', 'band_up', 'crown_down', 'band_down'],
        'origin': '(0 0 0)', 'axis': '(0 0 1)', 'omega': rp.duty.omega}})
    fd.write(case / 'system/topoSetDict', 'dictionary', 'topoSetDict',
             'actions\n(\n    { name rotor; type cellZoneSet; action new; source boxToCell; box (-100 -100 -100) (100 100 100); }\n);\n')
    every = 10
    runner_walls = '(blade_ss blade_ps crown_runner band_runner)'
    fd.write(case / 'system/controlDict', 'dictionary', 'controlDict', f"""application simpleFoam;
startFrom startTime;
startTime 0;
stopAt endTime;
endTime {op.iterations};
deltaT 1;
writeControl timeStep;
writeInterval {op.iterations};
purgeWrite 1;
writeFormat ascii;
writePrecision 8;
writeCompression off;
timeFormat general;
runTimeModifiable false;
functions
{{
    residuals {{ type solverInfo; libs (utilityFunctionObjects); fields (U p k omega); writeResidualFields no; }}
    torque {{ type forces; libs (forces); patches {runner_walls}; rho rhoInf; rhoInf {RHO}; CofR (0 0 0);
              writeControl timeStep; writeInterval {every}; }}
    totalP {{ type pressure; libs (fieldFunctionObjects); mode total; rho rhoInf; rhoInf 1; result totalP;
              executeControl timeStep; executeInterval 1; writeControl writeTime; }}
    inletH {{ type surfaceFieldValue; libs (fieldFunctionObjects); regionType patch; name inlet; operation weightedAverage;
              weightField phi; fields (totalP p); writeFields no; writeControl timeStep; writeInterval {every}; }}
    outletH {{ type surfaceFieldValue; libs (fieldFunctionObjects); regionType patch; name outlet; operation weightedAverage;
              weightField phi; fields (totalP p); writeFields no; writeControl timeStep; writeInterval {every}; }}
    flux {{ type surfaceFieldValue; libs (fieldFunctionObjects); regionType patch; name outlet; operation sum;
            fields (phi); writeFields no; writeControl timeStep; writeInterval {every}; }}
    fluxIn {{ type surfaceFieldValue; libs (fieldFunctionObjects); regionType patch; name inlet; operation sum;
              fields (phi); writeFields no; writeControl timeStep; writeInterval {every}; }}
}}
""")
    write_numerics(case, second_order=False)
    fd.write(case / 'system/decomposeParDict', 'dictionary', 'decomposeParDict', {'numberOfSubdomains': 4, 'method': 'scotch'})
    geo = geometry_manifest(rp, grid)
    setup = {'operating_point': op.key(), 'alpha_deg_from_tangential': alpha_deg(op.opening),
             'guide_vane_calibration': f'synthetic linear: alpha = {ALPHA_MIN_DEG} + opening*({ALPHA_MAX_DEG}-{ALPHA_MIN_DEG}) deg',
             'inlet_meridional_velocity_m_s': cm, 'inlet_tangential_velocity_m_s': cu, 'inlet_radius_m': r_in,
             'inlet_k': k_in, 'inlet_omega': om_in, 'turbulence_intensity': TURB_INTENSITY,
             'mixing_length_m': L, 'blades': rp.blades, 'omega_rad_s': rp.duty.omega, 'speed_rpm': rp.duty.speed_rpm,
             'mesh_level': op.mesh_level, 'mesh_spec': asdict(ms), 'mesh': mesh, 'solver': SOLVER,
             'rho': RHO, 'nu': NU, 'geometry_sha256': geo['geometry_sha256']}
    setup['case_input_sha256'] = hashlib.sha256(json.dumps({k: setup[k] for k in ('operating_point', 'geometry_sha256', 'solver', 'mesh_spec')}, sort_keys=True).encode()).hexdigest()
    (case / 'hydroflow').mkdir(exist_ok=True)
    (case / 'hydroflow/setup.json').write_text(json.dumps(setup, indent=1))
    (case / 'hydroflow/geometry.json').write_text(json.dumps(geo, indent=1))
    np.save(case / 'hydroflow/points.npy', pts.astype(np.float32))
    np.save(case / 'hydroflow/rz.npy', grid.rz.astype(np.float32))
    (case / 'hydroflow/grid.json').write_text(json.dumps({'i_le': grid.i_le, 'i_te': grid.i_te, 'pitch': grid.pitch}))
    return setup


def write_numerics(case: Path, second_order: bool) -> None:
    u = 'bounded Gauss linearUpwind grad(U)' if second_order else 'bounded Gauss upwind'
    fd.write(case / 'system/fvSchemes', 'dictionary', 'fvSchemes', f"""ddtSchemes {{ default steadyState; }}
gradSchemes {{ default Gauss linear; grad(U) cellLimited Gauss linear 1; grad(k) cellLimited Gauss linear 1; grad(omega) cellLimited Gauss linear 1; }}
divSchemes
{{
    default none;
    div(phi,U) {u};
    div(phi,k) bounded Gauss upwind;
    div(phi,omega) bounded Gauss upwind;
    div((nuEff*dev2(T(grad(U))))) Gauss linear;
}}
laplacianSchemes {{ default Gauss linear limited corrected 0.33; }}
interpolationSchemes {{ default linear; }}
snGradSchemes {{ default limited corrected 0.33; }}
wallDist {{ method meshWave; }}
""")
    # Stage 2 damps the bounded SIMPLE oscillation seen in the pilot (head p-p 0.53 %): tighter p solve, lower relaxation.
    p_rel, p_tol, eq_rel = (0.2, 0.001, 0.5) if second_order else (0.3, 0.01, 0.6)
    fd.write(case / 'system/fvSolution', 'dictionary', 'fvSolution', f"""solvers
{{
    p {{ solver GAMG; smoother GaussSeidel; tolerance 1e-8; relTol {p_tol}; }}
    "(U|k|omega)" {{ solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0.1; }}
}}
SIMPLE
{{
    consistent no;
    nNonOrthogonalCorrectors 3;
    residualControl {{ p 1e-5; U 1e-5; "(k|omega)" 1e-5; }}
}}
relaxationFactors
{{
    equations {{ U {eq_rel}; ".*" {eq_rel}; }}
    fields {{ p {p_rel}; }}
}}
""")
