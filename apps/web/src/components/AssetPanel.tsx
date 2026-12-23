import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import { Boxes, MessageSquareText, Volume2, Waves, X } from 'lucide-react';
import { useAsset, useAssets, useSourceIds } from '../api.ts';
import { TWIN_TITLE, twinKindFor } from '../lib/twins.ts';
import { Twin } from './twins/Twin.tsx';
import { useApp } from '../store.ts';
import { PHASE_NAME } from '../lib/gisStyle.ts';
import { m3, mcm, mw, pct } from '../lib/format.ts';
import type { Step } from '../lib/types.ts';
import { Badge, Button, Card, Empty, KeyValues } from './ui.tsx';
import { getAudioManager } from '../lib/audio/manager.ts';
import { useAudioRuntime } from '../lib/audio/runtime.ts';

/** Live values the engine maps to an asset (solver mapping); other assets show registry data only. */
export function liveValues(code: string, s: Step): [string, string][] {
  const unit = (prefix: string) => Number(code.slice(-3)) - 1;
  if (code === 'HG001-P1-RES001') return [['Storage', mcm(s.upper_storage_end_m3)], ['Level', `${s.upper_level_end_m.toFixed(2)} m`], ['Spill', m3(s.upper_spill_m3)]];
  if (code === 'HG001-P1-RES002') return [['Storage', mcm(s.lower_storage_end_m3)], ['Level', `${s.lower_level_end_m.toFixed(2)} m`], ['Overflow', m3(s.lower_spill_m3)]];
  if (code === 'HG001-P1-PST001') return [['Turbine flow', `${s.hydro_flow_m3_s.toFixed(2)} m³/s`], ['Net head', s.hydro_net_head_m ? `${s.hydro_net_head_m.toFixed(2)} m` : '—']];
  if (/HG001-P2-(TRB|GEN)00[1-4]/.test(code)) { const i = unit('U'); return [['Status', s.hydro_unit_status[i]], ['Power', mw(s.hydro_unit_power_w[i])], ['Flow', `${s.hydro_unit_flow_m3_s[i].toFixed(2)} m³/s`]]; }
  if (/HG001-P4-PMP00[1-4]/.test(code)) { const i = unit('P'); return [['Status', s.pump_unit_status[i]], ['Power', mw(s.pump_unit_power_w[i])], ['Head', s.pump_head_m ? `${s.pump_head_m.toFixed(1)} m` : '—']]; }
  if (code === 'HG001-P4-RPL001') return [['Return flow', `${s.pump_flow_m3_s.toFixed(2)} m³/s`], ['Arrives upper', 'next hour']];
  if (/HG001-P2-FPV0\d\d/.test(code)) return [['Block AC', mw(s.solar_block_ac_w[unit('F')] ?? 0, 3)], ['Cell temperature', `${s.solar_cell_temperature_c.toFixed(1)} °C`]];
  if (code === 'HG001-P3-GRD001') return [['Import', mw(s.import_w)], ['Export', mw(s.export_w)]];
  if (code === 'HG001-P3-TRF001') return [['Loading', pct(s.main_transformer_loading_fraction)]];
  if (code === 'HG001-P3-TRF002' || code === 'HG001-P3-TRF003') return [['Distribution loading', pct(s.distribution_transformer_loading_fraction)], ['Units available', String(s.distribution_transformers_available)]];
  if (/HG001-P4-MZN00\d/.test(code)) return [['Delivered (zone share)', m3(s.supply.municipal.delivered_m3 / 4)], ...(code.endsWith('001') ? [['Leakage', m3(s.supply.municipal.leakage_m3)] as [string, string]] : [])];
  if (code === 'HG001-P4-IND001') return [['Delivered', m3(s.supply.industrial.delivered_m3)], ['Shortfall', m3(s.supply.industrial.shortfall_m3)]];
  if (/HG001-P4-SRV00\d/.test(code)) {
    // DR-002: tanks are modelled per service; a municipal tank shows its equal share of the aggregate (provisional).
    const svc = code.endsWith('005') ? 'industrial' : 'municipal';
    const t = (s as { service_storage?: Record<string, { end_m3: number; capacity_m3: number; release_m3: number; refill_m3: number }> }).service_storage?.[svc];
    if (!t) return [['Tank level', 'not simulated (run before DR-002)']];
    const share = svc === 'municipal' ? 4 : 1;
    return [['Tank level', `${m3(t.end_m3 / share)} (${pct(t.end_m3 / t.capacity_m3)})`],
      ['Flow', t.release_m3 > 0 ? `releasing ${m3(t.release_m3 / share)}` : t.refill_m3 > 0 ? `refilling ${m3(t.refill_m3 / share)}` : 'steady'],
      ...(share > 1 ? [['Basis', 'equal share of municipal aggregate'] as [string, string]] : [])];
  }
  if (code === 'HG001-P1-OUT001') return [['Environmental release', m3(s.supply.environment.delivered_m3)]];
  return [];
}

export function AssetPanel({ step }: { step?: Step }) {
  const { assetId, setAsset, askAi, openPhaseTab, step: hour } = useApp();
  const assets = useAssets();
  const detail = useAsset(assetId);
  const feature = assets.data?.features.find(f => f.id === assetId);
  const [twinOpen, setTwinOpen] = useState(false);
  useEffect(() => {
    if (!twinOpen) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.fullscreenElement) setTwinOpen(false); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [twinOpen]);
  const sourceIds = useSourceIds();
  if (!assetId || !feature) return <Card title="Asset"><Empty>Select an asset on the map.</Empty></Card>;
  const p = feature.properties;
  const live = step ? liveValues(p.asset_code, step) : [];
  const kind = twinKindFor(p.asset_code);
  return (
    <Card title={<span>{sourceIds[p.asset_code] ?? p.asset_code}{sourceIds[p.asset_code] && <span className="ml-2 font-mono text-[11px] font-normal text-ink-3" title="Engine slot code">{p.asset_code}</span>}</span>} actions={<button className="text-xs text-ink-3 hover:underline" onClick={() => setAsset(undefined)}>Clear</button>}>
      <p className="mb-2 text-sm font-medium">{p.name}</p>
      <div className="mb-3 flex flex-wrap gap-1"><Badge tone="blue">P{p.phase_id} {PHASE_NAME[p.phase_id]}</Badge><Badge>{p.asset_type}</Badge><Badge>{p.criticality}</Badge><Badge tone="amber">{p.provenance}</Badge></div>
      {live.length > 0 && <div className="mb-3 rounded-lg bg-panel-2 p-2"><div className="mb-1 text-xs font-semibold text-ink-2">At selected hour</div><KeyValues rows={live} /></div>}
      <KeyValues rows={[
        ['Elevation', `${p.elevation_m.toFixed(1)} m (synthetic datum)`],
        ...Object.entries(p.design_parameters).map(([k, v]) => [k, String(v)] as [string, string]),
        ['Ports', String(detail.data?.ports.length ?? '…')],
        ['Connections', String(detail.data?.connections.length ?? '…')],
        ['Sensors', detail.data ? (detail.data.sensors.map(s => s.metric_code).join(', ') || 'none') : '…'],
      ]} />
      {kind && step && <Button className="mt-3 w-full" variant="outline" onClick={() => setTwinOpen(true)}><Boxes size={14} /> Open 3D twin · {TWIN_TITLE[kind]}</Button>}
      {/^HG001-P2-TRB00[1-4]$/.test(p.asset_code) && <Button className="mt-2 w-full" variant="outline" onClick={() => openPhaseTab('generation', 'HydroFlow')}>
        <Waves size={14} /> HydroFlow CFD lab (synthetic reference runner)</Button>}
      <AuditionButton code={p.asset_code} />
      <Button className="mt-2 w-full" variant="outline" onClick={() => askAi(`What is the state of ${p.asset_code} at hour ${hour + 1}, what does it depend on, and is anything abnormal?`)}>
        <MessageSquareText size={14} /> Ask Central AI about this asset</Button>
      <p className="mt-3 text-xs text-ink-3">Positions are provisional waypoints, not surveyed.</p>
      {twinOpen && kind && step && createPortal(
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-6" role="dialog" aria-modal="true" aria-label={`${TWIN_TITLE[kind]} digital twin`} onClick={() => setTwinOpen(false)}>
          <div className="w-full max-w-[1400px] rounded-lg border border-line-strong bg-panel p-4 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><Boxes size={15} className="text-accent" />{TWIN_TITLE[kind]} · digital twin</h3>
              <button className="text-ink-3 hover:text-ink" onClick={() => setTwinOpen(false)} aria-label="Close 3D twin"><X size={18} /></button>
            </div>
            <Twin kind={kind} step={step} height={620} />
          </div>
        </div>,
        // Portal: an ancestor's backdrop-filter / transform would otherwise trap this fixed dialog inside the panel.
        document.body,
      )}
    </Card>
  );
}

/** A6/A4: on-demand illustrative sample of the asset's sound at the selected hour (only when audio is enabled). */
function AuditionButton({ code }: { code: string }) {
  const enabled = useAudioRuntime(s => s.status === 'enabled');
  const [note, setNote] = useState<string>();
  useEffect(() => setNote(undefined), [code]);
  if (!enabled) return null;
  const go = () => {
    const r = getAudioManager().audition(code);
    setNote(r === 'playing' ? 'Playing a 4 s illustrative sample of this hour (not a recording or measurement).' : r === 'idle' ? 'Not operating at this hour in the run: silent.'
      : r === 'none' ? 'No operating sound is modelled for this asset type.' : 'Enable audio first.');
  };
  return (
    <div className="mt-2">
      <Button className="w-full" variant="outline" onClick={go}><Volume2 size={14} /> Listen · illustrative sample of this hour</Button>
      {note && <p className="mt-1 text-[11px] text-ink-3" role="status">{note}</p>}
    </div>
  );
}
