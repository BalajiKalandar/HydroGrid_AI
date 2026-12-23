"""End-to-end runner case: generate -> mesh checks -> staged parallel solve -> post-process -> result.json."""
from __future__ import annotations

import json
import re
import shutil
import time
from pathlib import Path
from typing import Callable

from . import execute as ex
from .post import analyse
from .runner_case import OperatingPoint, build, write_numerics

STAGE1 = 300          # first-order start-up iterations


def mesh_quality(log: str) -> dict:
    g = lambda pat: (float(m.group(1).rstrip('.')) if (m := re.search(pat, log)) else None)
    return {'cells': g(r'cells:\s+(\d+)'), 'max_non_orthogonality_deg': g(r'non-orthogonality Max: ([\d.eE+-]+)'),
            'mean_non_orthogonality_deg': g(r'non-orthogonality Max: [\d.eE+-]+ average: ([\d.eE+-]+)'),
            'max_skewness': g(r'Max skewness = ([\d.eE+-]+)'), 'max_aspect_ratio': g(r'Max aspect ratio = ([\d.eE+-]+)'),
            'min_volume_m3': g(r'Min volume = ([\d.eE+-]+)'),
            'severely_non_orthogonal_faces': g(r'severely non-orthogonal \(> 70 degrees\) faces: (\d+)'),
            'failed_checks': int(g(r'Failed (\d+) mesh checks') or 0),
            'checkmesh_ok_except_non_orthogonality': 'Failed' not in log or bool(re.search(r'Failed 1 mesh checks', log) and 'severely non-orthogonal' in log)}


def solve_runner(case: Path, op: OperatingPoint, threads: int = 4, progress: Callable[[str, dict], None] | None = None) -> dict:
    report = progress or (lambda stage, info: None)
    if case.exists():
        shutil.rmtree(case)
    t0 = time.time()
    report('geometry_mesh', {})
    setup = build(case, op)
    ex.run(case, 'topoSet', timeout_s=600)
    qlog = ex.run(case, 'checkMesh', timeout_s=600)
    quality = mesh_quality(qlog)
    if quality['min_volume_m3'] is None or quality['min_volume_m3'] <= 0:
        raise ex.SolverError('mesh has non-positive cell volumes')
    n = max(1, threads)
    if n > 1:
        ex.set_control(case, endTime=STAGE1, writeInterval=STAGE1)
        (case / 'system/decomposeParDict').write_text((case / 'system/decomposeParDict').read_text().replace('numberOfSubdomains 4', f'numberOfSubdomains {n}'))
        ex.run(case, 'decomposePar', ['-force'], timeout_s=600)
    else:
        ex.set_control(case, endTime=STAGE1, writeInterval=STAGE1)
    tick = lambda: report('solving', {'iteration': ex.last_iteration(case)})
    report('solving', {'iteration': 0, 'stage': 'first-order start-up'})
    ex.run(case, 'simpleFoam', np_=n, timeout_s=4 * 3600, on_tick=tick)
    write_numerics(case, second_order=True)
    ex.set_control(case, startFrom='latestTime', endTime=op.iterations, writeInterval=op.iterations)
    report('solving', {'iteration': STAGE1, 'stage': 'second-order'})
    ex.run(case, 'simpleFoam', np_=n, timeout_s=8 * 3600, on_tick=tick)
    if n > 1:
        ex.run(case, 'reconstructPar', ['-latestTime'], timeout_s=1200)
    report('postprocessing', {})
    result = analyse(case)
    result['mesh_quality'] = quality
    result['wall_time_s'] = round(time.time() - t0, 1)
    result['threads'] = n
    result['setup'] = {k: setup[k] for k in ('guide_vane_calibration', 'inlet_meridional_velocity_m_s', 'inlet_tangential_velocity_m_s',
                                              'turbulence_intensity', 'mixing_length_m', 'solver', 'mesh_spec')}
    (case / 'hydroflow/result.json').write_text(json.dumps(result, indent=1))
    for d in case.glob('processor*'):
        shutil.rmtree(d, ignore_errors=True)
    return result


if __name__ == '__main__':
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('case'); ap.add_argument('--flow', type=float, required=True); ap.add_argument('--opening', type=float, required=True)
    ap.add_argument('--mesh', type=int, default=0); ap.add_argument('--iterations', type=int, default=1500); ap.add_argument('--threads', type=int, default=4)
    a = ap.parse_args()
    r = solve_runner(Path(a.case), OperatingPoint(a.flow, a.opening, a.mesh, a.iterations), a.threads,
                     lambda s, i: print(f'[{time.strftime("%H:%M:%S")}] {s} {i}', flush=True))
    print(json.dumps({k: r[k] for k in ('performance', 'checks', 'convergence', 'mesh_quality', 'wall_time_s', 'cavitation_screening')}, indent=1))
