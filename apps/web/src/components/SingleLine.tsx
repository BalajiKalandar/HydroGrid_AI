import { STATUS_COLOR, singleLineState, type Status } from '../lib/singleLine.ts';
import type { Step } from '../lib/types.ts';
import { useApp } from '../store.ts';
import { useAssets } from '../api.ts';

const MWs = (w: number) => `${(w / 1e6).toFixed(2)} MW`;

function Box({ x, y, w = 104, h = 46, title, value, status, code }: { x: number; y: number; w?: number; h?: number; title: string; value: string; status: Status; code?: string }) {
  const { assetId, setAsset } = useApp();
  const assets = useAssets();
  const id = code ? assets.data?.features.find(f => f.properties.asset_code === code)?.id : undefined;
  const selected = !!id && id === assetId;
  return (
    <g onClick={() => id && setAsset(id)} style={{ cursor: id ? 'pointer' : 'default' }}>
      <rect x={x} y={y} width={w} height={h} rx={6} fill="white" stroke={selected ? '#0f172a' : STATUS_COLOR[status]} strokeWidth={selected ? 3 : 2} />
      <text x={x + w / 2} y={y + 18} textAnchor="middle" fontSize={11} fill="#334155">{title}</text>
      <text x={x + w / 2} y={y + 35} textAnchor="middle" fontSize={12} fontWeight={600} fill="#0f172a">{value}</text>
    </g>
  );
}

/** Representative single-line diagram (simplified active-power balance; not an AC load flow). */
export function SingleLine({ step }: { step: Step }) {
  const s = singleLineState(step);
  const bus = (y: number, x1: number, x2: number, label: string, labelY: number) => (
    <g><line x1={x1} x2={x2} y1={y} y2={y} stroke={s.gridOutage ? '#dc2626' : '#0f172a'} strokeWidth={5} /><text x={x2} y={labelY} textAnchor="end" fontSize={11} fill="#475569">{label}</text></g>
  );
  const wire = (x: number, y1: number, y2: number, active = true) => <line x1={x} x2={x} y1={y1} y2={y2} stroke={active ? '#475569' : '#cbd5e1'} strokeWidth={2} />;
  return (
    <svg viewBox="0 0 960 430" className="w-full" role="img" aria-label="Single-line diagram">
      {/* Generation into the 11 kV pooling bus */}
      {s.generators.map((g, i) => <g key={g.code}>{wire(80 + i * 130, 66, 130)}<Box x={28 + i * 130} y={20} title={`${g.label} hydro 6 MW`} value={MWs(g.power_w)} status={g.status} code={g.code} /></g>)}
      {wire(340, 66, 130)}<Box x={288} y={20} title="FPV 8 MW AC" value={MWs(s.solar.power_w)} status={s.solar.status} code="HG001-P2-SPP001" />
      {bus(130, 20, 520, '11 kV pooling bus', 122)}
      {s.pumps.map((p, i) => <g key={p.code}>{wire(80 + i * 130, 130, 186)}<Box x={28 + i * 130} y={186} title={`${p.label} return pump`} value={MWs(p.power_w)} status={p.status} code={p.code} /></g>)}
      {wire(340, 130, 186)}<Box x={288} y={186} title="Water infra + aux" value={MWs((step.load_served_w.water_infrastructure ?? 0) + (step.load_served_w.station_auxiliary ?? 0))} status="normal" />
      {/* Main transformer to 33 kV and PCC */}
      {wire(470, 130, 170)}<Box x={418} y={170} title="Main TRF 30 MVA" value={`${(s.mainTransformer.loading * 100).toFixed(0)}%`} status={s.mainTransformer.status} code={s.mainTransformer.code} />
      {wire(470, 216, 260)}
      {bus(260, 420, 940, '33 kV regional bus', 278)}
      {wire(880, 200, 260, !s.gridOutage)}
      <Box x={810} y={150} w={140} title={s.gridOutage ? 'PCC · GRID OUTAGE' : `PCC (${s.pcc.direction})`}
        value={s.pcc.direction === 'import' ? `← ${MWs(s.pcc.import_w)}` : s.pcc.direction === 'export' ? `→ ${MWs(s.pcc.export_w)}` : '0 MW'} status={s.pcc.status} code={s.pcc.code} />
      {/* Distribution transformers and consumers */}
      {s.distribution.map((d, i) => <g key={d.code}>{wire(570 + i * 150, 260, 300, d.available)}
        <Box x={518 + i * 150} y={300} title={`${d.label} 10 MVA${d.available ? '' : ' · OUT'}`} value={d.available ? `${(d.loading * 100).toFixed(0)}%` : 'out of service'} status={d.status} code={d.code} /></g>)}
      {s.consumers.map((c, i) => (
        <Box key={c.category} x={500 + i * 115} y={370} w={108} h={46} title={c.category}
          value={c.unserved_w > 1e-6 ? `${MWs(c.served_w)} (−${(c.unserved_w / 1e6).toFixed(2)})` : MWs(c.served_w)} status={c.status} />
      ))}
      <text x={20} y={300} fontSize={11} fill="#64748b">Network losses (2% surrogate): {MWs(s.losses_w)}</text>
      <text x={20} y={318} fontSize={11} fill="#64748b">Representative topology; simplified active-power balance, no voltages or reactive power.</text>
    </svg>
  );
}
