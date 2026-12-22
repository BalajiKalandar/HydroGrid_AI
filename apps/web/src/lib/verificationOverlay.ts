/**
 * GIS verification overlay: maps the engine's per-step AC load-flow (`step.ac`) and WNTR hydraulic (`step.hydraulic`)
 * results onto registry assets and links, so the map can colour them by band. Read-only: every value and limit comes
 * from the stored step and the synthetic configuration; nothing here changes dispatch or supply.
 */
import { AC_BRANCHES, AC_BUSES, AC_LIMITS, acOf, loadingBand, voltageBand, type AcStep } from './acflow.ts';
import { HYD_LIMITS, HYD_MAINS, HYD_ZONES, hydOf, pressureBand, velocityBand, type HydStep } from './hydraulics.ts';
import { STATUS } from './palette.ts';
import type { Step } from './types.ts';

export type OverlayMode = 'off' | 'ac' | 'hydraulic';
/** Shared band scale for both checks. `none` = element not part of this check, or idle / de-energised this hour. */
export type OverlayBand = 'ok' | 'warning' | 'violation' | 'none';
export interface OverlayMark { band: OverlayBand; label: string; rows: [string, string][] }
export interface Overlay { mode: Exclude<OverlayMode, 'off'>; assets: Map<string, OverlayMark>; links: Map<string, OverlayMark>; note: string }

export const BAND_COLOR: Record<OverlayBand, string> = { ok: STATUS.ok, warning: STATUS.warn, violation: STATUS.crit, none: STATUS.off };
/** Words shown next to the colour, so a band is never colour-only. */
export const BAND_WORD: Record<OverlayBand, string> = { ok: 'within limits', warning: 'warning', violation: 'violation', none: 'not checked / idle' };

/** Key for a registry link, independent of the direction it was drawn in. */
export const linkKey = (a: string, b: string) => [a, b].sort().join('|');

const pct = (f: number) => `${(f * 100).toFixed(0)} %`;
const worst = (...bands: OverlayBand[]): OverlayBand =>
  bands.includes('violation') ? 'violation' : bands.includes('warning') ? 'warning' : bands.includes('ok') ? 'ok' : 'none';
const tag = (band: OverlayBand) => (band === 'warning' ? ' · warning' : band === 'violation' ? ' · VIOLATION' : '');
const fromAc = (b: string): OverlayBand => (b === 'off' ? 'none' : (b as OverlayBand));
const fromHyd = (b: string): OverlayBand => (b === 'idle' ? 'none' : (b as OverlayBand));

/** Registry code of an AC network bus or terminal (`BUS002` → `HG001-P3-BUS002`, `TRF002_HV` → `HG001-P3-TRF002`). */
const acCode = (id: string) => AC_BUSES.find(b => b.id === id)?.assetCode ?? (/^TRF\d{3}_HV$/.test(id) ? `HG001-P3-${id.slice(0, 6)}` : null);

export function acOverlay(ac: AcStep): Overlay {
  const assets = new Map<string, OverlayMark>(), links = new Map<string, OverlayMark>();
  const energised = ac.status === 'solved';
  for (const bus of AC_BUSES) {
    if (!bus.assetCode) continue;
    const pu = ac.bus_voltage_pu[bus.id];
    const band = energised ? fromAc(voltageBand(pu)) : 'none';
    assets.set(bus.assetCode, { band, label: energised && pu !== undefined ? `${bus.id} ${pu.toFixed(3)} pu${tag(band)}` : `${bus.id} de-energised`,
      rows: [['AC voltage', pu !== undefined ? `${pu.toFixed(3)} pu` : '—'], ['Limits', `${AC_LIMITS.voltageMinPu}–${AC_LIMITS.voltageMaxPu} pu`], ['AC band', BAND_WORD[band]]] });
  }
  for (const br of AC_BRANCHES) {
    const loading = br.kind === 'transformer' ? ac.transformer_loading_fraction[br.id] : ac.line_loading_fraction[br.id];
    const out = ac.transformers_out_of_service.includes(br.id);
    const band: OverlayBand = !energised || out ? 'none' : fromAc(loadingBand(loading));
    const status = out ? 'out of service' : !energised ? 'de-energised' : loading !== undefined ? pct(loading) : '—';
    const mark: OverlayMark = { band, label: `${br.id} ${status}${tag(band)}`,
      rows: [[br.kind === 'transformer' ? 'AC transformer loading' : 'AC line loading', status],
        ['Warning / limit', `${pct(AC_LIMITS.loadingWarning)} / ${pct(AC_LIMITS.loadingLimit)}`], ['AC band', BAND_WORD[band]]] };
    if (br.kind === 'transformer' && br.assetCode) {
      assets.set(br.assetCode, mark);
      // The transformer's own registry links (e.g. BUS001 → TRF001 → BUS002) carry its loading.
      links.set(`transformer:${br.assetCode}`, mark);
    } else {
      const [a, b] = br.id.split('-').map(acCode);
      if (a && b) links.set(linkKey(a, b), mark);
    }
  }
  return { mode: 'ac', assets, links,
    note: energised ? `AC load flow, ${ac.solver}; provisional network parameters` : 'Grid outage: the AC network is de-energised this hour (no islanding)' };
}

/** Registry code of a transmission source (`RES002` → lower reservoir, `WTP001_CW` → treatment plant). */
const sourceCode = (source: string) => (source === 'RES002' ? 'HG001-P1-RES002' : `HG001-P4-${source.slice(0, 6)}`);

export function hydraulicOverlay(h: HydStep): Overlay {
  const assets = new Map<string, OverlayMark>(), links = new Map<string, OverlayMark>();
  const issues = [...h.violations.map(i => [i.element, 'violation'] as const), ...h.warnings.map(i => [i.element, 'warning'] as const)];
  const issueBand = (element: string): OverlayBand => worst(...issues.filter(([e]) => e === element).map(([, b]) => b as OverlayBand));
  for (const zone of HYD_ZONES) {
    const s = h.service[zone.id];
    if (!zone.assetCode || !s) continue;
    const band = worst(fromHyd(pressureBand(s.pressure_m, s)), issueBand(zone.id));
    assets.set(zone.assetCode, { band, label: band === 'none' ? `${zone.id} idle` : `${zone.id} ${s.pressure_m.toFixed(1)} m${tag(band)}`,
      rows: [['Service pressure', `${s.pressure_m.toFixed(1)} m`], ['Limits', `${HYD_LIMITS.pressureMinM}–${HYD_LIMITS.pressureMaxM} m`],
        ['Delivered / requested', `${(s.delivered_m3_s * 1e3).toFixed(1)} / ${(s.requested_m3_s * 1e3).toFixed(1)} L/s`], ['Hydraulic band', BAND_WORD[band]]] });
  }
  for (const main of HYD_MAINS) {
    const m = h.transmission[main.id];
    if (!main.assetCode || !m) continue;
    const flowing = m.flow_m3_s > 0;
    const band = flowing ? worst(fromHyd(velocityBand(m.velocity_m_s)), issueBand(main.id)) : worst('none', issueBand(main.id));
    const mark: OverlayMark = { band,
      label: flowing ? `${main.id} lift ${m.required_lift_m.toFixed(0)} m · ${(m.pumping_power_w / 1e3).toFixed(0)} kW${tag(band)}` : `${main.id} no flow`,
      rows: [['Pumped main', main.id], ['Flow', `${(m.flow_m3_s * 1e3).toFixed(1)} L/s`], ['Velocity', `${m.velocity_m_s.toFixed(2)} m/s (warning > ${HYD_LIMITS.velocityWarningMs})`],
        ['Lift needed', `${m.required_lift_m.toFixed(1)} m`], ['Pumping power', `${(m.pumping_power_w / 1e3).toFixed(0)} kW`], ['Hydraulic band', BAND_WORD[band]]] };
    links.set(linkKey(sourceCode(main.source), main.assetCode), mark);
    // Pressure-bearing zones keep their own mark; plants, service tanks and farm zones show the lift into them.
    if (!assets.has(main.assetCode)) assets.set(main.assetCode, mark);
  }
  return { mode: 'hydraulic', assets, links, note: `Steady-state hydraulic check (${h.solver ?? 'WNTR'}); provisional network parameters` };
}

/** Overlay for the selected hour, or undefined when the run has no result of that kind at this step. */
export function overlayFor(mode: OverlayMode, step: Step | undefined): Overlay | undefined {
  if (mode === 'ac') { const ac = acOf(step); return ac ? acOverlay(ac) : undefined; }
  if (mode === 'hydraulic') { const h = hydOf(step); return h ? hydraulicOverlay(h) : undefined; }
  return undefined;
}

/** Mark for a registry link: direct match, or the transformer it connects to (AC). */
export function linkMark(overlay: Overlay, source: string, target: string): OverlayMark | undefined {
  return overlay.links.get(linkKey(source, target))
    ?? (overlay.mode === 'ac' ? overlay.links.get(`transformer:${/TRF00\d/.test(source) ? source : target}`) : undefined);
}
