import { STATUS_COLOR, singleLineState, type Status, PLANT_AUX } from '../lib/singleLine.ts';
import type { Step } from '../lib/types.ts';
import { useApp } from '../store.ts';
import { useAssets } from '../api.ts';

const MWs = (w: number) => `${(w / 1e6).toFixed(2)} MW`;
const INK = '#e6edf3', INK2 = '#a3b3c3', INK3 = '#6f8296', WIRE = '#33475c', FLOW = '#38bdf8';

// Unit columns share the 260 px left of the FPV/plant-load column; two units keep the original 130 px pitch.
function col(i: number, n: number) { const pitch = 260 / Math.max(2, n); const w = n > 2 ? pitch - 8 : 104; const x = 28 + i * pitch; return { x, w, mid: x + w / 2 }; }

function Box({ x, y, w = 104, h = 46, title, value, status, code }: { x: number; y: number; w?: number; h?: number; title: string; value: string; status: Status; code?: string }) {
  const { assetId, setAsset } = useApp();
  const assets = useAssets();
  const id = code ? assets.data?.features.find(f => f.properties.asset_code === code)?.id : undefined;
  const selected = !!id && id === assetId;
  const color = STATUS_COLOR[status];
  return (
    <g onClick={() => id && setAsset(id)} style={{ cursor: id ? 'pointer' : 'default' }}>
      {selected && <rect x={x - 4} y={y - 4} width={w + 8} height={h + 8} rx={8} fill="none" stroke={FLOW} strokeWidth={1.5} strokeDasharray="4 3" />}
      <rect x={x} y={y} width={w} height={h} rx={5} fill="#172331" stroke={selected ? FLOW : color} strokeWidth={selected ? 2 : 1.5} />
      <rect x={x} y={y} width={4} height={h} rx={2} fill={color} />
      <text x={x + w / 2 + 2} y={y + 18} textAnchor="middle" fontSize={11} fill={INK2}>{title}</text>
      <text x={x + w / 2 + 2} y={y + 35} textAnchor="middle" fontSize={12} fontWeight={600} fill={INK}>{value}</text>
    </g>
  );
}

/**
 * Wire with an animated active-power flow. Direction follows the sign of the engine value; width grows
 * with MW. No animation when the power is zero (the wire is drawn idle).
 */
function Flow({ x1, y1, x2, y2, w, energised = true }: { x1: number; y1: number; x2: number; y2: number; w: number; energised?: boolean }) {
  const active = energised && Math.abs(w) > 1;
  const [a, b] = w >= 0 ? [[x1, y1], [x2, y2]] : [[x2, y2], [x1, y1]];
  const width = active ? 2 + Math.min(4, Math.abs(w) / 4e6) : 2;
  return (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={energised ? WIRE : '#1e2c3c'} strokeWidth={width + 2} strokeLinecap="round" />
      {active && <line className="sld-flow" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={FLOW} strokeWidth={width} strokeLinecap="round" strokeDasharray="6 10" />}
    </g>
  );
}

/** Representative single-line diagram (simplified active-power balance; not an AC load flow). */
export function SingleLine({ step }: { step: Step }) {
  const s = singleLineState(step);
  const bus = (y: number, x1: number, x2: number, label: string, labelY: number) => (
    <g><line x1={x1} x2={x2} y1={y} y2={y} stroke={s.gridOutage ? '#ef4444' : INK2} strokeWidth={5} /><text x={x2} y={labelY} textAnchor="end" fontSize={11} fill={INK3}>{label}</text></g>
  );
  const aux = PLANT_AUX.reduce((a, k) => a + (step.load_served_w[k] ?? 0), 0);
  const pccFlow = s.pcc.direction === 'export' ? s.pcc.export_w : -s.pcc.import_w; // + = up to the grid
  const toDistribution = s.consumers.reduce((a, c) => a + c.served_w, 0) / Math.max(1, s.distribution.filter(d => d.available).length);
  return (
    <svg viewBox="0 0 960 430" className="w-full" role="img" aria-label="Single-line diagram">
      <style>{`.sld-flow{animation:sld 0.9s linear infinite}@keyframes sld{to{stroke-dashoffset:-16}}@media (prefers-reduced-motion:reduce){.sld-flow{animation:none}}`}</style>
      {/* Generation into the 11 kV pooling bus */}
      {s.generators.map((g, i) => { const c = col(i, s.generators.length); return <g key={g.code}><Flow x1={c.mid} y1={66} x2={c.mid} y2={130} w={g.power_w} /><Box x={c.x} w={c.w} y={20} title={s.generators.length > 2 ? g.label : `${g.label} hydro`} value={MWs(g.power_w)} status={g.status} code={g.code} /></g>; })}
      <Flow x1={340} y1={66} x2={340} y2={130} w={s.solar.power_w} /><Box x={288} y={20} title="FPV array AC" value={MWs(s.solar.power_w)} status={s.solar.status} code="HG001-P2-SPP001" />
      {bus(130, 20, 520, '11 kV pooling bus', 122)}
      {s.pumps.map((p, i) => { const c = col(i, s.pumps.length); return <g key={p.code}><Flow x1={c.mid} y1={130} x2={c.mid} y2={186} w={p.power_w} /><Box x={c.x} w={c.w} y={186} title={s.pumps.length > 2 ? p.label : `${p.label} return pump`} value={MWs(p.power_w)} status={p.status} code={p.code} /></g>; })}
      <Flow x1={340} y1={130} x2={340} y2={186} w={aux} /><Box x={288} y={186} title="Water plant loads" value={MWs(aux)} status="normal" />
      {/* Main transformer to 33 kV and PCC */}
      <Flow x1={470} y1={130} x2={470} y2={170} w={s.bus11.to_33kv_w} energised={!s.gridOutage} />
      <Box x={418} y={170} title="Main transformer" value={`${(s.mainTransformer.loading * 100).toFixed(0)}%`} status={s.mainTransformer.status} code={s.mainTransformer.code} />
      <Flow x1={470} y1={216} x2={470} y2={260} w={s.bus11.to_33kv_w} energised={!s.gridOutage} />
      {bus(260, 420, 940, '33 kV regional bus', 278)}
      <Flow x1={880} y1={260} x2={880} y2={200} w={pccFlow} energised={!s.gridOutage} />
      <Box x={810} y={150} w={140} title={s.gridOutage ? 'PCC · GRID OUTAGE' : `PCC (${s.pcc.direction})`}
        value={s.pcc.direction === 'import' ? `← ${MWs(s.pcc.import_w)}` : s.pcc.direction === 'export' ? `→ ${MWs(s.pcc.export_w)}` : '0 MW'} status={s.pcc.status} code={s.pcc.code} />
      {/* Distribution transformers and consumers */}
      {s.distribution.map((d, i) => <g key={d.code}><Flow x1={570 + i * 150} y1={260} x2={570 + i * 150} y2={300} w={d.available ? toDistribution : 0} energised={d.available} />
        <Box x={518 + i * 150} y={300} title={`${d.label} distribution${d.available ? '' : ' · OUT'}`} value={d.available ? `${(d.loading * 100).toFixed(0)}%` : 'out of service'} status={d.status} code={d.code} /></g>)}
      {s.consumers.map((c, i) => (
        <Box key={c.category} x={500 + i * 115} y={370} w={108} h={46} title={c.category}
          value={c.unserved_w > 1e-6 ? `${MWs(c.served_w)} (−${(c.unserved_w / 1e6).toFixed(2)})` : MWs(c.served_w)} status={c.status} />
      ))}
      <text x={20} y={300} fontSize={11} fill={INK3}>Network losses (2% surrogate): {MWs(s.losses_w)}</text>
      <text x={20} y={318} fontSize={11} fill={INK3}>Representative topology; simplified active-power balance, no voltages or reactive power.</text>
      <g transform="translate(20,350)" fontSize={10} fill={INK3}>
        {(['normal', 'warning', 'overload', 'off'] as Status[]).map((k, i) => (
          <g key={k} transform={`translate(${[0, 80, 165, 285][i]},0)`}><rect width={10} height={10} rx={2} fill={STATUS_COLOR[k]} /><text x={15} y={9}>{k === 'overload' ? 'overload / fault' : k}</text></g>
        ))}
        <g transform="translate(0,20)"><line x1={0} y1={5} x2={28} y2={5} stroke={FLOW} strokeWidth={3} strokeDasharray="6 10" className="sld-flow" /><text x={34} y={9}>active power flow (direction of transfer)</text></g>
      </g>
    </svg>
  );
}
