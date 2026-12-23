"""Minimal OpenFOAM dictionary writer (allowlisted keys only; users never supply dictionaries)."""
from __future__ import annotations

from pathlib import Path

import numpy as np


def header(cls: str, obj: str, location: str = '') -> str:
    loc = f'    location    "{location}";\n' if location else ''
    return f'FoamFile\n{{\n    version     2.0;\n    format      ascii;\n    class       {cls};\n{loc}    object      {obj};\n}}\n'


def fmt(v, indent: int = 0) -> str:
    pad = '    ' * indent
    if isinstance(v, dict):
        out = []
        for k, x in v.items():
            if isinstance(x, dict):
                out.append(f'{pad}{k}\n{pad}{{\n{fmt(x, indent + 1)}{pad}}}\n')
            else:
                out.append(f'{pad}{k} {fmt_value(x)};\n')
        return ''.join(out)
    return fmt_value(v)


def fmt_value(x) -> str:
    if isinstance(x, bool):
        return 'yes' if x else 'no'
    if isinstance(x, (list, tuple)):
        return '(' + ' '.join(fmt_value(e) for e in x) + ')'
    if isinstance(x, float):
        return f'{x:.10g}'
    return str(x)


def write(path: Path, cls: str, obj: str, body: dict | str, location: str = '') -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = body if isinstance(body, str) else fmt(body)
    path.write_text(header(cls, obj, location) + '\n' + text)


def vector_list(v: np.ndarray) -> str:
    return f'nonuniform List<vector>\n{len(v)}\n(\n' + '\n'.join(f'({a:.8g} {b:.8g} {c:.8g})' for a, b, c in v) + '\n)'


def field(path: Path, cls: str, name: str, dims: str, internal: str, boundary: dict[str, dict]) -> None:
    lines = [f'dimensions      {dims};\n', f'internalField   {internal};\n', 'boundaryField\n{\n']
    for patch, bc in boundary.items():
        lines.append(f'    {patch}\n    {{\n')
        for k, v in bc.items():
            lines.append(f'        {k} {v if isinstance(v, str) else fmt_value(v)};\n')
        lines.append('    }\n')
    lines.append('}\n')
    write(path, cls, name, ''.join(lines), '0')
