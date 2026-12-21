/** Display formatting. Computation is UTC/SI; display uses Asia/Kolkata and engineering units. */
const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export const istLabel = (utc: string) => `${IST.format(new Date(utc))} IST`;
/** Compact axis label; the chart axis states the IST time zone once. */
export const istShort = (utc: string) => IST.format(new Date(utc)).replace(',', '');
const fixed = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '—');
export const mw = (w: number, digits = 2) => `${fixed(w / 1e6, digits)} MW`;
export const mwh = (wh: number, digits = 1) => `${fixed(wh / 1e6, digits)} MWh`;
export const mcm = (m3: number, digits = 2) => `${fixed(m3 / 1e6, digits)} MCM`;
export const m3 = (v: number) => `${Math.round(v).toLocaleString('en-IN')} m³`;
export const pct = (fraction: number, digits = 1) => `${fixed(fraction * 100, digits)}%`;
export const signedMwh = (wh: number) => `${wh >= 0 ? '+' : '−'}${fixed(Math.abs(wh) / 1e6, 1)} MWh`;
export const MODE_LABEL: Record<string, string> = {
  water_priority: 'Water priority', grid_priority: 'Grid priority', hybrid: 'Hybrid', manual: 'Manual',
};
