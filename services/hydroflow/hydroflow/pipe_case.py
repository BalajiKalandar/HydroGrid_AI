"""
G0 verification: fully developed pipe flow on an axisymmetric wedge (blockMesh), simpleFoam.
  laminar  Re = 500   -> Darcy f = 64/Re (exact Hagen-Poiseuille)
  RANS     Re = 1e5   -> smooth-pipe Colebrook-White f (empirical correlation; RANS + wall functions)
The developed-flow pressure gradient is fitted over 60-90 % of the pipe length. This is numerical verification
of the solver set-up and post-processing, NOT experimental validation of the turbine model.
"""
from __future__ import annotations

import json
import math
import re
import shutil
from pathlib import Path

import numpy as np

from . import execute as ex
from . import foamdict as fd
from .geometry import NU, RHO
from .post import read_field

D, L = 0.1, 6.0
WEDGE = math.radians(2.5)


def colebrook_smooth(re_: float) -> float:
    f = 0.02
    for _ in range(100):
        f = (-2 * math.log10(2.51 / (re_ * math.sqrt(f)))) ** -2
    return f


def build(case: Path, reynolds: float, laminar: bool, nx: int = 240, nr: int = 24) -> dict:
    if case.exists():
        shutil.rmtree(case)
    R = D / 2
    c, s = R * math.cos(WEDGE), R * math.sin(WEDGE)
    fd.write(case / 'system/blockMeshDict', 'dictionary', 'blockMeshDict', f"""scale 1;
vertices ( (0 0 0) ({L} 0 0) ({L} {c} {-s}) (0 {c} {-s}) ({L} {c} {s}) (0 {c} {s}) );
blocks ( hex (0 1 2 3 0 1 4 5) ({nx} {nr} 1) simpleGrading (1 1 1) );
boundary
(
    inlet {{ type patch; faces ((0 0 5 3)); }}
    outlet {{ type patch; faces ((1 2 4 1)); }}
    wall {{ type wall; faces ((3 5 4 2)); }}
    wedge_neg {{ type wedge; faces ((0 3 2 1)); }}
    wedge_pos {{ type wedge; faces ((0 1 4 5)); }}
);
""")
    Um = reynolds * NU / D
    k_in = 1.5 * (0.05 * Um) ** 2
    om_in = math.sqrt(k_in) / (0.09 ** 0.25 * 0.07 * D)
    wedges = {'wedge_neg': {'type': 'wedge'}, 'wedge_pos': {'type': 'wedge'}}
    fd.field(case / '0/U', 'volVectorField', 'U', '[0 1 -1 0 0 0 0]', f'uniform ({Um:.8g} 0 0)', {
        'inlet': {'type': 'fixedValue', 'value': f'uniform ({Um:.8g} 0 0)'}, 'outlet': {'type': 'zeroGradient'},
        'wall': {'type': 'noSlip'}, **wedges})
    fd.field(case / '0/p', 'volScalarField', 'p', '[0 2 -2 0 0 0 0]', 'uniform 0', {
        'inlet': {'type': 'zeroGradient'}, 'outlet': {'type': 'fixedValue', 'value': 'uniform 0'}, 'wall': {'type': 'zeroGradient'}, **wedges})
    if not laminar:
        for name, v, wf in (('k', k_in, 'kqRWallFunction'), ('omega', om_in, 'omegaWallFunction')):
            fd.field(case / f'0/{name}', 'volScalarField', name, '[0 2 -2 0 0 0 0]' if name == 'k' else '[0 0 -1 0 0 0 0]', f'uniform {v:.6g}', {
                'inlet': {'type': 'fixedValue', 'value': f'uniform {v:.6g}'}, 'outlet': {'type': 'zeroGradient'},
                'wall': {'type': wf, 'value': f'uniform {v:.6g}'}, **wedges})
        fd.field(case / '0/nut', 'volScalarField', 'nut', '[0 2 -1 0 0 0 0]', 'uniform 0', {
            'inlet': {'type': 'calculated', 'value': 'uniform 0'}, 'outlet': {'type': 'calculated', 'value': 'uniform 0'},
            'wall': {'type': 'nutkWallFunction', 'value': 'uniform 0'}, **wedges})
    fd.write(case / 'constant/transportProperties', 'dictionary', 'transportProperties', {'transportModel': 'Newtonian', 'nu': NU})
    fd.write(case / 'constant/turbulenceProperties', 'dictionary', 'turbulenceProperties',
             {'simulationType': 'laminar'} if laminar else {'simulationType': 'RAS', 'RAS': {'RASModel': 'kOmegaSST', 'turbulence': 'on', 'printCoeffs': 'on'}})
    iters = 4000 if laminar else 3000
    fd.write(case / 'system/controlDict', 'dictionary', 'controlDict', f"""application simpleFoam;
startFrom startTime; startTime 0; stopAt endTime; endTime {iters}; deltaT 1;
writeControl timeStep; writeInterval {iters}; purgeWrite 1; writeFormat ascii; writePrecision 10; timeFormat general;
""")
    fd.write(case / 'system/fvSchemes', 'dictionary', 'fvSchemes', """ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; }
divSchemes { default none; div(phi,U) bounded Gauss linearUpwind grad(U); div(phi,k) bounded Gauss upwind; div(phi,omega) bounded Gauss upwind; div((nuEff*dev2(T(grad(U))))) Gauss linear; }
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
wallDist { method meshWave; }
""")
    fd.write(case / 'system/fvSolution', 'dictionary', 'fvSolution', """solvers
{
    p { solver GAMG; smoother GaussSeidel; tolerance 1e-10; relTol 0.01; }
    "(U|k|omega)" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-10; relTol 0.1; }
}
SIMPLE { consistent yes; nNonOrthogonalCorrectors 0; residualControl { p 1e-7; U 1e-7; "(k|omega)" 1e-7; } }
relaxationFactors { equations { U 0.9; ".*" 0.8; } fields { p 1; } }
""")
    return {'reynolds': reynolds, 'laminar': laminar, 'D_m': D, 'L_m': L, 'mean_velocity_m_s': Um, 'cells': nx * nr, 'nx': nx, 'nr': nr}


def solve(case: Path, reynolds: float, laminar: bool, nx: int = 240, nr: int = 24) -> dict:
    meta = build(case, reynolds, laminar, nx, nr)
    ex.run(case, 'blockMesh', timeout_s=300)
    ex.run(case, 'checkMesh', timeout_s=300)
    log = ex.run(case, 'simpleFoam', timeout_s=3600)
    tdir = max((d for d in case.iterdir() if re.fullmatch(r'\d+', d.name) and d.name != '0'), key=lambda d: int(d.name))
    n = meta['nx'] * meta['nr']
    p, _ = read_field(tdir / 'p', False, n)
    p = p.reshape(meta['nr'], meta['nx']).mean(0)          # blockMesh order: x fastest, then r (radial average, area weights ~ small error)
    x = (np.arange(meta['nx']) + 0.5) * L / meta['nx']
    sel = (x > 0.6 * L) & (x < 0.9 * L)
    slope = float(np.polyfit(x[sel], p[sel], 1)[0])          # kinematic dp/dx
    Um = meta['mean_velocity_m_s']
    f_cfd = -slope * D / (0.5 * Um ** 2)
    f_ref = 64 / reynolds if laminar else colebrook_smooth(reynolds)
    iters = int(re.findall(r'^Time = (\d+)', log, flags=re.M)[-1])
    out = {**meta, 'iterations': iters, 'darcy_f_cfd': f_cfd, 'darcy_f_reference': f_ref,
           'reference': 'Hagen-Poiseuille 64/Re (exact)' if laminar else 'Colebrook-White smooth pipe (empirical)',
           'relative_error': (f_cfd - f_ref) / f_ref,
           'head_loss_per_100m_m': f_cfd * 100 / D * Um ** 2 / (2 * 9.81)}
    (case / 'benchmark.json').write_text(json.dumps(out, indent=1))
    return out


if __name__ == '__main__':
    import sys
    root = Path(sys.argv[1])
    res = [solve(root / 'g0_laminar_re500', 500, True), solve(root / 'g0_rans_re1e5', 1e5, False),
           solve(root / 'g0_laminar_re500_fine', 500, True, 340, 34)]
    print(json.dumps(res, indent=1))
