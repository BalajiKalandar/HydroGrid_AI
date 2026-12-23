"""
HG-SYN-F1: synthetic parametric Francis runner for the fictional HG-001 case (C1, geometry tier G2-sector).

Approved synthetic assumptions (owner decision 2026-12-23, recorded in docs/specifications/HYDROFLOW_SPECIFICATION.md):
  - 50 Hz synchronous unit, 16 poles -> n = 120 f / p = 375 rpm (fixed speed).
  - Main dimensions from the de Siervo & de Leva (1976) statistical Francis sizing correlations for the
    registry duty (6 MW electrical per unit, 48 m nominal net head, generator efficiency 0.96).
  - Thin (zero-thickness) blades with camber from design-point velocity triangles (free-vortex inlet swirl,
    zero outlet swirl), radial leading-edge stacking. Meridional hub/shroud shapes are cubic Bezier curves.
These are reproducible SYNTHETIC dimensions, not OEM or surveyed geometry. Nothing here is experimental data.
"""
from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass, field

import numpy as np

G = 9.81
RHO = 998.2          # water at 20 degC [kg/m3]
NU = 1.002e-3 / RHO  # kinematic viscosity [m2/s]


@dataclass(frozen=True)
class Duty:
    """Registry duty used for sizing (HG-001 case.json / registry, verified 2026-12-23)."""
    rated_electrical_w: float = 6.0e6
    generator_efficiency: float = 0.96
    nominal_net_head_m: float = 48.0
    min_flow_m3_s: float = 6.0
    max_flow_m3_s: float = 15.0
    frequency_hz: float = 50.0
    poles: int = 16                     # owner-approved synthetic assumption

    @property
    def speed_rpm(self) -> float:
        return 120.0 * self.frequency_hz / self.poles

    @property
    def omega(self) -> float:
        return 2 * math.pi * self.speed_rpm / 60.0


@dataclass(frozen=True)
class RunnerParams:
    """Every geometric and design parameter of HG-SYN-F1 (metres, radians, SI)."""
    duty: Duty = field(default_factory=Duty)
    blades: int = 13
    design_flow_m3_s: float = 13.0        # design (best-efficiency target) flow for camber; synthetic
    design_hydraulic_efficiency: float = 0.94  # used only to size inlet swirl in the camber design
    r_domain_inlet: float = 0.0           # filled by derive(): vaneless gap circle (1.2 x crown inlet radius)
    b0: float = 0.0                       # distributor height (de Siervo H2)
    r_inlet_crown: float = 0.0            # D2/2
    r_outlet_band: float = 0.0            # D3/2
    r_hub_outlet: float = 0.0             # crown/cone radius at the domain outlet
    z_outlet: float = -1.0                # domain outlet plane (draft-tube cone entry), m
    specific_speed_ns: float = 0.0        # metric n_s = n sqrt(P_kW) / H^1.25
    blade_te_z_band: float = -0.38        # trailing edge position on the band (z)
    stacking: str = 'radial leading edge'

    def manifest(self) -> dict:
        d = asdict(self)
        d['duty']['speed_rpm'] = self.duty.speed_rpm
        d['duty']['omega_rad_s'] = self.duty.omega
        return d


def derive(duty: Duty | None = None, blades: int = 13) -> RunnerParams:
    """Main dimensions from de Siervo & de Leva (1976): Water Power & Dam Construction 28(12)."""
    duty = duty or Duty()
    h = duty.nominal_net_head_m
    p_shaft_kw = duty.rated_electrical_w / duty.generator_efficiency / 1e3
    n = duty.speed_rpm
    ns = n * math.sqrt(p_shaft_kw) / h ** 1.25
    d3 = 84.5 * (0.31 + 2.488e-3 * ns) * math.sqrt(h) / n          # runner outlet (band) diameter
    d2 = d3 / (0.96 + 3.8e-4 * ns)                                   # crown-side inlet diameter
    h2 = d3 / (3.16 - 1.3e-3 * ns) if ns > 110 else d3 * (-0.05 + 42 / ns)  # distributor height
    return RunnerParams(duty=duty, blades=blades, r_domain_inlet=round(1.2 * d2 / 2, 4), b0=round(h2, 4),
                        r_inlet_crown=round(d2 / 2, 4), r_outlet_band=round(d3 / 2, 4),
                        r_hub_outlet=round(0.35 * d3 / 2, 4), specific_speed_ns=round(ns, 2))


# ---------------------------------------------------------------- meridional channel
def _bezier(p: np.ndarray, t: np.ndarray) -> np.ndarray:
    t = t[:, None]
    return ((1 - t) ** 3) * p[0] + 3 * ((1 - t) ** 2) * t * p[1] + 3 * (1 - t) * t ** 2 * p[2] + t ** 3 * p[3]


def _arc_resample(p: np.ndarray, s: np.ndarray, dense: int = 4000) -> np.ndarray:
    """Points on the Bezier curve at normalised arc length s (r, z)."""
    t = np.linspace(0, 1, dense)
    c = _bezier(p, t)
    L = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))])
    L /= L[-1]
    return np.stack([np.interp(s, L, c[:, 0]), np.interp(s, L, c[:, 1])], axis=1)


def meridional_curves(rp: RunnerParams) -> tuple[np.ndarray, np.ndarray]:
    """Control points (r, z) of the crown (hub) and band (shroud) curves: radial inflow, axial outflow."""
    R, b, ro, rh, zo = rp.r_domain_inlet, rp.b0, rp.r_outlet_band, rp.r_hub_outlet, rp.z_outlet
    hub = np.array([[R, b], [0.55 * R, b], [rh, b - 0.25 * b], [rh, zo]])
    shroud = np.array([[R, 0.0], [0.97 * ro, 0.0], [0.94 * ro, 0.6 * zo], [1.03 * ro, zo]])
    return hub, shroud


def _cluster(n: int, beta: float, both: bool = True) -> np.ndarray:
    """0..1 distribution clustered at both ends (tanh) or at the start only."""
    x = np.linspace(0, 1, n + 1)
    if beta <= 0:
        return x
    if both:
        return 0.5 * (1 + np.tanh(beta * (2 * x - 1)) / math.tanh(beta))
    return 1 + np.tanh(beta * (x - 1)) / math.tanh(beta)


@dataclass(frozen=True)
class MeshSpec:
    """Cell counts per region. Level 0/1/2 = coarse/medium/fine (spacing ratio ~1.4)."""
    n_up: int
    n_blade: int
    n_down: int
    n_pitch: int
    n_span: int

    @staticmethod
    def level(lv: int) -> 'MeshSpec':
        f = [1.0, 1.4, 1.96][lv]
        base = dict(n_up=12, n_blade=36, n_down=18, n_pitch=20, n_span=16)
        return MeshSpec(**{k: max(4, int(round(v * f))) for k, v in base.items()})

    @property
    def cells(self) -> int:
        return (self.n_up + self.n_blade + self.n_down) * self.n_pitch * self.n_span


@dataclass
class RunnerGrid:
    points: np.ndarray        # (Ni+1, Nj+1, Nk+1, 3) cartesian
    i_le: int                 # first blade face index along i
    i_te: int                 # last blade face index along i
    pitch: float              # rad
    beta: dict                # design blade angles per span (deg) for the manifest
    s: np.ndarray             # meridional parameter per i
    span: np.ndarray          # span parameter per k
    rz: np.ndarray            # (Ni+1, Nk+1, 2) meridional coordinates
    theta_camber: np.ndarray  # (Ni+1, Nk+1)


def build_grid(rp: RunnerParams, ms: MeshSpec) -> RunnerGrid:
    hub_c, shr_c = meridional_curves(rp)
    om = rp.duty.omega
    # Leading edge where the crown reaches the inlet radius; trailing edge at the chosen band z.
    sd = np.linspace(0, 1, 4001)
    hub_d, shr_d = _arc_resample(hub_c, sd), _arc_resample(shr_c, sd)
    s_le = float(sd[np.argmin(np.abs(hub_d[:, 0] - rp.r_inlet_crown))])
    s_te = float(sd[np.argmin(np.abs(shr_d[:, 1] - rp.blade_te_z_band))])
    # Meridional parameter: three regions, clustered towards the blade edges.
    up = s_le * (1 - _cluster(ms.n_up, 1.2, both=False)[::-1])      # clustered towards the leading edge
    blade = s_le + (s_te - s_le) * _cluster(ms.n_blade, 1.0)
    down = s_te + (1 - s_te) * _cluster(ms.n_down, 1.0, both=False) ** 1.4
    s = np.concatenate([up, blade[1:], down[1:]])
    i_le, i_te = ms.n_up, ms.n_up + ms.n_blade
    span = _cluster(ms.n_span, 1.3)
    hub, shr = _arc_resample(hub_c, s), _arc_resample(shr_c, s)
    rz = hub[:, None, :] * (1 - span[None, :, None]) + shr[:, None, :] * span[None, :, None]   # quasi-orthogonals

    # Design velocity triangles. Areas of the LE / TE surfaces of revolution (2 pi r dl).
    def rev_area(i: int) -> float:
        line = rz[i]
        seg = np.linalg.norm(np.diff(line, axis=0), axis=1)
        rmid = 0.5 * (line[1:, 0] + line[:-1, 0])
        return float(np.sum(2 * math.pi * rmid * seg))
    Qd, H, eta = rp.design_flow_m3_s, rp.duty.nominal_net_head_m, rp.design_hydraulic_efficiency
    K = G * H * eta / om                       # r*cu at the leading edge (free vortex), zero exit swirl
    cm1, cm2 = Qd / rev_area(i_le), Qd / rev_area(i_te)
    nk = rz.shape[1]
    beta = np.zeros((len(s), nk))
    m = np.zeros((len(s), nk))
    for k in range(nk):
        seg = np.linalg.norm(np.diff(rz[:, k], axis=0), axis=1)
        m[1:, k] = np.cumsum(seg)
        r1, r2 = rz[i_le, k, 0], rz[i_te, k, 0]
        b1 = math.atan2(cm1, om * r1 - K / r1)
        b2 = math.atan2(cm2, om * r2)
        x = (m[:, k] - m[i_le, k]) / (m[i_te, k] - m[i_le, k])
        beta[:, k] = np.where(x <= 0, b1, np.where(x >= 1, b2, b1 + (b2 - b1) * (3 * x ** 2 - 2 * x ** 3)))
    # Equal-wrap blade design: inlet/outlet angles stay at the velocity-triangle values; a mid-chord bulge
    # A*sin(pi x) per span is solved so every section wraps the span-mean angle (reduces twist, a common design
    # practice). Angles are kept within [8, 75] deg.
    def wrap(k: int, amp: float) -> float:
        x = np.clip((m[:, k] - m[i_le, k]) / (m[i_te, k] - m[i_le, k]), 0, 1)
        b = np.clip(beta[:, k] + amp * np.sin(np.pi * x), math.radians(8), math.radians(75))
        f = 1 / (rz[:, k, 0] * np.tan(b))
        sl = slice(i_le, i_te + 1)
        return float(np.sum(0.5 * (f[sl][1:] + f[sl][:-1]) * np.diff(m[sl, k])))
    target = float(np.mean([wrap(k, 0.0) for k in range(nk)]))
    for k in range(nk):
        lo, hi = -0.6, 0.9                     # wrap decreases with amp
        for _ in range(60):
            mid_a = 0.5 * (lo + hi)
            if wrap(k, mid_a) > target:
                lo = mid_a
            else:
                hi = mid_a
        x = np.clip((m[:, k] - m[i_le, k]) / (m[i_te, k] - m[i_le, k]), 0, 1)
        beta[:, k] = np.clip(beta[:, k] + 0.5 * (lo + hi) * np.sin(np.pi * x), math.radians(8), math.radians(75))
    # Blade/mesh-line wrap: d(theta)/dm = -1/(r tan beta) in the blade. Upstream (vaneless gap) mesh lines are
    # radial and downstream lines straighten to axial, which keeps those cells near-orthogonal.
    dth = -1.0 / (rz[:, :, 0] * np.tan(beta))
    fade = np.ones(len(s))
    fade[:i_le] = 0.0
    fade[i_te:] = np.linspace(1, 0, len(s) - i_te) ** 2
    dth *= fade[:, None]
    theta = np.zeros_like(dth)
    for k in range(nk):
        mid = 0.5 * (dth[1:, k] + dth[:-1, k]) * np.diff(m[:, k])
        th = np.concatenate([[0], np.cumsum(mid)])
        theta[:, k] = th - th[i_le]           # radial leading-edge stacking: theta = 0 on the leading edge
    # Upstream mesh lines are radial (theta = 0); downstream lines blend to a common angle at the outlet plane.
    n_dn = len(s) - i_te
    w_dn = np.linspace(0, 1, n_dn) ** 2
    common = float(np.mean(theta[i_te]))
    theta[i_te:] = theta[i_te][None, :] + (common - theta[i_te][None, :]) * w_dn[:, None] + (theta[i_te:] - theta[i_te][None, :])
    pitch = 2 * math.pi / rp.blades
    eta_j = _cluster(ms.n_pitch, 1.1)
    # Sheared pitch lines inside the blade row: the point on the adjacent blade is moved along the streamline by
    # S = (2 pi r / Z) sin(2 beta) / 2, which makes the pitch line normal to a locally straight camber line. The
    # shear tapers to zero at the leading and trailing edges so both blade surfaces start and end on grid lines and
    # the periodic regions match face-to-face (conformal rotational cyclic).
    xb = np.clip((np.arange(len(s)) - i_le) / max(1, i_te - i_le), 0, 1)
    taper = np.clip(np.minimum(xb, 1 - xb) / 0.35, 0, 1)
    taper = taper * taper * (3 - 2 * taper)
    shear = (pitch * rz[:, :, 0]) * np.sin(2 * beta) / 2 * taper[:, None]            # (Ni+1, Nk+1)
    # Keep grid lines monotonic: |dS/dm| <= 0.85 along every streamline (scales the shear down where needed).
    for k in range(nk):
        slope = np.abs(np.diff(shear[:, k]) / np.maximum(np.diff(m[:, k]), 1e-12)).max()
        if slope > 0.85:
            shear[:, k] *= 0.85 / slope
    ni, nj = len(s), len(eta_j)
    pts = np.zeros((ni, nj, nk, 3))
    for k in range(nk):
        mk = m[:, k]
        for j, e in enumerate(eta_j):
            mm = np.clip(mk + e * shear[:, k], mk[0], mk[-1])
            r = np.interp(mm, mk, rz[:, k, 0])
            z = np.interp(mm, mk, rz[:, k, 1])
            th = np.interp(mm, mk, theta[:, k]) + e * pitch
            pts[:, j, k] = np.stack([r * np.cos(th), r * np.sin(th), z], axis=1)
    return RunnerGrid(points=pts, i_le=i_le, i_te=i_te, pitch=pitch, s=s, span=span, rz=rz, theta_camber=theta,
                      beta={'inlet_deg_hub_mid_shroud': [round(math.degrees(beta[i_le, k]), 2) for k in (0, nk // 2, nk - 1)],
                            'outlet_deg_hub_mid_shroud': [round(math.degrees(beta[i_te, k]), 2) for k in (0, nk // 2, nk - 1)],
                            'wrap_deg_hub_mid_shroud': [round(math.degrees(theta[i_te, k] - theta[i_le, k]), 2) for k in (0, nk // 2, nk - 1)]})


def geometry_manifest(rp: RunnerParams, grid: RunnerGrid) -> dict:
    hub_c, shr_c = meridional_curves(rp)
    nk = grid.rz.shape[1] - 1
    le, te = grid.rz[grid.i_le], grid.rz[grid.i_te]
    body = {
        'geometry_id': 'HG-SYN-F1', 'tier': 'G2-sector (single rotating blade passage, periodic)',
        'provenance': 'synthetic parametric; de Siervo & de Leva (1976) sizing correlations; owner-approved assumptions 2026-12-23',
        'licence': 'Generated by HydroGrid AI (project licence); no third-party CAD',
        'units': 'SI (m, rad); z axis = shaft axis, flow exits towards -z; rotation +z (right hand)',
        'parameters': rp.manifest(),
        'meridional_bezier_crown_rz': hub_c.round(5).tolist(), 'meridional_bezier_band_rz': shr_c.round(5).tolist(),
        'leading_edge_rz_crown_band': [le[0].round(4).tolist(), le[nk].round(4).tolist()],
        'trailing_edge_rz_crown_band': [te[0].round(4).tolist(), te[nk].round(4).tolist()],
        'runner_outlet_diameter_at_te_band_m': round(2 * float(te[nk][0]), 4),
        'design_blade_angles_from_tangential': grid.beta,
        'blade_thickness': 'zero (thin-blade representation; blockage and leading-edge thickness losses not modelled)',
        'not_included': ['spiral casing', 'stay vanes', 'guide vanes (represented by the prescribed inlet flow angle)',
                         'labyrinth seals and leakage', 'disc friction', 'blade thickness'],
    }
    body['geometry_sha256'] = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
    return body
