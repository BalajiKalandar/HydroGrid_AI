"""
Run allowlisted OpenFOAM utilities on a generated case: no user-supplied commands or dictionaries.
Each command runs in its own process group with a timeout and can be cancelled (case/CANCEL flag file).
"""
from __future__ import annotations

import os
import re
import signal
import subprocess
import time
from pathlib import Path
from typing import Callable

ALLOWED = {'topoSet', 'checkMesh', 'blockMesh', 'decomposePar', 'reconstructPar', 'simpleFoam', 'foamToVTK', 'postProcess'}


class Cancelled(Exception):
    pass


class SolverError(Exception):
    pass


def run(case: Path, app: str, args: list[str] | None = None, *, np_: int = 1, timeout_s: float = 7200,
        log: str | None = None, on_tick: Callable[[], None] | None = None) -> str:
    if app not in ALLOWED:
        raise ValueError(f'{app} is not an allowlisted OpenFOAM application')
    safe = [a for a in (args or []) if re.fullmatch(r'-?[A-Za-z0-9_.]+', a)]
    if len(safe) != len(args or []):
        raise ValueError('unsafe argument')
    cmd = ' '.join([app, *safe])
    if np_ > 1:
        cmd = f'mpirun -np {int(np_)} --oversubscribe {cmd} -parallel'
    logf = case / (log or f'log.{app}')
    env = dict(os.environ, OMPI_ALLOW_RUN_AS_ROOT='1', OMPI_ALLOW_RUN_AS_ROOT_CONFIRM='1', OMP_NUM_THREADS='1')
    with open(logf, 'a') as out:
        proc = subprocess.Popen(['bash', '-lc', cmd], cwd=case, stdout=out, stderr=subprocess.STDOUT,
                                start_new_session=True, env=env)
        t0 = time.monotonic()
        while proc.poll() is None:
            time.sleep(1.0)
            if on_tick:
                on_tick()
            if (case / 'CANCEL').exists():
                _kill(proc)
                raise Cancelled(app)
            if time.monotonic() - t0 > timeout_s:
                _kill(proc)
                raise SolverError(f'{app} exceeded {timeout_s:.0f} s')
    text = logf.read_text(errors='replace')
    if proc.returncode != 0 or 'FOAM FATAL' in text:
        tail = '\n'.join(text.splitlines()[-25:])
        raise SolverError(f'{app} failed (exit {proc.returncode}):\n{tail}')
    return text


def _kill(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(10)
    except Exception:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            pass


def set_control(case: Path, **values) -> None:
    p = case / 'system/controlDict'
    s = p.read_text()
    for k, v in values.items():
        s = re.sub(rf'^{k}\s+[^;]+;', f'{k} {v};', s, count=1, flags=re.M)
    p.write_text(s)


def last_iteration(case: Path, log: str = 'log.simpleFoam') -> int:
    f = case / log
    if not f.exists():
        return 0
    hits = re.findall(r'^Time = (\d+)', f.read_text(errors='replace'), flags=re.M)
    return int(hits[-1]) if hits else 0
