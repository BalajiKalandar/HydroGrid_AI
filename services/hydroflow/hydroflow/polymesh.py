"""
Structured hexahedral grid -> OpenFOAM polyMesh (points, faces, owner, neighbour, boundary), ASCII.

Cells are indexed c = i + Ni*(j + Nj*k); internal faces are written in upper-triangular order (owner ascending,
then neighbour ascending), boundary faces grouped per patch. Face orientation is checked numerically
(owner -> neighbour / outward). Cyclic pairs are written with identical (i, k) face ordering on both sides.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np

HEADER = """FoamFile
{{
    version     2.0;
    format      ascii;
    class       {cls};
    location    "constant/polyMesh";
    object      {obj};
}}
"""


def _faces_plane(Ni: int, Nj: int, Nk: int, axis: str, plane: int, sel: np.ndarray | None = None):
    """Point-index quads on a constant-index plane, ordered with normal along +axis.
    Returns (quads (n,4), cell index pairs per quad as (i,j,k) of the lower-side cell)."""
    P = lambda i, j, k: i + (Ni + 1) * (j + (Nj + 1) * k)
    if axis == 'i':
        j, k = np.meshgrid(np.arange(Nj), np.arange(Nk), indexing='ij')
        j, k = j.ravel(order='F'), k.ravel(order='F')
        i = np.full_like(j, plane)
        q = np.stack([P(i, j, k), P(i, j + 1, k), P(i, j + 1, k + 1), P(i, j, k + 1)], 1)
        return q, (i, j, k)
    if axis == 'j':
        i, k = np.meshgrid(np.arange(Ni), np.arange(Nk), indexing='ij')
        i, k = i.ravel(order='F'), k.ravel(order='F')
        j = np.full_like(i, plane)
        q = np.stack([P(i, j, k), P(i, j, k + 1), P(i + 1, j, k + 1), P(i + 1, j, k)], 1)
        return q, (i, j, k)
    i, j = np.meshgrid(np.arange(Ni), np.arange(Nj), indexing='ij')
    i, j = i.ravel(order='F'), j.ravel(order='F')
    k = np.full_like(i, plane)
    q = np.stack([P(i, j, k), P(i + 1, j, k), P(i + 1, j + 1, k), P(i, j + 1, k)], 1)
    return q, (i, j, k)


def write_structured(case: Path, pts: np.ndarray, patches: list[dict]) -> dict:
    """
    pts: (Ni+1, Nj+1, Nk+1, 3). patches: ordered list of
      {'name', 'type', 'side': one of i0,i1,j0,j1,k0,k1, 'mask': optional bool array over that side's faces
       (shape (Ni,Nk) for j-sides, (Nj,Nk) for i-sides, (Ni,Nj) for k-sides), 'extra': dict of boundary keys}
    Every boundary face must belong to exactly one patch.
    """
    Ni, Nj, Nk = pts.shape[0] - 1, pts.shape[1] - 1, pts.shape[2] - 1
    flat = pts.transpose(2, 1, 0, 3).reshape(-1, 3)            # point id = i + (Ni+1)*(j + (Nj+1)*k)
    C = lambda i, j, k: i + Ni * (j + Nj * k)

    # Internal faces.
    own, nei, quads = [], [], []
    for axis, n in (('i', Ni), ('j', Nj), ('k', Nk)):
        for plane in range(1, n):
            q, (i, j, k) = _faces_plane(Ni, Nj, Nk, axis, plane)
            lo = (i - 1, j, k) if axis == 'i' else (i, j - 1, k) if axis == 'j' else (i, j, k - 1)
            own.append(C(*lo)); nei.append(C(i, j, k)); quads.append(q)
    own, nei, quads = np.concatenate(own), np.concatenate(nei), np.concatenate(quads)
    order = np.lexsort((nei, own))
    own, nei, quads = own[order], nei[order], quads[order]

    # Orientation check on a sample (structured grid: one sign for each family).
    flip_internal = _orientation_flip(flat, quads[:200], own[:200], nei[:200], Ni, Nj, Nk, pts)
    if flip_internal:
        quads = quads[:, ::-1]

    # Boundary faces grouped by patch.
    side_faces = {}
    for side in ('i0', 'i1', 'j0', 'j1', 'k0', 'k1'):
        axis, end = side[0], side[1] == '1'
        n = {'i': Ni, 'j': Nj, 'k': Nk}[axis]
        q, (i, j, k) = _faces_plane(Ni, Nj, Nk, axis, n if end else 0)
        cell = (i - 1, j, k) if (axis == 'i' and end) else (i, j - 1, k) if (axis == 'j' and end) else (i, j, k - 1) if (axis == 'k' and end) else (i, j, k)
        # +axis ordering is outward on the high side; reverse on the low side. Apply the global flip too.
        if not end:
            q = q[:, ::-1]
        if flip_internal:
            q = q[:, ::-1]
        side_faces[side] = (q, C(*cell))
    used = {s: np.zeros(len(side_faces[s][0]), bool) for s in side_faces}
    b_quads, b_own, boundary = [], [], []
    start = len(own)
    for p in patches:
        q, c = side_faces[p['side']]
        mask = np.ones(len(q), bool) if p.get('mask') is None else np.asarray(p['mask']).ravel(order='F')
        if np.any(used[p['side']] & mask):
            raise ValueError(f"patch {p['name']} overlaps another patch")
        used[p['side']] |= mask
        b_quads.append(q[mask]); b_own.append(c[mask])
        boundary.append((p, int(mask.sum()), start))
        start += int(mask.sum())
    for s, u in used.items():
        if not u.all():
            raise ValueError(f'side {s}: {int((~u).sum())} faces without a patch')

    faces = np.concatenate([quads] + b_quads)
    owner = np.concatenate([own] + b_own)
    d = case / 'constant' / 'polyMesh'
    d.mkdir(parents=True, exist_ok=True)
    note = f'nPoints:{len(flat)} nCells:{Ni * Nj * Nk} nFaces:{len(faces)} nInternalFaces:{len(own)}'
    with open(d / 'points', 'w') as f:
        f.write(HEADER.format(cls='vectorField', obj='points'))
        f.write(f'{len(flat)}\n(\n' + '\n'.join(f'({x:.9g} {y:.9g} {z:.9g})' for x, y, z in flat) + '\n)\n')
    with open(d / 'faces', 'w') as f:
        f.write(HEADER.format(cls='faceList', obj='faces'))
        f.write(f'{len(faces)}\n(\n' + '\n'.join(f'4({a} {b} {c} {e})' for a, b, c, e in faces) + '\n)\n')
    for name, arr in (('owner', owner), ('neighbour', nei)):
        with open(d / name, 'w') as f:
            f.write(HEADER.format(cls='labelList', obj=name).replace('    object', f'    note        "{note}";\n    object'))
            f.write(f'{len(arr)}\n(\n' + '\n'.join(map(str, arr)) + '\n)\n')
    with open(d / 'boundary', 'w') as f:
        f.write(HEADER.format(cls='polyBoundaryMesh', obj='boundary'))
        f.write(f'{len(boundary)}\n(\n')
        for p, n, st in boundary:
            f.write(f"    {p['name']}\n    {{\n        type {p['type']};\n        nFaces {n};\n        startFace {st};\n")
            for k, v in (p.get('extra') or {}).items():
                f.write(f'        {k} {v};\n')
            f.write('    }\n')
        f.write(')\n')
    return {'cells': Ni * Nj * Nk, 'points': len(flat), 'faces': len(faces), 'internal_faces': len(own),
            'patches': {p['name']: n for p, n, _ in boundary}}


def _orientation_flip(flat, quads, own, nei, Ni, Nj, Nk, pts) -> bool:
    """True if internal faces point from neighbour to owner (left-handed grid)."""
    centres = pts[:-1, :-1, :-1] + pts[1:, :-1, :-1] + pts[:-1, 1:, :-1] + pts[:-1, :-1, 1:] \
        + pts[1:, 1:, :-1] + pts[1:, :-1, 1:] + pts[:-1, 1:, 1:] + pts[1:, 1:, 1:]
    centres = (centres / 8).transpose(2, 1, 0, 3).reshape(-1, 3)
    a, b, c, d = (flat[quads[:, n]] for n in range(4))
    normal = np.cross(c - a, d - b)
    sign = np.einsum('ij,ij->i', normal, centres[nei] - centres[own])
    if np.all(sign > 0):
        return False
    if np.all(sign < 0):
        return True
    raise ValueError('inconsistent face orientation (degenerate or folded cells)')


def rotational_cyclic(name: str, partner: str, angle_deg: float) -> dict:
    return {'neighbourPatch': partner, 'transform': 'rotational', 'rotationAxis': '(0 0 1)',
            'rotationCentre': '(0 0 0)', 'rotationAngle': f'{angle_deg:.12g}', 'matchTolerance': '1e-4'}


def cell_centres(pts: np.ndarray) -> np.ndarray:
    c = pts[:-1, :-1, :-1] + pts[1:, :-1, :-1] + pts[:-1, 1:, :-1] + pts[:-1, :-1, 1:] \
        + pts[1:, 1:, :-1] + pts[1:, :-1, 1:] + pts[:-1, 1:, 1:] + pts[1:, 1:, 1:]
    return c / 8                                                  # (Ni, Nj, Nk, 3)


def degrees(rad: float) -> float:
    return rad * 180 / math.pi


def nonortho_by_family(pts: np.ndarray, regions: dict[str, slice] | None = None) -> dict:
    """Mean / max non-orthogonality (deg) of internal faces per index direction, optionally per i-region."""
    cc = cell_centres(pts)
    out = {}
    for ax, name in enumerate('ijk'):
        a = cc.take(range(0, cc.shape[ax] - 1), axis=ax)
        b = cc.take(range(1, cc.shape[ax]), axis=ax)
        d = b - a
        # face quad on the shared plane
        sl = [slice(None)] * 3
        sl[ax] = slice(1, pts.shape[ax] - 1)
        P = pts[tuple(sl)]
        if ax == 0:
            q = (P[:, :-1, :-1], P[:, 1:, :-1], P[:, 1:, 1:], P[:, :-1, 1:])
        elif ax == 1:
            q = (P[:-1, :, :-1], P[:-1, :, 1:], P[1:, :, 1:], P[1:, :, :-1])
        else:
            q = (P[:-1, :-1, :], P[1:, :-1, :], P[1:, 1:, :], P[:-1, 1:, :])
        n = np.cross(q[2] - q[0], q[3] - q[1])
        cos = np.abs(np.einsum('...k,...k', n, d)) / (np.linalg.norm(n, axis=-1) * np.linalg.norm(d, axis=-1) + 1e-30)
        ang = np.degrees(np.arccos(np.clip(cos, 0, 1)))
        regs = regions or {'all': slice(None)}
        for rn, rs in regs.items():
            v = ang[rs] if ax != 0 else ang[rs.start if rs.start is None else max(0, rs.start - 0): rs.stop]
            out[f'{name}:{rn}'] = (round(float(v.mean()), 1), round(float(v.max()), 1))
    return out
